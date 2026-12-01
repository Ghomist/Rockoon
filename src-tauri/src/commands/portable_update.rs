//! 单文件版（portable exe）的自更新：没有安装器，自己把 exe 换掉。
//!
//! 安装版走 tauri 的更新插件（`latest.json` + NSIS 安装包，装完由安装器关掉旧进程再起新的）。
//! 单文件版就是同一次构建产出的 `target/release/rockoon.exe`（发布时改名为
//! `rockoon_<版本>_x64-portable.exe`），没有安装器可用，所以这里自己干：
//!
//! 1. 取清单 `portable.json`（`publish-windows` job 每次发版都把它传成 release 资产，里面写
//!    version / url / sha256 / size / notes）；
//! 2. 下载到 exe 同目录的 `<exe>.new`（同卷才能改名），边下边发 `portable-update:progress`；
//! 3. 校验大小 + sha256；
//! 4. 换文件：**运行中的 exe 不能覆盖写，但可以改名** —— 旧的改成 `<exe>.old`，
//!    新的改名成原来的名字；下次启动时 `cleanup_old_exe` 把 `.old` 删掉；
//! 5. 隔几秒用 `cmd` 把新 exe 拉起来（先退出自己，否则单实例插件会把新进程顶掉）。
//!
//! 是不是单文件版由 `commands/app.rs` 的 `is_portable` 判断（exe 旁边没有 NSIS 的
//! `uninstall.exe`），前端据此选更新路径，见 `src/services/updater.ts`。
//!
//! 单文件版的条目**不进** `latest.json`：那份是更新插件的，进去了只会把单文件版换成安装版。
//! 2.8.11 ~ 2.8.13 的 lite 版读的是 `lite.json`，发版时同一份清单也以这个名字上传一份，
//! 老 lite 用户由此升级到单文件版。
use std::fs;
use std::io::{Read, Write};
use std::path::PathBuf;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Emitter, Runtime};

use crate::common::exception::{RcError, RcResult, RcResultWith};
use crate::common::net;

/// 单文件版清单：跟着 GitHub release 走（`publish-windows` job 上传的资产）。
///
/// `releases/latest/download/<asset>` 是 GitHub 的稳定别名，永远指向最新 release。
/// 以后要在下载站放镜像，只改这一处（换域名后记得在 `hub.ts` 之类的映射里对齐）。
const MANIFEST_URL: &str =
    "https://github.com/Ghomist/Rockoon/releases/latest/download/portable.json";

/// 取清单的超时：启动时也查一次，别把用户卡住
const MANIFEST_TIMEOUT: Duration = Duration::from_secs(15);

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Manifest {
    version: String,
    url: String,
    sha256: String,
    #[serde(default)]
    size: u64,
    #[serde(default)]
    notes: String,
}

/// 给前端的「有新版本」信息（sha256 不外传：安装时后端自己重新取清单核对）
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PortableUpdate {
    version: String,
    notes: String,
    size: u64,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct ProgressPayload {
    downloaded: u64,
    total: u64,
    percent: u64,
}

fn manifest() -> RcResultWith<Manifest> {
    let response = net::agent()
        .get(MANIFEST_URL)
        .timeout(MANIFEST_TIMEOUT)
        .call()
        .map_err(|e| RcError::Other(format!("读取单文件版更新清单失败：{e}")))?;
    // ureq 没开 json feature，自己解（整个项目只用这一处）
    let body = response
        .into_string()
        .map_err(|e| RcError::Other(format!("读取单文件版更新清单失败：{e}")))?;
    serde_json::from_str::<Manifest>(&body)
        .map_err(|e| RcError::Other(format!("单文件版更新清单格式不对：{e}")))
}

/// 现在有没有新版本。没有清单（这个 release 没有单文件版）或版本一样都返回 None。
#[command(async)]
pub fn portable_update_check() -> RcResultWith<Option<PortableUpdate>> {
    let manifest = match manifest() {
        Ok(manifest) => manifest,
        // 404 = 这个 release 没有单文件版，不是错误
        Err(_) => return Ok(None),
    };
    if !is_newer(&manifest.version, env!("CARGO_PKG_VERSION")) {
        return Ok(None);
    }
    Ok(Some(PortableUpdate {
        version: manifest.version,
        notes: manifest.notes,
        size: manifest.size,
    }))
}

/// 下载 + 校验 + 换掉自己 + 重新拉起。成功后这个命令**不会返回**（进程退出了）。
#[command(async)]
pub fn portable_update_install<R: Runtime>(app: AppHandle<R>, version: String) -> RcResult {
    let exe = std::env::current_exe()?;
    let manifest = manifest()?;
    if manifest.version != version {
        return Err(RcError::Other(format!(
            "更新清单已经变了（{} ≠ {version}），请重新检查更新",
            manifest.version
        )));
    }

    let new_exe = with_suffix(&exe, "new");
    let _ = fs::remove_file(&new_exe);
    download(&app, &manifest.url, &new_exe, manifest.size)?;

    let (size, sha256) = hash_file(&new_exe)?;
    if manifest.size != 0 && size != manifest.size {
        let _ = fs::remove_file(&new_exe);
        return Err(RcError::Other(format!(
            "下载的文件大小不对（{size} ≠ {} 字节），已放弃升级",
            manifest.size
        )));
    }
    if !sha256.eq_ignore_ascii_case(manifest.sha256.trim()) {
        let _ = fs::remove_file(&new_exe);
        return Err(RcError::Other("下载的文件校验失败（sha256 不一致），已放弃升级".into()));
    }

    swap(&exe, &new_exe)?;
    relaunch(&exe);
    Ok(())
}

/// 把上一次升级留下的 `<exe>.old` 删掉。启动时调一次，删不掉就算了
/// （杀软/占用的可能性存在，留着只是一份旧文件）。
pub fn cleanup_old_exe() {
    let Ok(exe) = std::env::current_exe() else {
        return;
    };
    let _ = fs::remove_file(with_suffix(&exe, "old"));
}

// ---------------------------------------------------------------- 内部实现

fn with_suffix(exe: &PathBuf, suffix: &str) -> PathBuf {
    let mut name = exe.file_name().unwrap_or_default().to_os_string();
    name.push(format!(".{suffix}"));
    exe.with_file_name(name)
}

/// `a` 比 `b` 新（点分段数字比较；非数字段按字符串比）。
fn is_newer(a: &str, b: &str) -> bool {
    let norm = |v: &str| v.trim().trim_start_matches('v').to_string();
    let (a, b) = (norm(a), norm(b));
    let mut left = a.split('.');
    let mut right = b.split('.');
    loop {
        match (left.next(), right.next()) {
            (None, None) => return false,
            (Some(x), None) => return x.parse::<u64>().unwrap_or(0) > 0,
            // 段数少的那个更旧（2.9 比 2.9.1 旧）
            (None, Some(_)) => return false,
            (Some(x), Some(y)) => {
                let (xn, yn) = (x.parse::<u64>().ok(), y.parse::<u64>().ok());
                match (xn, yn) {
                    (Some(xn), Some(yn)) if xn != yn => return xn > yn,
                    (Some(_), Some(_)) => continue,
                    _ if x != y => return x > y,
                    _ => continue,
                }
            }
        }
    }
}

fn download<R: Runtime>(app: &AppHandle<R>, url: &str, dest: &PathBuf, total_hint: u64) -> RcResult {
    let response = net::agent()
        .get(url)
        .call()
        .map_err(|e| RcError::Other(format!("下载新版本失败：{e}")))?;
    let total = response
        .header("content-length")
        .and_then(|v| v.parse::<u64>().ok())
        .unwrap_or(total_hint);

    let mut file = fs::File::create(dest)?;
    let mut reader = response.into_reader();
    let mut buffer = vec![0u8; 128 * 1024];
    let mut downloaded: u64 = 0;
    let mut last_emit = Instant::now();
    loop {
        let read = reader.read(&mut buffer)?;
        if read == 0 {
            break;
        }
        file.write_all(&buffer[..read])?;
        downloaded += read as u64;
        if last_emit.elapsed().as_millis() >= 100 {
            emit(app, downloaded, total);
            last_emit = Instant::now();
        }
    }
    file.flush()?;
    emit(app, downloaded, total.max(downloaded));
    Ok(())
}

fn emit<R: Runtime>(app: &AppHandle<R>, downloaded: u64, total: u64) {
    let percent = if total == 0 {
        0
    } else {
        (downloaded * 100 / total).min(100)
    };
    let _ = app.emit(
        "portable-update:progress",
        ProgressPayload {
            downloaded,
            total,
            percent,
        },
    );
}

fn hash_file(path: &PathBuf) -> RcResultWith<(u64, String)> {
    let mut file = fs::File::open(path)?;
    let mut hasher = Sha256::new();
    let mut buffer = vec![0u8; 128 * 1024];
    let mut size = 0u64;
    loop {
        let read = file.read(&mut buffer)?;
        if read == 0 {
            break;
        }
        hasher.update(&buffer[..read]);
        size += read as u64;
    }
    Ok((
        size,
        hasher
            .finalize()
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect(),
    ))
}

/// 换文件：旧的改名成 `.old`，新的顶上。运行中的映像允许改名（不能删、不能覆盖写）。
fn swap(exe: &PathBuf, new_exe: &PathBuf) -> RcResult {
    let old = with_suffix(exe, "old");
    let _ = fs::remove_file(&old);
    fs::rename(exe, &old).map_err(|e| {
        RcError::Other(format!(
            "换不掉启动器（{}），可能没有写权限 —— 手动用新版本覆盖它就行：{e}",
            exe.display()
        ))
    })?;
    fs::rename(new_exe, exe).map_err(|e| {
        // 旧的已经改名了，把新的放回去，至少还能用原来的
        let _ = fs::rename(&old, exe);
        RcError::Other(format!("升级失败，已回退到原来的启动器：{e}"))
    })?;
    Ok(())
}

/// 隔几秒把新 exe 拉起来。
///
/// 不能直接 spawn：单实例插件会看到「旧进程还活着」而让新进程立刻退出。所以让 `cmd`
/// 先等几秒（那时我们已经退出了），再 `start` 新的；`CREATE_NO_WINDOW` 免得闪黑框。
fn relaunch(exe: &PathBuf) {
    let dir = exe.parent().map(|p| p.to_path_buf());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let script = format!(
            "ping -n 4 127.0.0.1 >nul & start \"\" \"{}\"",
            exe.display()
        );
        let mut command = std::process::Command::new("cmd");
        command.args(["/c", &script]).creation_flags(CREATE_NO_WINDOW);
        if let Some(dir) = &dir {
            command.current_dir(dir);
        }
        let _ = command.spawn();
    }
    #[cfg(not(windows))]
    {
        let _ = dir;
    }
    // 立刻退出：让出单实例锁，也给上面的 cmd 一个「旧进程已走」的状态
    std::process::exit(0);
}

use tauri::command;
