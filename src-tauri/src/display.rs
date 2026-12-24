use core_foundation::base::{CFRelease, CFTypeRef, TCFType};
use core_foundation::dictionary::{
    CFDictionaryCreate, CFDictionaryGetValue, CFDictionaryRef, CFMutableDictionaryRef,
    kCFTypeDictionaryKeyCallBacks, kCFTypeDictionaryValueCallBacks,
};
use core_foundation::string::{CFString, CFStringRef};
use core_foundation::url::CFURL;
use core_foundation_sys::base::kCFAllocatorDefault;
use core_foundation_sys::uuid::{CFUUIDCreateString, CFUUIDRef};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use std::ffi::{c_char, c_void, CString};
use std::path::PathBuf;
use std::process::Command;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, Manager, State};

const POLL_INTERVAL: Duration = Duration::from_secs(2);
const SYNC_POLL_INTERVAL: Duration = Duration::from_millis(500);
const CACHE_TTL: Duration = Duration::from_secs(2);

const VCP_BRIGHTNESS: u8 = 0x10;
const VCP_CONTRAST: u8 = 0x12;
const VCP_COLOR_PRESET: u8 = 0x14;
const VCP_RED_GAIN: u8 = 0x16;
const VCP_GREEN_GAIN: u8 = 0x18;
const VCP_BLUE_GAIN: u8 = 0x1A;
const VCP_VOLUME: u8 = 0x62;

type CGDirectDisplayID = u32;
type CGError = i32;
type IOReturn = i32;
type IOIteratorT = u32;
type IOObjectT = u32;
type IOServiceT = u32;
type IORegistryEntryT = u32;

const KERN_SUCCESS: IOReturn = 0;
const K_CG_ERROR_SUCCESS: CGError = 0;

#[link(name = "CoreGraphics", kind = "framework")]
extern "C" {
    fn CGGetOnlineDisplayList(
        max_displays: u32,
        online_displays: *mut CGDirectDisplayID,
        display_count: *mut u32,
    ) -> CGError;
    fn CGDisplayIsBuiltin(display: CGDirectDisplayID) -> u32;
    fn CGDisplayIsMain(display: CGDirectDisplayID) -> u32;
    fn CGDisplayPixelsWide(display: CGDirectDisplayID) -> usize;
    fn CGDisplayPixelsHigh(display: CGDirectDisplayID) -> usize;
    fn CGDisplayVendorNumber(display: CGDirectDisplayID) -> u32;
    fn CGDisplayModelNumber(display: CGDirectDisplayID) -> u32;
    fn CGDisplayCreateUUIDFromDisplayID(display: CGDirectDisplayID) -> CFUUIDRef;
    fn CGSetDisplayTransferByTable(
        display: CGDirectDisplayID,
        table_size: u32,
        red_table: *const f32,
        green_table: *const f32,
        blue_table: *const f32,
    ) -> CGError;
    fn CGDisplayRestoreColorSyncSettings();
    fn CGDisplayCopyDisplayMode(display: CGDirectDisplayID) -> *mut c_void;
    fn CGDisplayModeGetPixelWidth(mode: *mut c_void) -> usize;
    fn CGDisplayModeGetPixelHeight(mode: *mut c_void) -> usize;
    fn CGDisplayModeGetRefreshRate(mode: *mut c_void) -> f64;
    fn CGDisplayModeRelease(mode: *mut c_void);
}

#[link(name = "IOKit", kind = "framework")]
extern "C" {
    fn IOServiceMatching(name: *const c_char) -> CFMutableDictionaryRef;
    fn IOServiceGetMatchingServices(
        main_port: u32,
        matching: CFMutableDictionaryRef,
        existing: *mut IOIteratorT,
    ) -> IOReturn;
    fn IOIteratorNext(iterator: IOIteratorT) -> IOObjectT;
    fn IOObjectRelease(object: IOObjectT) -> IOReturn;
    fn IORegistryEntryCreateCFProperty(
        entry: IORegistryEntryT,
        key: CFStringRef,
        allocator: *const c_void,
        options: u32,
    ) -> CFTypeRef;

    #[cfg(target_arch = "aarch64")]
    fn IOAVServiceCreateWithService(allocator: *const c_void, service: IOServiceT) -> CFTypeRef;
    #[cfg(target_arch = "aarch64")]
    fn IOAVServiceWriteI2C(
        service: CFTypeRef,
        chip_address: u32,
        data_address: u32,
        input_buffer: *const u8,
        input_buffer_size: u32,
    ) -> IOReturn;
    #[cfg(target_arch = "aarch64")]
    fn IOAVServiceReadI2C(
        service: CFTypeRef,
        chip_address: u32,
        offset: u32,
        output_buffer: *mut u8,
        output_buffer_size: u32,
    ) -> IOReturn;
}

#[link(name = "ColorSync", kind = "framework")]
extern "C" {
    static kColorSyncDisplayDeviceClass: CFStringRef;
    static kColorSyncDeviceDefaultProfileID: CFStringRef;
    fn ColorSyncDeviceCopyDeviceInfo(
        device_class: CFStringRef,
        device_id: CFUUIDRef,
    ) -> CFDictionaryRef;
    fn ColorSyncDeviceSetCustomProfiles(
        device_class: CFStringRef,
        device_id: CFUUIDRef,
        profile_info: CFDictionaryRef,
    ) -> bool;
}

#[link(name = "CoreFoundation", kind = "framework")]
extern "C" {
    static kCFNull: CFTypeRef;
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct DisplayColorProfile {
    pub id: String,
    pub name: String,
    pub path: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct DisplayGammaAdjust {
    pub warmth: i32,
    pub gamma: f32,
    pub software_brightness: u8,
}

impl Default for DisplayGammaAdjust {
    fn default() -> Self {
        Self {
            warmth: 0,
            gamma: 2.2,
            software_brightness: 100,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct BuiltinDisplayInfo {
    pub display_id: u32,
    pub name: String,
    pub width: u32,
    pub height: u32,
    pub pixel_width: u32,
    pub pixel_height: u32,
    pub refresh_rate: Option<f64>,
    pub brightness_percent: Option<u8>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ExternalDisplay {
    pub display_id: u32,
    pub uuid: String,
    pub name: String,
    pub vendor_id: Option<String>,
    pub product_id: Option<String>,
    pub year: Option<u32>,
    pub week: Option<u32>,
    pub width: u32,
    pub height: u32,
    pub pixel_width: u32,
    pub pixel_height: u32,
    pub refresh_rate: Option<f64>,
    pub is_hidpi: bool,
    pub is_main: bool,
    pub ddc_supported: bool,
    pub brightness: Option<u16>,
    pub brightness_max: u16,
    pub contrast: Option<u16>,
    pub contrast_max: u16,
    pub volume: Option<u16>,
    pub volume_max: u16,
    pub red_gain: Option<u16>,
    pub green_gain: Option<u16>,
    pub blue_gain: Option<u16>,
    pub gain_max: u16,
    pub color_preset: Option<u16>,
    pub active_profile_id: String,
    pub active_profile_name: String,
    pub available_profiles: Vec<DisplayColorProfile>,
    pub gamma_adjust: DisplayGammaAdjust,
    pub active_preset: String,
    pub sync_with_builtin: bool,
    pub sync_offset: i32,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq)]
pub struct DisplaySnapshot {
    pub connected: bool,
    pub builtin: Option<BuiltinDisplayInfo>,
    pub externals: Vec<ExternalDisplay>,
    pub updated_at_ms: u64,
}

impl DisplaySnapshot {
    fn fingerprint_eq(&self, other: &Self) -> bool {
        self.connected == other.connected
            && self.builtin == other.builtin
            && self.externals == other.externals
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
struct StoredDisplayPref {
    pub active_preset: Option<String>,
    pub gamma_adjust: Option<DisplayGammaAdjust>,
    pub sync_with_builtin: bool,
    pub sync_offset: i32,
    pub original_brightness: Option<u16>,
    pub original_contrast: Option<u16>,
    pub original_red_gain: Option<u16>,
    pub original_green_gain: Option<u16>,
    pub original_blue_gain: Option<u16>,
}

pub struct DisplayState {
    cache: Mutex<Option<(Instant, DisplaySnapshot)>>,
    ddc_lock: Mutex<()>,
    prefs: Mutex<HashMap<String, StoredDisplayPref>>,
    prefs_path: Option<PathBuf>,
}

impl DisplayState {
    pub fn new(app_data_dir: Option<PathBuf>) -> Self {
        let prefs_path = app_data_dir.map(|dir| dir.join("display_prefs.json"));
        let prefs = prefs_path
            .as_ref()
            .and_then(|p| std::fs::read_to_string(p).ok())
            .and_then(|s| serde_json::from_str::<HashMap<String, StoredDisplayPref>>(&s).ok())
            .unwrap_or_default();

        Self {
            cache: Mutex::new(None),
            ddc_lock: Mutex::new(()),
            prefs: Mutex::new(prefs),
            prefs_path,
        }
    }

    pub fn cached_if_fresh(&self) -> Option<DisplaySnapshot> {
        self.cache.lock().ok().and_then(|g| {
            g.as_ref()
                .filter(|(ts, _)| ts.elapsed() < CACHE_TTL)
                .map(|(_, s)| s.clone())
        })
    }

    fn store(&self, snap: DisplaySnapshot) {
        if let Ok(mut g) = self.cache.lock() {
            *g = Some((Instant::now(), snap));
        }
    }

    fn latest_cached(&self) -> Option<DisplaySnapshot> {
        self.cache
            .lock()
            .ok()
            .and_then(|g| g.as_ref().map(|(_, s)| s.clone()))
    }

    fn save_prefs(&self) {
        let Some(path) = &self.prefs_path else {
            return;
        };
        let Ok(guard) = self.prefs.lock() else {
            return;
        };
        if let Some(parent) = path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        if let Ok(json) = serde_json::to_string_pretty(&*guard) {
            let _ = std::fs::write(path, json);
        }
    }

    fn get_pref(&self, uuid: &str) -> StoredDisplayPref {
        self.prefs
            .lock()
            .ok()
            .and_then(|g| g.get(uuid).cloned())
            .unwrap_or_default()
    }

    fn update_pref(&self, uuid: &str, f: impl FnOnce(&mut StoredDisplayPref)) {
        if let Ok(mut guard) = self.prefs.lock() {
            let entry = guard.entry(uuid.to_string()).or_default();
            f(entry);
        }
        self.save_prefs();
    }
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn get_builtin_brightness(display_id: CGDirectDisplayID) -> Option<u8> {
    type GetBrightnessFn = unsafe extern "C" fn(CGDirectDisplayID, *mut f32) -> i32;
    let lib_path =
        CString::new("/System/Library/PrivateFrameworks/DisplayServices.framework/DisplayServices")
            .ok()?;
    let sym_name = CString::new("DisplayServicesGetBrightness").ok()?;
    unsafe {
        let handle = libc::dlopen(lib_path.as_ptr(), libc::RTLD_LAZY);
        if handle.is_null() {
            return None;
        }
        let sym = libc::dlsym(handle, sym_name.as_ptr());
        if sym.is_null() {
            return None;
        }
        let func: GetBrightnessFn = std::mem::transmute(sym);
        let mut val: f32 = -1.0;
        let rc = func(display_id, &mut val);
        if rc == 0 && (0.0..=1.0).contains(&val) {
            Some((val * 100.0).round() as u8)
        } else {
            None
        }
    }
}

fn set_builtin_brightness(display_id: CGDirectDisplayID, percent: u8) -> Result<u8, String> {
    type SetBrightnessFn = unsafe extern "C" fn(CGDirectDisplayID, f32) -> i32;
    let clamped = percent.min(100);
    let lib_path =
        CString::new("/System/Library/PrivateFrameworks/DisplayServices.framework/DisplayServices")
            .map_err(|e| e.to_string())?;
    let sym_name = CString::new("DisplayServicesSetBrightness").map_err(|e| e.to_string())?;
    unsafe {
        let handle = libc::dlopen(lib_path.as_ptr(), libc::RTLD_LAZY);
        if handle.is_null() {
            return Err("无法加载 DisplayServices 框架".into());
        }
        let sym = libc::dlsym(handle, sym_name.as_ptr());
        if sym.is_null() {
            return Err("未找到 DisplayServicesSetBrightness 符号".into());
        }
        let func: SetBrightnessFn = std::mem::transmute(sym);
        let rc = func(display_id, (clamped as f32) / 100.0);
        if rc == 0 {
            Ok(clamped)
        } else {
            Err(format!("设置 Mac 内置屏幕亮度失败 (err {})", rc))
        }
    }
}

fn display_uuid_string(display_id: CGDirectDisplayID) -> Option<String> {
    unsafe {
        let uuid = CGDisplayCreateUUIDFromDisplayID(display_id);
        if uuid.is_null() {
            return None;
        }
        let cf_str = CFUUIDCreateString(kCFAllocatorDefault, uuid);
        CFRelease(uuid as CFTypeRef);
        if cf_str.is_null() {
            return None;
        }
        let s = CFString::wrap_under_create_rule(cf_str).to_string();
        Some(s)
    }
}

fn online_display_ids() -> Vec<CGDirectDisplayID> {
    let mut ids = [0u32; 16];
    let mut count: u32 = 0;
    let rc = unsafe { CGGetOnlineDisplayList(ids.len() as u32, ids.as_mut_ptr(), &mut count) };
    if rc != K_CG_ERROR_SUCCESS {
        return Vec::new();
    }
    ids[..count.min(ids.len() as u32) as usize].to_vec()
}

fn display_mode_metrics(display_id: CGDirectDisplayID) -> (u32, u32, Option<f64>) {
    unsafe {
        let mode = CGDisplayCopyDisplayMode(display_id);
        if mode.is_null() {
            return (
                CGDisplayPixelsWide(display_id) as u32,
                CGDisplayPixelsHigh(display_id) as u32,
                None,
            );
        }
        let pw = CGDisplayModeGetPixelWidth(mode) as u32;
        let ph = CGDisplayModeGetPixelHeight(mode) as u32;
        let hz = CGDisplayModeGetRefreshRate(mode);
        CGDisplayModeRelease(mode);
        let refresh = if hz > 0.0 {
            Some((hz * 100.0).round() / 100.0)
        } else {
            None
        };
        (pw, ph, refresh)
    }
}

#[derive(Debug, Clone, Default)]
struct ProfilerDisplayMeta {
    name: String,
    vendor_id: Option<String>,
    product_id: Option<String>,
    year: Option<u32>,
    week: Option<u32>,
    refresh_rate: Option<f64>,
}

fn parse_refresh_from_resolution(res: &str) -> Option<f64> {
    let at_pos = res.find('@')?;
    let tail = res[at_pos + 1..].trim();
    let num_str: String = tail
        .chars()
        .take_while(|c| c.is_ascii_digit() || *c == '.')
        .collect();
    num_str.parse::<f64>().ok()
}

fn fetch_profiler_display_meta() -> HashMap<u32, ProfilerDisplayMeta> {
    let mut map = HashMap::new();
    let Ok(out) = Command::new("/usr/sbin/system_profiler")
        .args(["SPDisplaysDataType", "-json"])
        .output()
    else {
        return map;
    };
    if !out.status.success() {
        return map;
    }
    let Ok(root) = serde_json::from_slice::<Value>(&out.stdout) else {
        return map;
    };
    let Some(gpus) = root.get("SPDisplaysDataType").and_then(Value::as_array) else {
        return map;
    };
    for gpu in gpus {
        let Some(ndrvs) = gpu.get("spdisplays_ndrvs").and_then(Value::as_array) else {
            continue;
        };
        for drv in ndrvs {
            let Some(obj) = drv.as_object() else {
                continue;
            };
            let Some(id_str) = obj.get("_spdisplays_displayID").and_then(Value::as_str) else {
                continue;
            };
            let Ok(id) = id_str.trim().parse::<u32>() else {
                continue;
            };
            let name = obj
                .get("_name")
                .and_then(Value::as_str)
                .unwrap_or("External Display")
                .trim()
                .to_string();
            let vendor_id = obj
                .get("_spdisplays_display-vendor-id")
                .and_then(Value::as_str)
                .map(|s| format!("0x{}", s.trim().to_ascii_uppercase()));
            let product_id = obj
                .get("_spdisplays_display-product-id")
                .and_then(Value::as_str)
                .map(|s| format!("0x{}", s.trim().to_ascii_uppercase()));
            let year = obj
                .get("_spdisplays_display-year")
                .and_then(Value::as_str)
                .and_then(|s| s.trim().parse::<u32>().ok())
                .filter(|&y| y > 0);
            let week = obj
                .get("_spdisplays_display-week")
                .and_then(Value::as_str)
                .and_then(|s| s.trim().parse::<u32>().ok())
                .filter(|&w| w > 0);
            let refresh_rate = obj
                .get("_spdisplays_resolution")
                .or_else(|| obj.get("spdisplays_resolution"))
                .and_then(Value::as_str)
                .and_then(parse_refresh_from_resolution);

            map.insert(
                id,
                ProfilerDisplayMeta {
                    name,
                    vendor_id,
                    product_id,
                    year,
                    week,
                    refresh_rate,
                },
            );
        }
    }
    map
}

fn available_color_profiles() -> Vec<DisplayColorProfile> {
    let mut profiles = vec![DisplayColorProfile {
        id: "factory".into(),
        name: "显示器出厂默认".into(),
        path: None,
    }];

    let candidates = [
        (
            "display_p3",
            "Display P3 (Apple 广色域)",
            "/System/Library/ColorSync/Profiles/Display P3.icc",
        ),
        (
            "srgb",
            "sRGB IEC61966-2.1",
            "/System/Library/ColorSync/Profiles/sRGB Profile.icc",
        ),
        (
            "generic_rgb",
            "Generic RGB",
            "/System/Library/ColorSync/Profiles/Generic RGB Profile.icc",
        ),
        (
            "adobe_rgb",
            "Adobe RGB (1998)",
            "/System/Library/ColorSync/Profiles/AdobeRGB1998.icc",
        ),
        (
            "itu_709",
            "Rec.709 (ITU-709)",
            "/System/Library/ColorSync/Profiles/ITU-709.icc",
        ),
    ];

    for (id, name, path) in candidates {
        if std::path::Path::new(path).exists() {
            profiles.push(DisplayColorProfile {
                id: id.into(),
                name: name.into(),
                path: Some(path.into()),
            });
        }
    }

    profiles
}

fn current_custom_profile_path(display_id: CGDirectDisplayID) -> Option<String> {
    unsafe {
        let uuid = CGDisplayCreateUUIDFromDisplayID(display_id);
        if uuid.is_null() {
            return None;
        }
        let info = ColorSyncDeviceCopyDeviceInfo(kColorSyncDisplayDeviceClass, uuid);
        CFRelease(uuid as CFTypeRef);
        if info.is_null() {
            return None;
        }

        let custom_key = CFString::new("CustomProfiles");
        let custom_val = CFDictionaryGetValue(info, custom_key.as_concrete_TypeRef() as *const _);
        let result = if !custom_val.is_null() {
            let custom_dict = custom_val as CFDictionaryRef;
            // Try kColorSyncDeviceDefaultProfileID ("1" or default key) or FactoryProfiles default key
            let default_id_key = CFString::new("DeviceDefaultProfileID");
            let factory_key = CFString::new("FactoryProfiles");
            let mut profile_url_ref: CFTypeRef = std::ptr::null();

            let factory_val =
                CFDictionaryGetValue(info, factory_key.as_concrete_TypeRef() as *const _);
            if !factory_val.is_null() {
                let default_id = CFDictionaryGetValue(
                    factory_val as CFDictionaryRef,
                    default_id_key.as_concrete_TypeRef() as *const _,
                );
                if !default_id.is_null() {
                    profile_url_ref = CFDictionaryGetValue(custom_dict, default_id);
                }
            }
            if profile_url_ref.is_null() {
                profile_url_ref = CFDictionaryGetValue(
                    custom_dict,
                    kColorSyncDeviceDefaultProfileID as *const _,
                );
            }
            if !profile_url_ref.is_null() {
                let url = CFURL::wrap_under_get_rule(profile_url_ref as *const _);
                url.to_path().map(|p| p.to_string_lossy().to_string())
            } else {
                None
            }
        } else {
            None
        };

        CFRelease(info as CFTypeRef);
        result
    }
}

fn set_display_icc_profile(display_id: CGDirectDisplayID, profile_path: Option<&str>) -> Result<(), String> {
    unsafe {
        let uuid = CGDisplayCreateUUIDFromDisplayID(display_id);
        if uuid.is_null() {
            return Err("无法获取显示器 UUID".into());
        }

        let keys = [kColorSyncDeviceDefaultProfileID as *const c_void];
        let mut owned_url: Option<CFURL> = None;
        let value_ptr: *const c_void = if let Some(path) = profile_path {
            let url = CFURL::from_path(std::path::Path::new(path), false)
                .ok_or_else(|| "无效的色彩描述文件路径".to_string())?;
            let ptr = url.as_concrete_TypeRef() as *const c_void;
            owned_url = Some(url);
            ptr
        } else {
            kCFNull
        };

        let values = [value_ptr];
        let dict = CFDictionaryCreate(
            kCFAllocatorDefault,
            keys.as_ptr(),
            values.as_ptr(),
            1,
            &kCFTypeDictionaryKeyCallBacks,
            &kCFTypeDictionaryValueCallBacks,
        );
        let ok = if !dict.is_null() {
            let r = ColorSyncDeviceSetCustomProfiles(kColorSyncDisplayDeviceClass, uuid, dict);
            CFRelease(dict as CFTypeRef);
            r
        } else {
            false
        };
        drop(owned_url);
        CFRelease(uuid as CFTypeRef);

        if ok {
            Ok(())
        } else {
            Err("切换 ColorSync 色彩描述文件失败".into())
        }
    }
}

fn compute_gamma_tables(adjust: &DisplayGammaAdjust) -> ([f32; 256], [f32; 256], [f32; 256]) {
    let mut r_tbl = [0.0f32; 256];
    let mut g_tbl = [0.0f32; 256];
    let mut b_tbl = [0.0f32; 256];

    let warmth = (adjust.warmth.clamp(-50, 50) as f32) / 50.0;
    // Positive warmth = warmer (Mac True Tone / D65 feel), negative = cooler
    let (r_mult, g_mult, b_mult) = if warmth >= 0.0 {
        (1.0, 1.0 - warmth * 0.08, 1.0 - warmth * 0.24)
    } else {
        let cool = -warmth;
        (1.0 - cool * 0.18, 1.0 - cool * 0.05, 1.0)
    };

    let brightness_scale = (adjust.software_brightness.clamp(20, 100) as f32) / 100.0;
    // Relative gamma exponent: 2.2 is neutral (1.0)
    let gamma_exp = (adjust.gamma.clamp(1.6, 2.6)) / 2.2;

    for i in 0..256 {
        let x = (i as f32) / 255.0;
        let curved = x.powf(gamma_exp) * brightness_scale;
        r_tbl[i] = (curved * r_mult).clamp(0.0, 1.0);
        g_tbl[i] = (curved * g_mult).clamp(0.0, 1.0);
        b_tbl[i] = (curved * b_mult).clamp(0.0, 1.0);
    }

    (r_tbl, g_tbl, b_tbl)
}

fn apply_gamma_adjust_to_display(display_id: CGDirectDisplayID, adjust: &DisplayGammaAdjust) -> Result<(), String> {
    let is_neutral = adjust.warmth == 0
        && (adjust.gamma - 2.2).abs() < 0.01
        && adjust.software_brightness >= 100;

    let (r_tbl, g_tbl, b_tbl) = if is_neutral {
        compute_gamma_tables(&DisplayGammaAdjust::default())
    } else {
        compute_gamma_tables(adjust)
    };

    let rc = unsafe {
        CGSetDisplayTransferByTable(
            display_id,
            256,
            r_tbl.as_ptr(),
            g_tbl.as_ptr(),
            b_tbl.as_ptr(),
        )
    };
    if rc == K_CG_ERROR_SUCCESS {
        Ok(())
    } else {
        Err(format!("应用 Gamma 色彩表失败 (CGError {})", rc))
    }
}

#[cfg(target_arch = "aarch64")]
struct AvServiceHandle(CFTypeRef);

#[cfg(target_arch = "aarch64")]
impl Drop for AvServiceHandle {
    fn drop(&mut self) {
        if !self.0.is_null() {
            unsafe {
                CFRelease(self.0);
            }
        }
    }
}

#[cfg(target_arch = "aarch64")]
fn list_external_av_services() -> Vec<AvServiceHandle> {
    let mut handles = Vec::new();
    let Ok(class_name) = CString::new("DCPAVServiceProxy") else {
        return handles;
    };
    let loc_key = CFString::new("Location");
    unsafe {
        let matching = IOServiceMatching(class_name.as_ptr());
        if matching.is_null() {
            return handles;
        }
        let mut iter: IOIteratorT = 0;
        if IOServiceGetMatchingServices(0, matching, &mut iter) != KERN_SUCCESS {
            return handles;
        }
        loop {
            let svc = IOIteratorNext(iter);
            if svc == 0 {
                break;
            }
            let prop = IORegistryEntryCreateCFProperty(
                svc,
                loc_key.as_concrete_TypeRef(),
                kCFAllocatorDefault,
                0,
            );
            let is_external = if !prop.is_null() {
                let s = CFString::wrap_under_create_rule(prop as CFStringRef).to_string();
                s == "External"
            } else {
                false
            };
            if is_external {
                let av = IOAVServiceCreateWithService(kCFAllocatorDefault, svc);
                if !av.is_null() {
                    handles.push(AvServiceHandle(av));
                }
            }
            IOObjectRelease(svc);
        }
        IOObjectRelease(iter);
    }
    handles
}

#[cfg(target_arch = "aarch64")]
fn ddc_read_vcp(av: &AvServiceHandle, vcp: u8) -> Option<(u16, u16)> {
    let mut req: [u8; 4] = [0x82, 0x01, vcp, 0];
    req[3] = 0x6E ^ 0x51 ^ req[0] ^ req[1] ^ req[2];

    for _attempt in 0..2 {
        let w = unsafe { IOAVServiceWriteI2C(av.0, 0x37, 0x51, req.as_ptr(), req.len() as u32) };
        if w != KERN_SUCCESS {
            std::thread::sleep(Duration::from_millis(20));
            continue;
        }
        std::thread::sleep(Duration::from_millis(35));
        let mut resp = [0u8; 12];
        let r = unsafe { IOAVServiceReadI2C(av.0, 0x37, 0, resp.as_mut_ptr(), resp.len() as u32) };
        if r == KERN_SUCCESS && resp[2] == 0x02 && resp[3] == 0x00 && resp[4] == vcp {
            let max_val = ((resp[6] as u16) << 8) | (resp[7] as u16);
            let cur_val = ((resp[8] as u16) << 8) | (resp[9] as u16);
            return Some((cur_val, max_val.max(1)));
        }
        std::thread::sleep(Duration::from_millis(20));
    }
    None
}

#[cfg(target_arch = "aarch64")]
fn ddc_write_vcp(av: &AvServiceHandle, vcp: u8, value: u16) -> Result<(), String> {
    let hi = ((value >> 8) & 0xFF) as u8;
    let lo = (value & 0xFF) as u8;
    let mut req: [u8; 6] = [0x84, 0x03, vcp, hi, lo, 0];
    req[5] = 0x6E ^ 0x51 ^ req[0] ^ req[1] ^ req[2] ^ req[3] ^ req[4];

    for _attempt in 0..2 {
        let w = unsafe { IOAVServiceWriteI2C(av.0, 0x37, 0x51, req.as_ptr(), req.len() as u32) };
        if w == KERN_SUCCESS {
            std::thread::sleep(Duration::from_millis(12));
            return Ok(());
        }
        std::thread::sleep(Duration::from_millis(20));
    }
    Err(format!("DDC/CI 写入 VCP 0x{:02X} 失败", vcp))
}

#[cfg(not(target_arch = "aarch64"))]
struct AvServiceHandle;

#[cfg(not(target_arch = "aarch64"))]
fn list_external_av_services() -> Vec<AvServiceHandle> {
    Vec::new()
}

#[cfg(not(target_arch = "aarch64"))]
fn ddc_read_vcp(_av: &AvServiceHandle, _vcp: u8) -> Option<(u16, u16)> {
    None
}

#[cfg(not(target_arch = "aarch64"))]
fn ddc_write_vcp(_av: &AvServiceHandle, _vcp: u8, _value: u16) -> Result<(), String> {
    Err("当前架构暂不支持硬件 DDC/CI".into())
}

fn find_external_index(display_id: CGDirectDisplayID) -> Option<usize> {
    let external_ids: Vec<CGDirectDisplayID> = online_display_ids()
        .into_iter()
        .filter(|&id| unsafe { CGDisplayIsBuiltin(id) == 0 })
        .collect();
    external_ids.iter().position(|&id| id == display_id)
}

fn fetch_display_snapshot(state: &DisplayState, include_ddc: bool) -> DisplaySnapshot {
    let updated_at_ms = now_ms();
    let ids = online_display_ids();
    let meta_map = fetch_profiler_display_meta();
    let profiles = available_color_profiles();

    let mut builtin: Option<BuiltinDisplayInfo> = None;
    let mut external_ids = Vec::new();

    for id in ids {
        let is_builtin = unsafe { CGDisplayIsBuiltin(id) != 0 };
        if is_builtin {
            let width = unsafe { CGDisplayPixelsWide(id) as u32 };
            let height = unsafe { CGDisplayPixelsHigh(id) as u32 };
            let (pixel_width, pixel_height, mode_hz) = display_mode_metrics(id);
            let meta = meta_map.get(&id);
            builtin = Some(BuiltinDisplayInfo {
                display_id: id,
                name: meta
                    .map(|m| m.name.clone())
                    .unwrap_or_else(|| "Built-in Display".into()),
                width,
                height,
                pixel_width,
                pixel_height,
                refresh_rate: mode_hz.or_else(|| meta.and_then(|m| m.refresh_rate)),
                brightness_percent: get_builtin_brightness(id),
            });
        } else {
            external_ids.push(id);
        }
    }

    if external_ids.is_empty() {
        return DisplaySnapshot {
            connected: false,
            builtin,
            externals: Vec::new(),
            updated_at_ms,
        };
    }

    let _ddc_guard = state.ddc_lock.lock().ok();
    let av_services = if include_ddc {
        list_external_av_services()
    } else {
        Vec::new()
    };

    let mut externals = Vec::new();
    for (idx, id) in external_ids.into_iter().enumerate() {
        let width = unsafe { CGDisplayPixelsWide(id) as u32 };
        let height = unsafe { CGDisplayPixelsHigh(id) as u32 };
        let is_main = unsafe { CGDisplayIsMain(id) != 0 };
        let (pixel_width, pixel_height, mode_hz) = display_mode_metrics(id);
        let is_hidpi = pixel_width > width || pixel_height > height;

        let uuid = display_uuid_string(id).unwrap_or_else(|| format!("display-{}", id));
        let meta = meta_map.get(&id);
        let vendor_num = unsafe { CGDisplayVendorNumber(id) };
        let model_num = unsafe { CGDisplayModelNumber(id) };

        let name = meta
            .map(|m| m.name.clone())
            .unwrap_or_else(|| format!("External Display #{}", idx + 1));
        let vendor_id = meta
            .and_then(|m| m.vendor_id.clone())
            .or_else(|| (vendor_num != 0).then(|| format!("0x{:X}", vendor_num)));
        let product_id = meta
            .and_then(|m| m.product_id.clone())
            .or_else(|| (model_num != 0).then(|| format!("0x{:X}", model_num)));

        let mut ddc_supported = false;
        let mut brightness = None;
        let mut brightness_max = 100;
        let mut contrast = None;
        let mut contrast_max = 100;
        let mut volume = None;
        let mut volume_max = 100;
        let mut red_gain = None;
        let mut green_gain = None;
        let mut blue_gain = None;
        let mut gain_max = 100;
        let mut color_preset = None;

        if let Some(av) = av_services.get(idx) {
            if let Some((cur, max)) = ddc_read_vcp(av, VCP_BRIGHTNESS) {
                ddc_supported = true;
                brightness = Some(cur);
                brightness_max = max;
            }
            if let Some((cur, max)) = ddc_read_vcp(av, VCP_CONTRAST) {
                ddc_supported = true;
                contrast = Some(cur);
                contrast_max = max;
            }
            if let Some((cur, max)) = ddc_read_vcp(av, VCP_VOLUME) {
                volume = Some(cur);
                volume_max = max;
            }
            if let Some((cur, max)) = ddc_read_vcp(av, VCP_RED_GAIN) {
                red_gain = Some(cur);
                gain_max = max;
            }
            if let Some((cur, max)) = ddc_read_vcp(av, VCP_GREEN_GAIN) {
                green_gain = Some(cur);
                gain_max = gain_max.max(max);
            }
            if let Some((cur, max)) = ddc_read_vcp(av, VCP_BLUE_GAIN) {
                blue_gain = Some(cur);
                gain_max = gain_max.max(max);
            }
            if let Some((cur, _)) = ddc_read_vcp(av, VCP_COLOR_PRESET) {
                color_preset = Some(cur);
            }
        }

        // Snapshot initial factory hardware values once so "还原默认" can restore them
        let pref = state.get_pref(&uuid);
        if ddc_supported && pref.original_brightness.is_none() {
            state.update_pref(&uuid, |p| {
                p.original_brightness = brightness;
                p.original_contrast = contrast;
                p.original_red_gain = red_gain;
                p.original_green_gain = green_gain;
                p.original_blue_gain = blue_gain;
            });
        }
        let pref = state.get_pref(&uuid);

        let custom_path = current_custom_profile_path(id);
        let (active_profile_id, active_profile_name) = match custom_path.as_deref() {
            None => ("factory".to_string(), "显示器出厂默认".to_string()),
            Some(path) => {
                if let Some(found) = profiles.iter().find(|p| p.path.as_deref() == Some(path)) {
                    (found.id.clone(), found.name.clone())
                } else {
                    let filename = std::path::Path::new(path)
                        .file_stem()
                        .and_then(|s| s.to_str())
                        .unwrap_or("Custom ICC")
                        .to_string();
                    ("custom".to_string(), filename)
                }
            }
        };

        externals.push(ExternalDisplay {
            display_id: id,
            uuid,
            name,
            vendor_id,
            product_id,
            year: meta.and_then(|m| m.year),
            week: meta.and_then(|m| m.week),
            width,
            height,
            pixel_width,
            pixel_height,
            refresh_rate: mode_hz.or_else(|| meta.and_then(|m| m.refresh_rate)),
            is_hidpi,
            is_main,
            ddc_supported,
            brightness,
            brightness_max,
            contrast,
            contrast_max,
            volume,
            volume_max,
            red_gain,
            green_gain,
            blue_gain,
            gain_max,
            color_preset,
            active_profile_id,
            active_profile_name,
            available_profiles: profiles.clone(),
            gamma_adjust: pref.gamma_adjust.unwrap_or_default(),
            active_preset: pref.active_preset.unwrap_or_else(|| "custom".into()),
            sync_with_builtin: pref.sync_with_builtin,
            sync_offset: pref.sync_offset,
        });
    }

    DisplaySnapshot {
        connected: !externals.is_empty(),
        builtin,
        externals,
        updated_at_ms,
    }
}

fn write_ddc_control(
    state: &DisplayState,
    display_id: u32,
    vcp: u8,
    value: u16,
) -> Result<(), String> {
    let idx = find_external_index(display_id).ok_or_else(|| "未找到指定外接显示器".to_string())?;
    let _guard = state.ddc_lock.lock().map_err(|e| e.to_string())?;
    let services = list_external_av_services();
    let av = services
        .get(idx)
        .ok_or_else(|| "该显示器暂不支持硬件 DDC/CI 控制".to_string())?;
    ddc_write_vcp(av, vcp, value)
}

#[tauri::command]
pub async fn get_display_status(
    force: Option<bool>,
    state: State<'_, Arc<DisplayState>>,
) -> Result<DisplaySnapshot, String> {
    if !force.unwrap_or(false) {
        if let Some(cached) = state.cached_if_fresh() {
            return Ok(cached);
        }
    }
    let state_arc = Arc::clone(&state);
    let snap = tokio::task::spawn_blocking(move || fetch_display_snapshot(&state_arc, true))
        .await
        .map_err(|e| e.to_string())?;
    state.store(snap.clone());
    Ok(snap)
}

#[tauri::command]
pub async fn set_display_ddc(
    app: AppHandle,
    display_id: u32,
    control: String,
    value: u16,
    state: State<'_, Arc<DisplayState>>,
) -> Result<DisplaySnapshot, String> {
    let vcp = match control.as_str() {
        "brightness" => VCP_BRIGHTNESS,
        "contrast" => VCP_CONTRAST,
        "volume" => VCP_VOLUME,
        "red_gain" => VCP_RED_GAIN,
        "green_gain" => VCP_GREEN_GAIN,
        "blue_gain" => VCP_BLUE_GAIN,
        "color_preset" => VCP_COLOR_PRESET,
        _ => return Err(format!("不支持的控制项: {}", control)),
    };

    let state_arc = Arc::clone(&state);
    let control_clone = control.clone();
    let snap = tokio::task::spawn_blocking(move || -> Result<DisplaySnapshot, String> {
        write_ddc_control(&state_arc, display_id, vcp, value)?;

        // Fast optimistic snapshot update so slider feels instant
        let mut snap = state_arc
            .latest_cached()
            .unwrap_or_else(|| fetch_display_snapshot(&state_arc, true));
        if let Some(ext) = snap.externals.iter_mut().find(|d| d.display_id == display_id) {
            match control_clone.as_str() {
                "brightness" => ext.brightness = Some(value.min(ext.brightness_max)),
                "contrast" => ext.contrast = Some(value.min(ext.contrast_max)),
                "volume" => ext.volume = Some(value.min(ext.volume_max)),
                "red_gain" => {
                    ext.red_gain = Some(value.min(ext.gain_max));
                    ext.active_preset = "custom".into();
                }
                "green_gain" => {
                    ext.green_gain = Some(value.min(ext.gain_max));
                    ext.active_preset = "custom".into();
                }
                "blue_gain" => {
                    ext.blue_gain = Some(value.min(ext.gain_max));
                    ext.active_preset = "custom".into();
                }
                "color_preset" => ext.color_preset = Some(value),
                _ => {}
            }
            if matches!(control_clone.as_str(), "red_gain" | "green_gain" | "blue_gain") {
                state_arc.update_pref(&ext.uuid, |p| {
                    p.active_preset = Some("custom".into());
                });
            }
        }
        snap.updated_at_ms = now_ms();
        state_arc.store(snap.clone());
        Ok(snap)
    })
    .await
    .map_err(|e| e.to_string())??;

    let _ = app.emit("display://status", &snap);
    Ok(snap)
}

#[tauri::command]
pub async fn set_display_profile(
    app: AppHandle,
    display_id: u32,
    profile_id: String,
    state: State<'_, Arc<DisplayState>>,
) -> Result<DisplaySnapshot, String> {
    let state_arc = Arc::clone(&state);
    let snap = tokio::task::spawn_blocking(move || -> Result<DisplaySnapshot, String> {
        let profiles = available_color_profiles();
        let target = profiles
            .iter()
            .find(|p| p.id == profile_id)
            .ok_or_else(|| "未找到指定的色彩描述文件".to_string())?;
        set_display_icc_profile(display_id, target.path.as_deref())?;

        // Re-apply gamma adjustment if non-default, since profile change may reset LUT
        let mut snap = state_arc
            .latest_cached()
            .unwrap_or_else(|| fetch_display_snapshot(&state_arc, true));
        if let Some(ext) = snap.externals.iter_mut().find(|d| d.display_id == display_id) {
            ext.active_profile_id = target.id.clone();
            ext.active_profile_name = target.name.clone();
            let _ = apply_gamma_adjust_to_display(display_id, &ext.gamma_adjust);
        }
        snap.updated_at_ms = now_ms();
        state_arc.store(snap.clone());
        Ok(snap)
    })
    .await
    .map_err(|e| e.to_string())??;

    let _ = app.emit("display://status", &snap);
    Ok(snap)
}

#[tauri::command]
pub async fn set_display_gamma(
    app: AppHandle,
    display_id: u32,
    warmth: i32,
    gamma: f32,
    software_brightness: u8,
    state: State<'_, Arc<DisplayState>>,
) -> Result<DisplaySnapshot, String> {
    let adjust = DisplayGammaAdjust {
        warmth: warmth.clamp(-50, 50),
        gamma: (gamma.clamp(1.6, 2.6) * 100.0).round() / 100.0,
        software_brightness: software_brightness.clamp(20, 100),
    };
    let state_arc = Arc::clone(&state);
    let snap = tokio::task::spawn_blocking(move || -> Result<DisplaySnapshot, String> {
        apply_gamma_adjust_to_display(display_id, &adjust)?;
        let mut snap = state_arc
            .latest_cached()
            .unwrap_or_else(|| fetch_display_snapshot(&state_arc, true));
        if let Some(ext) = snap.externals.iter_mut().find(|d| d.display_id == display_id) {
            ext.gamma_adjust = adjust.clone();
            ext.active_preset = "custom".into();
            state_arc.update_pref(&ext.uuid, |p| {
                p.gamma_adjust = Some(adjust);
                p.active_preset = Some("custom".into());
            });
        }
        snap.updated_at_ms = now_ms();
        state_arc.store(snap.clone());
        Ok(snap)
    })
    .await
    .map_err(|e| e.to_string())??;

    let _ = app.emit("display://status", &snap);
    Ok(snap)
}

#[tauri::command]
pub async fn apply_display_preset(
    app: AppHandle,
    display_id: u32,
    preset: String,
    state: State<'_, Arc<DisplayState>>,
) -> Result<DisplaySnapshot, String> {
    let state_arc = Arc::clone(&state);
    let snap = tokio::task::spawn_blocking(move || -> Result<DisplaySnapshot, String> {
        let mut snap = state_arc
            .latest_cached()
            .unwrap_or_else(|| fetch_display_snapshot(&state_arc, true));
        let Some(ext) = snap.externals.iter_mut().find(|d| d.display_id == display_id) else {
            return Err("未找到指定外接显示器".into());
        };
        let pref = state_arc.get_pref(&ext.uuid);
        let gain_max = ext.gain_max.max(1) as f32;
        let scale_gain = |pct: f32| -> u16 { ((gain_max * pct / 100.0).round() as u16).min(ext.gain_max) };

        let profiles = available_color_profiles();
        let profile_path_of = |id: &str| -> Option<String> {
            profiles.iter().find(|p| p.id == id).and_then(|p| p.path.clone())
        };

        let (target_profile_id, gamma_adj, ddc_targets): (&str, DisplayGammaAdjust, Vec<(u8, u16)>) =
            match preset.as_str() {
                "mac_match" => (
                    "display_p3",
                    DisplayGammaAdjust {
                        warmth: 4,
                        gamma: 2.2,
                        software_brightness: 100,
                    },
                    vec![
                        (VCP_CONTRAST, (ext.contrast_max as f32 * 0.75).round() as u16),
                        (VCP_RED_GAIN, scale_gain(50.0)),
                        (VCP_GREEN_GAIN, scale_gain(50.0)),
                        (VCP_BLUE_GAIN, scale_gain(48.0)),
                    ],
                ),
                "mac_truetone" => (
                    "display_p3",
                    DisplayGammaAdjust {
                        warmth: 14,
                        gamma: 2.2,
                        software_brightness: 100,
                    },
                    vec![
                        (VCP_CONTRAST, (ext.contrast_max as f32 * 0.75).round() as u16),
                        (VCP_RED_GAIN, scale_gain(52.0)),
                        (VCP_GREEN_GAIN, scale_gain(50.0)),
                        (VCP_BLUE_GAIN, scale_gain(45.0)),
                    ],
                ),
                "srgb_accurate" => (
                    "srgb",
                    DisplayGammaAdjust {
                        warmth: 0,
                        gamma: 2.2,
                        software_brightness: 100,
                    },
                    vec![
                        (VCP_CONTRAST, (ext.contrast_max as f32 * 0.70).round() as u16),
                        (VCP_RED_GAIN, scale_gain(50.0)),
                        (VCP_GREEN_GAIN, scale_gain(50.0)),
                        (VCP_BLUE_GAIN, scale_gain(50.0)),
                    ],
                ),
                "night_care" => (
                    "srgb",
                    DisplayGammaAdjust {
                        warmth: 24,
                        gamma: 2.2,
                        software_brightness: 100,
                    },
                    vec![
                        (VCP_RED_GAIN, scale_gain(54.0)),
                        (VCP_GREEN_GAIN, scale_gain(48.0)),
                        (VCP_BLUE_GAIN, scale_gain(38.0)),
                    ],
                ),
                "factory" => {
                    let mut cmds = Vec::new();
                    if let Some(b) = pref.original_brightness {
                        cmds.push((VCP_BRIGHTNESS, b));
                    }
                    cmds.push((
                        VCP_CONTRAST,
                        pref.original_contrast
                            .unwrap_or_else(|| (ext.contrast_max as f32 * 0.75).round() as u16),
                    ));
                    cmds.push((VCP_RED_GAIN, pref.original_red_gain.unwrap_or_else(|| scale_gain(50.0))));
                    cmds.push((
                        VCP_GREEN_GAIN,
                        pref.original_green_gain.unwrap_or_else(|| scale_gain(50.0)),
                    ));
                    cmds.push((
                        VCP_BLUE_GAIN,
                        pref.original_blue_gain.unwrap_or_else(|| scale_gain(50.0)),
                    ));
                    ("factory", DisplayGammaAdjust::default(), cmds)
                }
                _ => return Err(format!("未知显示预设: {}", preset)),
            };

        if target_profile_id == "factory" {
            let _ = set_display_icc_profile(display_id, None);
            unsafe {
                CGDisplayRestoreColorSyncSettings();
            }
        } else {
            let _ = set_display_icc_profile(display_id, profile_path_of(target_profile_id).as_deref());
        }

        if ext.ddc_supported {
            for (vcp, val) in &ddc_targets {
                let _ = write_ddc_control(&state_arc, display_id, *vcp, *val);
            }
        }

        let _ = apply_gamma_adjust_to_display(display_id, &gamma_adj);

        if let Some(found) = profiles.iter().find(|p| p.id == target_profile_id) {
            ext.active_profile_id = found.id.clone();
            ext.active_profile_name = found.name.clone();
        }
        ext.gamma_adjust = gamma_adj.clone();
        ext.active_preset = preset.clone();
        for (vcp, val) in ddc_targets {
            match vcp {
                VCP_BRIGHTNESS => ext.brightness = Some(val),
                VCP_CONTRAST => ext.contrast = Some(val),
                VCP_RED_GAIN => ext.red_gain = Some(val),
                VCP_GREEN_GAIN => ext.green_gain = Some(val),
                VCP_BLUE_GAIN => ext.blue_gain = Some(val),
                _ => {}
            }
        }

        state_arc.update_pref(&ext.uuid, |p| {
            p.active_preset = Some(preset);
            p.gamma_adjust = Some(gamma_adj);
        });

        snap.updated_at_ms = now_ms();
        state_arc.store(snap.clone());
        Ok(snap)
    })
    .await
    .map_err(|e| e.to_string())??;

    let _ = app.emit("display://status", &snap);
    Ok(snap)
}

#[tauri::command]
pub async fn set_builtin_display_brightness(
    app: AppHandle,
    percent: u8,
    state: State<'_, Arc<DisplayState>>,
) -> Result<DisplaySnapshot, String> {
    let state_arc = Arc::clone(&state);
    let snap = tokio::task::spawn_blocking(move || -> Result<DisplaySnapshot, String> {
        let mut snap = state_arc
            .latest_cached()
            .unwrap_or_else(|| fetch_display_snapshot(&state_arc, true));
        let builtin_id = snap
            .builtin
            .as_ref()
            .map(|b| b.display_id)
            .or_else(|| {
                online_display_ids()
                    .into_iter()
                    .find(|&id| unsafe { CGDisplayIsBuiltin(id) != 0 })
            })
            .ok_or_else(|| "未检测到 Mac 内置屏幕".to_string())?;

        let applied = set_builtin_brightness(builtin_id, percent)?;
        if let Some(b) = snap.builtin.as_mut() {
            b.brightness_percent = Some(applied);
        }

        // Also sync any external display that has built-in brightness sync enabled
        for ext in snap.externals.iter_mut() {
            if ext.sync_with_builtin && ext.ddc_supported {
                let target_pct = (applied as i32 + ext.sync_offset).clamp(0, 100) as f32;
                let target_val = ((ext.brightness_max as f32) * target_pct / 100.0).round() as u16;
                if ext.brightness != Some(target_val)
                    && write_ddc_control(&state_arc, ext.display_id, VCP_BRIGHTNESS, target_val)
                        .is_ok()
                {
                    ext.brightness = Some(target_val);
                }
            }
        }

        snap.updated_at_ms = now_ms();
        state_arc.store(snap.clone());
        Ok(snap)
    })
    .await
    .map_err(|e| e.to_string())??;

    let _ = app.emit("display://status", &snap);
    Ok(snap)
}

#[tauri::command]
pub async fn set_display_sync(
    app: AppHandle,
    display_id: u32,
    enabled: bool,
    offset: i32,
    state: State<'_, Arc<DisplayState>>,
) -> Result<DisplaySnapshot, String> {
    let clamped_offset = offset.clamp(-50, 50);
    let state_arc = Arc::clone(&state);
    let snap = tokio::task::spawn_blocking(move || -> Result<DisplaySnapshot, String> {
        let mut snap = state_arc
            .latest_cached()
            .unwrap_or_else(|| fetch_display_snapshot(&state_arc, true));
        let builtin_pct = snap
            .builtin
            .as_ref()
            .and_then(|b| get_builtin_brightness(b.display_id).or(b.brightness_percent));

        if let Some(ext) = snap.externals.iter_mut().find(|d| d.display_id == display_id) {
            ext.sync_with_builtin = enabled;
            ext.sync_offset = clamped_offset;
            state_arc.update_pref(&ext.uuid, |p| {
                p.sync_with_builtin = enabled;
                p.sync_offset = clamped_offset;
            });

            if enabled && ext.ddc_supported {
                if let Some(bp) = builtin_pct {
                    let target_pct = (bp as i32 + clamped_offset).clamp(0, 100) as f32;
                    let target_val = ((ext.brightness_max as f32) * target_pct / 100.0).round() as u16;
                    if write_ddc_control(&state_arc, display_id, VCP_BRIGHTNESS, target_val).is_ok() {
                        ext.brightness = Some(target_val);
                    }
                }
            }
        }
        if let Some(b) = snap.builtin.as_mut() {
            b.brightness_percent = builtin_pct;
        }
        snap.updated_at_ms = now_ms();
        state_arc.store(snap.clone());
        Ok(snap)
    })
    .await
    .map_err(|e| e.to_string())??;

    let _ = app.emit("display://status", &snap);
    Ok(snap)
}

pub fn spawn_monitor_loop(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_millis(1400)).await;
        let mut last_external_ids: Option<Vec<CGDirectDisplayID>> = None;
        let mut last_builtin_brightness: Option<u8> = None;
        let mut last_emitted: Option<DisplaySnapshot> = None;

        loop {
            let Some(state) = app.try_state::<Arc<DisplayState>>() else {
                tokio::time::sleep(POLL_INTERVAL).await;
                continue;
            };
            let state_arc = Arc::clone(&state);

            let tick_result = tokio::task::spawn_blocking(move || {
                let ids = online_display_ids();
                let mut builtin_id = None;
                let mut ext_ids = Vec::new();
                for id in ids {
                    if unsafe { CGDisplayIsBuiltin(id) != 0 } {
                        builtin_id = Some(id);
                    } else {
                        ext_ids.push(id);
                    }
                }
                let builtin_pct = builtin_id.and_then(get_builtin_brightness);
                (ext_ids, builtin_pct)
            })
            .await;

            let Ok((ext_ids, builtin_pct)) = tick_result else {
                tokio::time::sleep(POLL_INTERVAL).await;
                continue;
            };
            let has_externals = !ext_ids.is_empty();

            let topology_changed = match &last_external_ids {
                None => true,
                Some(prev) => prev != &ext_ids,
            };

            if topology_changed {
                let state_for_fetch = Arc::clone(&state_arc);
                if let Ok(snap) =
                    tokio::task::spawn_blocking(move || fetch_display_snapshot(&state_for_fetch, true))
                        .await
                {
                    state_arc.store(snap.clone());
                    let should_emit = match &last_emitted {
                        None => true,
                        Some(prev) => !prev.fingerprint_eq(&snap),
                    };
                    if should_emit {
                        let _ = app.emit("display://status", &snap);
                        last_emitted = Some(snap);
                    }
                }
                last_external_ids = Some(ext_ids);
                last_builtin_brightness = builtin_pct;
            } else if !ext_ids.is_empty() && builtin_pct != last_builtin_brightness {
                // Built-in display brightness changed: sync any external display that opted in
                if let Some(bp) = builtin_pct {
                    let state_for_sync = Arc::clone(&state_arc);
                    if let Ok(Some(updated_snap)) = tokio::task::spawn_blocking(move || {
                        let mut snap = state_for_sync.latest_cached()?;
                        let mut changed = false;
                        if let Some(b) = snap.builtin.as_mut() {
                            if b.brightness_percent != Some(bp) {
                                b.brightness_percent = Some(bp);
                                changed = true;
                            }
                        }
                        for ext in snap.externals.iter_mut() {
                            if ext.sync_with_builtin && ext.ddc_supported {
                                let target_pct = (bp as i32 + ext.sync_offset).clamp(0, 100) as f32;
                                let target_val =
                                    ((ext.brightness_max as f32) * target_pct / 100.0).round() as u16;
                                if ext.brightness != Some(target_val)
                                    && write_ddc_control(
                                        &state_for_sync,
                                        ext.display_id,
                                        VCP_BRIGHTNESS,
                                        target_val,
                                    )
                                    .is_ok()
                                {
                                    ext.brightness = Some(target_val);
                                    changed = true;
                                }
                            }
                        }
                        if changed {
                            snap.updated_at_ms = now_ms();
                            state_for_sync.store(snap.clone());
                            Some(snap)
                        } else {
                            None
                        }
                    })
                    .await
                    {
                        let _ = app.emit("display://status", &updated_snap);
                        last_emitted = Some(updated_snap);
                    }
                }
                last_builtin_brightness = builtin_pct;
            }

            let sleep_dur = if has_externals {
                SYNC_POLL_INTERVAL
            } else {
                POLL_INTERVAL
            };
            tokio::time::sleep(sleep_dur).await;
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_refresh_rate_from_resolution_string() {
        assert_eq!(parse_refresh_from_resolution("2048 x 1152 @ 75.00Hz"), Some(75.0));
        assert_eq!(parse_refresh_from_resolution("1512 x 982 @ 120.00Hz"), Some(120.0));
        assert_eq!(parse_refresh_from_resolution("2560 x 1440"), None);
    }

    #[test]
    fn neutral_gamma_table_is_linear_identity() {
        let (r, g, b) = compute_gamma_tables(&DisplayGammaAdjust::default());
        assert!((r[0] - 0.0).abs() < 1e-6);
        assert!((r[255] - 1.0).abs() < 1e-6);
        assert!((g[128] - (128.0 / 255.0)).abs() < 1e-4);
        assert!((b[128] - (128.0 / 255.0)).abs() < 1e-4);
    }

    #[test]
    fn warm_gamma_reduces_blue_more_than_red() {
        let (r, g, b) = compute_gamma_tables(&DisplayGammaAdjust {
            warmth: 25,
            gamma: 2.2,
            software_brightness: 100,
        });
        assert!(r[255] > g[255]);
        assert!(g[255] > b[255]);
    }
}
