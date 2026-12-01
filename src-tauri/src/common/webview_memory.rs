//! 主窗口藏起来（启动游戏后、托盘）或最小化时，让 WebView2 把内存目标调到 Low。
//!
//! WebView2 会因此丢掉可重建的缓存、把能换出去的内存换出去，常驻占用能降一大截；
//! 窗口回来时调回 Normal。只调内存目标，不动 `IsVisible`：那样页面会被当成后台标签页、
//! 定时器被节流，游戏退出后重新弹出窗口要等很久。CPU 那边由前端在失焦时停掉动效（utils/activity.ts）。

use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{Manager, Runtime};

static LOW: AtomicBool = AtomicBool::new(false);

/// `low = true`：窗口不可见 / 最小化。状态没变就什么都不做（Resized 事件很密）。
pub fn set_low<R: Runtime, M: Manager<R>>(manager: &M, low: bool) {
    if LOW.swap(low, Ordering::Relaxed) == low {
        return;
    }
    let Some(window) = manager.get_webview_window("main") else {
        return;
    };
    #[cfg(windows)]
    {
        use webview2_com::Microsoft::Web::WebView2::Win32::{
            ICoreWebView2_19, COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW,
            COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL,
        };
        use windows_core::Interface;

        let _ = window.with_webview(move |webview| unsafe {
            let level = if low {
                COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW
            } else {
                COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL
            };
            // 旧版 WebView2 运行时没有 ICoreWebView2_19：拿不到就算了
            let result = webview
                .controller()
                .CoreWebView2()
                .and_then(|core| core.cast::<ICoreWebView2_19>())
                .and_then(|core| core.SetMemoryUsageTargetLevel(level));
            if let Err(e) = result {
                log::debug!("SetMemoryUsageTargetLevel failed: {e}");
            }
        });
    }
    #[cfg(not(windows))]
    let _ = window;
    log::debug!(
        "WebView memory target: {}",
        if low { "low" } else { "normal" }
    );
}
