use std::path::{Path, PathBuf};

pub const LAUNCH_AGENT_LABEL: &str = "com.iwanlebron.mymacpulse";
pub const AUTOSTART_ARG: &str = "--autostart";

fn plist_path() -> PathBuf {
    crate::env_path::home_dir()
        .join("Library/LaunchAgents")
        .join(format!("{LAUNCH_AGENT_LABEL}.plist"))
}

fn xml_escape(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for ch in s.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&apos;"),
            _ => out.push(ch),
        }
    }
    out
}

fn build_plist(exe_path: &Path) -> String {
    let escaped = xml_escape(&exe_path.to_string_lossy());
    format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>Label</key>
    <string>{LAUNCH_AGENT_LABEL}</string>
    <key>ProgramArguments</key>
    <array>
        <string>{escaped}</string>
        <string>{AUTOSTART_ARG}</string>
    </array>
    <key>RunAtLoad</key>
    <true/>
    <key>KeepAlive</key>
    <false/>
    <key>ProcessType</key>
    <string>Interactive</string>
</dict>
</plist>
"#
    )
}

fn is_enabled_at(path: &Path) -> bool {
    path.is_file()
}

fn set_enabled_at(path: &Path, enabled: bool, exe_path: &Path) -> Result<bool, String> {
    if enabled {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        let content = build_plist(exe_path);
        let dir = path
            .parent()
            .ok_or_else(|| "LaunchAgents path has no parent".to_string())?;
        let mut tmp = tempfile::NamedTempFile::new_in(dir).map_err(|e| e.to_string())?;
        std::io::Write::write_all(&mut tmp, content.as_bytes()).map_err(|e| e.to_string())?;
        tmp.persist(path).map_err(|e| e.to_string())?;
        Ok(true)
    } else {
        match std::fs::remove_file(path) {
            Ok(()) => Ok(false),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(false),
            Err(e) => Err(e.to_string()),
        }
    }
}

pub fn launched_via_autostart() -> bool {
    std::env::args().any(|a| a == AUTOSTART_ARG)
}

/// If Launch at Login is already enabled and the app is running from a `.app` bundle
/// (e.g. after the user moved it to `/Applications`), keep the LaunchAgent path up to date.
pub fn sync_bundle_path_if_enabled() {
    let path = plist_path();
    if !is_enabled_at(&path) {
        return;
    }
    let Ok(exe) = std::env::current_exe() else {
        return;
    };
    let exe = exe.canonicalize().unwrap_or(exe);
    if !exe.to_string_lossy().contains(".app/Contents/MacOS/") {
        return;
    }
    let expected = build_plist(&exe);
    if std::fs::read_to_string(&path).ok().as_deref() != Some(expected.as_str()) {
        let _ = set_enabled_at(&path, true, &exe);
    }
}

#[tauri::command]
pub fn get_autostart_enabled() -> bool {
    is_enabled_at(&plist_path())
}

#[tauri::command]
pub fn set_autostart_enabled(enabled: bool) -> Result<bool, String> {
    let exe = std::env::current_exe()
        .map_err(|e| e.to_string())
        .map(|p| p.canonicalize().unwrap_or(p))?;
    set_enabled_at(&plist_path(), enabled, &exe)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn enables_writes_escaped_plist_and_disables_cleanly() {
        let dir = tempfile::tempdir().unwrap();
        let plist = dir.path().join("com.iwanlebron.mymacpulse.plist");
        let exe = Path::new("/Applications/MyMacPulse & Dev.app/Contents/MacOS/MyMacPulse");

        assert!(!is_enabled_at(&plist));
        assert!(set_enabled_at(&plist, true, exe).unwrap());
        assert!(is_enabled_at(&plist));

        let xml = std::fs::read_to_string(&plist).unwrap();
        assert!(xml.contains("<string>com.iwanlebron.mymacpulse</string>"));
        assert!(xml.contains("/Applications/MyMacPulse &amp; Dev.app/Contents/MacOS/MyMacPulse"));
        assert!(xml.contains("<string>--autostart</string>"));
        assert!(xml.contains("<key>RunAtLoad</key>\n    <true/>"));

        assert!(!set_enabled_at(&plist, false, exe).unwrap());
        assert!(!is_enabled_at(&plist));
        // Idempotent disable when already removed
        assert!(!set_enabled_at(&plist, false, exe).unwrap());
    }
}
