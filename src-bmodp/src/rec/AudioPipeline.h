#pragma once

// 音频链路：游戏自己的声音（进程回环，Windows 10 2004+）+ 麦克风 → 按录制时钟混音 → AAC-LC 48 kHz 立体声。
//
// 进程回环只抓本进程（游戏）发出的声音，别的程序、系统提示音都不会录进去。
// 没声音时回环不给数据，所以混音以录制起点为时钟：到点了哪路没数据就补静音，音画始终对齐。

#include "Common.h"

#include <atomic>
#include <memory>
#include <thread>

namespace rec {

struct AudioSettings {
	bool game = true;
	bool mic = false;
	float gameVolume = 1.0f;
	float micVolume = 1.0f;
	/** 麦克风的设备 ID（IMMDevice::GetId）；空 = 系统默认录音设备 */
	std::wstring micDevice;
};

class AudioPipeline {
public:
	static constexpr int kSampleRate = 48000;
	static constexpr int kChannels = 2;
	static constexpr uint32_t kBitrate = 160000;

	/** 一帧 AAC（1024 个采样） */
	using PacketFn = std::function<void(const uint8_t* data, size_t size)>;

	AudioPipeline();
	~AudioPipeline();

	/**
	 * 打开音源并开始混音编码。返回 false = 一路音源都没有（不录音轨）；
	 * 某一路打不开只记警告（warnings），另一路照录。
	 */
	bool Start(const AudioSettings& s, int64_t startUs, PacketFn onPacket, LogFn log, std::string& warnings);
	void Stop();

private:
	struct Impl;
	std::unique_ptr<Impl> m;
};

} // namespace rec
