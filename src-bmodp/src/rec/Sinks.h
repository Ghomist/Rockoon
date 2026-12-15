#pragma once

// 录制结果的去处：
// - FileSink：按键启停模式，直接写一个分片 MP4；
// - RingSink：自动回放模式，写进预先分配好的环形缓冲文件，写满后覆盖最旧的分片。
//
// ── 回放缓冲格式（Go 侧 internal/recording 按同一格式读，改动两边一起改）──────────
//
// <输出目录>/.replay/replay.ring     一个预分配的大文件
//   [0, 4096)      文件头（小端）：
//     0  char[8] "RKRING01"   8  u32 version=1   12 u32 dataOffset=4096
//     16 u64 capacity（数据区字节数）  24 u64 tail（最旧记录在数据区的偏移）
//     32 u64 head（下一条写入的偏移）  40 u64 count（有效记录数）
//     48 u64 nextSeq   56 i64 windowMs（保留时长）   64 u32 crc32(头部 [0,64))
//   [4096, 4096+capacity)  数据区：一条条记录首尾相接，写到末尾放不下就回到 0：
//     记录头 64 字节：0 u32 magic "RKRC"  4 u32 type（1 = 分片，2 = 回绕标记）
//       8 u64 seq  16 i64 sessionId  24 i64 startMs（Unix 毫秒）  32 u32 durationMs
//       36 u32 payloadSize  40 u32 payloadCrc  44..60 保留  60 u32 crc32(记录头 [0,60))
//     之后是 payloadSize 字节的分片（moof + mdat）。
//     末尾剩余空间 < 64 字节时不写回绕标记，读的一方同样视为回绕。
// <输出目录>/.replay/sessions/<sessionId>.init   每次游戏会话的初始化段（ftyp + moov）
//
// 先写记录、再写文件头：中途崩溃时文件头还是旧的，新记录被忽略，不会读到半截数据。

#include "Common.h"
#include "Mp4Mux.h"

#include <condition_variable>
#include <deque>
#include <thread>

namespace rec {

/** 单线程的写盘队列：封装 / 编码线程只管把数据丢进来，写盘不拖慢它们 */
class IoQueue {
public:
	IoQueue();
	~IoQueue();
	void Post(std::function<void()> job);
	/** 等队列里的活都干完 */
	void Drain();

private:
	void Run();
	std::mutex m_Lock;
	std::condition_variable m_Cv;
	std::deque<std::function<void()>> m_Jobs;
	bool m_Busy = false;
	bool m_Quit = false;
	std::thread m_Thread;
};

class FileSink {
public:
	bool Open(const std::wstring& path, std::string& err);
	void WriteInit(const std::vector<uint8_t>& init, size_t mehdOffset);
	void WriteFragment(const Fragment& f);
	/** 回填总时长后关闭；一帧都没写就删掉空文件。返回是否留下了文件 */
	bool Close();
	const std::wstring& Path() const { return m_Path; }

private:
	HANDLE m_File = INVALID_HANDLE_VALUE;
	std::wstring m_Path;
	uint64_t m_MehdAt = 0;
	bool m_HasInit = false;
	int64_t m_EndUs = 0;
};

class RingSink {
public:
	static constexpr uint32_t kHeaderSize = 4096;
	static constexpr uint32_t kRecordHeader = 64;

	/** 打开（或按新容量重建）缓冲文件；已有内容在容量不变时保留 */
	bool Open(const std::wstring& dir, uint64_t capacity, int64_t windowMs, std::string& err, LogFn log);
	void BeginSession(int64_t sessionId, const std::vector<uint8_t>& init);
	void Append(int64_t sessionId, int64_t sessionStartMs, const Fragment& f);
	void Close();

	/** 按设置算缓冲文件大小（Go / 前端用同一公式显示） */
	static uint64_t CapacityFor(int videoKbps, bool audio, int minutes);

private:
	struct Rec {
		uint64_t off;
		uint64_t size; // 含记录头
		int64_t session;
		int64_t startMs;
		uint32_t durMs;
	};

	bool WriteAt(uint64_t dataOff, const void* p, size_t n);
	void WriteHeader();
	void Evict(int64_t nowMs);
	void CleanupSessions();
	bool LoadExisting();

	HANDLE m_File = INVALID_HANDLE_VALUE;
	std::wstring m_Dir;
	uint64_t m_Capacity = 0;
	int64_t m_WindowMs = 0;
	uint64_t m_Head = 0;
	uint64_t m_NextSeq = 1;
	std::deque<Rec> m_Recs;
	int m_AppendsSinceCleanup = 0;
	LogFn m_Log;
};

} // namespace rec
