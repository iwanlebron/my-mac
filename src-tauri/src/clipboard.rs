#[cfg(target_os = "macos")]
use core_foundation::base::TCFType;
#[cfg(target_os = "macos")]
use core_foundation::string::CFString;
use serde::{Deserialize, Serialize};
use std::ffi::{c_char, c_void, CStr};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, Manager, State};

use crate::i18n::tr;

const MAX_HISTORY_ITEMS: usize = 10;
const MAX_CONTENT_BYTES: usize = 200 * 1024; // 200 KB per text entry

fn default_kind_text() -> String {
    "text".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ClipboardEntry {
    pub id: String,
    #[serde(default = "default_kind_text")]
    pub kind: String, // "text" | "files"
    #[serde(default)]
    pub file_category: Option<String>, // "video" | "image" | "audio" | "folder" | "file"
    #[serde(default)]
    pub file_paths: Vec<String>,
    #[serde(default)]
    pub total_size_bytes: u64,
    pub content: String,
    pub created_at_ms: i64,
    pub char_count: usize,
    pub line_count: usize,
}

enum CapturedClipboard {
    Text(String),
    Files(Vec<String>),
}

pub struct ClipboardState {
    entries: Mutex<Vec<ClipboardEntry>>,
    storage_path: Option<PathBuf>,
    last_change_count: Mutex<Option<isize>>,
}

impl ClipboardState {
    pub fn new(app_data_dir: Option<PathBuf>) -> Self {
        let storage_path = app_data_dir.map(|dir| dir.join("clipboard_history.json"));
        let initial = storage_path
            .as_ref()
            .and_then(|p| fs::read_to_string(p).ok())
            .and_then(|raw| serde_json::from_str::<Vec<ClipboardEntry>>(&raw).ok())
            .map(|mut list| {
                list.truncate(MAX_HISTORY_ITEMS);
                list
            })
            .unwrap_or_default();

        let current_count = read_pasteboard_change_count();

        Self {
            entries: Mutex::new(initial),
            storage_path,
            last_change_count: Mutex::new(current_count),
        }
    }

    pub fn list(&self) -> Vec<ClipboardEntry> {
        self.entries
            .lock()
            .map(|g| g.clone())
            .unwrap_or_default()
    }

    fn persist_locked(&self, entries: &[ClipboardEntry]) {
        let Some(path) = &self.storage_path else {
            return;
        };
        if let Some(parent) = path.parent() {
            let _ = fs::create_dir_all(parent);
        }
        if let Ok(json) = serde_json::to_string_pretty(entries) {
            let _ = fs::write(path, json);
        }
    }

    pub fn record_text(&self, raw: String) -> Option<Vec<ClipboardEntry>> {
        if raw.trim().is_empty() || raw.len() > MAX_CONTENT_BYTES {
            return None;
        }
        let now_ms = now_epoch_ms();
        let mut guard = self.entries.lock().ok()?;

        if guard
            .first()
            .map(|e| e.kind == "text" && e.content == raw)
            .unwrap_or(false)
        {
            return None;
        }

        guard.retain(|e| !(e.kind == "text" && e.content == raw));

        let entry = ClipboardEntry {
            id: format!("{}-{}", now_ms, guard.len()),
            kind: "text".to_string(),
            file_category: None,
            file_paths: Vec::new(),
            total_size_bytes: 0,
            char_count: raw.chars().count(),
            line_count: raw.lines().count().max(1),
            content: raw,
            created_at_ms: now_ms,
        };
        guard.insert(0, entry);
        guard.truncate(MAX_HISTORY_ITEMS);

        self.persist_locked(&guard);
        Some(guard.clone())
    }

    pub fn record_files(&self, paths: Vec<String>) -> Option<Vec<ClipboardEntry>> {
        let cleaned: Vec<String> = paths
            .into_iter()
            .map(|p| p.trim().to_string())
            .filter(|p| !p.is_empty())
            .collect();
        if cleaned.is_empty() {
            return None;
        }

        let now_ms = now_epoch_ms();
        let mut guard = self.entries.lock().ok()?;

        if guard
            .first()
            .map(|e| e.kind == "files" && e.file_paths == cleaned)
            .unwrap_or(false)
        {
            return None;
        }

        guard.retain(|e| !(e.kind == "files" && e.file_paths == cleaned));

        let (category, total_size_bytes, summary) = inspect_files(&cleaned);
        let entry = ClipboardEntry {
            id: format!("{}-{}", now_ms, guard.len()),
            kind: "files".to_string(),
            file_category: Some(category),
            file_paths: cleaned.clone(),
            total_size_bytes,
            char_count: summary.chars().count(),
            line_count: cleaned.len(),
            content: summary,
            created_at_ms: now_ms,
        };
        guard.insert(0, entry);
        guard.truncate(MAX_HISTORY_ITEMS);

        self.persist_locked(&guard);
        Some(guard.clone())
    }

    pub fn delete(&self, id: &str) -> Vec<ClipboardEntry> {
        let Ok(mut guard) = self.entries.lock() else {
            return Vec::new();
        };
        guard.retain(|e| e.id != id);
        self.persist_locked(&guard);
        guard.clone()
    }

    pub fn clear(&self) -> Vec<ClipboardEntry> {
        let Ok(mut guard) = self.entries.lock() else {
            return Vec::new();
        };
        guard.clear();
        self.persist_locked(&guard);
        Vec::new()
    }

    pub fn sync_change_count(&self, count: Option<isize>) {
        if let Ok(mut g) = self.last_change_count.lock() {
            *g = count;
        }
    }

    pub fn check_and_update_change_count(&self) -> bool {
        let current = read_pasteboard_change_count();
        let Ok(mut g) = self.last_change_count.lock() else {
            return false;
        };
        if current.is_some() && current != *g {
            *g = current;
            true
        } else {
            false
        }
    }
}

fn classify_path(path: &Path) -> &'static str {
    if path.is_dir() {
        return "folder";
    }
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();

    match ext.as_str() {
        "mp4" | "mov" | "mkv" | "avi" | "webm" | "m4v" | "flv" | "wmv" | "ts" | "mts" | "3gp" => {
            "video"
        }
        "png" | "jpg" | "jpeg" | "gif" | "webp" | "heic" | "heif" | "bmp" | "tiff" | "tif"
        | "svg" | "ico" | "avif" => "image",
        "mp3" | "wav" | "flac" | "aac" | "m4a" | "ogg" | "opus" | "aiff" | "wma" => "audio",
        _ => "file",
    }
}

fn inspect_files(paths: &[String]) -> (String, u64, String) {
    let mut total_size: u64 = 0;
    let mut names = Vec::with_capacity(paths.len());
    let mut first_cat: Option<&'static str> = None;
    let mut mixed = false;

    for p_str in paths {
        let p = Path::new(p_str);
        if let Ok(meta) = fs::metadata(p) {
            if meta.is_file() {
                total_size = total_size.saturating_add(meta.len());
            }
        }
        let cat = classify_path(p);
        match first_cat {
            None => first_cat = Some(cat),
            Some(prev) if prev != cat => mixed = true,
            _ => {}
        }
        let name = p
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or(p_str.as_str());
        names.push(name.to_string());
    }

    let category = if mixed {
        "file".to_string()
    } else {
        first_cat.unwrap_or("file").to_string()
    };

    (category, total_size, names.join("\n"))
}

fn now_epoch_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

#[cfg(target_os = "macos")]
const CONCEALED_PASTEBOARD_TYPES: &[&str] = &[
    "org.nspasteboard.ConcealedType",
    "org.nspasteboard.TransientType",
    "org.nspasteboard.AutoGeneratedType",
];

#[cfg(target_os = "macos")]
fn read_pasteboard_change_count() -> Option<isize> {
    type Id = *mut c_void;
    type Sel = *const c_void;

    extern "C" {
        fn objc_getClass(name: *const c_char) -> Id;
        fn sel_registerName(name: *const c_char) -> Sel;
        fn objc_msgSend();
    }

    unsafe {
        let cls = objc_getClass(c"NSPasteboard".as_ptr());
        if cls.is_null() {
            return None;
        }
        let sel_general = sel_registerName(c"generalPasteboard".as_ptr());
        let sel_count = sel_registerName(c"changeCount".as_ptr());
        let msg_send_id: unsafe extern "C" fn(Id, Sel) -> Id =
            std::mem::transmute(objc_msgSend as *const c_void);
        let msg_send_isize: unsafe extern "C" fn(Id, Sel) -> isize =
            std::mem::transmute(objc_msgSend as *const c_void);

        let pb = msg_send_id(cls, sel_general);
        if pb.is_null() {
            return None;
        }
        Some(msg_send_isize(pb, sel_count))
    }
}

#[cfg(not(target_os = "macos"))]
fn read_pasteboard_change_count() -> Option<isize> {
    None
}

#[cfg(target_os = "macos")]
fn read_pasteboard_item() -> Option<CapturedClipboard> {
    type Id = *mut c_void;
    type Sel = *const c_void;

    extern "C" {
        fn objc_getClass(name: *const c_char) -> Id;
        fn sel_registerName(name: *const c_char) -> Sel;
        fn objc_msgSend();
        fn objc_autoreleasePoolPush() -> *mut c_void;
        fn objc_autoreleasePoolPop(pool: *mut c_void);
    }

    unsafe {
        let pool = objc_autoreleasePoolPush();
        let outcome: Option<CapturedClipboard> = (|| {
            let cls = objc_getClass(c"NSPasteboard".as_ptr());
            if cls.is_null() {
                return None;
            }
            let sel_general = sel_registerName(c"generalPasteboard".as_ptr());
            let sel_types = sel_registerName(c"types".as_ptr());
            let sel_contains = sel_registerName(c"containsObject:".as_ptr());
            let sel_plist = sel_registerName(c"propertyListForType:".as_ptr());
            let sel_count = sel_registerName(c"count".as_ptr());
            let sel_object_at = sel_registerName(c"objectAtIndex:".as_ptr());
            let sel_utf8 = sel_registerName(c"UTF8String".as_ptr());

            let msg_send_id: unsafe extern "C" fn(Id, Sel) -> Id =
                std::mem::transmute(objc_msgSend as *const c_void);
            let msg_send_id_1: unsafe extern "C" fn(Id, Sel, Id) -> Id =
                std::mem::transmute(objc_msgSend as *const c_void);
            let msg_send_id_usize: unsafe extern "C" fn(Id, Sel, usize) -> Id =
                std::mem::transmute(objc_msgSend as *const c_void);
            let msg_send_contains: unsafe extern "C" fn(Id, Sel, Id) -> u8 =
                std::mem::transmute(objc_msgSend as *const c_void);
            let msg_send_usize: unsafe extern "C" fn(Id, Sel) -> usize =
                std::mem::transmute(objc_msgSend as *const c_void);
            let msg_send_cstr: unsafe extern "C" fn(Id, Sel) -> *const c_char =
                std::mem::transmute(objc_msgSend as *const c_void);

            let pb = msg_send_id(cls, sel_general);
            if pb.is_null() {
                return None;
            }
            let types = msg_send_id(pb, sel_types);
            if types.is_null() {
                return None;
            }

            // Skip password-manager / transient pasteboard entries
            for uti in CONCEALED_PASTEBOARD_TYPES {
                let cf = CFString::new(uti);
                if msg_send_contains(types, sel_contains, cf.as_concrete_TypeRef() as Id) != 0 {
                    return None;
                }
            }

            // 1. Check for copied files / videos / images / folders (NSFilenamesPboardType or public.file-url)
            let filenames_uti = CFString::new("NSFilenamesPboardType");
            let file_url_uti = CFString::new("public.file-url");
            let has_filenames =
                msg_send_contains(types, sel_contains, filenames_uti.as_concrete_TypeRef() as Id)
                    != 0;
            let has_file_url =
                msg_send_contains(types, sel_contains, file_url_uti.as_concrete_TypeRef() as Id)
                    != 0;

            if has_filenames || has_file_url {
                let mut paths = Vec::new();
                if has_filenames {
                    let arr = msg_send_id_1(pb, sel_plist, filenames_uti.as_concrete_TypeRef() as Id);
                    if !arr.is_null() {
                        let count = msg_send_usize(arr, sel_count);
                        for i in 0..count {
                            let item = msg_send_id_usize(arr, sel_object_at, i);
                            if !item.is_null() {
                                let ptr = msg_send_cstr(item, sel_utf8);
                                if !ptr.is_null() {
                                    if let Ok(s) = CStr::from_ptr(ptr).to_str() {
                                        if !s.is_empty() {
                                            paths.push(s.to_string());
                                        }
                                    }
                                }
                            }
                        }
                    }
                }

                // Fallback: single file URL string when NSFilenamesPboardType is absent
                if paths.is_empty() && has_file_url {
                    let sel_str_for_type = sel_registerName(c"stringForType:".as_ptr());
                    let url_str_obj = msg_send_id_1(
                        pb,
                        sel_str_for_type,
                        file_url_uti.as_concrete_TypeRef() as Id,
                    );
                    if !url_str_obj.is_null() {
                        let nsurl_cls = objc_getClass(c"NSURL".as_ptr());
                        let sel_url_with_str = sel_registerName(c"URLWithString:".as_ptr());
                        let sel_path = sel_registerName(c"path".as_ptr());
                        let nsurl = msg_send_id_1(nsurl_cls, sel_url_with_str, url_str_obj);
                        if !nsurl.is_null() {
                            let path_obj = msg_send_id(nsurl, sel_path);
                            if !path_obj.is_null() {
                                let ptr = msg_send_cstr(path_obj, sel_utf8);
                                if !ptr.is_null() {
                                    if let Ok(s) = CStr::from_ptr(ptr).to_str() {
                                        if !s.is_empty() {
                                            paths.push(s.to_string());
                                        }
                                    }
                                }
                            }
                        }
                    }
                }

                if !paths.is_empty() {
                    return Some(CapturedClipboard::Files(paths));
                }
                return None;
            }

            // 2. Plain text
            let utf8_type = CFString::new("public.utf8-plain-text");
            let legacy_str = CFString::new("NSStringPboardType");
            let has_text =
                msg_send_contains(types, sel_contains, utf8_type.as_concrete_TypeRef() as Id) != 0
                    || msg_send_contains(
                        types,
                        sel_contains,
                        legacy_str.as_concrete_TypeRef() as Id,
                    ) != 0;

            if !has_text {
                return None;
            }

            let output = Command::new("/usr/bin/pbpaste")
                .env("LANG", "en_US.UTF-8")
                .output()
                .ok()?;
            if !output.status.success() {
                return None;
            }
            let text = String::from_utf8(output.stdout).ok()?;
            Some(CapturedClipboard::Text(text))
        })();
        objc_autoreleasePoolPop(pool);
        outcome
    }
}

#[cfg(not(target_os = "macos"))]
fn read_pasteboard_item() -> Option<CapturedClipboard> {
    None
}

fn write_pasteboard_text(text: &str) -> Result<(), String> {
    let mut child = Command::new("/usr/bin/pbcopy")
        .env("LANG", "en_US.UTF-8")
        .stdin(Stdio::piped())
        .spawn()
        .map_err(|e| format!("{}: {}", tr("写入剪贴板失败", "Failed to write clipboard"), e))?;
    if let Some(mut stdin) = child.stdin.take() {
        stdin
            .write_all(text.as_bytes())
            .map_err(|e| format!("{}: {}", tr("写入剪贴板失败", "Failed to write clipboard"), e))?;
    }
    let status = child
        .wait()
        .map_err(|e| format!("{}: {}", tr("写入剪贴板失败", "Failed to write clipboard"), e))?;
    if !status.success() {
        return Err(tr("写入剪贴板失败", "Failed to write clipboard").to_string());
    }
    Ok(())
}

#[cfg(target_os = "macos")]
fn write_pasteboard_files(paths: &[String]) -> Result<(), String> {
    let existing: Vec<&String> = paths.iter().filter(|p| Path::new(p).exists()).collect();
    if existing.is_empty() {
        return Err(tr("文件已不存在或已被移动", "File no longer exists or has been moved").to_string());
    }

    type Id = *mut c_void;
    type Sel = *const c_void;

    extern "C" {
        fn objc_getClass(name: *const c_char) -> Id;
        fn sel_registerName(name: *const c_char) -> Sel;
        fn objc_msgSend();
        fn objc_autoreleasePoolPush() -> *mut c_void;
        fn objc_autoreleasePoolPop(pool: *mut c_void);
    }

    unsafe {
        let pool = objc_autoreleasePoolPush();
        let ok = (|| {
            let pb_cls = objc_getClass(c"NSPasteboard".as_ptr());
            let arr_cls = objc_getClass(c"NSMutableArray".as_ptr());
            let url_cls = objc_getClass(c"NSURL".as_ptr());
            if pb_cls.is_null() || arr_cls.is_null() || url_cls.is_null() {
                return false;
            }

            let sel_general = sel_registerName(c"generalPasteboard".as_ptr());
            let sel_clear = sel_registerName(c"clearContents".as_ptr());
            let sel_write = sel_registerName(c"writeObjects:".as_ptr());
            let sel_array = sel_registerName(c"array".as_ptr());
            let sel_add = sel_registerName(c"addObject:".as_ptr());
            let sel_file_url = sel_registerName(c"fileURLWithPath:".as_ptr());

            let msg_send_id: unsafe extern "C" fn(Id, Sel) -> Id =
                std::mem::transmute(objc_msgSend as *const c_void);
            let msg_send_id_1: unsafe extern "C" fn(Id, Sel, Id) -> Id =
                std::mem::transmute(objc_msgSend as *const c_void);
            let msg_send_void_1: unsafe extern "C" fn(Id, Sel, Id) =
                std::mem::transmute(objc_msgSend as *const c_void);
            let msg_send_isize: unsafe extern "C" fn(Id, Sel) -> isize =
                std::mem::transmute(objc_msgSend as *const c_void);
            let msg_send_bool_1: unsafe extern "C" fn(Id, Sel, Id) -> u8 =
                std::mem::transmute(objc_msgSend as *const c_void);

            let pb = msg_send_id(pb_cls, sel_general);
            let urls = msg_send_id(arr_cls, sel_array);
            if pb.is_null() || urls.is_null() {
                return false;
            }

            for path_str in &existing {
                let cf_path = CFString::new(path_str);
                let url = msg_send_id_1(url_cls, sel_file_url, cf_path.as_concrete_TypeRef() as Id);
                if !url.is_null() {
                    msg_send_void_1(urls, sel_add, url);
                }
            }

            msg_send_isize(pb, sel_clear);
            msg_send_bool_1(pb, sel_write, urls) != 0
        })();
        objc_autoreleasePoolPop(pool);

        if ok {
            Ok(())
        } else {
            Err(tr("写入剪贴板失败", "Failed to write clipboard").to_string())
        }
    }
}

#[cfg(not(target_os = "macos"))]
fn write_pasteboard_files(_paths: &[String]) -> Result<(), String> {
    Err("Unsupported platform".to_string())
}

pub fn spawn_monitor_loop(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        // Capture current clipboard item once on startup if history is empty
        if let Some(state) = app.try_state::<Arc<ClipboardState>>() {
            if state.list().is_empty() {
                if let Some(captured) = tokio::task::spawn_blocking(read_pasteboard_item)
                    .await
                    .ok()
                    .flatten()
                {
                    let updated = match captured {
                        CapturedClipboard::Text(t) => state.record_text(t),
                        CapturedClipboard::Files(f) => state.record_files(f),
                    };
                    if let Some(list) = updated {
                        let _ = app.emit("clipboard://updated", &list);
                    }
                }
            }
        }

        loop {
            tokio::time::sleep(Duration::from_millis(700)).await;
            let Some(state) = app.try_state::<Arc<ClipboardState>>() else {
                continue;
            };
            if !state.check_and_update_change_count() {
                continue;
            }
            if let Some(captured) = tokio::task::spawn_blocking(read_pasteboard_item)
                .await
                .ok()
                .flatten()
            {
                let updated = match captured {
                    CapturedClipboard::Text(t) => state.record_text(t),
                    CapturedClipboard::Files(f) => state.record_files(f),
                };
                if let Some(list) = updated {
                    let _ = app.emit("clipboard://updated", &list);
                }
            }
        }
    });
}

#[tauri::command]
pub fn get_clipboard_history(state: State<'_, Arc<ClipboardState>>) -> Vec<ClipboardEntry> {
    state.list()
}

#[tauri::command]
pub fn copy_clipboard_entry(
    app: AppHandle,
    state: State<'_, Arc<ClipboardState>>,
    id: String,
) -> Result<Vec<ClipboardEntry>, String> {
    let target = state
        .list()
        .into_iter()
        .find(|e| e.id == id)
        .ok_or_else(|| tr("未找到该剪贴板记录", "Clipboard entry not found").to_string())?;

    if target.kind == "files" {
        write_pasteboard_files(&target.file_paths)?;
        state.sync_change_count(read_pasteboard_change_count());
        let updated = state
            .record_files(target.file_paths)
            .unwrap_or_else(|| state.list());
        let _ = app.emit("clipboard://updated", &updated);
        Ok(updated)
    } else {
        write_pasteboard_text(&target.content)?;
        state.sync_change_count(read_pasteboard_change_count());
        let updated = state
            .record_text(target.content)
            .unwrap_or_else(|| state.list());
        let _ = app.emit("clipboard://updated", &updated);
        Ok(updated)
    }
}

#[tauri::command]
pub fn delete_clipboard_entry(
    app: AppHandle,
    state: State<'_, Arc<ClipboardState>>,
    id: String,
) -> Vec<ClipboardEntry> {
    let updated = state.delete(&id);
    let _ = app.emit("clipboard://updated", &updated);
    updated
}

#[tauri::command]
pub fn clear_clipboard_history(
    app: AppHandle,
    state: State<'_, Arc<ClipboardState>>,
) -> Vec<ClipboardEntry> {
    let updated = state.clear();
    let _ = app.emit("clipboard://updated", &updated);
    updated
}
