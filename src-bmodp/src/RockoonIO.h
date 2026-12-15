#include <BML/ExecuteBB.h>
#include <BML/Guids/Visuals.h>
#include <BML/IMod.h>
#include <BML/ScriptHelper.h>
#include <BML/Guids.h>

#include "FramePacer.h"
#include "MapLoader.h"
#include "rec/Recorder.h"

#include <deque>
#include <memory>
#include <mutex>

#define ENV_PREFIX "ROCKOON_"

class RockoonIO final : public IMod {
public:
	explicit RockoonIO(IBML* bml) : IMod(bml) {}
	const char* GetID() override { return "RockoonIO"; }
	const char* GetVersion() override { return "1.0.0"; }
	const char* GetName() override { return "RockoonIO Mod"; }
	const char* GetAuthor() override { return "Ghomist"; }
	const char* GetDescription() override { return "Rockoon specific mod"; }
	DECLARE_BML_VERSION;

	virtual void OnLoad() override;
	virtual void OnUnload() override;
	virtual void OnProcess() override;
	virtual void OnRender(CK_RENDER_FLAGS flags) override;
	virtual void OnPostStartMenu() override;
	virtual void OnPostExitLevel() override;
	virtual void OnModifyConfig(const char* category, const char* key, IProperty* prop) override;

private:
	inline static const wchar_t* E_MOTD = L"ROCKOON_MOTD";
	inline static const wchar_t* E_STARTUP = L"ROCKOON_STARTUP";
	inline static const wchar_t* E_MAP_ONLY = L"ROCKOON_MAP_ONLY";
	inline static const wchar_t* E_LEVEL_SLOT = L"ROCKOON_LEVEL_SLOT";
	/** TAS 编辑器启动游戏时带上：初始的回放帧率（之后通过共享内存随时改，见 FramePacer） */
	inline static const wchar_t* E_TAS_FPS = L"ROCKOON_TAS_FPS";

	std::wstring GetRockoonEnv(const wchar_t* name);
	void KeepCursorVisibleWhenInactive();

	/** 游戏是 TAS 编辑器启动的（带了 ROCKOON_TAS_FPS）：摆在编辑器里、只看不碰 */
	bool m_EditorHosted = false;
	ULONGLONG m_LastCursorCheck = 0;
	/** 上一个逻辑帧之后有没有渲染过；连续几帧都没渲染 = BallanceTAS 在快进（跳过渲染） */
	bool m_RenderedSinceProcess = true;
	int m_UnrenderedFrames = 0;

	bml::MapLoader m_MapLoader;
	rockoon::FramePacer m_Pacer;

	// ── 游戏录制（设置在 Recording 分类下，启动器「游戏录制」页改的也是这些） ──
	void InitRecordingConfig();
	rec::RecorderSettings ReadRecordingSettings();
	rec::Mode RecordingMode();
	HWND GameWindow();
	void ApplyRecordingMode();
	void DrawRecIndicator();
	/** 热键的修饰键（Ctrl / Shift / Alt）是否正好是设置的那几个 */
	bool RecModifiersMatch();
	/** toGame = false：只写日志（卸载时游戏界面已经没了） */
	void FlushRecorderMessages(bool toGame = true);

	std::unique_ptr<rec::Recorder> m_Recorder;
	std::mutex m_RecMsgLock;
	std::deque<std::pair<rec::LogLevel, std::string>> m_RecMsgs;
	bool m_MenuReached = false;
	/** 回放模式本次已经尝试启动过（失败了不每帧重试；改了设置再试） */
	bool m_ReplayTried = false;

	struct RecProps {
		IProperty* mode = nullptr;
		IProperty* key = nullptr;
		IProperty* modifiers = nullptr;
		IProperty* indicator = nullptr;
		IProperty* width = nullptr;
		IProperty* height = nullptr;
		IProperty* fps = nullptr;
		IProperty* bitrate = nullptr;
		IProperty* gameAudio = nullptr;
		IProperty* mic = nullptr;
		IProperty* micVolume = nullptr;
		IProperty* micDevice = nullptr;
		IProperty* outputDir = nullptr;
		IProperty* replayMinutes = nullptr;
	} m_Rec;
};
