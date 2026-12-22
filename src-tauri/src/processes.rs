use crate::i18n::tr;
use serde::Serialize;
use std::collections::HashMap;
use std::process::Command;
use std::sync::{Arc, Mutex};
use std::time::Instant;
use sysinfo::{Pid, ProcessRefreshKind, ProcessesToUpdate, System, UpdateKind};

#[derive(Debug, Clone, Serialize)]
pub struct ProcessItem {
    pub pid: u32,
    pub parent_pid: Option<u32>,
    pub name: String,
    pub exe_path: String,
    pub cmd: String,
    pub status: String,
    pub cpu_usage: f32,
    pub memory_bytes: u64,
    pub disk_read_bps: f64,
    pub disk_write_bps: f64,
    pub total_disk_read_bytes: u64,
    pub total_disk_write_bytes: u64,
    pub net_rx_bps: f64,
    pub net_tx_bps: f64,
    pub total_net_rx_bytes: u64,
    pub total_net_tx_bytes: u64,
    pub run_time_secs: u64,
    pub is_system: bool,
    pub is_protected: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct ProcessesSnapshot {
    pub timestamp_ms: u64,
    pub total_count: usize,
    pub user_count: usize,
    pub system_count: usize,
    pub total_memory_bytes: u64,
    pub cpu_core_count: usize,
    pub processes: Vec<ProcessItem>,
}

const PROTECTED_NAMES: &[&str] = &[
    "kernel_task",
    "launchd",
    "WindowServer",
    "loginwindow",
    "Finder",
    "Dock",
    "SystemUIServer",
    "coreaudiod",
    "configd",
    "powerd",
    "securityd",
    "opendirectoryd",
    "notifyd",
    "syslogd",
    "distnoted",
    "cfprefsd",
    "UserEventAgent",
    "trustd",
    "thermald",
    "bluetoothd",
    "airportd",
    "mDNSResponder",
];

fn is_protected_process(pid: u32, name: &str, self_pid: u32) -> bool {
    pid <= 1 || pid == self_pid || PROTECTED_NAMES.contains(&name)
}

fn is_system_process(pid: u32, name: &str, exe_path: &str) -> bool {
    if pid <= 1 || PROTECTED_NAMES.contains(&name) {
        return true;
    }
    exe_path.starts_with("/System/")
        || exe_path.starts_with("/usr/libexec/")
        || exe_path.starts_with("/usr/sbin/")
        || exe_path.starts_with("/sbin/")
}

/// Parses `nettop -P -L 1 -n -J bytes_in,bytes_out` CSV lines into `pid -> (bytes_in, bytes_out)`.
pub(crate) fn parse_nettop_output(output: &str) -> HashMap<u32, (u64, u64)> {
    let mut map = HashMap::new();
    for line in output.lines().skip(1) {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let mut parts = trimmed.split(',');
        let proc_col = match parts.next() {
            Some(s) if !s.is_empty() => s,
            _ => continue,
        };
        let bytes_in = parts
            .next()
            .and_then(|s| s.trim().parse::<u64>().ok())
            .unwrap_or(0);
        let bytes_out = parts
            .next()
            .and_then(|s| s.trim().parse::<u64>().ok())
            .unwrap_or(0);

        if let Some((_, pid_str)) = proc_col.rsplit_once('.') {
            if let Ok(pid) = pid_str.parse::<u32>() {
                let entry = map.entry(pid).or_insert((0u64, 0u64));
                entry.0 = entry.0.saturating_add(bytes_in);
                entry.1 = entry.1.saturating_add(bytes_out);
            }
        }
    }
    map
}

fn collect_nettop_totals() -> HashMap<u32, (u64, u64)> {
    let output = Command::new("/usr/bin/nettop")
        .args(["-P", "-L", "1", "-n", "-J", "bytes_in,bytes_out"])
        .output();
    match output {
        Ok(out) if out.status.success() => {
            let text = String::from_utf8_lossy(&out.stdout);
            parse_nettop_output(&text)
        }
        _ => HashMap::new(),
    }
}

struct ProcessSampler {
    sys: System,
    last_sample_at: Option<Instant>,
    prev_net: HashMap<u32, (u64, u64)>,
    total_memory_bytes: u64,
    cpu_core_count: usize,
}

impl ProcessSampler {
    fn new() -> Self {
        let mut sys = System::new();
        sys.refresh_memory();
        sys.refresh_cpu_list(sysinfo::CpuRefreshKind::nothing());
        let total_memory_bytes = sys.total_memory();
        let cpu_core_count = sys.cpus().len().max(1);
        Self {
            sys,
            last_sample_at: None,
            prev_net: HashMap::new(),
            total_memory_bytes,
            cpu_core_count,
        }
    }

    fn sample(&mut self) -> ProcessesSnapshot {
        let now = Instant::now();
        let elapsed_secs = self
            .last_sample_at
            .map(|prev| now.duration_since(prev).as_secs_f64().max(0.1))
            .unwrap_or(1.0);
        let has_prev = self.last_sample_at.is_some();

        self.sys.refresh_processes_specifics(
            ProcessesToUpdate::All,
            true,
            ProcessRefreshKind::nothing()
                .with_cpu()
                .with_memory()
                .with_disk_usage()
                .with_exe(UpdateKind::OnlyIfNotSet)
                .with_cmd(UpdateKind::OnlyIfNotSet),
        );

        let cur_net = collect_nettop_totals();
        let self_pid = std::process::id();

        let mut processes = Vec::with_capacity(self.sys.processes().len());
        let mut user_count = 0usize;
        let mut system_count = 0usize;

        for proc in self.sys.processes().values() {
            let pid = proc.pid().as_u32();
            let name = proc.name().to_string_lossy().into_owned();
            let exe_path = proc
                .exe()
                .map(|p| p.to_string_lossy().into_owned())
                .unwrap_or_default();
            let cmd = proc
                .cmd()
                .iter()
                .map(|s| s.to_string_lossy())
                .collect::<Vec<_>>()
                .join(" ");

            let is_protected = is_protected_process(pid, &name, self_pid);
            let is_system = is_system_process(pid, &name, &exe_path);
            if is_system {
                system_count += 1;
            } else {
                user_count += 1;
            }

            let disk = proc.disk_usage();
            let disk_read_bps = if has_prev {
                disk.read_bytes as f64 / elapsed_secs
            } else {
                0.0
            };
            let disk_write_bps = if has_prev {
                disk.written_bytes as f64 / elapsed_secs
            } else {
                0.0
            };

            let (total_net_rx_bytes, total_net_tx_bytes) =
                cur_net.get(&pid).copied().unwrap_or((0, 0));
            let (net_rx_bps, net_tx_bps) = if has_prev {
                if let Some(&(prev_in, prev_out)) = self.prev_net.get(&pid) {
                    (
                        total_net_rx_bytes.saturating_sub(prev_in) as f64 / elapsed_secs,
                        total_net_tx_bytes.saturating_sub(prev_out) as f64 / elapsed_secs,
                    )
                } else {
                    (0.0, 0.0)
                }
            } else {
                (0.0, 0.0)
            };

            processes.push(ProcessItem {
                pid,
                parent_pid: proc.parent().map(|p| p.as_u32()),
                name,
                exe_path,
                cmd,
                status: format!("{:?}", proc.status()),
                cpu_usage: proc.cpu_usage(),
                memory_bytes: proc.memory(),
                disk_read_bps,
                disk_write_bps,
                total_disk_read_bytes: disk.total_read_bytes,
                total_disk_write_bytes: disk.total_written_bytes,
                net_rx_bps,
                net_tx_bps,
                total_net_rx_bytes,
                total_net_tx_bytes,
                run_time_secs: proc.run_time(),
                is_system,
                is_protected,
            });
        }

        self.prev_net = cur_net;
        self.last_sample_at = Some(now);

        // Default descending CPU order
        processes.sort_unstable_by(|a, b| {
            b.cpu_usage
                .total_cmp(&a.cpu_usage)
                .then_with(|| b.memory_bytes.cmp(&a.memory_bytes))
        });

        let timestamp_ms = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);

        ProcessesSnapshot {
            timestamp_ms,
            total_count: processes.len(),
            user_count,
            system_count,
            total_memory_bytes: self.total_memory_bytes,
            cpu_core_count: self.cpu_core_count,
            processes,
        }
    }
}

pub struct ProcessMonitorState {
    sampler: Mutex<ProcessSampler>,
}

impl ProcessMonitorState {
    pub fn new() -> Arc<Self> {
        Arc::new(Self {
            sampler: Mutex::new(ProcessSampler::new()),
        })
    }
}

#[tauri::command]
pub async fn get_processes_snapshot(
    state: tauri::State<'_, Arc<ProcessMonitorState>>,
) -> Result<ProcessesSnapshot, String> {
    let state_arc = Arc::clone(state.inner());
    tokio::task::spawn_blocking(move || {
        let mut guard = state_arc
            .sampler
            .lock()
            .map_err(|_| "process sampler poisoned".to_string())?;
        Ok(guard.sample())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn terminate_process(
    pid: u32,
    force: bool,
    state: tauri::State<'_, Arc<ProcessMonitorState>>,
) -> Result<(), String> {
    let self_pid = std::process::id();
    if pid <= 1 || pid == self_pid {
        return Err(tr(
            "该进程受系统保护，无法结束",
            "This process is protected and cannot be terminated",
        )
        .to_string());
    }

    let state_arc = Arc::clone(state.inner());
    tokio::task::spawn_blocking(move || {
        // Verify process name against protected list before signaling
        if let Ok(mut guard) = state_arc.sampler.lock() {
            let sys_pid = Pid::from_u32(pid);
            guard.sys.refresh_processes_specifics(
                ProcessesToUpdate::Some(&[sys_pid]),
                false,
                ProcessRefreshKind::nothing(),
            );
            if let Some(p) = guard.sys.process(sys_pid) {
                let name = p.name().to_string_lossy();
                if is_protected_process(pid, &name, self_pid) {
                    return Err(tr(
                        "该进程为 macOS 关键系统进程，已禁止结束",
                        "This is a critical macOS system process and cannot be terminated",
                    )
                    .to_string());
                }
            }
        }

        let sig = if force { libc::SIGKILL } else { libc::SIGTERM };
        let rc = unsafe { libc::kill(pid as libc::pid_t, sig) };
        if rc == 0 {
            Ok(())
        } else {
            let err = std::io::Error::last_os_error();
            match err.raw_os_error() {
                Some(libc::EPERM) => Err(tr(
                    "权限不足：无法结束其他用户或系统权限的进程",
                    "Permission denied: cannot terminate a process owned by another user or root",
                )
                .to_string()),
                Some(libc::ESRCH) => Err(tr(
                    "进程已不存在或已经退出",
                    "Process no longer exists",
                )
                .to_string()),
                _ => Err(err.to_string()),
            }
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

#[derive(Debug, Clone, Serialize)]
pub struct TerminateGroupResult {
    pub terminated: usize,
    pub already_exited: usize,
    pub skipped_protected: usize,
    pub failed_count: usize,
    pub first_error: Option<String>,
}

#[tauri::command]
pub async fn terminate_process_group(
    pids: Vec<u32>,
    force: bool,
    state: tauri::State<'_, Arc<ProcessMonitorState>>,
) -> Result<TerminateGroupResult, String> {
    let mut unique_pids = Vec::with_capacity(pids.len());
    for pid in pids {
        if !unique_pids.contains(&pid) {
            unique_pids.push(pid);
        }
    }
    if unique_pids.is_empty() {
        return Err(tr("没有可结束的进程", "No processes to terminate").to_string());
    }

    let self_pid = std::process::id();
    let state_arc = Arc::clone(state.inner());

    tokio::task::spawn_blocking(move || {
        let mut skipped_protected = 0usize;
        let mut allowed_pids = Vec::with_capacity(unique_pids.len());

        if let Ok(mut guard) = state_arc.sampler.lock() {
            let sys_pids: Vec<Pid> = unique_pids.iter().map(|&p| Pid::from_u32(p)).collect();
            guard.sys.refresh_processes_specifics(
                ProcessesToUpdate::Some(&sys_pids),
                false,
                ProcessRefreshKind::nothing(),
            );
            for &pid in &unique_pids {
                if pid <= 1 || pid == self_pid {
                    skipped_protected += 1;
                    continue;
                }
                if let Some(p) = guard.sys.process(Pid::from_u32(pid)) {
                    let name = p.name().to_string_lossy();
                    if is_protected_process(pid, &name, self_pid) {
                        skipped_protected += 1;
                        continue;
                    }
                }
                allowed_pids.push(pid);
            }
        } else {
            for &pid in &unique_pids {
                if pid <= 1 || pid == self_pid {
                    skipped_protected += 1;
                } else {
                    allowed_pids.push(pid);
                }
            }
        }

        if allowed_pids.is_empty() {
            return Err(tr(
                "所选进程均受系统保护，无法结束",
                "All selected processes are protected and cannot be terminated",
            )
            .to_string());
        }

        let sig = if force { libc::SIGKILL } else { libc::SIGTERM };
        let mut terminated = 0usize;
        let mut already_exited = 0usize;
        let mut failed_count = 0usize;
        let mut first_error: Option<String> = None;

        for pid in allowed_pids {
            let rc = unsafe { libc::kill(pid as libc::pid_t, sig) };
            if rc == 0 {
                terminated += 1;
            } else {
                let err = std::io::Error::last_os_error();
                match err.raw_os_error() {
                    Some(libc::ESRCH) => already_exited += 1,
                    Some(libc::EPERM) => {
                        failed_count += 1;
                        if first_error.is_none() {
                            first_error = Some(
                                tr(
                                    "权限不足：无法结束其他用户或系统权限的进程",
                                    "Permission denied: cannot terminate a process owned by another user or root",
                                )
                                .to_string(),
                            );
                        }
                    }
                    _ => {
                        failed_count += 1;
                        if first_error.is_none() {
                            first_error = Some(err.to_string());
                        }
                    }
                }
            }
        }

        if terminated == 0 && already_exited == 0 {
            return Err(first_error.unwrap_or_else(|| {
                tr("结束进程组失败", "Could not terminate process group").to_string()
            }));
        }

        Ok(TerminateGroupResult {
            terminated,
            already_exited,
            skipped_protected,
            failed_count,
            first_error,
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_nettop_csv_lines_accurately() {
        let sample = "\
,bytes_in,bytes_out,
kernel_task.0,27920,19048,
mDNSResponder.692,1196706,319415,
Google Chrome Helper.12345,500,1200,
badline_no_pid,10,20,
";
        let parsed = parse_nettop_output(sample);
        assert_eq!(parsed.get(&0), Some(&(27920, 19048)));
        assert_eq!(parsed.get(&692), Some(&(1196706, 319415)));
        assert_eq!(parsed.get(&12345), Some(&(500, 1200)));
        assert_eq!(parsed.len(), 3);
    }

    #[test]
    fn protects_critical_and_self_processes() {
        let self_pid = 9999;
        assert!(is_protected_process(0, "kernel_task", self_pid));
        assert!(is_protected_process(1, "launchd", self_pid));
        assert!(is_protected_process(self_pid, "MyMacPulse", self_pid));
        assert!(is_protected_process(420, "WindowServer", self_pid));
        assert!(!is_protected_process(12345, "node", self_pid));
    }

    #[test]
    fn sampler_collects_live_processes_on_mac() {
        let mut sampler = ProcessSampler::new();
        let snap = sampler.sample();
        assert!(snap.total_count > 10);
        assert!(snap.total_memory_bytes > 0);
        assert!(snap.processes.iter().any(|p| p.pid == std::process::id()));
    }
}
