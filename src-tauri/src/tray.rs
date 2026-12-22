use crate::ai_usage::{AiQuotasResponse, AiUsageState};
use crate::brew::BrewService;
use crate::docker::DockerEngine;
use crate::i18n::tr;
use crate::metrics::{format_tray_title, SystemSnapshot, TrayDisplayConfig};
use serde::Serialize;
use std::sync::{Arc, Mutex};
use std::time::Instant;
use tauri::image::Image;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::window::{Effect, EffectState, EffectsBuilder};
use tauri::{AppHandle, Emitter, LogicalSize, Manager, PhysicalPosition, Rect, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

pub const MAIN_TRAY_ID: &str = "main-tray";
pub const POPOVER_LABEL: &str = "popover";
pub const POPOVER_WIDTH: f64 = 348.0;
pub const POPOVER_DEFAULT_HEIGHT: f64 = 524.0;
const POPOVER_MIN_HEIGHT: f64 = 360.0;
const POPOVER_MAX_HEIGHT: f64 = 660.0;

#[derive(Debug, Clone, Serialize)]
pub struct TrayDevStatus {
    pub services: Option<Vec<BrewService>>,
    pub docker: Option<DockerEngine>,
    pub quotas: Option<AiQuotasResponse>,
}

pub struct TrayMenuState {
    localize: Box<dyn Fn() + Send + Sync>,
    services: Mutex<Option<Vec<BrewService>>>,
    docker: Mutex<Option<DockerEngine>>,
    quotas: Mutex<Option<AiQuotasResponse>>,
    last_hidden_at: Mutex<Option<Instant>>,
    last_rendered_mode: Mutex<String>,
    last_net_label: Mutex<Option<(String, String)>>,
}

impl TrayMenuState {
    pub fn snapshot(&self) -> TrayDevStatus {
        TrayDevStatus {
            services: self.services.lock().ok().and_then(|g| g.clone()),
            docker: self.docker.lock().ok().and_then(|g| g.clone()),
            quotas: self.quotas.lock().ok().and_then(|g| g.clone()),
        }
    }

    pub fn mark_popover_hidden(&self) {
        if let Ok(mut guard) = self.last_hidden_at.lock() {
            *guard = Some(Instant::now());
        }
    }

    fn was_just_hidden(&self) -> bool {
        self.last_hidden_at
            .lock()
            .ok()
            .and_then(|g| *g)
            .map(|t| t.elapsed().as_millis() < 260)
            .unwrap_or(false)
    }
}

fn open_main_tab(app: &AppHandle, tab: Option<&str>) {
    hide_popover_window(app);
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.show();
        let _ = win.unminimize();
        let _ = win.set_focus();
        if let Some(t) = tab {
            let _ = win.emit("app://navigate", t);
        }
    }
}

pub fn hide_popover_window(app: &AppHandle) {
    if let Some(popover) = app.get_webview_window(POPOVER_LABEL) {
        if popover.is_visible().unwrap_or(false) {
            let _ = popover.emit("popover://hidden", ());
            let _ = popover.hide();
        }
    }
    if let Some(state) = app.try_state::<Arc<TrayMenuState>>() {
        state.mark_popover_hidden();
    }
}

fn create_popover_window(app: &AppHandle) -> tauri::Result<WebviewWindow> {
    if let Some(existing) = app.get_webview_window(POPOVER_LABEL) {
        return Ok(existing);
    }

    WebviewWindowBuilder::new(
        app,
        POPOVER_LABEL,
        WebviewUrl::App("index.html?window=popover".into()),
    )
    .title("MyMacPulse")
    .inner_size(POPOVER_WIDTH, POPOVER_DEFAULT_HEIGHT)
    .resizable(false)
    .minimizable(false)
    .maximizable(false)
    .decorations(false)
    .transparent(true)
    .always_on_top(true)
    .skip_taskbar(true)
    .shadow(true)
    .visible(false)
    .effects(
        EffectsBuilder::new()
            .effect(Effect::Popover)
            .state(EffectState::Active)
            .radius(14.0)
            .build(),
    )
    .build()
}

fn position_popover_under_rect(app: &AppHandle, popover: &WebviewWindow, rect: Rect) {
    let monitors = app.available_monitors().unwrap_or_default();
    let probe_pos = rect.position.to_physical::<f64>(1.0);

    let target_monitor = monitors
        .iter()
        .find(|m| {
            let mp = m.position();
            let ms = m.size();
            let left = mp.x as f64;
            let right = left + ms.width as f64;
            let top = mp.y as f64;
            let bottom = top + ms.height as f64;
            probe_pos.x >= left && probe_pos.x <= right && probe_pos.y >= top && probe_pos.y <= bottom
        })
        .cloned()
        .or_else(|| popover.current_monitor().ok().flatten())
        .or_else(|| app.primary_monitor().ok().flatten());

    let scale = target_monitor
        .as_ref()
        .map(|m| m.scale_factor())
        .unwrap_or_else(|| popover.scale_factor().unwrap_or(2.0));

    let tray_pos = rect.position.to_physical::<f64>(scale);
    let tray_size = rect.size.to_physical::<f64>(scale);
    let pop_size = popover
        .outer_size()
        .map(|s| (s.width as f64, s.height as f64))
        .unwrap_or((POPOVER_WIDTH * scale, POPOVER_DEFAULT_HEIGHT * scale));

    let mut x = tray_pos.x + (tray_size.width / 2.0) - (pop_size.0 / 2.0);
    let mut y = tray_pos.y + tray_size.height + (6.0 * scale);

    if let Some(mon) = target_monitor {
        let mp = mon.position();
        let ms = mon.size();
        let margin = 8.0 * scale;
        let min_x = mp.x as f64 + margin;
        let max_x = (mp.x as f64 + ms.width as f64 - pop_size.0 - margin).max(min_x);
        x = x.clamp(min_x, max_x);

        let min_y = mp.y as f64 + margin;
        let max_y = (mp.y as f64 + ms.height as f64 - pop_size.1 - margin).max(min_y);
        y = y.clamp(min_y, max_y);
    }

    let _ = popover.set_position(PhysicalPosition::new(x.round() as i32, y.round() as i32));
}

fn toggle_popover(app: &AppHandle, rect: Rect) {
    let state = app.try_state::<Arc<TrayMenuState>>();
    let popover = match create_popover_window(app) {
        Ok(win) => win,
        Err(_) => return,
    };

    if popover.is_visible().unwrap_or(false) {
        let _ = popover.emit("popover://hidden", ());
        let _ = popover.hide();
        if let Some(s) = state {
            s.mark_popover_hidden();
        }
        return;
    }

    if let Some(s) = &state {
        if s.was_just_hidden() {
            return;
        }
    }

    position_popover_under_rect(app, &popover, rect);
    let _ = popover.show();
    let _ = popover.set_focus();
    let _ = popover.emit("popover://shown", ());
}

pub fn setup_tray(app: &AppHandle) -> tauri::Result<Arc<TrayMenuState>> {
    // Compact right-click context menu (left-click lazily opens the Apple Control Center popover)
    let open_main = MenuItem::with_id(app, "open_main", "", true, None::<&str>)?;
    let open_settings =
        MenuItem::with_id(app, "tray_open_settings", "", true, Some("CmdOrCtrl+,"))?;
    let check_updates = MenuItem::with_id(app, "tray_check_updates", "", true, None::<&str>)?;
    let sep = PredefinedMenuItem::separator(app)?;
    let quit_item = MenuItem::with_id(app, "quit_app", "", true, Some("CmdOrCtrl+Q"))?;

    let menu = Menu::with_items(
        app,
        &[&open_main, &open_settings, &check_updates, &sep, &quit_item],
    )?;

    let localize = move || {
        let _ = open_main.set_text(tr("打开主控制台", "Open Dashboard"));
        let _ = open_settings.set_text(tr("设置…", "Settings…"));
        let _ = check_updates.set_text(tr("检查更新…", "Check for Updates…"));
        let _ = quit_item.set_text(tr("退出 MyMacPulse", "Quit MyMacPulse"));
    };

    let tray_icon = Image::from_bytes(include_bytes!("../icons/tray.png"))?;

    TrayIconBuilder::with_id(MAIN_TRAY_ID)
        .icon_templated(tray_icon)
        .menu(&menu)
        .show_menu_on_left_click(false)
        .title("")
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                rect,
                ..
            } = event
            {
                toggle_popover(tray.app_handle(), rect);
            }
        })
        .on_menu_event(|app, event| match event.id.as_ref() {
            "open_main" => open_main_tab(app, None),
            "tray_open_settings" => {
                hide_popover_window(app);
                crate::open_or_focus_settings_window(app);
            }
            "tray_check_updates" => {
                hide_popover_window(app);
                crate::open_or_focus_settings_for_updates(app);
            }
            "quit_app" => app.exit(0),
            _ => {}
        })
        .build(app)?;

    let state = Arc::new(TrayMenuState {
        localize: Box::new(localize),
        services: Mutex::new(None),
        docker: Mutex::new(None),
        quotas: Mutex::new(None),
        last_hidden_at: Mutex::new(None),
        last_rendered_mode: Mutex::new("icon_only".to_string()),
        last_net_label: Mutex::new(None),
    });
    (state.localize)();
    Ok(state)
}

pub fn update_tray_display(app: &AppHandle, snap: &SystemSnapshot, cfg: &TrayDisplayConfig) {
    let Some(tray) = app.tray_by_id(MAIN_TRAY_ID) else {
        return;
    };

    if cfg.mode == "net" {
        let key = crate::tray_icon::net_speed_key(
            snap.network.tx_bytes_per_sec,
            snap.network.rx_bytes_per_sec,
        );
        let unchanged = app
            .try_state::<Arc<TrayMenuState>>()
            .map(|s| {
                let same_mode = s
                    .last_rendered_mode
                    .lock()
                    .ok()
                    .map(|m| m.as_str() == "net")
                    .unwrap_or(false);
                let same_label = s
                    .last_net_label
                    .lock()
                    .ok()
                    .and_then(|g| g.clone())
                    .as_ref()
                    == Some(&key);
                same_mode && same_label
            })
            .unwrap_or(false);
        if unchanged {
            return;
        }
        if let Some(img) = crate::tray_icon::render_net_icon(
            snap.network.tx_bytes_per_sec,
            snap.network.rx_bytes_per_sec,
        ) {
            let _ = tray.set_icon_templated(Some(img));
            let _ = tray.set_title(Some(""));
            if let Some(state) = app.try_state::<Arc<TrayMenuState>>() {
                if let Ok(mut guard) = state.last_rendered_mode.lock() {
                    *guard = "net".to_string();
                }
                if let Ok(mut guard) = state.last_net_label.lock() {
                    *guard = Some(key);
                }
            }
            return;
        }
    }

    let mode_changed = app
        .try_state::<Arc<TrayMenuState>>()
        .and_then(|s| s.last_rendered_mode.lock().ok().map(|m| *m != cfg.mode))
        .unwrap_or(true);

    if mode_changed {
        let icon = match cfg.mode.as_str() {
            "cpu" => crate::tray_icon::render_cpu_icon(),
            "mem" => crate::tray_icon::render_mem_icon(),
            "gpu" => crate::tray_icon::render_gpu_icon(),
            "temp" => crate::tray_icon::render_temp_icon(),
            _ => Image::from_bytes(include_bytes!("../icons/tray.png")).ok(),
        };
        if let Some(img) = icon {
            let _ = tray.set_icon_templated(Some(img));
        }
        if let Some(state) = app.try_state::<Arc<TrayMenuState>>() {
            if let Ok(mut guard) = state.last_rendered_mode.lock() {
                *guard = cfg.mode.clone();
            }
        }
    }

    let _ = tray.set_title(Some(&format_tray_title(snap, cfg)));
}

fn emit_dev_status(app: &AppHandle) {
    if let Some(state) = app.try_state::<Arc<TrayMenuState>>() {
        let payload = state.snapshot();
        let _ = app.emit("tray://dev-status", &payload);
    }
}

pub async fn refresh_tray_dev_status(app: &AppHandle) {
    tokio::join!(
        refresh_services(app),
        refresh_docker(app),
        refresh_quotas(app, false),
    );
}

async fn refresh_services(app: &AppHandle) {
    let services = crate::brew::get_brew_services().await;
    if let Some(state) = app.try_state::<Arc<TrayMenuState>>() {
        if let Ok(mut guard) = state.services.lock() {
            *guard = Some(services);
        }
    }
    emit_dev_status(app);
}

async fn refresh_docker(app: &AppHandle) {
    let engine = crate::docker::get_docker_engine().await;
    if let Some(state) = app.try_state::<Arc<TrayMenuState>>() {
        if let Ok(mut guard) = state.docker.lock() {
            *guard = Some(engine);
        }
    }
    emit_dev_status(app);
}

async fn refresh_quotas(app: &AppHandle, force_ai: bool) {
    if let Some(ai_state) = app.try_state::<Arc<AiUsageState>>() {
        if let Ok(q) = crate::ai_usage::get_ai_quotas(ai_state, force_ai).await {
            if let Some(state) = app.try_state::<Arc<TrayMenuState>>() {
                if let Ok(mut guard) = state.quotas.lock() {
                    *guard = Some(q);
                }
            }
            emit_dev_status(app);
        }
    }
}

pub fn update_language(app: &AppHandle) {
    if let Some(state) = app.try_state::<Arc<TrayMenuState>>() {
        (state.localize)();
    }
}

#[tauri::command]
pub fn get_tray_dev_status(state: tauri::State<'_, Arc<TrayMenuState>>) -> TrayDevStatus {
    state.snapshot()
}

#[tauri::command]
pub async fn refresh_tray_dev_status_cmd(app: AppHandle, force_ai: bool) -> TrayDevStatus {
    tokio::join!(
        refresh_services(&app),
        refresh_docker(&app),
        refresh_quotas(&app, force_ai),
    );
    app.state::<Arc<TrayMenuState>>().snapshot()
}

#[tauri::command]
pub async fn tray_toggle_brew_service(
    app: AppHandle,
    name: String,
    action: String,
) -> Result<Vec<BrewService>, String> {
    let services = crate::brew::control_brew_service(name, action).await?;
    if let Some(state) = app.try_state::<Arc<TrayMenuState>>() {
        if let Ok(mut guard) = state.services.lock() {
            *guard = Some(services.clone());
        }
    }
    emit_dev_status(&app);
    Ok(services)
}

#[tauri::command]
pub async fn tray_toggle_docker_engine(
    app: AppHandle,
    action: String,
) -> Result<DockerEngine, String> {
    let _ = crate::docker::control_docker_engine(action).await?;
    tokio::time::sleep(std::time::Duration::from_millis(1200)).await;
    let engine = crate::docker::get_docker_engine().await;
    if let Some(state) = app.try_state::<Arc<TrayMenuState>>() {
        if let Ok(mut guard) = state.docker.lock() {
            *guard = Some(engine.clone());
        }
    }
    emit_dev_status(&app);
    Ok(engine)
}

#[tauri::command]
pub fn resize_popover(app: AppHandle, height: f64) {
    if let Some(popover) = app.get_webview_window(POPOVER_LABEL) {
        let clamped = height.clamp(POPOVER_MIN_HEIGHT, POPOVER_MAX_HEIGHT).ceil();
        let _ = popover.set_size(LogicalSize::new(POPOVER_WIDTH, clamped));
    }
}

#[tauri::command]
pub fn hide_popover(app: AppHandle) {
    hide_popover_window(&app);
}
