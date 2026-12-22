use core_foundation::base::{CFType, TCFType};
use core_foundation::dictionary::CFDictionary;
use core_foundation::number::CFNumber;
use core_foundation::string::CFString;
use core_foundation_sys::base::{kCFAllocatorDefault, CFAllocatorRef};
use core_foundation_sys::dictionary::CFMutableDictionaryRef;
use serde::Serialize;
use std::ffi::CString;

#[derive(Debug, Clone, Serialize)]
pub struct GpuMetrics {
    pub model: String,
    pub device_utilization: f32,
    pub renderer_utilization: f32,
    pub tiler_utilization: f32,
    pub in_use_memory_bytes: u64,
    pub alloc_memory_bytes: u64,
}

type IoObjectT = u32;
type IoIteratorT = u32;
type IoRegistryEntryT = u32;
type KernReturnT = i32;

const K_IO_MAIN_PORT_DEFAULT: u32 = 0;
const KERN_SUCCESS: i32 = 0;

extern "C" {
    fn IOServiceMatching(name: *const libc::c_char) -> CFMutableDictionaryRef;
    fn IOServiceGetMatchingServices(
        main_port: u32,
        matching: CFMutableDictionaryRef,
        existing: *mut IoIteratorT,
    ) -> KernReturnT;
    fn IOIteratorNext(iterator: IoIteratorT) -> IoObjectT;
    fn IORegistryEntryCreateCFProperties(
        entry: IoRegistryEntryT,
        properties: *mut CFMutableDictionaryRef,
        allocator: CFAllocatorRef,
        options: u32,
    ) -> KernReturnT;
    fn IOObjectRelease(object: IoObjectT) -> KernReturnT;
}

fn dict_get_u64(dict: &CFDictionary<CFString, CFType>, key: &str) -> Option<u64> {
    let cf_key = CFString::new(key);
    let val = dict.find(&cf_key)?;
    let num = val.downcast::<CFNumber>()?;
    num.to_i64().map(|v| v.max(0) as u64)
}

fn dict_get_string(dict: &CFDictionary<CFString, CFType>, key: &str) -> Option<String> {
    let cf_key = CFString::new(key);
    let val = dict.find(&cf_key)?;
    let s = val.downcast::<CFString>()?;
    Some(s.to_string())
}

pub fn collect_gpu() -> GpuMetrics {
    let mut result = GpuMetrics {
        model: "Apple GPU".to_string(),
        device_utilization: 0.0,
        renderer_utilization: 0.0,
        tiler_utilization: 0.0,
        in_use_memory_bytes: 0,
        alloc_memory_bytes: 0,
    };

    let Ok(class_name) = CString::new("IOAccelerator") else {
        return result;
    };

    unsafe {
        let matching = IOServiceMatching(class_name.as_ptr());
        if matching.is_null() {
            return result;
        }
        let mut iter: IoIteratorT = 0;
        if IOServiceGetMatchingServices(K_IO_MAIN_PORT_DEFAULT, matching, &mut iter) != KERN_SUCCESS
        {
            return result;
        }

        loop {
            let service = IOIteratorNext(iter);
            if service == 0 {
                break;
            }
            let mut props_ref: CFMutableDictionaryRef = std::ptr::null_mut();
            let kr = IORegistryEntryCreateCFProperties(
                service,
                &mut props_ref,
                kCFAllocatorDefault,
                0,
            );
            IOObjectRelease(service);

            if kr == KERN_SUCCESS && !props_ref.is_null() {
                let dict: CFDictionary<CFString, CFType> =
                    CFDictionary::wrap_under_create_rule(props_ref as _);

                if let Some(model) = dict_get_string(&dict, "model") {
                    result.model = model;
                }

                let stats_key = CFString::new("PerformanceStatistics");
                if let Some(stats_any) = dict.find(&stats_key) {
                    if let Some(untyped) = stats_any.downcast::<CFDictionary>() {
                        let stats_dict: CFDictionary<CFString, CFType> =
                            CFDictionary::wrap_under_get_rule(untyped.as_concrete_TypeRef());
                        if let Some(v) = dict_get_u64(&stats_dict, "Device Utilization %") {
                            result.device_utilization = (v as f32).clamp(0.0, 100.0);
                        }
                        if let Some(v) = dict_get_u64(&stats_dict, "Renderer Utilization %") {
                            result.renderer_utilization = (v as f32).clamp(0.0, 100.0);
                        }
                        if let Some(v) = dict_get_u64(&stats_dict, "Tiler Utilization %") {
                            result.tiler_utilization = (v as f32).clamp(0.0, 100.0);
                        }
                        if let Some(v) = dict_get_u64(&stats_dict, "In use system memory") {
                            result.in_use_memory_bytes = v;
                        }
                        if let Some(v) = dict_get_u64(&stats_dict, "Alloc system memory") {
                            result.alloc_memory_bytes = v;
                        }
                        break;
                    }
                }
            }
        }
        IOObjectRelease(iter);
    }

    result
}
