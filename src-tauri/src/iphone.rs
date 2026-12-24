use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::process::Stdio;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, Manager};
use tokio::io::{AsyncBufReadExt, BufReader};

use crate::env_path;
use crate::i18n::tr;

const CACHE_TTL: Duration = Duration::from_secs(3);

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct IphoneDevice {
    pub udid: String,
    pub name: String,
    pub device_name: Option<String>,
    pub model_hint: Option<String>,
    pub product_type: Option<String>,
    pub product_name: Option<String>,
    pub ios_version: Option<String>,
    pub build_version: Option<String>,
    pub hardware_model: Option<String>,
    pub model_number: Option<String>,
    pub region_info: Option<String>,
    pub serial_number: Option<String>,
    pub activation_state: Option<String>,
    pub connection_type: String,
    pub manufacturer: Option<String>,
    pub usb_speed: Option<String>,
    pub usb_power_ma: Option<u32>,
    pub trusted: bool,
    pub trust_error: Option<String>,
    pub battery_percent: Option<u8>,
    pub is_charging: Option<bool>,
    pub external_connected: Option<bool>,
    pub cycle_count: Option<u32>,
    pub design_capacity_mah: Option<u32>,
    pub nominal_capacity_mah: Option<u32>,
    pub raw_max_capacity_mah: Option<u32>,
    pub full_charge_capacity_mah: Option<u32>,
    pub health_percent: Option<f64>,
    pub battery_temp_c: Option<f64>,
    pub battery_voltage_mv: Option<u32>,
    pub instant_amperage_ma: Option<i32>,
    pub avg_time_to_empty_min: Option<u32>,
    pub adapter_watts: Option<u32>,
    pub adapter_description: Option<String>,
    pub adapter_voltage_mv: Option<u32>,
    pub adapter_current_ma: Option<u32>,
    pub adapter_is_wireless: Option<bool>,
    pub system_power_in_mw: Option<i32>,
    pub battery_power_mw: Option<i32>,
    pub system_load_mw: Option<i32>,
    pub system_voltage_in_mv: Option<u32>,
    pub system_current_in_ma: Option<i32>,
    pub storage_total_bytes: Option<u64>,
    pub storage_available_bytes: Option<u64>,
    pub storage_immediate_available_bytes: Option<u64>,
    pub storage_reserved_bytes: Option<u64>,
    pub storage_data_capacity_bytes: Option<u64>,
    pub storage_system_bytes: Option<u64>,
    pub cpu_architecture: Option<String>,
    pub hardware_platform: Option<String>,
    pub baseband_version: Option<String>,
    pub sim_status: Option<String>,
    pub carrier_name: Option<String>,
    pub password_protected: Option<bool>,
    pub wifi_mac: Option<String>,
    pub bluetooth_mac: Option<String>,
    pub timezone: Option<String>,
    pub phone_number: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct IphoneSnapshot {
    pub connected: bool,
    pub devices: Vec<IphoneDevice>,
    pub libimobiledevice_installed: bool,
    pub brew_available: bool,
    pub updated_at_ms: u64,
}

#[derive(Debug, Clone, Serialize)]
pub struct IphoneInstallLogEvent {
    pub line: String,
    pub stream: String,
    pub done: bool,
    pub success: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct IphoneApp {
    pub bundle_id: String,
    pub name: String,
    pub version: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct IphoneAppsResponse {
    pub ideviceinstaller_installed: bool,
    pub brew_available: bool,
    pub apps: Vec<IphoneApp>,
}

struct CachedSnapshot {
    snapshot: IphoneSnapshot,
    fetched_at: Instant,
}

pub struct IphoneState {
    cache: Mutex<Option<CachedSnapshot>>,
    installing: Mutex<bool>,
    icon_cache: Mutex<HashMap<String, Option<String>>>,
}

fn icon_cache_file_path() -> Option<std::path::PathBuf> {
    let home = std::env::var_os("HOME")?;
    Some(
        std::path::PathBuf::from(home)
            .join("Library/Caches/MyMacPulse/iphone_app_icons.json"),
    )
}

fn load_disk_icon_cache() -> HashMap<String, Option<String>> {
    let Some(path) = icon_cache_file_path() else {
        return HashMap::new();
    };
    let Ok(bytes) = std::fs::read(path) else {
        return HashMap::new();
    };
    let Ok(map) = serde_json::from_slice::<HashMap<String, String>>(&bytes) else {
        return HashMap::new();
    };
    map.into_iter()
        .filter(|(k, v)| !k.is_empty() && v.starts_with("https://"))
        .map(|(k, v)| (k, Some(v)))
        .collect()
}

fn save_disk_icon_cache(cache: &HashMap<String, Option<String>>) {
    let Some(path) = icon_cache_file_path() else {
        return;
    };
    let hits: HashMap<&str, &str> = cache
        .iter()
        .filter_map(|(k, v)| v.as_deref().map(|url| (k.as_str(), url)))
        .collect();
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    if let Ok(bytes) = serde_json::to_vec(&hits) {
        let _ = std::fs::write(path, bytes);
    }
}

impl IphoneState {
    pub fn new() -> Self {
        Self {
            cache: Mutex::new(None),
            installing: Mutex::new(false),
            icon_cache: Mutex::new(load_disk_icon_cache()),
        }
    }

    pub fn invalidate(&self) {
        if let Ok(mut guard) = self.cache.lock() {
            *guard = None;
        }
    }

    fn get_cached(&self) -> Option<IphoneSnapshot> {
        let guard = self.cache.lock().ok()?;
        let entry = guard.as_ref()?;
        if entry.fetched_at.elapsed() < CACHE_TTL {
            Some(entry.snapshot.clone())
        } else {
            None
        }
    }

    fn set_cached(&self, snapshot: IphoneSnapshot) {
        if let Ok(mut guard) = self.cache.lock() {
            *guard = Some(CachedSnapshot {
                snapshot,
                fetched_at: Instant::now(),
            });
        }
    }
}

#[derive(Debug, Clone, Default)]
struct UsbIphoneInfo {
    name: String,
    serial_number: Option<String>,
    manufacturer: Option<String>,
    speed: Option<String>,
    power_ma: Option<u32>,
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn normalize_id(raw: &str) -> String {
    raw.chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .collect::<String>()
        .to_lowercase()
}

fn ids_match(usb_serial: &str, udid: &str) -> bool {
    let a = normalize_id(usb_serial);
    let b = normalize_id(udid);
    !a.is_empty() && !b.is_empty() && a == b
}

pub fn map_product_type_to_name(product_type: &str) -> Option<&'static str> {
    match product_type {
        "iPhone18,1" => Some("iPhone 17 Pro"),
        "iPhone18,2" => Some("iPhone 17 Pro Max"),
        "iPhone18,3" => Some("iPhone 17"),
        "iPhone18,4" => Some("iPhone Air"),
        "iPhone17,1" => Some("iPhone 16 Pro"),
        "iPhone17,2" => Some("iPhone 16 Pro Max"),
        "iPhone17,3" => Some("iPhone 16"),
        "iPhone17,4" => Some("iPhone 16 Plus"),
        "iPhone17,5" => Some("iPhone 16e"),
        "iPhone16,1" => Some("iPhone 15 Pro"),
        "iPhone16,2" => Some("iPhone 15 Pro Max"),
        "iPhone15,4" => Some("iPhone 15"),
        "iPhone15,5" => Some("iPhone 15 Plus"),
        "iPhone15,2" => Some("iPhone 14 Pro"),
        "iPhone15,3" => Some("iPhone 14 Pro Max"),
        "iPhone14,7" => Some("iPhone 14"),
        "iPhone14,8" => Some("iPhone 14 Plus"),
        "iPhone14,6" => Some("iPhone SE (3rd gen)"),
        "iPhone14,2" => Some("iPhone 13 Pro"),
        "iPhone14,3" => Some("iPhone 13 Pro Max"),
        "iPhone14,4" => Some("iPhone 13 mini"),
        "iPhone14,5" => Some("iPhone 13"),
        "iPhone13,1" => Some("iPhone 12 mini"),
        "iPhone13,2" => Some("iPhone 12"),
        "iPhone13,3" => Some("iPhone 12 Pro"),
        "iPhone13,4" => Some("iPhone 12 Pro Max"),
        "iPhone12,8" => Some("iPhone SE (2nd gen)"),
        "iPhone12,1" => Some("iPhone 11"),
        "iPhone12,3" => Some("iPhone 11 Pro"),
        "iPhone12,5" => Some("iPhone 11 Pro Max"),
        "iPhone11,2" => Some("iPhone XS"),
        "iPhone11,4" | "iPhone11,6" => Some("iPhone XS Max"),
        "iPhone11,8" => Some("iPhone XR"),
        "iPhone10,3" | "iPhone10,6" => Some("iPhone X"),
        _ => None,
    }
}

/// Fast zero-dependency check via `ioreg -p IOUSB -w 0` to see if any iPhone is attached.
fn fast_usb_has_iphone() -> bool {
    let output = std::process::Command::new("/usr/sbin/ioreg")
        .args(["-p", "IOUSB", "-w", "0"])
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .output();
    match output {
        Ok(out) if out.status.success() => {
            let text = String::from_utf8_lossy(&out.stdout);
            text.lines().any(|line| line.contains("iPhone@"))
        }
        _ => false,
    }
}

fn collect_usb_iphones_from_json(json_str: &str) -> Vec<UsbIphoneInfo> {
    let Ok(val) = serde_json::from_str::<serde_json::Value>(json_str) else {
        return Vec::new();
    };
    let mut found = Vec::new();

    fn walk(items: &[serde_json::Value], out: &mut Vec<UsbIphoneInfo>) {
        for item in items {
            let name = item
                .get("_name")
                .and_then(|v| v.as_str())
                .unwrap_or_default();
            let manufacturer = item
                .get("manufacturer")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string());
            let vendor_id = item
                .get("vendor_id")
                .and_then(|v| v.as_str())
                .unwrap_or_default();

            let is_apple = vendor_id.to_lowercase().contains("0x05ac")
                || manufacturer
                    .as_deref()
                    .map(|m| m.to_lowercase().contains("apple"))
                    .unwrap_or(false);

            if is_apple && name.to_lowercase().contains("iphone") {
                let serial_number = item
                    .get("serial_num")
                    .and_then(|v| v.as_str())
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty());
                let speed = item
                    .get("device_speed")
                    .and_then(|v| v.as_str())
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty());
                let power_ma = item
                    .get("extra_current_used")
                    .or_else(|| item.get("bus_power_used"))
                    .and_then(|v| v.as_str())
                    .and_then(|s| s.trim().parse::<u32>().ok())
                    .filter(|&v| v > 0);
                out.push(UsbIphoneInfo {
                    name: name.to_string(),
                    serial_number,
                    manufacturer,
                    speed,
                    power_ma,
                });
            }

            if let Some(children) = item.get("_items").and_then(|v| v.as_array()) {
                walk(children, out);
            }
        }
    }

    if let Some(roots) = val.get("SPUSBDataType").and_then(|v| v.as_array()) {
        walk(roots, &mut found);
    }
    found
}

fn format_link_speed(bps: u64) -> String {
    if bps >= 1_000_000_000 {
        let gbps = bps as f64 / 1_000_000_000.0;
        if (gbps - gbps.round()).abs() < 0.05 {
            format!("{} Gb/s", gbps.round() as u64)
        } else {
            format!("{:.1} Gb/s", gbps)
        }
    } else if bps >= 1_000_000 {
        format!("{} Mb/s", bps / 1_000_000)
    } else {
        format!("{} b/s", bps)
    }
}

fn extract_ioreg_quoted_value(line: &str) -> Option<String> {
    let (_, rhs) = line.split_once('=')?;
    let trimmed = rhs.trim();
    if let Some(rest) = trimmed.strip_prefix('"') {
        if let Some(end) = rest.find('"') {
            return Some(rest[..end].to_string());
        }
    }
    None
}

fn extract_ioreg_u64_value(line: &str) -> Option<u64> {
    let (_, rhs) = line.split_once('=')?;
    rhs.trim().parse::<u64>().ok()
}

/// Parses `ioreg -p IOUSB -l -w 0` output for connected Apple iPhone USB host devices.
/// Works on both legacy Intel macOS and modern Apple Silicon macOS (where
/// `system_profiler SPUSBDataType` may return empty output).
fn parse_ioreg_usb_iphones(text: &str) -> Vec<UsbIphoneInfo> {
    let mut found = Vec::new();
    let mut in_node = false;
    let mut is_iphone_name = false;
    let mut supports_ios = false;
    let mut vendor_id: Option<u64> = None;
    let mut product_name: Option<String> = None;
    let mut vendor_name: Option<String> = None;
    let mut serial: Option<String> = None;
    let mut link_speed_bps: Option<u64> = None;
    let mut power_ma: Option<u32> = None;

    let flush = |found: &mut Vec<UsbIphoneInfo>,
                 is_iphone_name: bool,
                 supports_ios: bool,
                 vendor_id: Option<u64>,
                 product_name: Option<String>,
                 vendor_name: Option<String>,
                 serial: Option<String>,
                 link_speed_bps: Option<u64>,
                 power_ma: Option<u32>| {
        let is_apple = vendor_id == Some(0x05ac)
            || vendor_name
                .as_deref()
                .map(|v| v.to_lowercase().contains("apple"))
                .unwrap_or(false);
        let name_matches = is_iphone_name
            || product_name
                .as_deref()
                .map(|n| n.to_lowercase().contains("iphone"))
                .unwrap_or(false);

        if is_apple && name_matches && (supports_ios || is_iphone_name) {
            found.push(UsbIphoneInfo {
                name: product_name.unwrap_or_else(|| "iPhone".to_string()),
                serial_number: serial.filter(|s| !s.is_empty()),
                manufacturer: vendor_name.or_else(|| Some("Apple Inc.".to_string())),
                speed: link_speed_bps.map(format_link_speed),
                power_ma: power_ma.filter(|&v| v > 0),
            });
        }
    };

    for raw_line in text.lines() {
        let trimmed = raw_line
            .trim_start_matches(|c: char| c == ' ' || c == '|' || c == '\t');

        if trimmed.starts_with("+-o ") {
            if in_node {
                flush(
                    &mut found,
                    is_iphone_name,
                    supports_ios,
                    vendor_id,
                    product_name.take(),
                    vendor_name.take(),
                    serial.take(),
                    link_speed_bps.take(),
                    power_ma.take(),
                );
            }
            in_node = true;
            is_iphone_name = trimmed.contains("iPhone@");
            supports_ios = false;
            vendor_id = None;
            product_name = None;
            vendor_name = None;
            serial = None;
            link_speed_bps = None;
            power_ma = None;
            continue;
        }

        if !in_node {
            continue;
        }

        if trimmed.starts_with("\"kUSBProductString\"") || trimmed.starts_with("\"USB Product Name\"") {
            if product_name.is_none() {
                product_name = extract_ioreg_quoted_value(trimmed);
            }
        } else if trimmed.starts_with("\"kUSBVendorString\"") || trimmed.starts_with("\"USB Vendor Name\"") {
            if vendor_name.is_none() {
                vendor_name = extract_ioreg_quoted_value(trimmed);
            }
        } else if trimmed.starts_with("\"kUSBSerialNumberString\"") || trimmed.starts_with("\"USB Serial Number\"") {
            if serial.is_none() {
                serial = extract_ioreg_quoted_value(trimmed);
            }
        } else if trimmed.starts_with("\"idVendor\"") {
            vendor_id = extract_ioreg_u64_value(trimmed);
        } else if trimmed.starts_with("\"SupportsIPhoneOS\"") {
            supports_ios = trimmed.to_lowercase().contains("yes") || trimmed.to_lowercase().contains("true");
        } else if trimmed.starts_with("\"UsbLinkSpeed\"") {
            link_speed_bps = extract_ioreg_u64_value(trimmed);
        } else if trimmed.starts_with("\"UsbPowerSinkAllocation\"")
            || trimmed.starts_with("\"UsbPowerSinkCapability\"")
            || trimmed.starts_with("\"kUSBConfigurationCurrentOverride\"")
        {
            if power_ma.is_none() {
                power_ma = extract_ioreg_u64_value(trimmed).map(|v| v as u32);
            }
        }
    }

    if in_node {
        flush(
            &mut found,
            is_iphone_name,
            supports_ios,
            vendor_id,
            product_name,
            vendor_name,
            serial,
            link_speed_bps,
            power_ma,
        );
    }

    found
}

fn detect_usb_iphones() -> Vec<UsbIphoneInfo> {
    if let Ok(out) = std::process::Command::new("/usr/sbin/ioreg")
        .args(["-p", "IOUSB", "-l", "-w", "0"])
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .output()
    {
        if out.status.success() {
            let text = String::from_utf8_lossy(&out.stdout);
            let devices = parse_ioreg_usb_iphones(&text);
            if !devices.is_empty() {
                return devices;
            }
        }
    }

    // Fallback for older macOS environments via system_profiler
    let output = std::process::Command::new("/usr/sbin/system_profiler")
        .args(["SPUSBDataType", "-json"])
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .output();
    match output {
        Ok(out) if out.status.success() => {
            let text = String::from_utf8_lossy(&out.stdout);
            collect_usb_iphones_from_json(&text)
        }
        _ => Vec::new(),
    }
}

fn run_cli_text(bin: &std::path::Path, args: &[&str]) -> Result<String, String> {
    let out = std::process::Command::new(bin)
        .env("PATH", env_path::augmented_path())
        .env("HOME", env_path::home_dir())
        .args(args)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .output()
        .map_err(|e| e.to_string())?;
    let stdout = String::from_utf8_lossy(&out.stdout).to_string();
    let stderr = String::from_utf8_lossy(&out.stderr).to_string();
    if out.status.success() {
        Ok(stdout)
    } else {
        let msg = if !stderr.trim().is_empty() {
            stderr.trim().to_string()
        } else {
            stdout.trim().to_string()
        };
        Err(msg)
    }
}

fn parse_key_value_lines(text: &str) -> HashMap<String, String> {
    let mut map = HashMap::new();
    for line in text.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        if let Some((k, v)) = trimmed.split_once(':') {
            let key = k.trim();
            let val = v.trim();
            if !key.is_empty() && !val.is_empty() {
                map.insert(key.to_string(), val.to_string());
            }
        }
    }
    map
}

fn parse_bool(val: Option<&String>) -> Option<bool> {
    match val.map(|s| s.to_lowercase()).as_deref() {
        Some("true") | Some("yes") | Some("1") => Some(true),
        Some("false") | Some("no") | Some("0") => Some(false),
        _ => None,
    }
}

#[derive(Debug, Default)]
struct BatteryDiagnostics {
    cycle_count: Option<u32>,
    design_capacity_mah: Option<u32>,
    nominal_capacity_mah: Option<u32>,
    raw_max_capacity_mah: Option<u32>,
    full_charge_capacity_mah: Option<u32>,
    temp_c: Option<f64>,
    voltage_mv: Option<u32>,
    instant_amperage_ma: Option<i32>,
    avg_time_to_empty_min: Option<u32>,
    adapter_watts: Option<u32>,
    adapter_description: Option<String>,
    adapter_voltage_mv: Option<u32>,
    adapter_current_ma: Option<u32>,
    adapter_is_wireless: Option<bool>,
    system_power_in_mw: Option<i32>,
    battery_power_mw: Option<i32>,
    system_load_mw: Option<i32>,
    system_voltage_in_mv: Option<u32>,
    system_current_in_ma: Option<i32>,
    current_capacity: Option<u8>,
    is_charging: Option<bool>,
    external_connected: Option<bool>,
}

/// Minimal XML plist value extractor for `idevicediagnostics ioregentry AppleSmartBattery`.
/// Tracks `<dict>` nesting depth so top-level keys and `AdapterDetails.Watts` are read cleanly.
fn extract_xml_tag_value<'a>(line: &'a str, tag: &str) -> Option<&'a str> {
    let open = format!("<{}>", tag);
    let close = format!("</{}>", tag);
    let start = line.find(&open)? + open.len();
    let rest = &line[start..];
    let end = rest.find(&close)?;
    Some(rest[..end].trim())
}

fn parse_battery_plist_xml(xml: &str) -> BatteryDiagnostics {
    let mut diag = BatteryDiagnostics::default();
    let mut dict_stack: Vec<String> = Vec::new();
    let mut last_key: Option<String> = None;

    for raw_line in xml.lines() {
        let line = raw_line.trim();
        if line == "<dict>" {
            let section = last_key.take().unwrap_or_default();
            dict_stack.push(section);
            continue;
        }
        if line == "</dict>" {
            dict_stack.pop();
            last_key = None;
            continue;
        }
        if let Some(key) = extract_xml_tag_value(line, "key") {
            last_key = Some(key.to_string());
            continue;
        }

        let Some(key) = last_key.take() else {
            continue;
        };
        let parent_dict = dict_stack.last().map(|s| s.as_str()).unwrap_or("");
        let depth = dict_stack.len();

        let int_val = extract_xml_tag_value(line, "integer").and_then(|s| s.parse::<i64>().ok());
        let bool_val = if line == "<true/>" {
            Some(true)
        } else if line == "<false/>" {
            Some(false)
        } else {
            None
        };

        // Top-level AppleSmartBattery entries (or inside single outer wrapper dict)
        if depth <= 2
            && parent_dict != "AdapterDetails"
            && parent_dict != "BatteryData"
            && parent_dict != "PowerTelemetryData"
        {
            match key.as_str() {
                "CycleCount" => {
                    if let Some(v) = int_val.filter(|&v| v >= 0 && v < 100_000) {
                        diag.cycle_count = Some(v as u32);
                    }
                }
                "DesignCapacity" => {
                    if let Some(v) = int_val.filter(|&v| v > 100 && v < 50_000) {
                        diag.design_capacity_mah = Some(v as u32);
                    }
                }
                "NominalChargeCapacity" => {
                    if let Some(v) = int_val.filter(|&v| v > 100 && v < 50_000) {
                        diag.nominal_capacity_mah = Some(v as u32);
                    }
                }
                "AppleRawMaxCapacity" => {
                    if let Some(v) = int_val.filter(|&v| v > 100 && v < 50_000) {
                        diag.raw_max_capacity_mah = Some(v as u32);
                    }
                }
                "FullChargeCapacity" => {
                    if let Some(v) = int_val.filter(|&v| v > 100 && v < 50_000) {
                        diag.full_charge_capacity_mah = Some(v as u32);
                    }
                }
                "Temperature" => {
                    // AppleSmartBattery reports temperature in centi-Celsius (e.g., 2890 = 28.90°C)
                    if let Some(v) = int_val.filter(|&v| v > -2000 && v < 10000) {
                        diag.temp_c = Some((v as f64 / 100.0 * 10.0).round() / 10.0);
                    }
                }
                "Voltage" => {
                    if let Some(v) = int_val.filter(|&v| v > 1000 && v < 10_000) {
                        diag.voltage_mv = Some(v as u32);
                    }
                }
                "InstantAmperage" | "Amperage" => {
                    if diag.instant_amperage_ma.is_none() {
                        if let Some(v) = int_val.filter(|&v| v.abs() < 30_000) {
                            diag.instant_amperage_ma = Some(v as i32);
                        }
                    }
                }
                "AvgTimeToEmpty" => {
                    if let Some(v) = int_val.filter(|&v| v > 0 && v < 60_000) {
                        diag.avg_time_to_empty_min = Some(v as u32);
                    }
                }
                "CurrentCapacity" => {
                    if let Some(v) = int_val.filter(|&v| (0..=100).contains(&v)) {
                        diag.current_capacity = Some(v as u8);
                    }
                }
                "IsCharging" => {
                    if let Some(b) = bool_val {
                        diag.is_charging = Some(b);
                    }
                }
                "ExternalConnected" => {
                    if let Some(b) = bool_val {
                        diag.external_connected = Some(b);
                    }
                }
                _ => {}
            }
        }

        if parent_dict == "AdapterDetails" {
            match key.as_str() {
                "Watts" => {
                    if let Some(v) = int_val.filter(|&v| v > 0 && v < 500) {
                        diag.adapter_watts = Some(v as u32);
                    }
                }
                "Description" => {
                    if let Some(s) = extract_xml_tag_value(line, "string") {
                        if !s.is_empty() {
                            diag.adapter_description = Some(s.to_string());
                        }
                    }
                }
                "AdapterVoltage" => {
                    if let Some(v) = int_val.filter(|&v| v > 0 && v < 100_000) {
                        diag.adapter_voltage_mv = Some(v as u32);
                    }
                }
                "Current" => {
                    if let Some(v) = int_val.filter(|&v| v > 0 && v < 30_000) {
                        diag.adapter_current_ma = Some(v as u32);
                    }
                }
                "IsWireless" => {
                    if let Some(b) = bool_val {
                        diag.adapter_is_wireless = Some(b);
                    }
                }
                _ => {}
            }
        }
        if parent_dict == "PowerTelemetryData" {
            match key.as_str() {
                "SystemPowerIn" => {
                    if let Some(v) = int_val.filter(|&v| v.abs() < 300_000) {
                        diag.system_power_in_mw = Some(v as i32);
                    }
                }
                "BatteryPower" => {
                    if let Some(v) = int_val.filter(|&v| v.abs() < 300_000) {
                        diag.battery_power_mw = Some(v as i32);
                    }
                }
                "SystemLoad" => {
                    if let Some(v) = int_val.filter(|&v| v.abs() < 300_000) {
                        diag.system_load_mw = Some(v as i32);
                    }
                }
                "SystemVoltageIn" => {
                    if let Some(v) = int_val.filter(|&v| v > 0 && v < 100_000) {
                        diag.system_voltage_in_mv = Some(v as u32);
                    }
                }
                "SystemCurrentIn" => {
                    if let Some(v) = int_val.filter(|&v| v.abs() < 30_000) {
                        diag.system_current_in_ma = Some(v as i32);
                    }
                }
                _ => {}
            }
        }
        if parent_dict == "BatteryData" {
            match key.as_str() {
                "CycleCount" if diag.cycle_count.is_none() => {
                    if let Some(v) = int_val.filter(|&v| v >= 0 && v < 100_000) {
                        diag.cycle_count = Some(v as u32);
                    }
                }
                "DesignCapacity" if diag.design_capacity_mah.is_none() => {
                    if let Some(v) = int_val.filter(|&v| v > 100 && v < 50_000) {
                        diag.design_capacity_mah = Some(v as u32);
                    }
                }
                "NominalChargeCapacity" if diag.nominal_capacity_mah.is_none() => {
                    if let Some(v) = int_val.filter(|&v| v > 100 && v < 50_000) {
                        diag.nominal_capacity_mah = Some(v as u32);
                    }
                }
                "FullChargeCapacity" if diag.full_charge_capacity_mah.is_none() => {
                    if let Some(v) = int_val.filter(|&v| v > 100 && v < 50_000) {
                        diag.full_charge_capacity_mah = Some(v as u32);
                    }
                }
                "AppleRawMaxCapacity" if diag.raw_max_capacity_mah.is_none() => {
                    if let Some(v) = int_val.filter(|&v| v > 100 && v < 50_000) {
                        diag.raw_max_capacity_mah = Some(v as u32);
                    }
                }
                _ => {}
            }
        }
    }

    diag
}

fn format_trust_error(raw: &str) -> String {
    let lower = raw.to_lowercase();
    if lower.contains("pairing") || lower.contains("trust") || lower.contains("not paired") {
        tr(
            "请在 iPhone 上解锁屏幕并点击「信任此电脑」",
            "Unlock your iPhone and tap “Trust This Computer”",
        )
        .to_string()
    } else if lower.contains("passcode") || lower.contains("locked") {
        tr(
            "请先解锁 iPhone 屏幕以允许读取设备详情",
            "Unlock your iPhone screen to read device details",
        )
        .to_string()
    } else if raw.trim().is_empty() {
        tr(
            "无法建立配对连接，请重新插拔数据线并点击「信任」",
            "Unable to pair. Reconnect the cable and tap “Trust”.",
        )
        .to_string()
    } else {
        raw.trim().to_string()
    }
}

fn parse_carrier_name(info_text: &str) -> Option<String> {
    for line in info_text.lines() {
        let trimmed = line.trim();
        if let Some(rest) = trimmed.strip_prefix("0: CFBundleIdentifier:") {
            let bundle = rest.trim();
            let mapped = match bundle {
                "com.apple.CMCC_cn" => "中国移动",
                "com.apple.Unicom_cn" => "中国联通",
                "com.apple.ChinaTelecom_cn" => "中国电信",
                "com.apple.CBN_cn" => "中国广电",
                _ => bundle.strip_prefix("com.apple.").unwrap_or(bundle),
            };
            if !mapped.is_empty() {
                return Some(mapped.to_string());
            }
        }
    }
    None
}

fn enrich_device_with_libimobiledevice(
    device: &mut IphoneDevice,
    ideviceinfo_bin: &std::path::Path,
    idevicediagnostics_bin: Option<&std::path::Path>,
) {
    let info_res = run_cli_text(ideviceinfo_bin, &["-u", &device.udid]);
    let Ok(info_text) = info_res else {
        let err = info_res.err().unwrap_or_default();
        device.trusted = false;
        device.trust_error = Some(format_trust_error(&err));
        return;
    };

    let info = parse_key_value_lines(&info_text);
    if info.is_empty() {
        device.trusted = false;
        device.trust_error = Some(format_trust_error(""));
        return;
    }

    device.trusted = true;
    device.trust_error = None;
    device.device_name = info.get("DeviceName").cloned();
    if let Some(dn) = device.device_name.as_ref() {
        if !dn.is_empty() {
            device.name = dn.clone();
        }
    }
    device.product_type = info.get("ProductType").cloned();
    if let Some(pt) = device.product_type.as_deref() {
        device.product_name = map_product_type_to_name(pt).map(|s| s.to_string());
    }
    device.ios_version = info.get("ProductVersion").cloned();
    device.build_version = info.get("BuildVersion").cloned();
    device.hardware_model = info.get("HardwareModel").cloned();
    device.model_number = info.get("ModelNumber").cloned();
    device.region_info = info.get("RegionInfo").cloned();
    if device.serial_number.is_none() {
        device.serial_number = info.get("SerialNumber").cloned();
    }
    device.activation_state = info.get("ActivationState").cloned();
    device.cpu_architecture = info.get("CPUArchitecture").cloned();
    device.hardware_platform = info.get("HardwarePlatform").cloned();
    device.baseband_version = info.get("BasebandVersion").cloned();
    device.sim_status = info.get("SIMStatus").map(|s| {
        s.strip_prefix("kCTSIMSupportSIMStatus")
            .unwrap_or(s)
            .to_string()
    });
    device.carrier_name = parse_carrier_name(&info_text);
    device.password_protected = parse_bool(info.get("PasswordProtected"));
    device.wifi_mac = info.get("WiFiAddress").cloned();
    device.bluetooth_mac = info.get("BluetoothAddress").cloned();
    device.timezone = info.get("TimeZone").cloned();
    device.phone_number = info.get("PhoneNumber").cloned();

    // Battery domain (basic capacity & charging state)
    if let Ok(batt_text) = run_cli_text(
        ideviceinfo_bin,
        &["-u", &device.udid, "-q", "com.apple.mobile.battery"],
    ) {
        let batt = parse_key_value_lines(&batt_text);
        device.battery_percent = batt
            .get("BatteryCurrentCapacity")
            .and_then(|s| s.parse::<u8>().ok())
            .filter(|&v| v <= 100);
        device.is_charging = parse_bool(batt.get("BatteryIsCharging"));
        device.external_connected = parse_bool(batt.get("ExternalConnected"));
    }

    // Disk usage domain
    if let Ok(disk_text) = run_cli_text(
        ideviceinfo_bin,
        &["-u", &device.udid, "-q", "com.apple.disk_usage"],
    ) {
        let disk = parse_key_value_lines(&disk_text);
        let total = disk
            .get("TotalDiskCapacity")
            .and_then(|s| s.parse::<u64>().ok());
        let data_cap = disk
            .get("TotalDataCapacity")
            .and_then(|s| s.parse::<u64>().ok());
        let available = disk
            .get("TotalDataAvailable")
            .or_else(|| disk.get("AmountDataAvailable"))
            .and_then(|s| s.parse::<u64>().ok());
        let immediate_available = disk
            .get("AmountDataAvailable")
            .and_then(|s| s.parse::<u64>().ok());
        let reserved = disk
            .get("AmountDataReserved")
            .and_then(|s| s.parse::<u64>().ok());

        device.storage_total_bytes = total;
        device.storage_data_capacity_bytes = data_cap;
        device.storage_available_bytes = available;
        device.storage_immediate_available_bytes = immediate_available;
        device.storage_reserved_bytes = reserved;
        if let (Some(t), Some(dc)) = (total, data_cap) {
            if t >= dc {
                device.storage_system_bytes = Some(t - dc);
            }
        }
    }

    // Detailed battery diagnostics via idevicediagnostics
    if let Some(diag_bin) = idevicediagnostics_bin {
        if let Ok(xml) = run_cli_text(
            diag_bin,
            &["-u", &device.udid, "ioregentry", "AppleSmartBattery"],
        ) {
            let diag = parse_battery_plist_xml(&xml);
            device.cycle_count = diag.cycle_count;
            device.design_capacity_mah = diag.design_capacity_mah;
            device.nominal_capacity_mah = diag.nominal_capacity_mah;
            device.raw_max_capacity_mah = diag.raw_max_capacity_mah;
            device.full_charge_capacity_mah = diag.full_charge_capacity_mah;
            device.battery_temp_c = diag.temp_c;
            device.battery_voltage_mv = diag.voltage_mv;
            device.instant_amperage_ma = diag.instant_amperage_ma;
            device.avg_time_to_empty_min = diag.avg_time_to_empty_min;
            device.adapter_watts = diag.adapter_watts;
            device.adapter_description = diag.adapter_description;
            device.adapter_voltage_mv = diag.adapter_voltage_mv;
            device.adapter_current_ma = diag.adapter_current_ma;
            device.adapter_is_wireless = diag.adapter_is_wireless;
            device.system_power_in_mw = diag.system_power_in_mw;
            device.battery_power_mw = diag.battery_power_mw;
            device.system_load_mw = diag.system_load_mw;
            device.system_voltage_in_mv = diag.system_voltage_in_mv;
            device.system_current_in_ma = diag.system_current_in_ma;
            if device.battery_percent.is_none() {
                device.battery_percent = diag.current_capacity;
            }
            if device.is_charging.is_none() {
                device.is_charging = diag.is_charging;
            }
            if device.external_connected.is_none() {
                device.external_connected = diag.external_connected;
            }

            if let Some(design) = device.design_capacity_mah.filter(|&v| v > 0) {
                let current_max = device
                    .nominal_capacity_mah
                    .or(device.raw_max_capacity_mah);
                if let Some(max_cap) = current_max {
                    let pct = (max_cap as f64 / design as f64 * 100.0).clamp(0.0, 100.0);
                    device.health_percent = Some((pct * 10.0).round() / 10.0);
                }
            }
        }
    }
}

pub fn collect_iphone_snapshot_blocking() -> IphoneSnapshot {
    let idevice_id_bin = env_path::resolve_binary("idevice_id", &[]);
    let ideviceinfo_bin = env_path::resolve_binary("ideviceinfo", &[]);
    let idevicediagnostics_bin = env_path::resolve_binary("idevicediagnostics", &[]);
    let brew_available = env_path::resolve_binary("brew", &[]).is_some();
    let libimobiledevice_installed = idevice_id_bin.is_some() && ideviceinfo_bin.is_some();

    let mut udids: Vec<String> = Vec::new();
    if let Some(ref id_bin) = idevice_id_bin {
        if let Ok(text) = run_cli_text(id_bin, &["-l"]) {
            for line in text.lines() {
                let u = line.trim();
                if !u.is_empty() && !udids.iter().any(|x| x == u) {
                    udids.push(u.to_string());
                }
            }
        }
    }

    let usb_present = !udids.is_empty() || fast_usb_has_iphone();
    if !usb_present {
        return IphoneSnapshot {
            connected: false,
            devices: Vec::new(),
            libimobiledevice_installed,
            brew_available,
            updated_at_ms: now_ms(),
        };
    }

    let usb_devices = detect_usb_iphones();
    let mut devices: Vec<IphoneDevice> = Vec::new();
    let mut matched_usb_indices: Vec<usize> = Vec::new();

    for udid in &udids {
        let usb_match = usb_devices.iter().enumerate().find(|(idx, u)| {
            !matched_usb_indices.contains(idx)
                && u.serial_number
                    .as_deref()
                    .map(|s| ids_match(s, udid))
                    .unwrap_or(false)
        });

        let usb_info = if let Some((idx, u)) = usb_match {
            matched_usb_indices.push(idx);
            Some(u)
        } else {
            None
        };

        let mut dev = IphoneDevice {
            udid: udid.clone(),
            name: usb_info
                .map(|u| u.name.clone())
                .unwrap_or_else(|| "iPhone".to_string()),
            model_hint: usb_info.map(|u| u.name.clone()),
            serial_number: usb_info.and_then(|u| u.serial_number.clone()),
            manufacturer: usb_info.and_then(|u| u.manufacturer.clone()),
            usb_speed: usb_info.and_then(|u| u.speed.clone()),
            usb_power_ma: usb_info.and_then(|u| u.power_ma),
            connection_type: "usb".to_string(),
            trusted: false,
            ..Default::default()
        };

        if let Some(ref info_bin) = ideviceinfo_bin {
            enrich_device_with_libimobiledevice(
                &mut dev,
                info_bin,
                idevicediagnostics_bin.as_deref(),
            );
        }

        // Only keep actual iPhones (skip iPad/Watch if idevice_id returned them)
        let is_iphone = dev
            .product_type
            .as_deref()
            .map(|pt| pt.starts_with("iPhone"))
            .unwrap_or_else(|| {
                usb_info.is_some()
                    || dev.name.to_lowercase().contains("iphone")
                    || dev
                        .model_hint
                        .as_deref()
                        .map(|m| m.to_lowercase().contains("iphone"))
                        .unwrap_or(false)
            });
        if is_iphone {
            devices.push(dev);
        }
    }

    // Add USB-detected iPhones that weren't reported by idevice_id (e.g., libimobiledevice missing)
    for (idx, u) in usb_devices.into_iter().enumerate() {
        if matched_usb_indices.contains(&idx) {
            continue;
        }
        let udid = u
            .serial_number
            .clone()
            .unwrap_or_else(|| format!("usb-iphone-{}", idx + 1));
        devices.push(IphoneDevice {
            udid,
            name: u.name.clone(),
            model_hint: Some(u.name),
            serial_number: u.serial_number,
            manufacturer: u.manufacturer,
            usb_speed: u.speed,
            usb_power_ma: u.power_ma,
            connection_type: "usb".to_string(),
            trusted: false,
            trust_error: None,
            ..Default::default()
        });
    }

    IphoneSnapshot {
        connected: !devices.is_empty(),
        devices,
        libimobiledevice_installed,
        brew_available,
        updated_at_ms: now_ms(),
    }
}

#[tauri::command]
pub async fn get_iphone_status(
    state: tauri::State<'_, Arc<IphoneState>>,
    force: Option<bool>,
) -> Result<IphoneSnapshot, String> {
    if !force.unwrap_or(false) {
        if let Some(cached) = state.get_cached() {
            return Ok(cached);
        }
    }

    let snap = tokio::task::spawn_blocking(collect_iphone_snapshot_blocking)
        .await
        .map_err(|e| e.to_string())?;
    state.set_cached(snap.clone());
    Ok(snap)
}

fn parse_csv_fields(line: &str) -> Vec<String> {
    let mut fields = Vec::new();
    let mut current = String::new();
    let mut in_quotes = false;
    let mut chars = line.chars().peekable();

    while let Some(ch) = chars.next() {
        match ch {
            '"' => {
                if in_quotes && chars.peek() == Some(&'"') {
                    chars.next();
                    current.push('"');
                } else {
                    in_quotes = !in_quotes;
                }
            }
            ',' if !in_quotes => {
                fields.push(current.trim().to_string());
                current.clear();
            }
            _ => current.push(ch),
        }
    }
    fields.push(current.trim().to_string());
    fields
}

fn parse_ideviceinstaller_csv(text: &str) -> Vec<IphoneApp> {
    let mut apps = Vec::new();
    for line in text.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with("CFBundleIdentifier,") {
            continue;
        }
        let fields = parse_csv_fields(trimmed);
        if fields.len() >= 3 && !fields[0].is_empty() {
            apps.push(IphoneApp {
                bundle_id: fields[0].clone(),
                version: fields[1].clone(),
                name: if fields[2].is_empty() {
                    fields[0].clone()
                } else {
                    fields[2].clone()
                },
            });
        }
    }
    apps.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    apps
}

#[tauri::command]
pub async fn get_iphone_apps(udid: String) -> Result<IphoneAppsResponse, String> {
    let brew_available = env_path::resolve_binary("brew", &[]).is_some();
    let Some(bin) = env_path::resolve_binary("ideviceinstaller", &[]) else {
        return Ok(IphoneAppsResponse {
            ideviceinstaller_installed: false,
            brew_available,
            apps: Vec::new(),
        });
    };

    let udid_clone = udid.clone();
    let apps = tokio::task::spawn_blocking(move || {
        let output = run_cli_text(&bin, &["-u", &udid_clone, "list", "--user"])?;
        Ok::<Vec<IphoneApp>, String>(parse_ideviceinstaller_csv(&output))
    })
    .await
    .map_err(|e| e.to_string())??;

    Ok(IphoneAppsResponse {
        ideviceinstaller_installed: true,
        brew_available,
        apps,
    })
}

fn fetch_itunes_icons_batch(bundle_ids: &[String], country: &str) -> HashMap<String, String> {
    let mut found = HashMap::new();
    if bundle_ids.is_empty() {
        return found;
    }
    let joined = bundle_ids.join(",");
    let url = format!(
        "https://itunes.apple.com/lookup?country={}&bundleId={}",
        country, joined
    );
    let Ok(out) = std::process::Command::new("/usr/bin/curl")
        .args(["-sS", "--max-time", "6", &url])
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .output()
    else {
        return found;
    };
    if !out.status.success() {
        return found;
    }
    let Ok(json) = serde_json::from_slice::<serde_json::Value>(&out.stdout) else {
        return found;
    };
    if let Some(results) = json.get("results").and_then(|v| v.as_array()) {
        for item in results {
            let bid = item.get("bundleId").and_then(|v| v.as_str());
            let icon = item
                .get("artworkUrl100")
                .or_else(|| item.get("artworkUrl60"))
                .and_then(|v| v.as_str());
            if let (Some(bid), Some(icon)) = (bid, icon) {
                if icon.starts_with("https://") {
                    found.insert(bid.to_string(), icon.to_string());
                }
            }
        }
    }
    found
}

#[tauri::command]
pub async fn get_iphone_app_icons(
    state: tauri::State<'_, Arc<IphoneState>>,
    bundle_ids: Vec<String>,
) -> Result<HashMap<String, String>, String> {
    let mut result = HashMap::new();
    let mut missing = Vec::new();

    if let Ok(cache) = state.icon_cache.lock() {
        for bid in bundle_ids {
            if bid.is_empty() || bid.len() > 200 {
                continue;
            }
            match cache.get(&bid) {
                Some(Some(url)) => {
                    result.insert(bid, url.clone());
                }
                Some(None) => {}
                None => missing.push(bid),
            }
        }
    }

    if missing.is_empty() {
        return Ok(result);
    }

    let missing_clone = missing.clone();
    let fetched = tokio::task::spawn_blocking(move || {
        let mut cn_map = HashMap::new();
        let mut us_map = HashMap::new();
        let chunks: Vec<&[String]> = missing_clone.chunks(50).collect();

        std::thread::scope(|s| {
            let handles: Vec<_> = chunks
                .iter()
                .flat_map(|chunk| {
                    let chunk_cn = *chunk;
                    let chunk_us = *chunk;
                    [
                        s.spawn(move || ("cn", fetch_itunes_icons_batch(chunk_cn, "cn"))),
                        s.spawn(move || ("us", fetch_itunes_icons_batch(chunk_us, "us"))),
                    ]
                })
                .collect();

            for handle in handles {
                if let Ok((region, partial)) = handle.join() {
                    if region == "cn" {
                        cn_map.extend(partial);
                    } else {
                        us_map.extend(partial);
                    }
                }
            }
        });

        let mut merged = us_map;
        merged.extend(cn_map);
        merged
    })
    .await
    .map_err(|e| e.to_string())?;

    let mut updated_disk = false;
    if let Ok(mut cache) = state.icon_cache.lock() {
        for bid in missing {
            if let Some(url) = fetched.get(&bid) {
                cache.insert(bid.clone(), Some(url.clone()));
                result.insert(bid, url.clone());
                updated_disk = true;
            } else {
                cache.insert(bid, None);
            }
        }
        if updated_disk {
            save_disk_icon_cache(&cache);
        }
    }

    Ok(result)
}

#[tauri::command]
pub async fn uninstall_iphone_app(udid: String, bundle_id: String) -> Result<(), String> {
    let trimmed_bid = bundle_id.trim().to_string();
    if trimmed_bid.is_empty()
        || !trimmed_bid
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-' || c == '_')
    {
        return Err(tr("无效的 Bundle ID", "Invalid Bundle ID").to_string());
    }
    let Some(bin) = env_path::resolve_binary("ideviceinstaller", &[]) else {
        return Err(tr("未检测到 ideviceinstaller", "ideviceinstaller not found").to_string());
    };

    tokio::task::spawn_blocking(move || {
        run_cli_text(&bin, &["-u", &udid, "uninstall", &trimmed_bid]).map(|_| ())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn install_ideviceinstaller(
    app: AppHandle,
    state: tauri::State<'_, Arc<IphoneState>>,
) -> Result<(), String> {
    install_brew_formula(app, Arc::clone(state.inner()), "ideviceinstaller").await
}

async fn install_brew_formula(
    app: AppHandle,
    state_arc: Arc<IphoneState>,
    formula: &'static str,
) -> Result<(), String> {
    use tokio::io::AsyncWriteExt;

    {
        let mut installing = state_arc.installing.lock().map_err(|e| e.to_string())?;
        if *installing {
            return Err(tr("正在安装中，请稍候", "Installation already in progress").to_string());
        }
        *installing = true;
    }

    let Some(brew_bin) = env_path::resolve_binary("brew", &[]) else {
        if let Ok(mut installing) = state_arc.installing.lock() {
            *installing = false;
        }
        return Err(tr("未检测到 Homebrew，请先安装 Homebrew", "Homebrew not found").to_string());
    };

    let event_name = if formula == "ideviceinstaller" {
        "iphone://apps-install-log"
    } else {
        "iphone://install-log"
    };

    tauri::async_runtime::spawn(async move {
        let _ = app.emit(
            event_name,
            IphoneInstallLogEvent {
                line: format!("$ brew install {}", formula),
                stream: "stdout".to_string(),
                done: false,
                success: false,
            },
        );

        let mut cmd = env_path::command_with_env(&brew_bin);
        cmd.args(["install", formula])
            .env("HOMEBREW_NO_AUTO_UPDATE", "1")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());

        let mut success = false;
        match cmd.spawn() {
            Ok(mut child) => {
                // Auto-confirm interactive `[y/n]` prompt if enabled in user's Homebrew config
                if let Some(mut stdin) = child.stdin.take() {
                    let _ = stdin.write_all(b"y\n").await;
                    let _ = stdin.flush().await;
                }
                let stdout = child.stdout.take();
                let stderr = child.stderr.take();

                let app_out = app.clone();
                let out_task = tokio::spawn(async move {
                    if let Some(out) = stdout {
                        let mut lines = BufReader::new(out).lines();
                        while let Ok(Some(line)) = lines.next_line().await {
                            let _ = app_out.emit(
                                event_name,
                                IphoneInstallLogEvent {
                                    line,
                                    stream: "stdout".to_string(),
                                    done: false,
                                    success: false,
                                },
                            );
                        }
                    }
                });

                let app_err = app.clone();
                let err_task = tokio::spawn(async move {
                    if let Some(err) = stderr {
                        let mut lines = BufReader::new(err).lines();
                        while let Ok(Some(line)) = lines.next_line().await {
                            let _ = app_err.emit(
                                event_name,
                                IphoneInstallLogEvent {
                                    line,
                                    stream: "stderr".to_string(),
                                    done: false,
                                    success: false,
                                },
                            );
                        }
                    }
                });

                let status = child.wait().await;
                let _ = out_task.await;
                let _ = err_task.await;
                success = status.map(|s| s.success()).unwrap_or(false);
            }
            Err(e) => {
                let _ = app.emit(
                    event_name,
                    IphoneInstallLogEvent {
                        line: e.to_string(),
                        stream: "stderr".to_string(),
                        done: false,
                        success: false,
                    },
                );
            }
        }

        if let Ok(mut installing) = state_arc.installing.lock() {
            *installing = false;
        }
        state_arc.invalidate();

        let _ = app.emit(
            event_name,
            IphoneInstallLogEvent {
                line: if success {
                    tr("安装完成，正在刷新…", "Installed successfully. Refreshing…").to_string()
                } else {
                    format!(
                        "{} brew install {}",
                        tr("安装失败，请检查上方日志或手动执行", "Installation failed. Check the log above or run"),
                        formula
                    )
                },
                stream: if success { "stdout" } else { "stderr" }.to_string(),
                done: true,
                success,
            },
        );

        if formula == "libimobiledevice" {
            if let Ok(snap) = tokio::task::spawn_blocking(collect_iphone_snapshot_blocking).await {
                state_arc.set_cached(snap.clone());
                let _ = app.emit("iphone://status", &snap);
            }
        }
    });

    Ok(())
}

#[tauri::command]
pub async fn install_libimobiledevice(
    app: AppHandle,
    state: tauri::State<'_, Arc<IphoneState>>,
) -> Result<(), String> {
    install_brew_formula(app, Arc::clone(state.inner()), "libimobiledevice").await
}

/// Polls USB iPhone presence while the app runs and emits `iphone://status` on change
/// or periodically when connected so the sidebar appears/hides automatically.
pub fn spawn_monitor_loop(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        let mut last_connected: Option<bool> = None;
        let mut last_device_count: usize = 0;
        let mut last_battery: Option<u8> = None;
        let mut last_charging: Option<bool> = None;
        let mut tick: u64 = 0;

        loop {
            let main_visible = app
                .get_webview_window("main")
                .and_then(|w| w.is_visible().ok())
                .unwrap_or(false);

            let wait_secs = if main_visible { 5 } else { 15 };
            if tick > 0 {
                tokio::time::sleep(Duration::from_secs(wait_secs)).await;
            }
            tick += 1;

            let should_refresh = main_visible || last_connected != Some(false) || tick % 2 == 0;
            if !should_refresh {
                continue;
            }

            let Ok(snap) = tokio::task::spawn_blocking(collect_iphone_snapshot_blocking).await else {
                continue;
            };

            if let Some(state) = app.try_state::<Arc<IphoneState>>() {
                state.set_cached(snap.clone());
            }

            let first_battery = snap.devices.first().and_then(|d| d.battery_percent);
            let first_charging = snap.devices.first().and_then(|d| d.is_charging);

            let changed = last_connected != Some(snap.connected)
                || last_device_count != snap.devices.len()
                || last_battery != first_battery
                || last_charging != first_charging;

            if changed || (main_visible && snap.connected && tick % 6 == 0) {
                last_connected = Some(snap.connected);
                last_device_count = snap.devices.len();
                last_battery = first_battery;
                last_charging = first_charging;
                let _ = app.emit("iphone://status", &snap);
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_usb_iphone_json() {
        let json = r#"{
            "SPUSBDataType": [
                {
                    "_name": "USB31Bus",
                    "_items": [
                        {
                            "_name": "iPhone",
                            "manufacturer": "Apple Inc.",
                            "vendor_id": "0x05ac (Apple Inc.)",
                            "serial_num": "00008110001234567890ABCD",
                            "device_speed": "super_speed",
                            "extra_current_used": "500"
                        },
                        {
                            "_name": "Keychron K2",
                            "manufacturer": "Keychron",
                            "vendor_id": "0x05ac"
                        }
                    ]
                }
            ]
        }"#;
        let devices = collect_usb_iphones_from_json(json);
        assert_eq!(devices.len(), 1);
        assert_eq!(devices[0].name, "iPhone");
        assert_eq!(devices[0].serial_number.as_deref(), Some("00008110001234567890ABCD"));
        assert_eq!(devices[0].power_ma, Some(500));
    }

    #[test]
    fn parses_battery_plist_xml() {
        let xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0">
<dict>
    <key>AdapterDetails</key>
    <dict>
        <key>Watts</key>
        <integer>20</integer>
    </dict>
    <key>CurrentCapacity</key>
    <integer>82</integer>
    <key>CycleCount</key>
    <integer>186</integer>
    <key>DesignCapacity</key>
    <integer>3274</integer>
    <key>NominalChargeCapacity</key>
    <integer>3180</integer>
    <key>Temperature</key>
    <integer>2940</integer>
    <key>Voltage</key>
    <integer>4120</integer>
    <key>InstantAmperage</key>
    <integer>850</integer>
    <key>IsCharging</key>
    <true/>
    <key>ExternalConnected</key>
    <true/>
</dict>
</plist>"#;
        let diag = parse_battery_plist_xml(xml);
        assert_eq!(diag.cycle_count, Some(186));
        assert_eq!(diag.design_capacity_mah, Some(3274));
        assert_eq!(diag.nominal_capacity_mah, Some(3180));
        assert_eq!(diag.temp_c, Some(29.4));
        assert_eq!(diag.voltage_mv, Some(4120));
        assert_eq!(diag.instant_amperage_ma, Some(850));
        assert_eq!(diag.adapter_watts, Some(20));
        assert_eq!(diag.current_capacity, Some(82));
        assert_eq!(diag.is_charging, Some(true));
        assert_eq!(diag.external_connected, Some(true));
    }

    #[test]
    fn parses_ideviceinfo_key_values() {
        let text = "DeviceName: My iPhone\nProductType: iPhone16,1\nProductVersion: 18.2\nBatteryCurrentCapacity: 77\n";
        let map = parse_key_value_lines(text);
        assert_eq!(map.get("DeviceName").map(String::as_str), Some("My iPhone"));
        assert_eq!(map.get("ProductType").map(String::as_str), Some("iPhone16,1"));
        assert_eq!(map_product_type_to_name("iPhone16,1"), Some("iPhone 15 Pro"));
    }

    #[test]
    fn parses_ioreg_usb_iphone() {
        let ioreg = r#"
+-o Root  <class IORegistryEntry, id 0x100000100, retain 37>
  +-o AppleT8132USBXHCI@02000000  <class AppleT8132USBXHCI, id 0x10000040e, registered, matched, active, busy 0, retain 166>
  | +-o iPhone@02100000  <class IOUSBHostDevice, id 0x100009661, registered, matched, active, busy 0, retain 73>
  |     {
  |       "kUSBSerialNumberString" = "00008140001E289E18A2201C"
  |       "UsbLinkSpeed" = 480000000
  |       "UsbPowerSinkCapability" = 2400
  |       "kUSBProductString" = "iPhone"
  |       "kUSBVendorString" = "Apple Inc."
  |       "idVendor" = 1452
  |       "SupportsIPhoneOS" = Yes
  |       "UsbPowerSinkAllocation" = 2400
  |     }
"#;
        let devices = parse_ioreg_usb_iphones(ioreg);
        assert_eq!(devices.len(), 1);
        assert_eq!(devices[0].name, "iPhone");
        assert_eq!(devices[0].serial_number.as_deref(), Some("00008140001E289E18A2201C"));
        assert_eq!(devices[0].manufacturer.as_deref(), Some("Apple Inc."));
        assert_eq!(devices[0].speed.as_deref(), Some("480 Mb/s"));
        assert_eq!(devices[0].power_ma, Some(2400));
    }

    #[test]
    fn parses_power_telemetry_and_nested_battery_data() {
        let xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0">
<dict>
    <key>IORegistry</key>
    <dict>
        <key>AdapterDetails</key>
        <dict>
            <key>Description</key>
            <string>pd charger</string>
            <key>AdapterVoltage</key>
            <integer>5000</integer>
            <key>Current</key>
            <integer>3000</integer>
            <key>IsWireless</key>
            <false/>
            <key>Watts</key>
            <integer>15</integer>
        </dict>
        <key>BatteryData</key>
        <dict>
            <key>DesignCapacity</key>
            <integer>3544</integer>
            <key>NominalChargeCapacity</key>
            <integer>3153</integer>
            <key>FullChargeCapacity</key>
            <integer>3221</integer>
        </dict>
        <key>PowerTelemetryData</key>
        <dict>
            <key>SystemPowerIn</key>
            <integer>6208</integer>
            <key>BatteryPower</key>
            <integer>5474</integer>
            <key>SystemLoad</key>
            <integer>734</integer>
            <key>SystemVoltageIn</key>
            <integer>4768</integer>
            <key>SystemCurrentIn</key>
            <integer>1302</integer>
        </dict>
    </dict>
</dict>
</plist>"#;
        let diag = parse_battery_plist_xml(xml);
        assert_eq!(diag.design_capacity_mah, Some(3544));
        assert_eq!(diag.nominal_capacity_mah, Some(3153));
        assert_eq!(diag.full_charge_capacity_mah, Some(3221));
        assert_eq!(diag.adapter_description.as_deref(), Some("pd charger"));
        assert_eq!(diag.adapter_watts, Some(15));
        assert_eq!(diag.adapter_voltage_mv, Some(5000));
        assert_eq!(diag.adapter_current_ma, Some(3000));
        assert_eq!(diag.adapter_is_wireless, Some(false));
        assert_eq!(diag.system_power_in_mw, Some(6208));
        assert_eq!(diag.battery_power_mw, Some(5474));
        assert_eq!(diag.system_load_mw, Some(734));
        assert_eq!(diag.system_voltage_in_mv, Some(4768));
        assert_eq!(diag.system_current_in_ma, Some(1302));
        assert_eq!(parse_carrier_name(" 0: CFBundleIdentifier: com.apple.CMCC_cn\n"), Some("中国移动".to_string()));
    }

    #[test]
    fn parses_ideviceinstaller_csv() {
        let csv = r#"CFBundleIdentifier, CFBundleShortVersionString, CFBundleDisplayName
com.tencent.xin, "8.0.81", "微信"
com.google.photos, "8.4.0", "Google 相册"
com.atebits.Tweetie2, "12.55", "X"
"#;
        let apps = parse_ideviceinstaller_csv(csv);
        assert_eq!(apps.len(), 3);
        assert_eq!(apps[0].name, "Google 相册");
        assert_eq!(apps[0].version, "8.4.0");
        assert_eq!(apps[0].bundle_id, "com.google.photos");
        assert_eq!(apps[2].name, "微信");
    }
}
