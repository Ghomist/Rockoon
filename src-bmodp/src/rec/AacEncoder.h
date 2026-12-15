#pragma once

// AAC-LC 编码（系统自带的 Media Foundation AAC 编码器，同步 MFT）。输入 48 kHz 立体声 16 位 PCM。

#include "Common.h"

#include <mfapi.h>
#include <mferror.h>
#include <mftransform.h>
#include <wmcodecdsp.h>

namespace rec {

class AacEncoder {
public:
	static constexpr int kSampleRate = 48000;
	static constexpr int kChannels = 2;
	static constexpr uint32_t kBitrate = 160000;
	using PacketFn = std::function<void(const uint8_t* data, size_t size)>;

	bool Init(std::string& err) {
		HRESULT hr = CoCreateInstance(CLSID_AACMFTEncoder, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(&m_Mft));
		if (FAILED(hr)) {
			err = "AAC encoder unavailable " + HrText(hr);
			return false;
		}
		ComPtr<IMFMediaType> in, out;
		MFCreateMediaType(&in);
		in->SetGUID(MF_MT_MAJOR_TYPE, MFMediaType_Audio);
		in->SetGUID(MF_MT_SUBTYPE, MFAudioFormat_PCM);
		in->SetUINT32(MF_MT_AUDIO_BITS_PER_SAMPLE, 16);
		in->SetUINT32(MF_MT_AUDIO_SAMPLES_PER_SECOND, kSampleRate);
		in->SetUINT32(MF_MT_AUDIO_NUM_CHANNELS, kChannels);
		in->SetUINT32(MF_MT_AUDIO_BLOCK_ALIGNMENT, kChannels * 2);
		in->SetUINT32(MF_MT_AUDIO_AVG_BYTES_PER_SECOND, kSampleRate * kChannels * 2);

		MFCreateMediaType(&out);
		out->SetGUID(MF_MT_MAJOR_TYPE, MFMediaType_Audio);
		out->SetGUID(MF_MT_SUBTYPE, MFAudioFormat_AAC);
		out->SetUINT32(MF_MT_AUDIO_BITS_PER_SAMPLE, 16);
		out->SetUINT32(MF_MT_AUDIO_SAMPLES_PER_SECOND, kSampleRate);
		out->SetUINT32(MF_MT_AUDIO_NUM_CHANNELS, kChannels);
		out->SetUINT32(MF_MT_AUDIO_AVG_BYTES_PER_SECOND, kBitrate / 8);
		out->SetUINT32(MF_MT_AAC_PAYLOAD_TYPE, 0); // 裸 AAC 帧
		out->SetUINT32(MF_MT_AAC_AUDIO_PROFILE_LEVEL_INDICATION, 0x29);

		hr = m_Mft->SetInputType(0, in.Get(), 0);
		if (SUCCEEDED(hr))
			hr = m_Mft->SetOutputType(0, out.Get(), 0);
		if (FAILED(hr)) {
			// 另一种顺序
			hr = m_Mft->SetOutputType(0, out.Get(), 0);
			if (SUCCEEDED(hr))
				hr = m_Mft->SetInputType(0, in.Get(), 0);
		}
		if (FAILED(hr)) {
			err = "AAC encoder rejected the format " + HrText(hr);
			return false;
		}
		MFT_OUTPUT_STREAM_INFO info{};
		m_Mft->GetOutputStreamInfo(0, &info);
		m_OutSize = info.cbSize ? info.cbSize : 8192;
		m_Mft->ProcessMessage(MFT_MESSAGE_NOTIFY_BEGIN_STREAMING, 0);
		m_Mft->ProcessMessage(MFT_MESSAGE_NOTIFY_START_OF_STREAM, 0);
		return true;
	}

	void Encode(const int16_t* pcm, size_t frames, const PacketFn& out) {
		if (!m_Mft || frames == 0)
			return;
		const DWORD bytes = (DWORD)(frames * kChannels * 2);
		ComPtr<IMFMediaBuffer> buf;
		ComPtr<IMFSample> s;
		MFCreateMemoryBuffer(bytes, &buf);
		BYTE* p = nullptr;
		buf->Lock(&p, nullptr, nullptr);
		memcpy(p, pcm, bytes);
		buf->Unlock();
		buf->SetCurrentLength(bytes);
		MFCreateSample(&s);
		s->AddBuffer(buf.Get());
		s->SetSampleTime(m_Frames * 10000000LL / kSampleRate);
		s->SetSampleDuration((LONGLONG)frames * 10000000LL / kSampleRate);
		m_Frames += (int64_t)frames;
		if (m_Mft->ProcessInput(0, s.Get(), 0) == MF_E_NOTACCEPTING) {
			Drain(out);
			m_Mft->ProcessInput(0, s.Get(), 0);
		}
		Drain(out);
	}

	void Finish(const PacketFn& out) {
		if (!m_Mft)
			return;
		m_Mft->ProcessMessage(MFT_MESSAGE_COMMAND_DRAIN, 0);
		Drain(out);
		m_Mft.Reset();
	}

private:
	void Drain(const PacketFn& out) {
		for (;;) {
			ComPtr<IMFSample> s;
			ComPtr<IMFMediaBuffer> b;
			MFCreateSample(&s);
			MFCreateMemoryBuffer(m_OutSize, &b);
			s->AddBuffer(b.Get());
			MFT_OUTPUT_DATA_BUFFER ob{};
			ob.pSample = s.Get();
			DWORD status = 0;
			HRESULT hr = m_Mft->ProcessOutput(0, 1, &ob, &status);
			if (ob.pEvents) ob.pEvents->Release();
			if (FAILED(hr))
				return;
			ComPtr<IMFMediaBuffer> c;
			if (SUCCEEDED(s->ConvertToContiguousBuffer(&c))) {
				BYTE* p = nullptr;
				DWORD len = 0;
				if (SUCCEEDED(c->Lock(&p, nullptr, &len))) {
					if (len && out) out(p, len);
					c->Unlock();
				}
			}
		}
	}

	ComPtr<IMFTransform> m_Mft;
	DWORD m_OutSize = 8192;
	int64_t m_Frames = 0;
};

} // namespace rec
