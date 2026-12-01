//! 原版游戏素材校验：按组比对 sha256，找出被替换 / 缺失的原版文件。
//!
//! 启动器只内置 hash 清单（`resources/vanilla/manifest.json`，由 `tools/gen-vanilla-assets.ps1`
//! 从原版游戏生成，编译时 `include_str!` 嵌进二进制），**不内置任何游戏文件**。恢复由前端从下载站
//! 安装对应的原版补丁包（`src/services/vanilla.ts` 里的组 → 资源 id 表）。
//!
//! 分组（与下载站上的原版补丁包一一对应）：
//!
//! | 组 | 范围 | 文件数 |
//! | --- | --- | --- |
//! | `levels` 原版关卡 | `3D Entities/Level/*.nmo` | 13 |
//! | `ph` 原版机关 | `3D Entities/PH/*.nmo` | 26 |
//! | `core` 原版核心组件 | `3D Entities/*.nmo`（不含子目录） | 12 |
//! | `textures` 原版材质 | `Textures/*.{bmp,tga,avi}`（不含 `Sky/`） | 81 |
//! | `sky` 原版天空盒 | `Textures/Sky/*.bmp` | 60 |
//! | `sounds` 原版音效 | `Sounds/*.wav` | 62 |
//!
//! 扩展名大小写不敏感（原版 `.nmo` / `.NMO` 混用）。

use crate::common::exception::{RcError, RcResultWith};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::fmt::Write as _;
use std::io::Read;
use std::path::{Path, PathBuf};
use tauri::command;

const MANIFEST: &str = include_str!("../../resources/vanilla/manifest.json");

/// 全部分组，顺序即界面上的顺序
pub const GROUPS: &[&str] = &["levels", "ph", "core", "textures", "sky", "sounds"];

#[derive(serde::Deserialize)]
struct VanillaManifest {
    /// 相对游戏根的正斜杠路径 → sha256（小写 hex）
    files: BTreeMap<String, String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VanillaFileState {
    /// 相对游戏根的路径，例如 `3D Entities/Level/Level_01.NMO`
    pub path: String,
    /// 所属分组（见模块文档）
    pub group: &'static str,
    /// `modified` = 内容被换过；`missing` = 文件不在（或读不了）
    pub reason: &'static str,
}

fn manifest() -> Result<VanillaManifest, RcError> {
    serde_json::from_str(MANIFEST).map_err(|e| RcError::Other(format!("原版清单解析失败：{e}")))
}

/// 清单路径属于哪一组；不在任何组里（Bin、帮助文档等）返回 None
fn group_of(path: &str) -> Option<&'static str> {
    let lower = path.to_ascii_lowercase();
    let (dir, file) = lower.rsplit_once('/')?;
    let ext = file.rsplit_once('.').map(|(_, ext)| ext)?;
    match (dir, ext) {
        ("3d entities/level", "nmo") => Some("levels"),
        ("3d entities/ph", "nmo") => Some("ph"),
        ("3d entities", "nmo") => Some("core"),
        ("textures", "bmp" | "tga" | "avi") => Some("textures"),
        ("textures/sky", "bmp") => Some("sky"),
        ("sounds", "wav") => Some("sounds"),
        _ => None,
    }
}

/// `root` + 清单里的相对路径；挡掉 `..` / 绝对路径（清单是自己生成的，仍然校验一次）。
fn resolve_in(root: &Path, rel: &str) -> Result<PathBuf, RcError> {
    let mut out = root.to_path_buf();
    for seg in rel.split('/') {
        if seg.is_empty() || seg == "." || seg == ".." || seg.contains(':') {
            return Err(RcError::Other(format!("清单里有非法路径：{rel}")));
        }
        out.push(seg);
    }
    Ok(out)
}

fn sha256_file(path: &Path) -> Option<String> {
    let mut file = std::fs::File::open(path).ok()?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 64 * 1024];
    loop {
        let n = file.read(&mut buf).ok()?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    let mut hex = String::with_capacity(64);
    for byte in hasher.finalize() {
        let _ = write!(hex, "{byte:02x}");
    }
    Some(hex)
}

fn check(root: &Path, manifest: &VanillaManifest, groups: &[String]) -> Vec<VanillaFileState> {
    let mut mismatched = Vec::new();
    for (rel, want) in &manifest.files {
        let Some(group) = group_of(rel) else {
            continue;
        };
        if !groups.iter().any(|g| g == group) {
            continue;
        }
        let Ok(file) = resolve_in(root, rel) else {
            continue;
        };
        let reason = match sha256_file(&file) {
            Some(hash) if &hash == want => continue,
            Some(_) => "modified",
            None => "missing",
        };
        mismatched.push(VanillaFileState {
            path: rel.clone(),
            group,
            reason,
        });
    }
    mismatched
}

/// 校验指定分组（空 = 全部），返回不一致的文件（空 = 都是原版）。
/// 要读几十 MB 的文件做哈希，所以必须是 async 命令，不能堵主线程。
#[command(async)]
pub fn verify_vanilla(
    instance_path: String,
    groups: Vec<String>,
) -> RcResultWith<Vec<VanillaFileState>> {
    let root = PathBuf::from(&instance_path);
    if !root.is_dir() {
        return Err(RcError::Other(format!("不是有效的游戏目录：{instance_path}")));
    }
    let groups = if groups.is_empty() {
        GROUPS.iter().map(|g| g.to_string()).collect()
    } else {
        groups
    };
    let mismatched = check(&root, &manifest()?, &groups);
    log::info!(
        "Vanilla check {:?}: {} files mismatch in {}",
        groups,
        mismatched.len(),
        instance_path
    );
    Ok(mismatched)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn count(manifest: &VanillaManifest, group: &str) -> usize {
        manifest
            .files
            .keys()
            .filter(|path| group_of(path) == Some(group))
            .count()
    }

    /// 每组文件数与下载站上的原版补丁包一致（换原版清单时这里会提醒去核对补丁包）
    #[test]
    fn groups_match_hub_packages() {
        let manifest = manifest().unwrap();
        assert_eq!(count(&manifest, "levels"), 13);
        assert_eq!(count(&manifest, "ph"), 26);
        assert_eq!(count(&manifest, "core"), 12);
        assert_eq!(count(&manifest, "textures"), 81);
        assert_eq!(count(&manifest, "sky"), 60);
        assert_eq!(count(&manifest, "sounds"), 62);
        assert_eq!(group_of("3D Entities/Level/Level_01.NMO"), Some("levels"));
        assert_eq!(group_of("Textures/_marker_"), None);
        assert_eq!(group_of("Bin/Player.exe"), None);
    }

    /// 被改过 / 丢了 两种情况都要报出来，原版的不能报；只查指定的组
    #[test]
    fn reports_modified_and_missing_files() {
        let manifest = manifest().unwrap();
        let root = std::env::temp_dir().join(format!("rockoon-vanilla-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();

        let modified = "3D Entities/Level/Level_01.NMO";
        let file = resolve_in(&root, modified).unwrap();
        std::fs::create_dir_all(file.parent().unwrap()).unwrap();
        std::fs::write(&file, b"not the original file").unwrap();

        let levels = check(&root, &manifest, &["levels".to_string()]);
        let _ = std::fs::remove_dir_all(&root);

        assert_eq!(levels.len(), 13);
        assert!(levels.iter().all(|s| s.group == "levels"));
        let state = |path: &str| levels.iter().find(|s| s.path == path).map(|s| s.reason);
        assert_eq!(state(modified), Some("modified"));
        assert_eq!(state("3D Entities/Level/Level_02.NMO"), Some("missing"));
    }
}