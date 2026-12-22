use crate::i18n::{tr, tr_format};
use crate::env_path::{command_with_env, home_dir, resolve_binary};
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use tauri::{AppHandle, Emitter};
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::sync::Mutex;

#[derive(Debug, Clone, Serialize)]
pub struct BrewFormula {
    pub name: String,
    pub full_name: String,
    pub desc: String,
    pub homepage: String,
    pub installed_version: String,
    pub latest_version: String,
    pub outdated: bool,
    pub pinned: bool,
    pub installed_on_request: bool,
    pub installed_as_dependency: bool,
    pub dependencies_count: usize,
}

#[derive(Debug, Clone, Serialize)]
pub struct BrewCask {
    pub token: String,
    pub name: String,
    pub desc: String,
    pub homepage: String,
    pub installed_version: String,
    pub latest_version: String,
    pub outdated: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct BrewService {
    pub name: String,
    pub status: String,
    pub user: Option<String>,
    pub file: Option<String>,
    pub exit_code: Option<i64>,
}

#[derive(Debug, Clone, Serialize)]
pub struct BrewOverview {
    pub installed: bool,
    pub brew_path: Option<String>,
    pub formulae: Vec<BrewFormula>,
    pub casks: Vec<BrewCask>,
    pub services: Vec<BrewService>,
    pub cache_size_bytes: u64,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct BrewSearchResult {
    pub formulae: Vec<String>,
    pub casks: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct BrewLogEvent {
    pub action: String,
    pub line: String,
    pub stream: String,
    pub done: bool,
    pub exit_code: Option<i32>,
}

pub struct BrewState {
    pub action_lock: Arc<Mutex<()>>,
}

impl BrewState {
    pub fn new() -> Arc<Self> {
        Arc::new(Self {
            action_lock: Arc::new(Mutex::new(())),
        })
    }
}

fn find_brew() -> Option<PathBuf> {
    resolve_binary("brew", &["/opt/homebrew/bin/brew", "/usr/local/bin/brew"])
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

fn parse_services_json(raw: &str) -> Vec<BrewService> {
    let Ok(val) = serde_json::from_str::<serde_json::Value>(raw) else {
        return Vec::new();
    };
    let Some(arr) = val.as_array() else {
        return Vec::new();
    };
    arr.iter()
        .filter_map(|item| {
            let name = item.get("name")?.as_str()?.to_string();
            let status = item
                .get("status")
                .and_then(|v| v.as_str())
                .unwrap_or("none")
                .to_string();
            let user = item
                .get("user")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string());
            let file = item
                .get("file")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string());
            let exit_code = item.get("exit_code").and_then(|v| v.as_i64());
            Some(BrewService {
                name,
                status,
                user,
                file,
                exit_code,
            })
        })
        .collect()
}

#[tauri::command]
pub async fn get_brew_overview() -> BrewOverview {
    let Some(brew_bin) = find_brew() else {
        return BrewOverview {
            installed: false,
            brew_path: None,
            formulae: Vec::new(),
            casks: Vec::new(),
            services: Vec::new(),
            cache_size_bytes: 0,
            error: Some(tr("未检测到 Homebrew，请确认已安装至 /opt/homebrew 或 /usr/local", "Homebrew not found. Check the installation in /opt/homebrew or /usr/local.").to_string()),
        };
    };

    let info_fut = async {
        let mut cmd = command_with_env(&brew_bin);
        cmd.args(["info", "--json=v2", "--installed"])
            .env("HOMEBREW_NO_AUTO_UPDATE", "1")
            .env("HOMEBREW_NO_COLOR", "1");
        cmd.output().await
    };

    let svc_fut = async {
        let mut cmd = command_with_env(&brew_bin);
        cmd.args(["services", "list", "--json"])
            .env("HOMEBREW_NO_AUTO_UPDATE", "1")
            .env("HOMEBREW_NO_COLOR", "1");
        cmd.output().await
    };

    let cache_fut = tokio::task::spawn_blocking(|| {
        let cache_dir = home_dir().join("Library/Caches/Homebrew");
        dir_size_bytes(&cache_dir)
    });

    let (info_res, svc_res, cache_res) = tokio::join!(info_fut, svc_fut, cache_fut);
    let cache_size_bytes = cache_res.unwrap_or(0);

    let services = match svc_res {
        Ok(out) if out.status.success() => {
            parse_services_json(&String::from_utf8_lossy(&out.stdout))
        }
        _ => Vec::new(),
    };

    let mut formulae = Vec::new();
    let mut casks = Vec::new();
    let mut err_msg = None;

    match info_res {
        Ok(out) if out.status.success() => {
            let text = String::from_utf8_lossy(&out.stdout);
            match serde_json::from_str::<serde_json::Value>(&text) {
                Ok(root) => {
                    if let Some(arr) = root.get("formulae").and_then(|v| v.as_array()) {
                        for f in arr {
                            let name = f
                                .get("name")
                                .and_then(|v| v.as_str())
                                .unwrap_or_default()
                                .to_string();
                            let full_name = f
                                .get("full_name")
                                .and_then(|v| v.as_str())
                                .unwrap_or(&name)
                                .to_string();
                            let desc = f
                                .get("desc")
                                .and_then(|v| v.as_str())
                                .unwrap_or_default()
                                .to_string();
                            let homepage = f
                                .get("homepage")
                                .and_then(|v| v.as_str())
                                .unwrap_or_default()
                                .to_string();
                            let latest_version = f
                                .get("versions")
                                .and_then(|v| v.get("stable"))
                                .and_then(|v| v.as_str())
                                .unwrap_or("-")
                                .to_string();
                            let outdated = f
                                .get("outdated")
                                .and_then(|v| v.as_bool())
                                .unwrap_or(false);
                            let pinned = f
                                .get("pinned")
                                .and_then(|v| v.as_bool())
                                .unwrap_or(false);
                            let first_installed = f
                                .get("installed")
                                .and_then(|v| v.as_array())
                                .and_then(|a| a.first());
                            let installed_version = first_installed
                                .and_then(|i| i.get("version"))
                                .and_then(|v| v.as_str())
                                .unwrap_or(&latest_version)
                                .to_string();
                            let installed_on_request = first_installed
                                .and_then(|i| i.get("installed_on_request"))
                                .and_then(|v| v.as_bool())
                                .unwrap_or(false);
                            let installed_as_dependency = first_installed
                                .and_then(|i| i.get("installed_as_dependency"))
                                .and_then(|v| v.as_bool())
                                .unwrap_or(false);
                            let dependencies_count = f
                                .get("dependencies")
                                .and_then(|v| v.as_array())
                                .map(|a| a.len())
                                .unwrap_or(0);

                            formulae.push(BrewFormula {
                                name,
                                full_name,
                                desc,
                                homepage,
                                installed_version,
                                latest_version,
                                outdated,
                                pinned,
                                installed_on_request,
                                installed_as_dependency,
                                dependencies_count,
                            });
                        }
                    }

                    if let Some(arr) = root.get("casks").and_then(|v| v.as_array()) {
                        for c in arr {
                            let token = c
                                .get("token")
                                .and_then(|v| v.as_str())
                                .unwrap_or_default()
                                .to_string();
                            let name = c
                                .get("name")
                                .and_then(|v| v.as_array())
                                .and_then(|a| a.first())
                                .and_then(|v| v.as_str())
                                .unwrap_or(&token)
                                .to_string();
                            let desc = c
                                .get("desc")
                                .and_then(|v| v.as_str())
                                .unwrap_or_default()
                                .to_string();
                            let homepage = c
                                .get("homepage")
                                .and_then(|v| v.as_str())
                                .unwrap_or_default()
                                .to_string();
                            let latest_version = c
                                .get("version")
                                .and_then(|v| v.as_str())
                                .unwrap_or("-")
                                .to_string();
                            let installed_version = c
                                .get("installed")
                                .and_then(|v| v.as_str())
                                .unwrap_or(&latest_version)
                                .to_string();
                            let outdated = c
                                .get("outdated")
                                .and_then(|v| v.as_bool())
                                .unwrap_or(false);

                            casks.push(BrewCask {
                                token,
                                name,
                                desc,
                                homepage,
                                installed_version,
                                latest_version,
                                outdated,
                            });
                        }
                    }
                }
                Err(e) => err_msg = Some(tr_format!("解析 brew JSON 失败: {e}", "Could not parse brew JSON: {e}")),
            }
        }
        Ok(out) => {
            err_msg = Some(String::from_utf8_lossy(&out.stderr).trim().to_string());
        }
        Err(e) => err_msg = Some(tr_format!("执行 brew 失败: {e}", "Could not run brew: {e}")),
    }

    BrewOverview {
        installed: true,
        brew_path: Some(brew_bin.to_string_lossy().into_owned()),
        formulae,
        casks,
        services,
        cache_size_bytes,
        error: err_msg,
    }
}

#[tauri::command]
pub async fn search_brew(query: String) -> Result<BrewSearchResult, String> {
    let q = query.trim().to_string();
    if q.is_empty() {
        return Ok(BrewSearchResult {
            formulae: Vec::new(),
            casks: Vec::new(),
        });
    }
    let brew_bin = find_brew().ok_or_else(|| tr("未找到 brew 可执行文件", "brew executable not found").to_string())?;

    let f_fut = async {
        let mut cmd = command_with_env(&brew_bin);
        cmd.args(["search", "--formula", &q])
            .env("HOMEBREW_NO_AUTO_UPDATE", "1")
            .env("HOMEBREW_NO_COLOR", "1");
        cmd.output().await
    };
    let c_fut = async {
        let mut cmd = command_with_env(&brew_bin);
        cmd.args(["search", "--cask", &q])
            .env("HOMEBREW_NO_AUTO_UPDATE", "1")
            .env("HOMEBREW_NO_COLOR", "1");
        cmd.output().await
    };

    let (f_res, c_res) = tokio::join!(f_fut, c_fut);
    let parse_lines = |res: std::io::Result<std::process::Output>| -> Vec<String> {
        match res {
            Ok(out) if out.status.success() => String::from_utf8_lossy(&out.stdout)
                .lines()
                .map(|l| l.trim().to_string())
                .filter(|l| !l.is_empty() && !l.starts_with("==>"))
                .take(40)
                .collect(),
            _ => Vec::new(),
        }
    };

    Ok(BrewSearchResult {
        formulae: parse_lines(f_res),
        casks: parse_lines(c_res),
    })
}

#[tauri::command]
pub async fn control_brew_service(name: String, action: String) -> Result<Vec<BrewService>, String> {
    if !matches!(action.as_str(), "start" | "stop" | "restart") {
        return Err(tr("不支持的服务操作", "Unsupported service action").to_string());
    }
    let brew_bin = find_brew().ok_or_else(|| tr("未找到 brew 可执行文件", "brew executable not found").to_string())?;
    let mut cmd = command_with_env(&brew_bin);
    cmd.args(["services", &action, &name])
        .env("HOMEBREW_NO_AUTO_UPDATE", "1")
        .env("HOMEBREW_NO_COLOR", "1");
    let out = cmd.output().await.map_err(|e| e.to_string())?;
    if !out.status.success() {
        return Err(String::from_utf8_lossy(&out.stderr).trim().to_string());
    }

    let mut list_cmd = command_with_env(&brew_bin);
    list_cmd
        .args(["services", "list", "--json"])
        .env("HOMEBREW_NO_AUTO_UPDATE", "1")
        .env("HOMEBREW_NO_COLOR", "1");
    let list_out = list_cmd.output().await.map_err(|e| e.to_string())?;
    Ok(parse_services_json(&String::from_utf8_lossy(
        &list_out.stdout,
    )))
}

#[tauri::command]
pub async fn run_brew_task(
    app: AppHandle,
    state: tauri::State<'_, Arc<BrewState>>,
    action: String,
    package: Option<String>,
    is_cask: Option<bool>,
) -> Result<i32, String> {
    let brew_bin = find_brew().ok_or_else(|| tr("未找到 brew 可执行文件", "brew executable not found").to_string())?;
    let _guard = state.action_lock.lock().await;

    let mut args: Vec<String> = Vec::new();
    let cask_flag = is_cask.unwrap_or(false);
    match action.as_str() {
        "update" => args.push("update".to_string()),
        "upgrade_all" => args.push("upgrade".to_string()),
        "upgrade" => {
            let pkg = package.ok_or_else(|| tr("缺少包名", "Missing package name").to_string())?;
            args.push("upgrade".to_string());
            if cask_flag {
                args.push("--cask".to_string());
            }
            args.push(pkg);
        }
        "install" => {
            let pkg = package.ok_or_else(|| tr("缺少包名", "Missing package name").to_string())?;
            args.push("install".to_string());
            if cask_flag {
                args.push("--cask".to_string());
            }
            args.push(pkg);
        }
        "uninstall" => {
            let pkg = package.ok_or_else(|| tr("缺少包名", "Missing package name").to_string())?;
            args.push("uninstall".to_string());
            if cask_flag {
                args.push("--cask".to_string());
            }
            args.push(pkg);
        }
        "pin" => {
            let pkg = package.ok_or_else(|| tr("缺少包名", "Missing package name").to_string())?;
            args.extend(["pin".to_string(), pkg]);
        }
        "unpin" => {
            let pkg = package.ok_or_else(|| tr("缺少包名", "Missing package name").to_string())?;
            args.extend(["unpin".to_string(), pkg]);
        }
        "cleanup" => args.extend(["cleanup".to_string(), "--prune=all".to_string()]),
        "cleanup_dry_run" => args.extend(["cleanup".to_string(), "-n".to_string()]),
        "autoremove" => args.push("autoremove".to_string()),
        "doctor" => args.push("doctor".to_string()),
        _ => return Err(tr_format!("不支持的 Homebrew 操作: {action}", "Unsupported Homebrew action: {action}")),
    }

    let _ = app.emit(
        "brew://log",
        BrewLogEvent {
            action: action.clone(),
            line: format!("$ brew {}", args.join(" ")),
            stream: "meta".to_string(),
            done: false,
            exit_code: None,
        },
    );

    let mut cmd = command_with_env(&brew_bin);
    cmd.args(&args)
        .env("HOMEBREW_NO_COLOR", "1")
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped());
    if action != "update" {
        cmd.env("HOMEBREW_NO_AUTO_UPDATE", "1");
    }

    let mut child = cmd.spawn().map_err(|e| tr_format!("启动 brew 失败: {e}", "Could not start brew: {e}"))?;
    let stdout = child.stdout.take();
    let stderr = child.stderr.take();

    let app_out = app.clone();
    let act_out = action.clone();
    let t_out = tokio::spawn(async move {
        if let Some(out) = stdout {
            let mut lines = BufReader::new(out).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                let _ = app_out.emit(
                    "brew://log",
                    BrewLogEvent {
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
                    "brew://log",
                    BrewLogEvent {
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
        "brew://log",
        BrewLogEvent {
            action,
            line: tr_format!("进程已结束 (exit code: {code})", "Process finished (exit code: {code})"),
            stream: "meta".to_string(),
            done: true,
            exit_code: Some(code),
        },
    );

    Ok(code)
}

#[tauri::command]
pub async fn export_brewfile(save_path: Option<String>) -> Result<String, String> {
    let brew_bin = find_brew().ok_or_else(|| tr("未找到 brew 可执行文件", "brew executable not found").to_string())?;
    let mut cmd = command_with_env(&brew_bin);
    cmd.args(["bundle", "dump", "--file=-"])
        .env("HOMEBREW_NO_AUTO_UPDATE", "1")
        .env("HOMEBREW_NO_COLOR", "1");
    let out = cmd.output().await.map_err(|e| e.to_string())?;
    if !out.status.success() {
        return Err(String::from_utf8_lossy(&out.stderr).trim().to_string());
    }
    let content = String::from_utf8_lossy(&out.stdout).to_string();
    if let Some(path) = save_path {
        let p = crate::env_path::expand_tilde(&path);
        tokio::fs::write(&p, &content)
            .await
            .map_err(|e| tr_format!("写入 Brewfile 失败: {e}", "Could not write Brewfile: {e}"))?;
    }
    Ok(content)
}
