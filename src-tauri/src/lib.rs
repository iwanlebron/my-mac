mod ai_usage;
mod airpods;
mod autostart;
mod brew;
mod clipboard;
mod disk_bench;
mod display;
mod docker;
mod env_path;
mod go_versions;
mod i18n;
mod iphone;
mod local_ai;
mod metrics;
mod speedtest;
mod tray;
mod tray_icon;
mod updater;

use std::sync::Arc;
use std::time::Duration;
use tauri::menu::{Menu, MenuItem, MenuItemKind, PredefinedMenuItem};
use tauri::{AppHandle, Emitter, Manager, RunEvent, WebviewUrl, WebviewWindowBuilder, WindowEvent};

use ai_usage::AiUsageState;
use airpods::AirPodsState;
use brew::BrewState;
use clipboard::ClipboardState;
use display::DisplayState;
use docker::DockerState;
use go_versions::GoState;
use i18n::tr;
use iphone::IphoneState;
use local_ai::LocalAiState;
use metrics::{HardwareSampler, MetricsState};
use speedtest::SpeedTestState;
use updater::UpdaterState;

struct AppMenuItems {
    settings: MenuItem<tauri::Wry>,
    check_updates: MenuItem<tauri::Wry>,
}

fn update_language(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("settings") {
        let _ = win.set_title(tr("MyMacPulse 设置", "MyMacPulse Settings"));
    }
    if let Some(items) = app.try_state::<AppMenuItems>() {
        let _ = items.settings.set_text(tr("设置…", "Settings…"));
        let _ = items
            .check_updates
            .set_text(tr("检查更新…", "Check for Updates…"));
    }
    let _ = app.emit("app://language", i18n::get_locale());
    tray::update_language(app);
}

fn open_settings_window_inner(app: &AppHandle, auto_check_updates: bool) {
    tray::hide_popover_window(app);
    if let Some(win) = app.get_webview_window("settings") {
        let _ = win.emit("settings://refresh", ());
        if auto_check_updates {
            let _ = win.emit("settings://check-updates", ());
        }
        let _ = win.show();
        let _ = win.unminimize();
        let _ = win.set_focus();
        return;
    }

    let url = if auto_check_updates {
        "index.html?window=settings&checkUpdates=1"
    } else {
        "index.html?window=settings"
    };

    if WebviewWindowBuilder::new(app, "settings", WebviewUrl::App(url.into()))
        .title(tr("MyMacPulse 设置", "MyMacPulse Settings"))
        .inner_size(500.0, 496.0)
        .resizable(false)
        .minimizable(false)
        .maximizable(false)
        .visible(false)
        .center()
        .build()
        .is_ok()
    {
        // Fallback reveal in case frontend signal is delayed
        let handle = app.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(Duration::from_millis(260)).await;
            if let Some(win) = handle.get_webview_window("settings") {
                if !win.is_visible().unwrap_or(true) {
                    let _ = win.show();
                    let _ = win.set_focus();
                }
            }
        });
    }
}

pub fn open_or_focus_settings_window(app: &AppHandle) {
    open_settings_window_inner(app, false);
}

pub fn open_or_focus_settings_for_updates(app: &AppHandle) {
    open_settings_window_inner(app, true);
}

#[tauri::command]
fn open_settings_window(app: AppHandle) {
    open_or_focus_settings_window(&app);
}

#[tauri::command]
fn reveal_settings_window(app: AppHandle) {
    if let Some(win) = app.get_webview_window("settings") {
        let _ = win.show();
        let _ = win.set_focus();
    }
}

#[tauri::command]
fn open_main_window(app: AppHandle, tab: Option<String>) {
    if let Some(popover) = app.get_webview_window("popover") {
        let _ = popover.hide();
    }
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.show();
        let _ = win.unminimize();
        let _ = win.set_focus();
        if let Some(t) = tab {
            let _ = win.emit("app://navigate", t);
        }
    }
}

#[tauri::command]
fn open_external_url(url: String) -> Result<(), String> {
    if !url.starts_with("http://") && !url.starts_with("https://") {
        return Err(tr("仅支持 http/https 链接", "Only HTTP and HTTPS URLs are supported").to_string());
    }
    std::process::Command::new("/usr/bin/open")
        .arg(&url)
        .spawn()
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
fn reveal_in_finder(path: String) -> Result<(), String> {
    let p = std::path::Path::new(&path);
    if !p.exists() {
        return Err(tr("文件或文件夹不存在", "File or folder does not exist").to_string());
    }
    std::process::Command::new("/usr/bin/open")
        .arg("-R")
        .arg(p)
        .spawn()
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
fn quit_app(app: AppHandle) {
    app.exit(0);
}

#[tauri::command]
fn set_window_theme(app: AppHandle, theme: String) -> Result<(), String> {
    if let Some(win) = app.get_webview_window("main") {
        let t = match theme.as_str() {
            "light" => Some(tauri::Theme::Light),
            "dark" => Some(tauri::Theme::Dark),
            _ => None,
        };
        win.set_theme(t).map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let metrics_state = MetricsState::new();
    i18n::apply(metrics_state.tray_config.lock().unwrap().language);
    let brew_state = BrewState::new();
    let docker_state = DockerState::new();
    let go_state = GoState::new();
    let iphone_state = Arc::new(IphoneState::new());
    let airpods_state = Arc::new(AirPodsState::new());
    let local_ai_state = LocalAiState::new();

    let metrics_for_loop = Arc::clone(&metrics_state);
    let local_ai_for_exit = Arc::clone(&local_ai_state);

    let app = tauri::Builder::default()
        .manage(metrics_state)
        .manage(brew_state)
        .manage(docker_state)
        .manage(go_state)
        .manage(iphone_state)
        .manage(airpods_state)
        .manage(local_ai_state)
        .invoke_handler(tauri::generate_handler![
            open_main_window,
            open_settings_window,
            reveal_settings_window,
            open_external_url,
            reveal_in_finder,
            quit_app,
            set_window_theme,
            autostart::get_autostart_enabled,
            autostart::set_autostart_enabled,
            i18n::get_locale,
            metrics::get_metrics_history,
            metrics::get_disk_history,
            metrics::get_tray_config,
            metrics::set_tray_config,
            tray::get_tray_dev_status,
            tray::refresh_tray_dev_status_cmd,
            tray::tray_toggle_brew_service,
            tray::tray_toggle_docker_engine,
            tray::resize_popover,
            tray::hide_popover,
            speedtest::start_speed_test,
            speedtest::cancel_speed_test,
            speedtest::get_speed_test_history,
            disk_bench::start_disk_bench,
            clipboard::get_clipboard_history,
            clipboard::copy_clipboard_entry,
            clipboard::delete_clipboard_entry,
            clipboard::clear_clipboard_history,
            brew::get_brew_overview,
            brew::search_brew,
            brew::control_brew_service,
            brew::run_brew_task,
            brew::export_brewfile,
            docker::get_docker_overview,
            docker::get_docker_stats,
            docker::get_docker_disk_usage,
            docker::control_docker_engine,
            docker::control_docker_container,
            docker::control_compose_project,
            docker::open_docker_shell,
            docker::start_docker_logs,
            docker::stop_docker_logs,
            docker::pull_docker_image,
            docker::remove_docker_image,
            docker::remove_docker_volume,
            docker::prune_docker,
            go_versions::get_go_overview,
            go_versions::get_go_remote_versions,
            go_versions::check_go_tools_updates,
            go_versions::set_go_version,
            go_versions::run_go_task,
            ai_usage::get_cached_ai_quotas,
            ai_usage::get_ai_quotas,
            ai_usage::get_ai_token_analytics,
            ai_usage::link_codex_cli_to_path,
            local_ai::get_local_ai_overview,
            local_ai::start_mlx_server,
            local_ai::stop_mlx_server,
            local_ai::pull_mlx_model,
            local_ai::delete_mlx_model,
            local_ai::install_mlx_lm,
            local_ai::chat_local_ai,
            local_ai::cancel_local_ai_chat,
            local_ai::fetch_latest_mlx_models,
            iphone::get_iphone_status,
            iphone::install_libimobiledevice,
            iphone::get_iphone_apps,
            iphone::get_iphone_app_icons,
            iphone::uninstall_iphone_app,
            iphone::install_ideviceinstaller,
            airpods::get_airpods_status,
            display::get_display_status,
            display::set_display_ddc,
            display::set_display_profile,
            display::set_display_gamma,
            display::apply_display_preset,
            display::set_builtin_display_brightness,
            display::set_display_sync,
            updater::get_app_version,
            updater::check_for_updates,
            updater::install_update,
            updater::cancel_update,
            updater::open_downloaded_dmg,
        ])
        .setup(move |app| {
            autostart::sync_bundle_path_if_enabled();
            if !autostart::launched_via_autostart() {
                if let Some(win) = app.get_webview_window("main") {
                    let _ = win.show();
                    let _ = win.set_focus();
                }
            }
            app.manage(AiUsageState::new(app.path().app_cache_dir().ok()));
            app.manage(UpdaterState::new(app.path().app_cache_dir().ok()));
            app.manage(SpeedTestState::new(app.path().app_data_dir().ok()));
            app.manage(Arc::new(DisplayState::new(app.path().app_data_dir().ok())));
            app.manage(Arc::new(ClipboardState::new(app.path().app_data_dir().ok())));
            app.manage(disk_bench::DiskBenchState::new());
            // Attach native macOS Application Menu with "设置… (⌘,)" and "检查更新…"
            if let Ok(menu) = Menu::default(app.handle()) {
                if let Ok(items) = menu.items() {
                    if let Some(MenuItemKind::Submenu(app_sub)) = items.first() {
                        if let (Ok(settings_item), Ok(check_updates_item), Ok(sep)) = (
                            MenuItem::with_id(
                                app,
                                "app_open_settings",
                                tr("设置…", "Settings…"),
                                true,
                                Some("CmdOrCtrl+,"),
                            ),
                            MenuItem::with_id(
                                app,
                                "app_check_updates",
                                tr("检查更新…", "Check for Updates…"),
                                true,
                                None::<&str>,
                            ),
                            PredefinedMenuItem::separator(app),
                        ) {
                            let _ =
                                app_sub.insert_items(&[&settings_item, &check_updates_item, &sep], 2);
                            app.manage(AppMenuItems {
                                settings: settings_item,
                                check_updates: check_updates_item,
                            });
                        }
                    }
                }
                let _ = app.set_menu(menu);
            }

            let tray_state = tray::setup_tray(app.handle())?;
            app.manage(tray_state);

            let handle = app.handle().clone();
            let state = Arc::clone(&metrics_for_loop);
            // Process scans, IOKit and system_profiler are blocking. Keep them off the
            // async workers that service UI commands and subprocess output.
            std::thread::Builder::new()
                .name("hardware-sampler".into())
                .spawn(move || {
                    let start = std::time::Instant::now();
                    let mut sampler = HardwareSampler::new();
                    // CPU sampling starts during construction, before the battery probe.
                    std::thread::sleep(Duration::from_millis(250).saturating_sub(start.elapsed()));
                    loop {
                        let main_visible = handle
                            .get_webview_window("main")
                            .and_then(|w| w.is_visible().ok())
                            .unwrap_or(false);
                        let popover_visible = handle
                            .get_webview_window(tray::POPOVER_LABEL)
                            .and_then(|w| w.is_visible().ok())
                            .unwrap_or(false);
                        let ui_visible = main_visible || popover_visible;

                        let cfg = state
                            .tray_config
                            .lock()
                            .map(|c| c.clone())
                            .unwrap_or_default();

                        // If no window is visible and tray is icon-only, skip sampling completely.
                        if !ui_visible && cfg.mode == "icon_only" {
                            std::thread::sleep(Duration::from_secs(1));
                            continue;
                        }

                        let snap = sampler.sample_adaptive(ui_visible, main_visible, &cfg.mode);
                        state.push_snapshot(snap.clone());
                        if ui_visible {
                            let _ = handle.emit("metrics://tick", &snap);
                        }

                        let app = handle.clone();
                        let update = handle.run_on_main_thread(move || {
                            let metrics = app.state::<Arc<MetricsState>>();
                            let latest_cfg = metrics
                                .tray_config
                                .lock()
                                .map(|c| c.clone())
                                .unwrap_or_default();
                            tray::update_tray_display(&app, &snap, &latest_cfg);
                        });
                        if update.is_err() {
                            break;
                        }
                        std::thread::sleep(Duration::from_secs(1));
                    }
                })?;

            // Periodically sync Brew services & Docker status into native tray popover
            let dev_handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                loop {
                    tray::refresh_tray_services_and_docker(&dev_handle).await;
                    tokio::time::sleep(Duration::from_secs(90)).await;
                }
            });

            // Automatically refresh AI quotas every 5 minutes while the app is running
            ai_usage::spawn_auto_refresh_loop(app.handle().clone());

            // Watch USB iPhone presence so the sidebar entry appears only when connected
            iphone::spawn_monitor_loop(app.handle().clone());

            // Watch Bluetooth AirPods connection & battery status
            airpods::spawn_monitor_loop(app.handle().clone());

            // Watch external displays (DDC/CI & built-in brightness sync)
            display::spawn_monitor_loop(app.handle().clone());

            // Watch macOS pasteboard changes (keep latest 10 entries)
            clipboard::spawn_monitor_loop(app.handle().clone());

            Ok(())
        })
        .on_menu_event(|app, event| match event.id().as_ref() {
            "app_open_settings" => open_or_focus_settings_window(app),
            "app_check_updates" => open_or_focus_settings_for_updates(app),
            _ => {}
        })
        .on_window_event(|window, event| match event {
            WindowEvent::Focused(false) if window.label() == tray::POPOVER_LABEL => {
                tray::hide_popover_window(window.app_handle());
            }
            WindowEvent::Focused(true) if window.label() == "main" => {
                ai_usage::nudge_auto_refresh_if_due(window.app_handle());
            }
            WindowEvent::CloseRequested { api, .. } => {
                if window.label() == tray::POPOVER_LABEL {
                    api.prevent_close();
                    tray::hide_popover_window(window.app_handle());
                } else if window.label() == "settings" {
                    api.prevent_close();
                    let _ = window.hide();
                } else if window.label() == "main" {
                    let close_to_tray = window
                        .app_handle()
                        .try_state::<Arc<MetricsState>>()
                        .and_then(|s| s.tray_config.lock().ok().map(|c| c.close_to_tray))
                        .unwrap_or(true);
                    if close_to_tray {
                        api.prevent_close();
                        let _ = window.hide();
                    } else {
                        window.app_handle().exit(0);
                    }
                }
            }
            _ => {}
        })
        .build(tauri::generate_context!())
        .expect("error while building MyMacPulse");

    app.run(move |app_handle, event| {
        if let RunEvent::Exit = event {
            local_ai_for_exit.shutdown_sync();
        }
        if let RunEvent::Reopen { .. } = event {
            ai_usage::nudge_auto_refresh_if_due(app_handle);
            if let Some(win) = app_handle.get_webview_window("main") {
                let _ = win.show();
                let _ = win.unminimize();
                let _ = win.set_focus();
            }
        }
    });
}
