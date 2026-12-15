#include "AudioPipeline.h"
#include "AacEncoder.h"

#include <audioclient.h>
#include <audioclientactivationparams.h>
#include <mmdeviceapi.h>
#include <mfapi.h>
#include <mferror.h>
#include <mftransform.h>
#include <wmcodecdsp.h>
#include <wrl/implements.h>

#include <algorithm>
#include <deque>
#include <future>

namespace rec {

namespace {

using Microsoft::WRL::ClassicCom;
using Microsoft::WRL::FtmBase;
using Microsoft::WRL::RuntimeClass;
using Microsoft::WRL::RuntimeClassFlags;

class ActivateHandler
	: public RuntimeClass<RuntimeClassFlags<ClassicCom>, FtmBase, IActivateAudioInterfaceCompletionHandler> {
public:
	ActivateHandler() { done = CreateEventW(nullptr, TRUE, FALSE, nullptr); }
	~ActivateHandler() override { CloseHandle(done); }

	STDMETHOD(ActivateCompleted)(IActivateAudioInterfaceAsyncOperation* op) override {
		HRESULT act = E_FAIL;
		ComPtr<IUnknown> unk;
		HRESULT h = op->GetActivateResult(&act, &unk);
		result = FAILED(h) ? h : act;
		if (SUCCEEDED(result))
			unk.As(&client);
		SetEvent(done);
		return S_OK;
	}

	HANDLE done = nullptr;
	HRESULT result = E_PENDING;
	ComPtr<IAudioClient> client;
};

WAVEFORMATEX Pcm16() {
	WAVEFORMATEX f{};
	f.wFormatTag = WAVE_FORMAT_PCM;
	f.nChannels = AudioPipeline::kChannels;
	f.nSamplesPerSec = AudioPipeline::kSampleRate;
	f.wBitsPerSample = 16;
	f.nBlockAlign = f.nChannels * 2;
	f.nAvgBytesPerSec = f.nSamplesPerSec * f.nBlockAlign;
	return f;
}

/**
 * 一路音源。数据按 WASAPI 给的采集时间戳（QPC）放到录制时间轴上，而不是按「什么时候读到」：
 * 系统在开始采集时可能一次吐出一大段积压的数据，按到达顺序排会让整条音轨一直晚一截。
 */
struct Source {
	std::string name;
	ComPtr<IAudioClient> client;
	ComPtr<IAudioCaptureClient> capture;
	HANDLE event = nullptr;
	float volume = 1.0f;
	std::deque<int16_t> fifo; // 交错立体声
	int64_t fifoPos = 0;      // fifo 第一个采样在录制时间轴上的位置（采样帧）
	bool anchored = false;
	bool dead = false;
	int64_t firstLagMs = -1;  // 第一个包到手时比它的时间戳晚多少（诊断用）

	~Source() {
		if (client) client->Stop();
		if (event) CloseHandle(event);
	}

	HRESULT Begin(DWORD extraFlags) {
		WAVEFORMATEX f = Pcm16();
		event = CreateEventW(nullptr, FALSE, FALSE, nullptr);
		HRESULT hr = client->Initialize(AUDCLNT_SHAREMODE_SHARED,
		                                extraFlags | AUDCLNT_STREAMFLAGS_EVENTCALLBACK | AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM |
		                                	AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY,
		                                200 * 10000, 0, &f, nullptr);
		if (FAILED(hr)) return hr;
		if (FAILED(hr = client->SetEventHandle(event))) return hr;
		if (FAILED(hr = client->GetService(IID_PPV_ARGS(&capture)))) return hr;
		return client->Start();
	}

	int64_t WritePos() const { return fifoPos + (int64_t)(fifo.size() / AudioPipeline::kChannels); }

	void Read(int64_t startUs) {
		if (dead || !capture)
			return;
		const int64_t rate = AudioPipeline::kSampleRate;
		for (;;) {
			UINT32 next = 0;
			HRESULT hr = capture->GetNextPacketSize(&next);
			if (FAILED(hr)) {
				dead = true; // 设备拔掉了：这一路之后全是静音
				return;
			}
			if (next == 0)
				return;
			BYTE* data = nullptr;
			UINT32 frames = 0;
			DWORD flags = 0;
			UINT64 qpc100ns = 0;
			if (FAILED(capture->GetBuffer(&data, &frames, &flags, nullptr, &qpc100ns)))
				return;

			// 这个包第一个采样在时间轴上的位置；时间戳不可用 / 离谱时按到达时间倒推
			const int64_t nowPos = (NowUs() - startUs) * rate / 1000000;
			int64_t pos = nowPos - (int64_t)frames;
			if (qpc100ns && !(flags & AUDCLNT_BUFFERFLAGS_TIMESTAMP_ERROR)) {
				const int64_t stamped = ((int64_t)(qpc100ns / 10) - startUs) * rate / 1000000;
				if (stamped <= nowPos && nowPos - stamped < rate * 2)
					pos = stamped;
			}
			if (firstLagMs < 0)
				firstLagMs = (nowPos - pos) * 1000 / rate;

			const int64_t diff = pos - WritePos();
			if (!anchored || fifo.empty()) {
				// 空着的时候直接对到时间戳上（中间没声音的部分混音时自动补静音）
				if (!anchored || diff > 0) fifoPos = pos;
				anchored = true;
			} else if (diff > rate / 200 && diff < rate * 5) {
				fifo.insert(fifo.end(), (size_t)diff * AudioPipeline::kChannels, 0); // 中间断了一截
			} else if (diff >= rate * 5) {
				fifo.clear();
				fifoPos = pos;
			}
			// diff 为负（时间戳抖动 / 重叠）时照常接在后面，误差会在下次空闲时对齐回去

			const size_t n = (size_t)frames * AudioPipeline::kChannels;
			if (flags & AUDCLNT_BUFFERFLAGS_SILENT) {
				fifo.insert(fifo.end(), n, 0);
			} else {
				auto p = reinterpret_cast<const int16_t*>(data);
				fifo.insert(fifo.end(), p, p + n);
			}
			capture->ReleaseBuffer(frames);
		}
	}
};

} // namespace

struct AudioPipeline::Impl {
	AudioSettings settings;
	int64_t startUs = 0;
	PacketFn onPacket;
	LogFn log;
	std::thread thread;
	std::atomic<bool> stop{false};

	std::vector<std::unique_ptr<Source>> sources;
	AacEncoder aac;
	int64_t produced = 0; // 已混好的采样帧数

	bool Init(std::string& warnings) {
		if (settings.game) {
			if (WindowsBuild() < 19041 || !HasExport(L"mmdevapi.dll", "ActivateAudioInterfaceAsync")) {
				warnings += "game audio needs Windows 10 2004 or later; ";
			} else {
				AUDIOCLIENT_ACTIVATION_PARAMS params{};
				params.ActivationType = AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK;
				params.ProcessLoopbackParams.TargetProcessId = GetCurrentProcessId();
				params.ProcessLoopbackParams.ProcessLoopbackMode = PROCESS_LOOPBACK_MODE_INCLUDE_TARGET_PROCESS_TREE;
				PROPVARIANT pv{};
				pv.vt = VT_BLOB;
				pv.blob.cbSize = sizeof(params);
				pv.blob.pBlobData = reinterpret_cast<BYTE*>(&params);

				auto handler = Microsoft::WRL::Make<ActivateHandler>();
				ComPtr<IActivateAudioInterfaceAsyncOperation> op;
				HRESULT hr = ActivateAudioInterfaceAsync(VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK, __uuidof(IAudioClient), &pv,
				                                         handler.Get(), &op);
				if (SUCCEEDED(hr)) {
					WaitForSingleObject(handler->done, 5000);
					hr = handler->result;
				}
				if (SUCCEEDED(hr) && handler->client) {
					auto src = std::make_unique<Source>();
					src->name = "game";
					src->client = handler->client;
					src->volume = settings.gameVolume;
					hr = src->Begin(AUDCLNT_STREAMFLAGS_LOOPBACK);
					if (SUCCEEDED(hr))
						sources.push_back(std::move(src));
				}
				if (FAILED(hr))
					warnings += "game audio capture failed " + HrText(hr) + "; ";
			}
		}
		if (settings.mic) {
			ComPtr<IMMDeviceEnumerator> en;
			ComPtr<IMMDevice> dev;
			HRESULT hr = CoCreateInstance(__uuidof(MMDeviceEnumerator), nullptr, CLSCTX_ALL, IID_PPV_ARGS(&en));
			if (SUCCEEDED(hr) && !settings.micDevice.empty() &&
			    FAILED(en->GetDevice(settings.micDevice.c_str(), &dev)))
				warnings += "selected microphone not found, using the default one; ";
			if (SUCCEEDED(hr) && !dev)
				hr = en->GetDefaultAudioEndpoint(eCapture, eConsole, &dev);
			auto src = std::make_unique<Source>();
			if (SUCCEEDED(hr))
				hr = dev->Activate(__uuidof(IAudioClient), CLSCTX_ALL, nullptr, &src->client);
			if (SUCCEEDED(hr)) {
				src->name = "mic";
				src->volume = settings.micVolume;
				hr = src->Begin(0);
			}
			if (SUCCEEDED(hr))
				sources.push_back(std::move(src));
			else
				warnings += "microphone unavailable " + HrText(hr) + "; ";
		}
		if (sources.empty())
			return false;
		std::string err;
		if (!aac.Init(err)) {
			warnings += err + "; ";
			sources.clear();
			return false;
		}
		return true;
	}

	/** 把录制时钟走到 untilFrames，按时间轴混音并编码 */
	void MixUntil(int64_t untilFrames) {
		if (untilFrames <= produced)
			return;
		const size_t n = (size_t)(untilFrames - produced);
		std::vector<int32_t> acc(n * kChannels, 0);
		for (auto& src : sources) {
			auto& q = src->fifo;
			// 时间轴上已经过去的部分（来得太晚的包）丢掉
			if (src->fifoPos < produced) {
				const size_t late = std::min(q.size(), (size_t)(produced - src->fifoPos) * kChannels);
				q.erase(q.begin(), q.begin() + late);
				src->fifoPos = produced;
			}
			const int64_t skip = src->fifoPos - produced; // 这之前没有数据 = 静音
			if (skip >= (int64_t)n || q.empty())
				continue;
			const size_t from = (size_t)skip * kChannels;
			const size_t take = std::min(q.size(), n * kChannels - from);
			const float vol = src->volume;
			for (size_t i = 0; i < take; ++i)
				acc[from + i] += (int32_t)(q[i] * vol);
			q.erase(q.begin(), q.begin() + take);
			src->fifoPos += (int64_t)(take / kChannels);
		}
		std::vector<int16_t> pcm(acc.size());
		for (size_t i = 0; i < acc.size(); ++i)
			pcm[i] = (int16_t)std::clamp<int32_t>(acc[i], -32768, 32767);
		aac.Encode(pcm.data(), n, onPacket);
		produced = untilFrames;
	}

	int64_t ClockFrames() const { return (NowUs() - startUs) * kSampleRate / 1000000; }

	void Loop() {
		NameThread(L"Rockoon Recorder Audio");
		SetThreadPriority(GetCurrentThread(), THREAD_PRIORITY_ABOVE_NORMAL);
		std::vector<HANDLE> events;
		for (auto& s : sources)
			events.push_back(s->event);
		const int64_t latency = kSampleRate / 10; // 100 ms：给迟到的包留余地（只决定何时落盘，不影响位置）
		while (!stop.load()) {
			WaitForMultipleObjects((DWORD)events.size(), events.data(), FALSE, 20);
			for (auto& s : sources)
				s->Read(startUs);
			MixUntil(ClockFrames() - latency);
		}
		for (auto& s : sources)
			s->Read(startUs);
		MixUntil(ClockFrames());
		if (log)
			for (auto& s : sources)
				if (s->firstLagMs >= 0)
					log(LogLevel::Info, "Audio " + s->name + ": capture latency " + std::to_string(s->firstLagMs) + " ms (aligned by timestamp)");
		aac.Finish(onPacket);
		sources.clear();
	}
};

AudioPipeline::AudioPipeline() : m(std::make_unique<Impl>()) {}
AudioPipeline::~AudioPipeline() { Stop(); }

bool AudioPipeline::Start(const AudioSettings& s, int64_t startUs, PacketFn onPacket, LogFn log,
                          std::string& warnings) {
	Stop();
	m = std::make_unique<Impl>();
	m->settings = s;
	m->startUs = startUs;
	m->onPacket = std::move(onPacket);
	m->log = std::move(log);
	if (!s.game && !s.mic)
		return false;

	std::promise<std::pair<bool, std::string>> ready;
	auto fut = ready.get_future();
	Impl* impl = m.get();
	m->thread = std::thread([impl, ready = std::move(ready)]() mutable {
		CoInitializeEx(nullptr, COINIT_MULTITHREADED);
		std::string w;
		bool ok = impl->Init(w);
		ready.set_value({ok, w});
		if (ok)
			impl->Loop();
		impl->sources.clear();
		CoUninitialize();
	});
	auto [ok, w] = fut.get();
	warnings = w;
	if (!ok) {
		m->thread.join();
		return false;
	}
	return true;
}

void AudioPipeline::Stop() {
	if (!m || !m->thread.joinable())
		return;
	m->stop = true;
	m->thread.join();
}

} // namespace rec
