#include "VideoPipeline.h"

#include <unknwn.h>
#include <d3d11_4.h>
#include <dxgi1_2.h>
#include <dwmapi.h>
#include <mfapi.h>
#include <mferror.h>
#include <mfidl.h>
#include <mftransform.h>
#include <codecapi.h>
#include <strmif.h>
#include <wmcodecdsp.h>

#include <winrt/Windows.Foundation.h>
#include <winrt/Windows.Foundation.Metadata.h>
#include <winrt/Windows.Graphics.Capture.h>
#include <winrt/Windows.Graphics.DirectX.Direct3D11.h>
#include <windows.graphics.capture.interop.h>
#include <windows.graphics.directx.direct3d11.interop.h>

#include <algorithm>
#include <condition_variable>
#include <future>

namespace wgc = winrt::Windows::Graphics::Capture;
namespace wgd = winrt::Windows::Graphics::DirectX;

namespace rec {

namespace {

constexpr int kNv12Pool = 6;

void SetCodecU32(ICodecAPI* api, const GUID& key, UINT32 value) {
	VARIANT v;
	VariantInit(&v);
	v.vt = VT_UI4;
	v.ulVal = value;
	api->SetValue(&key, &v);
}

void SetCodecBool(ICodecAPI* api, const GUID& key, bool value) {
	VARIANT v;
	VariantInit(&v);
	v.vt = VT_BOOL;
	v.boolVal = value ? VARIANT_TRUE : VARIANT_FALSE;
	api->SetValue(&key, &v);
}

std::string MftName(IMFActivate* a) {
	WCHAR* name = nullptr;
	UINT32 len = 0;
	std::string out = "H.264 encoder";
	if (SUCCEEDED(a->GetAllocatedString(MFT_FRIENDLY_NAME_Attribute, &name, &len)) && name) {
		out = WideToUtf8(name);
		CoTaskMemFree(name);
	}
	return out;
}

/** H.264 编码器：优先与抓取同一块显卡的硬件 MFT（异步、直接吃显存纹理），不行就用系统自带的软件编码器 */
class H264Encoder {
public:
	using OutFn = std::function<void(const uint8_t*, size_t, int64_t time100ns, bool key)>;

	bool Init(ID3D11Device* device, ID3D11DeviceContext* ctx, std::mutex* ctxLock, IMFDXGIDeviceManager* mgr,
	          int w, int h, int fps, int kbps, OutFn out, LogFn log, std::string& err) {
		m_Device = device;
		m_Ctx = ctx;
		m_CtxLock = ctxLock;
		m_W = w;
		m_H = h;
		m_Fps = fps;
		m_Kbps = kbps;
		m_Out = std::move(out);
		m_Log = std::move(log);

		LUID luid{};
		{
			ComPtr<IDXGIDevice> dxgi;
			ComPtr<IDXGIAdapter> adapter;
			DXGI_ADAPTER_DESC desc{};
			if (SUCCEEDED(device->QueryInterface(IID_PPV_ARGS(&dxgi))) && SUCCEEDED(dxgi->GetAdapter(&adapter)) &&
			    SUCCEEDED(adapter->GetDesc(&desc)))
				luid = desc.AdapterLuid;
		}

		MFT_REGISTER_TYPE_INFO inInfo{MFMediaType_Video, MFVideoFormat_NV12};
		MFT_REGISTER_TYPE_INFO outInfo{MFMediaType_Video, MFVideoFormat_H264};
		IMFActivate** acts = nullptr;
		UINT32 count = 0;

		// MFTEnum2 能按显卡筛（Windows 10 1703+）；拿不到就退回 MFTEnumEx
		using Enum2Fn = HRESULT(WINAPI*)(GUID, UINT32, const MFT_REGISTER_TYPE_INFO*, const MFT_REGISTER_TYPE_INFO*,
		                                 IMFAttributes*, IMFActivate***, UINT32*);
		auto enum2 = (Enum2Fn)GetProcAddress(GetModuleHandleW(L"mfplat.dll"), "MFTEnum2");
		const UINT32 flags = MFT_ENUM_FLAG_HARDWARE | MFT_ENUM_FLAG_SORTANDFILTER;
		HRESULT hr = E_FAIL;
		if (enum2) {
			ComPtr<IMFAttributes> attrs;
			MFCreateAttributes(&attrs, 1);
			attrs->SetBlob(MFT_ENUM_ADAPTER_LUID, reinterpret_cast<UINT8*>(&luid), sizeof(luid));
			hr = enum2(MFT_CATEGORY_VIDEO_ENCODER, flags, &inInfo, &outInfo, attrs.Get(), &acts, &count);
		}
		if (FAILED(hr) || count == 0)
			hr = MFTEnumEx(MFT_CATEGORY_VIDEO_ENCODER, flags, &inInfo, &outInfo, &acts, &count);

		for (UINT32 i = 0; i < count && !m_Mft; ++i) {
			ComPtr<IMFTransform> t;
			if (FAILED(acts[i]->ActivateObject(IID_PPV_ARGS(&t))))
				continue;
			std::string why;
			if (Configure(t.Get(), true, mgr, why)) {
				m_Mft = t;
				m_Hardware = true;
				m_Name = MftName(acts[i]);
			} else {
				if (m_Log) m_Log(LogLevel::Warn, "Encoder " + MftName(acts[i]) + " rejected: " + why);
				acts[i]->ShutdownObject();
			}
		}
		for (UINT32 i = 0; i < count; ++i)
			acts[i]->Release();
		CoTaskMemFree(acts);

		if (!m_Mft) {
			ComPtr<IMFTransform> t;
			hr = CoCreateInstance(CLSID_CMSH264EncoderMFT, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(&t));
			std::string why;
			if (FAILED(hr) || !Configure(t.Get(), false, nullptr, why)) {
				err = "no usable H.264 encoder (" + (FAILED(hr) ? HrText(hr) : why) + ")";
				return false;
			}
			m_Mft = t;
			m_Hardware = false;
			m_Name = "Microsoft H.264 (software)";

			D3D11_TEXTURE2D_DESC sd{};
			sd.Width = w;
			sd.Height = h;
			sd.MipLevels = 1;
			sd.ArraySize = 1;
			sd.Format = DXGI_FORMAT_NV12;
			sd.SampleDesc.Count = 1;
			sd.Usage = D3D11_USAGE_STAGING;
			sd.CPUAccessFlags = D3D11_CPU_ACCESS_READ;
			if (FAILED(device->CreateTexture2D(&sd, nullptr, &m_Staging))) {
				err = "cannot create the staging texture";
				return false;
			}
		}
		return true;
	}

	bool Hardware() const { return m_Hardware; }
	const std::string& Name() const { return m_Name; }

	/** 送一帧；编码器忙不过来时返回 false（这一帧丢掉，上一帧的时长自然延长） */
	bool Encode(ID3D11Texture2D* nv12, int64_t time100ns, int64_t dur100ns) {
		if (!m_Mft)
			return false;
		ComPtr<IMFSample> sample;
		MFCreateSample(&sample);
		ComPtr<IMFMediaBuffer> buf;

		if (m_Hardware) {
			Pump();
			if (m_NeedInput <= 0)
				return false;
			if (FAILED(MFCreateDXGISurfaceBuffer(__uuidof(ID3D11Texture2D), nv12, 0, FALSE, &buf)))
				return false;
			ComPtr<IMF2DBuffer> b2;
			DWORD len = 0;
			if (SUCCEEDED(buf.As(&b2)) && SUCCEEDED(b2->GetContiguousLength(&len)))
				buf->SetCurrentLength(len);
		} else {
			const DWORD size = m_W * m_H * 3 / 2;
			if (FAILED(MFCreateMemoryBuffer(size, &buf)))
				return false;
			BYTE* dst = nullptr;
			buf->Lock(&dst, nullptr, nullptr);
			{
				std::lock_guard lk(*m_CtxLock);
				m_Ctx->CopyResource(m_Staging.Get(), nv12);
				D3D11_MAPPED_SUBRESOURCE map{};
				if (SUCCEEDED(m_Ctx->Map(m_Staging.Get(), 0, D3D11_MAP_READ, 0, &map))) {
					auto src = static_cast<const BYTE*>(map.pData);
					for (int y = 0; y < m_H * 3 / 2; ++y)
						memcpy(dst + (size_t)y * m_W, src + (size_t)y * map.RowPitch, m_W);
					m_Ctx->Unmap(m_Staging.Get(), 0);
				}
			}
			buf->Unlock();
			buf->SetCurrentLength(size);
		}

		sample->AddBuffer(buf.Get());
		sample->SetSampleTime(time100ns);
		sample->SetSampleDuration(dur100ns);

		HRESULT hr = m_Mft->ProcessInput(m_InId, sample.Get(), 0);
		if (!m_Hardware && hr == MF_E_NOTACCEPTING) {
			DrainOutputs();
			hr = m_Mft->ProcessInput(m_InId, sample.Get(), 0);
		}
		if (FAILED(hr))
			return false;
		if (m_Hardware)
			--m_NeedInput;
		else
			DrainOutputs();
		return true;
	}

	/** 异步编码器：处理积压的事件（要输入 / 有输出） */
	void Pump() {
		if (!m_Events)
			return;
		for (;;) {
			ComPtr<IMFMediaEvent> ev;
			if (m_Events->GetEvent(MF_EVENT_FLAG_NO_WAIT, &ev) != S_OK)
				break;
			MediaEventType type = MEUnknown;
			ev->GetType(&type);
			if (type == METransformNeedInput)
				++m_NeedInput;
			else if (type == METransformHaveOutput)
				ProcessOneOutput();
			else if (type == METransformDrainComplete)
				m_Drained = true;
		}
	}

	void Finish() {
		if (!m_Mft)
			return;
		m_Drained = false;
		m_Mft->ProcessMessage(MFT_MESSAGE_NOTIFY_END_OF_STREAM, 0);
		m_Mft->ProcessMessage(MFT_MESSAGE_COMMAND_DRAIN, 0);
		if (m_Hardware) {
			for (int i = 0; i < 1000 && !m_Drained; ++i) {
				Pump();
				if (!m_Drained) Sleep(2);
			}
		} else {
			DrainOutputs();
		}
		m_Mft->ProcessMessage(MFT_MESSAGE_NOTIFY_END_STREAMING, 0);
		if (m_Hardware) {
			ComPtr<IMFShutdown> sd;
			if (SUCCEEDED(m_Mft.As(&sd))) sd->Shutdown();
		}
		m_Events.Reset();
		m_Mft.Reset();
	}

private:
	bool Configure(IMFTransform* t, bool hw, IMFDXGIDeviceManager* mgr, std::string& why) {
		HRESULT hr;
		if (hw) {
			ComPtr<IMFAttributes> attrs;
			if (FAILED(t->GetAttributes(&attrs))) { why = "no attributes"; return false; }
			UINT32 isAsync = MFGetAttributeUINT32(attrs.Get(), MF_TRANSFORM_ASYNC, FALSE);
			if (!isAsync) { why = "not async"; return false; }
			attrs->SetUINT32(MF_TRANSFORM_ASYNC_UNLOCK, TRUE);
			if (!MFGetAttributeUINT32(attrs.Get(), MF_SA_D3D11_AWARE, FALSE)) { why = "not D3D11 aware"; return false; }
			hr = t->ProcessMessage(MFT_MESSAGE_SET_D3D_MANAGER, reinterpret_cast<ULONG_PTR>(mgr));
			if (FAILED(hr)) { why = "SET_D3D_MANAGER " + HrText(hr); return false; }
		}

		DWORD inId = 0, outId = 0;
		hr = t->GetStreamIDs(1, &inId, 1, &outId);
		if (hr == E_NOTIMPL) { inId = 0; outId = 0; }
		m_InId = inId;
		m_OutId = outId;

		ComPtr<ICodecAPI> api;
		t->QueryInterface(IID_PPV_ARGS(&api));
		auto applyCodec = [&] {
			if (!api) return;
			SetCodecU32(api.Get(), CODECAPI_AVEncCommonRateControlMode, eAVEncCommonRateControlMode_CBR);
			SetCodecU32(api.Get(), CODECAPI_AVEncCommonMeanBitRate, (UINT32)m_Kbps * 1000);
			SetCodecU32(api.Get(), CODECAPI_AVEncMPVGOPSize, (UINT32)m_Fps * 2);
			SetCodecU32(api.Get(), CODECAPI_AVEncMPVDefaultBPictureCount, 0);
			SetCodecBool(api.Get(), CODECAPI_AVLowLatencyMode, true);
		};
		applyCodec();

		ComPtr<IMFMediaType> out;
		MFCreateMediaType(&out);
		out->SetGUID(MF_MT_MAJOR_TYPE, MFMediaType_Video);
		out->SetGUID(MF_MT_SUBTYPE, MFVideoFormat_H264);
		out->SetUINT32(MF_MT_AVG_BITRATE, (UINT32)m_Kbps * 1000);
		MFSetAttributeSize(out.Get(), MF_MT_FRAME_SIZE, m_W, m_H);
		MFSetAttributeRatio(out.Get(), MF_MT_FRAME_RATE, m_Fps, 1);
		MFSetAttributeRatio(out.Get(), MF_MT_PIXEL_ASPECT_RATIO, 1, 1);
		out->SetUINT32(MF_MT_INTERLACE_MODE, MFVideoInterlace_Progressive);
		out->SetUINT32(MF_MT_MPEG2_PROFILE, eAVEncH264VProfile_High);
		out->SetUINT32(MF_MT_YUV_MATRIX, MFVideoTransferMatrix_BT709);
		out->SetUINT32(MF_MT_VIDEO_NOMINAL_RANGE, MFNominalRange_16_235);
		hr = t->SetOutputType(m_OutId, out.Get(), 0);
		if (FAILED(hr)) {
			// 有的编码器不支持 High，退到 Main
			out->SetUINT32(MF_MT_MPEG2_PROFILE, eAVEncH264VProfile_Main);
			hr = t->SetOutputType(m_OutId, out.Get(), 0);
		}
		if (FAILED(hr)) { why = "SetOutputType " + HrText(hr); return false; }

		ComPtr<IMFMediaType> in;
		MFCreateMediaType(&in);
		in->SetGUID(MF_MT_MAJOR_TYPE, MFMediaType_Video);
		in->SetGUID(MF_MT_SUBTYPE, MFVideoFormat_NV12);
		MFSetAttributeSize(in.Get(), MF_MT_FRAME_SIZE, m_W, m_H);
		MFSetAttributeRatio(in.Get(), MF_MT_FRAME_RATE, m_Fps, 1);
		MFSetAttributeRatio(in.Get(), MF_MT_PIXEL_ASPECT_RATIO, 1, 1);
		in->SetUINT32(MF_MT_INTERLACE_MODE, MFVideoInterlace_Progressive);
		in->SetUINT32(MF_MT_YUV_MATRIX, MFVideoTransferMatrix_BT709);
		in->SetUINT32(MF_MT_VIDEO_NOMINAL_RANGE, MFNominalRange_16_235);
		hr = t->SetInputType(m_InId, in.Get(), 0);
		if (FAILED(hr)) { why = "SetInputType " + HrText(hr); return false; }
		applyCodec();

		MFT_OUTPUT_STREAM_INFO info{};
		t->GetOutputStreamInfo(m_OutId, &info);
		m_ProvidesSamples = (info.dwFlags & (MFT_OUTPUT_STREAM_PROVIDES_SAMPLES | MFT_OUTPUT_STREAM_CAN_PROVIDE_SAMPLES)) != 0;
		m_OutBufSize = info.cbSize ? info.cbSize : (DWORD)(m_W * m_H * 2);

		if (hw) {
			if (FAILED(t->QueryInterface(IID_PPV_ARGS(&m_Events)))) { why = "no event generator"; return false; }
		}
		t->ProcessMessage(MFT_MESSAGE_NOTIFY_BEGIN_STREAMING, 0);
		t->ProcessMessage(MFT_MESSAGE_NOTIFY_START_OF_STREAM, 0);
		m_NeedInput = 0;
		return true;
	}

	/** 取一个输出；没有输出时返回 false */
	bool ProcessOneOutput() {
		MFT_OUTPUT_DATA_BUFFER ob{};
		ob.dwStreamID = m_OutId;
		ComPtr<IMFSample> own;
		if (!m_ProvidesSamples) {
			ComPtr<IMFMediaBuffer> b;
			MFCreateSample(&own);
			MFCreateMemoryBuffer(m_OutBufSize, &b);
			own->AddBuffer(b.Get());
			ob.pSample = own.Get();
		}
		DWORD status = 0;
		HRESULT hr = m_Mft->ProcessOutput(0, 1, &ob, &status);
		if (ob.pEvents) ob.pEvents->Release();
		if (hr == MF_E_TRANSFORM_STREAM_CHANGE) {
			ComPtr<IMFMediaType> t;
			if (SUCCEEDED(m_Mft->GetOutputAvailableType(m_OutId, 0, &t)))
				m_Mft->SetOutputType(m_OutId, t.Get(), 0);
			return true;
		}
		if (FAILED(hr)) {
			if (m_ProvidesSamples && ob.pSample) ob.pSample->Release();
			return false;
		}
		IMFSample* s = ob.pSample;
		if (s) {
			LONGLONG time = 0;
			s->GetSampleTime(&time);
			bool key = MFGetAttributeUINT32(s, MFSampleExtension_CleanPoint, FALSE) != 0;
			ComPtr<IMFMediaBuffer> b;
			if (SUCCEEDED(s->ConvertToContiguousBuffer(&b))) {
				BYTE* p = nullptr;
				DWORD len = 0;
				if (SUCCEEDED(b->Lock(&p, nullptr, &len))) {
					if (m_Out && len) m_Out(p, len, time, key);
					b->Unlock();
				}
			}
			if (m_ProvidesSamples) s->Release();
		}
		return true;
	}

	void DrainOutputs() {
		while (ProcessOneOutput()) {}
	}

	ID3D11Device* m_Device = nullptr;
	ID3D11DeviceContext* m_Ctx = nullptr;
	std::mutex* m_CtxLock = nullptr;
	int m_W = 0, m_H = 0, m_Fps = 60, m_Kbps = 12000;
	OutFn m_Out;
	LogFn m_Log;

	ComPtr<IMFTransform> m_Mft;
	ComPtr<IMFMediaEventGenerator> m_Events;
	ComPtr<ID3D11Texture2D> m_Staging;
	bool m_Hardware = false;
	std::string m_Name;
	DWORD m_InId = 0, m_OutId = 0;
	bool m_ProvidesSamples = false;
	DWORD m_OutBufSize = 0;
	int m_NeedInput = 0;
	bool m_Drained = false;
};

} // namespace

struct VideoPipeline::Impl {
	HWND window = nullptr;
	HWND root = nullptr;
	VideoSettings settings;
	int outW = 0, outH = 0;
	int64_t startUs = 0;
	PacketFn onPacket;
	LogFn log;

	std::thread thread;
	std::atomic<bool> stop{false};
	std::string encoderName;
	bool hardware = false;

	// D3D
	ComPtr<ID3D11Device> device;
	ComPtr<ID3D11DeviceContext> ctx;
	std::mutex ctxLock;
	ComPtr<ID3D11VideoDevice> vdev;
	ComPtr<ID3D11VideoContext> vctx;
	ComPtr<IMFDXGIDeviceManager> mgr;
	UINT mgrToken = 0;

	// 最新一帧（抓帧回调拷进来）
	ComPtr<ID3D11Texture2D> latest;
	UINT latestW = 0, latestH = 0;
	int contentW = 0, contentH = 0;
	bool hasFrame = false;
	int64_t latestFrameUs = 0; // 最新一帧的合成时间（QPC 微秒，WGC 的 SystemRelativeTime）
	double staleUs = 0;       // 编码时用到的帧平均有多旧（平滑后），用来把视频时间戳往前校正
	int64_t lastT100 = -1;

	// 视频处理器
	ComPtr<ID3D11VideoProcessorEnumerator> vpEnum;
	ComPtr<ID3D11VideoProcessor> vp;
	ComPtr<ID3D11VideoProcessorInputView> inView;
	ComPtr<ID3D11Texture2D> nv12[kNv12Pool];
	ComPtr<ID3D11VideoProcessorOutputView> outViews[kNv12Pool];
	RECT srcRect{};

	// WGC
	wgd::Direct3D11::IDirect3DDevice rtDevice{nullptr};
	wgc::GraphicsCaptureItem item{nullptr};
	wgc::Direct3D11CaptureFramePool pool{nullptr};
	wgc::GraphicsCaptureSession session{nullptr};
	wgc::Direct3D11CaptureFramePool::FrameArrived_revoker frameRevoker;
	winrt::Windows::Graphics::SizeInt32 poolSize{};

	H264Encoder encoder;

	bool Init(std::string& err);
	void OnFrame();
	bool EnsureProcessor();
	void UpdateSourceRect();
	void Loop();
	void Shutdown();
};

VideoPipeline::VideoPipeline() : m(std::make_unique<Impl>()) {}
VideoPipeline::~VideoPipeline() { Stop(); }

bool VideoPipeline::IsSupported() {
	if (!RuntimeAvailable())
		return false;
	try {
		return wgc::GraphicsCaptureSession::IsSupported();
	} catch (...) {
		return false;
	}
}

std::string VideoPipeline::EncoderName() const { return m->encoderName; }
bool VideoPipeline::Hardware() const { return m->hardware; }

bool VideoPipeline::Impl::Init(std::string& err) {
	// 窗口坐标按物理像素算（游戏本身多半不感知 DPI，WGC 给的是物理像素）
	UsePhysicalPixels();

	root = GetAncestor(window, GA_ROOT);
	if (!root) root = window;

	UINT flags = D3D11_CREATE_DEVICE_BGRA_SUPPORT | D3D11_CREATE_DEVICE_VIDEO_SUPPORT;
	D3D_FEATURE_LEVEL levels[] = {D3D_FEATURE_LEVEL_11_1, D3D_FEATURE_LEVEL_11_0, D3D_FEATURE_LEVEL_10_1};
	HRESULT hr = D3D11CreateDevice(nullptr, D3D_DRIVER_TYPE_HARDWARE, nullptr, flags, levels, ARRAYSIZE(levels),
	                               D3D11_SDK_VERSION, &device, nullptr, &ctx);
	if (FAILED(hr)) {
		err = "D3D11CreateDevice " + HrText(hr);
		return false;
	}
	ComPtr<ID3D10Multithread> mt;
	if (SUCCEEDED(device.As(&mt)))
		mt->SetMultithreadProtected(TRUE);
	if (FAILED(device.As(&vdev)) || FAILED(ctx.As(&vctx))) {
		err = "the GPU has no D3D11 video processor";
		return false;
	}

	// 输出尺寸：0 = 跟随窗口客户区
	if (settings.width <= 0 || settings.height <= 0) {
		RECT cr{};
		GetClientRect(window, &cr);
		settings.width = cr.right - cr.left;
		settings.height = cr.bottom - cr.top;
		if (settings.width <= 0 || settings.height <= 0) {
			settings.width = 1280;
			settings.height = 720;
		}
	}
	outW = (std::min(settings.width, 4096)) & ~1;
	outH = (std::min(settings.height, 4096)) & ~1;
	if (outW < 64) outW = 64;
	if (outH < 64) outH = 64;

	for (int i = 0; i < kNv12Pool; ++i) {
		D3D11_TEXTURE2D_DESC d{};
		d.Width = outW;
		d.Height = outH;
		d.MipLevels = 1;
		d.ArraySize = 1;
		d.Format = DXGI_FORMAT_NV12;
		d.SampleDesc.Count = 1;
		d.Usage = D3D11_USAGE_DEFAULT;
		d.BindFlags = D3D11_BIND_RENDER_TARGET;
		hr = device->CreateTexture2D(&d, nullptr, &nv12[i]);
		if (FAILED(hr)) {
			err = "cannot create NV12 textures " + HrText(hr);
			return false;
		}
	}

	hr = MFCreateDXGIDeviceManager(&mgrToken, &mgr);
	if (SUCCEEDED(hr))
		hr = mgr->ResetDevice(device.Get(), mgrToken);
	if (FAILED(hr)) {
		err = "MFCreateDXGIDeviceManager " + HrText(hr);
		return false;
	}

	if (!encoder.Init(device.Get(), ctx.Get(), &ctxLock, mgr.Get(), outW, outH, settings.fps, settings.bitrateKbps,
	                  [this](const uint8_t* p, size_t n, int64_t t, bool key) {
		                  if (onPacket) onPacket(p, n, t * 9 / 1000, key);
	                  },
	                  log, err))
		return false;
	encoderName = encoder.Name();
	hardware = encoder.Hardware();

	// WGC
	try {
		ComPtr<IDXGIDevice> dxgi;
		device.As(&dxgi);
		winrt::com_ptr<::IInspectable> insp;
		winrt::check_hresult(CreateDirect3D11DeviceFromDXGIDevice(dxgi.Get(), insp.put()));
		rtDevice = insp.as<wgd::Direct3D11::IDirect3DDevice>();

		auto interop = winrt::get_activation_factory<wgc::GraphicsCaptureItem, IGraphicsCaptureItemInterop>();
		winrt::check_hresult(interop->CreateForWindow(root, winrt::guid_of<wgc::GraphicsCaptureItem>(),
		                                              winrt::put_abi(item)));
		poolSize = item.Size();
		pool = wgc::Direct3D11CaptureFramePool::CreateFreeThreaded(
			rtDevice, wgd::DirectXPixelFormat::B8G8R8A8UIntNormalized, 2, poolSize);
		frameRevoker = pool.FrameArrived(winrt::auto_revoke, [this](auto&&, auto&&) { OnFrame(); });
		session = pool.CreateCaptureSession(item);

		using winrt::Windows::Foundation::Metadata::ApiInformation;
		if (ApiInformation::IsPropertyPresent(L"Windows.Graphics.Capture.GraphicsCaptureSession", L"IsCursorCaptureEnabled"))
			session.IsCursorCaptureEnabled(false);
		if (ApiInformation::IsPropertyPresent(L"Windows.Graphics.Capture.GraphicsCaptureSession", L"IsBorderRequired")) {
			// 去掉 Windows 画在被抓窗口外的黄框（Windows 11）；不允许就算了
			try {
				wgc::GraphicsCaptureAccess::RequestAccessAsync(wgc::GraphicsCaptureAccessKind::Borderless).get();
			} catch (...) {}
			try {
				session.IsBorderRequired(false);
			} catch (...) {}
		}
		session.StartCapture();
	} catch (const winrt::hresult_error& e) {
		err = "Windows Graphics Capture: " + winrt::to_string(e.message()) + " (" + HrText(e.code()) + ")";
		return false;
	}

	// 等第一帧画面（通常几十毫秒）再定录制起点：视频第一帧落在时间 0，音频从同一时刻开始
	for (int i = 0; i < 100; ++i) {
		{
			std::lock_guard lk(ctxLock);
			if (hasFrame) break;
		}
		Sleep(5);
	}
	startUs = NowUs();
	return true;
}

void VideoPipeline::Impl::OnFrame() {
	try {
		auto frame = pool.TryGetNextFrame();
		if (!frame)
			return;
		auto cs = frame.ContentSize();
		auto access = frame.Surface().as<::Windows::Graphics::DirectX::Direct3D11::IDirect3DDxgiInterfaceAccess>();
		ComPtr<ID3D11Texture2D> tex;
		if (FAILED(access->GetInterface(IID_PPV_ARGS(&tex))))
			return;
		D3D11_TEXTURE2D_DESC d{};
		tex->GetDesc(&d);
		{
			std::lock_guard lk(ctxLock);
			if (!latest || latestW != d.Width || latestH != d.Height) {
				D3D11_TEXTURE2D_DESC ld{};
				ld.Width = d.Width;
				ld.Height = d.Height;
				ld.MipLevels = 1;
				ld.ArraySize = 1;
				ld.Format = DXGI_FORMAT_B8G8R8A8_UNORM;
				ld.SampleDesc.Count = 1;
				ld.Usage = D3D11_USAGE_DEFAULT;
				ld.BindFlags = D3D11_BIND_RENDER_TARGET | D3D11_BIND_SHADER_RESOURCE;
				latest.Reset();
				inView.Reset();
				vp.Reset();
				vpEnum.Reset();
				for (auto& v : outViews) v.Reset();
				if (FAILED(device->CreateTexture2D(&ld, nullptr, &latest)))
					return;
				latestW = d.Width;
				latestH = d.Height;
			}
			ctx->CopyResource(latest.Get(), tex.Get());
			contentW = std::min<int>(cs.Width, (int)d.Width);
			contentH = std::min<int>(cs.Height, (int)d.Height);
			hasFrame = true;
			latestFrameUs = frame.SystemRelativeTime().count() / 10;
		}
		if (cs.Width != poolSize.Width || cs.Height != poolSize.Height) {
			poolSize = cs;
			pool.Recreate(rtDevice, wgd::DirectXPixelFormat::B8G8R8A8UIntNormalized, 2, cs);
		}
	} catch (...) {
	}
}

bool VideoPipeline::Impl::EnsureProcessor() {
	if (vp)
		return true;
	D3D11_VIDEO_PROCESSOR_CONTENT_DESC cd{};
	cd.InputFrameFormat = D3D11_VIDEO_FRAME_FORMAT_PROGRESSIVE;
	cd.InputFrameRate = {(UINT)settings.fps, 1};
	cd.InputWidth = latestW;
	cd.InputHeight = latestH;
	cd.OutputFrameRate = {(UINT)settings.fps, 1};
	cd.OutputWidth = outW;
	cd.OutputHeight = outH;
	cd.Usage = D3D11_VIDEO_USAGE_PLAYBACK_NORMAL;
	if (FAILED(vdev->CreateVideoProcessorEnumerator(&cd, &vpEnum)))
		return false;
	if (FAILED(vdev->CreateVideoProcessor(vpEnum.Get(), 0, &vp)))
		return false;

	D3D11_VIDEO_PROCESSOR_INPUT_VIEW_DESC iv{};
	iv.ViewDimension = D3D11_VPIV_DIMENSION_TEXTURE2D;
	if (FAILED(vdev->CreateVideoProcessorInputView(latest.Get(), vpEnum.Get(), &iv, &inView)))
		return false;
	D3D11_VIDEO_PROCESSOR_OUTPUT_VIEW_DESC ov{};
	ov.ViewDimension = D3D11_VPOV_DIMENSION_TEXTURE2D;
	for (int i = 0; i < kNv12Pool; ++i)
		if (FAILED(vdev->CreateVideoProcessorOutputView(nv12[i].Get(), vpEnum.Get(), &ov, &outViews[i])))
			return false;

	vctx->VideoProcessorSetStreamFrameFormat(vp.Get(), 0, D3D11_VIDEO_FRAME_FORMAT_PROGRESSIVE);
	vctx->VideoProcessorSetStreamAutoProcessingMode(vp.Get(), 0, FALSE);
	D3D11_VIDEO_PROCESSOR_COLOR_SPACE inCs{};
	inCs.RGB_Range = 0; // 全范围 RGB
	inCs.YCbCr_Matrix = 1;
	vctx->VideoProcessorSetStreamColorSpace(vp.Get(), 0, &inCs);
	D3D11_VIDEO_PROCESSOR_COLOR_SPACE outCs{};
	outCs.YCbCr_Matrix = 1; // BT.709
	outCs.Nominal_Range = D3D11_VIDEO_PROCESSOR_NOMINAL_RANGE_16_235;
	vctx->VideoProcessorSetOutputColorSpace(vp.Get(), &outCs);
	D3D11_VIDEO_COLOR black{};
	black.YCbCr = {16.0f / 255.0f, 0.5f, 0.5f, 1.0f};
	vctx->VideoProcessorSetOutputBackgroundColor(vp.Get(), TRUE, &black);
	RECT full{0, 0, outW, outH};
	vctx->VideoProcessorSetOutputTargetRect(vp.Get(), TRUE, &full);
	return true;
}

void VideoPipeline::Impl::UpdateSourceRect() {
	// WGC 抓的是整个窗口（含标题栏和边框），只要客户区
	RECT efb{};
	RECT cr{};
	POINT tl{0, 0};
	RECT r{0, 0, contentW, contentH};
	if (!IsIconic(root) && SUCCEEDED(DwmGetWindowAttribute(root, DWMWA_EXTENDED_FRAME_BOUNDS, &efb, sizeof(efb))) &&
	    GetClientRect(window, &cr) && ClientToScreen(window, &tl) && cr.right > 0 && cr.bottom > 0) {
		r.left = std::clamp<LONG>(tl.x - efb.left, 0, contentW);
		r.top = std::clamp<LONG>(tl.y - efb.top, 0, contentH);
		r.right = std::clamp<LONG>(r.left + cr.right, r.left, contentW);
		r.bottom = std::clamp<LONG>(r.top + cr.bottom, r.top, contentH);
		if (r.right - r.left < 16 || r.bottom - r.top < 16)
			r = {0, 0, contentW, contentH};
	} else if (srcRect.right > 0) {
		return; // 最小化时保持上次的区域
	}
	srcRect = r;
}

void VideoPipeline::Impl::Loop() {
	NameThread(L"Rockoon Recorder Video");
	SetThreadPriority(GetCurrentThread(), THREAD_PRIORITY_ABOVE_NORMAL);
	HANDLE timer = CreateWaitableTimerExW(nullptr, nullptr, CREATE_WAITABLE_TIMER_HIGH_RESOLUTION, TIMER_ALL_ACCESS);
	if (!timer)
		timer = CreateWaitableTimerW(nullptr, FALSE, nullptr);

	const double frameUs = 1000000.0 / settings.fps;
	int64_t index = 0;
	int slot = 0;
	int sinceRect = 1000;

	bool warnedNoFrame = false;
	while (!stop.load()) {
		// 3 秒还没有一帧画面：多半是独占全屏且关了系统的「全屏优化」，提示一次
		if (!warnedNoFrame && NowUs() - startUs > 3000000) {
			warnedNoFrame = true;
			bool any;
			{
				std::lock_guard lk(ctxLock);
				any = hasFrame;
			}
			if (!any && log)
				log(LogLevel::Warn,
				    "No picture captured from the game window. If the game runs in exclusive fullscreen with "
				    "\"Disable fullscreen optimizations\" turned on, switch to windowed / borderless or turn that option off.");
		}
		const int64_t target = startUs + (int64_t)(index * frameUs);
		const int64_t now = NowUs();
		if (target > now) {
			LARGE_INTEGER due;
			due.QuadPart = -(LONGLONG)((target - now) * 10);
			SetWaitableTimer(timer, &due, 0, nullptr, nullptr, FALSE);
			WaitForSingleObject(timer, 100);
		} else if (now - target > (int64_t)frameUs) {
			// 落后超过一帧：跳到当前帧（被跳过的帧由上一帧顶上，时长自然拉长）
			index = (int64_t)((now - startUs) / frameUs);
		}
		if (stop.load())
			break;

		encoder.Pump();

		bool blitted = false;
		{
			std::lock_guard lk(ctxLock);
			if (hasFrame && EnsureProcessor()) {
				if (++sinceRect >= 15) {
					sinceRect = 0;
					UpdateSourceRect();
				}
				// 等比缩放，多出来的部分留黑边
				const int sw = srcRect.right - srcRect.left, sh = srcRect.bottom - srcRect.top;
				RECT dst{0, 0, outW, outH};
				if (sw > 0 && sh > 0) {
					if ((int64_t)outW * sh > (int64_t)outH * sw) {
						int w = (int)((int64_t)outH * sw / sh) & ~1;
						dst.left = (outW - w) / 2;
						dst.right = dst.left + w;
					} else {
						int h = (int)((int64_t)outW * sh / sw) & ~1;
						dst.top = (outH - h) / 2;
						dst.bottom = dst.top + h;
					}
				}
				vctx->VideoProcessorSetStreamSourceRect(vp.Get(), 0, TRUE, &srcRect);
				vctx->VideoProcessorSetStreamDestRect(vp.Get(), 0, TRUE, &dst);
				D3D11_VIDEO_PROCESSOR_STREAM st{};
				st.Enable = TRUE;
				st.pInputSurface = inView.Get();
				blitted = SUCCEEDED(vctx->VideoProcessorBlt(vp.Get(), outViews[slot].Get(), 0, 1, &st));
				const int64_t stale = (startUs + (int64_t)(index * frameUs)) - latestFrameUs;
				if (latestFrameUs > 0 && stale >= 0 && stale < 500000)
					staleUs = staleUs < 0 ? (double)stale : staleUs * 0.98 + (double)stale * 0.02;
			}
		}
		if (blitted) {
			// 用的是最近合成的那一帧，它比当前时刻旧一点：按平均旧多少把时间戳往前挪，和按采集时间戳摆放的音频对齐
			int64_t t100 = (int64_t)(index * 10000000.0 / settings.fps - staleUs * 10);
			if (t100 <= lastT100) t100 = lastT100 + 1;
			if (t100 < 0) t100 = 0;
			lastT100 = t100;
			const int64_t d100 = (int64_t)(10000000.0 / settings.fps);
			if (encoder.Encode(nv12[slot].Get(), t100, d100))
				slot = (slot + 1) % kNv12Pool;
		}
		++index;
	}

	encoder.Finish();
	if (timer)
		CloseHandle(timer);
}

void VideoPipeline::Impl::Shutdown() {
	frameRevoker.revoke();
	try {
		if (session) session.Close();
		if (pool) pool.Close();
	} catch (...) {}
	session = nullptr;
	pool = nullptr;
	item = nullptr;
	rtDevice = nullptr;
	std::lock_guard lk(ctxLock);
	for (auto& v : outViews) v.Reset();
	inView.Reset();
	vp.Reset();
	vpEnum.Reset();
	latest.Reset();
	hasFrame = false;
}

bool VideoPipeline::Start(HWND window, const VideoSettings& s, int64_t& startUs, PacketFn onPacket, LogFn log,
                          std::string& err, int& outW, int& outH) {
	Stop();
	m = std::make_unique<Impl>();
	m->window = window;
	m->settings = s;
	if (m->settings.fps < 1) m->settings.fps = 60;
	if (m->settings.fps > 240) m->settings.fps = 240;
	if (m->settings.bitrateKbps < 500) m->settings.bitrateKbps = 500;
	m->onPacket = std::move(onPacket);
	m->log = std::move(log);

	std::promise<std::string> ready;
	auto fut = ready.get_future();
	Impl* impl = m.get();
	m->thread = std::thread([impl, ready = std::move(ready)]() mutable {
		winrt::init_apartment(winrt::apartment_type::multi_threaded);
		std::string e;
		bool ok = impl->Init(e);
		ready.set_value(ok ? std::string() : (e.empty() ? std::string("unknown error") : e));
		if (ok)
			impl->Loop();
		impl->Shutdown();
		winrt::uninit_apartment();
	});
	err = fut.get();
	if (!err.empty()) {
		m->stop = true;
		m->thread.join();
		return false;
	}
	outW = m->outW;
	outH = m->outH;
	startUs = m->startUs;
	return true;
}

void VideoPipeline::Stop() {
	if (!m || !m->thread.joinable())
		return;
	m->stop = true;
	m->thread.join();
}

} // namespace rec
