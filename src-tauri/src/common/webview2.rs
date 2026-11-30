//! WebView2 运行时检查（只有 Windows 有意义）。
//!
//! 标准版的 NSIS 安装包会把 WebView2 一起装上（Tauri 的 `webviewInstallMode`），lite 版是
//! **单个 portable exe**、没有安装器：机器上没有运行时的话，窗口根本创建不出来，进程一闪
//! 就没了 —— 用户看到的是「双击没反应」。所以在建窗口之前先查一次，缺了就弹个原生对话框，
//! 顺手把下载页打开，而不是静默退出。
//!
//! 判法：Edge 更新器登记的 clients 键（微软文档对 Evergreen 运行时的一贯判法），
//! 值为空或 `0.0.0.0` 视为没装。三处都查（64 位 / WOW6432Node / 当前用户）。

/// WebView2 Evergreen Bootstrapper 的官方下载地址（微软的固定短链）。
pub const DOWNLOAD_URL: &str = "https://go.microsoft.com/fwlink/p/?LinkId=2124703";

#[cfg(target_os = "windows")]
mod win {
    use windows_sys::Win32::Foundation::ERROR_SUCCESS;
    use windows_sys::Win32::System::Registry::{
        RegGetValueW, HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, HKEY, RRF_RT_REG_SZ,
    };
    use windows_sys::Win32::UI::Shell::ShellExecuteW;
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        MessageBoxW, IDYES, MB_ICONWARNING, MB_SETFOREGROUND, MB_YESNO, SW_SHOWNORMAL,
    };

    /// Evergreen 运行时在注册表里的产品 GUID
    const CLIENT_KEY: &str =
        r"Software\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}";
    const WOW_CLIENT_KEY: &str =
        r"Software\WOW6432Node\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}";

    fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }

    fn read_pv(root: HKEY, subkey: &str) -> Option<String> {
        let subkey = wide(subkey);
        let name = wide("pv");
        let mut buf = [0u16; 256];
        let mut len = std::mem::size_of_val(&buf) as u32;
        let ok = unsafe {
            RegGetValueW(
                root,
                subkey.as_ptr(),
                name.as_ptr(),
                RRF_RT_REG_SZ,
                std::ptr::null_mut(),
                buf.as_mut_ptr().cast(),
                &mut len,
            )
        } == ERROR_SUCCESS;
        if !ok {
            return None;
        }
        let end = buf.iter().position(|c| *c == 0).unwrap_or(buf.len());
        let value = String::from_utf16_lossy(&buf[..end]);
        let value = value.trim().to_string();
        (!value.is_empty() && value != "0.0.0.0").then_some(value)
    }

    pub fn installed_version() -> Option<String> {
        read_pv(HKEY_LOCAL_MACHINE, WOW_CLIENT_KEY)
            .or_else(|| read_pv(HKEY_LOCAL_MACHINE, CLIENT_KEY))
            .or_else(|| read_pv(HKEY_CURRENT_USER, CLIENT_KEY))
    }

    /// 弹一个「装 WebView2」的对话框；点「是」就去打开下载页。
    pub fn prompt() {
        let text = wide(concat!(
            "启动器需要 Microsoft Edge WebView2 运行时来显示界面，这台机器上没有检测到它。\n\n",
            "点「是」打开官方下载页 —— 装好之后再打开启动器就行（不用重装 / 不会丢配置）。\n\n",
            "提示：Windows 11 自带该运行时，一般只有精简版 / 老版本 Windows 10 会缺。"
        ));
        let caption = wide("Rockoon 需要 WebView2 运行时");
        let choice = unsafe {
            MessageBoxW(
                std::ptr::null_mut(),
                text.as_ptr(),
                caption.as_ptr(),
                MB_YESNO | MB_ICONWARNING | MB_SETFOREGROUND,
            )
        };
        if choice == IDYES {
            let url = wide(super::DOWNLOAD_URL);
            let op = wide("open");
            unsafe {
                ShellExecuteW(
                    std::ptr::null_mut(),
                    op.as_ptr(),
                    url.as_ptr(),
                    std::ptr::null(),
                    std::ptr::null(),
                    SW_SHOWNORMAL,
                );
            }
        }
    }
}

/// 确认 WebView2 运行时可用；不可用时提示用户并返回 `false`（调用方应当退出）。
#[cfg(target_os = "windows")]
pub fn ensure_installed() -> bool {
    match win::installed_version() {
        Some(version) => {
            log::debug!("WebView2 runtime: {version}");
            true
        }
        None => {
            log::error!("WebView2 runtime not found; prompting the user to install it");
            win::prompt();
            false
        }
    }
}

/// 非 Windows 平台由系统自带的 WebView 提供，不需要检查。
#[cfg(not(target_os = "windows"))]
pub fn ensure_installed() -> bool {
    true
}
