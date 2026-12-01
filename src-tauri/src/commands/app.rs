use crate::common::exception::{RcError, RcResult, RcResultWith};
use crate::common::webview_memory;
use log::{log, log_enabled, Level};
use sha2::{Digest, Sha256};
use tauri::{command, AppHandle, Manager, Runtime, WebviewWindow, Window};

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

/// 这份产物带了什么内置资源 / 能力。
///
/// lite 构建（`src-tauri/tauri.lite.conf.json`）不打包原版游戏包、也不参与自更新，前端据此
/// 把用不了的入口藏掉（安装原版游戏 / 恢复原版素材 / 启动前的素材校验 / 检更新）。
/// 靠**文件在不在、配置怎么写**判断，而不是编译期 feature —— 同一份代码出两种产物，逻辑只有一条。
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Capabilities {
    /// 有没有内置的原版游戏包（「安装原版游戏」靠它；lite 版没有）
    bundled_game: bool,
    /// 能不能校验 / 一键恢复原版素材：看内嵌的关卡包（`resources/vanilla/levels.br`）
    /// 在不在 —— 标准版和 lite 版都嵌了它，所以两边都是 true，只有开发构建忘了打包才 false
    vanilla_restore: bool,
    /// 能不能用更新插件自更新（看 `plugins.updater.endpoints` 里有没有地址；lite 版是空数组）
    self_update: bool,
    /// 能不能**换掉自己的 exe** 来升级（lite 版：没有安装器，自己下载 + 改名 + 重启）
    portable_update: bool,
}

#[command(async)]
pub fn capabilities<R: Runtime>(app: AppHandle<R>) -> Capabilities {
    let bundled_game = app
        .path()
        .resolve(
            crate::commands::game::GAME_ARCHIVE_REL,
            tauri::path::BaseDirectory::Resource,
        )
        .map(|path| path.is_file())
        .unwrap_or(false);

    // 自更新靠 plugins.updater.endpoints：lite 版把它写成空数组（标准版的 latest.json
    // 里也没有 lite 的条目，装了只会把人换成标准版）。
    let self_update = app
        .config()
        .plugins
        .0
        .get("updater")
        .and_then(|updater| updater.get("endpoints"))
        .and_then(|endpoints| endpoints.as_array())
        .map(|endpoints| !endpoints.is_empty())
        .unwrap_or(true);

    Capabilities {
        bundled_game,
        // lite 没有安装器，所以「能不能升级」拆成两种：装包装的（更新插件）和换自己的（portable）
        portable_update: !self_update,
        vanilla_restore: crate::common::assets::VANILLA_LEVELS.is_some(),
        self_update,
    }
}
