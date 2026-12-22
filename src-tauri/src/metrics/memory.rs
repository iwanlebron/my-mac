use serde::Serialize;
use std::ffi::CString;

#[derive(Debug, Clone, Serialize)]
pub struct MemoryMetrics {
    pub total_bytes: u64,
    pub used_bytes: u64,
    pub available_bytes: u64,
    pub app_bytes: u64,
    pub wired_bytes: u64,
    pub compressed_bytes: u64,
    pub cached_bytes: u64,
    pub swap_total_bytes: u64,
    pub swap_used_bytes: u64,
    pub usage_percent: f32,
    pub pressure_level: String,
}

#[repr(C)]
#[derive(Default)]
struct VmStatistics64 {
    free_count: u32,
    active_count: u32,
    inactive_count: u32,
    wire_count: u32,
    zero_fill_count: u64,
    reactivations: u64,
    pageins: u64,
    pageouts: u64,
    faults: u64,
    cow_faults: u64,
    lookups: u64,
    hits: u64,
    purges: u64,
    purgeable_count: u32,
    speculative_count: u32,
    decompressions: u64,
    compressions: u64,
    swapins: u64,
    swapouts: u64,
    compressor_page_count: u32,
    throttled_count: u32,
    external_page_count: u32,
    internal_page_count: u32,
    total_uncompressed_pages_in_compressor: u64,
}

#[repr(C)]
#[derive(Default)]
struct XswUsage {
    xsu_total: u64,
    xsu_avail: u64,
    xsu_used: u64,
    xsu_pagesize: u32,
    xsu_encrypted: u8,
}

const HOST_VM_INFO64: i32 = 4;
const KERN_SUCCESS: i32 = 0;

extern "C" {
    fn mach_host_self() -> u32;
    fn host_page_size(host: u32, out_page_size: *mut usize) -> i32;
    fn host_statistics64(
        host: u32,
        flavor: i32,
        host_info_out: *mut i32,
        host_info_out_cnt: *mut u32,
    ) -> i32;
}

fn sysctl_val<T: Default>(name: &str) -> Option<T> {
    let cname = CString::new(name).ok()?;
    let mut val = T::default();
    let mut len = std::mem::size_of::<T>();
    unsafe {
        if libc::sysctlbyname(
            cname.as_ptr(),
            &mut val as *mut T as *mut libc::c_void,
            &mut len,
            std::ptr::null_mut(),
            0,
        ) == 0
        {
            Some(val)
        } else {
            None
        }
    }
}

pub fn collect_memory() -> MemoryMetrics {
    let total_bytes = sysctl_val::<u64>("hw.memsize").unwrap_or(0);
    let mut page_size: usize = 16384;
    let mut vm_stat = VmStatistics64::default();
    let mut count = (std::mem::size_of::<VmStatistics64>() / std::mem::size_of::<i32>()) as u32;

    unsafe {
        let host = mach_host_self();
        let _ = host_page_size(host, &mut page_size);
        let kr = host_statistics64(
            host,
            HOST_VM_INFO64,
            &mut vm_stat as *mut VmStatistics64 as *mut i32,
            &mut count,
        );
        if kr != KERN_SUCCESS {
            return MemoryMetrics {
                total_bytes,
                used_bytes: 0,
                available_bytes: total_bytes,
                app_bytes: 0,
                wired_bytes: 0,
                compressed_bytes: 0,
                cached_bytes: 0,
                swap_total_bytes: 0,
                swap_used_bytes: 0,
                usage_percent: 0.0,
                pressure_level: "normal".to_string(),
            };
        }
    }

    let ps = page_size as u64;
    let app_pages = vm_stat
        .internal_page_count
        .saturating_sub(vm_stat.purgeable_count) as u64;
    let app_bytes = app_pages.saturating_mul(ps);
    let wired_bytes = (vm_stat.wire_count as u64).saturating_mul(ps);
    let compressed_bytes = (vm_stat.compressor_page_count as u64).saturating_mul(ps);
    let cached_bytes = ((vm_stat.external_page_count as u64)
        .saturating_add(vm_stat.purgeable_count as u64))
    .saturating_mul(ps);

    let used_bytes = app_bytes
        .saturating_add(wired_bytes)
        .saturating_add(compressed_bytes)
        .min(total_bytes);
    let available_bytes = total_bytes.saturating_sub(used_bytes);
    let usage_percent = if total_bytes > 0 {
        (used_bytes as f64 / total_bytes as f64 * 100.0) as f32
    } else {
        0.0
    };

    let swap = sysctl_val::<XswUsage>("vm.swapusage").unwrap_or_default();
    let pressure_code = sysctl_val::<i32>("kern.memorystatus_vm_pressure_level").unwrap_or(1);
    let pressure_level = match pressure_code {
        2 => "warn",
        4 => "critical",
        _ => "normal",
    }
    .to_string();

    MemoryMetrics {
        total_bytes,
        used_bytes,
        available_bytes,
        app_bytes,
        wired_bytes,
        compressed_bytes,
        cached_bytes,
        swap_total_bytes: swap.xsu_total,
        swap_used_bytes: swap.xsu_used,
        usage_percent,
        pressure_level,
    }
}
