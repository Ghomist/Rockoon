#include "Mp4Mux.h"

#include <cstring>

namespace rec {

namespace {

/** 大端字节写入 + 盒子嵌套（结束时回填长度） */
class Writer {
public:
	std::vector<uint8_t> buf;
	std::vector<size_t> stack;

	void u8(uint8_t v) { buf.push_back(v); }
	void u16(uint16_t v) { u8(uint8_t(v >> 8)); u8(uint8_t(v)); }
	void u24(uint32_t v) { u8(uint8_t(v >> 16)); u16(uint16_t(v)); }
	void u32(uint32_t v) { u16(uint16_t(v >> 16)); u16(uint16_t(v)); }
	void u64(uint64_t v) { u32(uint32_t(v >> 32)); u32(uint32_t(v)); }
	void fourcc(const char* s) { buf.insert(buf.end(), s, s + 4); }
	void bytes(const void* p, size_t n) {
		auto b = static_cast<const uint8_t*>(p);
		buf.insert(buf.end(), b, b + n);
	}
	void zeros(size_t n) { buf.insert(buf.end(), n, 0); }

	void begin(const char* type) {
		stack.push_back(buf.size());
		u32(0);
		fourcc(type);
	}
	void full(const char* type, uint8_t version, uint32_t flags) {
		begin(type);
		u8(version);
		u24(flags);
	}
	void end() {
		size_t start = stack.back();
		stack.pop_back();
		patch32(start, uint32_t(buf.size() - start));
	}
	void patch32(size_t at, uint32_t v) {
		buf[at] = uint8_t(v >> 24);
		buf[at + 1] = uint8_t(v >> 16);
		buf[at + 2] = uint8_t(v >> 8);
		buf[at + 3] = uint8_t(v);
	}
	void matrix() {
		const uint32_t m[9] = {0x00010000, 0, 0, 0, 0x00010000, 0, 0, 0, 0x40000000};
		for (uint32_t v : m) u32(v);
	}
};

/** Annex-B 字节流按起始码切成 NAL 单元 */
template <typename F>
void ForEachNal(const uint8_t* data, size_t size, F&& fn) {
	size_t i = 0;
	auto findStart = [&](size_t from, size_t& codeLen) -> size_t {
		for (size_t p = from; p + 3 <= size; ++p) {
			if (data[p] == 0 && data[p + 1] == 0) {
				if (data[p + 2] == 1) { codeLen = 3; return p; }
				if (p + 4 <= size && data[p + 2] == 0 && data[p + 3] == 1) { codeLen = 4; return p; }
			}
		}
		codeLen = 0;
		return size;
	};
	size_t codeLen = 0;
	size_t start = findStart(0, codeLen);
	if (start == size) {
		// 没有起始码：当成一个 NAL
		if (size) fn(data, size);
		return;
	}
	i = start + codeLen;
	while (i < size) {
		size_t nextLen = 0;
		size_t next = findStart(i, nextLen);
		size_t end = next;
		// 去掉 NAL 尾部的 0（trailing_zero_8bits）
		while (end > i && data[end - 1] == 0) --end;
		if (end > i) fn(data + i, end - i);
		if (next == size) break;
		i = next + nextLen;
	}
}

} // namespace

void Mp4Mux::Begin(const MuxConfig& cfg, InitFn onInit, FragmentFn onFragment) {
	std::lock_guard lk(m_Lock);
	m_Cfg = cfg;
	m_OnInit = std::move(onInit);
	m_OnFragment = std::move(onFragment);
	m_InitWritten = false;
	m_Sps.clear();
	m_Pps.clear();
	m_Video.clear();
	m_Cuts.clear();
	m_Audio.clear();
	m_AudioFramesWritten = 0;
	m_LastVideoPts = -1;
	m_Sequence = 0;
	m_WrittenUs = 0;
}

void Mp4Mux::PushVideo(const uint8_t* data, size_t size, int64_t pts90k, bool keyframe) {
	std::lock_guard lk(m_Lock);

	VideoSample s;
	s.pts = pts90k;
	s.key = keyframe;
	bool hasIdr = false;
	ForEachNal(data, size, [&](const uint8_t* nal, size_t n) {
		uint8_t type = nal[0] & 0x1F;
		switch (type) {
		case 7: m_Sps.assign(nal, nal + n); return;  // SPS / PPS 放进 avcC
		case 8: m_Pps.assign(nal, nal + n); return;
		case 9: return;                              // AUD 不要
		case 5: hasIdr = true; break;
		default: break;
		}
		uint32_t len = (uint32_t)n;
		uint8_t be[4] = {uint8_t(len >> 24), uint8_t(len >> 16), uint8_t(len >> 8), uint8_t(len)};
		s.avcc.insert(s.avcc.end(), be, be + 4);
		s.avcc.insert(s.avcc.end(), nal, nal + n);
	});
	s.key = s.key || hasIdr;
	if (s.avcc.empty())
		return;

	// 时间戳必须递增（编码器偶尔会吐出同一时刻的两帧）
	if (m_LastVideoPts >= 0 && s.pts <= m_LastVideoPts)
		s.pts = m_LastVideoPts + 1;
	m_LastVideoPts = s.pts;

	if (!m_InitWritten) {
		// 第一个关键帧之前的帧没法解码，丢掉；拿到 SPS/PPS 才能写初始化段
		if (!s.key || m_Sps.empty() || m_Pps.empty())
			return;
		WriteInit();
	}

	if (s.key && !m_Video.empty())
		m_Cuts.push_back(s.pts);
	m_Video.push_back(std::move(s));
	TryFlush(false);
}

void Mp4Mux::PushAudio(const uint8_t* data, size_t size) {
	std::lock_guard lk(m_Lock);
	if (!m_Cfg.hasAudio || size == 0)
		return;
	m_Audio.emplace_back(data, data + size);
	if (m_InitWritten)
		TryFlush(false);
}

void Mp4Mux::Finish() {
	std::lock_guard lk(m_Lock);
	if (!m_InitWritten || m_Video.empty())
		return;
	TryFlush(true);
	if (m_Video.empty())
		return;
	int64_t frame = Mp4Mux::kVideoTimescale / (m_Cfg.fps > 0 ? m_Cfg.fps : 60);
	FlushFragment(m_Video.back().pts + frame, true);
}

void Mp4Mux::TryFlush(bool force) {
	const int64_t sr = m_Cfg.sampleRate;
	while (!m_Cuts.empty()) {
		const int64_t cut = m_Cuts.front();
		bool ready = force || !m_Cfg.hasAudio;
		if (!ready) {
			// 已到的音频是否覆盖到切点
			const int64_t audioEnd = (m_AudioFramesWritten + (int64_t)m_Audio.size()) * 1024;
			ready = audioEnd * (int64_t)kVideoTimescale >= cut * sr;
		}
		// 音频卡住了（设备没了之类）：最多等视频再走 1 秒，不让分片无限堆积
		if (!ready && !m_Video.empty() && m_Video.back().pts - cut > (int64_t)kVideoTimescale)
			ready = true;
		if (!ready)
			return;
		m_Cuts.erase(m_Cuts.begin());
		FlushFragment(cut, false);
	}
}

int64_t Mp4Mux::WrittenUs() const {
	std::lock_guard lk(m_Lock);
	return m_WrittenUs;
}

void Mp4Mux::PatchMehd(uint8_t* at, uint64_t durationMs) {
	for (int i = 0; i < 8; ++i)
		at[i] = uint8_t(durationMs >> (56 - 8 * i));
}

void Mp4Mux::WriteInit() {
	Writer w;
	w.begin("ftyp");
	w.fourcc("isom");
	w.u32(0x200);
	w.fourcc("isom");
	w.fourcc("iso5");
	w.fourcc("iso6");
	w.fourcc("avc1");
	w.fourcc("mp41");
	w.end();

	w.begin("moov");
	{
		w.full("mvhd", 0, 0);
		w.u32(0);
		w.u32(0);
		w.u32(kMovieTimescale);
		w.u32(0); // 时长在 mehd 里
		w.u32(0x00010000);
		w.u16(0x0100);
		w.zeros(10);
		w.matrix();
		w.zeros(24);
		w.u32(m_Cfg.hasAudio ? 3 : 2);
		w.end();

		auto trak = [&](uint32_t id, bool video) {
			w.begin("trak");
			w.full("tkhd", 0, 3);
			w.u32(0);
			w.u32(0);
			w.u32(id);
			w.u32(0);
			w.u32(0);
			w.zeros(8);
			w.u16(0);
			w.u16(video ? 0 : 1);
			w.u16(video ? 0 : 0x0100);
			w.u16(0);
			w.matrix();
			w.u32(video ? uint32_t(m_Cfg.width) << 16 : 0);
			w.u32(video ? uint32_t(m_Cfg.height) << 16 : 0);
			w.end();

			w.begin("mdia");
			w.full("mdhd", 0, 0);
			w.u32(0);
			w.u32(0);
			w.u32(video ? kVideoTimescale : uint32_t(m_Cfg.sampleRate));
			w.u32(0);
			w.u16(0x55C4); // und
			w.u16(0);
			w.end();

			w.full("hdlr", 0, 0);
			w.u32(0);
			w.fourcc(video ? "vide" : "soun");
			w.zeros(12);
			const char* name = video ? "Rockoon Video" : "Rockoon Audio";
			w.bytes(name, strlen(name) + 1);
			w.end();

			w.begin("minf");
			if (video) {
				w.full("vmhd", 0, 1);
				w.zeros(8);
				w.end();
			} else {
				w.full("smhd", 0, 0);
				w.zeros(4);
				w.end();
			}
			w.begin("dinf");
			w.full("dref", 0, 0);
			w.u32(1);
			w.full("url ", 0, 1);
			w.end();
			w.end();
			w.end();

			w.begin("stbl");
			w.full("stsd", 0, 0);
			w.u32(1);
			if (video) {
				w.begin("avc1");
				w.zeros(6);
				w.u16(1);
				w.zeros(16);
				w.u16(uint16_t(m_Cfg.width));
				w.u16(uint16_t(m_Cfg.height));
				w.u32(0x00480000);
				w.u32(0x00480000);
				w.u32(0);
				w.u16(1);
				w.zeros(32);
				w.u16(0x0018);
				w.u16(0xFFFF);

				w.begin("avcC");
				w.u8(1);
				w.u8(m_Sps.size() > 1 ? m_Sps[1] : 100);
				w.u8(m_Sps.size() > 2 ? m_Sps[2] : 0);
				w.u8(m_Sps.size() > 3 ? m_Sps[3] : 40);
				w.u8(0xFF); // 4 字节长度前缀
				w.u8(0xE1);
				w.u16(uint16_t(m_Sps.size()));
				w.bytes(m_Sps.data(), m_Sps.size());
				w.u8(1);
				w.u16(uint16_t(m_Pps.size()));
				w.bytes(m_Pps.data(), m_Pps.size());
				uint8_t profile = m_Sps.size() > 1 ? m_Sps[1] : 0;
				if (profile == 100 || profile == 110 || profile == 122 || profile == 144) {
					w.u8(0xFD); // chroma_format_idc = 1 (4:2:0)
					w.u8(0xF8); // bit_depth_luma_minus8 = 0
					w.u8(0xF8); // bit_depth_chroma_minus8 = 0
					w.u8(0);
				}
				w.end();

				// BT.709 有限范围（与视频处理器的输出一致）
				w.begin("colr");
				w.fourcc("nclx");
				w.u16(1);
				w.u16(1);
				w.u16(1);
				w.u8(0);
				w.end();
				w.end();
			} else {
				w.begin("mp4a");
				w.zeros(6);
				w.u16(1);
				w.zeros(8);
				w.u16(uint16_t(m_Cfg.channels));
				w.u16(16);
				w.u16(0);
				w.u16(0);
				w.u32(uint32_t(m_Cfg.sampleRate) << 16);

				// AudioSpecificConfig：AAC-LC
				static const int rates[] = {96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350};
				int idx = 3;
				for (int i = 0; i < 13; ++i)
					if (rates[i] == m_Cfg.sampleRate) idx = i;
				uint8_t asc[2] = {
					uint8_t((2 << 3) | (idx >> 1)),
					uint8_t(((idx & 1) << 7) | (m_Cfg.channels << 3))};

				w.full("esds", 0, 0);
				w.u8(0x03); // ES_Descriptor
				w.u8(3 + (2 + 17) + (2 + 1));
				w.u16(0);
				w.u8(0);
				w.u8(0x04); // DecoderConfigDescriptor
				w.u8(13 + 2 + 2);
				w.u8(0x40); // MPEG-4 Audio
				w.u8(0x15); // AudioStream
				w.u24(0);
				w.u32(m_Cfg.audioBitrate);
				w.u32(m_Cfg.audioBitrate);
				w.u8(0x05); // DecoderSpecificInfo
				w.u8(2);
				w.bytes(asc, 2);
				w.u8(0x06); // SLConfigDescriptor
				w.u8(1);
				w.u8(0x02);
				w.end();
				w.end();
			}
			w.end(); // stsd

			for (const char* empty : {"stts", "stsc", "stco"}) {
				w.full(empty, 0, 0);
				w.u32(0);
				w.end();
			}
			w.full("stsz", 0, 0);
			w.u32(0);
			w.u32(0);
			w.end();
			w.end(); // stbl
			w.end(); // minf
			w.end(); // mdia
			w.end(); // trak
		};
		trak(1, true);
		if (m_Cfg.hasAudio)
			trak(2, false);
	}

	size_t mehdOffset = 0;
	w.begin("mvex");
	w.full("mehd", 1, 0);
	mehdOffset = w.buf.size();
	w.u64(0);
	w.end();
	for (uint32_t id = 1; id <= (m_Cfg.hasAudio ? 2u : 1u); ++id) {
		w.full("trex", 0, 0);
		w.u32(id);
		w.u32(1);
		w.u32(0);
		w.u32(0);
		w.u32(0);
		w.end();
	}
	w.end(); // mvex
	w.end(); // moov

	m_InitWritten = true;
	if (m_OnInit)
		m_OnInit(std::move(w.buf), mehdOffset);
}

void Mp4Mux::FlushFragment(int64_t cutPts90k, bool final) {
	// 本分片的视频：切点之前的帧（后面的属于下一个分片）
	size_t videoCount = 0;
	while (videoCount < m_Video.size() && m_Video[videoCount].pts < cutPts90k)
		++videoCount;
	if (videoCount == 0)
		return;

	// 本分片带的音频：时间早于切点的 AAC 帧（结束时全部带上）
	const int64_t sr = m_Cfg.sampleRate;
	size_t audioCount = 0;
	if (m_Cfg.hasAudio) {
		for (; audioCount < m_Audio.size(); ++audioCount) {
			int64_t k = m_AudioFramesWritten + (int64_t)audioCount;
			if (!final && k * 1024 * (int64_t)kVideoTimescale >= cutPts90k * sr)
				break;
		}
	}

	size_t videoBytes = 0, audioBytes = 0;
	for (size_t i = 0; i < videoCount; ++i) videoBytes += m_Video[i].avcc.size();
	for (size_t i = 0; i < audioCount; ++i) audioBytes += m_Audio[i].size();

	Writer w;
	w.begin("moof");
	w.full("mfhd", 0, 0);
	w.u32(++m_Sequence);
	w.end();

	// 视频 traf
	w.begin("traf");
	w.full("tfhd", 0, 0x020000); // default-base-is-moof
	w.u32(1);
	w.end();
	w.full("tfdt", 1, 0);
	w.u64(uint64_t(m_Video.front().pts));
	w.end();
	w.full("trun", 0, 0x000701);
	w.u32(uint32_t(videoCount));
	size_t videoOffsetAt = w.buf.size();
	w.u32(0);
	for (size_t i = 0; i < videoCount; ++i) {
		int64_t next = i + 1 < videoCount ? m_Video[i + 1].pts : cutPts90k;
		int64_t dur = next - m_Video[i].pts;
		w.u32(uint32_t(dur > 0 ? dur : 1));
		w.u32(uint32_t(m_Video[i].avcc.size()));
		w.u32(m_Video[i].key ? 0x02000000 : 0x01010000);
	}
	w.end();
	w.end();

	size_t audioOffsetAt = 0;
	if (audioCount > 0) {
		w.begin("traf");
		w.full("tfhd", 0, 0x020000);
		w.u32(2);
		w.end();
		w.full("tfdt", 1, 0);
		w.u64(uint64_t(m_AudioFramesWritten * 1024));
		w.end();
		w.full("trun", 0, 0x000301);
		w.u32(uint32_t(audioCount));
		audioOffsetAt = w.buf.size();
		w.u32(0);
		for (size_t i = 0; i < audioCount; ++i) {
			w.u32(1024);
			w.u32(uint32_t(m_Audio[i].size()));
		}
		w.end();
		w.end();
	}
	w.end(); // moof

	size_t moofSize = w.buf.size();
	w.patch32(videoOffsetAt, uint32_t(moofSize + 8));
	if (audioOffsetAt)
		w.patch32(audioOffsetAt, uint32_t(moofSize + 8 + videoBytes));

	w.u32(uint32_t(8 + videoBytes + audioBytes));
	w.fourcc("mdat");
	w.buf.reserve(w.buf.size() + videoBytes + audioBytes);
	for (size_t i = 0; i < videoCount; ++i) w.bytes(m_Video[i].avcc.data(), m_Video[i].avcc.size());
	for (size_t i = 0; i < audioCount; ++i) w.bytes(m_Audio[i].data(), m_Audio[i].size());

	Fragment f;
	f.startUs = m_Video.front().pts * 1000000 / kVideoTimescale;
	f.durationUs = (cutPts90k - m_Video.front().pts) * 1000000 / kVideoTimescale;
	f.data = std::move(w.buf);
	m_WrittenUs = f.startUs + f.durationUs;

	m_Video.erase(m_Video.begin(), m_Video.begin() + videoCount);
	m_Audio.erase(m_Audio.begin(), m_Audio.begin() + audioCount);
	m_AudioFramesWritten += (int64_t)audioCount;

	if (m_OnFragment)
		m_OnFragment(std::move(f));
}

} // namespace rec
