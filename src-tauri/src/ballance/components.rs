//! 识别实例里装的 Player / BML / BML+ 以及它们的版本。
//!
//! 版本一律从文件自带的版本信息（PE 资源里的 `VS_FIXEDFILEINFO`）读，不依赖启动器自己的安装记录，
//! 所以手动解压的、别的工具装的也能认出来。上游发布物（2026-12 全部核对过）：
//!
//! | 组件 | 文件 | 版本信息 | 对外版本号 |
//! | --- | --- | --- | --- |
//! | 新 Player（doyaGu/BallancePlayer v0.3.0 ~ v0.3.9） | `Bin/Player.exe` | `0.3.9.0` | `0.3.9` |
//! | BML+（doyaGu/BallanceModLoaderPlus v0.3.0 ~ v0.3.14） | `BuildingBlocks/BMLPlus.dll` | `0.3.14.0` | `0.3.14` |
//! | BML（Gamepiaynmo/BallanceModLoader 0.3.24 ~ 0.3.40） | `BuildingBlocks/BML.dll` | `0.3.0.40` | `0.3.40` |
//!
//! 特例：BML 0.3.31 的 `BML.dll` 与 0.3.30 逐字节相同（版本信息也是 `0.3.0.30`），
//! 分不出来，按较新的 0.3.31 算。
//!
//! 新 Player 与原版 Player 不能按大小区分（内置原版游戏包带的 0.3.9 vc6 构建正好 155648 字节，
//! 与原版一样），看内容特征：版本信息的公司名 `Kakuty`（UTF-16，v0.3.0 起都有），
//! 或 `Player.ini`（ASCII / UTF-16，新 Player 读 ini、原版读注册表；v0.3.3 起都有）。

use serde::Serialize;
use std::path::Path;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlayerInfo {
    /// 是新 Player（doyaGu/BallancePlayer），会读 `Bin/Player.ini`
    pub new_player: bool,
    /// 这个新 Player 还认 `[Graphics]` 下的渲染选项（DisableDithering、Antialias 等 17 项）。
    /// 0.3.9 把它们删了（上游 d70e413 "Remove duplicate render config options"），
    /// 0.3.3 ~ 0.3.8 还认。按 exe 里有没有这些键判断，不比版本号。
    pub render_options: bool,
    /// 新 Player 的版本（如 `0.3.9`）；原版或读不出版本信息时为空
    pub version: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LoaderInfo {
    /// 加载器版本（如 `0.3.14`）；读不出版本信息时为空
    pub version: Option<String>,
    /// DLL 没被改成 `.disable`
    pub enabled: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GameComponents {
    pub player: PlayerInfo,
    /// 没装（DLL 与 `ModLoader/` 不同时在）时为空
    pub bml: Option<LoaderInfo>,
    pub bmlp: Option<LoaderInfo>,
}

pub fn detect(root: &Path) -> GameComponents {
    GameComponents {
        player: player(&root.join("Bin").join("Player.exe")),
        bml: loader(root, "BML.dll", bml_version),
        bmlp: loader(root, "BMLPlus.dll", |v| {
            format!("{}.{}.{}", v[0], v[1], v[2])
        }),
    }
}

fn contains(bytes: &[u8], needle: &[u8]) -> bool {
    bytes.windows(needle.len()).any(|w| w == needle)
}

fn utf16(s: &str) -> Vec<u8> {
    s.encode_utf16().flat_map(u16::to_le_bytes).collect()
}

fn player(exe: &Path) -> PlayerInfo {
    let Ok(bytes) = std::fs::read(exe) else {
        return PlayerInfo {
            new_player: false,
            render_options: false,
            version: None,
        };
    };
    let has_text = |s: &str| contains(&bytes, s.as_bytes()) || contains(&bytes, &utf16(s));
    let new_player = contains(&bytes, &utf16("Kakuty")) || has_text("Player.ini");
    PlayerInfo {
        new_player,
        render_options: new_player && has_text("DisableDithering"),
        version: new_player
            .then(|| fixed_version(&bytes))
            .flatten()
            .map(|v| format!("{}.{}.{}", v[0], v[1], v[2])),
    }
}

/// BML 把补丁号写在第四段：`0.3.0.40` = 0.3.40
fn bml_version(v: [u16; 4]) -> String {
    let patch = if v[2] == 0 { v[3] } else { v[2] };
    // 0.3.31 的 BML.dll 与 0.3.30 完全相同，按较新的算
    let patch = if (v[0], v[1], patch) == (0, 3, 30) {
        31
    } else {
        patch
    };
    format!("{}.{}.{}", v[0], v[1], patch)
}

/// `BuildingBlocks/<dll>`（或被禁用的 `<dll>.disable`）且 `ModLoader/` 存在才算装了
fn loader(root: &Path, dll: &str, format: impl Fn([u16; 4]) -> String) -> Option<LoaderInfo> {
    if !root.join("ModLoader").is_dir() {
        return None;
    }
    let dir = root.join("BuildingBlocks");
    let enabled = dir.join(dll);
    let disabled = dir.join(format!("{dll}.disable"));
    let (path, enabled) = if enabled.is_file() {
        (enabled, true)
    } else if disabled.is_file() {
        (disabled, false)
    } else {
        return None;
    };
    let version = std::fs::read(&path)
        .ok()
        .and_then(|bytes| fixed_version(&bytes))
        .map(format);
    Some(LoaderInfo { version, enabled })
}

/// PE 版本资源里的 `VS_FIXEDFILEINFO` 文件版本（四段）。
///
/// 不解析整个资源树：找签名 `0xFEEF04BD`，再核对紧跟的结构版本 `0x00010000`，
/// 然后读 `dwFileVersionMS` / `dwFileVersionLS`。只读字节，所以 macOS（Wine）上也能用。
pub fn fixed_version(bytes: &[u8]) -> Option<[u16; 4]> {
    const SIGNATURE: [u8; 4] = 0xFEEF04BDu32.to_le_bytes();
    const STRUC_VERSION: [u8; 4] = 0x0001_0000u32.to_le_bytes();
    let u32_at = |i: usize| -> Option<u32> {
        Some(u32::from_le_bytes(bytes.get(i..i + 4)?.try_into().ok()?))
    };
    let mut start = 0;
    while let Some(pos) = bytes[start..]
        .windows(4)
        .position(|w| w == SIGNATURE)
        .map(|p| p + start)
    {
        if bytes.get(pos + 4..pos + 8) == Some(&STRUC_VERSION[..]) {
            let ms = u32_at(pos + 8)?;
            let ls = u32_at(pos + 12)?;
            return Some([(ms >> 16) as u16, ms as u16, (ls >> 16) as u16, ls as u16]);
        }
        start = pos + 1;
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 造一段带 VS_FIXEDFILEINFO 的假 PE 字节
    fn with_version(prefix: &[u8], v: [u16; 4]) -> Vec<u8> {
        let mut out = prefix.to_vec();
        out.extend_from_slice(&0xFEEF04BDu32.to_le_bytes());
        out.extend_from_slice(&0x0001_0000u32.to_le_bytes());
        out.extend_from_slice(&(((v[0] as u32) << 16) | v[1] as u32).to_le_bytes());
        out.extend_from_slice(&(((v[2] as u32) << 16) | v[3] as u32).to_le_bytes());
        out.extend_from_slice(&[0u8; 32]);
        out
    }

    fn temp_root(tag: &str) -> std::path::PathBuf {
        let root =
            std::env::temp_dir().join(format!("rockoon-components-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(root.join("Bin")).unwrap();
        root
    }

    #[test]
    fn reads_fixed_version() {
        assert_eq!(
            fixed_version(&with_version(b"MZ", [0, 3, 14, 0])),
            Some([0, 3, 14, 0])
        );
        // 只有签名、结构版本不对的不算
        let mut fake = b"MZ".to_vec();
        fake.extend_from_slice(&0xFEEF04BDu32.to_le_bytes());
        fake.extend_from_slice(&[0u8; 12]);
        assert_eq!(fixed_version(&fake), None);
    }

    #[test]
    fn formats_bml_versions() {
        assert_eq!(bml_version([0, 3, 0, 40]), "0.3.40");
        assert_eq!(bml_version([0, 3, 0, 24]), "0.3.24");
        // 0.3.31 的 DLL 与 0.3.30 相同，按 0.3.31 报
        assert_eq!(bml_version([0, 3, 0, 30]), "0.3.31");
    }

    #[test]
    fn detects_player_variants() {
        let root = temp_root("player");
        let exe = root.join("Bin/Player.exe");
        let probe = |bytes: &[u8]| {
            std::fs::write(&exe, bytes).unwrap();
            let p = player(&exe);
            (p.new_player, p.render_options, p.version)
        };
        // 0.3.9：有 Player.ini，没有渲染选项
        let v039 = with_version(b"MZ..Player.ini..", [0, 3, 9, 0]);
        assert_eq!(probe(&v039), (true, false, Some("0.3.9".into())));
        // 0.3.0：只有版本信息里的 Kakuty
        let v030 = with_version(&[b"MZ".as_slice(), &utf16("Kakuty")].concat(), [0, 3, 0, 0]);
        assert_eq!(probe(&v030), (true, false, Some("0.3.0".into())));
        // 0.3.3 ~ 0.3.8：还认渲染选项
        let v038 = with_version(b"MZ..Player.ini..DisableDithering..", [0, 3, 8, 0]);
        assert_eq!(probe(&v038), (true, true, Some("0.3.8".into())));
        // 原版：同样大小、带版本信息也不算新 Player
        let vanilla = with_version(&vec![0u8; 155_000], [1, 0, 0, 0]);
        assert_eq!(probe(&vanilla), (false, false, None));
        std::fs::remove_file(&exe).unwrap();
        assert_eq!(probe_missing(&exe), (false, false, None));
        let _ = std::fs::remove_dir_all(&root);
    }

    fn probe_missing(exe: &Path) -> (bool, bool, Option<String>) {
        let p = player(exe);
        (p.new_player, p.render_options, p.version)
    }

    #[test]
    fn detects_loaders_and_disabled_state() {
        let root = temp_root("loaders");
        let bb = root.join("BuildingBlocks");
        std::fs::create_dir_all(&bb).unwrap();
        std::fs::write(bb.join("BMLPlus.dll"), with_version(b"MZ", [0, 3, 14, 0])).unwrap();
        std::fs::write(
            bb.join("BML.dll.disable"),
            with_version(b"MZ", [0, 3, 0, 40]),
        )
        .unwrap();

        // 没有 ModLoader/ 就不算装了加载器
        let found = detect(&root);
        assert!(found.bml.is_none() && found.bmlp.is_none());

        std::fs::create_dir_all(root.join("ModLoader")).unwrap();
        let found = detect(&root);
        let bmlp = found.bmlp.unwrap();
        assert_eq!(
            (bmlp.version.as_deref(), bmlp.enabled),
            (Some("0.3.14"), true)
        );
        let bml = found.bml.unwrap();
        assert_eq!(
            (bml.version.as_deref(), bml.enabled),
            (Some("0.3.40"), false)
        );
        let _ = std::fs::remove_dir_all(&root);
    }

    /// 拿真实的上游发布物核对：`ROCKOON_COMPONENT_SAMPLES` 指向一个目录，里面每个文件名形如
    /// `<期望版本>__<原文件名>`（如 `0.3.14__BMLPlus.dll`）。默认不跑：
    /// `ROCKOON_COMPONENT_SAMPLES=<dir> cargo test --lib real_binaries -- --ignored`
    #[test]
    #[ignore]
    fn real_binaries() {
        let dir = std::env::var("ROCKOON_COMPONENT_SAMPLES").expect("ROCKOON_COMPONENT_SAMPLES");
        let mut checked = 0;
        for entry in std::fs::read_dir(dir).unwrap().flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            let Some((want, file)) = name.split_once("__") else {
                continue;
            };
            let bytes = std::fs::read(entry.path()).unwrap();
            let v = fixed_version(&bytes).unwrap_or_else(|| panic!("{name}: 没有版本信息"));
            let got = match file {
                "BML.dll" => bml_version(v),
                _ => format!("{}.{}.{}", v[0], v[1], v[2]),
            };
            assert_eq!(got, want, "{name}");
            if file == "Player.exe" {
                std::fs::write(std::env::temp_dir().join("rockoon-sample-player.exe"), &bytes).unwrap();
                let p = player(&std::env::temp_dir().join("rockoon-sample-player.exe"));
                assert!(p.new_player, "{name}: 没认出是新 Player");
            }
            checked += 1;
        }
        assert!(checked > 0);
        println!("checked {checked} binaries");
    }
}