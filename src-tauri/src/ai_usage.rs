use crate::i18n::{tr, tr_format};
use crate::env_path::{command_with_env, home_dir, resolve_binary};
use rusqlite::{Connection, OpenFlags};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs::File;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, Manager};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader as TokioBufReader};

pub const AI_QUOTA_REFRESH_INTERVAL_MS: u64 = 5 * 60 * 1000;
const AUTO_REFRESH_POLL_SLICE: Duration = Duration::from_secs(15);

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgyQuotaBucket {
    pub id: String,
    pub name: String,
    pub description: String,
    pub window: String,
    pub remaining_percent: f64,
    pub reset_time: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgyQuotaGroup {
    pub name: String,
    pub description: String,
    pub buckets: Vec<AgyQuotaBucket>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgyQuotaSnapshot {
    pub source: String,
    pub available: bool,
    pub groups: Vec<AgyQuotaGroup>,
    pub fetched_at_ms: u64,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GptQuotaWindow {
    pub window_minutes: u64,
    pub used_percent: f64,
    pub remaining_percent: f64,
    pub resets_at_epoch: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GptQuotaSnapshot {
    pub available: bool,
    pub source: String, // "live_rpc" | "cache" | "unavailable"
    pub plan_type: Option<String>,
    pub ordinary_usage_allowed: Option<bool>,
    pub primary: Option<GptQuotaWindow>,
    pub secondary: Option<GptQuotaWindow>,
    pub credits_balance: Option<String>,
    pub codex_in_path: bool,
    pub codex_binary_path: Option<String>,
    pub fetched_at_ms: u64,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct AiQuotasResponse {
    pub agy: AgyQuotaSnapshot,
    pub gpt: GptQuotaSnapshot,
}

#[derive(Debug, Clone, Default, Serialize)]
pub struct TokenWindowTotals {
    pub total_tokens: u64,
    pub input_tokens: u64,
    pub cache_read_tokens: u64,
    pub output_tokens: u64,
    pub session_count: usize,
}

#[derive(Debug, Clone, Serialize)]
pub struct ModelUsageItem {
    pub provider: String, // "AGY" | "GPT"
    pub model: String,
    pub total_tokens: u64,
    pub input_tokens: u64,
    pub cache_read_tokens: u64,
    pub output_tokens: u64,
}

#[derive(Debug, Clone, Serialize)]
pub struct ProjectUsageItem {
    pub project: String,
    pub full_path: String,
    pub total_tokens: u64,
    pub session_count: usize,
}

#[derive(Debug, Clone, Serialize)]
pub struct SessionUsageItem {
    pub provider: String,
    pub id: String,
    pub title: String,
    pub model: String,
    pub total_tokens: u64,
    pub updated_at_ms: u64,
}

#[derive(Debug, Clone, Serialize)]
pub struct AiTokenAnalytics {
    pub agy_today: TokenWindowTotals,
    pub agy_7d: TokenWindowTotals,
    pub agy_30d: TokenWindowTotals,
    pub agy_all: TokenWindowTotals,
    pub agy_cache_hit_rate: f64,
    pub gpt_today: TokenWindowTotals,
    pub gpt_7d: TokenWindowTotals,
    pub gpt_30d: TokenWindowTotals,
    pub gpt_all: TokenWindowTotals,
    pub model_breakdown: Vec<ModelUsageItem>,
    pub project_leaderboard: Vec<ProjectUsageItem>,
    pub recent_sessions: Vec<SessionUsageItem>,
}

#[derive(Debug, Clone)]
struct CachedTranscript {
    mtime_secs: u64,
    file_len: u64,
    conv_id: String,
    last_ts_ms: u64,
    primary_model: String,
    turns: Vec<(u64, String, u64, u64, u64)>, // (ts_ms, model, input, cache_read, output)
}

#[derive(Clone, Default, Serialize, Deserialize)]
pub struct QuotaCache {
    agy: Option<AgyQuotaSnapshot>,
    gpt: Option<GptQuotaSnapshot>,
}

impl QuotaCache {
    fn load(path: &Path) -> Self {
        std::fs::read(path)
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_default()
    }

    fn save(&self, path: &Path) -> std::io::Result<()> {
        let dir = path.parent().unwrap();
        std::fs::create_dir_all(dir)?;
        let mut tmp = tempfile::NamedTempFile::new_in(dir)?;
        serde_json::to_writer(&mut tmp, self)?;
        tmp.persist(path)?;
        Ok(())
    }

    fn fresh(self, now: u64, force_refresh: bool) -> Self {
        let reusable = |ts| !force_refresh && now.saturating_sub(ts) < AI_QUOTA_REFRESH_INTERVAL_MS;
        Self {
            agy: self.agy.filter(|q| reusable(q.fetched_at_ms)),
            gpt: self.gpt.filter(|q| reusable(q.fetched_at_ms)),
        }
    }

    // Keep only successful snapshots. A failed refresh must not advance the TTL.
    fn resolve(&mut self, mut agy: AgyQuotaSnapshot, mut gpt: GptQuotaSnapshot) -> AiQuotasResponse {
        if agy.available {
            if agy.source != "cache" {
                let mut snapshot = agy.clone();
                snapshot.source = "cache".into();
                self.agy = Some(snapshot);
            }
        } else if let Some(cached) = &self.agy {
            agy = AgyQuotaSnapshot {
                error: agy.error,
                ..cached.clone()
            };
        }

        if gpt.available {
            if gpt.source != "cache" {
                let mut snapshot = gpt.clone();
                snapshot.source = "cache".into();
                self.gpt = Some(snapshot);
            }
        } else if let Some(cached) = &self.gpt {
            gpt = GptQuotaSnapshot {
                error: gpt.error,
                codex_in_path: gpt.codex_in_path,
                codex_binary_path: gpt.codex_binary_path,
                ..cached.clone()
            };
        }

        AiQuotasResponse { agy, gpt }
    }
}

pub struct AiUsageState {
    cached_quotas: Mutex<QuotaCache>,
    cache_path: Option<PathBuf>,
    refresh_lock: tokio::sync::Mutex<()>,
    last_live_attempt_ms: Mutex<u64>,
    schedule_notify: tokio::sync::Notify,
    transcript_cache: Mutex<HashMap<PathBuf, CachedTranscript>>,
}

impl AiUsageState {
    pub fn new(cache_dir: Option<PathBuf>) -> Arc<Self> {
        let cache_path = cache_dir.map(|dir| dir.join("ai-quotas.json"));
        let cache = cache_path
            .as_deref()
            .map(QuotaCache::load)
            .unwrap_or_default();
        Arc::new(Self {
            cached_quotas: Mutex::new(cache),
            cache_path,
            refresh_lock: tokio::sync::Mutex::new(()),
            last_live_attempt_ms: Mutex::new(0),
            schedule_notify: tokio::sync::Notify::new(),
            transcript_cache: Mutex::new(HashMap::new()),
        })
    }

    fn next_refresh_due_ms(&self, now: u64) -> u64 {
        let cache = self
            .cached_quotas
            .lock()
            .map(|c| c.clone())
            .unwrap_or_default();
        let last_attempt = self.last_live_attempt_ms.lock().map(|t| *t).unwrap_or(0);
        compute_next_refresh_due_ms(&cache, last_attempt, now)
    }

    fn is_auto_refresh_due(&self, now: u64) -> bool {
        now >= self.next_refresh_due_ms(now)
    }
}

fn compute_next_refresh_due_ms(cache: &QuotaCache, last_live_attempt_ms: u64, now: u64) -> u64 {
    if last_live_attempt_ms > 0 {
        return last_live_attempt_ms
            .min(now)
            .saturating_add(AI_QUOTA_REFRESH_INTERVAL_MS);
    }
    let oldest_cached = [
        cache.agy.as_ref().map(|q| q.fetched_at_ms),
        cache.gpt.as_ref().map(|q| q.fetched_at_ms),
    ]
    .into_iter()
    .flatten()
    .min();
    match oldest_cached {
        Some(ts) => ts.min(now).saturating_add(AI_QUOTA_REFRESH_INTERVAL_MS),
        None => now.saturating_add(AI_QUOTA_REFRESH_INTERVAL_MS),
    }
}

struct RefreshingGuard {
    app: AppHandle,
}

impl RefreshingGuard {
    fn start(app: &AppHandle) -> Self {
        let _ = app.emit("ai://quotas-refreshing", true);
        Self { app: app.clone() }
    }
}

impl Drop for RefreshingGuard {
    fn drop(&mut self) {
        let _ = self.app.emit("ai://quotas-refreshing", false);
    }
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn parse_rfc3339_approx_ms(s: &str) -> u64 {
    // Parse YYYY-MM-DDTHH:MM:SS... UTC into Unix epoch ms using Howard Hinnant civil-from-days formula
    let bytes = s.as_bytes();
    if bytes.len() < 19 {
        return 0;
    }
    let parse_i64 = |range: std::ops::Range<usize>| -> Option<i64> {
        s.get(range)?.parse::<i64>().ok()
    };
    let (Some(y), Some(m), Some(d), Some(hh), Some(mm), Some(ss)) = (
        parse_i64(0..4),
        parse_i64(5..7),
        parse_i64(8..10),
        parse_i64(11..13),
        parse_i64(14..16),
        parse_i64(17..19),
    ) else {
        return 0;
    };
    let y_adj = if m <= 2 { y - 1 } else { y };
    let era = y_adj.div_euclid(400);
    let yoe = y_adj.rem_euclid(400);
    let m_adj = if m > 2 { m - 3 } else { m + 9 };
    let doy = (153 * m_adj + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146097 + doe - 719468;
    let secs = days * 86400 + hh * 3600 + mm * 60 + ss;
    secs.max(0) as u64 * 1000
}

fn find_agy() -> Option<PathBuf> {
    resolve_binary(
        "agy",
        &["~/.local/bin/agy", "/opt/homebrew/bin/agy", "/usr/local/bin/agy"],
    )
}

fn find_codex() -> Option<PathBuf> {
    resolve_binary(
        "codex",
        &[
            "~/.local/bin/codex",
            "/opt/homebrew/bin/codex",
            "/usr/local/bin/codex",
            "/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex",
        ],
    )
}

fn is_codex_in_standard_path() -> bool {
    let local = home_dir().join(".local/bin/codex");
    local.exists()
        || Path::new("/opt/homebrew/bin/codex").exists()
        || Path::new("/usr/local/bin/codex").exists()
}

async fn fetch_agy_quota() -> AgyQuotaSnapshot {
    let failed = |error: String| AgyQuotaSnapshot {
        source: "unavailable".into(),
        available: false,
        groups: Vec::new(),
        fetched_at_ms: now_ms(),
        error: Some(error),
    };
    let Some(agy_bin) = find_agy() else {
        return failed(tr("未找到 agy CLI (~/.local/bin/agy)", "agy CLI not found (~/.local/bin/agy)").into());
    };

    let mut cmd = command_with_env(&agy_bin);
    cmd.args(["usage", "--json"]).kill_on_drop(true);
    let out = match tokio::time::timeout(Duration::from_secs(25), cmd.output()).await {
        Ok(Ok(o)) if o.status.success() => o,
        Ok(Ok(o)) => {
            let stderr = String::from_utf8_lossy(&o.stderr);
            return failed(if stderr.trim().is_empty() {
                tr_format!("agy usage 执行失败 ({})", "agy usage failed ({})", o.status)
            } else {
                stderr.trim().to_string()
            });
        }
        Ok(Err(e)) => return failed(tr_format!("执行 agy usage 失败: {e}", "Could not run agy usage: {e}")),
        Err(_) => return failed(tr("agy usage 查询超时 (25s)", "agy usage timed out (25s)").into()),
    };

    let stdout_str = String::from_utf8_lossy(&out.stdout);
    let json_slice = stdout_str
        .find('{')
        .map(|idx| &stdout_str[idx..])
        .unwrap_or(&stdout_str);

    let root: serde_json::Value = match serde_json::from_str(json_slice) {
        Ok(v) => v,
        Err(e) => return failed(tr_format!("解析 agy usage JSON 失败: {e}", "Could not parse agy usage JSON: {e}")),
    };

    let mut groups = Vec::new();
    if let Some(arr) = root
        .get("command")
        .and_then(|c| c.get("data"))
        .and_then(|d| d.get("groups"))
        .and_then(|g| g.as_array())
    {
        for g in arr {
            let name = g
                .get("name")
                .and_then(|v| v.as_str())
                .unwrap_or("Unknown")
                .to_string();
            let description = g
                .get("description")
                .and_then(|v| v.as_str())
                .unwrap_or_default()
                .to_string();
            let mut buckets = Vec::new();
            if let Some(b_arr) = g.get("buckets").and_then(|v| v.as_array()) {
                for b in b_arr {
                    let frac = b
                        .get("remaining_fraction")
                        .and_then(|v| v.as_f64())
                        .unwrap_or(0.0);
                    buckets.push(AgyQuotaBucket {
                        id: b
                            .get("id")
                            .and_then(|v| v.as_str())
                            .unwrap_or_default()
                            .to_string(),
                        name: b
                            .get("name")
                            .and_then(|v| v.as_str())
                            .unwrap_or_default()
                            .to_string(),
                        description: b
                            .get("description")
                            .and_then(|v| v.as_str())
                            .unwrap_or_default()
                            .to_string(),
                        window: b
                            .get("window")
                            .and_then(|v| v.as_str())
                            .unwrap_or_default()
                            .to_string(),
                        remaining_percent: (frac * 100.0).clamp(0.0, 100.0),
                        reset_time: b
                            .get("reset_time")
                            .and_then(|v| v.as_str())
                            .filter(|s| !s.is_empty())
                            .map(|s| s.to_string()),
                    });
                }
            }
            buckets.sort_by_key(|b| {
                let w = b.window.to_ascii_lowercase();
                if w == "5h" {
                    0u8
                } else if w.contains("week") || w == "7d" {
                    2u8
                } else {
                    1u8
                }
            });
            groups.push(AgyQuotaGroup {
                name,
                description,
                buckets,
            });
        }
    }

    if !groups.iter().any(|group| !group.buckets.is_empty()) {
        return failed(tr("agy usage 未返回配额数据", "agy usage returned no quota data").into());
    }
    AgyQuotaSnapshot {
        source: "live_cli".into(),
        available: true,
        groups,
        fetched_at_ms: now_ms(),
        error: None,
    }
}

async fn fetch_gpt_quota_rpc(codex_bin: &Path) -> Result<GptQuotaSnapshot, String> {
    let mut cmd = command_with_env(codex_bin);
    cmd.args(["app-server", "--stdio"])
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null())
        .kill_on_drop(true);

    let mut child = cmd.spawn().map_err(|e| tr_format!("启动 codex app-server 失败: {e}", "Could not start codex app-server: {e}"))?;
    let mut stdin = child
        .stdin
        .take()
        .ok_or_else(|| tr("无法打开 codex stdin", "Could not open codex stdin").to_string())?;
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| tr("无法打开 codex stdout", "Could not open codex stdout").to_string())?;

    let payload = concat!(
        r#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"clientInfo":{"name":"mymac-pulse","version":""#,
        env!("CARGO_PKG_VERSION"),
        r#""}}}"#,
        "\n",
        r#"{"jsonrpc":"2.0","method":"initialized","params":{}}"#,
        "\n",
        r#"{"jsonrpc":"2.0","id":2,"method":"account/rateLimits/read","params":{}}"#,
        "\n"
    );
    stdin
        .write_all(payload.as_bytes())
        .await
        .map_err(|e| tr_format!("写入 JSON-RPC 失败: {e}", "Could not write JSON-RPC request: {e}"))?;
    let _ = stdin.flush().await;

    let mut lines = TokioBufReader::new(stdout).lines();
    let rpc_val = tokio::time::timeout(Duration::from_secs(8), async {
        for _ in 0..30 {
            if let Ok(Some(line)) = lines.next_line().await {
                if let Ok(val) = serde_json::from_str::<serde_json::Value>(&line) {
                    if val.get("id").and_then(|v| v.as_i64()) == Some(2) {
                        return Ok(val);
                    }
                }
            } else {
                break;
            }
        }
        Err(tr("未收到 account/rateLimits/read 响应", "No response to account/rateLimits/read").to_string())
    })
    .await
    .map_err(|_| tr("codex app-server 配额查询超时", "codex app-server quota request timed out").to_string())??;

    let _ = child.kill().await;

    let result = rpc_val
        .get("result")
        .ok_or_else(|| tr("RPC 响应缺少 result 字段", "Missing result in RPC response").to_string())?;
    let rl = result
        .get("rateLimits")
        .ok_or_else(|| tr("RPC 响应缺少 rateLimits 字段", "Missing rateLimits in RPC response").to_string())?;

    let parse_win = |obj: Option<&serde_json::Value>| -> Option<GptQuotaWindow> {
        let o = obj?;
        let used = o.get("usedPercent").and_then(|v| v.as_f64())?;
        let mins = o
            .get("windowDurationMins")
            .and_then(|v| v.as_u64())
            .unwrap_or(300);
        let resets_at = o.get("resetsAt").and_then(|v| v.as_u64());
        Some(GptQuotaWindow {
            window_minutes: mins,
            used_percent: used.clamp(0.0, 100.0),
            remaining_percent: (100.0 - used).clamp(0.0, 100.0),
            resets_at_epoch: resets_at,
        })
    };

    let primary = parse_win(rl.get("primary"));
    let secondary = parse_win(rl.get("secondary"));
    let credits_balance = rl
        .get("credits")
        .and_then(|c| c.get("balance"))
        .and_then(|v| v.as_str())
        .map(str::to_owned);
    if primary.is_none() && secondary.is_none() && credits_balance.is_none() {
        return Err(tr("Codex 未返回配额数据", "Codex returned no quota data").into());
    }

    Ok(GptQuotaSnapshot {
        available: true,
        source: "live_rpc".to_string(),
        plan_type: rl
            .get("planType")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string()),
        ordinary_usage_allowed: result
            .get("ordinaryUsageAllowed")
            .and_then(|v| v.as_bool()),
        primary,
        secondary,
        credits_balance,
        codex_in_path: is_codex_in_standard_path(),
        codex_binary_path: Some(codex_bin.to_string_lossy().into_owned()),
        fetched_at_ms: now_ms(),
        error: None,
    })
}

async fn fetch_gpt_quota() -> GptQuotaSnapshot {
    let codex_bin = find_codex();
    if let Some(ref bin) = codex_bin {
        if let Ok(snap) = fetch_gpt_quota_rpc(bin).await {
            return snap;
        }
    }

    GptQuotaSnapshot {
        available: false,
        source: "unavailable".to_string(),
        plan_type: None,
        ordinary_usage_allowed: None,
        primary: None,
        secondary: None,
        credits_balance: None,
        codex_in_path: is_codex_in_standard_path(),
        codex_binary_path: codex_bin.map(|p| p.to_string_lossy().into_owned()),
        fetched_at_ms: now_ms(),
        error: Some(tr("无法从 codex-cli 拉取实时配额，请确认已登录 ChatGPT / Codex", "Could not fetch quotas from codex-cli. Check that you are signed in to ChatGPT or Codex.").to_string()),
    }
}

#[tauri::command]
pub fn get_cached_ai_quotas(
    state: tauri::State<'_, Arc<AiUsageState>>,
) -> Result<QuotaCache, String> {
    state
        .cached_quotas
        .lock()
        .map(|c| c.clone())
        .map_err(|e| e.to_string())
}

pub async fn fetch_ai_quotas(
    app: &AppHandle,
    state: &Arc<AiUsageState>,
    force_refresh: bool,
) -> Result<AiQuotasResponse, String> {
    // The tray, scheduler and window share one refresh; reading the cache never waits on a CLI.
    let _refresh = state.refresh_lock.lock().await;
    let cached = state
        .cached_quotas
        .lock()
        .map_err(|e| e.to_string())?
        .clone()
        .fresh(now_ms(), force_refresh);
    let needs_live = cached.agy.is_none() || cached.gpt.is_none();
    let _refreshing_guard = needs_live.then(|| RefreshingGuard::start(app));

    let (agy, gpt) = tokio::join!(
        async {
            match cached.agy {
                Some(q) => q,
                None => fetch_agy_quota().await,
            }
        },
        async {
            match cached.gpt {
                Some(q) => q,
                None => fetch_gpt_quota().await,
            }
        }
    );
    let updated = agy.source == "live_cli" || gpt.source == "live_rpc";
    let response = {
        let mut cache = state.cached_quotas.lock().map_err(|e| e.to_string())?;
        let response = cache.resolve(agy, gpt);
        if updated {
            if let Some(path) = &state.cache_path {
                if let Err(e) = cache.save(path) {
                    eprintln!("保存 AI 配额缓存失败: {e}");
                }
            }
        }
        response
    };

    if needs_live {
        if let Ok(mut guard) = state.last_live_attempt_ms.lock() {
            *guard = now_ms();
        }
        state.schedule_notify.notify_one();
    }

    crate::tray::sync_quotas(app, response.clone());
    if needs_live {
        let _ = app.emit("ai://quotas-updated", &response);
    }
    Ok(response)
}

pub async fn sync_ai_quotas(app: &AppHandle, force_refresh: bool) {
    if let Some(state) = app.try_state::<Arc<AiUsageState>>() {
        let _ = fetch_ai_quotas(app, &state, force_refresh).await;
    }
}

pub fn nudge_auto_refresh_if_due(app: &AppHandle) {
    if let Some(state) = app.try_state::<Arc<AiUsageState>>() {
        if state.is_auto_refresh_due(now_ms()) {
            state.schedule_notify.notify_one();
        }
    }
}

pub fn spawn_auto_refresh_loop(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        // Initial sync on startup respects fresh (<5m) disk cache.
        sync_ai_quotas(&app, false).await;
        loop {
            let Some(state) = app.try_state::<Arc<AiUsageState>>() else {
                break;
            };
            let now = now_ms();
            let due_ms = state.next_refresh_due_ms(now);
            if now >= due_ms {
                let _ = fetch_ai_quotas(&app, &state, true).await;
                continue;
            }
            let remaining = Duration::from_millis(due_ms.saturating_sub(now));
            // Sleep in short slices so wall-clock jumps after macOS sleep/wake are noticed promptly.
            let slice = remaining.min(AUTO_REFRESH_POLL_SLICE);
            tokio::select! {
                _ = tokio::time::sleep(slice) => {}
                _ = state.schedule_notify.notified() => {}
            }
        }
    });
}

#[tauri::command]
pub async fn get_ai_quotas(
    app: AppHandle,
    state: tauri::State<'_, Arc<AiUsageState>>,
    force_refresh: bool,
) -> Result<AiQuotasResponse, String> {
    fetch_ai_quotas(&app, state.inner(), force_refresh).await
}

fn parse_agy_transcript(path: &Path, conv_id: String, mtime_secs: u64, file_len: u64) -> CachedTranscript {
    let mut turns = Vec::new();
    let mut last_ts_ms = mtime_secs * 1000;
    let mut primary_model = String::new();

    if let Ok(file) = File::open(path) {
        let reader = BufReader::new(file);
        for line in reader.lines().map_while(Result::ok) {
            if !line.contains("input_tokens") && !line.contains("output_tokens") {
                continue;
            }
            if let Ok(val) = serde_json::from_str::<serde_json::Value>(&line) {
                let input = val.get("input_tokens").and_then(|v| v.as_u64()).unwrap_or(0);
                let cache = val
                    .get("cache_read_tokens")
                    .and_then(|v| v.as_u64())
                    .unwrap_or(0);
                let output = val
                    .get("output_tokens")
                    .and_then(|v| v.as_u64())
                    .unwrap_or(0);
                if input == 0 && cache == 0 && output == 0 {
                    continue;
                }
                let model = val
                    .get("model")
                    .and_then(|v| v.as_str())
                    .unwrap_or("gemini")
                    .to_string();
                let ts_ms = val
                    .get("created_at")
                    .and_then(|v| v.as_str())
                    .map(parse_rfc3339_approx_ms)
                    .filter(|&t| t > 0)
                    .unwrap_or(mtime_secs * 1000);
                if ts_ms > last_ts_ms {
                    last_ts_ms = ts_ms;
                }
                primary_model = model.clone();
                turns.push((ts_ms, model, input, cache, output));
            }
        }
    }

    CachedTranscript {
        mtime_secs,
        file_len,
        conv_id,
        last_ts_ms,
        primary_model,
        turns,
    }
}

fn strip_reasoning_effort(model: &str) -> String {
    for suffix in ["-xhigh", "-high", "-medium", "-low"] {
        if let Some(base) = model.strip_suffix(suffix) {
            if !base.is_empty() {
                return base.to_string();
            }
        }
    }
    model.to_string()
}

fn collect_local_analytics(cache_mutex: &Mutex<HashMap<PathBuf, CachedTranscript>>) -> AiTokenAnalytics {
    let now = now_ms();
    let day_ms = 86_400_000u64;
    let today_cutoff = now.saturating_sub(day_ms);
    let d7_cutoff = now.saturating_sub(7 * day_ms);
    let d30_cutoff = now.saturating_sub(30 * day_ms);

    let mut agy_today = TokenWindowTotals::default();
    let mut agy_7d = TokenWindowTotals::default();
    let mut agy_30d = TokenWindowTotals::default();
    let mut agy_all = TokenWindowTotals::default();

    let mut gpt_today = TokenWindowTotals::default();
    let mut gpt_7d = TokenWindowTotals::default();
    let mut gpt_30d = TokenWindowTotals::default();
    let mut gpt_all = TokenWindowTotals::default();

    let mut model_map: HashMap<(String, String), (u64, u64, u64, u64)> = HashMap::new();
    let mut project_map: HashMap<String, (u64, usize)> = HashMap::new();
    let mut sessions: Vec<SessionUsageItem> = Vec::new();

    // 1. Scan AGY transcripts
    let brain_dir = home_dir().join(".gemini/antigravity/brain");
    if let Ok(entries) = std::fs::read_dir(&brain_dir) {
        let mut cache = cache_mutex.lock().unwrap_or_else(|e| e.into_inner());
        for entry in entries.flatten() {
            let conv_id = entry.file_name().to_string_lossy().into_owned();
            let transcript_path = entry.path().join(".system_generated/logs/transcript.jsonl");
            let Ok(meta) = std::fs::metadata(&transcript_path) else {
                continue;
            };
            let mtime_secs = meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map(|d| d.as_secs())
                .unwrap_or(0);
            let file_len = meta.len();

            let parsed = match cache.get(&transcript_path) {
                Some(c) if c.mtime_secs == mtime_secs && c.file_len == file_len => c.clone(),
                _ => {
                    let p = parse_agy_transcript(&transcript_path, conv_id.clone(), mtime_secs, file_len);
                    cache.insert(transcript_path.clone(), p.clone());
                    p
                }
            };

            if parsed.turns.is_empty() {
                continue;
            }
            let mut conv_total = 0u64;
            let mut hit_today = false;
            let mut hit_7d = false;
            let mut hit_30d = false;

            for (ts, model, input, cache_read, output) in &parsed.turns {
                let total = input + cache_read + output;
                conv_total += total;

                agy_all.total_tokens += total;
                agy_all.input_tokens += input;
                agy_all.cache_read_tokens += cache_read;
                agy_all.output_tokens += output;

                if *ts >= d30_cutoff {
                    hit_30d = true;
                    agy_30d.total_tokens += total;
                    agy_30d.input_tokens += input;
                    agy_30d.cache_read_tokens += cache_read;
                    agy_30d.output_tokens += output;
                }
                if *ts >= d7_cutoff {
                    hit_7d = true;
                    agy_7d.total_tokens += total;
                    agy_7d.input_tokens += input;
                    agy_7d.cache_read_tokens += cache_read;
                    agy_7d.output_tokens += output;
                }
                if *ts >= today_cutoff {
                    hit_today = true;
                    agy_today.total_tokens += total;
                    agy_today.input_tokens += input;
                    agy_today.cache_read_tokens += cache_read;
                    agy_today.output_tokens += output;
                }

                let m_entry = model_map
                    .entry(("AGY".to_string(), strip_reasoning_effort(model)))
                    .or_insert((0, 0, 0, 0));
                m_entry.0 += total;
                m_entry.1 += input;
                m_entry.2 += cache_read;
                m_entry.3 += output;
            }

            agy_all.session_count += 1;
            if hit_30d {
                agy_30d.session_count += 1;
            }
            if hit_7d {
                agy_7d.session_count += 1;
            }
            if hit_today {
                agy_today.session_count += 1;
            }

            sessions.push(SessionUsageItem {
                provider: "AGY".to_string(),
                id: parsed.conv_id.clone(),
                title: tr_format!("AGY 会话 {}", "AGY session {}", &parsed.conv_id[..parsed.conv_id.len().min(8)]),
                model: parsed.primary_model.clone(),
                total_tokens: conv_total,
                updated_at_ms: parsed.last_ts_ms,
            });
        }
    }

    let agy_input_pool = agy_all.input_tokens + agy_all.cache_read_tokens;
    let agy_cache_hit_rate = if agy_input_pool > 0 {
        (agy_all.cache_read_tokens as f64 / agy_input_pool as f64) * 100.0
    } else {
        0.0
    };

    // 2. Query Codex SQLite (strictly read-only)
    let codex_db = home_dir().join(".codex/state_5.sqlite");
    if codex_db.is_file() {
        if let Ok(conn) = Connection::open_with_flags(
            &codex_db,
            OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        ) {
            if let Ok(mut stmt) = conn.prepare(
                "SELECT id, COALESCE(title, ''), COALESCE(cwd, ''), COALESCE(model, 'codex'), COALESCE(tokens_used, 0), COALESCE(updated_at_ms, 0), COALESCE(updated_at, 0) FROM threads ORDER BY COALESCE(updated_at_ms, updated_at * 1000) DESC",
            ) {
                let rows = stmt.query_map([], |row| {
                    let id: String = row.get(0)?;
                    let title: String = row.get(1)?;
                    let cwd: String = row.get(2)?;
                    let model: String = row.get(3)?;
                    let tokens: i64 = row.get(4)?;
                    let updated_ms: i64 = row.get(5)?;
                    let updated_sec: i64 = row.get(6)?;
                    Ok((id, title, cwd, model, tokens.max(0) as u64, updated_ms, updated_sec))
                });
                if let Ok(iter) = rows {
                    for item in iter.flatten() {
                        let (id, title, cwd, model, tokens, updated_ms, updated_sec) = item;
                        let ts_ms = if updated_ms > 1_000_000_000_000 {
                            updated_ms as u64
                        } else if updated_sec > 1_000_000_000_000 {
                            updated_sec as u64
                        } else if updated_sec > 0 {
                            updated_sec as u64 * 1000
                        } else {
                            0
                        };

                        gpt_all.total_tokens += tokens;
                        gpt_all.session_count += 1;
                        if ts_ms >= d30_cutoff {
                            gpt_30d.total_tokens += tokens;
                            gpt_30d.session_count += 1;
                        }
                        if ts_ms >= d7_cutoff {
                            gpt_7d.total_tokens += tokens;
                            gpt_7d.session_count += 1;
                        }
                        if ts_ms >= today_cutoff {
                            gpt_today.total_tokens += tokens;
                            gpt_today.session_count += 1;
                        }

                        let model_label = if model.is_empty() {
                            "gpt-codex".to_string()
                        } else {
                            model
                        };
                        let m_entry = model_map
                            .entry(("GPT".to_string(), model_label.clone()))
                            .or_insert((0, 0, 0, 0));
                        m_entry.0 += tokens;

                        if !cwd.is_empty() {
                            let p_entry = project_map.entry(cwd.clone()).or_insert((0, 0));
                            p_entry.0 += tokens;
                            p_entry.1 += 1;
                        }

                        sessions.push(SessionUsageItem {
                            provider: "GPT".to_string(),
                            id,
                            title: if title.is_empty() {
                                tr("Codex 会话", "Codex session").to_string()
                            } else {
                                title
                            },
                            model: model_label,
                            total_tokens: tokens,
                            updated_at_ms: ts_ms,
                        });
                    }
                }
            }
        }
    }

    let mut model_breakdown: Vec<ModelUsageItem> = model_map
        .into_iter()
        .map(|((provider, model), (total, input, cache, output))| ModelUsageItem {
            provider,
            model,
            total_tokens: total,
            input_tokens: input,
            cache_read_tokens: cache,
            output_tokens: output,
        })
        .collect();
    model_breakdown.sort_by(|a, b| b.total_tokens.cmp(&a.total_tokens));

    let mut project_leaderboard: Vec<ProjectUsageItem> = project_map
        .into_iter()
        .map(|(full_path, (total_tokens, session_count))| {
            let project = Path::new(&full_path)
                .file_name()
                .map(|s| s.to_string_lossy().into_owned())
                .unwrap_or_else(|| full_path.clone());
            ProjectUsageItem {
                project,
                full_path,
                total_tokens,
                session_count,
            }
        })
        .collect();
    project_leaderboard.sort_by(|a, b| b.total_tokens.cmp(&a.total_tokens));
    project_leaderboard.truncate(12);

    sessions.sort_by(|a, b| b.updated_at_ms.cmp(&a.updated_at_ms));
    sessions.truncate(20);

    AiTokenAnalytics {
        agy_today,
        agy_7d,
        agy_30d,
        agy_all,
        agy_cache_hit_rate,
        gpt_today,
        gpt_7d,
        gpt_30d,
        gpt_all,
        model_breakdown,
        project_leaderboard,
        recent_sessions: sessions,
    }
}

#[tauri::command]
pub async fn get_ai_token_analytics(
    state: tauri::State<'_, Arc<AiUsageState>>,
) -> Result<AiTokenAnalytics, String> {
    let state_arc = Arc::clone(state.inner());
    tokio::task::spawn_blocking(move || collect_local_analytics(&state_arc.transcript_cache))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn link_codex_cli_to_path() -> Result<String, String> {
    let src = find_codex().ok_or_else(|| tr("未检测到本机 codex 二进制文件", "Codex binary not found").to_string())?;
    let target_dir = home_dir().join(".local/bin");
    std::fs::create_dir_all(&target_dir).map_err(|e| e.to_string())?;
    let dst = target_dir.join("codex");
    if dst.exists() || dst.symlink_metadata().is_ok() {
        return Ok(tr_format!("{} 已存在", "{} already exists", dst.display()));
    }
    #[cfg(unix)]
    std::os::unix::fs::symlink(&src, &dst).map_err(|e| tr_format!("创建软链失败: {e}", "Could not create symlink: {e}"))?;
    Ok(tr_format!("已创建软链: {} -> {}", "Created symlink: {} -> {}", dst.display(), src.display()))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn agy_result(ts: u64, ok: bool) -> AgyQuotaSnapshot {
        AgyQuotaSnapshot {
            available: ok,
            source: if ok { "live_cli" } else { "unavailable" }.into(),
            groups: if ok {
                vec![AgyQuotaGroup {
                    name: "Gemini".into(),
                    description: String::new(),
                    buckets: vec![AgyQuotaBucket {
                        id: "test".into(),
                        name: String::new(),
                        description: String::new(),
                        window: "5h".into(),
                        remaining_percent: 42.0,
                        reset_time: None,
                    }],
                }]
            } else {
                vec![]
            },
            fetched_at_ms: ts,
            error: (!ok).then(|| "timed out waiting for authentication".into()),
        }
    }

    fn gpt_result(ts: u64, ok: bool) -> GptQuotaSnapshot {
        GptQuotaSnapshot {
            available: ok,
            source: if ok { "live_rpc" } else { "unavailable" }.into(),
            plan_type: None,
            ordinary_usage_allowed: None,
            primary: ok.then_some(GptQuotaWindow {
                window_minutes: 300,
                used_percent: 100.0,
                remaining_percent: 0.0,
                resets_at_epoch: None,
            }),
            secondary: None,
            credits_balance: None,
            codex_in_path: ok,
            codex_binary_path: None,
            fetched_at_ms: ts,
            error: (!ok).then(|| "RPC timeout".into()),
        }
    }

    #[test]
    fn failed_refresh_preserves_last_success_for_each_provider() {
        let mut cache = QuotaCache::default();
        cache.resolve(agy_result(1, true), gpt_result(1, true));
        let partial = cache.resolve(agy_result(400_000, false), gpt_result(400_000, true));
        assert_eq!(partial.agy.source, "cache");
        assert!(partial.agy.available && partial.agy.error.is_some());
        assert_eq!(partial.agy.groups[0].buckets[0].remaining_percent, 42.0);
        assert_eq!(partial.agy.fetched_at_ms, 1);
        assert_eq!(partial.gpt.source, "live_rpc");

        let fresh = cache.clone().fresh(400_001, false);
        assert!(fresh.agy.is_none() && fresh.gpt.is_some());
        let forced = cache.clone().fresh(400_001, true);
        assert!(forced.agy.is_none() && forced.gpt.is_none());

        let both = cache.resolve(agy_result(400_002, false), gpt_result(400_002, false));
        assert_eq!(both.agy.fetched_at_ms, 1);
        assert_eq!(both.gpt.fetched_at_ms, 400_000);
        assert_eq!(both.gpt.source, "cache");
        assert_eq!(both.gpt.primary.unwrap().remaining_percent, 0.0);
        assert!(!both.gpt.codex_in_path);
        let recovered = cache.resolve(agy_result(400_003, true), gpt_result(400_003, false));
        assert_eq!(recovered.agy.source, "live_cli");
        assert!(recovered.agy.error.is_none());
        assert_eq!(cache.agy.unwrap().fetched_at_ms, 400_003);
    }

    #[test]
    fn disk_cache_survives_restart_and_does_not_store_failures() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("ai-quotas.json");
        std::fs::write(&path, b"invalid").unwrap();
        let mut cache = QuotaCache::load(&path);
        let missing = cache.resolve(agy_result(1, false), gpt_result(1, false));
        assert!(!missing.agy.available && !missing.gpt.available);
        assert!(missing.agy.error.is_some() && missing.gpt.error.is_some());
        assert!(cache.agy.is_none() && cache.gpt.is_none());

        cache.resolve(agy_result(2, true), gpt_result(2, false));
        cache.resolve(agy_result(3, false), gpt_result(3, true));
        cache.save(&path).unwrap();
        let restored = AiUsageState::new(Some(dir.path().to_path_buf()));
        let mut cache = restored.cached_quotas.lock().unwrap();
        assert!(cache.agy.as_ref().unwrap().error.is_none());
        let result = cache.resolve(agy_result(4, false), gpt_result(4, false));
        assert_eq!(result.agy.fetched_at_ms, 2);
        assert_eq!(result.gpt.fetched_at_ms, 3);
        assert!(result.agy.available && result.gpt.available);
    }

    #[test]
    fn auto_refresh_schedule_tracks_five_minute_interval() {
        let mut cache = QuotaCache::default();
        // Empty cache schedules 5 minutes from now
        assert_eq!(
            compute_next_refresh_due_ms(&cache, 0, 1_000_000),
            1_000_000 + AI_QUOTA_REFRESH_INTERVAL_MS
        );

        // Fresh disk cache schedules 5 minutes from oldest cached provider
        cache.resolve(agy_result(1_000_000, true), gpt_result(900_000, true));
        assert_eq!(
            compute_next_refresh_due_ms(&cache, 0, 1_100_000),
            900_000 + AI_QUOTA_REFRESH_INTERVAL_MS
        );

        // Once a live attempt happens (even if one provider fails), schedule 5 min from that attempt
        cache.resolve(agy_result(1_200_000, false), gpt_result(1_200_000, true));
        assert_eq!(
            compute_next_refresh_due_ms(&cache, 1_200_000, 1_205_000),
            1_200_000 + AI_QUOTA_REFRESH_INTERVAL_MS
        );

        // Clock moving backwards never produces an oversized wait
        assert_eq!(
            compute_next_refresh_due_ms(&cache, 2_000_000, 1_500_000),
            1_500_000 + AI_QUOTA_REFRESH_INTERVAL_MS
        );
    }

    #[test]
    fn strip_reasoning_effort_merges_effort_suffixes() {
        assert_eq!(strip_reasoning_effort("gemini-4-neon-xhigh"), "gemini-4-neon");
        assert_eq!(strip_reasoning_effort("gemini-4-neon-high"), "gemini-4-neon");
        assert_eq!(strip_reasoning_effort("gemini-4-neon-medium"), "gemini-4-neon");
        assert_eq!(strip_reasoning_effort("gemini-4-neon-low"), "gemini-4-neon");
        assert_eq!(
            strip_reasoning_effort("gemini-4-hydrogen-tiered-high"),
            "gemini-4-hydrogen-tiered"
        );
        assert_eq!(strip_reasoning_effort("gpt-6-astra"), "gpt-6-astra");
        assert_eq!(strip_reasoning_effort("mimo-v2-flash"), "mimo-v2-flash");
        assert_eq!(strip_reasoning_effort("-high"), "-high");
    }

    #[test]
    fn test_local_ai_analytics_reads_agy_and_codex() {
        let cache = Mutex::new(HashMap::new());
        let analytics = collect_local_analytics(&cache);
        assert!(
            analytics.agy_all.session_count > 0 || analytics.gpt_all.session_count > 0,
            "Should read local AGY transcripts or Codex SQLite threads"
        );
    }
}
