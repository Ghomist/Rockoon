// RockoonIO 的游戏录制部分（自动回放）：读设置、开 / 停回放缓冲、把录制线程的消息转进游戏。
// 录制本身在 rec/ 下，跑在自己的线程上。

#include <windows.h>

#include <algorithm>

#include "RockoonIO.h"

namespace {

constexpr const char* kCat = "Recording";

std::wstring GameRoot() {
	// Player.exe 在 <游戏根>\Bin 下
	wchar_t buf[MAX_PATH * 2];
	DWORD n = GetModuleFileNameW(nullptr, buf, (DWORD)std::size(buf));
	std::wstring p(buf, n);
	for (int i = 0; i < 2; ++i) {
		auto cut = p.find_last_of(L"\\/");
		if (cut == std::wstring::npos)
			break;
		p.resize(cut);
	}
	return p;
}

} // namespace

void RockoonIO::InitRecordingConfig()
{
	IConfig* cfg = GetConfig();
	cfg->SetCategoryComment(kCat, "Game recording (also editable on the Game Recording page in Rockoon)");

	auto intProp = [&](const char* key, int def, const char* comment) {
		IProperty* p = cfg->GetProperty(kCat, key);
		p->SetComment(comment);
		p->SetDefaultInteger(def);
		return p;
	};
	auto boolProp = [&](const char* key, bool def, const char* comment) {
		IProperty* p = cfg->GetProperty(kCat, key);
		p->SetComment(comment);
		p->SetDefaultBoolean(def);
		return p;
	};

	// 以前的 1 = 按键启停已经去掉，按关闭处理（不会让老配置突然开始持续录制）
	m_Rec.mode = intProp("Mode", 0,
		"Replay buffer: 0 = off, 2 = on (always records the latest N minutes; export clips in Rockoon)");
	m_Rec.width = intProp("Width", 0, "Output width in pixels, 0 = follow the game window");
	m_Rec.height = intProp("Height", 0, "Output height in pixels, 0 = follow the game window");
	m_Rec.fps = intProp("FrameRate", 60, "Frames per second");
	m_Rec.bitrate = intProp("Bitrate", 12000, "Video bitrate in kbps");
	m_Rec.gameAudio = boolProp("GameAudio", true, "Record the game's own sound");
	m_Rec.mic = boolProp("Microphone", false, "Record the default microphone");
	m_Rec.micVolume = cfg->GetProperty(kCat, "MicVolume");
	m_Rec.micVolume->SetComment("Microphone volume, 0 ~ 2");
	m_Rec.micVolume->SetDefaultFloat(1.0f);
	m_Rec.micDevice = cfg->GetProperty(kCat, "MicDevice");
	m_Rec.micDevice->SetComment("Microphone device id; empty = the system default");
	m_Rec.micDevice->SetDefaultString("");
	m_Rec.outputDir = cfg->GetProperty(kCat, "OutputDir");
	m_Rec.outputDir->SetComment("Output folder; empty = <game folder>/.rockoon/recordings, relative paths start at the game folder");
	m_Rec.outputDir->SetDefaultString("");
	m_Rec.replayMinutes = intProp("ReplayMinutes", 120,
		"Replay buffer length in minutes (mode 2); the buffer file is allocated on disk up front");
}

rec::Mode RockoonIO::RecordingMode()
{
	return m_Rec.mode && m_Rec.mode->GetInteger() == 2 ? rec::Mode::Replay : rec::Mode::Off;
}

rec::RecorderSettings RockoonIO::ReadRecordingSettings()
{
	rec::RecorderSettings s;
	s.video.width = std::max(0, m_Rec.width->GetInteger());
	s.video.height = std::max(0, m_Rec.height->GetInteger());
	s.video.fps = std::clamp(m_Rec.fps->GetInteger(), 10, 240);
	s.video.bitrateKbps = std::clamp(m_Rec.bitrate->GetInteger(), 500, 200000);
	s.audio.game = m_Rec.gameAudio->GetBoolean();
	s.audio.mic = m_Rec.mic->GetBoolean();
	s.audio.micVolume = std::clamp(m_Rec.micVolume->GetFloat(), 0.0f, 2.0f);
	s.audio.micDevice = rec::Utf8ToWide(m_Rec.micDevice->GetString() ? m_Rec.micDevice->GetString() : "");
	s.replayMinutes = std::clamp(m_Rec.replayMinutes->GetInteger(), 1, 24 * 60);

	std::wstring dir = rec::Utf8ToWide(m_Rec.outputDir->GetString() ? m_Rec.outputDir->GetString() : "");
	while (!dir.empty() && (dir.back() == L'\\' || dir.back() == L'/' || dir.back() == L' '))
		dir.pop_back();
	const std::wstring root = GameRoot();
	if (dir.empty())
		dir = root + L"\\.rockoon\\recordings";
	else if (!(dir.size() > 1 && (dir[1] == L':' || (dir[0] == L'\\' && dir[1] == L'\\'))))
		dir = root + L"\\" + dir; // 相对路径按游戏根目录算
	for (auto& c : dir)
		if (c == L'/') c = L'\\';
	s.outputDir = dir;
	return s;
}

HWND RockoonIO::GameWindow()
{
	if (auto* rc = m_BML->GetRenderContext())
		if (HWND w = (HWND)rc->GetWindowHandle())
			return w;
	return (HWND)m_BML->GetCKContext()->GetMainWindow();
}

void RockoonIO::ApplyRecordingMode()
{
	const rec::Mode mode = RecordingMode();
	const auto state = m_Recorder->GetState();
	using State = rec::Recorder::State;

	if (mode != rec::Mode::Replay)
	{
		if (state == State::Recording)
			m_Recorder->Stop();
		return;
	}
	if (state == State::Idle && m_MenuReached && !m_ReplayTried)
	{
		m_ReplayTried = true;
		m_Recorder->Start(rec::Mode::Replay, GameWindow(), ReadRecordingSettings());
	}
}

void RockoonIO::OnModifyConfig(const char* category, const char* key, IProperty* prop)
{
	if (!m_Recorder || strcmp(category, kCat) != 0)
		return;
	// 回放模式下改了画质 / 音频 / 目录：停掉，下一帧按新设置重开（缓冲大小变了会重新分配）
	m_ReplayTried = false;
	if (strcmp(key, "Mode") != 0 && m_Recorder->GetMode() == rec::Mode::Replay)
		m_Recorder->Stop();
}

void RockoonIO::FlushRecorderMessages(bool toGame)
{
	std::deque<std::pair<rec::LogLevel, std::string>> msgs;
	{
		std::lock_guard lk(m_RecMsgLock);
		msgs.swap(m_RecMsgs);
	}
	for (auto& [level, text] : msgs)
	{
		if (!toGame)
		{
			if (level == rec::LogLevel::Error) GetLogger()->Error("%s", text.c_str());
			else if (level == rec::LogLevel::Warn) GetLogger()->Warn("%s", text.c_str());
			else GetLogger()->Info("%s", text.c_str());
			continue;
		}
		switch (level)
		{
		case rec::LogLevel::Error:
			GetLogger()->Error("%s", text.c_str());
			m_BML->SendIngameMessage(("\x1b[31m[Rockoon] " + text + "\x1b[0m").c_str());
			break;
		case rec::LogLevel::Warn:
			GetLogger()->Warn("%s", text.c_str());
			m_BML->SendIngameMessage(("\x1b[33m[Rockoon] " + text + "\x1b[0m").c_str());
			break;
		default:
			GetLogger()->Info("%s", text.c_str());
			m_BML->SendIngameMessage(("\x1b[32m[Rockoon] " + text + "\x1b[0m").c_str());
			break;
		}
	}
}
