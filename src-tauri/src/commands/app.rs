use crate::common::exception::{RcError, RcResult, RcResultWith};
use crate::common::webview_memory;
use log::{log, log_enabled, Level};
use sha2::{Digest, Sha256};
use tauri::{command, AppHandle, Runtime, WebviewWindow, Window};

// 同步 command 跑在主线程：日志写 stderr 也算 IO，走 async 免得卡界面
#[command(async)]
pub fn log(level: String, msg: String) -> RcResult {
    let level = match level.as_str() {
        "error" => Level::Error,
        "warn" => Level::Warn,
        "info" => Level::Info,
        "debug" => Level::Debug,
        "trace" => Level::Trace,
        _ => Level::Info,
    };
    if log_enabled!(level) {
        if msg.len() > 150 {
            log!(
                level,
                "[UI] Message is too long! {}",
                msg[..150].to_string()
            );
        } else {
            log!(level, "[UI] {}", msg);
        }
    }
    Ok(())
}

/// Rust 这边实际会记下的最详细级别（`RUST_LOG`，默认只有 error）。
/// 前端据此直接跳过不会被记录的 console 调用，免得每条日志都白走一趟 IPC。
#[command]
pub fn log_level() -> String {
    log::max_level().to_string().to_lowercase()
}

#[command]
pub fn hide_window<R: Runtime>(window: Window<R>) -> RcResult {
    window.hide()?;
    webview_memory::set_low(&window, true);
    Ok(())
}

#[command(async)]
pub fn show_window<R: Runtime>(window: Window<R>) -> RcResult {
    raise_window(&window);
    Ok(())
}

/// 把窗口提到最前：还原（可能最小化或藏在托盘）→ 显示 → 抢焦点。
///
/// 为什么需要：下载站用 rockoon:// 一键安装时，用户需要立刻看到进度，
/// 窗口只 show 不 focus 的话经常就叠在浏览器后面，看起来像“什么都没发生”。
/// Windows 的前台窗口锁会拒后台进程抢焦点，所以再等一拍确认一下，没抢到就闪任务栏。
pub fn raise_window<R: Runtime>(window: &Window<R>) {
    webview_memory::set_low(window, false);
    let _ = window.unminimize();
    let _ = window.show();
    let _ = window.set_focus();

    std::thread::sleep(std::time::Duration::from_millis(120));
    if !window.is_focused().unwrap_or(true) {
        let _ = window.request_user_attention(Some(tauri::UserAttentionType::Informational));
    }
}

#[command(async)]
pub fn toggle_window<R: Runtime>(window: Window<R>) -> RcResult {
    let visible = window.is_visible()?;
    if visible {
        window.hide()?;
        webview_memory::set_low(&window, true);
    } else {
        raise_window(&window);
    }
    Ok(())
}

#[command]
pub fn open_devtools<R: Runtime>(window: WebviewWindow<R>) -> RcResult {
    window.open_devtools();
    Ok(())
}

/// 重启启动器自己。
///
/// macOS 上自更新装完了必须自己重启：更新插件只负责把 .app 换掉（rename 新包到位），
/// 不会重启进程 —— 还在跑的还是旧的可执行文件。Windows 那边不用（NSIS 会自己关掉旧进程再起新的）。
#[command]
pub fn restart_app<R: Runtime>(app: AppHandle<R>) -> RcResult {
    // 这个函数不会返回：进程被替换掉了
    app.restart()
}

/// 读剪贴板里 BVM 交过来的地图码（地图太大、深链放不下时 BVM 改放剪贴板，链接里只带校验码）。
///
/// 校验码是地图码 SHA-256 的前 16 位十六进制：对得上才返回内容，对不上（剪贴板被换掉了）或者剪贴板里不是文字
/// 都返回 None。在 Rust 里核对，免得把剪贴板里不相干的大段内容传到前端。
///
/// 核对上了就把剪贴板清空：那是 BVM 临时放进去的一大段地图码，留着只会占地方（剪贴板历史里也一样）。
#[command(async)]
pub fn read_clipboard_map(hash: String) -> RcResultWith<Option<String>> {
    let Ok(mut clipboard) = arboard::Clipboard::new() else {
        return Ok(None);
    };
    let Ok(text) = clipboard.get_text() else {
        return Ok(None);
    };
    let text = text.trim();
    let hex: String = Sha256::digest(text.as_bytes())
        .iter()
        .take(8)
        .map(|b| format!("{b:02x}"))
        .collect();
    if !hex.eq_ignore_ascii_case(hash.trim()) {
        return Ok(None);
    }
    let code = text.to_string();
    let _ = clipboard.clear();
    Ok(Some(code))
}

/// 启动器自己所在的文件夹（Windows 上是 exe 所在目录，macOS 上是 `.app` 所在目录）。
///
/// 用来自动认出「绿色版」：游戏和启动器摆在同一个文件夹里时，用户一进启动器就该直接看到它，
/// 不用再手动选目录（前端 `instanceBackend.getAdjacentInstance()` → `stores/app.ts`）。
#[command(async)]
pub fn app_dir() -> RcResultWith<String> {
    let exe = std::env::current_exe()?;
    let dir = exe
        .parent()
        .ok_or_else(|| RcError::Other(format!("定位不到启动器所在目录：{}", exe.display())))?;

    // macOS：.../Rockoon.app/Contents/MacOS/rockoon → 上溯到放 .app 的那个文件夹
    #[cfg(target_os = "macos")]
    let dir = {
        let mut dir = dir.to_path_buf();
        for _ in 0..3 {
            match dir.file_name().and_then(|n| n.to_str()) {
                Some("MacOS") | Some("Contents") => {
                    if let Some(parent) = dir.parent() {
                        dir = parent.to_path_buf();
                        continue;
                    }
                }
                Some(name) if name.ends_with(".app") => {
                    if let Some(parent) = dir.parent() {
                        dir = parent.to_path_buf();
                    }
                }
                _ => {}
            }
            break;
        }
        dir
    };

    Ok(dir.to_string_lossy().to_string())
}

/// 这份产物怎么升级。
///
/// 安装版与单文件版是**同一次构建产出的同一个 exe**：NSIS 安装包把它装进安装目录，并在旁边
/// 写一个 `uninstall.exe`；单文件版就是这个 exe 本身（发布时改名为 `*-portable.exe`）。
/// 所以运行时靠「exe 旁边有没有 `uninstall.exe`」区分，不需要第二份 tauri 配置。
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Capabilities {
    /// 用更新插件升级（安装版；macOS 的 .app 也走它）
    self_update: bool,
    /// 换掉自己的 exe 来升级（单文件版，见 `commands/portable_update.rs`）
    portable_update: bool,
}

/// 是不是单文件版：Windows 的 release 构建，且 exe 旁边没有 NSIS 写的 `uninstall.exe`。
/// 开发构建一律当安装版，免得自更新去替换 `target/debug` 里的 exe。
pub fn is_portable() -> bool {
    if !cfg!(windows) || cfg!(debug_assertions) {
        return false;
    }
    std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(|dir| !dir.join("uninstall.exe").exists()))
        .unwrap_or(false)
}

#[command(async)]
pub fn capabilities() -> Capabilities {
    let portable = is_portable();
    Capabilities {
        self_update: !portable,
        portable_update: portable,
    }
}

/// 一个显示分辨率
#[derive(serde::Serialize, PartialEq, Eq, PartialOrd, Ord, Clone, Copy)]
pub struct Resolution {
    pub width: u32,
    pub height: u32,
}

/// 系统（主显示器）支持的分辨率，去重后从大到小排列，过滤掉小于 640×480 的。
///
/// Windows 用 `EnumDisplaySettingsW` 枚举显卡驱动报告的全部模式（同一分辨率不同刷新率 / 色深会出现多次）。
/// 其它平台（macOS 上游戏跑在 Wine 里）不枚举，返回空数组，由前端退回常见分辨率列表。
#[command(async)]
pub fn display_resolutions() -> Vec<Resolution> {
    let mut modes = enum_display_modes();
    modes.retain(|r| r.width >= 640 && r.height >= 480);
    modes.sort_unstable_by(|a, b| b.cmp(a));
    modes.dedup();
    modes
}

#[cfg(windows)]
fn enum_display_modes() -> Vec<Resolution> {
    use windows_sys::Win32::Graphics::Gdi::{EnumDisplaySettingsW, DEVMODEW};

    let mut out = Vec::new();
    let mut index = 0u32;
    loop {
        // SAFETY: DEVMODEW 是纯数据结构，全零后填好 dmSize 即可传给 API
        let mut mode: DEVMODEW = unsafe { std::mem::zeroed() };
        mode.dmSize = std::mem::size_of::<DEVMODEW>() as u16;
        if unsafe { EnumDisplaySettingsW(std::ptr::null(), index, &mut mode) } == 0 {
            break;
        }
        out.push(Resolution {
            width: mode.dmPelsWidth,
            height: mode.dmPelsHeight,
        });
        index += 1;
    }
    out
}

#[cfg(not(windows))]
fn enum_display_modes() -> Vec<Resolution> {
    Vec::new()
}

#[cfg(test)]
mod display_tests {
    /// 手动看本机能枚举出哪些分辨率：cargo test --lib prints_display_modes -- --ignored --nocapture
    #[test]
    #[ignore]
    fn prints_display_modes() {
        for r in super::display_resolutions() {
            println!("{}x{}", r.width, r.height);
        }
    }
}
