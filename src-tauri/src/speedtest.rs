use crate::i18n::{tr, tr_format};
use serde::{Deserialize, Serialize};
use std::collections::VecDeque;
use std::io;
use std::os::fd::{AsRawFd, FromRawFd, OwnedFd};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter};
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::{ChildStdout, Command};
use tokio_util::sync::CancellationToken;

#[derive(Clone, Serialize)]
#[serde(tag = "phase", rename_all = "snake_case")]
enum SpeedTestProgress {
    Running {
        download_mbps: f64,
        upload_mbps: f64,
    },
    Done {
        result: SpeedTestResult,
    },
    Cancelled,
    Error {
        error: String,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SpeedTestResult {
    pub id: u64,
    pub timestamp_ms: u64,
    pub ping_ms: Option<f64>,
    pub download_mbps: f64,
    pub upload_mbps: f64,
    pub responsiveness_rpm: Option<f64>,
    pub interface_name: Option<String>,
}

const SPEED_TEST_HISTORY_LIMIT: usize = 5;

pub struct SpeedTestState {
    cancel: Mutex<Option<CancellationToken>>,
    history: Mutex<VecDeque<SpeedTestResult>>,
    history_path: Option<PathBuf>,
}

impl SpeedTestState {
    /// `data_dir` is the app's persisted data directory (e.g. `app_data_dir()`).
    /// History is stored at `<data_dir>/speed-test-history.json` so it survives restarts.
    pub fn new(data_dir: Option<PathBuf>) -> Arc<Self> {
        let history_path = data_dir.map(|dir| dir.join("speed-test-history.json"));
        let history = history_path
            .as_deref()
            .map(|path| load_history(path, SPEED_TEST_HISTORY_LIMIT))
            .unwrap_or_default();
        Arc::new(Self {
            cancel: Mutex::new(None),
            history: Mutex::new(history),
            history_path,
        })
    }

    fn push_history(&self, item: SpeedTestResult) {
        if let Ok(mut guard) = self.history.lock() {
            while guard.len() >= SPEED_TEST_HISTORY_LIMIT {
                guard.pop_back();
            }
            guard.push_front(item);
            if let Some(path) = &self.history_path {
                if let Err(e) = save_history(path, &guard) {
                    eprintln!("保存测速历史失败: {e}");
                }
            }
        }
    }
}

fn load_history(path: &Path, limit: usize) -> VecDeque<SpeedTestResult> {
    let mut history: VecDeque<SpeedTestResult> = std::fs::read(path)
        .ok()
        .and_then(|bytes| serde_json::from_slice::<Vec<SpeedTestResult>>(&bytes).ok())
        .map(VecDeque::from)
        .unwrap_or_default();
    while history.len() > limit {
        history.pop_back();
    }
    history
}

fn save_history(path: &Path, history: &VecDeque<SpeedTestResult>) -> std::io::Result<()> {
    let dir = path
        .parent()
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "history path has no parent"))?;
    std::fs::create_dir_all(dir)?;
    let mut tmp = tempfile::NamedTempFile::new_in(dir)?;
    serde_json::to_writer(&mut tmp, history)?;
    tmp.persist(path)?;
    Ok(())
}

fn emit_progress(app: &AppHandle, progress: SpeedTestProgress) {
    let _ = app.emit("speedtest://progress", progress);
}

#[tauri::command]
pub fn get_speed_test_history(
    state: tauri::State<'_, Arc<SpeedTestState>>,
) -> Vec<SpeedTestResult> {
    state
        .history
        .lock()
        .map(|h| h.iter().cloned().collect())
        .unwrap_or_default()
}

#[tauri::command]
pub fn cancel_speed_test(app: AppHandle, state: tauri::State<'_, Arc<SpeedTestState>>) {
    if let Ok(mut current) = state.cancel.lock() {
        if let Some(token) = current.take() {
            token.cancel();
            emit_progress(&app, SpeedTestProgress::Cancelled);
        }
    }
}

#[tauri::command]
pub async fn start_speed_test(
    app: AppHandle,
    state: tauri::State<'_, Arc<SpeedTestState>>,
) -> Result<(), String> {
    let token = CancellationToken::new();
    let state = Arc::clone(state.inner());
    if let Some(prev) = state
        .cancel
        .lock()
        .map_err(|_| tr("无法启动测速", "Could not start speed test"))?
        .replace(token.clone())
    {
        prev.cancel();
    }

    tokio::spawn(async move {
        let test = run_network_quality(|download_mbps, upload_mbps| {
            if let Ok(_guard) = state.cancel.lock() {
                if !token.is_cancelled() {
                    emit_progress(
                        &app,
                        SpeedTestProgress::Running {
                            download_mbps,
                            upload_mbps,
                        },
                    );
                }
            }
        });
        let outcome = tokio::select! {
            biased;
            _ = token.cancelled() => return,
            result = test => result,
        };

        // A cancelled or superseded run must not overwrite the new run or its history.
        if let Ok(mut current) = state.cancel.lock() {
            if token.is_cancelled() {
                return;
            }
            *current = None;
            let progress = match outcome {
                Ok(result) => {
                    state.push_history(result.clone());
                    SpeedTestProgress::Done { result }
                }
                Err(error) => SpeedTestProgress::Error { error },
            };
            emit_progress(&app, progress);
        }
    });
    Ok(())
}

// networkQuality prints live rates only when stdout is a terminal. Keep its
// machine-readable report separate so each run needs just one speed test.
fn progress_terminal() -> io::Result<(ChildStdout, Stdio)> {
    let (mut master, mut slave) = (-1, -1);
    let null = std::ptr::null_mut();
    // SAFETY: openpty initializes both descriptors on success. Each is taken
    // into an OwnedFd exactly once, including on subsequent error paths.
    let (reader, writer) = unsafe {
        if libc::openpty(&mut master, &mut slave, null, null.cast(), null.cast()) != 0 {
            return Err(io::Error::last_os_error());
        }
        (OwnedFd::from_raw_fd(master), OwnedFd::from_raw_fd(slave))
    };
    for fd in [&reader, &writer] {
        // SAFETY: both descriptors are owned and live for the entire call.
        if unsafe { libc::fcntl(fd.as_raw_fd(), libc::F_SETFD, libc::FD_CLOEXEC) } < 0 {
            return Err(io::Error::last_os_error());
        }
    }
    Ok((ChildStdout::from_std(reader.into())?, writer.into()))
}

fn live_rates(frame: &str) -> Option<(f64, f64)> {
    fn rate(frame: &str, label: &str) -> Option<f64> {
        let mut fields = frame.split_once(label)?.1.split_whitespace();
        let value = fields.next()?.parse::<f64>().ok()?;
        let scale = match fields.next()?.trim_end_matches(',') {
            "Kbps" | "kbps" => 0.001,
            "Mbps" => 1.0,
            "Gbps" => 1000.0,
            _ => return None,
        };
        let mbps = value * scale;
        (mbps.is_finite() && mbps >= 0.0).then_some(mbps)
    }
    Some((rate(frame, "Downlink:")?, rate(frame, "Uplink:")?))
}

#[derive(Deserialize)]
struct QualityReport {
    dl_throughput: f64,
    ul_throughput: f64,
    base_rtt: Option<f64>,
    responsiveness: Option<f64>,
    dl_responsiveness: Option<f64>,
    ul_responsiveness: Option<f64>,
    interface_name: Option<String>,
}

fn parse_report(bytes: &[u8]) -> Result<SpeedTestResult, String> {
    let report: QualityReport =
        serde_json::from_slice(bytes).map_err(|e| tr_format!("Apple 测速结果不完整：{e}", "Incomplete Apple speed test results: {e}"))?;
    let ts = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64;
    Ok(SpeedTestResult {
        id: ts,
        timestamp_ms: ts,
        download_mbps: report.dl_throughput / 1_000_000.0,
        upload_mbps: report.ul_throughput / 1_000_000.0,
        ping_ms: report.base_rtt,
        responsiveness_rpm: report
            .responsiveness
            .or(report.dl_responsiveness)
            .or(report.ul_responsiveness),
        interface_name: report.interface_name,
    })
}

async fn run_network_quality(
    mut on_rates: impl FnMut(f64, f64),
) -> Result<SpeedTestResult, String> {
    let dir = tempfile::tempdir().map_err(|e| tr_format!("无法创建测速临时目录：{e}", "Could not create temporary speed test directory: {e}"))?;
    let report = dir.path().join("result.json");
    let (reader, writer) = progress_terminal().map_err(|e| tr_format!("无法读取实时速率：{e}", "Could not read live speeds: {e}"))?;
    let child = Command::new("/usr/bin/networkQuality")
        .args([format!("-c{}", report.display()), "-M".into(), "20".into()])
        .stdout(writer)
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .map_err(|e| tr_format!("无法启动 networkQuality：{e}", "Could not start networkQuality: {e}"))?;

    // Progress redraws use carriage returns, not newline-terminated lines.
    let mut frames = BufReader::new(reader).split(b'\r');
    let output = child.wait_with_output();
    tokio::pin!(output);
    let out = loop {
        tokio::select! {
            result = &mut output => break result,
            frame = frames.next_segment() => {
                let Ok(Some(frame)) = frame else { break output.await };
                if let Some((down, up)) = live_rates(&String::from_utf8_lossy(&frame)) {
                    if down > 0.0 || up > 0.0 {
                        on_rates(down, up);
                    }
                }
            }
        }
    }
    .map_err(|e| tr_format!("networkQuality 执行中断：{e}", "networkQuality interrupted: {e}"))?;
    if !out.status.success() {
        let message = String::from_utf8_lossy(&out.stderr);
        return Err(tr_format!(
            "Apple 测速失败（{}）{}",
            "Apple speed test failed ({}): {}",
            out.status,
            message.trim()
        ));
    }
    let bytes = tokio::fs::read(report)
        .await
        .map_err(|e| tr_format!("读取 Apple 测速结果失败：{e}", "Could not read Apple speed test results: {e}"))?;
    parse_report(&bytes)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_live_rates_separately_from_summary() {
        assert_eq!(
            live_rates("Downlink: 9.385 Mbps, 70 RPM - Uplink: 12.646 Mbps, 70 RPM"),
            Some((9.385, 12.646))
        );
        assert_eq!(
            live_rates("Downlink: 1.2 Gbps - Uplink: 450 Kbps"),
            Some((1200.0, 0.45))
        );
        assert_eq!(live_rates("Downlink capacity: 9.385 Mbps"), None);
        assert_eq!(live_rates("Downlink: 9.385 Mbps, 70 RPM - Uplink:"), None);
    }

    fn result(id: u64) -> SpeedTestResult {
        SpeedTestResult {
            id,
            timestamp_ms: id,
            ping_ms: Some(10.0),
            download_mbps: 100.0,
            upload_mbps: 50.0,
            responsiveness_rpm: Some(80.0),
            interface_name: Some("en0".into()),
        }
    }

    #[test]
    fn keeps_only_the_latest_five_results() {
        let state = SpeedTestState::new(None);
        for id in 1..=7 {
            state.push_history(result(id));
        }
        let ids: Vec<u64> = state.history.lock().unwrap().iter().map(|r| r.id).collect();
        assert_eq!(ids, vec![7, 6, 5, 4, 3]);
    }

    #[test]
    fn persists_history_across_restarts() {
        let dir = tempfile::tempdir().unwrap();
        {
            let state = SpeedTestState::new(Some(dir.path().to_path_buf()));
            for id in 1..=6 {
                state.push_history(result(id));
            }
        }
        let reloaded = SpeedTestState::new(Some(dir.path().to_path_buf()));
        let ids: Vec<u64> = reloaded.history.lock().unwrap().iter().map(|r| r.id).collect();
        assert_eq!(ids, vec![6, 5, 4, 3, 2]);
        assert_eq!(reloaded.history.lock().unwrap().front().unwrap().download_mbps, 100.0);
    }

    #[test]
    fn requires_both_final_rates_and_converts_bits_per_second() {
        let report = parse_report(br#"{"dl_throughput":13224134,"ul_throughput":352000,"base_rtt":23.5,"responsiveness":70}"#).unwrap();
        assert_eq!(
            (report.download_mbps, report.upload_mbps),
            (13.224134, 0.352)
        );
        assert_eq!(report.ping_ms, Some(23.5));
        assert_eq!(report.responsiveness_rpm, Some(70.0));
        assert!(parse_report(br#"{"dl_throughput":0}"#).is_err());
    }

    #[tokio::test]
    #[ignore = "runs a real Apple networkQuality bandwidth test"]
    async fn receives_live_rates_before_final_report() {
        let mut samples = Vec::new();
        let result = run_network_quality(|down, up| {
            println!("live Mbps: {down} / {up}");
            samples.push((down, up));
        })
        .await
        .unwrap();
        println!(
            "final Mbps: {} / {}",
            result.download_mbps, result.upload_mbps
        );
        assert!(samples.windows(2).any(|w| w[0].0 != w[1].0));
    }
}
