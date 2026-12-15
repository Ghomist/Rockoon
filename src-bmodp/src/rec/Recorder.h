#pragma once

// 录制总控：把视频、音频、封装、写盘串起来。
//
// 启动 / 停止都在一条控制线程上做（建 D3D 设备、开编码器要几十到几百毫秒），游戏线程只发命令、
// 读状态，按下热键时不会卡一下。

#include "AudioPipeline.h"
#include "Common.h"
#include "VideoPipeline.h"

#include <atomic>
#include <condition_variable>
#include <deque>
#include <memory>
#include <thread>

namespace rec {

enum class Mode { Off = 0, Manual = 1, Replay = 2 };

struct RecorderSettings {
	VideoSettings video;
	AudioSettings audio;
	std::wstring outputDir;
	int replayMinutes = 120;
};

class Recorder {
public:
	enum class State { Idle, Starting, Recording, Stopping };

	explicit Recorder(LogFn log);
	~Recorder();

	/** window：渲染窗口（裁客户区用）；抓取对象是它的顶层窗口 */
	void Start(Mode mode, HWND window, const RecorderSettings& s);
	void Stop();
	/** 卸载时用：等录制完全收尾（最后一个分片写盘）再返回 */
	void StopAndWait();

	State GetState() const { return m_State.load(); }
	Mode GetMode() const { return m_Mode.load(); }
	/** 正在录的时长（秒） */
	double ElapsedSeconds() const;

	static bool IsSupported() { return VideoPipeline::IsSupported(); }

private:
	struct Session;
	void DoStart(Mode mode, HWND window, RecorderSettings s);
	void DoStop();
	void Post(std::function<void()> job);
	void Run();

	LogFn m_Log;
	std::atomic<State> m_State{State::Idle};
	std::atomic<Mode> m_Mode{Mode::Off};
	std::atomic<int64_t> m_StartUs{0};
	std::unique_ptr<Session> m_Session;

	std::mutex m_Lock;
	std::condition_variable m_Cv;
	std::deque<std::function<void()>> m_Jobs;
	bool m_Busy = false;
	bool m_Quit = false;
	std::thread m_Thread;
};

} // namespace rec
