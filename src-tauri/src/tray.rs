use crate::i18n::{tr, tr_format};
use std::sync::{Arc, Mutex};
use tauri::image::Image;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::tray::TrayIconBuilder;
use tauri::{AppHandle, Emitter, Manager, Wry};

use crate::ai_usage::AiUsageState;
use crate::metrics::{format_bytes_human, format_speed_human, SystemSnapshot};

pub const MAIN_TRAY_ID: &str = "main-tray";

pub struct TrayMenuState {
    localize: Box<dyn Fn() + Send + Sync>,
    services: Mutex<Option<Vec<crate::brew::BrewService>>>,
    docker: Mutex<Option<crate::docker::DockerEngine>>,
    quotas: Mutex<Option<crate::ai_usage::AiQuotasResponse>>,
    pub cpu_item: MenuItem<Wry>,
    pub mem_item: MenuItem<Wry>,
    pub gpu_item: MenuItem<Wry>,
    pub thermal_item: MenuItem<Wry>,
    pub disk_item: MenuItem<Wry>,
    pub net_item: MenuItem<Wry>,
    pub ai_agy_gemini_item: MenuItem<Wry>,
    pub ai_agy_other_item: MenuItem<Wry>,
    pub ai_gpt_item: MenuItem<Wry>,
    pub brew_submenu: Submenu<Wry>,
    pub docker_status_item: MenuItem<Wry>,
    pub docker_toggle_item: MenuItem<Wry>,
}

fn open_main_tab(app: &AppHandle, tab: Option<&str>) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.show();
        let _ = win.unminimize();
        let _ = win.set_focus();
        if let Some(t) = tab {
            let _ = win.emit("app://navigate", t);
        }
    }
}

pub fn setup_tray(app: &AppHandle) -> tauri::Result<Arc<TrayMenuState>> {
    let hw_header = PredefinedMenuItem::section_header(app, "")?;
    let cpu_item = MenuItem::with_id(
        app,
        "nav_hw_cpu",
        tr("CPU 处理器:  采集中...", "CPU: Collecting…"),
        true,
        None::<&str>,
    )?;
    let mem_item = MenuItem::with_id(
        app,
        "nav_hw_mem",
        tr("统一内存:    采集中...", "Unified Memory: Collecting…"),
        true,
        None::<&str>,
    )?;
    let gpu_item = MenuItem::with_id(
        app,
        "nav_hw_gpu",
        tr("GPU 引擎:    采集中...", "GPU: Collecting…"),
        true,
        None::<&str>,
    )?;
    let thermal_item = MenuItem::with_id(
        app,
        "nav_hw_thermal",
        tr(
            "温度与功耗:  采集中...",
            "Temperature and Power: Collecting…",
        ),
        true,
        None::<&str>,
    )?;
    let disk_item = MenuItem::with_id(
        app,
        "nav_hw_disk",
        tr("磁盘空间:    采集中...", "Disk Space: Collecting…"),
        true,
        None::<&str>,
    )?;
    let net_item = MenuItem::with_id(
        app,
        "nav_net",
        tr("实时网络:    采集中...", "Network: Collecting…"),
        true,
        None::<&str>,
    )?;

    let sep1 = PredefinedMenuItem::separator(app)?;
    let dev_header = PredefinedMenuItem::section_header(app, "")?;

    // AI Submenu
    let ai_agy_gemini_item = MenuItem::with_id(app, "ai_agy_g", "", true, None::<&str>)?;
    let ai_agy_other_item =
        MenuItem::with_id(app, "ai_agy_o", "AGY Claude/GPT: --", true, None::<&str>)?;
    let ai_gpt_item = MenuItem::with_id(app, "ai_gpt", "", true, None::<&str>)?;
    let ai_sep = PredefinedMenuItem::separator(app)?;
    let ai_refresh = MenuItem::with_id(app, "ai_refresh", "", true, None::<&str>)?;
    let open_ai = MenuItem::with_id(app, "open_ai", "", true, None::<&str>)?;
    let ai_submenu = Submenu::with_id_and_items(
        app,
        "sub_ai",
        "",
        true,
        &[
            &ai_agy_gemini_item,
            &ai_agy_other_item,
            &ai_gpt_item,
            &ai_sep,
            &ai_refresh,
            &open_ai,
        ],
    )?;

    // Brew Services Submenu (populated asynchronously)
    let brew_loading = MenuItem::with_id(app, "brew_loading", "", false, None::<&str>)?;
    let brew_sep = PredefinedMenuItem::separator(app)?;
    let open_brew = MenuItem::with_id(app, "open_homebrew", "", true, None::<&str>)?;
    let brew_submenu = Submenu::with_id_and_items(
        app,
        "sub_brew",
        "",
        true,
        &[&brew_loading, &brew_sep, &open_brew],
    )?;

    // Docker Submenu
    let docker_status_item = MenuItem::with_id(app, "docker_status", "", false, None::<&str>)?;
    let docker_toggle_item = MenuItem::with_id(app, "docker_toggle", "", true, None::<&str>)?;
    let docker_sep = PredefinedMenuItem::separator(app)?;
    let open_docker = MenuItem::with_id(app, "open_docker", "", true, None::<&str>)?;
    let docker_submenu = Submenu::with_id_and_items(
        app,
        "sub_docker",
        "",
        true,
        &[
            &docker_status_item,
            &docker_toggle_item,
            &docker_sep,
            &open_docker,
        ],
    )?;

    let sep2 = PredefinedMenuItem::separator(app)?;
    let open_speed = MenuItem::with_id(app, "open_speedtest", "", true, None::<&str>)?;
    let open_main = MenuItem::with_id(app, "open_main", "", true, None::<&str>)?;
    let open_settings =
        MenuItem::with_id(app, "tray_open_settings", "", true, Some("CmdOrCtrl+,"))?;
    let sep3 = PredefinedMenuItem::separator(app)?;
    let quit_item = MenuItem::with_id(app, "quit_app", "", true, Some("CmdOrCtrl+Q"))?;

    let menu = Menu::with_items(
        app,
        &[
            &hw_header,
            &cpu_item,
            &mem_item,
            &gpu_item,
            &thermal_item,
            &disk_item,
            &net_item,
            &sep1,
            &dev_header,
            &ai_submenu,
            &brew_submenu,
            &docker_submenu,
            &sep2,
            &open_speed,
            &open_main,
            &open_settings,
            &sep3,
            &quit_item,
        ],
    )?;

    let brew_menu = brew_submenu.clone();
    let localize = move || {
        let _ = hw_header.set_text(tr("实时硬件状态", "Live Hardware"));
        let _ = dev_header.set_text(tr("开发服务与 AI 配额", "Developer Services and AI Quotas"));
        let _ = ai_refresh.set_text(tr("立即刷新 AI 配额", "Refresh AI Quotas"));
        let _ = open_ai.set_text(tr("打开 AI 用量中心...", "Open AI Quotas and Usage…"));
        let _ = ai_submenu.set_text(tr("AI 剩余额度", "Remaining AI Quotas"));
        let _ = brew_loading.set_text(tr("正在读取服务...", "Loading services…"));
        let _ = open_brew.set_text(tr("打开 Homebrew 管理...", "Open Homebrew…"));
        let _ = brew_menu.set_text(tr("Homebrew 服务", "Homebrew Services"));
        let _ = open_docker.set_text(tr("打开 Docker 管理...", "Open Docker…"));
        let _ = docker_submenu.set_text(tr("Docker 容器引擎", "Docker Engine"));
        let _ = open_speed.set_text(tr("开始网络测速...", "Open Speed Test…"));
        let _ = open_main.set_text(tr("打开主控制台", "Open Dashboard"));
        let _ = open_settings.set_text(tr("设置…", "Settings…"));
        let _ = quit_item.set_text(tr("退出 MyMacPulse", "Quit MyMacPulse"));
    };
    let tray_icon = Image::from_bytes(include_bytes!("../icons/tray.png"))?;

    TrayIconBuilder::with_id(MAIN_TRAY_ID)
        .icon_templated(tray_icon)
        .menu(&menu)
        .show_menu_on_left_click(true)
        .title("")
        .on_menu_event(|app, event| {
            let id = event.id.as_ref();
            if let Some(rest) = id.strip_prefix("brew_svc:") {
                if let Some((cur_status, svc_name)) = rest.split_once(':') {
                    let action = if cur_status == "started" {
                        "stop".to_string()
                    } else {
                        "start".to_string()
                    };
                    let name = svc_name.to_string();
                    let handle = app.clone();
                    tauri::async_runtime::spawn(async move {
                        let services = match crate::brew::control_brew_service(name, action).await {
                            Ok(services) => services,
                            Err(_) => crate::brew::get_brew_services().await,
                        };
                        update_services(&handle, services);
                    });
                }
                return;
            }

            match id {
                "nav_hw_cpu" | "nav_hw_mem" | "nav_hw_gpu" | "nav_hw_thermal" | "nav_hw_disk" => {
                    open_main_tab(app, Some("hardware"));
                }
                "nav_net" | "open_speedtest" => {
                    open_main_tab(app, Some("network"));
                }
                "open_homebrew" => open_main_tab(app, Some("homebrew")),
                "open_docker" => open_main_tab(app, Some("docker")),
                "open_ai" | "ai_agy_g" | "ai_agy_o" | "ai_gpt" => open_main_tab(app, Some("ai")),
                "ai_refresh" => {
                    let handle = app.clone();
                    tauri::async_runtime::spawn(async move {
                        refresh_quotas(&handle, true).await;
                    });
                }
                "docker_toggle" => {
                    let handle = app.clone();
                    let is_running = app
                        .try_state::<Arc<TrayMenuState>>()
                        .and_then(|s| s.docker.lock().ok()?.as_ref().map(|d| d.running))
                        .unwrap_or(false);
                    let action = if is_running { "stop" } else { "start" }.to_string();
                    tauri::async_runtime::spawn(async move {
                        let _ = crate::docker::control_docker_engine(action).await;
                        tokio::time::sleep(std::time::Duration::from_millis(1200)).await;
                        refresh_docker(&handle).await;
                    });
                }
                "open_main" => open_main_tab(app, None),
                "tray_open_settings" => crate::open_or_focus_settings_window(app),
                "quit_app" => app.exit(0),
                _ => {}
            }
        })
        .build(app)?;

    let state = Arc::new(TrayMenuState {
        localize: Box::new(localize),
        services: Mutex::new(None),
        docker: Mutex::new(None),
        quotas: Mutex::new(None),
        cpu_item,
        mem_item,
        gpu_item,
        thermal_item,
        disk_item,
        net_item,
        ai_agy_gemini_item,
        ai_agy_other_item,
        ai_gpt_item,
        brew_submenu,
        docker_status_item,
        docker_toggle_item,
    });
    localize_menu(&state);
    Ok(state)
}

pub fn update_tray_hardware(state: &TrayMenuState, snap: &SystemSnapshot) {
    let cpu_txt = tr_format!(
        "CPU 处理器:  {:4.1}%   (P核 {:.0}% · E核 {:.0}%)",
        "CPU:  {:4.1}%   (P-cores {:.0}% · E-cores {:.0}%)",
        snap.cpu.total_usage,
        snap.cpu.p_core_avg,
        snap.cpu.e_core_avg
    );
    let _ = state.cpu_item.set_text(cpu_txt);

    let pressure = match snap.memory.pressure_level.as_str() {
        "warn" => tr("偏高", "High"),
        "critical" => tr("紧缺", "Critical"),
        _ => tr("正常", "Normal"),
    };
    let mem_txt = tr_format!(
        "统一内存:    {:4.1}%   ({} / {} · {})",
        "Unified Memory:  {:4.1}%   ({} / {} · {})",
        snap.memory.usage_percent,
        format_bytes_human(snap.memory.used_bytes),
        format_bytes_human(snap.memory.total_bytes),
        pressure
    );
    let _ = state.mem_item.set_text(mem_txt);

    let gpu_txt = tr_format!(
        "GPU 引擎:    {:4.0}%   (显存 {})",
        "GPU:  {:4.0}%   (Memory {})",
        snap.gpu.device_utilization,
        format_bytes_human(snap.gpu.in_use_memory_bytes)
    );
    let _ = state.gpu_item.set_text(gpu_txt);

    let tp = &snap.thermal_power;
    let max_fan = tp.fans.iter().map(|f| f.rpm).fold(0.0f32, f32::max);
    let fan_str = if tp.fans.is_empty() {
        String::new()
    } else if max_fan < 50.0 {
        tr(" · 风扇静音", " · Fans stopped").to_string()
    } else {
        format!(" · {:.0} RPM", max_fan)
    };
    let batt_str = if tp.has_battery {
        tr_format!(" · 电量 {}%", " · Battery {}%", tp.charge_percent)
    } else {
        String::new()
    };
    let thermal_txt = tr_format!(
        "温度与功耗:  {:.1}°C{} · {:.1} W{}",
        "Temperature and Power:  {:.1}°C{} · {:.1} W{}",
        tp.soc_temp_avg_c,
        fan_str,
        tp.system_power_watts,
        batt_str
    );
    let _ = state.thermal_item.set_text(thermal_txt);

    let avail_str = snap
        .disk
        .volumes
        .iter()
        .find(|v| v.mount_point == "/")
        .map(|v| format_bytes_human(v.available_bytes))
        .unwrap_or_else(|| "-".to_string());
    let disk_txt = tr_format!(
        "磁盘可用:    {}   (读 {} · 写 {})",
        "Free Disk Space:  {}   (Read {} · Write {})",
        avail_str,
        format_speed_human(snap.disk.read_bytes_per_sec),
        format_speed_human(snap.disk.write_bytes_per_sec)
    );
    let _ = state.disk_item.set_text(disk_txt);

    let net_txt = tr_format!(
        "实时网络 ({}):  ↓ {}  ·  ↑ {}",
        "Network ({}):  ↓ {}  ·  ↑ {}",
        snap.network.interface_name,
        format_speed_human(snap.network.rx_bytes_per_sec),
        format_speed_human(snap.network.tx_bytes_per_sec)
    );
    let _ = state.net_item.set_text(net_txt);
}

pub async fn refresh_tray_dev_status(app: &AppHandle) {
    tokio::join!(
        async { update_services(app, crate::brew::get_brew_services().await) },
        refresh_docker(app),
        refresh_quotas(app, false),
    );
}

fn update_services(app: &AppHandle, services: Vec<crate::brew::BrewService>) {
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        let state = handle.state::<Arc<TrayMenuState>>();
        render_services(&handle, &state, &services);
        *state.services.lock().unwrap() = Some(services);
    });
}

async fn refresh_docker(app: &AppHandle) {
    let engine = crate::docker::get_docker_engine().await;
    let state = Arc::clone(&app.state::<Arc<TrayMenuState>>());
    let _ = app.run_on_main_thread(move || {
        render_docker(&state, &engine);
        *state.docker.lock().unwrap() = Some(engine);
    });
}

async fn refresh_quotas(app: &AppHandle, force_ai: bool) {
    if let Some(ai_state) = app.try_state::<Arc<AiUsageState>>() {
        if let Ok(q) = crate::ai_usage::get_ai_quotas(ai_state, force_ai).await {
            let state = Arc::clone(&app.state::<Arc<TrayMenuState>>());
            let _ = app.run_on_main_thread(move || {
                render_quotas(&state, &q);
                *state.quotas.lock().unwrap() = Some(q);
            });
        }
    }
}

// Reuse the latest samples on a language change without launching any CLI commands.
pub fn update_language(app: &AppHandle) {
    let state = app.state::<Arc<TrayMenuState>>();
    localize_menu(&state);
    let services = state.services.lock().unwrap().clone();
    let docker = state.docker.lock().unwrap().clone();
    let quotas = state.quotas.lock().unwrap().clone();
    if let Some(services) = services {
        render_services(app, &state, &services);
    }
    if let Some(engine) = docker {
        render_docker(&state, &engine);
    }
    if let Some(q) = quotas {
        render_quotas(&state, &q);
    }
    let metrics = app.state::<Arc<crate::metrics::MetricsState>>();
    let latest = metrics
        .history
        .lock()
        .ok()
        .and_then(|history| history.back().cloned());
    if let Some(snap) = latest {
        update_tray_hardware(&state, &snap);
    }
}

fn localize_menu(state: &TrayMenuState) {
    (state.localize)();
    if state.docker.lock().unwrap().is_none() {
        let _ = state.docker_status_item.set_text(tr(
            "Docker / OrbStack: 检测中...",
            "Docker / OrbStack: Checking…",
        ));
        let _ = state
            .docker_toggle_item
            .set_text(tr("启动 / 停止容器引擎", "Start / Stop Engine"));
    }
    if state.quotas.lock().unwrap().is_none() {
        let _ = state
            .ai_agy_gemini_item
            .set_text(tr("AGY Gemini: 正在同步...", "AGY Gemini: Syncing…"));
        let _ = state.ai_gpt_item.set_text(tr(
            "GPT Codex (Plus): 正在同步...",
            "GPT Codex (Plus): Syncing…",
        ));
    }
}

fn render_services(app: &AppHandle, tray_state: &TrayMenuState, services: &[crate::brew::BrewService]) {
    // Update Brew Services submenu
    if let Ok(existing) = tray_state.brew_submenu.items() {
        for _ in 0..existing.len() {
            let _ = tray_state.brew_submenu.remove_at(0);
        }
    }
    if services.is_empty() {
        if let Ok(empty_item) = MenuItem::with_id(
            app,
            "brew_empty",
            tr("暂无托管服务", "No managed services"),
            false,
            None::<&str>,
        ) {
            let _ = tray_state.brew_submenu.append(&empty_item);
        }
    } else {
        for svc in services.iter().take(12) {
            let running = svc.status == "started";
            let dot = if running { "●" } else { "○" };
            let hint = if running {
                tr("运行中 — 点击停止", "Running — Click to stop")
            } else {
                tr("已停止 — 点击启动", "Stopped — Click to start")
            };
            let id = format!("brew_svc:{}:{}", svc.status, svc.name);
            let label = format!("{dot} {}  ({hint})", svc.name);
            if let Ok(item) = MenuItem::with_id(app, id, label, true, None::<&str>) {
                let _ = tray_state.brew_submenu.append(&item);
            }
        }
    }
    if let (Ok(sep), Ok(open_brew)) = (
        PredefinedMenuItem::separator(app),
        MenuItem::with_id(
            app,
            "open_homebrew",
            tr("打开 Homebrew 管理...", "Open Homebrew…"),
            true,
            None::<&str>,
        ),
    ) {
        let _ = tray_state.brew_submenu.append(&sep);
        let _ = tray_state.brew_submenu.append(&open_brew);
    }
}

fn render_docker(tray_state: &TrayMenuState, status: &crate::docker::DockerEngine) {
    if status.running {
        let _ = tray_state.docker_status_item.set_text(tr_format!(
            "● {} 运行中 ({} / {} 容器)",
            "● {} running ({} / {} containers)",
            status.engine_name,
            status.running_count,
            status.total
        ));
        let _ = tray_state
            .docker_toggle_item
            .set_text(tr("停止容器引擎", "Stop Engine"));
    } else {
        let _ = tray_state
            .docker_status_item
            .set_text(format!("○ {}", status.engine_name));
        let _ = tray_state
            .docker_toggle_item
            .set_text(tr("启动容器引擎", "Start Engine"));
    }
}

fn render_quotas(tray_state: &TrayMenuState, q: &crate::ai_usage::AiQuotasResponse) {
    if !q.agy.available || q.agy.groups.len() < 2 {
        let _ = tray_state.ai_agy_other_item.set_text("AGY Claude/GPT: --");
    }
    if q.agy.available {
        let suffix = if q.agy.source == "cache" {
            tr("（缓存）", " (cached)")
        } else {
            ""
        };
        if let Some(g0) = q.agy.groups.first() {
            let b5 = g0
                .buckets
                .iter()
                .find(|b| b.window == "5h")
                .map(|b| format!("{:.0}%", b.remaining_percent))
                .unwrap_or_else(|| "-".to_string());
            let bw = g0
                .buckets
                .iter()
                .find(|b| b.window == "weekly")
                .map(|b| format!("{:.0}%", b.remaining_percent))
                .unwrap_or_else(|| "-".to_string());
            let _ = tray_state.ai_agy_gemini_item.set_text(tr_format!(
                "AGY Gemini:  5h {b5}  ·  周 {bw}{suffix}",
                "AGY Gemini:  5h {b5}  ·  Weekly {bw}{suffix}"
            ));
        }
        if let Some(g1) = q.agy.groups.get(1) {
            let b5 = g1
                .buckets
                .iter()
                .find(|b| b.window == "5h")
                .map(|b| format!("{:.0}%", b.remaining_percent))
                .unwrap_or_else(|| "-".to_string());
            let bw = g1
                .buckets
                .iter()
                .find(|b| b.window == "weekly")
                .map(|b| format!("{:.0}%", b.remaining_percent))
                .unwrap_or_else(|| "-".to_string());
            let _ = tray_state.ai_agy_other_item.set_text(tr_format!(
                "AGY Claude/GPT:  5h {b5}  ·  周 {bw}{suffix}",
                "AGY Claude/GPT:  5h {b5}  ·  Weekly {bw}{suffix}"
            ));
        }
    } else {
        let _ = tray_state
            .ai_agy_gemini_item
            .set_text(tr("AGY 配额: 暂不可用", "AGY quota unavailable"));
    }

    if q.gpt.available {
        let suffix = if q.gpt.source == "cache" {
            tr("（缓存）", " (cached)")
        } else {
            ""
        };
        let p5 = q
            .gpt
            .primary
            .as_ref()
            .map(|w| format!("{:.0}%", w.remaining_percent))
            .unwrap_or_else(|| "-".to_string());
        let pw = q
            .gpt
            .secondary
            .as_ref()
            .map(|w| format!("{:.0}%", w.remaining_percent))
            .unwrap_or_else(|| "-".to_string());
        let plan = q.gpt.plan_type.as_deref().unwrap_or("Codex");
        let _ = tray_state.ai_gpt_item.set_text(tr_format!(
            "GPT ({plan}):  5h {p5}  ·  周 {pw}{suffix}",
            "GPT ({plan}):  5h {p5}  ·  Weekly {pw}{suffix}"
        ));
    } else {
        let _ = tray_state
            .ai_gpt_item
            .set_text(tr("GPT Codex: 暂不可用", "GPT Codex: Unavailable"));
    }
}
