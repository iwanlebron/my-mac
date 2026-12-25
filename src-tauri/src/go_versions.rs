use crate::env_path::{augmented_path, command_with_env, home_dir, resolve_binary};
use crate::i18n::{tr, tr_format};
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use tauri::{AppHandle, Emitter};
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::sync::Mutex;

#[derive(Debug, Clone, Serialize)]
pub struct GoInstalledVersion {
    pub version: String,
    pub active: bool,
    pub binary_path: String,
    pub size_bytes: u64,
}

#[derive(Debug, Clone, Serialize)]
pub struct GoTipInfo {
    pub installed: bool,
    pub binary_path: Option<String>,
    pub cli_version: Option<String>,
    pub sdk_dir: String,
    pub sdk_downloaded: bool,
    pub version_output: Option<String>,
    pub size_bytes: u64,
}

#[derive(Debug, Clone, Serialize)]
pub struct GoOverview {
    pub installed: bool,
    pub g_path: Option<String>,
    pub g_version: Option<String>,
    pub go_root: String,
    pub go_path: String,
    pub active_version: Option<String>,
    pub go_version_output: Option<String>,
    pub versions: Vec<GoInstalledVersion>,
    pub total_size_bytes: u64,
    pub gotip: GoTipInfo,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct GoRemoteVersions {
    pub versions: Vec<String>,
    pub latest: Option<String>,
    pub include_unstable: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct GoLogEvent {
    pub action: String,
    pub line: String,
    pub stream: String,
    pub done: bool,
    pub exit_code: Option<i32>,
}

#[derive(Debug, Clone, Serialize)]
pub struct GoToolsUpdateInfo {
    pub g_latest_version: Option<String>,
    pub g_update_available: bool,
    pub gotip_latest_cli_version: Option<String>,
    pub gotip_cli_update_available: bool,
}

pub struct GoState {
    pub action_lock: Arc<Mutex<()>>,
}

impl GoState {
    pub fn new() -> Arc<Self> {
        Arc::new(Self {
            action_lock: Arc::new(Mutex::new(())),
        })
    }
}

fn find_g() -> Option<PathBuf> {
    resolve_binary(
        "g",
        &[
            "~/go/bin/g",
            "~/.local/bin/g",
            "/opt/homebrew/bin/g",
            "/usr/local/bin/g",
        ],
    )
}

fn find_gotip() -> Option<PathBuf> {
    resolve_binary(
        "gotip",
        &[
            "~/go/bin/gotip",
            "~/.local/bin/gotip",
            "/opt/homebrew/bin/gotip",
            "/usr/local/bin/gotip",
        ],
    )
}

fn find_go_binary() -> Option<PathBuf> {
    let from_goroot = go_root_dir().join("bin/go");
    if from_goroot.is_file() {
        return Some(from_goroot);
    }
    resolve_binary(
        "go",
        &[
            "~/.go/bin/go",
            "~/go/bin/go",
            "/opt/homebrew/bin/go",
            "/usr/local/go/bin/go",
        ],
    )
}

fn gotip_sdk_dir() -> PathBuf {
    home_dir().join("sdk/gotip")
}

fn go_root_dir() -> PathBuf {
    std::env::var_os("GOROOT")
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| home_dir().join(".go"))
}

fn go_path_dir() -> PathBuf {
    std::env::var_os("GOPATH")
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| home_dir().join("go"))
}

fn g_command(g_bin: &Path) -> tokio::process::Command {
    let go_root = go_root_dir();
    let go_path = go_path_dir();
    let mut path_parts = vec![
        go_path.join("bin").to_string_lossy().into_owned(),
        go_root.join("bin").to_string_lossy().into_owned(),
    ];
    for p in augmented_path().split(':') {
        if !p.is_empty() && !path_parts.iter().any(|x| x == p) {
            path_parts.push(p.to_string());
        }
    }

    let mut cmd = command_with_env(g_bin);
    cmd.env("GOPATH", &go_path)
        .env("GOROOT", &go_root)
        .env("PATH", path_parts.join(":"))
        .env("NO_COLOR", "1");
    cmd
}

fn dir_size_bytes(path: &Path) -> u64 {
    let mut total = 0u64;
    let Ok(entries) = std::fs::read_dir(path) else {
        return 0;
    };
    for entry in entries.flatten() {
        let p = entry.path();
        if let Ok(meta) = std::fs::symlink_metadata(&p) {
            if meta.is_file() {
                total = total.saturating_add(meta.len());
            } else if meta.is_dir() {
                total = total.saturating_add(dir_size_bytes(&p));
            }
        }
    }
    total
}

fn parse_g_list(raw: &str) -> Vec<(String, bool)> {
    let mut items = Vec::new();
    for line in raw.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let (active, ver) = if let Some(rest) = trimmed.strip_prefix('>') {
            (true, rest.trim())
        } else {
            (false, trimmed)
        };
        if ver.is_empty() || !ver.chars().next().is_some_and(|c| c.is_ascii_digit()) {
            continue;
        }
        items.push((ver.to_string(), active));
    }
    items
}

fn validate_version(version: &str) -> Result<String, String> {
    let v = version.trim();
    if v.is_empty() {
        return Err(tr("版本号不能为空", "Version cannot be empty").to_string());
    }
    if v != "latest"
        && !v
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-' || c == '_')
    {
        return Err(tr_format!("无效的版本号: {v}", "Invalid version: {v}"));
    }
    Ok(v.to_string())
}

fn validate_gotip_target(target: &str) -> Result<String, String> {
    let t = target.trim();
    if t.is_empty() {
        return Ok(String::new());
    }
    if t.starts_with('-')
        || !t
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-' || c == '_' || c == '/')
    {
        return Err(tr_format!(
            "无效的 gotip 分支或 CL 号: {t}",
            "Invalid gotip branch or CL number: {t}"
        ));
    }
    Ok(t.to_string())
}

fn parse_gotip_cli_version(raw: &str) -> Option<String> {
    for line in raw.lines() {
        let parts: Vec<&str> = line.split_whitespace().collect();
        if parts.len() >= 3 && parts[0] == "mod" && parts[1] == "golang.org/dl" {
            return Some(parts[2].to_string());
        }
    }
    None
}

fn parse_github_release_tag(headers: &str) -> Option<String> {
    for line in headers.lines() {
        let trimmed = line.trim();
        let lower = trimmed.to_ascii_lowercase();
        if lower.starts_with("location:") {
            let value = trimmed[9..].trim();
            if let Some((_, tag)) = value.rsplit_once("/releases/tag/") {
                let clean = tag.trim().trim_start_matches('v');
                if !clean.is_empty() {
                    return Some(clean.to_string());
                }
            }
        }
    }
    None
}

fn parse_semver_parts(v: &str) -> Option<Vec<u64>> {
    let clean = v.trim().trim_start_matches('v');
    let main = clean.split('-').next()?;
    let parts: Option<Vec<u64>> = main.split('.').map(|p| p.parse::<u64>().ok()).collect();
    parts.filter(|p| !p.is_empty())
}

fn is_semver_newer(current: &str, latest: &str) -> bool {
    let (Some(cur), Some(lat)) = (parse_semver_parts(current), parse_semver_parts(latest)) else {
        return current.trim().trim_start_matches('v') != latest.trim().trim_start_matches('v');
    };
    let max_len = cur.len().max(lat.len());
    for i in 0..max_len {
        let c = *cur.get(i).unwrap_or(&0);
        let l = *lat.get(i).unwrap_or(&0);
        if l > c {
            return true;
        }
        if l < c {
            return false;
        }
    }
    false
}

fn parse_go_proxy_latest(raw: &str) -> Option<String> {
    let val: serde_json::Value = serde_json::from_str(raw).ok()?;
    let ver = val.get("Version")?.as_str()?.trim();
    if ver.is_empty() {
        None
    } else {
        Some(ver.to_string())
    }
}

async fn fetch_g_latest_version() -> Option<String> {
    let out = tokio::process::Command::new("/usr/bin/curl")
        .args([
            "-fsSI",
            "--max-time",
            "6",
            "https://github.com/stefanmaric/g/releases/latest",
        ])
        .output()
        .await
        .ok()?;
    if !out.status.success() {
        return None;
    }
    parse_github_release_tag(&String::from_utf8_lossy(&out.stdout))
}

async fn fetch_gotip_latest_cli_version() -> Option<String> {
    if let Ok(out) = tokio::process::Command::new("/usr/bin/curl")
        .args([
            "-fsS",
            "--max-time",
            "6",
            "https://proxy.golang.org/golang.org/dl/@latest",
        ])
        .output()
        .await
    {
        if out.status.success() {
            if let Some(ver) = parse_go_proxy_latest(&String::from_utf8_lossy(&out.stdout)) {
                return Some(ver);
            }
        }
    }

    // Fallback to `go list` so custom GOPROXY environments still work
    let go_bin = find_go_binary()?;
    let out = g_command(&go_bin)
        .args(["list", "-m", "-f", "{{.Version}}", "golang.org/dl@latest"])
        .output()
        .await
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let ver = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if ver.is_empty() {
        None
    } else {
        Some(ver)
    }
}

#[tauri::command]
pub async fn check_go_tools_updates(
    g_current: Option<String>,
    gotip_current: Option<String>,
) -> GoToolsUpdateInfo {
    let g_fut = async {
        if g_current.is_some() {
            fetch_g_latest_version().await
        } else {
            None
        }
    };
    let gotip_fut = async {
        if gotip_current.is_some() {
            fetch_gotip_latest_cli_version().await
        } else {
            None
        }
    };

    let (g_latest_version, gotip_latest_cli_version) = tokio::join!(g_fut, gotip_fut);

    let g_update_available = match (&g_current, &g_latest_version) {
        (Some(cur), Some(lat)) => is_semver_newer(cur, lat),
        _ => false,
    };

    let gotip_cli_update_available = match (&gotip_current, &gotip_latest_cli_version) {
        (Some(cur), Some(lat)) => cur.trim() != lat.trim(),
        _ => false,
    };

    GoToolsUpdateInfo {
        g_latest_version,
        g_update_available,
        gotip_latest_cli_version,
        gotip_cli_update_available,
    }
}

async fn collect_gotip_info() -> GoTipInfo {
    let sdk_dir = gotip_sdk_dir();
    let sdk_dir_str = sdk_dir.to_string_lossy().into_owned();
    let sdk_downloaded = sdk_dir.join("bin/go").is_file();
    let gotip_bin = find_gotip();

    let version_fut = async {
        if let Some(ref bin) = gotip_bin {
            if sdk_downloaded {
                if let Ok(out) = g_command(bin).arg("version").output().await {
                    if out.status.success() {
                        let s = String::from_utf8_lossy(&out.stdout).trim().to_string();
                        if !s.is_empty() {
                            return Some(s);
                        }
                    }
                }
            }
        }
        None
    };

    let cli_version_fut = async {
        if let (Some(ref bin), Some(go_bin)) = (&gotip_bin, find_go_binary()) {
            if let Ok(out) = command_with_env(&go_bin)
                .args(["version", "-m"])
                .arg(bin)
                .output()
                .await
            {
                if out.status.success() {
                    return parse_gotip_cli_version(&String::from_utf8_lossy(&out.stdout));
                }
            }
        }
        None
    };

    let dir_for_size = sdk_dir.clone();
    let size_fut = tokio::task::spawn_blocking(move || {
        if dir_for_size.is_dir() {
            dir_size_bytes(&dir_for_size)
        } else {
            0
        }
    });

    let (version_output, cli_version, size_res) =
        tokio::join!(version_fut, cli_version_fut, size_fut);
    let size_bytes = size_res.unwrap_or(0);

    GoTipInfo {
        installed: gotip_bin.is_some(),
        binary_path: gotip_bin.map(|p| p.to_string_lossy().into_owned()),
        cli_version,
        sdk_dir: sdk_dir_str,
        sdk_downloaded,
        version_output,
        size_bytes,
    }
}

#[tauri::command]
pub async fn get_go_overview() -> GoOverview {
    let go_root = go_root_dir();
    let go_path = go_path_dir();
    let go_root_str = go_root.to_string_lossy().into_owned();
    let go_path_str = go_path.to_string_lossy().into_owned();

    let Some(g_bin) = find_g() else {
        let gotip = collect_gotip_info().await;
        return GoOverview {
            installed: false,
            g_path: None,
            g_version: None,
            go_root: go_root_str,
            go_path: go_path_str,
            active_version: None,
            go_version_output: None,
            versions: Vec::new(),
            total_size_bytes: 0,
            gotip,
            error: Some(
                tr(
                    "未检测到 g 版本管理工具（~/go/bin/g）",
                    "Go version manager 'g' not found (~/go/bin/g)",
                )
                .to_string(),
            ),
        };
    };

    let g_path_str = g_bin.to_string_lossy().into_owned();

    let version_fut = g_command(&g_bin).arg("--version").output();
    let list_fut = g_command(&g_bin).args(["-c", "list"]).output();
    let gotip_fut = collect_gotip_info();

    let go_bin = go_root.join("bin/go");
    let go_ver_fut = async {
        if go_bin.is_file() {
            command_with_env(&go_bin).arg("version").output().await.ok()
        } else {
            None
        }
    };

    let (g_ver_res, list_res, go_ver_res, gotip) =
        tokio::join!(version_fut, list_fut, go_ver_fut, gotip_fut);

    let g_version = g_ver_res.ok().and_then(|o| {
        if o.status.success() {
            let s = String::from_utf8_lossy(&o.stdout).trim().to_string();
            if s.is_empty() {
                None
            } else {
                Some(s)
            }
        } else {
            None
        }
    });

    let go_version_output = go_ver_res.and_then(|o| {
        if o.status.success() {
            let s = String::from_utf8_lossy(&o.stdout).trim().to_string();
            if s.is_empty() {
                None
            } else {
                Some(s)
            }
        } else {
            None
        }
    });

    let parsed = match list_res {
        Ok(out) if out.status.success() => parse_g_list(&String::from_utf8_lossy(&out.stdout)),
        Ok(out) => {
            let err_msg = String::from_utf8_lossy(&out.stderr).trim().to_string();
            let err_msg = if err_msg.is_empty() {
                String::from_utf8_lossy(&out.stdout).trim().to_string()
            } else {
                err_msg
            };
            return GoOverview {
                installed: true,
                g_path: Some(g_path_str),
                g_version,
                go_root: go_root_str,
                go_path: go_path_str,
                active_version: None,
                go_version_output,
                versions: Vec::new(),
                total_size_bytes: 0,
                gotip,
                error: if err_msg.is_empty() {
                    None
                } else {
                    Some(err_msg)
                },
            };
        }
        Err(e) => {
            return GoOverview {
                installed: true,
                g_path: Some(g_path_str),
                g_version,
                go_root: go_root_str,
                go_path: go_path_str,
                active_version: None,
                go_version_output,
                versions: Vec::new(),
                total_size_bytes: 0,
                gotip,
                error: Some(e.to_string()),
            };
        }
    };

    let root_for_sizes = go_root.clone();
    let mut versions: Vec<GoInstalledVersion> = tokio::task::spawn_blocking(move || {
        parsed
            .into_iter()
            .map(|(ver, active)| {
                let ver_dir = root_for_sizes.join(".versions").join(&ver);
                let binary_path = ver_dir.join("bin/go").to_string_lossy().into_owned();
                let size_bytes = dir_size_bytes(&ver_dir);
                GoInstalledVersion {
                    version: ver,
                    active,
                    binary_path,
                    size_bytes,
                }
            })
            .collect()
    })
    .await
    .unwrap_or_default();

    // Reverse so newest installed versions appear first
    versions.reverse();

    let active_version = versions
        .iter()
        .find(|v| v.active)
        .map(|v| v.version.clone());
    let total_size_bytes = versions
        .iter()
        .fold(0u64, |acc, v| acc.saturating_add(v.size_bytes));

    GoOverview {
        installed: true,
        g_path: Some(g_path_str),
        g_version,
        go_root: go_root_str,
        go_path: go_path_str,
        active_version,
        go_version_output,
        versions,
        total_size_bytes,
        gotip,
        error: None,
    }
}

#[tauri::command]
pub async fn get_go_remote_versions(
    include_unstable: Option<bool>,
) -> Result<GoRemoteVersions, String> {
    let g_bin = find_g()
        .ok_or_else(|| tr("未找到 g 可执行文件", "g executable not found").to_string())?;
    let unstable = include_unstable.unwrap_or(false);

    let mut args = vec!["-c"];
    if unstable {
        args.push("-u");
    }
    args.push("list-all");

    let out = g_command(&g_bin)
        .args(&args)
        .output()
        .await
        .map_err(|e| tr_format!("执行 g list-all 失败: {e}", "Failed to run g list-all: {e}"))?;

    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
        let stdout = String::from_utf8_lossy(&out.stdout).trim().to_string();
        let msg = if !stderr.is_empty() { stderr } else { stdout };
        return Err(if msg.is_empty() {
            tr("获取远程 Go 版本列表失败", "Failed to fetch remote Go versions").to_string()
        } else {
            msg
        });
    }

    let mut versions: Vec<String> = parse_g_list(&String::from_utf8_lossy(&out.stdout))
        .into_iter()
        .map(|(v, _)| v)
        .collect();
    versions.reverse();

    let latest = versions.first().cloned();
    Ok(GoRemoteVersions {
        versions,
        latest,
        include_unstable: unstable,
    })
}

#[tauri::command]
pub async fn set_go_version(
    state: tauri::State<'_, Arc<GoState>>,
    version: String,
) -> Result<GoOverview, String> {
    let _guard = state.action_lock.lock().await;
    let g_bin = find_g()
        .ok_or_else(|| tr("未找到 g 可执行文件", "g executable not found").to_string())?;
    let ver = validate_version(&version)?;

    let out = g_command(&g_bin)
        .args(["-c", "-y", "set", &ver])
        .output()
        .await
        .map_err(|e| tr_format!("切换 Go 版本失败: {e}", "Failed to switch Go version: {e}"))?;

    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
        let stdout = String::from_utf8_lossy(&out.stdout).trim().to_string();
        let msg = if !stderr.is_empty() { stderr } else { stdout };
        return Err(if msg.is_empty() {
            tr_format!("切换到 Go {ver} 失败", "Failed to switch to Go {ver}")
        } else {
            msg
        });
    }

    Ok(get_go_overview().await)
}

#[tauri::command]
pub async fn run_go_task(
    app: AppHandle,
    state: tauri::State<'_, Arc<GoState>>,
    action: String,
    version: Option<String>,
) -> Result<i32, String> {
    let _guard = state.action_lock.lock().await;

    if action == "gotip_clean" {
        let sdk_dir = gotip_sdk_dir();
        let _ = app.emit(
            "go://log",
            GoLogEvent {
                action: action.clone(),
                line: format!("$ rm -rf {}", sdk_dir.display()),
                stream: "meta".to_string(),
                done: false,
                exit_code: None,
            },
        );
        if sdk_dir.exists() {
            tokio::fs::remove_dir_all(&sdk_dir).await.map_err(|e| {
                tr_format!(
                    "清理 gotip SDK 目录失败: {e}",
                    "Failed to clean gotip SDK directory: {e}"
                )
            })?;
            let _ = app.emit(
                "go://log",
                GoLogEvent {
                    action: action.clone(),
                    line: tr(
                        "已清理 ~/sdk/gotip 工具链目录。",
                        "Cleaned ~/sdk/gotip toolchain directory.",
                    )
                    .to_string(),
                    stream: "stdout".to_string(),
                    done: false,
                    exit_code: None,
                },
            );
        } else {
            let _ = app.emit(
                "go://log",
                GoLogEvent {
                    action: action.clone(),
                    line: tr(
                        "~/sdk/gotip 目录不存在，无需清理。",
                        "~/sdk/gotip directory does not exist.",
                    )
                    .to_string(),
                    stream: "stdout".to_string(),
                    done: false,
                    exit_code: None,
                },
            );
        }
        let _ = app.emit(
            "go://log",
            GoLogEvent {
                action,
                line: tr(
                    "进程已结束 (exit code: 0)",
                    "Process finished (exit code: 0)",
                )
                .to_string(),
                stream: "meta".to_string(),
                done: true,
                exit_code: Some(0),
            },
        );
        return Ok(0);
    }

    let (program, display_name, args): (PathBuf, &str, Vec<String>) = match action.as_str() {
        "install" => {
            let g_bin = find_g()
                .ok_or_else(|| tr("未找到 g 可执行文件", "g executable not found").to_string())?;
            let ver = validate_version(version.as_deref().unwrap_or("latest"))?;
            (
                g_bin,
                "g",
                vec!["-c".into(), "-y".into(), "install".into(), ver],
            )
        }
        "download" => {
            let g_bin = find_g()
                .ok_or_else(|| tr("未找到 g 可执行文件", "g executable not found").to_string())?;
            let raw = version.ok_or_else(|| tr("缺少版本号", "Missing version").to_string())?;
            let ver = validate_version(&raw)?;
            (
                g_bin,
                "g",
                vec!["-c".into(), "-y".into(), "download".into(), ver],
            )
        }
        "remove" => {
            let g_bin = find_g()
                .ok_or_else(|| tr("未找到 g 可执行文件", "g executable not found").to_string())?;
            let raw = version.ok_or_else(|| tr("缺少版本号", "Missing version").to_string())?;
            let ver = validate_version(&raw)?;
            (
                g_bin,
                "g",
                vec!["-c".into(), "-y".into(), "remove".into(), ver],
            )
        }
        "prune" => {
            let g_bin = find_g()
                .ok_or_else(|| tr("未找到 g 可执行文件", "g executable not found").to_string())?;
            (g_bin, "g", vec!["-c".into(), "-y".into(), "prune".into()])
        }
        "self_upgrade" => {
            let g_bin = find_g()
                .ok_or_else(|| tr("未找到 g 可执行文件", "g executable not found").to_string())?;
            (
                g_bin,
                "g",
                vec!["-c".into(), "-y".into(), "self-upgrade".into()],
            )
        }
        "gotip_install_cli" | "gotip_upgrade_cli" => {
            let go_bin = find_go_binary()
                .ok_or_else(|| tr("未找到 go 可执行文件", "go executable not found").to_string())?;
            (
                go_bin,
                "go",
                vec![
                    "install".into(),
                    "golang.org/dl/gotip@latest".into(),
                ],
            )
        }
        "gotip_download" => {
            let gotip_bin = find_gotip().ok_or_else(|| {
                tr("未找到 gotip 可执行文件", "gotip executable not found").to_string()
            })?;
            let mut a = vec!["download".to_string()];
            if let Some(raw) = version {
                let target = validate_gotip_target(&raw)?;
                if !target.is_empty() {
                    a.push(target);
                }
            }
            (gotip_bin, "gotip", a)
        }
        _ => {
            return Err(tr_format!(
                "不支持的 Go 工具操作: {action}",
                "Unsupported Go tool action: {action}"
            ))
        }
    };

    let _ = app.emit(
        "go://log",
        GoLogEvent {
            action: action.clone(),
            line: format!("$ {display_name} {}", args.join(" ")),
            stream: "meta".to_string(),
            done: false,
            exit_code: None,
        },
    );

    let mut cmd = g_command(&program);
    cmd.args(&args)
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped());

    let mut child = cmd.spawn().map_err(|e| {
        tr_format!(
            "启动 {display_name} 失败: {e}",
            "Could not start {display_name}: {e}"
        )
    })?;
    let stdout = child.stdout.take();
    let stderr = child.stderr.take();

    let app_out = app.clone();
    let act_out = action.clone();
    let t_out = tokio::spawn(async move {
        if let Some(out) = stdout {
            let mut lines = BufReader::new(out).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                let _ = app_out.emit(
                    "go://log",
                    GoLogEvent {
                        action: act_out.clone(),
                        line,
                        stream: "stdout".to_string(),
                        done: false,
                        exit_code: None,
                    },
                );
            }
        }
    });

    let app_err = app.clone();
    let act_err = action.clone();
    let t_err = tokio::spawn(async move {
        if let Some(err) = stderr {
            let mut lines = BufReader::new(err).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                let _ = app_err.emit(
                    "go://log",
                    GoLogEvent {
                        action: act_err.clone(),
                        line,
                        stream: "stderr".to_string(),
                        done: false,
                        exit_code: None,
                    },
                );
            }
        }
    });

    let status = child.wait().await.map_err(|e| e.to_string())?;
    let _ = tokio::join!(t_out, t_err);
    let code = status.code().unwrap_or(-1);

    let _ = app.emit(
        "go://log",
        GoLogEvent {
            action,
            line: tr_format!(
                "进程已结束 (exit code: {code})",
                "Process finished (exit code: {code})"
            ),
            stream: "meta".to_string(),
            done: true,
            exit_code: Some(code),
        },
    );

    Ok(code)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_g_list_output() {
        let sample = "\n    1.26.4 \n    1.27.0 \n  > 1.27.3 \n";
        let parsed = parse_g_list(sample);
        assert_eq!(
            parsed,
            vec![
                ("1.26.4".to_string(), false),
                ("1.27.0".to_string(), false),
                ("1.27.3".to_string(), true),
            ]
        );
    }

    #[test]
    fn validates_go_versions() {
        assert_eq!(validate_version("1.27.3").unwrap(), "1.27.3");
        assert_eq!(validate_version("1.24rc1").unwrap(), "1.24rc1");
        assert_eq!(validate_version("latest").unwrap(), "latest");
        assert!(validate_version("").is_err());
        assert!(validate_version("1.27.3; rm -rf /").is_err());
    }

    #[test]
    fn validates_gotip_targets() {
        assert_eq!(validate_gotip_target("").unwrap(), "");
        assert_eq!(validate_gotip_target("dev.typeparams").unwrap(), "dev.typeparams");
        assert_eq!(validate_gotip_target("612345").unwrap(), "612345");
        assert!(validate_gotip_target("-h").is_err());
        assert!(validate_gotip_target("master; ls").is_err());
    }

    #[test]
    fn parses_gotip_cli_version() {
        let sample = "/Users/me/go/bin/gotip: go1.24.3\n\tpath\tgolang.org/dl/gotip\n\tmod\tgolang.org/dl\tv0.0.0-20250506174431-94083b956ef4\th1:abc=\n";
        assert_eq!(
            parse_gotip_cli_version(sample).as_deref(),
            Some("v0.0.0-20250506174431-94083b956ef4")
        );
    }

    #[test]
    fn parses_github_release_and_compares_semver() {
        let headers = "HTTP/2 302 \r\nlocation: https://github.com/stefanmaric/g/releases/tag/v1.2.0\r\n";
        assert_eq!(parse_github_release_tag(headers).as_deref(), Some("1.2.0"));
        assert!(!is_semver_newer("1.0.0", "1.0.0"));
        assert!(is_semver_newer("1.0.0", "1.0.1"));
        assert!(is_semver_newer("1.0.0", "1.2.0"));
        assert!(!is_semver_newer("1.2.0", "1.1.9"));
    }

    #[test]
    fn parses_go_proxy_latest_json() {
        let json = r#"{"Version":"v0.0.0-20261217153632-2c9665347f66","Time":"2026-12-17T15:36:32Z"}"#;
        assert_eq!(
            parse_go_proxy_latest(json).as_deref(),
            Some("v0.0.0-20261217153632-2c9665347f66")
        );
    }
}
