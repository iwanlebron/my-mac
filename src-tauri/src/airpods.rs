use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::process::Command;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, Manager, State};

const CACHE_TTL: Duration = Duration::from_secs(2);
const POLL_INTERVAL: Duration = Duration::from_secs(3);

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct AirPodsDevice {
    pub address: String,
    pub name: String,
    pub model_name: Option<String>,
    pub product_id: Option<String>,
    pub vendor_id: Option<String>,
    pub connected: bool,
    pub minor_type: Option<String>,
    pub battery_left: Option<u8>,
    pub battery_right: Option<u8>,
    pub battery_case: Option<u8>,
    pub battery_main: Option<u8>,
    pub rssi: Option<i32>,
    pub firmware_version: Option<String>,
    pub case_version: Option<String>,
    pub serial_number: Option<String>,
    pub serial_number_left: Option<String>,
    pub serial_number_right: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
pub struct AirPodsSnapshot {
    pub connected: bool,
    pub devices: Vec<AirPodsDevice>,
    pub updated_at_ms: u64,
}

impl AirPodsSnapshot {
    fn fingerprint_eq(&self, other: &Self) -> bool {
        self.connected == other.connected && self.devices == other.devices
    }
}

pub struct AirPodsState {
    cache: Mutex<Option<(Instant, AirPodsSnapshot)>>,
}

impl AirPodsState {
    pub fn new() -> Self {
        Self {
            cache: Mutex::new(None),
        }
    }

    pub fn cached_if_fresh(&self) -> Option<AirPodsSnapshot> {
        self.cache.lock().ok().and_then(|g| {
            g.as_ref()
                .filter(|(ts, _)| ts.elapsed() < CACHE_TTL)
                .map(|(_, s)| s.clone())
        })
    }

    fn store(&self, snap: AirPodsSnapshot) {
        if let Ok(mut g) = self.cache.lock() {
            *g = Some((Instant::now(), snap));
        }
    }
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn normalize_hex(s: &str) -> String {
    s.trim().to_ascii_lowercase()
}

fn airpods_model_name(product_id: Option<&str>) -> Option<&'static str> {
    let pid = normalize_hex(product_id?);
    match pid.as_str() {
        "0x2002" => Some("AirPods (1st gen)"),
        "0x200f" => Some("AirPods (2nd gen)"),
        "0x2013" => Some("AirPods (3rd gen)"),
        "0x2019" => Some("AirPods 4"),
        "0x201b" => Some("AirPods 4 (ANC)"),
        "0x200e" => Some("AirPods Pro (1st gen)"),
        "0x2014" => Some("AirPods Pro (2nd gen)"),
        "0x2024" => Some("AirPods Pro (2nd gen, USB-C)"),
        "0x2027" => Some("AirPods Pro (3rd gen)"),
        "0x200a" => Some("AirPods Max"),
        "0x201f" => Some("AirPods Max (USB-C)"),
        _ => None,
    }
}

fn is_airpods_device(name: &str, vendor_id: Option<&str>, product_id: Option<&str>) -> bool {
    let is_apple = vendor_id
        .map(|v| normalize_hex(v).starts_with("0x004c"))
        .unwrap_or(false);
    if is_apple && airpods_model_name(product_id).is_some() {
        return true;
    }
    let lower = name.to_ascii_lowercase();
    if lower.contains("airpods") {
        // Avoid matching third-party clones if vendorID is explicitly non-Apple
        if let Some(v) = vendor_id {
            let norm = normalize_hex(v);
            if !norm.is_empty() && !norm.starts_with("0x004c") {
                return false;
            }
        }
        return true;
    }
    false
}

fn get_str(obj: &serde_json::Map<String, Value>, key: &str) -> Option<String> {
    obj.get(key)
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned)
}

fn parse_percent(val: Option<&Value>) -> Option<u8> {
    match val? {
        Value::Number(n) => {
            let v = n.as_f64()?;
            if (0.0..=100.0).contains(&v) {
                Some(v.round() as u8)
            } else {
                None
            }
        }
        Value::String(s) => {
            let cleaned = s.trim().trim_end_matches('%').trim();
            let v: f64 = cleaned.parse().ok()?;
            if (0.0..=100.0).contains(&v) {
                Some(v.round() as u8)
            } else {
                None
            }
        }
        _ => None,
    }
}

fn parse_i32(val: Option<&Value>) -> Option<i32> {
    match val? {
        Value::Number(n) => n.as_i64().and_then(|v| i32::try_from(v).ok()),
        Value::String(s) => s.trim().parse::<i32>().ok(),
        _ => None,
    }
}

fn parse_device_list(
    list: Option<&Value>,
    connected: bool,
    out: &mut Vec<AirPodsDevice>,
) {
    let Some(arr) = list.and_then(Value::as_array) else {
        return;
    };
    for entry in arr {
        let Some(wrapper) = entry.as_object() else {
            continue;
        };
        for (name, details_val) in wrapper {
            let Some(details) = details_val.as_object() else {
                continue;
            };
            let vendor_id = get_str(details, "device_vendorID");
            let product_id = get_str(details, "device_productID");
            if !is_airpods_device(name, vendor_id.as_deref(), product_id.as_deref()) {
                continue;
            }
            let address = get_str(details, "device_address").unwrap_or_else(|| name.clone());
            let model_name = airpods_model_name(product_id.as_deref()).map(ToOwned::to_owned);

            out.push(AirPodsDevice {
                address,
                name: name.clone(),
                model_name,
                product_id,
                vendor_id,
                connected,
                minor_type: get_str(details, "device_minorType"),
                battery_left: parse_percent(details.get("device_batteryLevelLeft")),
                battery_right: parse_percent(details.get("device_batteryLevelRight")),
                battery_case: parse_percent(details.get("device_batteryLevelCase")),
                battery_main: parse_percent(details.get("device_batteryLevelMain")),
                rssi: parse_i32(details.get("device_rssi")),
                firmware_version: get_str(details, "device_firmwareVersion"),
                case_version: get_str(details, "device_caseVersion"),
                serial_number: get_str(details, "device_serialNumber"),
                serial_number_left: get_str(details, "device_serialNumberLeft"),
                serial_number_right: get_str(details, "device_serialNumberRight"),
            });
        }
    }
}

pub fn parse_bluetooth_json(raw: &str, updated_at_ms: u64) -> AirPodsSnapshot {
    let Ok(root) = serde_json::from_str::<Value>(raw) else {
        return AirPodsSnapshot {
            connected: false,
            devices: Vec::new(),
            updated_at_ms,
        };
    };

    let mut devices = Vec::new();
    if let Some(items) = root.get("SPBluetoothDataType").and_then(Value::as_array) {
        for item in items {
            parse_device_list(item.get("device_connected"), true, &mut devices);
            parse_device_list(item.get("device_not_connected"), false, &mut devices);
        }
    }

    // Connected first, then stable name order
    devices.sort_by(|a, b| {
        b.connected
            .cmp(&a.connected)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
            .then_with(|| a.address.cmp(&b.address))
    });

    let connected = devices.iter().any(|d| d.connected);
    AirPodsSnapshot {
        connected,
        devices,
        updated_at_ms,
    }
}

fn fetch_airpods_snapshot() -> AirPodsSnapshot {
    let updated_at_ms = now_ms();
    let output = Command::new("/usr/sbin/system_profiler")
        .args(["SPBluetoothDataType", "-json"])
        .output();

    let Ok(out) = output else {
        return AirPodsSnapshot {
            connected: false,
            devices: Vec::new(),
            updated_at_ms,
        };
    };
    if !out.status.success() {
        return AirPodsSnapshot {
            connected: false,
            devices: Vec::new(),
            updated_at_ms,
        };
    }

    let raw = String::from_utf8_lossy(&out.stdout);
    parse_bluetooth_json(&raw, updated_at_ms)
}

#[tauri::command]
pub async fn get_airpods_status(
    force: Option<bool>,
    state: State<'_, Arc<AirPodsState>>,
) -> Result<AirPodsSnapshot, String> {
    if !force.unwrap_or(false) {
        if let Some(cached) = state.cached_if_fresh() {
            return Ok(cached);
        }
    }

    let snap = tokio::task::spawn_blocking(fetch_airpods_snapshot)
        .await
        .map_err(|e| e.to_string())?;
    state.store(snap.clone());
    Ok(snap)
}

pub fn spawn_monitor_loop(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_millis(1200)).await;
        let mut last_emitted: Option<AirPodsSnapshot> = None;

        loop {
            let snap = match tokio::task::spawn_blocking(fetch_airpods_snapshot).await {
                Ok(s) => s,
                Err(_) => {
                    tokio::time::sleep(POLL_INTERVAL).await;
                    continue;
                }
            };

            if let Some(state) = app.try_state::<Arc<AirPodsState>>() {
                state.store(snap.clone());
            }

            let changed = match &last_emitted {
                None => true,
                Some(prev) => !prev.fingerprint_eq(&snap),
            };
            if changed {
                let _ = app.emit("airpods://status", &snap);
                last_emitted = Some(snap);
            }

            tokio::time::sleep(POLL_INTERVAL).await;
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_connected_and_disconnected_airpods() {
        let sample = r#"
        {
          "SPBluetoothDataType": [
            {
              "device_connected": [
                {
                  "My AirPods Pro": {
                    "device_address": "AA:BB:CC:DD:EE:FF",
                    "device_vendorID": "0x004C",
                    "device_productID": "0x2027",
                    "device_minorType": "Headphones",
                    "device_batteryLevelLeft": "85%",
                    "device_batteryLevelRight": "80%",
                    "device_batteryLevelCase": "64%",
                    "device_rssi": "-51",
                    "device_firmwareVersion": "9B47",
                    "device_caseVersion": "9A348",
                    "device_serialNumber": "D59KY497KF",
                    "device_serialNumberLeft": "LEFT123",
                    "device_serialNumberRight": "RIGHT456"
                  }
                }
              ],
              "device_not_connected": [
                {
                  "DuPods Pro-5406": {
                    "device_address": "48:F3:F3:48:BF:28",
                    "device_minorType": "Headset"
                  }
                },
                {
                  "Keychron K3 Max": {
                    "device_address": "D2:D8:27:74:3E:E6",
                    "device_minorType": "Keyboard"
                  }
                }
              ]
            }
          ]
        }
        "#;

        let snap = parse_bluetooth_json(sample, 12345);
        assert!(snap.connected);
        assert_eq!(snap.devices.len(), 1);
        let d = &snap.devices[0];
        assert_eq!(d.name, "My AirPods Pro");
        assert_eq!(d.model_name.as_deref(), Some("AirPods Pro (3rd gen)"));
        assert_eq!(d.battery_left, Some(85));
        assert_eq!(d.battery_right, Some(80));
        assert_eq!(d.battery_case, Some(64));
        assert_eq!(d.rssi, Some(-51));
        assert_eq!(d.firmware_version.as_deref(), Some("9B47"));
    }
}
