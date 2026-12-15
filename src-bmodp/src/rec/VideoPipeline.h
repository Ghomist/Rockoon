#pragma once

// 视频链路：Windows.Graphics.Capture 抓游戏窗口 → D3D11 视频处理器缩放并转 NV12 → 硬件 H.264 编码。
//
// 全程在 GPU 上，游戏的渲染线程不参与：抓帧回调只做一次显存拷贝，编码在独立线程按固定帧率取最新一帧。
// 抓的是窗口合成后的画面（窗口化 / 无边框可用，独占全屏抓不到），所以游戏内 ImGui 画的东西也会入镜。

#include "Common.h"

#include <atomic>
#include <memory>
#include <thread>

namespace rec {

struct VideoSettings {
	int width = 0;  // 0 = 跟随游戏窗口
	int height = 0;
	int fps = 60;
	int bitrateKbps = 12000;
};

class VideoPipeline {
public:
	/** pts 为 90 kHz，从 0 开始 */
	using PacketFn = std::function<void(const uint8_t* data, size_t size, int64_t pts90k, bool key)>;

	VideoPipeline();
	~VideoPipeline();

	/**
	 * 在自己的线程上建好抓取与编码器（WinRT 需要 MTA），成功后开始按帧率出帧。
	 * startUs 返回录制起点（NowUs()）：等第一帧画面到了才定，视频第一帧就是时间 0；音频用同一个起点。
	 * outW / outH 返回实际输出尺寸。
	 */
	bool Start(HWND window, const VideoSettings& s, int64_t& startUs, PacketFn onPacket, LogFn log,
	           std::string& err, int& outW, int& outH);
	/** 停止出帧并冲掉编码器里剩下的帧 */
	void Stop();

	std::string EncoderName() const;
	bool Hardware() const;

	/** 当前系统能不能用 WGC（Windows 10 1903+ 且 API 可用） */
	static bool IsSupported();

private:
	struct Impl;
	std::unique_ptr<Impl> m;
};

} // namespace rec
