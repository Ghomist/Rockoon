#include "Sinks.h"

#include <cstring>
#include <set>

namespace rec {

uint32_t Crc32(const void* data, size_t size, uint32_t crc) {
	static uint32_t table[256];
	static bool ready = [] {
		for (uint32_t i = 0; i < 256; ++i) {
			uint32_t c = i;
			for (int k = 0; k < 8; ++k)
				c = (c & 1) ? 0xEDB88320u ^ (c >> 1) : c >> 1;
			table[i] = c;
		}
		return true;
	}();
	(void)ready;
	crc = ~crc;
	auto p = static_cast<const uint8_t*>(data);
	for (size_t i = 0; i < size; ++i)
		crc = table[(crc ^ p[i]) & 0xFF] ^ (crc >> 8);
	return ~crc;
}

// ── IoQueue ────────────────────────────────────────────────

IoQueue::IoQueue() : m_Thread([this] { Run(); }) {}

IoQueue::~IoQueue() {
	{
		std::lock_guard lk(m_Lock);
		m_Quit = true;
	}
	m_Cv.notify_all();
	if (m_Thread.joinable())
		m_Thread.join();
}

void IoQueue::Post(std::function<void()> job) {
	{
		std::lock_guard lk(m_Lock);
		m_Jobs.push_back(std::move(job));
	}
	m_Cv.notify_all();
}

void IoQueue::Drain() {
	std::unique_lock lk(m_Lock);
	m_Cv.wait(lk, [this] { return m_Jobs.empty() && !m_Busy; });
}

void IoQueue::Run() {
	NameThread(L"Rockoon Recorder IO");
	for (;;) {
		std::function<void()> job;
		{
			std::unique_lock lk(m_Lock);
			m_Cv.wait(lk, [this] { return m_Quit || !m_Jobs.empty(); });
			if (m_Jobs.empty())
				return; // m_Quit 且没活了
			job = std::move(m_Jobs.front());
			m_Jobs.pop_front();
			m_Busy = true;
		}
		job();
		{
			std::lock_guard lk(m_Lock);
			m_Busy = false;
		}
		m_Cv.notify_all();
	}
}

// ── FileSink ───────────────────────────────────────────────

static bool WriteAll(HANDLE f, const void* p, size_t n) {
	auto b = static_cast<const uint8_t*>(p);
	while (n > 0) {
		DWORD chunk = n > (1u << 30) ? (1u << 30) : (DWORD)n, done = 0;
		if (!WriteFile(f, b, chunk, &done, nullptr) || done == 0)
			return false;
		b += done;
		n -= done;
	}
	return true;
}

bool FileSink::Open(const std::wstring& path, std::string& err) {
	m_Path = path;
	m_File = CreateFileW(path.c_str(), GENERIC_READ | GENERIC_WRITE, FILE_SHARE_READ, nullptr, CREATE_ALWAYS,
	                     FILE_ATTRIBUTE_NORMAL, nullptr);
	if (m_File == INVALID_HANDLE_VALUE) {
		err = "cannot create " + WideToUtf8(path) + " (error " + std::to_string(GetLastError()) + ")";
		return false;
	}
	return true;
}

void FileSink::WriteInit(const std::vector<uint8_t>& init, size_t mehdOffset) {
	if (m_File == INVALID_HANDLE_VALUE)
		return;
	m_MehdAt = mehdOffset;
	m_HasInit = WriteAll(m_File, init.data(), init.size());
}

void FileSink::WriteFragment(const Fragment& f) {
	if (m_File == INVALID_HANDLE_VALUE || !m_HasInit)
		return;
	WriteAll(m_File, f.data.data(), f.data.size());
	m_EndUs = f.startUs + f.durationUs;
}

bool FileSink::Close() {
	if (m_File == INVALID_HANDLE_VALUE)
		return false;
	bool keep = m_HasInit && m_EndUs > 0;
	if (keep) {
		uint8_t be[8];
		Mp4Mux::PatchMehd(be, uint64_t(m_EndUs / 1000));
		LARGE_INTEGER at;
		at.QuadPart = (LONGLONG)m_MehdAt;
		if (SetFilePointerEx(m_File, at, nullptr, FILE_BEGIN))
			WriteAll(m_File, be, 8);
		FlushFileBuffers(m_File);
	}
	CloseHandle(m_File);
	m_File = INVALID_HANDLE_VALUE;
	if (!keep)
		DeleteFileW(m_Path.c_str());
	return keep;
}

// ── RingSink ───────────────────────────────────────────────

namespace {

void PutU32(uint8_t* p, uint32_t v) { memcpy(p, &v, 4); }
void PutU64(uint8_t* p, uint64_t v) { memcpy(p, &v, 8); }
uint32_t GetU32(const uint8_t* p) { uint32_t v; memcpy(&v, p, 4); return v; }
uint64_t GetU64(const uint8_t* p) { uint64_t v; memcpy(&v, p, 8); return v; }

constexpr uint32_t kRecMagic = 0x43524B52; // "RKRC"
constexpr uint32_t kTypeFragment = 1;
constexpr uint32_t kTypeWrap = 2;

bool ReadAt(HANDLE f, uint64_t off, void* p, size_t n) {
	OVERLAPPED ov{};
	ov.Offset = (DWORD)off;
	ov.OffsetHigh = (DWORD)(off >> 32);
	DWORD done = 0;
	return ReadFile(f, p, (DWORD)n, &done, &ov) && done == n;
}

} // namespace

uint64_t RingSink::CapacityFor(int videoKbps, bool audio, int minutes) {
	// 码率是编码器的目标平均值，留 20% 余量给峰值和封装开销
	double kbps = (double)videoKbps + (audio ? 192.0 : 0.0);
	double bytes = kbps * 1000.0 / 8.0 * (double)minutes * 60.0 * 1.2;
	const double minBytes = 64.0 * 1024 * 1024;
	if (bytes < minBytes) bytes = minBytes;
	return ((uint64_t)bytes + 0xFFFF) & ~0xFFFFull; // 64 KB 对齐
}

bool RingSink::WriteAt(uint64_t dataOff, const void* p, size_t n) {
	OVERLAPPED ov{};
	uint64_t off = dataOff + kHeaderSize;
	ov.Offset = (DWORD)off;
	ov.OffsetHigh = (DWORD)(off >> 32);
	DWORD done = 0;
	return WriteFile(m_File, p, (DWORD)n, &done, &ov) && done == n;
}

void RingSink::WriteHeader() {
	uint8_t h[68] = {};
	memcpy(h, "RKRING01", 8);
	PutU32(h + 8, 1);
	PutU32(h + 12, kHeaderSize);
	PutU64(h + 16, m_Capacity);
	PutU64(h + 24, m_Recs.empty() ? m_Head : m_Recs.front().off);
	PutU64(h + 32, m_Head);
	PutU64(h + 40, m_Recs.size());
	PutU64(h + 48, m_NextSeq);
	PutU64(h + 56, (uint64_t)m_WindowMs);
	PutU32(h + 64, Crc32(h, 64));
	OVERLAPPED ov{};
	DWORD done = 0;
	WriteFile(m_File, h, sizeof(h), &done, &ov);
}

bool RingSink::LoadExisting() {
	uint8_t h[68];
	if (!ReadAt(m_File, 0, h, sizeof(h)))
		return false;
	if (memcmp(h, "RKRING01", 8) != 0 || GetU32(h + 8) != 1 || Crc32(h, 64) != GetU32(h + 64))
		return false;
	if (GetU32(h + 12) != kHeaderSize || GetU64(h + 16) != m_Capacity)
		return false;

	uint64_t off = GetU64(h + 24);
	uint64_t count = GetU64(h + 40);
	m_NextSeq = GetU64(h + 48);
	m_Head = GetU64(h + 32);
	if (off > m_Capacity || m_Head > m_Capacity)
		return false;

	for (uint64_t i = 0; i < count; ++i) {
		if (m_Capacity - off < kRecordHeader)
			off = 0;
		uint8_t r[kRecordHeader];
		if (!ReadAt(m_File, kHeaderSize + off, r, sizeof(r)))
			break;
		if (GetU32(r) != kRecMagic || Crc32(r, 60) != GetU32(r + 60))
			break;
		if (GetU32(r + 4) == kTypeWrap) {
			off = 0;
			--i;
			continue;
		}
		Rec rec;
		rec.off = off;
		rec.size = kRecordHeader + GetU32(r + 36);
		rec.session = (int64_t)GetU64(r + 16);
		rec.startMs = (int64_t)GetU64(r + 24);
		rec.durMs = GetU32(r + 32);
		if (rec.off + rec.size > m_Capacity)
			break;
		m_Recs.push_back(rec);
		off += rec.size;
	}
	// 读到的最后一条之后就是写入位置（文件头里的 head 应当与之一致；不一致时以实际读到的为准）
	if (!m_Recs.empty())
		m_Head = m_Recs.back().off + m_Recs.back().size;
	else
		m_Head = 0;
	return true;
}

bool RingSink::Open(const std::wstring& dir, uint64_t capacity, int64_t windowMs, std::string& err, LogFn log) {
	m_Dir = dir;
	m_Capacity = capacity;
	m_WindowMs = windowMs;
	m_Log = std::move(log);
	m_Recs.clear();
	m_Head = 0;
	m_NextSeq = 1;

	CreateDirectoryW(dir.c_str(), nullptr);
	SetFileAttributesW(dir.c_str(), FILE_ATTRIBUTE_HIDDEN);
	CreateDirectoryW((dir + L"\\sessions").c_str(), nullptr);

	const std::wstring path = dir + L"\\replay.ring";
	m_File = CreateFileW(path.c_str(), GENERIC_READ | GENERIC_WRITE, FILE_SHARE_READ, nullptr, OPEN_ALWAYS,
	                     FILE_ATTRIBUTE_NORMAL, nullptr);
	if (m_File == INVALID_HANDLE_VALUE) {
		err = "cannot open " + WideToUtf8(path) + " (error " + std::to_string(GetLastError()) + ")";
		return false;
	}

	LARGE_INTEGER size{};
	GetFileSizeEx(m_File, &size);
	const uint64_t want = kHeaderSize + capacity;
	bool keep = (uint64_t)size.QuadPart == want && LoadExisting();
	if (!keep) {
		m_Recs.clear();
		m_Head = 0;
		m_NextSeq = 1;
		// 预先占好整块空间：之后只在里面覆盖写，文件不再增长，也就不会越写越碎
		ULARGE_INTEGER freeBytes{};
		GetDiskFreeSpaceExW(dir.c_str(), &freeBytes, nullptr, nullptr);
		uint64_t need = want > (uint64_t)size.QuadPart ? want - (uint64_t)size.QuadPart : 0;
		if (need > 0 && freeBytes.QuadPart < need + 512ull * 1024 * 1024) {
			err = "not enough disk space for the replay buffer (" + std::to_string(want >> 20) + " MB needed)";
			CloseHandle(m_File);
			m_File = INVALID_HANDLE_VALUE;
			return false;
		}
		LARGE_INTEGER end;
		end.QuadPart = (LONGLONG)want;
		if (!SetFilePointerEx(m_File, end, nullptr, FILE_BEGIN) || !SetEndOfFile(m_File)) {
			err = "cannot allocate the replay buffer (error " + std::to_string(GetLastError()) + ")";
			CloseHandle(m_File);
			m_File = INVALID_HANDLE_VALUE;
			return false;
		}
		if (m_Log)
			m_Log(LogLevel::Info, "Replay buffer allocated: " + std::to_string(want >> 20) + " MB");
	}
	WriteHeader();
	CleanupSessions();
	return true;
}

void RingSink::BeginSession(int64_t sessionId, const std::vector<uint8_t>& init) {
	std::wstring base = m_Dir + L"\\sessions\\" + std::to_wstring(sessionId);
	std::wstring tmp = base + L".init.tmp";
	HANDLE f = CreateFileW(tmp.c_str(), GENERIC_WRITE, 0, nullptr, CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, nullptr);
	if (f == INVALID_HANDLE_VALUE)
		return;
	bool ok = WriteAll(f, init.data(), init.size());
	FlushFileBuffers(f);
	CloseHandle(f);
	if (ok)
		MoveFileExW(tmp.c_str(), (base + L".init").c_str(), MOVEFILE_REPLACE_EXISTING);
	else
		DeleteFileW(tmp.c_str());
}

void RingSink::Evict(int64_t nowMs) {
	while (!m_Recs.empty() && m_WindowMs > 0 &&
	       m_Recs.front().startMs + (int64_t)m_Recs.front().durMs < nowMs - m_WindowMs)
		m_Recs.pop_front();
}

void RingSink::Append(int64_t sessionId, int64_t sessionStartMs, const Fragment& f) {
	if (m_File == INVALID_HANDLE_VALUE)
		return;
	const uint64_t size = kRecordHeader + f.data.size();
	if (size > m_Capacity / 4)
		return; // 单个分片不该这么大；宁可丢这一段也不把整个缓冲冲掉

	if (m_Head + size > m_Capacity) {
		// 放不下了：写回绕标记，从头开始。数据区末尾（head 之后）剩下的都是最旧的记录，一并丢弃
		while (!m_Recs.empty() && m_Recs.front().off >= m_Head)
			m_Recs.pop_front();
		if (m_Capacity - m_Head >= kRecordHeader) {
			uint8_t w[kRecordHeader] = {};
			PutU32(w, kRecMagic);
			PutU32(w + 4, kTypeWrap);
			PutU64(w + 8, m_NextSeq);
			PutU32(w + 60, Crc32(w, 60));
			WriteAt(m_Head, w, sizeof(w));
		}
		m_Head = 0;
	}
	// 覆盖掉 [head, head+size) 里的旧记录
	while (!m_Recs.empty() && m_Recs.front().off >= m_Head && m_Recs.front().off < m_Head + size)
		m_Recs.pop_front();

	Rec rec;
	rec.off = m_Head;
	rec.size = size;
	rec.session = sessionId;
	rec.startMs = sessionStartMs + f.startUs / 1000;
	rec.durMs = (uint32_t)(f.durationUs / 1000);

	std::vector<uint8_t> buf(size);
	uint8_t* r = buf.data();
	PutU32(r, kRecMagic);
	PutU32(r + 4, kTypeFragment);
	PutU64(r + 8, m_NextSeq++);
	PutU64(r + 16, (uint64_t)rec.session);
	PutU64(r + 24, (uint64_t)rec.startMs);
	PutU32(r + 32, rec.durMs);
	PutU32(r + 36, (uint32_t)f.data.size());
	PutU32(r + 40, Crc32(f.data.data(), f.data.size()));
	PutU32(r + 60, Crc32(r, 60));
	memcpy(r + kRecordHeader, f.data.data(), f.data.size());

	if (!WriteAt(m_Head, buf.data(), buf.size()))
		return;
	m_Head += size;
	m_Recs.push_back(rec);
	Evict(rec.startMs + rec.durMs);
	WriteHeader();

	if (++m_AppendsSinceCleanup >= 60) {
		m_AppendsSinceCleanup = 0;
		CleanupSessions();
	}
}

void RingSink::CleanupSessions() {
	// 删掉缓冲里已经没有分片的会话的初始化段（当前会话的初始化段一定还有分片引用或刚写下）
	std::set<int64_t> alive;
	for (auto& r : m_Recs)
		alive.insert(r.session);
	WIN32_FIND_DATAW fd;
	HANDLE h = FindFirstFileW((m_Dir + L"\\sessions\\*.init").c_str(), &fd);
	if (h == INVALID_HANDLE_VALUE)
		return;
	const int64_t recent = UnixMs() - 10 * 60 * 1000;
	do {
		int64_t id = _wtoi64(fd.cFileName);
		// 新会话的初始化段可能先于第一个分片写下，近 10 分钟的不删
		if (id > 0 && !alive.count(id) && id < recent)
			DeleteFileW((m_Dir + L"\\sessions\\" + fd.cFileName).c_str());
	} while (FindNextFileW(h, &fd));
	FindClose(h);
}

void RingSink::Close() {
	if (m_File == INVALID_HANDLE_VALUE)
		return;
	WriteHeader();
	FlushFileBuffers(m_File);
	CloseHandle(m_File);
	m_File = INVALID_HANDLE_VALUE;
}

} // namespace rec
