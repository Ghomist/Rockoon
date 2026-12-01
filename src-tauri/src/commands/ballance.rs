use crate::{
    ballance::{
        mod_config::{ConfigEntry, ModConfig},
        options::BallanceOptions,
    },
    common::exception::{RcResult, RcResultWith},
};
use log::info;
use std::collections::HashMap;
use tauri::command;

#[command(async)]
pub fn read_options(path: String) -> RcResultWith<BallanceOptions> {
    let mut options = BallanceOptions::new();
    options.read_from(&path)?;
    info!("Read options from {}", path);
    Ok(options)
}

#[command(async)]
pub fn save_options(path: String, mut options: BallanceOptions) -> RcResult {
    options.write_to(&path)?;
    info!("Saved options to {}", path);
    Ok(())
}

#[command(async)]
pub fn read_launch_config(path: String) -> RcResultWith<HashMap<String, HashMap<String, String>>> {
    let content = std::fs::read_to_string(&path)?;
    let lines: Vec<String> = content.lines().map(|s| s.to_string()).collect();
    let mut config_map = HashMap::new();
    let mut current_category = String::new();
    for line in lines {
        if line.starts_with('[') {
            current_category = line[1..line.len() - 1].trim().to_string();
            if !config_map.contains_key(&current_category) {
                config_map.insert(current_category.to_string(), HashMap::new());
            }
        } else if let Some(index) = line.find('=') {
            if let Some(category) = config_map.get_mut(&current_category) {
                let key = line[..index].trim().to_string();
                let value = line[index + 1..].trim().to_string();
                category.insert(key, value);
            }
        }
    }

    info!("Read launch config from {}", path);

    Ok(config_map)
}

#[command(async)]
pub fn save_launch_config(
    path: String,
    config: HashMap<String, HashMap<String, String>>,
) -> RcResult {
    let mut content = String::new();
    for (category, items) in config {
        content.push_str(&format!("[{}]\n", category));
        for (key, value) in items {
            content.push_str(&format!("{}={}\n", key, value));
        }
    }
    std::fs::write(&path, content)?;

    info!("Saved launch config to {}", path);

    Ok(())
}

#[command(async)]
pub fn read_mod_config(path: String) -> RcResultWith<ModConfig> {
    let content = std::fs::read_to_string(&path)?;
    let lines = &content.lines().collect::<Vec<_>>()[1..];
    let mut config = ModConfig::new();
    let mut current_category = String::new();
    let mut current_description = String::new();
    for line in lines {
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        if let Some(line) = line.strip_suffix('{') {
            current_category = line.trim().to_string();
            config
                .categories
                .insert(current_category.clone(), current_description.clone());
            config.entries.insert(current_category.clone(), Vec::new());
            continue;
        }
        if line.starts_with("}") {
            current_category = String::new();
            continue;
        }
        if let Some(line) = line.strip_prefix('#') {
            current_description = line.trim().to_string();
            continue;
        }

        let line: Vec<_> = line.split(" ").collect();
        if line.len() != 3 {
            continue;
        }
        let datatype = line[0].trim().to_string();
        let key = line[1].trim().to_string();
        let value = line[2].trim().to_string();
        if let Some(entries) = config.entries.get_mut(&current_category) {
            entries.push(ConfigEntry {
                name: key.to_string(),
                description: current_description.to_string(),
                datatype: datatype.to_string(),
                value: value.to_string(),
            });
        }
    }

    info!("Read mod config from {}", path);

    Ok(config)
}

#[command(async)]
pub fn save_mod_config(path: String, config: ModConfig) -> RcResult {
    let mut content = String::new();
    for (cat, entries) in config.entries {
        if let Some(desc) = config.categories.get(&cat) {
            content.push_str(&format!("# {}\n{} {{\n\n", desc, cat));
            for entry in entries {
                content.push_str(&format!(
                    "\t# {}\n\t{} {} {}\n\n",
                    entry.description, entry.datatype, entry.name, entry.value
                ));
            }
            content.push_str("}\n\n");
        }
    }
    std::fs::write(&path, content)?;

    info!("Saved mod config to {}", path);

    Ok(())
}

/// `Bin/Player.exe` 的情况（见 [`player_info`]）
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlayerInfo {
    /// 是新 Player（doyaGu/BallancePlayer），会读 `Bin/Player.ini`
    pub new_player: bool,
    /// 这个新 Player 还认 `[Graphics]` 下的渲染选项（DisableDithering、Antialias 等 17 项）。
    /// 0.3.9 把它们删了（上游 d70e413 "Remove duplicate render config options"），
    /// 0.3.3 ~ 0.3.8 还认。按 exe 里有没有这些键判断，不比版本号。
    pub render_options: bool,
}

/// 看 `Bin/Player.exe` 是不是新 Player、认不认渲染选项。
///
/// 不能看文件大小：内置原版游戏包里带的 0.3.9 vc6 构建正好 155648 字节，和原版一样。
/// 新 Player 看两样内容特征，有一个就算：
/// - 版本信息的公司名 `Kakuty`（UTF-16）：GitHub 上 v0.3.0 ~ v0.3.9 每个 release 都有；
/// - `Player.ini`（ASCII 或 UTF-16）：新 Player 读 ini（原版读注册表），v0.3.3 起都有，v0.3.0 没有。
///
/// 文件不在当作原版。
#[command(async)]
pub fn player_info(path: String) -> RcResultWith<PlayerInfo> {
    let bytes = match std::fs::read(&path) {
        Ok(bytes) => bytes,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            return Ok(PlayerInfo {
                new_player: false,
                render_options: false,
            })
        }
        Err(e) => return Err(e.into()),
    };
    let contains = |needle: &[u8]| bytes.windows(needle.len()).any(|w| w == needle);
    let utf16 = |s: &str| -> Vec<u8> { s.encode_utf16().flat_map(u16::to_le_bytes).collect() };
    let has_text = |s: &str| contains(s.as_bytes()) || contains(&utf16(s));
    let new_player = contains(&utf16("Kakuty")) || has_text("Player.ini");
    Ok(PlayerInfo {
        new_player,
        render_options: new_player && has_text("DisableDithering"),
    })
}
#[cfg(test)]
mod tests {
    use super::player_info;

    fn probe(name: &str, bytes: &[u8]) -> (bool, bool) {
        let path = std::env::temp_dir().join(format!("rockoon-player-{name}.exe"));
        std::fs::write(&path, bytes).unwrap();
        let info = player_info(path.to_string_lossy().into_owned()).unwrap();
        let _ = std::fs::remove_file(&path);
        (info.new_player, info.render_options)
    }

    fn utf16(s: &str) -> Vec<u8> {
        s.encode_utf16().flat_map(u16::to_le_bytes).collect()
    }

    #[test]
    fn detects_new_player_by_content() {
        // 0.3.9：有 Player.ini，没有渲染选项
        assert_eq!(probe("ini", b"MZ....Player.ini...."), (true, false));
        let ini16 = [b"MZ".as_slice(), &utf16("Player.ini")].concat();
        assert_eq!(probe("ini16", &ini16), (true, false));
        // 0.3.0：只有版本信息里的 Kakuty
        let kakuty = [b"MZ".as_slice(), &utf16("Kakuty")].concat();
        assert_eq!(probe("kakuty", &kakuty), (true, false));
        // 0.3.3 ~ 0.3.8：还认渲染选项
        assert_eq!(
            probe("old", b"MZ..Player.ini..DisableDithering.."),
            (true, true)
        );
        // 原版：同样大小也不算；不是新 Player 就不谈渲染选项
        assert_eq!(probe("vanilla", &vec![0u8; 155648]), (false, false));
        assert_eq!(
            probe("vanilla-dither", b"MZ..DisableDithering.."),
            (false, false)
        );
        assert!(
            !player_info("Z:/definitely/missing/Player.exe".into())
                .unwrap()
                .new_player
        );
    }
}
