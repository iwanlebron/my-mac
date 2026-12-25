use crate::env_path::{command_with_env, home_dir, resolve_binary};
use crate::i18n::tr;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Arc;
use std::time::{Duration, Instant, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, State};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::sync::Mutex;

const DEFAULT_MLX_PORT: u16 = 8080;

#[derive(Debug, Clone, Serialize)]
pub struct LocalAiModel {
    pub id: String,
    pub size_bytes: u64,
    pub local_path: String,
    pub last_modified_ms: u64,
    pub is_active: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct MlxServerStatus {
    pub running: bool,
    pub pid: Option<u32>,
    pub model: Option<String>,
    pub port: u16,
    pub endpoint: String,
    pub memory_bytes: u64,
    pub managed_by_app: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct LocalAiOverview {
    pub installed: bool,
    pub mlx_server_path: Option<String>,
    pub mlx_generate_path: Option<String>,
    pub uv_path: Option<String>,
    pub cache_dir: String,
    pub system_memory_bytes: u64,
    pub total_size_bytes: u64,
    pub models: Vec<LocalAiModel>,
    pub server: MlxServerStatus,
}

#[derive(Debug, Clone, Serialize)]
pub struct LocalAiLogEvent {
    pub action: String,
    pub line: String,
    pub stream: String,
    pub done: bool,
    pub exit_code: Option<i32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LocalAiChatMessage {
    pub role: String,
    pub content: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct LocalAiChatDeltaEvent {
    pub request_id: String,
    pub delta: String,
    pub done: bool,
    pub error: Option<String>,
    pub ttft_ms: Option<u64>,
    pub tokens_per_sec: Option<f64>,
    pub total_tokens: Option<u64>,
}

#[derive(Debug, Clone, Serialize)]
pub struct RemoteMlxModel {
    pub id: String,
    pub downloads: u64,
    pub likes: u64,
    pub estimated_size_gb: Option<f64>,
    pub estimated_ram_gb: Option<u32>,
    pub params_label: Option<String>,
}

#[derive(Debug, Clone)]
struct ManagedServer {
    pid: u32,
    model: String,
    port: u16,
}

pub struct LocalAiState {
    managed_server: Arc<Mutex<Option<ManagedServer>>>,
    task_lock: Arc<Mutex<()>>,
    active_chat_pid: Arc<Mutex<Option<u32>>>,
}

impl LocalAiState {
    pub fn new() -> Arc<Self> {
        Arc::new(Self {
            managed_server: Arc::new(Mutex::new(None)),
            task_lock: Arc::new(Mutex::new(())),
            active_chat_pid: Arc::new(Mutex::new(None)),
        })
    }

    pub fn shutdown_sync(&self) {
        if let Ok(mut guard) = self.managed_server.try_lock() {
            if let Some(srv) = guard.take() {
                unsafe {
                    libc::kill(srv.pid as libc::pid_t, libc::SIGTERM);
                }
            }
        }
    }
}

fn find_mlx_server() -> Option<PathBuf> {
    resolve_binary(
        "mlx_lm.server",
        &[
            "~/.local/bin/mlx_lm.server",
            "/opt/homebrew/bin/mlx_lm.server",
            "/usr/local/bin/mlx_lm.server",
        ],
    )
}

fn find_mlx_generate() -> Option<PathBuf> {
    resolve_binary(
        "mlx_lm.generate",
        &[
            "~/.local/bin/mlx_lm.generate",
            "/opt/homebrew/bin/mlx_lm.generate",
            "/usr/local/bin/mlx_lm.generate",
        ],
    )
}

fn find_uv() -> Option<PathBuf> {
    resolve_binary(
        "uv",
        &[
            "~/.local/bin/uv",
            "/opt/homebrew/bin/uv",
            "/usr/local/bin/uv",
        ],
    )
}

fn hf_hub_cache_dir() -> PathBuf {
    if let Ok(hub_cache) = std::env::var("HF_HUB_CACHE") {
        if !hub_cache.trim().is_empty() {
            return PathBuf::from(hub_cache);
        }
    }
    if let Ok(hf_home) = std::env::var("HF_HOME") {
        if !hf_home.trim().is_empty() {
            return PathBuf::from(hf_home).join("hub");
        }
    }
    home_dir().join(".cache/huggingface/hub")
}

fn model_dir_size_bytes(path: &Path) -> u64 {
    let mut total = 0u64;
    let Ok(entries) = std::fs::read_dir(path) else {
        return 0;
    };
    for entry in entries.flatten() {
        let p = entry.path();
        // Follow symlinks so huggingface-hub 2.x shared ../../blobs/<xx>/<hash> targets are counted
        let Ok(meta) = std::fs::metadata(&p) else {
            continue;
        };
        if meta.is_dir() {
            total = total.saturating_add(model_dir_size_bytes(&p));
        } else {
            total = total.saturating_add(meta.len());
        }
    }
    total
}

fn is_valid_mlx_snapshot(snapshots_dir: &Path) -> bool {
    let Ok(revs) = std::fs::read_dir(snapshots_dir) else {
        return false;
    };
    for rev in revs.flatten() {
        let rev_path = rev.path();
        if !rev_path.is_dir() {
            continue;
        }
        let has_config = rev_path.join("config.json").exists();
        if !has_config {
            continue;
        }
        if let Ok(files) = std::fs::read_dir(&rev_path) {
            for f in files.flatten() {
                let name = f.file_name();
                let name_str = name.to_string_lossy();
                if name_str.ends_with(".safetensors") || name_str.ends_with(".npz") {
                    return true;
                }
            }
        }
    }
    false
}

fn dir_mtime_ms(path: &Path) -> u64 {
    std::fs::metadata(path)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn scan_cached_models(active_model: Option<&str>) -> (Vec<LocalAiModel>, u64) {
    let cache_dir = hf_hub_cache_dir();
    let Ok(entries) = std::fs::read_dir(&cache_dir) else {
        return (Vec::new(), 0);
    };

    let mut models = Vec::new();
    let mut total_bytes = 0u64;

    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_dir() {
            continue;
        }
        let Some(name) = path.file_name().and_then(|s| s.to_str()) else {
            continue;
        };
        let Some(rest) = name.strip_prefix("models--") else {
            continue;
        };
        let Some((org, repo)) = rest.split_once("--") else {
            continue;
        };
        if org.is_empty() || repo.is_empty() {
            continue;
        }
        let snapshots_dir = path.join("snapshots");
        if !is_valid_mlx_snapshot(&snapshots_dir) {
            continue;
        }

        let blobs_dir = path.join("blobs");
        let size_bytes = if blobs_dir.is_dir() {
            model_dir_size_bytes(&blobs_dir)
        } else {
            model_dir_size_bytes(&path)
        };
        let id = format!("{org}/{repo}");
        let last_modified_ms = dir_mtime_ms(&snapshots_dir).max(dir_mtime_ms(&path));
        let is_active = active_model.map(|m| m == id).unwrap_or(false);
        total_bytes = total_bytes.saturating_add(size_bytes);
        models.push(LocalAiModel {
            id,
            size_bytes,
            local_path: path.to_string_lossy().into_owned(),
            last_modified_ms,
            is_active,
        });
    }

    models.sort_by(|a, b| {
        b.is_active
            .cmp(&a.is_active)
            .then_with(|| b.last_modified_ms.cmp(&a.last_modified_ms))
            .then_with(|| a.id.cmp(&b.id))
    });
    (models, total_bytes)
}

fn is_pid_alive(pid: u32) -> bool {
    unsafe { libc::kill(pid as libc::pid_t, 0) == 0 }
}

fn get_pid_rss_bytes(pid: u32) -> u64 {
    let out = std::process::Command::new("/bin/ps")
        .args(["-o", "rss=", "-p", &pid.to_string()])
        .output();
    match out {
        Ok(o) if o.status.success() => String::from_utf8_lossy(&o.stdout)
            .trim()
            .parse::<u64>()
            .unwrap_or(0)
            .saturating_mul(1024),
        _ => 0,
    }
}

fn detect_external_mlx_server() -> Option<(u32, Option<String>, u16)> {
    let out = std::process::Command::new("/usr/bin/pgrep")
        .args(["-fl", "mlx_lm.server"])
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&out.stdout);
    for line in text.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let mut parts = trimmed.splitn(2, char::is_whitespace);
        let pid_str = parts.next()?.trim();
        let cmd = parts.next().unwrap_or("");
        if cmd.contains("pgrep") || !cmd.contains("mlx_lm.server") {
            continue;
        }
        let Ok(pid) = pid_str.parse::<u32>() else {
            continue;
        };
        let tokens: Vec<&str> = cmd.split_whitespace().collect();
        let mut model: Option<String> = None;
        let mut port: u16 = DEFAULT_MLX_PORT;
        let mut i = 0;
        while i < tokens.len() {
            if tokens[i] == "--model" && i + 1 < tokens.len() {
                model = Some(tokens[i + 1].to_string());
                i += 2;
                continue;
            }
            if let Some(m) = tokens[i].strip_prefix("--model=") {
                model = Some(m.to_string());
            } else if tokens[i] == "--port" && i + 1 < tokens.len() {
                if let Ok(p) = tokens[i + 1].parse::<u16>() {
                    port = p;
                }
                i += 2;
                continue;
            } else if let Some(p_str) = tokens[i].strip_prefix("--port=") {
                if let Ok(p) = p_str.parse::<u16>() {
                    port = p;
                }
            }
            i += 1;
        }
        return Some((pid, model, port));
    }
    None
}

async fn current_server_status(state: &LocalAiState) -> MlxServerStatus {
    let mut managed_guard = state.managed_server.lock().await;
    if let Some(srv) = managed_guard.clone() {
        if is_pid_alive(srv.pid) {
            let mem = get_pid_rss_bytes(srv.pid);
            return MlxServerStatus {
                running: true,
                pid: Some(srv.pid),
                model: Some(srv.model),
                port: srv.port,
                endpoint: format!("http://127.0.0.1:{}", srv.port),
                memory_bytes: mem,
                managed_by_app: true,
            };
        } else {
            *managed_guard = None;
        }
    }
    drop(managed_guard);

    if let Some((pid, model, port)) = detect_external_mlx_server() {
        let mem = get_pid_rss_bytes(pid);
        return MlxServerStatus {
            running: true,
            pid: Some(pid),
            model,
            port,
            endpoint: format!("http://127.0.0.1:{port}"),
            memory_bytes: mem,
            managed_by_app: false,
        };
    }

    MlxServerStatus {
        running: false,
        pid: None,
        model: None,
        port: DEFAULT_MLX_PORT,
        endpoint: format!("http://127.0.0.1:{DEFAULT_MLX_PORT}"),
        memory_bytes: 0,
        managed_by_app: false,
    }
}

fn validate_model_id(model: &str) -> Result<String, String> {
    let trimmed = model.trim();
    if trimmed.is_empty() {
        return Err(tr("模型名称不能为空", "Model ID cannot be empty").to_string());
    }
    let parts: Vec<&str> = trimmed.split('/').collect();
    if parts.len() != 2 || parts[0].is_empty() || parts[1].is_empty() {
        return Err(tr(
            "模型名称格式应为 org/repo，例如 mlx-community/Qwen2.5-0.5B-Instruct-4bit",
            "Model ID must be in org/repo format, e.g. mlx-community/Qwen2.5-0.5B-Instruct-4bit",
        )
        .to_string());
    }
    if trimmed.contains("..")
        || !trimmed
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '/' | '-' | '_' | '.'))
    {
        return Err(tr("模型名称包含非法字符", "Model ID contains invalid characters").to_string());
    }
    Ok(trimmed.to_string())
}

fn emit_log(app: &AppHandle, action: &str, line: impl Into<String>, stream: &str, done: bool, exit_code: Option<i32>) {
    let _ = app.emit(
        "local-ai://log",
        LocalAiLogEvent {
            action: action.to_string(),
            line: line.into(),
            stream: stream.to_string(),
            done,
            exit_code,
        },
    );
}

fn system_total_memory_bytes() -> u64 {
    let mut mem: u64 = 0;
    let mut size = std::mem::size_of::<u64>();
    let name = b"hw.memsize\0";
    let ret = unsafe {
        libc::sysctlbyname(
            name.as_ptr() as *const libc::c_char,
            &mut mem as *mut u64 as *mut libc::c_void,
            &mut size,
            std::ptr::null_mut(),
            0,
        )
    };
    if ret == 0 { mem } else { 0 }
}

#[tauri::command]
pub async fn get_local_ai_overview(
    state: State<'_, Arc<LocalAiState>>,
) -> Result<LocalAiOverview, String> {
    let server = current_server_status(&state).await;
    let active_model = server.model.clone();
    let (models, total_size_bytes) =
        tokio::task::spawn_blocking(move || scan_cached_models(active_model.as_deref()))
            .await
            .map_err(|e| e.to_string())?;

    let mlx_server_path = find_mlx_server();
    let mlx_generate_path = find_mlx_generate();
    let uv_path = find_uv();

    Ok(LocalAiOverview {
        installed: mlx_server_path.is_some() && mlx_generate_path.is_some(),
        mlx_server_path: mlx_server_path.map(|p| p.to_string_lossy().into_owned()),
        mlx_generate_path: mlx_generate_path.map(|p| p.to_string_lossy().into_owned()),
        uv_path: uv_path.map(|p| p.to_string_lossy().into_owned()),
        cache_dir: hf_hub_cache_dir().to_string_lossy().into_owned(),
        system_memory_bytes: system_total_memory_bytes(),
        total_size_bytes,
        models,
        server,
    })
}

async fn stop_existing_server_inner(state: &LocalAiState) {
    let mut target_pid: Option<u32> = None;
    {
        let mut guard = state.managed_server.lock().await;
        if let Some(srv) = guard.take() {
            target_pid = Some(srv.pid);
        }
    }
    if target_pid.is_none() {
        if let Some((pid, _, _)) = detect_external_mlx_server() {
            target_pid = Some(pid);
        }
    }
    if let Some(pid) = target_pid {
        unsafe {
            libc::kill(pid as libc::pid_t, libc::SIGTERM);
        }
        for _ in 0..20 {
            if !is_pid_alive(pid) {
                break;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        if is_pid_alive(pid) {
            unsafe {
                libc::kill(pid as libc::pid_t, libc::SIGKILL);
            }
        }
    }
}

#[tauri::command]
pub async fn stop_mlx_server(
    app: AppHandle,
    state: State<'_, Arc<LocalAiState>>,
) -> Result<LocalAiOverview, String> {
    stop_existing_server_inner(&state).await;
    emit_log(
        &app,
        "stop_server",
        tr("已停止 MLX 本地推理服务并释放统一内存。", "Stopped MLX server and released unified memory."),
        "stdout",
        true,
        Some(0),
    );
    get_local_ai_overview(state).await
}

#[tauri::command]
pub async fn start_mlx_server(
    app: AppHandle,
    state: State<'_, Arc<LocalAiState>>,
    model: String,
    port: Option<u16>,
) -> Result<LocalAiOverview, String> {
    let model = validate_model_id(&model)?;
    let port = port.unwrap_or(DEFAULT_MLX_PORT);
    let server_bin = find_mlx_server().ok_or_else(|| {
        tr(
            "未检测到 mlx_lm.server，请先安装 mlx-lm",
            "mlx_lm.server not found. Please install mlx-lm first.",
        )
        .to_string()
    })?;

    stop_existing_server_inner(&state).await;

    emit_log(
        &app,
        "start_server",
        format!("$ mlx_lm.server --model {model} --host 127.0.0.1 --port {port}"),
        "stdout",
        false,
        None,
    );

    let mut cmd = command_with_env(&server_bin);
    cmd.args([
        "--model",
        &model,
        "--host",
        "127.0.0.1",
        "--port",
        &port.to_string(),
    ])
    .env("PYTHONUNBUFFERED", "1")
    .stdout(Stdio::piped())
    .stderr(Stdio::piped());

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("{}: {e}", tr("启动 mlx_lm.server 失败", "Failed to start mlx_lm.server")))?;

    let pid = child.id().ok_or_else(|| "Failed to read child PID".to_string())?;
    let stdout = child.stdout.take();
    let stderr = child.stderr.take();

    {
        let mut guard = state.managed_server.lock().await;
        *guard = Some(ManagedServer {
            pid,
            model: model.clone(),
            port,
        });
    }

    // Stream stdout & stderr in background while child runs
    if let Some(out) = stdout {
        let app_clone = app.clone();
        tauri::async_runtime::spawn(async move {
            let mut reader = BufReader::new(out).lines();
            while let Ok(Some(line)) = reader.next_line().await {
                if !line.trim().is_empty() {
                    emit_log(&app_clone, "server", line, "stdout", false, None);
                }
            }
        });
    }
    if let Some(err) = stderr {
        let app_clone = app.clone();
        tauri::async_runtime::spawn(async move {
            let mut reader = BufReader::new(err).lines();
            while let Ok(Some(line)) = reader.next_line().await {
                if !line.trim().is_empty() {
                    emit_log(&app_clone, "server", line, "stderr", false, None);
                }
            }
        });
    }

    let state_for_wait = Arc::clone(&state);
    let app_for_wait = app.clone();
    tauri::async_runtime::spawn(async move {
        let status = child.wait().await.ok();
        let mut guard = state_for_wait.managed_server.lock().await;
        if guard.as_ref().map(|s| s.pid) == Some(pid) {
            *guard = None;
        }
        emit_log(
            &app_for_wait,
            "server",
            tr("MLX 本地服务已退出。", "MLX server exited."),
            "stdout",
            true,
            status.and_then(|s| s.code()),
        );
    });

    // Wait up to 15s for the local HTTP port to accept connections
    let start = Instant::now();
    let mut ready = false;
    while start.elapsed() < Duration::from_secs(15) {
        if !is_pid_alive(pid) {
            return Err(tr(
                "MLX 服务启动失败并已退出，请查看下方终端日志",
                "MLX server exited unexpectedly during startup. Check the log drawer for details.",
            )
            .to_string());
        }
        let addr = std::net::SocketAddr::from(([127, 0, 0, 1], port));
        if std::net::TcpStream::connect_timeout(&addr, Duration::from_millis(200)).is_ok() {
            ready = true;
            break;
        }
        tokio::time::sleep(Duration::from_millis(250)).await;
    }

    if ready {
        emit_log(
            &app,
            "start_server",
            format!("MLX server listening on http://127.0.0.1:{port}"),
            "stdout",
            true,
            Some(0),
        );
    }

    get_local_ai_overview(state).await
}

#[tauri::command]
pub async fn pull_mlx_model(
    app: AppHandle,
    state: State<'_, Arc<LocalAiState>>,
    model: String,
) -> Result<(), String> {
    let model = validate_model_id(&model)?;
    let gen_bin = find_mlx_generate().ok_or_else(|| {
        tr(
            "未检测到 mlx_lm.generate，请先安装 mlx-lm",
            "mlx_lm.generate not found. Please install mlx-lm first.",
        )
        .to_string()
    })?;

    let lock = Arc::clone(&state.task_lock);
    let app_handle = app.clone();
    tauri::async_runtime::spawn(async move {
        let _guard = lock.lock().await;
        emit_log(
            &app_handle,
            "pull",
            format!("$ mlx_lm.generate --model {model} --prompt \"hi\" --max-tokens 1"),
            "stdout",
            false,
            None,
        );

        let mut cmd = command_with_env(&gen_bin);
        cmd.args(["--model", &model, "--prompt", "hi", "--max-tokens", "1"])
            .env("PYTHONUNBUFFERED", "1")
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());

        let Ok(mut child) = cmd.spawn() else {
            emit_log(
                &app_handle,
                "pull",
                tr("无法启动模型下载进程", "Could not spawn model download process"),
                "stderr",
                true,
                Some(-1),
            );
            return;
        };

        let out_task = child.stdout.take().map(|out| {
            let app_c = app_handle.clone();
            tauri::async_runtime::spawn(async move {
                let mut lines = BufReader::new(out).lines();
                while let Ok(Some(line)) = lines.next_line().await {
                    if !line.trim().is_empty() {
                        emit_log(&app_c, "pull", line, "stdout", false, None);
                    }
                }
            })
        });
        let err_task = child.stderr.take().map(|err| {
            let app_c = app_handle.clone();
            tauri::async_runtime::spawn(async move {
                let mut lines = BufReader::new(err).lines();
                while let Ok(Some(line)) = lines.next_line().await {
                    if !line.trim().is_empty() {
                        emit_log(&app_c, "pull", line, "stderr", false, None);
                    }
                }
            })
        });

        let status = child.wait().await.ok();
        if let Some(t) = out_task {
            let _ = t.await;
        }
        if let Some(t) = err_task {
            let _ = t.await;
        }
        let code = status.and_then(|s| s.code()).unwrap_or(-1);
        emit_log(
            &app_handle,
            "pull",
            if code == 0 {
                format!("{} {model}", tr("模型已就绪:", "Model ready:"))
            } else {
                format!("{} (exit {code})", tr("模型拉取失败", "Model pull failed"))
            },
            if code == 0 { "stdout" } else { "stderr" },
            true,
            Some(code),
        );
    });

    Ok(())
}

#[tauri::command]
pub async fn delete_mlx_model(
    state: State<'_, Arc<LocalAiState>>,
    model: String,
) -> Result<LocalAiOverview, String> {
    let model = validate_model_id(&model)?;
    let srv = current_server_status(&state).await;
    if srv.running && srv.model.as_deref() == Some(model.as_str()) {
        stop_existing_server_inner(&state).await;
    }

    let (org, repo) = model.split_once('/').unwrap();
    let target = hf_hub_cache_dir().join(format!("models--{org}--{repo}"));
    if target.is_dir() {
        std::fs::remove_dir_all(&target)
            .map_err(|e| format!("{}: {e}", tr("删除模型缓存失败", "Failed to delete model cache")))?;
    }
    get_local_ai_overview(state).await
}

#[tauri::command]
pub async fn install_mlx_lm(
    app: AppHandle,
    state: State<'_, Arc<LocalAiState>>,
) -> Result<(), String> {
    let uv_bin = find_uv().ok_or_else(|| {
        tr(
            "未检测到 uv，请先通过 Homebrew 安装 uv (brew install uv)",
            "uv not found. Install uv first (brew install uv).",
        )
        .to_string()
    })?;

    let lock = Arc::clone(&state.task_lock);
    let app_handle = app.clone();
    tauri::async_runtime::spawn(async move {
        let _guard = lock.lock().await;
        emit_log(
            &app_handle,
            "install",
            "$ uv tool install --python 3.12 mlx-lm",
            "stdout",
            false,
            None,
        );

        let mut cmd = command_with_env(&uv_bin);
        cmd.args(["tool", "install", "--python", "3.12", "mlx-lm"])
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());

        let Ok(mut child) = cmd.spawn() else {
            emit_log(
                &app_handle,
                "install",
                tr("无法启动 uv 安装进程", "Failed to launch uv install"),
                "stderr",
                true,
                Some(-1),
            );
            return;
        };

        let out_task = child.stdout.take().map(|out| {
            let app_c = app_handle.clone();
            tauri::async_runtime::spawn(async move {
                let mut lines = BufReader::new(out).lines();
                while let Ok(Some(line)) = lines.next_line().await {
                    if !line.trim().is_empty() {
                        emit_log(&app_c, "install", line, "stdout", false, None);
                    }
                }
            })
        });
        let err_task = child.stderr.take().map(|err| {
            let app_c = app_handle.clone();
            tauri::async_runtime::spawn(async move {
                let mut lines = BufReader::new(err).lines();
                while let Ok(Some(line)) = lines.next_line().await {
                    if !line.trim().is_empty() {
                        emit_log(&app_c, "install", line, "stderr", false, None);
                    }
                }
            })
        });

        let status = child.wait().await.ok();
        if let Some(t) = out_task {
            let _ = t.await;
        }
        if let Some(t) = err_task {
            let _ = t.await;
        }
        let code = status.and_then(|s| s.code()).unwrap_or(-1);
        emit_log(
            &app_handle,
            "install",
            if code == 0 {
                tr("mlx-lm 安装完成。", "mlx-lm installation complete.").to_string()
            } else {
                format!("{} (exit {code})", tr("mlx-lm 安装失败", "mlx-lm installation failed"))
            },
            if code == 0 { "stdout" } else { "stderr" },
            true,
            Some(code),
        );
    });

    Ok(())
}

#[tauri::command]
pub async fn cancel_local_ai_chat(state: State<'_, Arc<LocalAiState>>) -> Result<(), String> {
    let mut guard = state.active_chat_pid.lock().await;
    if let Some(pid) = guard.take() {
        unsafe {
            libc::kill(pid as libc::pid_t, libc::SIGTERM);
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn chat_local_ai(
    app: AppHandle,
    state: State<'_, Arc<LocalAiState>>,
    request_id: String,
    base_url: String,
    api_key: Option<String>,
    model: String,
    messages: Vec<LocalAiChatMessage>,
    max_tokens: Option<u32>,
) -> Result<(), String> {
    let trimmed_base = base_url.trim().trim_end_matches('/');
    if !trimmed_base.starts_with("http://") && !trimmed_base.starts_with("https://") {
        return Err(tr(
            "OpenAI 协议地址必须以 http:// 或 https:// 开头",
            "OpenAI base URL must start with http:// or https://",
        )
        .to_string());
    }
    let endpoint = if trimmed_base.ends_with("/chat/completions") {
        trimmed_base.to_string()
    } else if trimmed_base.ends_with("/v1") {
        format!("{trimmed_base}/chat/completions")
    } else {
        format!("{trimmed_base}/v1/chat/completions")
    };

    let body = serde_json::json!({
        "model": model,
        "messages": messages,
        "stream": true,
        "max_tokens": max_tokens.unwrap_or(1024),
        "temperature": 0.6
    });
    let body_bytes = serde_json::to_vec(&body).map_err(|e| e.to_string())?;
    let auth_header = api_key
        .map(|k| k.trim().to_string())
        .filter(|k| !k.is_empty())
        .map(|k| format!("Authorization: Bearer {k}"));

    let active_pid_ref = Arc::clone(&state.active_chat_pid);
    tauri::async_runtime::spawn(async move {
        let started = Instant::now();
        let mut first_token_ms: Option<u64> = None;
        let mut chunk_count: u64 = 0;
        let mut reported_tokens: Option<u64> = None;

        let mut cmd = tokio::process::Command::new("/usr/bin/curl");
        cmd.args([
            "-sS",
            "-N",
            "--no-buffer",
            "-X",
            "POST",
            &endpoint,
            "-H",
            "Content-Type: application/json",
        ]);
        if let Some(ref auth) = auth_header {
            cmd.args(["-H", auth]);
        }
        cmd.args(["--data-binary", "@-"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

        let mut child = match cmd.spawn() {
            Ok(c) => c,
            Err(e) => {
                let _ = app.emit(
                    "local-ai://chat-delta",
                    LocalAiChatDeltaEvent {
                        request_id,
                        delta: String::new(),
                        done: true,
                        error: Some(e.to_string()),
                        ttft_ms: None,
                        tokens_per_sec: None,
                        total_tokens: None,
                    },
                );
                return;
            }
        };

        let pid = child.id();
        {
            let mut guard = active_pid_ref.lock().await;
            *guard = pid;
        }

        if let Some(mut stdin) = child.stdin.take() {
            let _ = stdin.write_all(&body_bytes).await;
            let _ = stdin.shutdown().await;
        }

        let mut raw_error_lines = Vec::new();
        if let Some(stdout) = child.stdout.take() {
            let mut lines = BufReader::new(stdout).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                let trimmed = line.trim();
                if trimmed.is_empty() {
                    continue;
                }
                if let Some(payload) = trimmed.strip_prefix("data:") {
                    let data = payload.trim();
                    if data == "[DONE]" {
                        break;
                    }
                    if let Ok(json) = serde_json::from_str::<serde_json::Value>(data) {
                        if let Some(err_msg) = json
                            .get("error")
                            .and_then(|e| e.get("message").or(Some(e)))
                            .and_then(|v| v.as_str())
                        {
                            raw_error_lines.push(err_msg.to_string());
                            continue;
                        }
                        if let Some(usage_tokens) = json
                            .get("usage")
                            .and_then(|u| u.get("completion_tokens"))
                            .and_then(|v| v.as_u64())
                        {
                            reported_tokens = Some(usage_tokens);
                        }
                        if let Some(content) = json
                            .get("choices")
                            .and_then(|c| c.get(0))
                            .and_then(|c| c.get("delta"))
                            .and_then(|d| d.get("content"))
                            .and_then(|s| s.as_str())
                        {
                            if !content.is_empty() {
                                if first_token_ms.is_none() {
                                    first_token_ms = Some(started.elapsed().as_millis() as u64);
                                }
                                chunk_count += 1;
                                let _ = app.emit(
                                    "local-ai://chat-delta",
                                    LocalAiChatDeltaEvent {
                                        request_id: request_id.clone(),
                                        delta: content.to_string(),
                                        done: false,
                                        error: None,
                                        ttft_ms: first_token_ms,
                                        tokens_per_sec: None,
                                        total_tokens: None,
                                    },
                                );
                            }
                        }
                    }
                } else if trimmed.starts_with('{') {
                    // Non-SSE error response
                    if let Ok(json) = serde_json::from_str::<serde_json::Value>(trimmed) {
                        if let Some(msg) = json
                            .get("error")
                            .and_then(|e| e.get("message").or(Some(e)))
                            .and_then(|v| v.as_str())
                        {
                            raw_error_lines.push(msg.to_string());
                        }
                    }
                }
            }
        }

        let mut stderr_text = String::new();
        if let Some(stderr) = child.stderr.take() {
            let mut lines = BufReader::new(stderr).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                if !line.trim().is_empty() {
                    if !stderr_text.is_empty() {
                        stderr_text.push('\n');
                    }
                    stderr_text.push_str(&line);
                }
            }
        }

        let status = child.wait().await.ok();
        {
            let mut guard = active_pid_ref.lock().await;
            if *guard == pid {
                *guard = None;
            }
        }

        let elapsed_secs = started.elapsed().as_secs_f64();
        let total_tokens = reported_tokens.or(if chunk_count > 0 { Some(chunk_count) } else { None });
        let tokens_per_sec = total_tokens.and_then(|toks| {
            let gen_secs = first_token_ms
                .map(|ttft| (elapsed_secs - (ttft as f64 / 1000.0)).max(0.05))
                .unwrap_or_else(|| elapsed_secs.max(0.05));
            if toks > 0 {
                Some((toks as f64 / gen_secs * 10.0).round() / 10.0)
            } else {
                None
            }
        });

        let error = if !raw_error_lines.is_empty() {
            Some(raw_error_lines.join("; "))
        } else if !status.map(|s| s.success()).unwrap_or(false) && chunk_count == 0 {
            Some(if stderr_text.is_empty() {
                tr("请求本地 MLX 服务失败", "Local MLX server request failed").to_string()
            } else {
                stderr_text
            })
        } else {
            None
        };

        let _ = app.emit(
            "local-ai://chat-delta",
            LocalAiChatDeltaEvent {
                request_id,
                delta: String::new(),
                done: true,
                error,
                ttft_ms: first_token_ms,
                tokens_per_sec,
                total_tokens,
            },
        );
    });

    Ok(())
}

fn parse_params_b(model_id: &str) -> Option<f64> {
    let lower = model_id.to_ascii_lowercase();
    let bytes = lower.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i].is_ascii_digit() {
            let prev_ok = i == 0
                || matches!(bytes[i - 1], b'-' | b'_' | b'/' | b'e' | b'a');
            let start = i;
            let mut has_dot = false;
            while i < bytes.len() && (bytes[i].is_ascii_digit() || (!has_dot && bytes[i] == b'.')) {
                if bytes[i] == b'.' {
                    has_dot = true;
                }
                i += 1;
            }
            if prev_ok && i < bytes.len() && bytes[i] == b'b' {
                let next_ok = i + 1 == bytes.len()
                    || matches!(bytes[i + 1], b'-' | b'_' | b'.' | b'/');
                if next_ok {
                    if start > 0 && bytes[start - 1] == b'a' {
                        i += 1;
                        continue;
                    }
                    if let Ok(val) = lower[start..i].parse::<f64>() {
                        if (0.3..=1000.0).contains(&val) {
                            return Some(val);
                        }
                    }
                }
            }
        }
        i += 1;
    }
    None
}

#[tauri::command]
pub async fn fetch_latest_mlx_models() -> Result<Vec<RemoteMlxModel>, String> {
    let url = "https://huggingface.co/api/models?author=mlx-community&sort=trendingScore&direction=-1&limit=60";
    let output = tokio::process::Command::new("/usr/bin/curl")
        .args(["-sS", "--max-time", "10", url])
        .output()
        .await
        .map_err(|e| format!("{}: {e}", tr("拉取最新模型失败", "Failed to fetch latest models")))?;

    if !output.status.success() {
        return Err(tr("无法连接 Hugging Face 获取最新模型列表", "Could not reach Hugging Face API").to_string());
    }

    let raw: Vec<serde_json::Value> = serde_json::from_slice(&output.stdout)
        .map_err(|e| format!("{}: {e}", tr("解析模型列表失败", "Failed to parse model list")))?;

    let sys_mem_gb = (system_total_memory_bytes() as f64) / (1024.0 * 1024.0 * 1024.0);
    let excluded = [
        "whisper", "tts", "asr", "audio", "flux", "embed", "rerank", "ocr",
        "vl-", "-vl", "vision", "chatterbox", "kokoro", "speech", "music",
        "abliterated", "uncensored", "unbound",
    ];

    let mut items: Vec<(bool, f64, RemoteMlxModel)> = Vec::new();
    for entry in raw {
        let Some(id) = entry.get("id").and_then(|v| v.as_str()) else {
            continue;
        };
        let lower = id.to_ascii_lowercase();
        if !lower.contains("4bit") {
            continue;
        }
        if excluded.iter().any(|kw| lower.contains(kw)) {
            continue;
        }
        let downloads = entry.get("downloads").and_then(|v| v.as_u64()).unwrap_or(0);
        let likes = entry.get("likes").and_then(|v| v.as_u64()).unwrap_or(0);
        let trend = entry.get("trendingScore").and_then(|v| v.as_f64()).unwrap_or(0.0);

        let params_b = parse_params_b(id);
        let (est_size_gb, est_ram_gb, params_label) = match params_b {
            Some(p) => {
                let size = (p * 0.56 * 10.0).round() / 10.0;
                let ram = ((size * 1.2 + 1.0).ceil() as u32).max(1);
                let label = if (p - p.round()).abs() < 0.05 {
                    format!("{}B · 4-bit", p.round() as u32)
                } else {
                    format!("{p}B · 4-bit")
                };
                (Some(size), Some(ram), Some(label))
            }
            None => (None, None, Some("4-bit".to_string())),
        };

        let fits = est_ram_gb
            .map(|r| sys_mem_gb <= 0.0 || (r as f64) <= sys_mem_gb * 0.85)
            .unwrap_or(true);

        if let Some(r) = est_ram_gb {
            if sys_mem_gb > 0.0 && (r as f64) > sys_mem_gb * 1.25 {
                continue;
            }
        }

        items.push((
            fits,
            trend,
            RemoteMlxModel {
                id: id.to_string(),
                downloads,
                likes,
                estimated_size_gb: est_size_gb,
                estimated_ram_gb: est_ram_gb,
                params_label,
            },
        ));
    }

    items.sort_by(|a, b| {
        b.0.cmp(&a.0)
            .then_with(|| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal))
            .then_with(|| b.2.downloads.cmp(&a.2.downloads))
    });

    Ok(items.into_iter().take(16).map(|(_, _, m)| m).collect())
}
