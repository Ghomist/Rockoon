#include "Recorder.h"

#include "Mp4Mux.h"
#include "Sinks.h"

#include <mfapi.h>
#include <shlobj.h>

namespace rec {

struct Recorder::Session {
	Mode mode = Mode::Off;
	VideoPipeline video;
	AudioPipeline audio;
	Mp4Mux mux;
	FileSink file;
	RingSink ring;
	int64_t sessionId = 0;
	int64_t startUnixMs = 0;

	// 封装器开始前（还不知道输出尺寸 / 有没有音轨）先攒着的包
	std::mutex lock;
	bool muxReady = false;
	struct PendingVideo {
		std::vector<uint8_t> data;
		int64_t pts;
		bool key;
	};
	std::vector<PendingVideo> pendingVideo;
	std::vector<std::vector<uint8_t>> pendingAudio;

	// 最后声明：析构时最先停（写盘线程退出后才关文件）
	std::unique_ptr<IoQueue> io = std::make_unique<IoQueue>();

	void OnVideo(const uint8_t* p, size_t n, int64_t pts, bool key) {
		{
			std::lock_guard lk(lock);
			if (!muxReady) {
				pendingVideo.push_back({std::vector<uint8_t>(p, p + n), pts, key});
				return;
			}
		}
		mux.PushVideo(p, n, pts, key);
	}

	void OnAudio(const uint8_t* p, size_t n) {
		{
			std::lock_guard lk(lock);
			if (!muxReady) {
				pendingAudio.emplace_back(p, p + n);
				return;
			}
		}
		mux.PushAudio(p, n);
	}

	void BeginMux(const MuxConfig& cfg) {
		mux.Begin(
			cfg,
			[this](std::vector<uint8_t>&& init, size_t mehd) {
				auto data = std::make_shared<std::vector<uint8_t>>(std::move(init));
				io->Post([this, data, mehd] {
					if (mode == Mode::Manual)
						file.WriteInit(*data, mehd);
					else
						ring.BeginSession(sessionId, *data);
				});
			},
			[this](Fragment&& f) {
				auto frag = std::make_shared<Fragment>(std::move(f));
				io->Post([this, frag] {
					if (mode == Mode::Manual)
						file.WriteFragment(*frag);
					else
						ring.Append(sessionId, startUnixMs, *frag);
				});
			});
		std::lock_guard lk(lock);
		for (auto& a : pendingAudio)
			mux.PushAudio(a.data(), a.size());
		for (auto& v : pendingVideo)
			mux.PushVideo(v.data.data(), v.data.size(), v.pts, v.key);
		pendingAudio.clear();
		pendingVideo.clear();
		muxReady = true;
	}
};

Recorder::Recorder(LogFn log) : m_Log(std::move(log)), m_Thread([this] { Run(); }) {}

Recorder::~Recorder() {
	StopAndWait();
	{
		std::lock_guard lk(m_Lock);
		m_Quit = true;
	}
	m_Cv.notify_all();
	if (m_Thread.joinable())
		m_Thread.join();
}

void Recorder::Post(std::function<void()> job) {
	{
		std::lock_guard lk(m_Lock);
		m_Jobs.push_back(std::move(job));
	}
	m_Cv.notify_all();
}

void Recorder::Run() {
	NameThread(L"Rockoon Recorder");
	CoInitializeEx(nullptr, COINIT_MULTITHREADED);
	for (;;) {
		std::function<void()> job;
		{
			std::unique_lock lk(m_Lock);
			m_Cv.wait(lk, [this] { return m_Quit || !m_Jobs.empty(); });
			if (m_Jobs.empty())
				break;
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
	CoUninitialize();
}

void Recorder::Start(Mode mode, HWND window, const RecorderSettings& s) {
	if (mode == Mode::Off)
		return;
	State expected = State::Idle;
	if (!m_State.compare_exchange_strong(expected, State::Starting))
		return;
	m_Mode = mode;
	Post([this, mode, window, s] { DoStart(mode, window, s); });
}

void Recorder::Stop() {
	State expected = State::Recording;
	if (!m_State.compare_exchange_strong(expected, State::Stopping))
		return;
	Post([this] { DoStop(); });
}

void Recorder::StopAndWait() {
	Post([this] {
		if (m_Session) {
			m_State = State::Stopping;
			DoStop();
		}
	});
	std::unique_lock lk(m_Lock);
	m_Cv.wait(lk, [this] { return m_Jobs.empty() && !m_Busy; });
}

double Recorder::ElapsedSeconds() const {
	if (m_State.load() != State::Recording)
		return 0.0;
	return (double)(NowUs() - m_StartUs.load()) / 1000000.0;
}

static std::wstring TimestampName() {
	SYSTEMTIME t;
	GetLocalTime(&t);
	wchar_t buf[64];
	swprintf_s(buf, L"Ballance_%04d-%02d-%02d_%02d-%02d-%02d.mp4", t.wYear, t.wMonth, t.wDay, t.wHour, t.wMinute,
	           t.wSecond);
	return buf;
}

void Recorder::DoStart(Mode mode, HWND window, RecorderSettings s) {
	// 先确认系统组件齐全再碰 Media Foundation（它们是延迟加载的，缺了直接调用会崩）
	if (!VideoPipeline::IsSupported()) {
		if (m_Log) m_Log(LogLevel::Error, "Recording failed: screen capture needs Windows 10 1903 or later");
		m_Mode = Mode::Off;
		m_State = State::Idle;
		return;
	}
	auto fail = [&](const std::string& why) {
		if (m_Log) m_Log(LogLevel::Error, "Recording failed: " + why);
		m_Session.reset();
		MFShutdown();
		m_Mode = Mode::Off;
		m_State = State::Idle;
	};
	MFStartup(MF_VERSION, MFSTARTUP_LITE);
	if (!window || !IsWindow(window)) {
		fail("game window not found");
		return;
	}

	int dirErr = SHCreateDirectoryExW(nullptr, s.outputDir.c_str(), nullptr);
	if (dirErr != ERROR_SUCCESS && dirErr != ERROR_ALREADY_EXISTS && dirErr != ERROR_FILE_EXISTS) {
		fail("cannot create " + WideToUtf8(s.outputDir));
		return;
	}

	m_Session = std::make_unique<Session>();
	Session* ss = m_Session.get();
	ss->mode = mode;
	ss->sessionId = ss->startUnixMs = UnixMs();

	std::string err;
	if (mode == Mode::Manual) {
		if (!ss->file.Open(s.outputDir + L"\\" + TimestampName(), err)) {
			fail(err);
			return;
		}
	} else {
		int minutes = s.replayMinutes < 1 ? 1 : s.replayMinutes;
		uint64_t capacity = RingSink::CapacityFor(s.video.bitrateKbps, s.audio.game || s.audio.mic, minutes);
		if (!ss->ring.Open(s.outputDir + L"\\.replay", capacity, (int64_t)minutes * 60000, err, m_Log)) {
			fail(err);
			return;
		}
	}

	// 先开视频：它等到第一帧画面才定起点（startUs），音频再用同一个起点，两条轨都从 0 开始
	int64_t startUs = 0;
	int w = 0, h = 0;
	if (!ss->video.Start(
			window, s.video, startUs,
			[ss](const uint8_t* p, size_t n, int64_t pts, bool key) { ss->OnVideo(p, n, pts, key); }, m_Log, err, w,
			h)) {
		ss->io->Drain();
		if (mode == Mode::Manual)
			ss->file.Close();
		else
			ss->ring.Close();
		fail(err);
		return;
	}

	std::string warnings;
	bool hasAudio = ss->audio.Start(
		s.audio, startUs, [ss](const uint8_t* p, size_t n) { ss->OnAudio(p, n); }, m_Log, warnings);
	if (!warnings.empty() && m_Log)
		m_Log(LogLevel::Warn, "Audio: " + warnings);

	MuxConfig cfg;
	cfg.width = w;
	cfg.height = h;
	cfg.fps = s.video.fps;
	cfg.hasAudio = hasAudio;
	cfg.sampleRate = AudioPipeline::kSampleRate;
	cfg.channels = AudioPipeline::kChannels;
	cfg.audioBitrate = AudioPipeline::kBitrate;
	ss->BeginMux(cfg);

	m_StartUs = startUs;
	m_State = State::Recording;
	if (m_Log) {
		char buf[160];
		sprintf_s(buf, "%dx%d @ %d fps, %d kbps, %s", w, h, s.video.fps, s.video.bitrateKbps,
		          ss->video.EncoderName().c_str());
		m_Log(LogLevel::Info,
		      std::string(mode == Mode::Manual ? "Recording started: " : "Replay buffer started: ") + buf);
	}
}

void Recorder::DoStop() {
	Session* ss = m_Session.get();
	if (!ss) {
		m_State = State::Idle;
		return;
	}
	ss->video.Stop();
	ss->audio.Stop();
	ss->mux.Finish();
	ss->io->Drain();
	const int64_t us = ss->mux.WrittenUs();
	if (ss->mode == Mode::Manual) {
		bool kept = ss->file.Close();
		if (m_Log) {
			if (kept) {
				const std::wstring& path = ss->file.Path();
				std::wstring name = path.substr(path.find_last_of(L"\\/") + 1);
				char dur[32];
				int sec = (int)(us / 1000000);
				sprintf_s(dur, " (%02d:%02d)", sec / 60, sec % 60);
				m_Log(LogLevel::Info, "Recording saved: " + WideToUtf8(name) + dur);
			} else {
				m_Log(LogLevel::Warn, "Recording stopped: no frames were captured");
			}
		}
	} else {
		ss->ring.Close();
		if (m_Log) m_Log(LogLevel::Info, "Replay buffer stopped");
	}
	m_Session.reset();
	MFShutdown();
	m_Mode = Mode::Off;
	m_State = State::Idle;
}

} // namespace rec
