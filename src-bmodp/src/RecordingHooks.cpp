// RockoonIO 的游戏录制部分：读设置、热键、右上角 REC、把录制线程的消息转进游戏。
// 录制本身在 rec/ 下，跑在自己的线程上。

#include <windows.h>

#include <algorithm>
#include <cfloat>
#include <cmath>

#include "RockoonIO.h"
#include "imgui.h"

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

	m_Rec.mode = intProp("Mode", 0,
		"Recording mode: 0 = off, 1 = press the hotkey to start / stop, 2 = replay buffer (keeps the latest N minutes)");
	m_Rec.key = cfg->GetProperty(kCat, "ToggleKey");
	m_Rec.key->SetComment("Hotkey to start / stop recording (mode 1)");
	m_Rec.key->SetDefaultKey(CKKEY_F9);
	m_Rec.modifiers = intProp("ToggleModifiers", 0,
		"Modifiers that must be held with the hotkey: 1 = Ctrl, 2 = Shift, 4 = Alt (add them up, 0 = none)");
	m_Rec.indicator = boolProp("ShowIndicator", true, "Show REC in the top-right corner while recording (mode 1)");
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
	switch (m_Rec.mode ? m_Rec.mode->GetInteger() : 0)
	{
	case 1: return rec::Mode::Manual;
	case 2: return rec::Mode::Replay;
	default: return rec::Mode::Off;
	}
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
	const auto running = m_Recorder->GetMode();
	using State = rec::Recorder::State;

	// 模式改了：停掉正在跑的另一种
	if (state == State::Recording && running != mode)
	{
		m_Recorder->Stop();
		return;
	}

	if (mode == rec::Mode::Replay)
	{
		if (state == State::Idle && m_MenuReached && !m_ReplayTried)
		{
			m_ReplayTried = true;
			m_Recorder->Start(rec::Mode::Replay, GameWindow(), ReadRecordingSettings());
		}
		return;
	}

	if (mode == rec::Mode::Manual && m_BML->GetInputManager()->IsKeyPressed(m_Rec.key->GetKey()) &&
		RecModifiersMatch())
	{
		if (state == State::Recording)
			m_Recorder->Stop();
		else if (state == State::Idle)
			m_Recorder->Start(rec::Mode::Manual, GameWindow(), ReadRecordingSettings());
	}
}

bool RockoonIO::RecModifiersMatch()
{
	InputHook* in = m_BML->GetInputManager();
	const int want = m_Rec.modifiers ? m_Rec.modifiers->GetInteger() : 0;
	const bool ctrl = in->IsKeyDown(CKKEY_LCONTROL) || in->IsKeyDown(CKKEY_RCONTROL);
	const bool shift = in->IsKeyDown(CKKEY_LSHIFT) || in->IsKeyDown(CKKEY_RSHIFT);
	const bool alt = in->IsKeyDown(CKKEY_LMENU) || in->IsKeyDown(CKKEY_RMENU);
	// 要完全一致：设的是 F9 时按 Ctrl+F9 不触发，免得和别的模组的组合键撞上
	return ctrl == ((want & 1) != 0) && shift == ((want & 2) != 0) && alt == ((want & 4) != 0);
}

void RockoonIO::OnModifyConfig(const char* category, const char* key, IProperty* prop)
{
	if (!m_Recorder || strcmp(category, kCat) != 0)
		return;
	// 回放模式下改了画质 / 音频 / 目录：停掉，下一帧按新设置重开（缓冲大小变了会重新分配）
	m_ReplayTried = false;
	const bool cosmetic = strcmp(key, "ToggleKey") == 0 || strcmp(key, "ToggleModifiers") == 0 ||
		strcmp(key, "ShowIndicator") == 0 || strcmp(key, "Mode") == 0;
	if (!cosmetic && m_Recorder->GetMode() == rec::Mode::Replay)
		m_Recorder->Stop();
}

void RockoonIO::DrawRecIndicator()
{
	using State = rec::Recorder::State;
	const auto state = m_Recorder->GetState();
	if (m_Recorder->GetMode() != rec::Mode::Manual || !m_Rec.indicator->GetBoolean())
		return;
	if (state != State::Recording && state != State::Starting)
		return;

	ImGuiViewport* vp = ImGui::GetMainViewport();
	ImDrawList* dl = ImGui::GetForegroundDrawList();
	ImFont* font = ImGui::GetFont();
	if (!vp || !dl || !font)
		return;

	const float scale = std::max(0.6f, vp->Size.y / 1080.0f);
	const float size = 28.0f * scale;
	const double elapsed = m_Recorder->ElapsedSeconds();

	char text[32];
	if (state == State::Starting)
	{
		strcpy_s(text, "REC");
	}
	else
	{
		const int sec = (int)elapsed;
		if (sec >= 3600)
			sprintf_s(text, "REC %d:%02d:%02d", sec / 3600, sec / 60 % 60, sec % 60);
		else
			sprintf_s(text, "REC %02d:%02d", sec / 60, sec % 60);
	}

	const ImVec2 ts = font->CalcTextSizeA(size, FLT_MAX, 0.0f, text);
	const float pad = 12.0f * scale;
	const float dot = size * 0.3f;
	const float margin = 18.0f * scale;
	const float w = pad + dot * 2 + pad * 0.7f + ts.x + pad;
	const float h = ts.y + pad * 0.7f;
	const ImVec2 tl(vp->Pos.x + vp->Size.x - margin - w, vp->Pos.y + margin);

	dl->AddRectFilled(tl, ImVec2(tl.x + w, tl.y + h), IM_COL32(0, 0, 0, 150), h * 0.5f);
	// 录制中红点一秒闪一次；正在启动时是灰点
	const bool on = state == State::Recording && std::fmod(elapsed, 1.0) < 0.6;
	const ImU32 dotColor = state == State::Starting ? IM_COL32(160, 160, 160, 255)
	                                                : IM_COL32(235, 45, 45, on ? 255 : 110);
	dl->AddCircleFilled(ImVec2(tl.x + pad + dot, tl.y + h * 0.5f), dot, dotColor);
	dl->AddText(font, size, ImVec2(tl.x + pad + dot * 2 + pad * 0.7f, tl.y + (h - ts.y) * 0.5f),
		IM_COL32(255, 255, 255, 240), text);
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
