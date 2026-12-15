#pragma once

// 分片 MP4（fMP4）封装：H.264 + AAC-LC。
//
// 选分片 MP4 是因为：
// - 游戏崩了 / 被强关时，已写下的分片照样能播（普通 MP4 的 moov 在最后，没写完整个文件就废了）；
// - 回放缓冲按分片存，启动器导出时只要拼「初始化段 + 选中的分片」，不用重新封装。
//
// 视频时间基 90 kHz，音频 48 kHz；每个分片从一个关键帧开始。没有 B 帧（编码器设了低延迟），
// 所以 PTS = DTS，不需要 ctts / 编辑列表。

#include <cstdint>
#include <functional>
#include <mutex>
#include <vector>

namespace rec {

struct MuxConfig {
	int width = 0;
	int height = 0;
	int fps = 60;
	bool hasAudio = false;
	int sampleRate = 48000;
	int channels = 2;
	uint32_t audioBitrate = 160000;
};

struct Fragment {
	std::vector<uint8_t> data; // moof + mdat
	int64_t startUs = 0;       // 相对本次录制开始
	int64_t durationUs = 0;
};

class Mp4Mux {
public:
	static constexpr uint32_t kVideoTimescale = 90000;
	static constexpr uint32_t kMovieTimescale = 1000;

	using InitFn = std::function<void(std::vector<uint8_t>&& init, size_t mehdOffset)>;
	using FragmentFn = std::function<void(Fragment&&)>;

	void Begin(const MuxConfig& cfg, InitFn onInit, FragmentFn onFragment);
	/** 一个访问单元（Annex-B 字节流），pts 用 90 kHz */
	void PushVideo(const uint8_t* data, size_t size, int64_t pts90k, bool keyframe);
	/** 一帧 AAC 原始数据（1024 个采样） */
	void PushAudio(const uint8_t* data, size_t size);
	/** 写出最后一个分片 */
	void Finish();

	/** 已写出的时长（微秒） */
	int64_t WrittenUs() const;

	/** 把初始化段里 mehd 的总时长（毫秒）改成 durationMs；offset 是 InitFn 给的 mehdOffset */
	static void PatchMehd(uint8_t* at, uint64_t durationMs);

private:
	struct VideoSample {
		std::vector<uint8_t> avcc;
		int64_t pts;
		bool key;
	};

	void WriteInit();
	/** 把切点之前的视频和时间早于切点的音频写成一个分片 */
	void FlushFragment(int64_t cutPts90k, bool final);
	/**
	 * 写出能写的分片：音频要等追上切点再切（音频比视频晚约 100 ms 才到），
	 * 这样每个分片里的音视频覆盖同一段时间，从缓冲中间导出也不会错位。
	 */
	void TryFlush(bool force);

	mutable std::mutex m_Lock;
	MuxConfig m_Cfg;
	InitFn m_OnInit;
	FragmentFn m_OnFragment;

	bool m_InitWritten = false;
	std::vector<uint8_t> m_Sps, m_Pps;
	std::vector<VideoSample> m_Video;
	std::vector<int64_t> m_Cuts; // 待切的位置（各关键帧的 pts）
	std::vector<std::vector<uint8_t>> m_Audio;
	int64_t m_AudioFramesWritten = 0; // 已写进分片的 AAC 帧数（决定音频 tfdt）
	int64_t m_LastVideoPts = -1;
	uint32_t m_Sequence = 0;
	int64_t m_WrittenUs = 0;
};

} // namespace rec
