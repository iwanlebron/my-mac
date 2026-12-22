use crate::i18n::tr_format;
use crate::metrics::DiskHistoryEntry;
use serde::Serialize;
use std::io::{self, Read, Write};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Instant, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, Manager};

const BLOCK_SIZE: u64 = 1024 * 1024;
/// Minimum time per pass; shorter passes are dominated by startup noise.
const MIN_SECONDS: f64 = 0.6;
/// Upper bound per pass so the UI stays responsive.
const MAX_SECONDS: f64 = 2.5;
/// Upper bound on the temp file size on the root volume.
const MAX_BYTES: u64 = 1024 * 1024 * 1024;

#[derive(Clone, Serialize)]
#[serde(tag = "phase", rename_all = "snake_case")]
pub enum DiskBenchProgress {
    Running { read_mbps: f64, write_mbps: f64 },
    Done { result: DiskHistoryEntry },
    Error { error: String },
}

pub struct DiskBenchState {
    running: AtomicBool,
}

impl DiskBenchState {
    pub fn new() -> Arc<Self> {
        Arc::new(Self {
            running: AtomicBool::new(false),
        })
    }
}

fn emit(app: &AppHandle, progress: DiskBenchProgress) {
    let _ = app.emit("diskbench://progress", progress);
}

#[tauri::command]
pub fn start_disk_bench(
    app: AppHandle,
    state: tauri::State<'_, Arc<DiskBenchState>>,
) -> Result<(), String> {
    if state.running.swap(true, Ordering::SeqCst) {
        return Err(crate::i18n::tr("磁盘测速正在进行中", "A disk test is already running").to_string());
    }
    let state = Arc::clone(state.inner());
    let app_for_task = app.clone();
    std::thread::spawn(move || {
        let outcome = run_bench(|read_mbps, write_mbps| {
            emit(
                &app_for_task,
                DiskBenchProgress::Running {
                    read_mbps,
                    write_mbps,
                },
            );
        });
        match outcome {
            Ok(entry) => {
                if let Some(metrics) = app.try_state::<Arc<crate::metrics::MetricsState>>() {
                    metrics.push_disk_test(entry.clone());
                }
                emit(&app, DiskBenchProgress::Done { result: entry });
            }
            Err(error) => emit(&app, DiskBenchProgress::Error { error }),
        }
        state.running.store(false, Ordering::SeqCst);
    });
    Ok(())
}

fn run_bench(mut on_rates: impl FnMut(f64, f64)) -> Result<DiskHistoryEntry, String> {
    let dir = std::env::temp_dir();
    let path = dir.join(format!(
        "mymacpulse-diskbench-{}-{}.bin",
        std::process::id(),
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis())
            .unwrap_or(0)
    ));
    let block = vec![0x5au8; BLOCK_SIZE as usize];

    // Write pass.
    let write_start = Instant::now();
    let mut written: u64 = 0;
    {
        let mut file = std::fs::File::create(&path).map_err(|e| {
            tr_format!(
                "创建测速临时文件失败：{e}",
                "Could not create temporary disk test file: {e}"
            )
        })?;
        while written < MAX_BYTES {
            let n = BLOCK_SIZE.min(MAX_BYTES - written) as usize;
            file.write_all(&block[..n]).map_err(|e| {
                tr_format!("写入测速数据失败：{e}", "Writing disk test data failed: {e}")
            })?;
            written += n as u64;
            let elapsed = write_start.elapsed().as_secs_f64();
            let write_mbps = written as f64 / 1_048_576.0 / elapsed.max(0.001);
            if elapsed >= MIN_SECONDS {
                on_rates(0.0, write_mbps);
                if elapsed > MAX_SECONDS {
                    break;
                }
            }
        }
        file.sync_all().map_err(|e| {
            tr_format!("刷新测速数据失败：{e}", "Flushing disk test data failed: {e}")
        })?;
    }
    let write_mbps = written as f64 / 1_048_576.0 / write_start.elapsed().as_secs_f64().max(0.001);
    on_rates(0.0, write_mbps);

    // Read pass.
    let read_start = Instant::now();
    let mut read: u64 = 0;
    {
        let mut file = std::fs::File::open(&path).map_err(|e| {
            tr_format!(
                "读取测速临时文件失败：{e}",
                "Could not open temporary disk test file: {e}"
            )
        })?;
        let mut buf = vec![0u8; BLOCK_SIZE as usize];
        while read < written {
            let want = (written - read).min(BLOCK_SIZE) as usize;
            let mut got = 0;
            while got < want {
                let n = file.read(&mut buf[got..want]).map_err(|e| {
                    tr_format!("读取测速数据失败：{e}", "Reading disk test data failed: {e}")
                })?;
                if n == 0 {
                    break;
                }
                got += n;
            }
            if got == 0 {
                break;
            }
            read += got as u64;
            let elapsed = read_start.elapsed().as_secs_f64();
            let read_mbps = read as f64 / 1_048_576.0 / elapsed.max(0.001);
            if elapsed >= MIN_SECONDS {
                on_rates(read_mbps, write_mbps);
            }
        }
    }
    let read_mbps = read as f64 / 1_048_576.0 / read_start.elapsed().as_secs_f64().max(0.001);
    let _ = std::fs::remove_file(&path);
    on_rates(read_mbps, write_mbps);

    let timestamp_ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    Ok(DiskHistoryEntry {
        timestamp_ms,
        read_bytes_per_sec: read_mbps * 1_048_576.0,
        write_bytes_per_sec: write_mbps * 1_048_576.0,
    })
}

#[allow(dead_code)]
fn _assert_io_error_is_send(_: io::Error) {}
