use crate::ballance::components::{self, GameComponents};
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

/// 实例里 Player / BML / BML+ 的识别结果与版本（见 `ballance/components.rs`）
#[command(async)]
pub fn game_components(instance_path: String) -> GameComponents {
    components::detect(std::path::Path::new(&instance_path))
}
