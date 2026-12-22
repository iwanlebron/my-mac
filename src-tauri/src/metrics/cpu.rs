use serde::Serialize;
use std::ffi::CString;
use sysinfo::{CpuRefreshKind, ProcessRefreshKind, ProcessesToUpdate, RefreshKind, System};

#[derive(Debug, Clone, Serialize)]
pub struct ProcessBrief {
    pub pid: u32,
    pub name: String,
    pub cpu_usage: f32,
    pub memory_bytes: u64,
}

#[derive(Debug, Clone, Serialize)]
pub struct CpuMetrics {
    pub brand: String,
    pub total_usage: f32,
    pub p_cores: usize,
    pub e_cores: usize,
    pub p_core_avg: f32,
    pub e_core_avg: f32,
    pub per_core_usage: Vec<f32>,
    pub load_avg: [f64; 3],
    pub uptime_secs: u64,
    pub top_processes: Vec<ProcessBrief>,
}

fn sysctl_string(name: &str) -> Option<String> {
    let cname = CString::new(name).ok()?;
    let mut len: libc::size_t = 0;
    unsafe {
        if libc::sysctlbyname(
            cname.as_ptr(),
            std::ptr::null_mut(),
            &mut len,
            std::ptr::null_mut(),
            0,
        ) != 0
            || len == 0
        {
            return None;
        }
        let mut buf = vec![0u8; len];
        if libc::sysctlbyname(
            cname.as_ptr(),
            buf.as_mut_ptr() as *mut libc::c_void,
            &mut len,
            std::ptr::null_mut(),
            0,
        ) != 0
        {
            return None;
        }
        while buf.last() == Some(&0) {
            buf.pop();
        }
        String::from_utf8(buf).ok()
    }
}

fn sysctl_u32(name: &str) -> Option<u32> {
    let cname = CString::new(name).ok()?;
    let mut val: u32 = 0;
    let mut len = std::mem::size_of::<u32>();
    unsafe {
        if libc::sysctlbyname(
            cname.as_ptr(),
            &mut val as *mut u32 as *mut libc::c_void,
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

pub struct CpuCollector {
    sys: System,
    brand: String,
    p_cores: usize,
    e_cores: usize,
    tick_count: u64,
    cached_processes: Vec<ProcessBrief>,
}

impl CpuCollector {
    pub fn new() -> Self {
        let mut sys = System::new_with_specifics(
            RefreshKind::nothing().with_cpu(CpuRefreshKind::everything()),
        );
        sys.refresh_cpu_usage();

        let brand = sysctl_string("machdep.cpu.brand_string")
            .unwrap_or_else(|| "Apple Silicon".to_string());
        let p_cores = sysctl_u32("hw.perflevel0.physicalcpu").unwrap_or(0) as usize;
        let e_cores = sysctl_u32("hw.perflevel1.physicalcpu").unwrap_or(0) as usize;

        Self {
            sys,
            brand,
            p_cores,
            e_cores,
            tick_count: 0,
            cached_processes: Vec::new(),
        }
    }

    pub fn collect(&mut self, include_top_processes: bool) -> CpuMetrics {
        self.sys.refresh_cpu_usage();
        let per_core_usage: Vec<f32> = self
            .sys
            .cpus()
            .iter()
            .map(|c| c.cpu_usage().clamp(0.0, 100.0))
            .collect();
        let total_usage = self.sys.global_cpu_usage().clamp(0.0, 100.0);

        let (e_core_avg, p_core_avg) = if self.e_cores > 0
            && self.p_cores > 0
            && self.e_cores + self.p_cores == per_core_usage.len()
        {
            let e_sum: f32 = per_core_usage[..self.e_cores].iter().sum();
            let p_sum: f32 = per_core_usage[self.e_cores..].iter().sum();
            (e_sum / self.e_cores as f32, p_sum / self.p_cores as f32)
        } else {
            (total_usage, total_usage)
        };

        if include_top_processes && (self.tick_count % 3 == 0 || self.cached_processes.is_empty()) {
            self.sys.refresh_processes_specifics(
                ProcessesToUpdate::All,
                true,
                ProcessRefreshKind::nothing().with_cpu().with_memory(),
            );
            // Rank borrowed processes before allocating names for the six displayed rows.
            let mut procs: Vec<_> = self.sys.processes().values().collect();
            let by_cpu = |a: &&sysinfo::Process, b: &&sysinfo::Process| {
                b.cpu_usage().total_cmp(&a.cpu_usage())
            };
            if procs.len() > 6 {
                procs.select_nth_unstable_by(6, by_cpu);
                procs.truncate(6);
            }
            procs.sort_unstable_by(by_cpu);
            self.cached_processes = procs
                .into_iter()
                .map(|p| ProcessBrief {
                    pid: p.pid().as_u32(),
                    name: p.name().to_string_lossy().into_owned(),
                    cpu_usage: p.cpu_usage(),
                    memory_bytes: p.memory(),
                })
                .collect();
        }
        self.tick_count += 1;

        let load = System::load_average();
        CpuMetrics {
            brand: self.brand.clone(),
            total_usage,
            p_cores: self.p_cores,
            e_cores: self.e_cores,
            p_core_avg,
            e_core_avg,
            per_core_usage,
            load_avg: [load.one, load.five, load.fifteen],
            uptime_secs: System::uptime(),
            top_processes: self.cached_processes.clone(),
        }
    }
}
