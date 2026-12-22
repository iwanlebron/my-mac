use crate::i18n::{tr, tr_format};
use serde::{Deserialize, Serialize};
use std::cmp::Ordering;
use std::os::unix::fs::PermissionsExt;
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, Ordering as AtomicOrdering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Emitter};
use tokio::process::Command;
use tokio_util::sync::CancellationToken;

const GITHUB_OWNER: &str = "iwanlebron";
const GITHUB_REPO: &str = "my-mac-pulse";
const EXPECTED_BUNDLE_ID: &str = "com.iwanlebron.mymacpulse";
const EXPECTED_APP_NAME: &str = "MyMacPulse.app";
const EXPECTED_BINARY_NAME: &str = "MyMacPulse";

pub const CURRENT_VERSION: &str = env!("CARGO_PKG_VERSION");

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UpdateInfo {
    pub current_version: String,
    pub latest_version: String,
    pub has_update: bool,
    pub tag_name: String,
    pub release_name: String,
    pub release_notes: String,
    pub release_url: String,
    pub published_at: Option<String>,
    pub asset_name: Option<String>,
    pub asset_url: Option<String>,
    pub asset_size: Option<u64>,
    pub sha256: Option<String>,
    pub sha256sums_url: Option<String>,
    pub can_install_in_place: bool,
    pub install_target_path: Option<String>,
    pub fallback_reason: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "phase", rename_all = "snake_case")]
pub enum UpdateProgress {
    Downloading {
        downloaded_bytes: u64,
        total_bytes: Option<u64>,
    },
    Verifying,
    Mounting,
    Installing,
    Restarting,
    OpenedDmg {
        dmg_path: String,
        message: String,
    },
    Cancelled,
    Error {
        error: String,
    },
}

pub struct UpdaterState {
    cache_dir: PathBuf,
    busy: AtomicBool,
    cancellable: AtomicBool,
    cancel: Mutex<Option<CancellationToken>>,
    latest: Mutex<Option<UpdateInfo>>,
    last_dmg_path: Mutex<Option<PathBuf>>,
}

struct BusyGuard<'a> {
    state: &'a UpdaterState,
}

impl<'a> Drop for BusyGuard<'a> {
    fn drop(&mut self) {
        self.state.cancellable.store(false, AtomicOrdering::SeqCst);
        if let Ok(mut guard) = self.state.cancel.lock() {
            *guard = None;
        }
        self.state.busy.store(false, AtomicOrdering::SeqCst);
    }
}

impl UpdaterState {
    pub fn new(cache_dir: Option<PathBuf>) -> Arc<Self> {
        let base = cache_dir
            .unwrap_or_else(|| std::env::temp_dir().join("com.iwanlebron.mymacpulse"))
            .join("updates");
        Arc::new(Self {
            cache_dir: base,
            busy: AtomicBool::new(false),
            cancellable: AtomicBool::new(false),
            cancel: Mutex::new(None),
            latest: Mutex::new(None),
            last_dmg_path: Mutex::new(None),
        })
    }

    fn try_begin(&self) -> Option<(BusyGuard<'_>, CancellationToken)> {
        if self
            .busy
            .compare_exchange(false, true, AtomicOrdering::SeqCst, AtomicOrdering::SeqCst)
            .is_err()
        {
            return None;
        }
        let token = CancellationToken::new();
        self.cancellable.store(true, AtomicOrdering::SeqCst);
        if let Ok(mut guard) = self.cancel.lock() {
            *guard = Some(token.clone());
        }
        Some((BusyGuard { state: self }, token))
    }

    fn disable_cancel(&self) {
        self.cancellable.store(false, AtomicOrdering::SeqCst);
    }

    fn cancel_active(&self) -> bool {
        if !self.cancellable.load(AtomicOrdering::SeqCst) {
            return false;
        }
        if let Ok(guard) = self.cancel.lock() {
            if let Some(token) = guard.as_ref() {
                token.cancel();
                return true;
            }
        }
        false
    }
}

#[derive(Debug, Deserialize)]
struct GithubRelease {
    tag_name: String,
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    body: Option<String>,
    html_url: String,
    #[serde(default)]
    published_at: Option<String>,
    #[serde(default)]
    assets: Vec<GithubAsset>,
}

#[derive(Debug, Deserialize)]
struct GithubAsset {
    name: String,
    browser_download_url: String,
    #[serde(default)]
    size: Option<u64>,
    #[serde(default)]
    digest: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct SemVer {
    major: u64,
    minor: u64,
    patch: u64,
    pre: Option<Vec<String>>,
}

impl SemVer {
    fn parse(raw: &str) -> Option<Self> {
        let trimmed = raw.trim();
        let stripped = trimmed
            .strip_prefix('v')
            .or_else(|| trimmed.strip_prefix('V'))
            .unwrap_or(trimmed);
        let without_build = stripped.split('+').next().unwrap_or(stripped);
        let (core, pre_str) = match without_build.split_once('-') {
            Some((c, p)) => (c, Some(p)),
            None => (without_build, None),
        };

        let mut parts = core.split('.');
        let major = parts.next()?.parse::<u64>().ok()?;
        let minor = parts.next()?.parse::<u64>().ok()?;
        let patch = match parts.next() {
            Some(p) => p.parse::<u64>().ok()?,
            None => 0,
        };
        if parts.next().is_some() {
            return None;
        }

        let pre = match pre_str {
            Some(p) if !p.is_empty() => {
                let ids: Vec<String> = p.split('.').map(|s| s.to_string()).collect();
                if ids.iter().any(|s| s.is_empty()) {
                    return None;
                }
                Some(ids)
            }
            Some(_) => return None,
            None => None,
        };

        Some(Self {
            major,
            minor,
            patch,
            pre,
        })
    }
}

impl Ord for SemVer {
    fn cmp(&self, other: &Self) -> Ordering {
        (self.major, self.minor, self.patch)
            .cmp(&(other.major, other.minor, other.patch))
            .then_with(|| match (&self.pre, &other.pre) {
                (None, None) => Ordering::Equal,
                (None, Some(_)) => Ordering::Greater,
                (Some(_), None) => Ordering::Less,
                (Some(a), Some(b)) => {
                    for (lhs, rhs) in a.iter().zip(b.iter()) {
                        let ord = match (lhs.parse::<u64>(), rhs.parse::<u64>()) {
                            (Ok(ln), Ok(rn)) => ln.cmp(&rn),
                            (Ok(_), Err(_)) => Ordering::Less,
                            (Err(_), Ok(_)) => Ordering::Greater,
                            (Err(_), Err(_)) => lhs.cmp(rhs),
                        };
                        if ord != Ordering::Equal {
                            return ord;
                        }
                    }
                    a.len().cmp(&b.len())
                }
            })
    }
}

impl PartialOrd for SemVer {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

fn is_newer_version(current: &str, latest: &str) -> bool {
    match (SemVer::parse(current), SemVer::parse(latest)) {
        (Some(cur), Some(lat)) => lat > cur,
        _ => {
            let norm = |s: &str| {
                s.trim()
                    .trim_start_matches('v')
                    .trim_start_matches('V')
                    .to_string()
            };
            norm(latest) != norm(current)
        }
    }
}

fn is_trusted_github_url(url: &str) -> bool {
    let Some(rest) = url.strip_prefix("https://") else {
        return false;
    };
    let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
    if authority.is_empty() || authority.contains('@') {
        return false;
    }
    let host = authority.split(':').next().unwrap_or("").to_ascii_lowercase();
    host == "github.com"
        || host == "api.github.com"
        || host.ends_with(".githubusercontent.com")
}

fn is_valid_sha256_hex(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit())
}

fn extract_digest_sha256(digest: Option<&str>) -> Option<String> {
    let raw = digest?.trim();
    let hex = raw
        .strip_prefix("sha256:")
        .or_else(|| raw.strip_prefix("SHA256:"))?;
    if is_valid_sha256_hex(hex) {
        Some(hex.to_ascii_lowercase())
    } else {
        None
    }
}

fn parse_sha256sums(content: &str, target_filename: &str) -> Option<String> {
    for line in content.lines() {
        let line = line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let mut parts = line.splitn(2, |c: char| c.is_ascii_whitespace());
        let Some(hash) = parts.next() else {
            continue;
        };
        let Some(rest) = parts.next() else {
            continue;
        };
        if !is_valid_sha256_hex(hash) {
            continue;
        }
        let file = rest.trim().trim_start_matches('*').trim_start_matches("./");
        let base = Path::new(file)
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or(file);
        if base == target_filename {
            return Some(hash.to_ascii_lowercase());
        }
    }
    None
}

fn select_dmg_asset(assets: &[GithubAsset]) -> Option<&GithubAsset> {
    let dmgs: Vec<&GithubAsset> = assets
        .iter()
        .filter(|a| {
            a.name.to_ascii_lowercase().ends_with(".dmg")
                && is_trusted_github_url(&a.browser_download_url)
        })
        .collect();

    if dmgs.is_empty() {
        return None;
    }

    if let Some(universal) = dmgs
        .iter()
        .find(|a| a.name.to_ascii_lowercase().contains("universal"))
    {
        return Some(*universal);
    }

    let arch_tokens: &[&str] = if cfg!(target_arch = "aarch64") {
        &["aarch64", "arm64"]
    } else {
        &["x86_64", "x64", "intel"]
    };
    if let Some(arch_match) = dmgs.iter().find(|a| {
        let lower = a.name.to_ascii_lowercase();
        arch_tokens.iter().any(|tok| lower.contains(tok))
    }) {
        return Some(*arch_match);
    }

    dmgs.first().copied()
}

fn select_sha256sums_asset(assets: &[GithubAsset]) -> Option<&GithubAsset> {
    assets.iter().find(|a| {
        let lower = a.name.to_ascii_lowercase();
        (lower == "sha256sums.txt" || lower == "sha256sums")
            && is_trusted_github_url(&a.browser_download_url)
    })
}

fn locate_app_bundle_from_exe(exe_path: &Path) -> Option<PathBuf> {
    // Expected layout: /Applications/MyMacPulse.app/Contents/MacOS/MyMacPulse
    let macos_dir = exe_path.parent()?;
    if macos_dir.file_name()?.to_str()? != "MacOS" {
        return None;
    }
    let contents_dir = macos_dir.parent()?;
    if contents_dir.file_name()?.to_str()? != "Contents" {
        return None;
    }
    let bundle_dir = contents_dir.parent()?;
    if bundle_dir.extension()?.to_str()? != "app" {
        return None;
    }
    Some(bundle_dir.to_path_buf())
}

struct InstallTargetCheck {
    can_install_in_place: bool,
    target_path: Option<PathBuf>,
    fallback_reason: Option<String>,
}

fn inspect_install_target_from_exe(exe_path: &Path) -> InstallTargetCheck {
    let Some(bundle_path) = locate_app_bundle_from_exe(exe_path) else {
        return InstallTargetCheck {
            can_install_in_place: false,
            target_path: None,
            fallback_reason: Some(
                tr(
                    "当前处于开发模式，点击更新将下载校验并打开 DMG 安装包。",
                    "Running in development mode. Updating will download, verify, and open the DMG installer.",
                )
                .to_string(),
            ),
        };
    };

    let bundle_str = bundle_path.to_string_lossy();
    if bundle_str.contains("/AppTranslocation/") || bundle_str.starts_with("/Volumes/") {
        return InstallTargetCheck {
            can_install_in_place: false,
            target_path: Some(bundle_path),
            fallback_reason: Some(
                tr(
                    "应用正从临时或只读目录运行，更新将下载并打开 DMG，请拖入「应用程序」文件夹。",
                    "Running from a temporary or read-only volume. Updating will open the DMG so you can drag the app into Applications.",
                )
                .to_string(),
            ),
        };
    }

    let Some(parent_dir) = bundle_path.parent() else {
        return InstallTargetCheck {
            can_install_in_place: false,
            target_path: Some(bundle_path),
            fallback_reason: Some(
                tr(
                    "无法确定安装目录，更新将下载并打开 DMG 安装包。",
                    "Could not determine the install directory. Updating will download and open the DMG.",
                )
                .to_string(),
            ),
        };
    };

    // Probe write permission in the parent directory (same filesystem ensures atomic rename).
    match tempfile::NamedTempFile::new_in(parent_dir) {
        Ok(_) => InstallTargetCheck {
            can_install_in_place: true,
            target_path: Some(bundle_path),
            fallback_reason: None,
        },
        Err(_) => InstallTargetCheck {
            can_install_in_place: false,
            target_path: Some(bundle_path),
            fallback_reason: Some(
                tr(
                    "当前安装目录没有写入权限，更新将下载并打开 DMG，请手动拖入「应用程序」。",
                    "No write permission for the current install folder. Updating will open the DMG for manual installation.",
                )
                .to_string(),
            ),
        },
    }
}

fn inspect_install_target() -> InstallTargetCheck {
    match std::env::current_exe().map(|p| p.canonicalize().unwrap_or(p)) {
        Ok(exe) => inspect_install_target_from_exe(&exe),
        Err(_) => InstallTargetCheck {
            can_install_in_place: false,
            target_path: None,
            fallback_reason: Some(
                tr(
                    "无法定位当前应用路径，更新将下载并打开 DMG 安装包。",
                    "Could not locate the running app bundle. Updating will open the DMG installer.",
                )
                .to_string(),
            ),
        },
    }
}

fn emit_progress(app: &AppHandle, progress: UpdateProgress) {
    let _ = app.emit("updater://progress", progress);
}

fn user_agent() -> String {
    format!("MyMacPulse/{CURRENT_VERSION}")
}

async fn curl_get_text(url: &str, accept: Option<&str>, timeout_secs: u64) -> Result<(u16, String), String> {
    if !is_trusted_github_url(url) {
        return Err(tr("检测到不受信任的下载地址", "Untrusted update URL").to_string());
    }

    let mut cmd = Command::new("/usr/bin/curl");
    cmd.args([
        "-sSL",
        "--proto",
        "=https",
        "--tlsv1.2",
        "--proto-redir",
        "=https",
        "--connect-timeout",
        "10",
        "--max-time",
        &timeout_secs.to_string(),
        "-H",
        &format!("User-Agent: {}", user_agent()),
        "-w",
        "\n%{http_code}",
    ]);
    if let Some(acc) = accept {
        cmd.args([
            "-H",
            &format!("Accept: {acc}"),
            "-H",
            "X-GitHub-Api-Version: 2022-11-28",
        ]);
    }
    cmd.arg(url);

    let output = cmd.output().await.map_err(|e| {
        tr_format!(
            "无法调用系统网络工具：{e}",
            "Failed to invoke system curl: {e}"
        )
    })?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        let detail = if stderr.is_empty() {
            tr("请检查网络连接或代理设置", "Please check your network connection or proxy settings").to_string()
        } else {
            stderr
        };
        return Err(tr_format!(
            "连接 GitHub 失败：{detail}",
            "Failed to reach GitHub: {detail}"
        ));
    }

    let raw = String::from_utf8_lossy(&output.stdout);
    let (body, code_str) = raw.rsplit_once('\n').unwrap_or(("", raw.trim()));
    let status = code_str.trim().parse::<u16>().unwrap_or(0);
    Ok((status, body.to_string()))
}

async fn download_with_progress(
    app: &AppHandle,
    url: &str,
    dest_part: &Path,
    total_bytes: Option<u64>,
    cancel: &CancellationToken,
) -> Result<(), DownloadError> {
    if !is_trusted_github_url(url) {
        return Err(DownloadError::Failed(
            tr("检测到不受信任的下载地址", "Untrusted download URL").to_string(),
        ));
    }

    let _ = tokio::fs::remove_file(dest_part).await;

    let mut child = Command::new("/usr/bin/curl")
        .args([
            "-fSL",
            "--proto",
            "=https",
            "--tlsv1.2",
            "--proto-redir",
            "=https",
            "--connect-timeout",
            "15",
            "-H",
            &format!("User-Agent: {}", user_agent()),
            "-o",
        ])
        .arg(dest_part)
        .arg(url)
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| {
            DownloadError::Failed(tr_format!(
                "启动下载失败：{e}",
                "Failed to start download: {e}"
            ))
        })?;

    let mut ticker = tokio::time::interval(Duration::from_millis(160));
    let mut last_sent = u64::MAX;

    loop {
        tokio::select! {
            _ = cancel.cancelled() => {
                let _ = child.kill().await;
                let _ = child.wait().await;
                let _ = tokio::fs::remove_file(dest_part).await;
                return Err(DownloadError::Cancelled);
            }
            _ = ticker.tick() => {
                if let Ok(Some(status)) = child.try_wait() {
                    if status.success() {
                        let final_bytes = tokio::fs::metadata(dest_part)
                            .await
                            .map(|m| m.len())
                            .unwrap_or_else(|_| total_bytes.unwrap_or(0));
                        emit_progress(app, UpdateProgress::Downloading {
                            downloaded_bytes: final_bytes,
                            total_bytes: total_bytes.or(Some(final_bytes)),
                        });
                        return Ok(());
                    }
                    let mut err_buf = String::new();
                    if let Some(mut stderr) = child.stderr.take() {
                        use tokio::io::AsyncReadExt;
                        let _ = stderr.read_to_string(&mut err_buf).await;
                    }
                    let _ = tokio::fs::remove_file(dest_part).await;
                    let detail = err_buf.trim();
                    let msg = if detail.is_empty() {
                        tr("下载安装包失败，请稍后重试", "Download failed. Please try again.").to_string()
                    } else {
                        tr_format!("下载安装包失败：{detail}", "Download failed: {detail}")
                    };
                    return Err(DownloadError::Failed(msg));
                }

                let downloaded = tokio::fs::metadata(dest_part)
                    .await
                    .map(|m| m.len())
                    .unwrap_or(0);
                if downloaded != last_sent {
                    last_sent = downloaded;
                    emit_progress(app, UpdateProgress::Downloading {
                        downloaded_bytes: downloaded,
                        total_bytes,
                    });
                }
            }
        }
    }
}

enum DownloadError {
    Cancelled,
    Failed(String),
}

async fn compute_file_sha256(path: &Path) -> Result<String, String> {
    let output = Command::new("/usr/bin/shasum")
        .args(["-a", "256"])
        .arg(path)
        .output()
        .await
        .map_err(|e| tr_format!("计算 SHA-256 失败：{e}", "Failed to compute SHA-256: {e}"))?;

    if !output.status.success() {
        return Err(tr("无法计算安装包 SHA-256 校验和", "Could not compute installer SHA-256").to_string());
    }
    let stdout = String::from_utf8_lossy(&output.stdout);
    let hash = stdout
        .split_whitespace()
        .next()
        .unwrap_or("")
        .to_ascii_lowercase();
    if !is_valid_sha256_hex(&hash) {
        return Err(tr("SHA-256 校验输出异常", "Unexpected SHA-256 output").to_string());
    }
    Ok(hash)
}

async fn verify_dmg_checksum(
    dmg_path: &Path,
    asset_name: &str,
    api_digest: Option<&str>,
    sha256sums_url: Option<&str>,
) -> Result<(), String> {
    let mut from_sums: Option<String> = None;
    if let Some(sums_url) = sha256sums_url {
        match curl_get_text(sums_url, None, 15).await {
            Ok((200, text)) => {
                from_sums = parse_sha256sums(&text, asset_name);
            }
            Ok((code, _)) => {
                return Err(tr_format!(
                    "下载 SHA256SUMS.txt 失败（HTTP {code}）",
                    "Failed to download SHA256SUMS.txt (HTTP {code})"
                ));
            }
            Err(e) => return Err(e),
        }
    }

    let expected = match (from_sums, api_digest.map(|s| s.to_ascii_lowercase())) {
        (Some(a), Some(b)) => {
            if a != b {
                return Err(tr(
                    "Release 校验和信息不一致，已中止安装",
                    "Release checksum mismatch detected; installation aborted",
                )
                .to_string());
            }
            Some(a)
        }
        (Some(a), None) => Some(a),
        (None, Some(b)) => Some(b),
        (None, None) => None,
    };

    if let Some(expected_hash) = expected {
        let actual = compute_file_sha256(dmg_path).await?;
        if actual != expected_hash {
            return Err(tr(
                "安装包 SHA-256 校验失败，文件可能已损坏，请重试",
                "Installer SHA-256 verification failed. The file may be corrupted; please try again.",
            )
            .to_string());
        }
    }

    Ok(())
}

async fn detach_dmg(mount_dir: &Path) {
    let _ = Command::new("/usr/bin/hdiutil")
        .args(["detach", "-force", "-quiet"])
        .arg(mount_dir)
        .output()
        .await;
    let _ = tokio::fs::remove_dir(mount_dir).await;
}

fn find_app_in_mount(mount_dir: &Path) -> Result<PathBuf, String> {
    let exact = mount_dir.join(EXPECTED_APP_NAME);
    if exact.is_dir() {
        return Ok(exact);
    }

    let entries = std::fs::read_dir(mount_dir).map_err(|e| {
        tr_format!(
            "读取已挂载 DMG 目录失败：{e}",
            "Failed to inspect mounted DMG: {e}"
        )
    })?;

    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() && path.extension().and_then(|s| s.to_str()) == Some("app") {
            return Ok(path);
        }
    }

    Err(tr("安装包中未找到应用程序（.app）", "No .app bundle found inside the DMG").to_string())
}

async fn verify_app_bundle(app_path: &Path) -> Result<(), String> {
    let info_plist = app_path.join("Contents/Info.plist");
    let binary_path = app_path.join("Contents/MacOS").join(EXPECTED_BINARY_NAME);
    if !info_plist.is_file() || !binary_path.is_file() {
        return Err(tr(
            "安装包结构不完整，已中止更新",
            "Downloaded app bundle is incomplete; update aborted",
        )
        .to_string());
    }

    let plutil_out = Command::new("/usr/bin/plutil")
        .args(["-extract", "CFBundleIdentifier", "raw"])
        .arg(&info_plist)
        .output()
        .await
        .map_err(|e| tr_format!("读取应用标识失败：{e}", "Failed to inspect bundle identifier: {e}"))?;

    if !plutil_out.status.success() {
        return Err(tr("无法验证新版本的 Bundle ID", "Could not verify bundle identifier").to_string());
    }
    let bundle_id = String::from_utf8_lossy(&plutil_out.stdout).trim().to_string();
    if bundle_id != EXPECTED_BUNDLE_ID {
        return Err(tr_format!(
            "安装包应用标识不匹配（{bundle_id}），已中止更新",
            "Bundle identifier mismatch ({bundle_id}); update aborted"
        ));
    }

    let codesign_out = Command::new("/usr/bin/codesign")
        .args(["--verify", "--deep", "--strict"])
        .arg(app_path)
        .output()
        .await
        .map_err(|e| tr_format!("校验应用签名失败：{e}", "Failed to run codesign verify: {e}"))?;

    if !codesign_out.status.success() {
        return Err(tr(
            "新版本应用签名校验未通过，已中止更新",
            "Code signature verification failed for the downloaded app; update aborted",
        )
        .to_string());
    }

    Ok(())
}

fn spawn_replace_and_restart_script(
    script_dir: &Path,
    target_app: &Path,
    staging_app: &Path,
    backup_app: &Path,
) -> Result<(), String> {
    let pid = std::process::id();
    let script_path = script_dir.join(format!("apply-update-{pid}.sh"));

    let script_body = r#"#!/bin/sh
PID="$1"
TARGET="$2"
STAGING="$3"
BACKUP="$4"
SELF="$5"

i=0
while kill -0 "$PID" 2>/dev/null; do
  if [ "$i" -ge 150 ]; then
    break
  fi
  sleep 0.1
  i=$((i + 1))
done

rm -rf "$BACKUP"
if mv "$TARGET" "$BACKUP"; then
  if mv "$STAGING" "$TARGET"; then
    rm -rf "$BACKUP"
    /usr/bin/open -n "$TARGET"
  else
    mv "$BACKUP" "$TARGET" 2>/dev/null || true
    rm -rf "$STAGING"
    /usr/bin/open -n "$TARGET"
  fi
else
  rm -rf "$STAGING"
fi

rm -f "$SELF"
"#;

    std::fs::write(&script_path, script_body)
        .map_err(|e| tr_format!("准备更新脚本失败：{e}", "Failed to write update helper: {e}"))?;
    std::fs::set_permissions(&script_path, std::fs::Permissions::from_mode(0o700))
        .map_err(|e| tr_format!("设置更新脚本权限失败：{e}", "Failed to chmod update helper: {e}"))?;

    let mut cmd = std::process::Command::new("/bin/sh");
    cmd.arg(&script_path)
        .arg(pid.to_string())
        .arg(target_app)
        .arg(staging_app)
        .arg(backup_app)
        .arg(&script_path)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());

    // Detach into a new session so the helper survives when the current app exits.
    unsafe {
        cmd.pre_exec(|| {
            libc::setsid();
            Ok(())
        });
    }

    cmd.spawn()
        .map_err(|e| tr_format!("启动更新替换进程失败：{e}", "Failed to launch update helper: {e}"))?;

    Ok(())
}

fn cleanup_stale_cache(cache_dir: &Path) {
    let Ok(entries) = std::fs::read_dir(cache_dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            let _ = std::fs::remove_dir_all(&path);
        } else {
            let _ = std::fs::remove_file(&path);
        }
    }
}

#[tauri::command]
pub fn get_app_version() -> String {
    CURRENT_VERSION.to_string()
}

#[tauri::command]
pub async fn check_for_updates(
    state: tauri::State<'_, Arc<UpdaterState>>,
) -> Result<UpdateInfo, String> {
    let api_url = format!("https://api.github.com/repos/{GITHUB_OWNER}/{GITHUB_REPO}/releases/latest");
    let (status, body) = curl_get_text(&api_url, Some("application/vnd.github+json"), 20).await?;

    match status {
        200 => {}
        404 => {
            return Err(tr(
                "GitHub 仓库暂无正式发布版本",
                "No published releases found on GitHub yet",
            )
            .to_string());
        }
        403 | 429 => {
            return Err(tr(
                "GitHub API 访问频率受限，请稍后再试",
                "GitHub API rate limit reached. Please try again later.",
            )
            .to_string());
        }
        code => {
            return Err(tr_format!(
                "检查更新失败（GitHub 返回 HTTP {code}）",
                "Update check failed (GitHub returned HTTP {code})"
            ));
        }
    }

    let release: GithubRelease = serde_json::from_str(&body).map_err(|e| {
        tr_format!(
            "解析 GitHub Release 响应失败：{e}",
            "Failed to parse GitHub release response: {e}"
        )
    })?;

    if !is_trusted_github_url(&release.html_url) {
        return Err(tr("Release 页面地址不受信任", "Untrusted release URL").to_string());
    }

    let latest_version = release
        .tag_name
        .trim()
        .trim_start_matches('v')
        .trim_start_matches('V')
        .to_string();
    let has_update = is_newer_version(CURRENT_VERSION, &release.tag_name);

    let dmg = select_dmg_asset(&release.assets);
    let sums = select_sha256sums_asset(&release.assets);
    let target = inspect_install_target();

    let info = UpdateInfo {
        current_version: CURRENT_VERSION.to_string(),
        latest_version,
        has_update,
        tag_name: release.tag_name.clone(),
        release_name: release
            .name
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| format!("MyMacPulse {}", release.tag_name)),
        release_notes: release.body.unwrap_or_default().trim().to_string(),
        release_url: release.html_url,
        published_at: release.published_at,
        asset_name: dmg.map(|a| a.name.clone()),
        asset_url: dmg.map(|a| a.browser_download_url.clone()),
        asset_size: dmg.and_then(|a| a.size),
        sha256: dmg.and_then(|a| extract_digest_sha256(a.digest.as_deref())),
        sha256sums_url: sums.map(|a| a.browser_download_url.clone()),
        can_install_in_place: target.can_install_in_place,
        install_target_path: target.target_path.map(|p| p.to_string_lossy().to_string()),
        fallback_reason: target.fallback_reason,
    };

    if let Ok(mut guard) = state.latest.lock() {
        *guard = Some(info.clone());
    }

    Ok(info)
}

#[tauri::command]
pub fn cancel_update(app: AppHandle, state: tauri::State<'_, Arc<UpdaterState>>) -> bool {
    let cancelled = state.cancel_active();
    if cancelled {
        emit_progress(&app, UpdateProgress::Cancelled);
    }
    cancelled
}

#[tauri::command]
pub fn open_downloaded_dmg(state: tauri::State<'_, Arc<UpdaterState>>) -> Result<(), String> {
    let path = state
        .last_dmg_path
        .lock()
        .ok()
        .and_then(|g| g.clone())
        .filter(|p| p.is_file() && p.starts_with(&state.cache_dir))
        .ok_or_else(|| tr("未找到已下载的安装包", "Downloaded DMG not found").to_string())?;

    std::process::Command::new("/usr/bin/open")
        .arg(&path)
        .spawn()
        .map_err(|e| tr_format!("打开安装包失败：{e}", "Failed to open DMG: {e}"))?;
    Ok(())
}

#[tauri::command]
pub async fn install_update(
    app: AppHandle,
    state: tauri::State<'_, Arc<UpdaterState>>,
    expected_tag: String,
) -> Result<(), String> {
    let cached = state
        .latest
        .lock()
        .ok()
        .and_then(|g| g.clone())
        .ok_or_else(|| {
            tr("请先点击「检查更新」获取最新版本信息", "Please check for updates first").to_string()
        })?;

    if cached.tag_name != expected_tag {
        return Err(tr(
            "更新信息已过期，请重新检查更新",
            "Update metadata is stale; please check for updates again",
        )
        .to_string());
    }

    if !cached.has_update {
        return Err(tr("当前已是最新版本", "You are already on the latest version").to_string());
    }

    let asset_name = cached
        .asset_name
        .clone()
        .ok_or_else(|| tr("该版本未提供 macOS DMG 安装包", "No macOS DMG installer found for this release").to_string())?;
    let asset_url = cached
        .asset_url
        .clone()
        .ok_or_else(|| tr("缺少安装包下载地址", "Missing installer download URL").to_string())?;

    let Some((_guard, cancel)) = state.try_begin() else {
        return Err(tr("已有更新任务正在进行中", "An update is already in progress").to_string());
    };

    let result = run_install_flow(&app, &state, &cached, &asset_name, &asset_url, &cancel).await;
    if let Err(ref err) = result {
        if err != "__CANCELLED__" {
            emit_progress(&app, UpdateProgress::Error { error: err.clone() });
        }
    }

    match result {
        Ok(()) => Ok(()),
        Err(ref e) if e == "__CANCELLED__" => Ok(()),
        Err(e) => Err(e),
    }
}

async fn run_install_flow(
    app: &AppHandle,
    state: &UpdaterState,
    info: &UpdateInfo,
    asset_name: &str,
    asset_url: &str,
    cancel: &CancellationToken,
) -> Result<(), String> {
    tokio::fs::create_dir_all(&state.cache_dir)
        .await
        .map_err(|e| tr_format!("创建更新缓存目录失败：{e}", "Failed to create update cache directory: {e}"))?;
    cleanup_stale_cache(&state.cache_dir);

    let safe_name = Path::new(asset_name)
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("MyMacPulse-update.dmg");
    let dmg_part = state.cache_dir.join(format!("{safe_name}.part"));
    let dmg_path = state.cache_dir.join(safe_name);

    emit_progress(
        app,
        UpdateProgress::Downloading {
            downloaded_bytes: 0,
            total_bytes: info.asset_size,
        },
    );

    match download_with_progress(app, asset_url, &dmg_part, info.asset_size, cancel).await {
        Ok(()) => {}
        Err(DownloadError::Cancelled) => {
            emit_progress(app, UpdateProgress::Cancelled);
            return Err("__CANCELLED__".to_string());
        }
        Err(DownloadError::Failed(msg)) => return Err(msg),
    }

    tokio::fs::rename(&dmg_part, &dmg_path)
        .await
        .map_err(|e| tr_format!("保存安装包失败：{e}", "Failed to finalize installer file: {e}"))?;

    if cancel.is_cancelled() {
        let _ = tokio::fs::remove_file(&dmg_path).await;
        emit_progress(app, UpdateProgress::Cancelled);
        return Err("__CANCELLED__".to_string());
    }

    // Step 2: SHA-256 verification
    emit_progress(app, UpdateProgress::Verifying);
    if let Err(err) = verify_dmg_checksum(
        &dmg_path,
        safe_name,
        info.sha256.as_deref(),
        info.sha256sums_url.as_deref(),
    )
    .await
    {
        let _ = tokio::fs::remove_file(&dmg_path).await;
        return Err(err);
    }

    if cancel.is_cancelled() {
        let _ = tokio::fs::remove_file(&dmg_path).await;
        emit_progress(app, UpdateProgress::Cancelled);
        return Err("__CANCELLED__".to_string());
    }

    // Re-check install target right before mounting/replacing
    let target = inspect_install_target();
    if !target.can_install_in_place {
        if let Ok(mut guard) = state.last_dmg_path.lock() {
            *guard = Some(dmg_path.clone());
        }
        let _ = std::process::Command::new("/usr/bin/open")
            .arg(&dmg_path)
            .spawn();
        let message = target.fallback_reason.unwrap_or_else(|| {
            tr(
                "安装包已校验并打开，请将 MyMacPulse 拖入「应用程序」完成更新。",
                "The verified DMG has been opened. Drag MyMacPulse into Applications to complete the update.",
            )
            .to_string()
        });
        emit_progress(
            app,
            UpdateProgress::OpenedDmg {
                dmg_path: dmg_path.to_string_lossy().to_string(),
                message,
            },
        );
        return Ok(());
    }

    let target_app = target.target_path.ok_or_else(|| {
        tr("无法定位当前应用路径", "Could not locate current app bundle").to_string()
    })?;
    let parent_dir = target_app.parent().ok_or_else(|| {
        tr("无法确定安装目录", "Could not determine installation directory").to_string()
    })?;

    // Step 3: Mount DMG privately at an isolated mount point
    emit_progress(app, UpdateProgress::Mounting);
    let mount_dir = state
        .cache_dir
        .join(format!("mount-{}", std::process::id()));
    let _ = tokio::fs::remove_dir_all(&mount_dir).await;
    tokio::fs::create_dir_all(&mount_dir)
        .await
        .map_err(|e| tr_format!("创建挂载目录失败：{e}", "Failed to create mount point: {e}"))?;

    let attach_out = Command::new("/usr/bin/hdiutil")
        .args(["attach", "-nobrowse", "-readonly", "-mountpoint"])
        .arg(&mount_dir)
        .arg(&dmg_path)
        .output()
        .await
        .map_err(|e| tr_format!("挂载 DMG 失败：{e}", "Failed to mount DMG: {e}"))?;

    if !attach_out.status.success() {
        let _ = tokio::fs::remove_dir_all(&mount_dir).await;
        let stderr = String::from_utf8_lossy(&attach_out.stderr).trim().to_string();
        return Err(tr_format!(
            "挂载安装包失败：{stderr}",
            "Could not mount DMG installer: {stderr}"
        ));
    }

    // Ensure DMG is always detached from this point onward
    let install_prep: Result<(PathBuf, PathBuf), String> = async {
        let mounted_app = find_app_in_mount(&mount_dir)?;
        verify_app_bundle(&mounted_app).await?;

        if cancel.is_cancelled() {
            return Err("__CANCELLED__".to_string());
        }

        // Entering non-cancellable atomic replacement phase
        state.disable_cancel();
        emit_progress(app, UpdateProgress::Installing);

        let pid = std::process::id();
        let staging_app = parent_dir.join(format!(".MyMacPulse.app.update-{pid}"));
        let backup_app = parent_dir.join(format!(".MyMacPulse.app.backup-{pid}"));
        let _ = tokio::fs::remove_dir_all(&staging_app).await;
        let _ = tokio::fs::remove_dir_all(&backup_app).await;

        let ditto_out = Command::new("/usr/bin/ditto")
            .arg(&mounted_app)
            .arg(&staging_app)
            .output()
            .await
            .map_err(|e| tr_format!("复制新版本应用失败：{e}", "Failed to copy updated app: {e}"))?;

        if !ditto_out.status.success() {
            let _ = tokio::fs::remove_dir_all(&staging_app).await;
            let stderr = String::from_utf8_lossy(&ditto_out.stderr).trim().to_string();
            return Err(tr_format!(
                "复制新版本应用失败：{stderr}",
                "Failed to copy updated app: {stderr}"
            ));
        }

        Ok((staging_app, backup_app))
    }
    .await;

    detach_dmg(&mount_dir).await;

    let (staging_app, backup_app) = match install_prep {
        Ok(paths) => paths,
        Err(err) => {
            let _ = tokio::fs::remove_file(&dmg_path).await;
            if err == "__CANCELLED__" {
                emit_progress(app, UpdateProgress::Cancelled);
            }
            return Err(err);
        }
    };

    let _ = tokio::fs::remove_file(&dmg_path).await;

    if let Err(err) =
        spawn_replace_and_restart_script(&state.cache_dir, &target_app, &staging_app, &backup_app)
    {
        let _ = tokio::fs::remove_dir_all(&staging_app).await;
        return Err(err);
    }

    emit_progress(app, UpdateProgress::Restarting);
    tokio::time::sleep(Duration::from_millis(220)).await;
    app.exit(0);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compares_semver_versions_accurately() {
        assert!(is_newer_version("1.0.4", "v1.0.5"));
        assert!(is_newer_version("1.0.4", "1.1.0"));
        assert!(is_newer_version("1.0.4", "2.0.0"));
        assert!(is_newer_version("1.0.10", "v1.0.11"));
        assert!(!is_newer_version("1.0.4", "v1.0.4"));
        assert!(!is_newer_version("1.0.4", "v1.0.3"));
        assert!(is_newer_version("1.0.5-beta.1", "v1.0.5"));
        assert!(is_newer_version("1.0.5-beta.1", "v1.0.5-beta.2"));
        assert!(is_newer_version("1.0.5-beta.2", "v1.0.5-beta.10"));
        assert!(!is_newer_version("1.0.5", "v1.0.5-rc.1"));
    }

    #[test]
    fn validates_trusted_github_urls() {
        assert!(is_trusted_github_url(
            "https://github.com/iwanlebron/my-mac-pulse/releases/download/v1.0.5/MyMacPulse_1.0.5_universal.dmg"
        ));
        assert!(is_trusted_github_url(
            "https://objects.githubusercontent.com/github-production-release-asset/123"
        ));
        assert!(is_trusted_github_url(
            "https://api.github.com/repos/iwanlebron/my-mac-pulse/releases/latest"
        ));
        assert!(!is_trusted_github_url("http://github.com/foo/bar"));
        assert!(!is_trusted_github_url("https://evil.com/github.com/foo"));
        assert!(!is_trusted_github_url("https://github.com@evil.com/foo"));
        assert!(!is_trusted_github_url("https://notgithub.com/foo"));
    }

    #[test]
    fn parses_sha256sums_formats() {
        let hash = "dc8c45361208f2b54416ce87bd004fbd4863a468c20b0b45a2a188e924eb4fd7";
        let txt = format!(
            "# checksums\n{hash}  MyMacPulse_1.0.4_universal.dmg\n0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef *other.dmg\n"
        );
        assert_eq!(
            parse_sha256sums(&txt, "MyMacPulse_1.0.4_universal.dmg").as_deref(),
            Some(hash)
        );
        assert_eq!(
            parse_sha256sums(&format!("{hash}  ./MyMacPulse_1.0.4_universal.dmg\n"), "MyMacPulse_1.0.4_universal.dmg").as_deref(),
            Some(hash)
        );
        assert_eq!(parse_sha256sums(&txt, "missing.dmg"), None);
    }

    #[test]
    fn extracts_github_asset_digest() {
        let hash = "dc8c45361208f2b54416ce87bd004fbd4863a468c20b0b45a2a188e924eb4fd7";
        assert_eq!(
            extract_digest_sha256(Some(&format!("sha256:{hash}"))).as_deref(),
            Some(hash)
        );
        assert_eq!(extract_digest_sha256(Some("md5:1234")), None);
        assert_eq!(extract_digest_sha256(Some("sha256:short")), None);
    }

    #[test]
    fn selects_universal_dmg_first() {
        let assets = vec![
            GithubAsset {
                name: "SHA256SUMS.txt".into(),
                browser_download_url: "https://github.com/iwanlebron/my-mac-pulse/releases/download/v1.0.5/SHA256SUMS.txt".into(),
                size: Some(97),
                digest: None,
            },
            GithubAsset {
                name: "MyMacPulse_1.0.5_aarch64.dmg".into(),
                browser_download_url: "https://github.com/iwanlebron/my-mac-pulse/releases/download/v1.0.5/MyMacPulse_1.0.5_aarch64.dmg".into(),
                size: Some(5_000_000),
                digest: None,
            },
            GithubAsset {
                name: "MyMacPulse_1.0.5_universal.dmg".into(),
                browser_download_url: "https://github.com/iwanlebron/my-mac-pulse/releases/download/v1.0.5/MyMacPulse_1.0.5_universal.dmg".into(),
                size: Some(9_000_000),
                digest: None,
            },
        ];

        assert_eq!(
            select_dmg_asset(&assets).map(|a| a.name.as_str()),
            Some("MyMacPulse_1.0.5_universal.dmg")
        );
        assert_eq!(
            select_sha256sums_asset(&assets).map(|a| a.name.as_str()),
            Some("SHA256SUMS.txt")
        );
    }

    #[test]
    fn locates_app_bundle_and_detects_dev_and_translocation() {
        assert_eq!(
            locate_app_bundle_from_exe(Path::new("/Applications/MyMacPulse.app/Contents/MacOS/MyMacPulse")),
            Some(PathBuf::from("/Applications/MyMacPulse.app"))
        );
        assert_eq!(
            locate_app_bundle_from_exe(Path::new("/Users/dev/my-mac-pulse/src-tauri/target/debug/MyMacPulse")),
            None
        );

        let dev_check = inspect_install_target_from_exe(Path::new(
            "/Users/dev/my-mac-pulse/src-tauri/target/debug/MyMacPulse",
        ));
        assert!(!dev_check.can_install_in_place);
        assert!(dev_check.fallback_reason.is_some());

        let trans_check = inspect_install_target_from_exe(Path::new(
            "/private/var/folders/xx/AppTranslocation/UUID/d/MyMacPulse.app/Contents/MacOS/MyMacPulse",
        ));
        assert!(!trans_check.can_install_in_place);

        let tmp = tempfile::tempdir().unwrap();
        let fake_exe = tmp
            .path()
            .join("MyMacPulse.app/Contents/MacOS/MyMacPulse");
        let ok_check = inspect_install_target_from_exe(&fake_exe);
        assert!(ok_check.can_install_in_place);
        assert_eq!(
            ok_check.target_path,
            Some(tmp.path().join("MyMacPulse.app"))
        );
    }

    #[tokio::test]
    async fn computes_real_sha256_on_macos() {
        let mut tmp = tempfile::NamedTempFile::new().unwrap();
        std::io::Write::write_all(&mut tmp, b"abc").unwrap();
        let digest = compute_file_sha256(tmp.path()).await.unwrap();
        assert_eq!(
            digest,
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
    }
}
