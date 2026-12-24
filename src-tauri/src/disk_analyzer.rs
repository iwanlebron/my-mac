use std::collections::{HashMap, HashSet};
use std::fs;
use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Instant, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, State};

use crate::i18n::tr;

const PROGRESS_INTERVAL_MS: u128 = 120;
const WORKER_COUNT: usize = 6;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DiskPreset {
    pub id: String,
    pub path: String,
    pub label_zh: String,
    pub label_en: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DiskEntry {
    pub name: String,
    pub path: String,
    pub size_bytes: u64,
    pub is_dir: bool,
    pub file_count: u64,
    pub dir_count: u64,
    pub modified_ms: u64,
    pub dev_tag: Option<String>,
    pub is_protected: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DiskScanSummary {
    pub scan_id: u64,
    pub root_path: String,
    pub total_bytes: u64,
    pub file_count: u64,
    pub dir_count: u64,
    pub skipped_count: u64,
    pub duration_ms: u64,
    pub volume_total_bytes: u64,
    pub volume_available_bytes: u64,
    pub cancelled: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DiskChildrenResponse {
    pub summary: DiskScanSummary,
    pub current_path: String,
    pub current_size_bytes: u64,
    pub current_file_count: u64,
    pub current_dir_count: u64,
    pub parent_path: Option<String>,
    pub entries: Vec<DiskEntry>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DiskScanProgress {
    pub scan_id: u64,
    pub phase: String,
    pub root_path: String,
    pub scanned_files: u64,
    pub scanned_dirs: u64,
    pub scanned_bytes: u64,
    pub skipped_count: u64,
    pub current_path: String,
    pub duration_ms: u64,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TrashFailure {
    pub path: String,
    pub error: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TrashResult {
    pub moved_paths: Vec<String>,
    pub freed_bytes: u64,
    pub failed: Vec<TrashFailure>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DiskAnalyzerSnapshot {
    pub scanning: bool,
    pub active_root: Option<String>,
    pub cached: Option<DiskChildrenResponse>,
}

#[derive(Debug, Clone)]
struct ScanCache {
    summary: DiskScanSummary,
    children_map: HashMap<String, Vec<DiskEntry>>,
    dir_stats: HashMap<String, (u64, u64, u64)>, // path -> (size_bytes, file_count, dir_count)
}

#[derive(Default)]
struct SharedCounters {
    scanned_files: AtomicU64,
    scanned_dirs: AtomicU64,
    scanned_bytes: AtomicU64,
    skipped_count: AtomicU64,
    hardlinks_seen: Mutex<HashSet<(u64, u64)>>,
    last_emit_ms: AtomicU64,
    current_path: Mutex<String>,
}

pub struct DiskAnalyzerState {
    next_scan_id: AtomicU64,
    active_cancel: Mutex<Option<(u64, String, Arc<AtomicBool>)>>,
    caches: Mutex<HashMap<String, ScanCache>>,
    last_root: Mutex<Option<String>>,
}

impl DiskAnalyzerState {
    pub fn new() -> Self {
        Self {
            next_scan_id: AtomicU64::new(1),
            active_cancel: Mutex::new(None),
            caches: Mutex::new(HashMap::new()),
            last_root: Mutex::new(None),
        }
    }
}

fn path_within_root(path: &str, root: &str) -> bool {
    if root == "/" {
        return path.starts_with('/');
    }
    path == root || path.starts_with(&format!("{root}/"))
}

fn find_covering_cache<'a>(
    caches: &'a HashMap<String, ScanCache>,
    target: &str,
) -> Option<&'a ScanCache> {
    caches
        .values()
        .filter(|c| path_within_root(target, &c.summary.root_path) && c.dir_stats.contains_key(target))
        .max_by_key(|c| c.summary.scan_id)
}

fn home_dir() -> Option<PathBuf> {
    std::env::var_os("HOME").map(PathBuf::from)
}

fn normalize_path_string(path: &Path) -> String {
    let s = path.to_string_lossy().to_string();
    if s.len() > 1 {
        s.trim_end_matches('/').to_string()
    } else {
        s
    }
}

fn detect_dev_tag(name: &str, is_dir: bool) -> Option<&'static str> {
    if !is_dir {
        return None;
    }
    match name {
        "node_modules" => Some("node_modules"),
        "target" => Some("target"),
        ".build" => Some(".build"),
        "DerivedData" => Some("DerivedData"),
        "__pycache__" => Some("__pycache__"),
        ".gradle" => Some(".gradle"),
        "Pods" => Some("Pods"),
        ".next" => Some(".next"),
        ".nuxt" => Some(".nuxt"),
        ".venv" | "venv" => Some("venv"),
        ".cargo" => Some(".cargo"),
        ".cache" => Some(".cache"),
        "Archives" => Some("Archives"),
        "iOS DeviceSupport" => Some("DeviceSupport"),
        _ => None,
    }
}

fn is_protected_path(path: &Path, home: Option<&Path>) -> bool {
    let norm = normalize_path_string(path);
    const SYSTEM_ROOTS: &[&str] = &[
        "/",
        "/System",
        "/Library",
        "/Applications",
        "/Users",
        "/bin",
        "/sbin",
        "/usr",
        "/var",
        "/private",
        "/etc",
        "/opt",
        "/Volumes",
        "/Network",
        "/dev",
        "/cores",
    ];
    if SYSTEM_ROOTS.contains(&norm.as_str()) {
        return true;
    }
    if let Some(h) = home {
        let h_norm = normalize_path_string(h);
        if norm == h_norm {
            return true;
        }
        const HOME_ROOTS: &[&str] = &[
            "Library",
            "Desktop",
            "Documents",
            "Downloads",
            "Pictures",
            "Movies",
            "Music",
            "Public",
            "Applications",
        ];
        for rel in HOME_ROOTS {
            let protected = normalize_path_string(&h.join(rel));
            if norm == protected {
                return true;
            }
        }
    }
    false
}

fn modified_ms_from_meta(meta: &fs::Metadata) -> u64 {
    meta.modified()
        .ok()
        .and_then(|t: SystemTime| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn physical_size_from_meta(meta: &fs::Metadata) -> u64 {
    // On macOS, st_blocks counts 512-byte blocks allocated on disk, which better reflects
    // sparse files and iCloud placeholders than logical file length.
    meta.blocks().saturating_mul(512)
}

fn query_volume_space(path: &Path) -> (u64, u64) {
    use std::ffi::CString;
    use std::os::unix::ffi::OsStrExt;

    let Ok(c_path) = CString::new(path.as_os_str().as_bytes()) else {
        return (0, 0);
    };
    let mut stat: libc::statvfs = unsafe { std::mem::zeroed() };
    let rc = unsafe { libc::statvfs(c_path.as_ptr(), &mut stat) };
    if rc != 0 {
        return (0, 0);
    }
    let frsize = stat.f_frsize as u64;
    let total = (stat.f_blocks as u64).saturating_mul(frsize);
    let avail = (stat.f_bavail as u64).saturating_mul(frsize);
    (total, avail)
}

fn maybe_emit_progress(
    app: &AppHandle,
    scan_id: u64,
    root_path: &str,
    started: Instant,
    counters: &SharedCounters,
    current_path: &str,
    force: bool,
) {
    let elapsed_ms = started.elapsed().as_millis();
    if !force {
        let last = counters.last_emit_ms.load(Ordering::Relaxed) as u128;
        if elapsed_ms.saturating_sub(last) < PROGRESS_INTERVAL_MS {
            return;
        }
    }
    counters
        .last_emit_ms
        .store(elapsed_ms as u64, Ordering::Relaxed);
    if let Ok(mut cur) = counters.current_path.lock() {
        cur.clear();
        cur.push_str(current_path);
    }
    let _ = app.emit(
        "disk-analyzer://progress",
        DiskScanProgress {
            scan_id,
            phase: "scanning".to_string(),
            root_path: root_path.to_string(),
            scanned_files: counters.scanned_files.load(Ordering::Relaxed),
            scanned_dirs: counters.scanned_dirs.load(Ordering::Relaxed),
            scanned_bytes: counters.scanned_bytes.load(Ordering::Relaxed),
            skipped_count: counters.skipped_count.load(Ordering::Relaxed),
            current_path: current_path.to_string(),
            duration_ms: elapsed_ms as u64,
            error: None,
        },
    );
}

struct SubtreeResult {
    size_bytes: u64,
    file_count: u64,
    dir_count: u64,
    children_map: HashMap<String, Vec<DiskEntry>>,
    dir_stats: HashMap<String, (u64, u64, u64)>,
}

fn scan_dir_recursive(
    dir: &Path,
    root_dev: u64,
    home: Option<&Path>,
    cancel: &AtomicBool,
    counters: &SharedCounters,
    on_tick: &dyn Fn(&str),
) -> SubtreeResult {
    let mut children_map: HashMap<String, Vec<DiskEntry>> = HashMap::new();
    let mut dir_stats: HashMap<String, (u64, u64, u64)> = HashMap::new();
    let dir_str = normalize_path_string(dir);

    if cancel.load(Ordering::Relaxed) {
        return SubtreeResult {
            size_bytes: 0,
            file_count: 0,
            dir_count: 0,
            children_map,
            dir_stats,
        };
    }

    let read_dir = match fs::read_dir(dir) {
        Ok(rd) => rd,
        Err(_) => {
            counters.skipped_count.fetch_add(1, Ordering::Relaxed);
            return SubtreeResult {
                size_bytes: 0,
                file_count: 0,
                dir_count: 0,
                children_map,
                dir_stats,
            };
        }
    };

    counters.scanned_dirs.fetch_add(1, Ordering::Relaxed);
    on_tick(&dir_str);

    let mut entries: Vec<DiskEntry> = Vec::new();
    let mut total_size: u64 = 0;
    let mut total_files: u64 = 0;
    let mut total_dirs: u64 = 0;

    for item in read_dir {
        if cancel.load(Ordering::Relaxed) {
            break;
        }
        let Ok(de) = item else {
            counters.skipped_count.fetch_add(1, Ordering::Relaxed);
            continue;
        };
        let path = de.path();
        let meta = match fs::symlink_metadata(&path) {
            Ok(m) => m,
            Err(_) => {
                counters.skipped_count.fetch_add(1, Ordering::Relaxed);
                continue;
            }
        };
        let ft = meta.file_type();
        // Never follow symlinks to avoid cycles and double counting.
        if ft.is_symlink() {
            continue;
        }
        // Stay on the same filesystem mount.
        if meta.dev() != root_dev {
            continue;
        }

        let name = de.file_name().to_string_lossy().to_string();
        let path_str = normalize_path_string(&path);
        let modified_ms = modified_ms_from_meta(&meta);

        if ft.is_dir() {
            let sub = scan_dir_recursive(&path, root_dev, home, cancel, counters, on_tick);
            let dev_tag = detect_dev_tag(&name, true).map(|s| s.to_string());
            let is_protected = is_protected_path(&path, home);
            total_size = total_size.saturating_add(sub.size_bytes);
            total_files = total_files.saturating_add(sub.file_count);
            total_dirs = total_dirs.saturating_add(1).saturating_add(sub.dir_count);

            entries.push(DiskEntry {
                name,
                path: path_str,
                size_bytes: sub.size_bytes,
                is_dir: true,
                file_count: sub.file_count,
                dir_count: sub.dir_count,
                modified_ms,
                dev_tag,
                is_protected,
            });
            children_map.extend(sub.children_map);
            dir_stats.extend(sub.dir_stats);
        } else if ft.is_file() {
            let mut size = physical_size_from_meta(&meta);
            if meta.nlink() > 1 {
                let key = (meta.dev(), meta.ino());
                if let Ok(mut seen) = counters.hardlinks_seen.lock() {
                    if !seen.insert(key) {
                        size = 0;
                    }
                }
            }
            counters.scanned_files.fetch_add(1, Ordering::Relaxed);
            counters.scanned_bytes.fetch_add(size, Ordering::Relaxed);

            total_size = total_size.saturating_add(size);
            total_files = total_files.saturating_add(1);

            entries.push(DiskEntry {
                name,
                path: path_str,
                size_bytes: size,
                is_dir: false,
                file_count: 1,
                dir_count: 0,
                modified_ms,
                dev_tag: None,
                is_protected: is_protected_path(&path, home),
            });
        }
    }

    entries.sort_by(|a, b| b.size_bytes.cmp(&a.size_bytes).then_with(|| a.name.cmp(&b.name)));
    children_map.insert(dir_str.clone(), entries);
    dir_stats.insert(dir_str, (total_size, total_files, total_dirs));

    SubtreeResult {
        size_bytes: total_size,
        file_count: total_files,
        dir_count: total_dirs,
        children_map,
        dir_stats,
    }
}

fn scan_root_parallel(
    root: &Path,
    scan_id: u64,
    home: Option<&Path>,
    cancel: &AtomicBool,
    counters: &SharedCounters,
    on_tick: &(dyn Fn(&str) + Sync),
) -> Result<ScanCache, String> {
    let started = Instant::now();
    let root_meta = fs::symlink_metadata(root).map_err(|e| format!("{}: {e}", root.display()))?;
    if !root_meta.is_dir() {
        return Err(tr("请选择一个文件夹", "Please select a directory").to_string());
    }
    let root_dev = root_meta.dev();
    let root_str = normalize_path_string(root);
    let (volume_total_bytes, volume_available_bytes) = query_volume_space(root);

    let read_dir = fs::read_dir(root).map_err(|e| format!("{}: {e}", root.display()))?;
    counters.scanned_dirs.fetch_add(1, Ordering::Relaxed);
    on_tick(&root_str);

    let mut top_dirs: Vec<(String, PathBuf, u64)> = Vec::new();
    let mut top_entries: Vec<DiskEntry> = Vec::new();
    let mut total_size: u64 = 0;
    let mut total_files: u64 = 0;
    let mut total_dirs: u64 = 0;

    for item in read_dir {
        if cancel.load(Ordering::Relaxed) {
            break;
        }
        let Ok(de) = item else {
            counters.skipped_count.fetch_add(1, Ordering::Relaxed);
            continue;
        };
        let path = de.path();
        let meta = match fs::symlink_metadata(&path) {
            Ok(m) => m,
            Err(_) => {
                counters.skipped_count.fetch_add(1, Ordering::Relaxed);
                continue;
            }
        };
        let ft = meta.file_type();
        if ft.is_symlink() || meta.dev() != root_dev {
            continue;
        }
        let name = de.file_name().to_string_lossy().to_string();
        let modified_ms = modified_ms_from_meta(&meta);

        if ft.is_dir() {
            top_dirs.push((name, path, modified_ms));
        } else if ft.is_file() {
            let mut size = physical_size_from_meta(&meta);
            if meta.nlink() > 1 {
                let key = (meta.dev(), meta.ino());
                if let Ok(mut seen) = counters.hardlinks_seen.lock() {
                    if !seen.insert(key) {
                        size = 0;
                    }
                }
            }
            counters.scanned_files.fetch_add(1, Ordering::Relaxed);
            counters.scanned_bytes.fetch_add(size, Ordering::Relaxed);

            total_size = total_size.saturating_add(size);
            total_files = total_files.saturating_add(1);
            top_entries.push(DiskEntry {
                name,
                path: normalize_path_string(&path),
                size_bytes: size,
                is_dir: false,
                file_count: 1,
                dir_count: 0,
                modified_ms,
                dev_tag: None,
                is_protected: is_protected_path(&path, home),
            });
        }
    }

    let queue = Mutex::new(top_dirs);
    let results: Mutex<Vec<(DiskEntry, SubtreeResult)>> = Mutex::new(Vec::new());
    let num_workers = WORKER_COUNT.max(1);

    std::thread::scope(|s| {
        for _ in 0..num_workers {
            s.spawn(|| loop {
                if cancel.load(Ordering::Relaxed) {
                    break;
                }
                let next = queue.lock().ok().and_then(|mut q| q.pop());
                let Some((name, path, modified_ms)) = next else {
                    break;
                };
                let sub = scan_dir_recursive(&path, root_dev, home, cancel, counters, on_tick);
                let entry = DiskEntry {
                    dev_tag: detect_dev_tag(&name, true).map(|t| t.to_string()),
                    is_protected: is_protected_path(&path, home),
                    name,
                    path: normalize_path_string(&path),
                    size_bytes: sub.size_bytes,
                    is_dir: true,
                    file_count: sub.file_count,
                    dir_count: sub.dir_count,
                    modified_ms,
                };
                if let Ok(mut out) = results.lock() {
                    out.push((entry, sub));
                }
            });
        }
    });

    let mut children_map: HashMap<String, Vec<DiskEntry>> = HashMap::new();
    let mut dir_stats: HashMap<String, (u64, u64, u64)> = HashMap::new();

    if let Ok(done) = results.into_inner() {
        for (entry, sub) in done {
            total_size = total_size.saturating_add(sub.size_bytes);
            total_files = total_files.saturating_add(sub.file_count);
            total_dirs = total_dirs.saturating_add(1).saturating_add(sub.dir_count);
            top_entries.push(entry);
            children_map.extend(sub.children_map);
            dir_stats.extend(sub.dir_stats);
        }
    }

    top_entries.sort_by(|a, b| b.size_bytes.cmp(&a.size_bytes).then_with(|| a.name.cmp(&b.name)));
    children_map.insert(root_str.clone(), top_entries);
    dir_stats.insert(root_str.clone(), (total_size, total_files, total_dirs));

    let duration_ms = started.elapsed().as_millis() as u64;
    let skipped_count = counters.skipped_count.load(Ordering::Relaxed);

    Ok(ScanCache {
        summary: DiskScanSummary {
            scan_id,
            root_path: root_str,
            total_bytes: total_size,
            file_count: total_files,
            dir_count: total_dirs,
            skipped_count,
            duration_ms,
            volume_total_bytes,
            volume_available_bytes,
            cancelled: cancel.load(Ordering::Relaxed),
        },
        children_map,
        dir_stats,
    })
}

fn build_children_response(cache: &ScanCache, path: &str) -> Result<DiskChildrenResponse, String> {
    let root = &cache.summary.root_path;
    let norm = normalize_path_string(Path::new(path));
    if !path_within_root(&norm, root) {
        return Err(tr("路径不在当前扫描范围内", "Path is outside the current scan root").to_string());
    }
    let (current_size_bytes, current_file_count, current_dir_count) = cache
        .dir_stats
        .get(&norm)
        .copied()
        .unwrap_or((0, 0, 0));
    let entries = cache
        .children_map
        .get(&norm)
        .cloned()
        .unwrap_or_default();
    let parent_path = if norm == *root {
        None
    } else {
        Path::new(&norm)
            .parent()
            .map(normalize_path_string)
            .filter(|p| path_within_root(p, root))
    };

    Ok(DiskChildrenResponse {
        summary: cache.summary.clone(),
        current_path: norm,
        current_size_bytes,
        current_file_count,
        current_dir_count,
        parent_path,
        entries,
    })
}

fn remove_path_from_cache(cache: &mut ScanCache, removed_path: &str) -> u64 {
    let norm = normalize_path_string(Path::new(removed_path));
    let Some(parent) = Path::new(&norm).parent().map(normalize_path_string) else {
        return 0;
    };

    let mut freed_bytes = 0u64;
    let mut freed_files = 0u64;
    let mut freed_dirs = 0u64;

    if let Some(siblings) = cache.children_map.get_mut(&parent) {
        if let Some(idx) = siblings.iter().position(|e| e.path == norm) {
            let removed = siblings.remove(idx);
            freed_bytes = removed.size_bytes;
            freed_files = removed.file_count;
            freed_dirs = if removed.is_dir {
                removed.dir_count.saturating_add(1)
            } else {
                0
            };
        }
    }

    if freed_bytes == 0 && freed_files == 0 && freed_dirs == 0 {
        return 0;
    }

    // Remove descendants if directory
    let prefix = format!("{norm}/");
    cache
        .children_map
        .retain(|k, _| k != &norm && !k.starts_with(&prefix));
    cache
        .dir_stats
        .retain(|k, _| k != &norm && !k.starts_with(&prefix));

    // Propagate size/count reductions upward to root
    let root = cache.summary.root_path.clone();
    let mut cur = parent;
    loop {
        if let Some((sz, fc, dc)) = cache.dir_stats.get_mut(&cur) {
            *sz = sz.saturating_sub(freed_bytes);
            *fc = fc.saturating_sub(freed_files);
            *dc = dc.saturating_sub(freed_dirs);
        }
        if cur == root {
            break;
        }
        let Some(next_parent) = Path::new(&cur).parent().map(normalize_path_string) else {
            break;
        };
        if let Some(list) = cache.children_map.get_mut(&next_parent) {
            if let Some(entry) = list.iter_mut().find(|e| e.path == cur) {
                entry.size_bytes = entry.size_bytes.saturating_sub(freed_bytes);
                entry.file_count = entry.file_count.saturating_sub(freed_files);
                entry.dir_count = entry.dir_count.saturating_sub(freed_dirs);
            }
            list.sort_by(|a, b| b.size_bytes.cmp(&a.size_bytes).then_with(|| a.name.cmp(&b.name)));
        }
        cur = next_parent;
    }

    cache.summary.total_bytes = cache.summary.total_bytes.saturating_sub(freed_bytes);
    cache.summary.file_count = cache.summary.file_count.saturating_sub(freed_files);
    cache.summary.dir_count = cache.summary.dir_count.saturating_sub(freed_dirs);
    freed_bytes
}

#[tauri::command]
pub fn get_disk_analyzer_presets() -> Vec<DiskPreset> {
    let mut presets = Vec::new();
    let Some(home) = home_dir() else {
        return presets;
    };

    let candidates = [
        ("home", home.clone(), "主目录", "Home"),
        ("downloads", home.join("Downloads"), "下载", "Downloads"),
        ("library", home.join("Library"), "资源库", "Library"),
        ("desktop", home.join("Desktop"), "桌面", "Desktop"),
        ("documents", home.join("Documents"), "文稿", "Documents"),
        ("caches", home.join("Library/Caches"), "缓存", "Caches"),
    ];
    for (id, path, zh, en) in candidates {
        if path.is_dir() {
            presets.push(DiskPreset {
                id: id.to_string(),
                path: normalize_path_string(&path),
                label_zh: zh.to_string(),
                label_en: en.to_string(),
            });
        }
    }
    presets
}

#[tauri::command]
pub async fn start_disk_scan(
    app: AppHandle,
    state: State<'_, Arc<DiskAnalyzerState>>,
    path: String,
    force: Option<bool>,
) -> Result<DiskChildrenResponse, String> {
    let scan_path = PathBuf::from(&path);
    if !scan_path.is_absolute() {
        return Err(tr("请提供绝对路径", "Please provide an absolute path").to_string());
    }
    let root_norm = normalize_path_string(&scan_path);
    let force_rescan = force.unwrap_or(false);

    if !force_rescan {
        if let Ok(guard) = state.caches.lock() {
            if let Some(cache) = find_covering_cache(&guard, &root_norm) {
                let resp = build_children_response(cache, &root_norm)?;
                if let Ok(mut last) = state.last_root.lock() {
                    *last = Some(cache.summary.root_path.clone());
                }
                return Ok(resp);
            }
        }
    }

    let scan_id = state.next_scan_id.fetch_add(1, Ordering::Relaxed);
    let cancel = Arc::new(AtomicBool::new(false));

    // Cancel any previous active scan.
    if let Ok(mut guard) = state.active_cancel.lock() {
        if let Some((_, _, prev_cancel)) = guard.take() {
            prev_cancel.store(true, Ordering::Relaxed);
        }
        *guard = Some((scan_id, root_norm.clone(), Arc::clone(&cancel)));
    }

    let app_clone = app.clone();
    let state_arc = Arc::clone(state.inner());
    let cancel_for_thread = Arc::clone(&cancel);
    let root_for_thread = root_norm.clone();

    let result = tokio::task::spawn_blocking(move || {
        let started = Instant::now();
        let counters = SharedCounters::default();
        let home = home_dir();

        maybe_emit_progress(
            &app_clone,
            scan_id,
            &root_for_thread,
            started,
            &counters,
            &root_for_thread,
            true,
        );

        let on_tick = |cur_path: &str| {
            maybe_emit_progress(
                &app_clone,
                scan_id,
                &root_for_thread,
                started,
                &counters,
                cur_path,
                false,
            );
        };

        let scan_res = scan_root_parallel(
            Path::new(&root_for_thread),
            scan_id,
            home.as_deref(),
            &cancel_for_thread,
            &counters,
            &on_tick,
        );

        let elapsed_ms = started.elapsed().as_millis() as u64;
        match scan_res {
            Ok(cache) => {
                let is_cancelled = cache.summary.cancelled;
                let summary_file_count = cache.summary.file_count;
                let summary_dir_count = cache.summary.dir_count;
                let summary_total_bytes = cache.summary.total_bytes;
                let summary_skipped_count = cache.summary.skipped_count;
                let phase = if is_cancelled { "cancelled" } else { "done" };
                let resp = if !is_cancelled {
                    let r = build_children_response(&cache, &root_for_thread)?;
                    if let Ok(mut guard) = state_arc.caches.lock() {
                        guard.insert(root_for_thread.clone(), cache);
                    }
                    if let Ok(mut last) = state_arc.last_root.lock() {
                        *last = Some(root_for_thread.clone());
                    }
                    Some(r)
                } else {
                    None
                };
                let _ = app_clone.emit(
                    "disk-analyzer://progress",
                    DiskScanProgress {
                        scan_id,
                        phase: phase.to_string(),
                        root_path: root_for_thread.clone(),
                        scanned_files: summary_file_count,
                        scanned_dirs: summary_dir_count,
                        scanned_bytes: summary_total_bytes,
                        skipped_count: summary_skipped_count,
                        current_path: root_for_thread.clone(),
                        duration_ms: elapsed_ms,
                        error: None,
                    },
                );
                if let Some(r) = resp {
                    Ok(r)
                } else {
                    Err(tr("扫描已取消", "Scan cancelled").to_string())
                }
            }
            Err(err) => {
                let _ = app_clone.emit(
                    "disk-analyzer://progress",
                    DiskScanProgress {
                        scan_id,
                        phase: "error".to_string(),
                        root_path: root_for_thread,
                        scanned_files: counters.scanned_files.load(Ordering::Relaxed),
                        scanned_dirs: counters.scanned_dirs.load(Ordering::Relaxed),
                        scanned_bytes: counters.scanned_bytes.load(Ordering::Relaxed),
                        skipped_count: counters.skipped_count.load(Ordering::Relaxed),
                        current_path: String::new(),
                        duration_ms: elapsed_ms,
                        error: Some(err.clone()),
                    },
                );
                Err(err)
            }
        }
    })
    .await
    .map_err(|e| e.to_string())?;

    if let Ok(mut guard) = state.active_cancel.lock() {
        if guard.as_ref().map(|(id, _, _)| *id) == Some(scan_id) {
            *guard = None;
        }
    }

    result
}

#[tauri::command]
pub fn cancel_disk_scan(state: State<'_, Arc<DiskAnalyzerState>>) {
    if let Ok(guard) = state.active_cancel.lock() {
        if let Some((_, _, cancel)) = guard.as_ref() {
            cancel.store(true, Ordering::Relaxed);
        }
    }
}

#[tauri::command]
pub fn get_disk_analyzer_state(
    state: State<'_, Arc<DiskAnalyzerState>>,
    preferred_path: Option<String>,
) -> DiskAnalyzerSnapshot {
    let (scanning, active_root) = state
        .active_cancel
        .lock()
        .ok()
        .and_then(|g| g.as_ref().map(|(_, root, _)| (true, Some(root.clone()))))
        .unwrap_or((false, None));

    let last_root = state.last_root.lock().ok().and_then(|g| g.clone());
    let cached = state.caches.lock().ok().and_then(|caches| {
        if let Some(pref) = preferred_path.as_deref() {
            let norm = normalize_path_string(Path::new(pref));
            if let Some(c) = find_covering_cache(&caches, &norm) {
                return build_children_response(c, &norm).ok();
            }
        }
        if let Some(root) = last_root.as_deref() {
            if let Some(c) = caches.get(root) {
                return build_children_response(c, root).ok();
            }
        }
        let latest = caches.values().max_by_key(|c| c.summary.scan_id)?;
        build_children_response(latest, &latest.summary.root_path).ok()
    });

    DiskAnalyzerSnapshot {
        scanning,
        active_root,
        cached,
    }
}

#[tauri::command]
pub fn get_disk_analyzer_children(
    state: State<'_, Arc<DiskAnalyzerState>>,
    path: String,
) -> Result<DiskChildrenResponse, String> {
    let norm = normalize_path_string(Path::new(&path));
    let guard = state
        .caches
        .lock()
        .map_err(|_| tr("无法读取扫描缓存", "Unable to read scan cache").to_string())?;
    let cache = find_covering_cache(&guard, &norm)
        .ok_or_else(|| tr("尚未执行磁盘扫描", "No disk scan available yet").to_string())?;
    build_children_response(cache, &norm)
}

#[tauri::command]
pub async fn pick_disk_analyzer_folder() -> Result<Option<String>, String> {
    let prompt = tr("选择要分析的文件夹", "Select a folder to analyze").to_string();
    tokio::task::spawn_blocking(move || {
        let script = r#"on run argv
    set p to item 1 of argv
    return POSIX path of (choose folder with prompt p)
end run"#;
        let output = std::process::Command::new("/usr/bin/osascript")
            .args(["-e", script, "--", &prompt])
            .output()
            .map_err(|e| e.to_string())?;

        if !output.status.success() {
            let stderr = String::from_utf8_lossy(&output.stderr);
            // User clicked Cancel (-128)
            if stderr.contains("-128") || stderr.to_lowercase().contains("cancel") {
                return Ok(None);
            }
            return Err(stderr.trim().to_string());
        }
        let chosen = String::from_utf8_lossy(&output.stdout).trim().to_string();
        if chosen.is_empty() {
            Ok(None)
        } else {
            Ok(Some(normalize_path_string(Path::new(&chosen))))
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn reveal_in_finder(path: String) -> Result<(), String> {
    let p = Path::new(&path);
    if !p.exists() {
        return Err(tr("文件或文件夹不存在", "File or folder does not exist").to_string());
    }
    std::process::Command::new("/usr/bin/open")
        .arg("-R")
        .arg(p)
        .spawn()
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub async fn move_paths_to_trash(
    state: State<'_, Arc<DiskAnalyzerState>>,
    paths: Vec<String>,
) -> Result<TrashResult, String> {
    if paths.is_empty() {
        return Ok(TrashResult {
            moved_paths: Vec::new(),
            freed_bytes: 0,
            failed: Vec::new(),
        });
    }

    let state_arc = Arc::clone(state.inner());
    tokio::task::spawn_blocking(move || {
        let home = home_dir();
        let mut moved_paths = Vec::new();
        let mut freed_bytes = 0u64;
        let mut failed = Vec::new();

        for raw in paths {
            let p = PathBuf::from(&raw);
            if !p.is_absolute() {
                failed.push(TrashFailure {
                    path: raw,
                    error: tr("仅支持绝对路径", "Only absolute paths are allowed").to_string(),
                });
                continue;
            }
            let norm = normalize_path_string(&p);
            if is_protected_path(Path::new(&norm), home.as_deref()) {
                failed.push(TrashFailure {
                    path: norm,
                    error: tr("系统或主目录受保护，禁止移入废纸篓", "Protected system or home directory").to_string(),
                });
                continue;
            }
            if fs::symlink_metadata(&norm).is_err() {
                failed.push(TrashFailure {
                    path: norm,
                    error: tr("文件或文件夹已不存在", "Item no longer exists").to_string(),
                });
                continue;
            }

            let script = r#"on run argv
    set targetPath to item 1 of argv
    tell application "Finder"
        delete (POSIX file targetPath as alias)
    end tell
end run"#;
            let output = std::process::Command::new("/usr/bin/osascript")
                .args(["-e", script, "--", &norm])
                .output();

            match output {
                Ok(out) if out.status.success() => {
                    if let Ok(mut guard) = state_arc.caches.lock() {
                        let mut item_freed = 0u64;
                        for cache in guard.values_mut() {
                            if path_within_root(&norm, &cache.summary.root_path) {
                                let delta = remove_path_from_cache(cache, &norm);
                                if delta > item_freed {
                                    item_freed = delta;
                                }
                            }
                        }
                        freed_bytes = freed_bytes.saturating_add(item_freed);
                    }
                    moved_paths.push(norm);
                }
                Ok(out) => {
                    let msg = String::from_utf8_lossy(&out.stderr).trim().to_string();
                    failed.push(TrashFailure {
                        path: norm,
                        error: if msg.is_empty() {
                            tr("移入废纸篓失败", "Failed to move to Trash").to_string()
                        } else {
                            msg
                        },
                    });
                }
                Err(e) => {
                    failed.push(TrashFailure {
                        path: norm,
                        error: e.to_string(),
                    });
                }
            }
        }

        Ok(TrashResult {
            moved_paths,
            freed_bytes,
            failed,
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use std::os::unix::fs::symlink;

    #[test]
    fn test_protected_paths() {
        let home = Path::new("/Users/tester");
        assert!(is_protected_path(Path::new("/"), Some(home)));
        assert!(is_protected_path(Path::new("/System"), Some(home)));
        assert!(is_protected_path(Path::new("/Users/tester"), Some(home)));
        assert!(is_protected_path(Path::new("/Users/tester/Library"), Some(home)));
        assert!(is_protected_path(Path::new("/Users/tester/Downloads"), Some(home)));
        assert!(!is_protected_path(
            Path::new("/Users/tester/Downloads/foo.dmg"),
            Some(home)
        ));
        assert!(!is_protected_path(
            Path::new("/Users/tester/projects/app/node_modules"),
            Some(home)
        ));
    }

    #[test]
    fn test_dev_tag_detection() {
        assert_eq!(detect_dev_tag("node_modules", true), Some("node_modules"));
        assert_eq!(detect_dev_tag("target", true), Some("target"));
        assert_eq!(detect_dev_tag("DerivedData", true), Some("DerivedData"));
        assert_eq!(detect_dev_tag("node_modules", false), None);
        assert_eq!(detect_dev_tag("src", true), None);
    }

    #[test]
    fn test_scan_and_cache_removal() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        let nm = root.join("node_modules");
        fs::create_dir_all(&nm).unwrap();
        let mut f1 = fs::File::create(nm.join("a.bin")).unwrap();
        f1.write_all(&vec![1u8; 8192]).unwrap();
        let mut f2 = fs::File::create(root.join("b.bin")).unwrap();
        f2.write_all(&vec![2u8; 4096]).unwrap();
        // Symlink should be ignored
        let _ = symlink(root.join("b.bin"), root.join("link.bin"));

        let counters = SharedCounters::default();
        let cancel = AtomicBool::new(false);
        let noop = |_: &str| {};
        let mut cache = scan_root_parallel(root, 1, None, &cancel, &counters, &noop).unwrap();

        let resp = build_children_response(&cache, &normalize_path_string(root)).unwrap();
        assert_eq!(resp.entries.len(), 2);
        assert_eq!(resp.entries[0].name, "node_modules");
        assert_eq!(resp.entries[0].dev_tag.as_deref(), Some("node_modules"));
        assert!(resp.summary.total_bytes >= 12288);
        assert_eq!(resp.summary.file_count, 2);

        let nm_str = normalize_path_string(&nm);
        let freed = remove_path_from_cache(&mut cache, &nm_str);
        assert!(freed >= 8192);
        assert_eq!(cache.summary.file_count, 1);
        let after = build_children_response(&cache, &normalize_path_string(root)).unwrap();
        assert_eq!(after.entries.len(), 1);
        assert_eq!(after.entries[0].name, "b.bin");
    }

    #[test]
    fn test_path_within_root_and_covering_cache() {
        assert!(path_within_root("/Users/alice", "/Users/alice"));
        assert!(path_within_root("/Users/alice/Downloads", "/Users/alice"));
        assert!(!path_within_root("/Users/alice2/Downloads", "/Users/alice"));

        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        let sub = root.join("sub");
        fs::create_dir_all(&sub).unwrap();
        fs::File::create(sub.join("x.bin")).unwrap().write_all(&vec![3u8; 4096]).unwrap();

        let noop = |_: &str| {};
        let parent_cache = scan_root_parallel(root, 1, None, &AtomicBool::new(false), &SharedCounters::default(), &noop).unwrap();
        let child_cache = scan_root_parallel(&sub, 2, None, &AtomicBool::new(false), &SharedCounters::default(), &noop).unwrap();

        let mut caches = HashMap::new();
        caches.insert(parent_cache.summary.root_path.clone(), parent_cache);
        caches.insert(child_cache.summary.root_path.clone(), child_cache);

        let sub_str = normalize_path_string(&sub);
        let root_str = normalize_path_string(root);
        // Should pick newer child cache for `sub`, and parent cache for `root`.
        assert_eq!(find_covering_cache(&caches, &sub_str).unwrap().summary.scan_id, 2);
        assert_eq!(find_covering_cache(&caches, &root_str).unwrap().summary.scan_id, 1);
    }
}
