use core_foundation::array::CFArray;
use core_foundation::base::{CFType, TCFType};
use core_foundation::boolean::CFBoolean;
use core_foundation::dictionary::CFDictionary;
use core_foundation::number::CFNumber;
use core_foundation::string::CFString;
use core_foundation_sys::array::CFArrayRef;
use core_foundation_sys::base::{kCFAllocatorDefault, CFAllocatorRef, CFRelease, CFTypeRef};
use core_foundation_sys::dictionary::{CFDictionaryRef, CFMutableDictionaryRef};
use core_foundation_sys::string::CFStringRef;
use serde::Serialize;
use std::ffi::{c_void, CString};

#[derive(Debug, Clone, Serialize)]
pub struct FanInfo {
    pub id: usize,
    pub rpm: f32,
    pub min_rpm: f32,
    pub max_rpm: f32,
}

#[derive(Debug, Clone, Serialize)]
pub struct ThermalPowerMetrics {
    pub soc_temp_avg_c: f32,
    pub soc_temp_max_c: f32,
    pub battery_temp_c: Option<f32>,
    pub fans: Vec<FanInfo>,
    pub system_power_watts: f32,
    pub adapter_input_watts: f32,
    pub has_battery: bool,
    pub charge_percent: u32,
    pub is_charging: bool,
    pub external_connected: bool,
    pub cycle_count: u32,
    pub health_percent: Option<u32>,
    pub battery_condition: String,
    pub adapter_watts: Option<u32>,
    pub adapter_name: Option<String>,
}

impl Default for ThermalPowerMetrics {
    fn default() -> Self {
        Self {
            soc_temp_avg_c: 0.0,
            soc_temp_max_c: 0.0,
            battery_temp_c: None,
            fans: Vec::new(),
            system_power_watts: 0.0,
            adapter_input_watts: 0.0,
            has_battery: false,
            charge_percent: 0,
            is_charging: false,
            external_connected: false,
            cycle_count: 0,
            health_percent: None,
            battery_condition: "Normal".to_string(),
            adapter_watts: None,
            adapter_name: None,
        }
    }
}

type IoObjectT = u32;
type IoConnectT = u32;
type KernReturnT = i32;

const K_IO_MAIN_PORT_DEFAULT: u32 = 0;
const KERN_SUCCESS: i32 = 0;

#[repr(C)]
#[derive(Clone, Copy, Default)]
struct SmcVers {
    major: u8,
    minor: u8,
    build: u8,
    reserved: u8,
    release: u16,
}

#[repr(C)]
#[derive(Clone, Copy, Default)]
struct SmcPLimit {
    version: u16,
    length: u16,
    cpu: u32,
    gpu: u32,
    mem: u32,
}

#[repr(C)]
#[derive(Clone, Copy, Default)]
struct SmcKeyInfo {
    data_size: u32,
    data_type: u32,
    data_attributes: u8,
}

#[repr(C)]
#[derive(Clone, Copy)]
pub(crate) struct SmcKeyData {
    key: u32,
    vers: SmcVers,
    p_limit: SmcPLimit,
    key_info: SmcKeyInfo,
    result: u8,
    status: u8,
    data8: u8,
    data32: u32,
    bytes: [u8; 32],
}

impl Default for SmcKeyData {
    fn default() -> Self {
        Self {
            key: 0,
            vers: SmcVers::default(),
            p_limit: SmcPLimit::default(),
            key_info: SmcKeyInfo::default(),
            result: 0,
            status: 0,
            data8: 0,
            data32: 0,
            bytes: [0u8; 32],
        }
    }
}

extern "C" {
    fn mach_task_self() -> u32;
    fn IOServiceMatching(name: *const libc::c_char) -> CFMutableDictionaryRef;
    fn IOServiceGetMatchingService(main_port: u32, matching: CFMutableDictionaryRef) -> IoObjectT;
    fn IOServiceOpen(
        service: IoObjectT,
        owning_task: u32,
        conn_type: u32,
        connect: *mut IoConnectT,
    ) -> KernReturnT;
    fn IOServiceClose(connect: IoConnectT) -> KernReturnT;
    fn IOObjectRelease(object: IoObjectT) -> KernReturnT;
    fn IOConnectCallStructMethod(
        connection: IoConnectT,
        selector: u32,
        input_struct: *const c_void,
        input_struct_cnt: usize,
        output_struct: *mut c_void,
        output_struct_cnt: *mut usize,
    ) -> KernReturnT;
    fn IORegistryEntryCreateCFProperties(
        entry: IoObjectT,
        properties: *mut CFMutableDictionaryRef,
        allocator: CFAllocatorRef,
        options: u32,
    ) -> KernReturnT;

    // IOHIDEventSystem private-but-standard IOKit symbols for Apple Silicon temperature sensors
    fn IOHIDEventSystemClientCreate(allocator: CFAllocatorRef) -> *const c_void;
    fn IOHIDEventSystemClientSetMatching(
        client: *const c_void,
        match_dict: CFDictionaryRef,
    ) -> i32;
    fn IOHIDEventSystemClientCopyServices(client: *const c_void) -> CFArrayRef;
    fn IOHIDServiceClientCopyProperty(service: *const c_void, key: CFStringRef) -> CFTypeRef;
    fn IOHIDServiceClientCopyEvent(
        service: *const c_void,
        event_type: i64,
        options: i32,
        timeout: i64,
    ) -> *const c_void;
    fn IOHIDEventGetFloatValue(event: *const c_void, field: i32) -> f64;
}

fn fourcc(s: &str) -> u32 {
    let b = s.as_bytes();
    if b.len() != 4 {
        return 0;
    }
    ((b[0] as u32) << 24) | ((b[1] as u32) << 16) | ((b[2] as u32) << 8) | (b[3] as u32)
}

fn read_smc_f32(conn: IoConnectT, key_str: &str) -> Option<f32> {
    if conn == 0 {
        return None;
    }
    let key = fourcc(key_str);
    let mut input = SmcKeyData {
        key,
        data8: 9, // kSMCGetKeyInfo
        ..Default::default()
    };
    let mut output = SmcKeyData::default();
    let mut out_size = std::mem::size_of::<SmcKeyData>();
    let kr = unsafe {
        IOConnectCallStructMethod(
            conn,
            2,
            &input as *const _ as *const c_void,
            std::mem::size_of::<SmcKeyData>(),
            &mut output as *mut _ as *mut c_void,
            &mut out_size,
        )
    };
    if kr != KERN_SUCCESS || output.key_info.data_size == 0 {
        return None;
    }

    let dsize = output.key_info.data_size;
    let dtype = output.key_info.data_type;

    input = SmcKeyData {
        key,
        key_info: SmcKeyInfo {
            data_size: dsize,
            data_type: 0,
            data_attributes: 0,
        },
        data8: 5, // kSMCReadKey
        ..Default::default()
    };
    output = SmcKeyData::default();
    out_size = std::mem::size_of::<SmcKeyData>();
    let kr2 = unsafe {
        IOConnectCallStructMethod(
            conn,
            2,
            &input as *const _ as *const c_void,
            std::mem::size_of::<SmcKeyData>(),
            &mut output as *mut _ as *mut c_void,
            &mut out_size,
        )
    };
    if kr2 != KERN_SUCCESS {
        return None;
    }

    let tbytes = [
        ((dtype >> 24) & 0xff) as u8,
        ((dtype >> 16) & 0xff) as u8,
        ((dtype >> 8) & 0xff) as u8,
        (dtype & 0xff) as u8,
    ];
    let tstr = std::str::from_utf8(&tbytes).unwrap_or("");
    match tstr {
        "flt " => Some(f32::from_le_bytes([
            output.bytes[0],
            output.bytes[1],
            output.bytes[2],
            output.bytes[3],
        ])),
        "ui8 " => Some(output.bytes[0] as f32),
        "ui16" => Some(u16::from_be_bytes([output.bytes[0], output.bytes[1]]) as f32),
        "fpe2" => Some(u16::from_be_bytes([output.bytes[0], output.bytes[1]]) as f32 / 4.0),
        _ => None,
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum HidSensorKind {
    Die,
    Battery,
    Other,
}

struct CachedHidThermal {
    client: *const c_void,
    sensors: Vec<(*const c_void, HidSensorKind)>,
}

// Accessed exclusively on the single `hardware-sampler` thread.
unsafe impl Send for CachedHidThermal {}

impl CachedHidThermal {
    fn new() -> Option<Self> {
        unsafe {
            let client = IOHIDEventSystemClientCreate(kCFAllocatorDefault);
            if client.is_null() {
                return None;
            }

            let k_page = CFString::new("PrimaryUsagePage");
            let k_usage = CFString::new("PrimaryUsage");
            let v_page = CFNumber::from(0xff00i32);
            let v_usage = CFNumber::from(5i32);
            let match_dict = CFDictionary::from_CFType_pairs(&[
                (k_page.as_CFType(), v_page.as_CFType()),
                (k_usage.as_CFType(), v_usage.as_CFType()),
            ]);

            IOHIDEventSystemClientSetMatching(client, match_dict.as_concrete_TypeRef());
            let services_ref = IOHIDEventSystemClientCopyServices(client);
            let mut sensors = Vec::new();
            if !services_ref.is_null() {
                let services: CFArray<*const c_void> = CFArray::wrap_under_create_rule(services_ref);
                let prop_key = CFString::new("Product");

                for i in 0..services.len() {
                    let svc = *services.get(i).unwrap();
                    let mut prod_name = String::new();
                    let prop_ref =
                        IOHIDServiceClientCopyProperty(svc, prop_key.as_concrete_TypeRef());
                    if !prop_ref.is_null() {
                        let cf_val = CFType::wrap_under_create_rule(prop_ref);
                        if let Some(s) = cf_val.downcast::<CFString>() {
                            prod_name = s.to_string();
                        }
                    }

                    let kind = if prod_name.contains("gas gauge battery") {
                        HidSensorKind::Battery
                    } else if prod_name.contains("PMU tdie")
                        || prod_name.contains("pACC")
                        || prod_name.contains("eACC")
                    {
                        HidSensorKind::Die
                    } else {
                        HidSensorKind::Other
                    };

                    core_foundation_sys::base::CFRetain(svc as CFTypeRef);
                    sensors.push((svc, kind));
                }
            }

            // If we have die sensors, drop unrelated sensors so each tick reads ~10 instead of 50+
            if sensors.iter().any(|(_, k)| *k == HidSensorKind::Die) {
                let mut kept = Vec::new();
                for (svc, kind) in sensors {
                    if kind == HidSensorKind::Other {
                        CFRelease(svc as CFTypeRef);
                    } else {
                        kept.push((svc, kind));
                    }
                }
                sensors = kept;
            }

            Some(Self { client, sensors })
        }
    }

    fn read(&self) -> (f32, f32, Option<f32>) {
        let mut die_sum = 0.0f64;
        let mut die_cnt = 0usize;
        let mut die_max = 0.0f64;
        let mut all_sum = 0.0f64;
        let mut all_cnt = 0usize;
        let mut batt_temp: Option<f32> = None;

        unsafe {
            for &(svc, kind) in &self.sensors {
                let ev = IOHIDServiceClientCopyEvent(svc, 15, 0, 0);
                if ev.is_null() {
                    continue;
                }
                let temp = IOHIDEventGetFloatValue(ev, 15 << 16);
                CFRelease(ev);

                if !(10.0..130.0).contains(&temp) {
                    continue;
                }

                match kind {
                    HidSensorKind::Battery => batt_temp = Some(temp as f32),
                    HidSensorKind::Die => {
                        die_sum += temp;
                        die_cnt += 1;
                        if temp > die_max {
                            die_max = temp;
                        }
                    }
                    HidSensorKind::Other => {}
                }
                all_sum += temp;
                all_cnt += 1;
            }
        }

        if die_cnt > 0 {
            ((die_sum / die_cnt as f64) as f32, die_max as f32, batt_temp)
        } else if all_cnt > 0 {
            let avg = (all_sum / all_cnt as f64) as f32;
            (avg, avg, batt_temp)
        } else {
            (0.0, 0.0, batt_temp)
        }
    }
}

impl Drop for CachedHidThermal {
    fn drop(&mut self) {
        unsafe {
            for (svc, _) in self.sensors.drain(..) {
                CFRelease(svc as CFTypeRef);
            }
            if !self.client.is_null() {
                CFRelease(self.client as CFTypeRef);
                self.client = std::ptr::null();
            }
        }
    }
}

fn dict_get_i64(dict: &CFDictionary<CFString, CFType>, key: &str) -> Option<i64> {
    let k = CFString::new(key);
    dict.find(&k)?.downcast::<CFNumber>()?.to_i64()
}

fn dict_get_bool(dict: &CFDictionary<CFString, CFType>, key: &str) -> Option<bool> {
    let k = CFString::new(key);
    let val = dict.find(&k)?;
    if let Some(b) = val.downcast::<CFBoolean>() {
        return Some(bool::from(b));
    }
    val.downcast::<CFNumber>()
        .and_then(|n| n.to_i64())
        .map(|v| v != 0)
}

fn dict_get_str(dict: &CFDictionary<CFString, CFType>, key: &str) -> Option<String> {
    let k = CFString::new(key);
    Some(dict.find(&k)?.downcast::<CFString>()?.to_string())
}

#[derive(Default, Clone)]
struct BatterySnapshot {
    has_battery: bool,
    charge_percent: u32,
    is_charging: bool,
    external_connected: bool,
    cycle_count: u32,
    fallback_health_percent: Option<u32>,
    adapter_watts: Option<u32>,
    adapter_name: Option<String>,
}

fn read_smart_battery() -> BatterySnapshot {
    let Ok(class_name) = CString::new("AppleSmartBattery") else {
        return BatterySnapshot::default();
    };
    unsafe {
        let matching = IOServiceMatching(class_name.as_ptr());
        if matching.is_null() {
            return BatterySnapshot::default();
        }
        let service = IOServiceGetMatchingService(K_IO_MAIN_PORT_DEFAULT, matching);
        if service == 0 {
            return BatterySnapshot::default();
        }
        let mut props_ref: CFMutableDictionaryRef = std::ptr::null_mut();
        let kr = IORegistryEntryCreateCFProperties(service, &mut props_ref, kCFAllocatorDefault, 0);
        IOObjectRelease(service);
        if kr != KERN_SUCCESS || props_ref.is_null() {
            return BatterySnapshot::default();
        }

        let dict: CFDictionary<CFString, CFType> =
            CFDictionary::wrap_under_create_rule(props_ref as _);

        let charge_percent = dict_get_i64(&dict, "CurrentCapacity")
            .unwrap_or(0)
            .clamp(0, 100) as u32;
        let is_charging = dict_get_bool(&dict, "IsCharging").unwrap_or(false);
        let external_connected = dict_get_bool(&dict, "ExternalConnected").unwrap_or(false);
        let cycle_count = dict_get_i64(&dict, "CycleCount").unwrap_or(0).max(0) as u32;

        let mut adapter_watts = None;
        let mut adapter_name = None;
        let ad_key = CFString::new("AdapterDetails");
        if let Some(ad_any) = dict.find(&ad_key) {
            if let Some(untyped) = ad_any.downcast::<CFDictionary>() {
                let ad_dict: CFDictionary<CFString, CFType> =
                    CFDictionary::wrap_under_get_rule(untyped.as_concrete_TypeRef());
                adapter_watts = dict_get_i64(&ad_dict, "Watts").map(|v| v.max(0) as u32);
                adapter_name = dict_get_str(&ad_dict, "Name");
            }
        }

        let mut fallback_health_percent = None;
        let bd_key = CFString::new("BatteryData");
        if let Some(bd_any) = dict.find(&bd_key) {
            if let Some(untyped) = bd_any.downcast::<CFDictionary>() {
                let bd_dict: CFDictionary<CFString, CFType> =
                    CFDictionary::wrap_under_get_rule(untyped.as_concrete_TypeRef());
                let design = dict_get_i64(&bd_dict, "DesignCapacity").unwrap_or(0);
                let nom = dict_get_i64(&bd_dict, "NominalChargeCapacity")
                    .or_else(|| dict_get_i64(&bd_dict, "AppleRawMaxCapacity"))
                    .unwrap_or(0);
                if design > 0 && nom > 0 {
                    fallback_health_percent =
                        Some(((nom as f64 / design as f64) * 100.0).round().clamp(1.0, 100.0) as u32);
                }
            }
        }

        BatterySnapshot {
            has_battery: true,
            charge_percent,
            is_charging,
            external_connected,
            cycle_count,
            fallback_health_percent,
            adapter_watts,
            adapter_name,
        }
    }
}

fn fetch_sp_battery_health() -> (Option<u32>, String) {
    let out = std::process::Command::new("/usr/sbin/system_profiler")
        .args(["SPPowerDataType", "-json"])
        .output();
    let Ok(out) = out else {
        return (None, "Normal".to_string());
    };
    if !out.status.success() {
        return (None, "Normal".to_string());
    }
    let Ok(root) = serde_json::from_slice::<serde_json::Value>(&out.stdout) else {
        return (None, "Normal".to_string());
    };
    if let Some(arr) = root.get("SPPowerDataType").and_then(|v| v.as_array()) {
        for entry in arr {
            if let Some(health) = entry.get("sppower_battery_health_info") {
                let cap = health
                    .get("sppower_battery_health_maximum_capacity")
                    .and_then(|v| v.as_str())
                    .and_then(|s| s.trim_end_matches('%').trim().parse::<u32>().ok());
                let cond = health
                    .get("sppower_battery_health")
                    .and_then(|v| v.as_str())
                    .unwrap_or("Normal")
                    .to_string();
                return (cap, cond);
            }
        }
    }
    (None, "Normal".to_string())
}

pub struct ThermalPowerCollector {
    smc_conn: IoConnectT,
    fan_limits: Vec<(f32, f32)>,
    hid_thermal: Option<CachedHidThermal>,
    last_temps: (f32, f32, Option<f32>),
    tick_count: u64,
    cached_battery: BatterySnapshot,
    cached_sp_health: (Option<u32>, String),
}

impl ThermalPowerCollector {
    pub fn new() -> Self {
        let mut smc_conn: IoConnectT = 0;
        if let Ok(cname) = CString::new("AppleSMC") {
            unsafe {
                let matching = IOServiceMatching(cname.as_ptr());
                if !matching.is_null() {
                    let svc = IOServiceGetMatchingService(K_IO_MAIN_PORT_DEFAULT, matching);
                    if svc != 0 {
                        let _ = IOServiceOpen(svc, mach_task_self(), 0, &mut smc_conn);
                        IOObjectRelease(svc);
                    }
                }
            }
        }
        let fan_count = read_smc_f32(smc_conn, "FNum")
            .map(|v| v.round().clamp(0.0, 4.0) as usize)
            .unwrap_or(0);
        let mut fan_limits = Vec::with_capacity(fan_count);
        for i in 0..fan_count {
            let min_rpm = read_smc_f32(smc_conn, &format!("F{i}Mn")).unwrap_or(0.0).max(0.0);
            let max_rpm = read_smc_f32(smc_conn, &format!("F{i}Mx")).unwrap_or(6500.0).max(1000.0);
            fan_limits.push((min_rpm, max_rpm));
        }
        let hid_thermal = CachedHidThermal::new();
        let cached_battery = read_smart_battery();
        let cached_sp_health = if cached_battery.has_battery {
            fetch_sp_battery_health()
        } else {
            (None, "Normal".to_string())
        };

        Self {
            smc_conn,
            fan_limits,
            hid_thermal,
            last_temps: (0.0, 0.0, None),
            tick_count: 0,
            cached_battery,
            cached_sp_health,
        }
    }

    pub fn collect(&mut self) -> ThermalPowerMetrics {
        if self.tick_count % 2 == 0 {
            if let Some(ref hid) = self.hid_thermal {
                self.last_temps = hid.read();
            }
        }
        let (soc_avg, soc_max, battery_temp_c) = self.last_temps;

        let mut fans = Vec::with_capacity(self.fan_limits.len());
        for (i, &(min_rpm, max_rpm)) in self.fan_limits.iter().enumerate() {
            let rpm = read_smc_f32(self.smc_conn, &format!("F{i}Ac")).unwrap_or(0.0);
            fans.push(FanInfo {
                id: i + 1,
                rpm: rpm.max(0.0),
                min_rpm,
                max_rpm,
            });
        }

        let system_power_watts = read_smc_f32(self.smc_conn, "PSTR").unwrap_or(0.0).max(0.0);
        let adapter_input_watts = read_smc_f32(self.smc_conn, "PDTR").unwrap_or(0.0).max(0.0);

        if self.tick_count > 0 && self.tick_count % 10 == 0 {
            self.cached_battery = read_smart_battery();
        }
        if self.tick_count > 0 && self.tick_count % 300 == 0 && self.cached_battery.has_battery {
            self.cached_sp_health = fetch_sp_battery_health();
        }
        self.tick_count += 1;

        let health_percent = self
            .cached_sp_health
            .0
            .or(self.cached_battery.fallback_health_percent);

        ThermalPowerMetrics {
            soc_temp_avg_c: soc_avg,
            soc_temp_max_c: soc_max,
            battery_temp_c,
            fans,
            system_power_watts,
            adapter_input_watts,
            has_battery: self.cached_battery.has_battery,
            charge_percent: self.cached_battery.charge_percent,
            is_charging: self.cached_battery.is_charging,
            external_connected: self.cached_battery.external_connected,
            cycle_count: self.cached_battery.cycle_count,
            health_percent,
            battery_condition: self.cached_sp_health.1.clone(),
            adapter_watts: self.cached_battery.adapter_watts,
            adapter_name: self.cached_battery.adapter_name.clone(),
        }
    }
}

impl Drop for ThermalPowerCollector {
    fn drop(&mut self) {
        if self.smc_conn != 0 {
            unsafe {
                IOServiceClose(self.smc_conn);
            }
        }
    }
}
