use crate::i18n::{tr, tr_format};
use crate::env_path::{command_with_env, resolve_binary};
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Emitter};
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio_util::sync::CancellationToken;

#[derive(Debug, Clone, Serialize)]
pub struct DockerContainer {
    pub id: String,
    pub name: String,
    pub image: String,
    pub state: String,
    pub status: String,
    pub ports: String,
    pub created: String,
    pub compose_project: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct DockerStats {
    pub id: String,
    pub name: String,
    pub cpu_perc: Option<String>,
    pub mem_usage: Option<String>,
    pub mem_perc: Option<String>,
    pub net_io: Option<String>,
    pub block_io: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct DockerComposeProject {
    pub name: String,
    pub status: String,
    pub config_files: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct DockerImage {
    pub id: String,
    pub repository: String,
    pub tag: String,
    pub size: String,
    pub created_since: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct DockerVolume {
    pub name: String,
    pub driver: String,
    pub mountpoint: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct DockerDiskUsage {
    pub kind: String,
    pub total_count: String,
    pub active: String,
    pub size: String,
    pub reclaimable: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct DockerEngine {
    #[serde(skip)]
    binary: Option<PathBuf>,
    pub has_docker: bool,
    pub has_orbstack: bool,
    pub has_docker_desktop: bool,
    pub running: bool,
    pub engine_name: String,
    pub server_version: String,
    pub running_count: u64,
    pub total: u64,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct DockerOverview {
    #[serde(flatten)]
    pub engine: DockerEngine,
    pub containers: Vec<DockerContainer>,
    pub compose_projects: Vec<DockerComposeProject>,
    pub images: Vec<DockerImage>,
    pub volumes: Vec<DockerVolume>,
}

#[derive(Debug, Clone, Serialize)]
pub struct DockerLogEvent {
    pub container: String,
    pub line: String,
    pub done: bool,
}

pub struct DockerState {
    log_cancel: Mutex<Option<CancellationToken>>,
}

impl DockerState {
    pub fn new() -> Arc<Self> {
        Arc::new(Self {
            log_cancel: Mutex::new(None),
        })
    }

    pub fn stop_logs(&self) {
        if let Ok(mut guard) = self.log_cancel.lock() {
            if let Some(tok) = guard.take() {
                tok.cancel();
            }
        }
    }

    fn set_log_token(&self, token: CancellationToken) {
        if let Ok(mut guard) = self.log_cancel.lock() {
            if let Some(prev) = guard.take() {
                prev.cancel();
            }
            *guard = Some(token);
        }
    }
}

fn find_docker() -> Option<PathBuf> {
    resolve_binary(
        "docker",
        &[
            "/usr/local/bin/docker",
            "~/.orbstack/bin/docker",
            "/opt/homebrew/bin/docker",
        ],
    )
}

fn find_orb() -> Option<PathBuf> {
    resolve_binary("orb", &["/usr/local/bin/orb", "~/.orbstack/bin/orb"])
}

fn parse_ndjson_or_array(raw: &str) -> Vec<serde_json::Value> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Vec::new();
    }
    if trimmed.starts_with('[') {
        if let Ok(serde_json::Value::Array(arr)) = serde_json::from_str(trimmed) {
            return arr;
        }
    }
    trimmed
        .lines()
        .filter_map(|l| serde_json::from_str::<serde_json::Value>(l.trim()).ok())
        .collect()
}

fn val_str(v: &serde_json::Value, key: &str) -> String {
    v.get(key)
        .and_then(|x| x.as_str())
        .unwrap_or_default()
        .to_string()
}

fn extract_compose_project(labels: &str) -> Option<String> {
    for part in labels.split(',') {
        if let Some(val) = part.trim().strip_prefix("com.docker.compose.project=") {
            if !val.is_empty() {
                return Some(val.to_string());
            }
        }
    }
    None
}

async fn run_docker_cmd(docker: &Path, args: &[&str], timeout_secs: u64) -> Option<String> {
    let mut cmd = command_with_env(docker);
    cmd.args(args).kill_on_drop(true);
    let res = tokio::time::timeout(Duration::from_secs(timeout_secs), cmd.output()).await;
    match res {
        Ok(Ok(out)) if out.status.success() => {
            Some(String::from_utf8_lossy(&out.stdout).to_string())
        }
        _ => None,
    }
}

pub async fn get_docker_engine() -> DockerEngine {
    let binary = find_docker();
    let has_orbstack = find_orb().is_some() || Path::new("/Applications/OrbStack.app").exists();
    let info = match &binary {
        Some(docker) => run_docker_cmd(docker, &["info", "--format", "json"], 4)
            .await
            .and_then(|raw| serde_json::from_str(&raw).ok()),
        None => None,
    };
    engine_status(binary, has_orbstack, info)
}

fn engine_status(
    binary: Option<PathBuf>,
    has_orbstack: bool,
    info: Option<serde_json::Value>,
) -> DockerEngine {
    let has_docker = binary.is_some();
    let running = info.is_some();
    let info = info.unwrap_or_default();
    let os = val_str(&info, "OperatingSystem");
    let engine_name = match (has_docker, running, has_orbstack) {
        (false, _, _) => "Not Installed",
        (_, false, true) => "OrbStack (Stopped)",
        (_, false, false) => "Docker (Stopped)",
        _ if !os.is_empty() => &os,
        (_, true, true) => "OrbStack",
        _ => "Docker Engine",
    };
    DockerEngine {
        binary,
        has_docker,
        has_orbstack,
        has_docker_desktop: Path::new("/Applications/Docker.app").exists(),
        running,
        engine_name: engine_name.to_string(),
        server_version: val_str(&info, "ServerVersion"),
        running_count: info["ContainersRunning"].as_u64().unwrap_or_default(),
        total: info["Containers"].as_u64().unwrap_or_default(),
        error: (!has_docker).then(|| tr("未检测到 docker CLI", "Docker CLI not detected").to_string()),
    }
}

#[tauri::command]
pub async fn get_docker_overview() -> DockerOverview {
    let engine = get_docker_engine().await;
    let Some(docker) = engine.binary.as_deref().filter(|_| engine.running) else {
        return DockerOverview {
            engine,
            containers: Vec::new(),
            compose_projects: Vec::new(),
            images: Vec::new(),
            volumes: Vec::new(),
        };
    };

    // The UI can render and control containers without waiting for stats or disk usage.
    let (ps_raw, compose_raw, images_raw, volumes_raw) = tokio::join!(
        run_docker_cmd(docker, &["ps", "-a", "--format", "json"], 6),
        run_docker_cmd(docker, &["compose", "ls", "--all", "--format", "json"], 6),
        run_docker_cmd(docker, &["images", "--no-trunc", "--format", "json"], 6),
        run_docker_cmd(docker, &["volume", "ls", "--format", "json"], 6),
    );

    let containers = ps_raw
        .map(|s| {
            parse_ndjson_or_array(&s)
                .into_iter()
                .map(|c| {
                    let id = val_str(&c, "ID");
                    let name = val_str(&c, "Names");
                    let labels = val_str(&c, "Labels");
                    DockerContainer {
                        id,
                        name,
                        image: val_str(&c, "Image"),
                        state: val_str(&c, "State"),
                        status: val_str(&c, "Status"),
                        ports: val_str(&c, "Ports"),
                        created: val_str(&c, "RunningFor"),
                        compose_project: extract_compose_project(&labels),
                    }
                })
                .collect()
        })
        .unwrap_or_default();

    let compose_projects = compose_raw
        .map(|s| {
            parse_ndjson_or_array(&s)
                .into_iter()
                .map(|p| DockerComposeProject {
                    name: val_str(&p, "Name"),
                    status: val_str(&p, "Status"),
                    config_files: val_str(&p, "ConfigFiles"),
                })
                .collect()
        })
        .unwrap_or_default();

    let images = images_raw
        .map(|s| {
            parse_ndjson_or_array(&s)
                .into_iter()
                .map(|i| DockerImage {
                    id: val_str(&i, "ID"),
                    repository: val_str(&i, "Repository"),
                    tag: val_str(&i, "Tag"),
                    size: val_str(&i, "Size"),
                    created_since: val_str(&i, "CreatedSince"),
                })
                .collect()
        })
        .unwrap_or_default();

    let volumes = volumes_raw
        .map(|s| {
            parse_ndjson_or_array(&s)
                .into_iter()
                .map(|v| DockerVolume {
                    name: val_str(&v, "Name"),
                    driver: val_str(&v, "Driver"),
                    mountpoint: val_str(&v, "Mountpoint"),
                })
                .collect()
        })
        .unwrap_or_default();

    DockerOverview {
        engine,
        containers,
        compose_projects,
        images,
        volumes,
    }
}

#[tauri::command]
pub async fn get_docker_stats() -> Vec<DockerStats> {
    let Some(docker) = find_docker() else {
        return Vec::new();
    };
    let raw = run_docker_cmd(&docker, &["stats", "--no-stream", "--format", "json"], 6).await;
    parse_ndjson_or_array(raw.as_deref().unwrap_or_default())
        .into_iter()
        .map(|item| DockerStats {
            id: val_str(&item, "ID"),
            name: val_str(&item, "Name"),
            cpu_perc: Some(val_str(&item, "CPUPerc")),
            mem_usage: Some(val_str(&item, "MemUsage")),
            mem_perc: Some(val_str(&item, "MemPerc")),
            net_io: Some(val_str(&item, "NetIO")),
            block_io: Some(val_str(&item, "BlockIO")),
        })
        .collect()
}

#[tauri::command]
pub async fn get_docker_disk_usage() -> Vec<DockerDiskUsage> {
    let Some(docker) = find_docker() else {
        return Vec::new();
    };
    let raw = run_docker_cmd(&docker, &["system", "df", "--format", "json"], 8).await;
    parse_ndjson_or_array(raw.as_deref().unwrap_or_default())
        .into_iter()
        .map(|d| DockerDiskUsage {
            kind: val_str(&d, "Type"),
            total_count: val_str(&d, "TotalCount"),
            active: val_str(&d, "Active"),
            size: val_str(&d, "Size"),
            reclaimable: val_str(&d, "Reclaimable"),
        })
        .collect()
}

#[tauri::command]
pub async fn control_docker_engine(action: String) -> Result<String, String> {
    if let Some(orb) = find_orb() {
        let arg = match action.as_str() {
            "start" => "start",
            "stop" => "stop",
            _ => return Err(tr("不支持的引擎操作", "Unsupported engine action").to_string()),
        };
        let out = command_with_env(&orb)
            .arg(arg)
            .output()
            .await
            .map_err(|e| e.to_string())?;
        if out.status.success() {
            return Ok(tr_format!("OrbStack {arg} 成功", "OrbStack {arg} succeeded"));
        }
        return Err(String::from_utf8_lossy(&out.stderr).trim().to_string());
    }

    if action == "start" && Path::new("/Applications/Docker.app").exists() {
        let out = tokio::process::Command::new("/usr/bin/open")
            .args(["-a", "Docker"])
            .output()
            .await
            .map_err(|e| e.to_string())?;
        if out.status.success() {
            return Ok(tr("正在启动 Docker Desktop", "Starting Docker Desktop").to_string());
        }
    }

    Err(tr("未找到可控制的 OrbStack 或 Docker Desktop", "No supported OrbStack or Docker Desktop installation found").to_string())
}

#[tauri::command]
pub async fn control_docker_container(id: String, action: String) -> Result<String, String> {
    let docker = find_docker().ok_or_else(|| tr("未找到 docker CLI", "Docker CLI not found").to_string())?;
    let args: Vec<&str> = match action.as_str() {
        "start" => vec!["start", &id],
        "stop" => vec!["stop", &id],
        "restart" => vec!["restart", &id],
        "pause" => vec!["pause", &id],
        "unpause" => vec!["unpause", &id],
        "remove" => vec!["rm", &id],
        "remove_force" => vec!["rm", "-f", &id],
        _ => return Err(tr("不支持的容器操作", "Unsupported container action").to_string()),
    };
    let out = command_with_env(&docker)
        .args(&args)
        .output()
        .await
        .map_err(|e| e.to_string())?;
    if out.status.success() {
        Ok(String::from_utf8_lossy(&out.stdout).trim().to_string())
    } else {
        Err(String::from_utf8_lossy(&out.stderr).trim().to_string())
    }
}

#[tauri::command]
pub async fn control_compose_project(project: String, action: String) -> Result<String, String> {
    if !matches!(action.as_str(), "start" | "stop" | "restart") {
        return Err(tr("不支持的 Compose 操作", "Unsupported Compose action").to_string());
    }
    let docker = find_docker().ok_or_else(|| tr("未找到 docker CLI", "Docker CLI not found").to_string())?;
    let out = command_with_env(&docker)
        .args(["compose", "-p", &project, &action])
        .output()
        .await
        .map_err(|e| e.to_string())?;
    if out.status.success() {
        Ok(tr_format!("Compose {project} {action} 成功", "Compose {project} {action} succeeded"))
    } else {
        Err(String::from_utf8_lossy(&out.stderr).trim().to_string())
    }
}

#[tauri::command]
pub async fn open_docker_shell(container: String) -> Result<(), String> {
    let valid = !container.is_empty()
        && container
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '.' | '-'));
    if !valid {
        return Err(tr("容器名包含非法字符", "Invalid characters in container name").to_string());
    }
    let script = format!(
        r#"tell application "Terminal"
            activate
            do script "docker exec -it {} sh -c 'command -v bash >/dev/null && exec bash || exec sh'"
        end tell"#,
        container
    );
    let out = tokio::process::Command::new("/usr/bin/osascript")
        .args(["-e", &script])
        .output()
        .await
        .map_err(|e| e.to_string())?;
    if out.status.success() {
        Ok(())
    } else {
        Err(String::from_utf8_lossy(&out.stderr).trim().to_string())
    }
}

#[tauri::command]
pub async fn start_docker_logs(
    app: AppHandle,
    state: tauri::State<'_, Arc<DockerState>>,
    container: String,
) -> Result<(), String> {
    let docker = find_docker().ok_or_else(|| tr("未找到 docker CLI", "Docker CLI not found").to_string())?;
    let token = CancellationToken::new();
    state.set_log_token(token.clone());

    tokio::spawn(async move {
        let mut cmd = command_with_env(&docker);
        cmd.args(["logs", "--tail", "250", "-f", &container])
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped())
            .kill_on_drop(true);

        let Ok(mut child) = cmd.spawn() else {
            return;
        };
        let stdout = child.stdout.take();
        let stderr = child.stderr.take();

        let app1 = app.clone();
        let c1 = container.clone();
        let t1 = token.clone();
        let h1 = tokio::spawn(async move {
            if let Some(out) = stdout {
                let mut lines = BufReader::new(out).lines();
                loop {
                    tokio::select! {
                        _ = t1.cancelled() => break,
                        res = lines.next_line() => match res {
                            Ok(Some(line)) => {
                                let _ = app1.emit("docker://log", DockerLogEvent {
                                    container: c1.clone(),
                                    line,
                                    done: false,
                                });
                            }
                            _ => break,
                        }
                    }
                }
            }
        });

        let app2 = app.clone();
        let c2 = container.clone();
        let t2 = token.clone();
        let h2 = tokio::spawn(async move {
            if let Some(err) = stderr {
                let mut lines = BufReader::new(err).lines();
                loop {
                    tokio::select! {
                        _ = t2.cancelled() => break,
                        res = lines.next_line() => match res {
                            Ok(Some(line)) => {
                                let _ = app2.emit("docker://log", DockerLogEvent {
                                    container: c2.clone(),
                                    line,
                                    done: false,
                                });
                            }
                            _ => break,
                        }
                    }
                }
            }
        });

        tokio::select! {
            _ = token.cancelled() => {
                let _ = child.kill().await;
            }
            _ = child.wait() => {}
        }
        let _ = tokio::join!(h1, h2);
        let _ = app.emit(
            "docker://log",
            DockerLogEvent {
                container,
                line: tr("--- 日志流已停止 ---", "--- Log stream stopped ---").to_string(),
                done: true,
            },
        );
    });

    Ok(())
}

#[tauri::command]
pub fn stop_docker_logs(state: tauri::State<'_, Arc<DockerState>>) {
    state.stop_logs();
}

#[tauri::command]
pub async fn pull_docker_image(app: AppHandle, image: String) -> Result<i32, String> {
    let img = image.trim().to_string();
    if img.is_empty() {
        return Err(tr("镜像名不能为空", "Image name cannot be empty").to_string());
    }
    let docker = find_docker().ok_or_else(|| tr("未找到 docker CLI", "Docker CLI not found").to_string())?;
    let mut cmd = command_with_env(&docker);
    cmd.args(["pull", &img])
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped());

    let mut child = cmd.spawn().map_err(|e| e.to_string())?;
    let stdout = child.stdout.take();
    let stderr = child.stderr.take();

    let app1 = app.clone();
    let img1 = img.clone();
    let h1 = tokio::spawn(async move {
        if let Some(out) = stdout {
            let mut lines = BufReader::new(out).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                let _ = app1.emit(
                    "docker://pull-log",
                    DockerLogEvent {
                        container: img1.clone(),
                        line,
                        done: false,
                    },
                );
            }
        }
    });
    let app2 = app.clone();
    let img2 = img.clone();
    let h2 = tokio::spawn(async move {
        if let Some(err) = stderr {
            let mut lines = BufReader::new(err).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                let _ = app2.emit(
                    "docker://pull-log",
                    DockerLogEvent {
                        container: img2.clone(),
                        line,
                        done: false,
                    },
                );
            }
        }
    });

    let status = child.wait().await.map_err(|e| e.to_string())?;
    let _ = tokio::join!(h1, h2);
    let code = status.code().unwrap_or(-1);
    let _ = app.emit(
        "docker://pull-log",
        DockerLogEvent {
            container: img,
            line: tr_format!("拉取结束 (exit code: {code})", "Pull finished (exit code: {code})"),
            done: true,
        },
    );
    Ok(code)
}

#[tauri::command]
pub async fn remove_docker_image(id: String, force: bool) -> Result<String, String> {
    let docker = find_docker().ok_or_else(|| tr("未找到 docker CLI", "Docker CLI not found").to_string())?;
    let args: Vec<&str> = if force {
        vec!["rmi", "-f", &id]
    } else {
        vec!["rmi", &id]
    };
    let out = command_with_env(&docker)
        .args(&args)
        .output()
        .await
        .map_err(|e| e.to_string())?;
    if out.status.success() {
        Ok(String::from_utf8_lossy(&out.stdout).trim().to_string())
    } else {
        Err(String::from_utf8_lossy(&out.stderr).trim().to_string())
    }
}

#[tauri::command]
pub async fn remove_docker_volume(name: String) -> Result<String, String> {
    let docker = find_docker().ok_or_else(|| tr("未找到 docker CLI", "Docker CLI not found").to_string())?;
    let out = command_with_env(&docker)
        .args(["volume", "rm", &name])
        .output()
        .await
        .map_err(|e| e.to_string())?;
    if out.status.success() {
        Ok(String::from_utf8_lossy(&out.stdout).trim().to_string())
    } else {
        Err(String::from_utf8_lossy(&out.stderr).trim().to_string())
    }
}

#[tauri::command]
pub async fn prune_docker(scope: String) -> Result<String, String> {
    let docker = find_docker().ok_or_else(|| tr("未找到 docker CLI", "Docker CLI not found").to_string())?;
    let output_text = match scope.as_str() {
        "build_cache" => {
            let out = command_with_env(&docker)
                .args(["builder", "prune", "-f"])
                .output()
                .await
                .map_err(|e| e.to_string())?;
            if !out.status.success() {
                return Err(String::from_utf8_lossy(&out.stderr).trim().to_string());
            }
            String::from_utf8_lossy(&out.stdout).trim().to_string()
        }
        "unused_containers_images" => {
            let o1 = command_with_env(&docker)
                .args(["container", "prune", "-f"])
                .output()
                .await
                .map_err(|e| e.to_string())?;
            let o2 = command_with_env(&docker)
                .args(["image", "prune", "-f"])
                .output()
                .await
                .map_err(|e| e.to_string())?;
            format!(
                "{}\n{}",
                String::from_utf8_lossy(&o1.stdout).trim(),
                String::from_utf8_lossy(&o2.stdout).trim()
            )
        }
        "system_deep" => {
            let out = command_with_env(&docker)
                .args(["system", "prune", "-a", "-f"])
                .output()
                .await
                .map_err(|e| e.to_string())?;
            if !out.status.success() {
                return Err(String::from_utf8_lossy(&out.stderr).trim().to_string());
            }
            String::from_utf8_lossy(&out.stdout).trim().to_string()
        }
        _ => return Err(tr("不支持的清理范围", "Unsupported cleanup scope").to_string()),
    };
    Ok(output_text)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn engine_info_supplies_tray_counts_without_listing_containers() {
        let engine = engine_status(
            Some(PathBuf::from("docker")),
            false,
            Some(serde_json::json!({
                "Containers": 9,
                "ContainersRunning": 3,
                "ServerVersion": "29.0",
                "OperatingSystem": "OrbStack"
            })),
        );
        assert!(engine.running);
        assert_eq!((engine.running_count, engine.total), (3, 9));
        assert_eq!(engine.engine_name, "OrbStack");
        let overview = DockerOverview {
            engine,
            containers: vec![],
            compose_projects: vec![],
            images: vec![],
            volumes: vec![],
        };
        let json = serde_json::to_value(overview).unwrap();
        assert_eq!(json["server_version"], "29.0");
        assert_eq!(json["running"], true);
        assert!(json.get("binary").is_none());
    }

    #[test]
    fn missing_cli_and_stopped_engine_remain_distinct() {
        let missing = engine_status(None, false, None);
        assert!(!missing.running && !missing.has_docker && missing.error.is_some());
        let stopped = engine_status(Some(PathBuf::from("docker")), true, None);
        assert!(!stopped.running && stopped.has_docker && stopped.error.is_none());
        assert_eq!(stopped.engine_name, "OrbStack (Stopped)");
    }
}
