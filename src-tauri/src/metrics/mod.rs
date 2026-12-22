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
}

impl MetricsState {
    pub fn new() -> Arc<Self> {
        Arc::new(Self {
            history: Mutex::new(VecDeque::with_capacity(64)),
            tray_config: Mutex::new(load_persisted_config()),
        })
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
}

impl HardwareSampler {
    pub fn new() -> Self {
        Self {
            cpu: CpuCollector::new(),
            disk: DiskCollector::new(),
            network: NetworkCollector::new(),
            thermal_power: ThermalPowerCollector::new(),
        }
    }

    pub fn sample(&mut self) -> SystemSnapshot {
        let timestamp_ms = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);

        SystemSnapshot {
            timestamp_ms,
            cpu: self.cpu.collect(),
            memory: collect_memory(),
            gpu: collect_gpu(),
            disk: self.disk.collect(),
            network: self.network.collect(),
            thermal_power: self.thermal_power.collect(),
        }
    }
}

pub fn format_bytes_human(bytes: u64) -> String {
    if bytes >= 1_099_511_627_776 {
        format!("{:.1} TB", bytes as f64 / 1_099_511_627_776.0)
    } else if bytes >= 1_073_741_824 {
        format!("{:.1} GB", bytes as f64 / 1_073_741_824.0)
    } else if bytes >= 1_048_576 {
        format!("{:.0} MB", bytes as f64 / 1_048_576.0)
    } else if bytes >= 1024 {
        format!("{:.0} KB", bytes as f64 / 1024.0)
    } else {
        format!("{bytes} B")
    }
}

pub fn format_speed_human(bps: f64) -> String {
    if bps >= 1_073_741_824.0 {
        format!("{:.2} GB/s", bps / 1_073_741_824.0)
    } else if bps >= 1_048_576.0 {
        format!("{:.1} MB/s", bps / 1_048_576.0)
    } else if bps >= 1024.0 {
        format!("{:.0} KB/s", bps / 1024.0)
    } else {
        format!("{:.0} B/s", bps.max(0.0))
    }
}

pub fn format_tray_title(snap: &SystemSnapshot, cfg: &TrayDisplayConfig) -> String {
    match cfg.mode.as_str() {
        "net" => {
            let rx = snap.network.rx_bytes_per_sec;
            if rx >= 1_048_576.0 {
                format!(" ↓{:.1}M/s", rx / 1_048_576.0)
            } else if rx >= 1024.0 {
                format!(" ↓{:.0}K/s", rx / 1024.0)
            } else {
                format!(" ↓{:.0}B/s", rx)
            }
        }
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
    if i18n::apply(config.language) {
        crate::update_language(&app);
    }
    Ok(config)
}

#[cfg(test)]
mod tests {
    use super::*;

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
