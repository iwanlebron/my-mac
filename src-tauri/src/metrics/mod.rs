pub mod cpu;
pub mod disk;
pub mod gpu;
pub mod memory;
pub mod network;
pub mod thermal_power;

use crate::i18n::{self, Language};
use serde::{Deserialize, Serialize};
use std::collections::VecDeque;
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

use cpu::{CpuCollector, CpuMetrics};
use disk::{DiskCollector, DiskMetrics};
use gpu::{collect_gpu, GpuMetrics};
use memory::{collect_memory, MemoryMetrics};
use network::{NetworkCollector, NetworkMetrics};
use thermal_power::{ThermalPowerCollector, ThermalPowerMetrics};

#[derive(Debug, Clone, Serialize)]
pub struct SystemSnapshot {
    pub timestamp_ms: u64,
    pub cpu: CpuMetrics,
    pub memory: MemoryMetrics,
    pub gpu: GpuMetrics,
    pub disk: DiskMetrics,
    pub network: NetworkMetrics,
    pub thermal_power: ThermalPowerMetrics,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TrayDisplayConfig {
    /// "icon_only" (default) | "net" | "cpu" | "mem" | "gpu"
    pub mode: String,
    #[serde(default = "default_true")]
    pub close_to_tray: bool,
    #[serde(default)]
    pub language: Language,
}

impl Default for TrayDisplayConfig {
    fn default() -> Self {
        Self {
            mode: "icon_only".to_string(),
            close_to_tray: true,
            language: Language::System,
        }
    }
}

fn settings_file_path() -> std::path::PathBuf {
    crate::env_path::home_dir().join(".config/mymacpulse/settings.json")
}

pub const DISK_HISTORY_LIMIT: usize = 5;

/// One finished disk benchmark (read/write throughput measured over the run).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct DiskHistoryEntry {
    pub timestamp_ms: u64,
    pub read_bytes_per_sec: f64,
    pub write_bytes_per_sec: f64,
}

fn disk_history_file_path() -> std::path::PathBuf {
    crate::env_path::home_dir().join(".config/mymacpulse/disk-history.json")
}

fn load_disk_history(path: &std::path::Path, limit: usize) -> VecDeque<DiskHistoryEntry> {
    let mut history: VecDeque<DiskHistoryEntry> = std::fs::read(path)
        .ok()
        .and_then(|bytes| serde_json::from_slice::<Vec<DiskHistoryEntry>>(&bytes).ok())
        .map(VecDeque::from)
        .unwrap_or_default();
    while history.len() > limit {
        history.pop_back();
    }
    history
}

fn save_disk_history(path: &std::path::Path, history: &VecDeque<DiskHistoryEntry>) -> std::io::Result<()> {
    let dir = path
        .parent()
        .ok_or_else(|| std::io::Error::new(std::io::ErrorKind::InvalidInput, "history path has no parent"))?;
    std::fs::create_dir_all(dir)?;
    let mut tmp = tempfile::NamedTempFile::new_in(dir)?;
    serde_json::to_writer(&mut tmp, history)?;
    tmp.persist(path)?;
    Ok(())
}

/// Push a new disk benchmark result, keeping the latest `DISK_HISTORY_LIMIT` entries.
pub fn push_disk_history(history: &mut VecDeque<DiskHistoryEntry>, entry: DiskHistoryEntry) {
    while history.len() >= DISK_HISTORY_LIMIT {
        history.pop_back();
    }
    history.push_front(entry);
}

fn load_persisted_config() -> TrayDisplayConfig {
    let path = settings_file_path();
    std::fs::read_to_string(&path)
        .ok()
        .and_then(|s| serde_json::from_str::<TrayDisplayConfig>(&s).ok())
        .unwrap_or_default()
}

fn save_persisted_config(cfg: &TrayDisplayConfig) -> std::io::Result<()> {
    let path = settings_file_path();
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    std::fs::write(path, serde_json::to_vec_pretty(cfg)?)
}

pub struct MetricsState {
    pub history: Mutex<VecDeque<SystemSnapshot>>,
    pub tray_config: Mutex<TrayDisplayConfig>,
    pub disk_history: Mutex<VecDeque<DiskHistoryEntry>>,
}

impl MetricsState {
    pub fn new() -> Arc<Self> {
        Arc::new(Self {
            history: Mutex::new(VecDeque::with_capacity(64)),
            tray_config: Mutex::new(load_persisted_config()),
            disk_history: Mutex::new(load_disk_history(&disk_history_file_path(), DISK_HISTORY_LIMIT)),
        })
    }

    /// Record a finished disk benchmark and persist the latest five entries.
    pub fn push_disk_test(&self, entry: DiskHistoryEntry) {
        if let Ok(mut hist) = self.disk_history.lock() {
            push_disk_history(&mut hist, entry);
            if let Err(e) = save_disk_history(&disk_history_file_path(), &hist) {
                eprintln!("保存磁盘测速历史失败: {e}");
            }
        }
    }

    pub fn get_disk_history(&self) -> Vec<DiskHistoryEntry> {
        self.disk_history
            .lock()
            .map(|h| h.iter().cloned().collect())
            .unwrap_or_default()
    }

    pub fn push_snapshot(&self, snap: SystemSnapshot) {
        if let Ok(mut hist) = self.history.lock() {
            if hist.len() >= 60 {
                hist.pop_front();
            }
            hist.push_back(snap);
        }
    }

    pub fn get_history(&self) -> Vec<SystemSnapshot> {
        self.history
            .lock()
            .map(|h| h.iter().cloned().collect())
            .unwrap_or_default()
    }
}

pub struct HardwareSampler {
    cpu: CpuCollector,
    disk: DiskCollector,
    network: NetworkCollector,
    thermal_power: ThermalPowerCollector,
    last_snapshot: Option<SystemSnapshot>,
}

impl HardwareSampler {
    pub fn new() -> Self {
        Self {
            cpu: CpuCollector::new(),
            disk: DiskCollector::new(),
            network: NetworkCollector::new(),
            thermal_power: ThermalPowerCollector::new(),
            last_snapshot: None,
        }
    }

    #[cfg(test)]
    pub fn sample(&mut self) -> SystemSnapshot {
        self.sample_adaptive(true, true, "icon_only")
    }

    /// Adaptive sampler: collects full telemetry when any UI window is visible,
    /// and only the single metric required by the menu bar when running in the background.
    pub fn sample_adaptive(
        &mut self,
        ui_visible: bool,
        include_top_processes: bool,
        tray_mode: &str,
    ) -> SystemSnapshot {
        let timestamp_ms = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);

        if ui_visible || self.last_snapshot.is_none() {
            let snap = SystemSnapshot {
                timestamp_ms,
                cpu: self.cpu.collect(include_top_processes),
                memory: collect_memory(),
                gpu: collect_gpu(),
                disk: self.disk.collect(),
                network: self.network.collect(),
                thermal_power: self.thermal_power.collect(),
            };
            self.last_snapshot = Some(snap.clone());
            return snap;
        }

        // Background menu-bar-only mode: refresh only what the active tray mode displays.
        let mut snap = self.last_snapshot.clone().unwrap();
        snap.timestamp_ms = timestamp_ms;
        match tray_mode {
            "net" => snap.network = self.network.collect(),
            "cpu" => snap.cpu = self.cpu.collect(false),
            "mem" => snap.memory = collect_memory(),
            "gpu" => snap.gpu = collect_gpu(),
            "temp" => snap.thermal_power = self.thermal_power.collect(),
            _ => {}
        }
        self.last_snapshot = Some(snap.clone());
        snap
    }
}

pub fn format_compact_speed(bps: f64) -> String {
    let v = bps.max(0.0);
    if v >= 1_073_741_824.0 {
        format!("{:.1}G/s", v / 1_073_741_824.0)
    } else if v >= 1_048_576.0 {
        format!("{:.1}M/s", v / 1_048_576.0)
    } else if v >= 1024.0 {
        format!("{:.0}K/s", v / 1024.0)
    } else {
        format!("{:.0}B/s", v)
    }
}

pub fn format_tray_title(snap: &SystemSnapshot, cfg: &TrayDisplayConfig) -> String {
    match cfg.mode.as_str() {
        "net" => format!(
            " ↑{} ↓{}",
            format_compact_speed(snap.network.tx_bytes_per_sec),
            format_compact_speed(snap.network.rx_bytes_per_sec)
        ),
        "cpu" => format!(" {:2.0}%", snap.cpu.total_usage),
        "mem" => format!(" {:2.0}%", snap.memory.usage_percent),
        "gpu" => format!(" {:2.0}%", snap.gpu.device_utilization),
        "temp" => format!(" {:.0}°C", snap.thermal_power.soc_temp_avg_c),
        _ => String::new(),
    }
}

#[tauri::command]
pub fn get_metrics_history(state: tauri::State<'_, Arc<MetricsState>>) -> Vec<SystemSnapshot> {
    state.get_history()
}

#[tauri::command]
pub fn get_disk_history(state: tauri::State<'_, Arc<MetricsState>>) -> Vec<DiskHistoryEntry> {
    state.get_disk_history()
}

#[tauri::command]
pub fn get_tray_config(state: tauri::State<'_, Arc<MetricsState>>) -> TrayDisplayConfig {
    state
        .tray_config
        .lock()
        .map(|c| c.clone())
        .unwrap_or_default()
}

#[tauri::command]
pub fn set_tray_config(
    app: tauri::AppHandle,
    config: TrayDisplayConfig,
    state: tauri::State<'_, Arc<MetricsState>>,
) -> Result<TrayDisplayConfig, String> {
    let mut current = state.tray_config.lock().map_err(|e| e.to_string())?;
    save_persisted_config(&config).map_err(|e| e.to_string())?;
    *current = config.clone();
    drop(current);
    let latest = state
        .history
        .lock()
        .ok()
        .and_then(|h| h.back().cloned());
    if let Some(snap) = latest {
        let app_handle = app.clone();
        let cfg_clone = config.clone();
        let _ = app.run_on_main_thread(move || {
            crate::tray::update_tray_display(&app_handle, &snap, &cfg_clone);
        });
    }
    if i18n::apply(config.language) {
        crate::update_language(&app);
    }
    Ok(config)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tray_net_title_shows_both_upload_and_download() {
        let mut sampler = HardwareSampler::new();
        let mut snap = sampler.sample();
        snap.network.tx_bytes_per_sec = 20.0 * 1024.0;
        snap.network.rx_bytes_per_sec = 210.0 * 1024.0;
        let cfg = TrayDisplayConfig {
            mode: "net".to_string(),
            ..Default::default()
        };
        assert_eq!(format_tray_title(&snap, &cfg), " ↑20K/s ↓210K/s");

        snap.network.tx_bytes_per_sec = 2.5 * 1_048_576.0;
        snap.network.rx_bytes_per_sec = 1.2 * 1_073_741_824.0;
        assert_eq!(format_tray_title(&snap, &cfg), " ↑2.5M/s ↓1.2G/s");
    }

    #[test]
    fn language_defaults_to_system_and_preserves_existing_preferences() {
        let mut config: TrayDisplayConfig =
            serde_json::from_str(r#"{"mode":"net","close_to_tray":false}"#).unwrap();
        assert_eq!(config.language, Language::System);
        assert_eq!(config.mode, "net");
        assert!(!config.close_to_tray);
        for (lang, value) in [(Language::English, "en"), (Language::Chinese, "zh-CN"), (Language::System, "system")] {
            config.language = lang;
            let saved = serde_json::to_value(&config).unwrap();
            assert_eq!(saved["language"], value);
            assert_eq!(serde_json::from_value::<TrayDisplayConfig>(saved).unwrap().language, lang);
        }
    }

    #[test]
    fn disk_history_keeps_latest_five_and_survives_restart() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("disk-history.json");
        let mut history = VecDeque::new();
        for i in 1..=7u64 {
            push_disk_history(
                &mut history,
                DiskHistoryEntry {
                    timestamp_ms: i,
                    read_bytes_per_sec: i as f64 * 100.0,
                    write_bytes_per_sec: i as f64 * 10.0,
                },
            );
        }
        save_disk_history(&path, &history).unwrap();
        let reloaded = load_disk_history(&path, DISK_HISTORY_LIMIT);
        let ids: Vec<u64> = reloaded.iter().map(|e| e.timestamp_ms).collect();
        assert_eq!(ids, vec![7, 6, 5, 4, 3]);
        assert_eq!(reloaded.front().unwrap().read_bytes_per_sec, 700.0);
    }

    #[test]
    fn test_hardware_collectors_on_mac() {
        let mut sampler = HardwareSampler::new();
        std::thread::sleep(std::time::Duration::from_millis(200));
        let snap = sampler.sample();

        assert!(!snap.cpu.brand.is_empty(), "CPU brand should not be empty");
        assert!(snap.cpu.p_cores + snap.cpu.e_cores > 0, "Should detect P/E cores");
        assert!((0.0..=100.0).contains(&snap.cpu.total_usage));

        assert!(snap.memory.total_bytes > 0);
        assert!(snap.memory.used_bytes <= snap.memory.total_bytes);
        assert_eq!(
            snap.memory.used_bytes + snap.memory.available_bytes,
            snap.memory.total_bytes
        );

        assert!(!snap.gpu.model.is_empty(), "GPU model should be detected via IOKit");
        assert!((0.0..=100.0).contains(&snap.gpu.device_utilization));

        assert!(
            snap.disk.volumes.iter().any(|v| v.mount_point == "/"),
            "Should include Macintosh HD root volume"
        );
        assert!(
            !snap.disk.volumes.iter().any(|v| v.name == "Recovery"),
            "Should filter out internal /Volumes/Recovery APFS slice"
        );
        let root = snap.disk.volumes.iter().find(|v| v.mount_point == "/").unwrap();
        assert!(root.total_bytes >= root.available_bytes && root.available_bytes > 0);

        assert_eq!(std::mem::size_of::<thermal_power::SmcKeyData>(), 80);
        assert!(
            snap.thermal_power.soc_temp_avg_c > 15.0,
            "Should read Apple Silicon SoC temperature via IOHID without root"
        );
    }
}
