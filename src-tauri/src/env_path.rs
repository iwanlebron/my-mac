use std::path::{Path, PathBuf};
use tokio::process::Command;

pub fn home_dir() -> PathBuf {
    std::env::var_os("HOME")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("/Users/iwanlebron"))
}

pub fn expand_tilde(path: &str) -> PathBuf {
    if let Some(rest) = path.strip_prefix("~/") {
        home_dir().join(rest)
    } else if path == "~" {
        home_dir()
    } else {
        PathBuf::from(path)
    }
}

pub fn augmented_path() -> String {
    let home = home_dir();
    let mut parts = vec![
        home.join(".local/bin").to_string_lossy().into_owned(),
        home.join("go/bin").to_string_lossy().into_owned(),
        home.join(".go/bin").to_string_lossy().into_owned(),
        "/opt/homebrew/bin".to_string(),
        "/opt/homebrew/sbin".to_string(),
        "/usr/local/bin".to_string(),
        home.join(".orbstack/bin").to_string_lossy().into_owned(),
        "/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS"
            .to_string(),
        "/usr/bin".to_string(),
        "/bin".to_string(),
        "/usr/sbin".to_string(),
        "/sbin".to_string(),
    ];

    if let Ok(existing) = std::env::var("PATH") {
        for p in existing.split(':') {
            if !p.is_empty() && !parts.iter().any(|x| x == p) {
                parts.push(p.to_string());
            }
        }
    }
    parts.join(":")
}

pub fn resolve_binary(name: &str, extra_candidates: &[&str]) -> Option<PathBuf> {
    for cand in extra_candidates {
        let p = expand_tilde(cand);
        if p.is_file() {
            return Some(p);
        }
    }

    for dir in augmented_path().split(':') {
        let candidate = Path::new(dir).join(name);
        if candidate.is_file() {
            return Some(candidate);
        }
    }

    if name == "codex" {
        let releases_dir = home_dir().join(".codex/packages/app-server-daemon/releases");
        if let Ok(entries) = std::fs::read_dir(&releases_dir) {
            let mut candidates: Vec<PathBuf> = entries
                .flatten()
                .map(|e| e.path().join("bin/codex"))
                .filter(|p| p.is_file())
                .collect();
            candidates.sort();
            if let Some(latest) = candidates.pop() {
                return Some(latest);
            }
        }
    }

    None
}

pub fn command_with_env(program: &Path) -> Command {
    let mut cmd = Command::new(program);
    cmd.env("PATH", augmented_path());
    cmd.env("HOME", home_dir());
    cmd
}
