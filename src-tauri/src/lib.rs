mod ballance;
mod commands;
mod common;

use tauri::{AppHandle, Builder, Manager, WindowEvent};
use tauri_plugin_deep_link::DeepLinkExt;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Windows：没有 WebView2 运行时的话窗口根本建不出来（portable exe 不会再带安装器），
    // 先弹个提示再退，否则用户看到的就是「双击没反应」（见 common/webview2.rs）。
    if !common::webview2::ensure_installed() {
        std::process::exit(1);
    }

    Builder::default()
        .plugin(tauri_plugin_http::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_upload::init())
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            show_singleton_window(app);
        }))
        .plugin(tauri_plugin_positioner::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_deep_link::init())
        .setup(|app| {
            // Register the rockoon:// URL scheme in the Windows registry.
            #[cfg(desktop)]
            {
                let _ = app.deep_link().register_all();
            }

            // lite（portable）版升级过自己之后，旁边会留一份 <exe>.old：
            // 那次改名发生在旧进程还在跑的时候，唯一能删它的时机就是下一次启动开局。
            std::thread::spawn(commands::lite_update::cleanup_old_exe);
            Ok(())
        })
        // 最小化 / 还原：Resized 时看一眼是不是最小化了（common/webview_memory.rs）
        .on_window_event(|window, event| {
            if let WindowEvent::Resized(_) = event {
                if window.label() == "main" && window.is_visible().unwrap_or(true) {
                    let minimized = window.is_minimized().unwrap_or(false);
                    common::webview_memory::set_low(window, minimized);
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            commands::app::log,
            commands::app::log_level,
            commands::app::hide_window,
            commands::app::show_window,
            commands::app::toggle_window,
            commands::app::open_devtools,
            commands::app::restart_app,
            commands::app::read_clipboard_map,
            commands::app::app_dir,
            commands::app::capabilities,
            commands::fs::open_in_explorer,
            commands::fs::open,
            commands::fs::exists,
            commands::fs::is_dir_empty,
            commands::fs::size,
            commands::fs::list,
            commands::fs::list_dirs,
            commands::fs::copy,
            commands::fs::mkdir,
            commands::fs::delete,
            commands::fs::remove_dir,
            commands::fs::disable,
            commands::fs::enable,
            commands::fs::rename,
            commands::fs::unzip,
            commands::fs::get_common_dirs,
            commands::fs::get_temp_dir,
            commands::fs::install_rockoon_mod,
            commands::fs::write_file,
            commands::fs::read_text_file,
            commands::fs::read_file,
            commands::fs::write_text_file,
            commands::fs::analyze_skybox_files,
            commands::fs::convert_texture,
            commands::process::execute,
            commands::process::kill,
            commands::process::check,
            commands::process::find_processes,
            commands::embed::attach_game_window,
            commands::embed::move_game_window,
            commands::embed::detach_game_window,
            commands::embed::game_window_info,
            commands::embed::set_game_window_interactive,
            commands::frame_limit::set_game_frame_limit,
            commands::frame_limit::game_frame_limit,
            commands::game::start_game_install,
            commands::game::start_patch_install,
            commands::lite_update::lite_update_check,
            commands::lite_update::lite_update_install,
            commands::game::cancel_game_install,
            commands::network::set_network_config,
            commands::network::test_network_config,
            commands::resources::hash_instance_resources,
            commands::vanilla::verify_vanilla_levels,
            commands::vanilla::restore_vanilla_levels,
            commands::blender::blender_find,
            commands::blender::blender_probe,
            commands::blender::blender_configure_bbp,
            commands::blender::blender_open_map,
            commands::blender::bbp_latest_release,
            commands::wine::wine_status,
            commands::wine::install_wine,
            commands::wine::install_rosetta,
            commands::wine::prepare_wine_prefix,
            commands::wine::reset_wine_prefix,
            commands::wine::set_custom_wine,
            commands::wine::open_wine_config,
            commands::ballance::read_options,
            commands::ballance::save_options,
            commands::ballance::read_launch_config,
            commands::ballance::save_launch_config,
            commands::ballance::read_mod_config,
            commands::ballance::save_mod_config,
            commands::ballance::player_info,
            commands::brp::validate_brp,
            commands::brp::import_brp,
            commands::brp::start_brp_import,
            commands::brp::cancel_brp_import
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

/// 用户从下载站点「一键安装」时，浏览器会再拉一次本应用（带 rockoon:// 参数），
/// 被单实例插件拦住并把参数转到已有窗口——这里要做的就是把窗口提到最前，
/// 否则它常常就叠在浏览器后面，用户不知道下载有没有开始。
fn show_singleton_window(app: &AppHandle) {
    let Some(window) = app.webview_windows().values().next().cloned() else {
        return;
    };

    common::webview_memory::set_low(&window, false);
    let _ = window.unminimize();
    let _ = window.show();
    let _ = window.set_focus();

    // Windows 前台窗口锁可能拒绝抢焦点：稍等确认一下，没抢到就闪任务栏兜底
    std::thread::sleep(std::time::Duration::from_millis(120));
    if !window.is_focused().unwrap_or(true) {
        let _ = window.request_user_attention(Some(tauri::UserAttentionType::Informational));
    }
}
