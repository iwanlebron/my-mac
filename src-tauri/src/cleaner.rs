use crate::env_path::{command_with_env, expand_tilde, home_dir, resolve_binary};
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

#[derive(Debug, Clone, Serialize)]
pub struct DevCacheItem {
    pub id: String,
    pub name: String,
    pub category: String,
    pub path: String,
    pub size_bytes: u64,
    pub exists: bool,
    pub safe_note: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct ProjectArtifactItem {
    pub path: String,
    pub project_name: String,
    pub kind: String,
    pub size_bytes: u64,
    pub days_inactive: u64,
}

#[derive(Debug, Clone, Serialize)]
pub struct CleanSummary {
    pub freed_bytes: u64,
    pub cleaned_count: usize,
    pub messages: Vec<String>,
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

fn clear_dir_contents(dir: &Path) -> u64 {
    let before = dir_size_bytes(dir);
    if let Ok(entries) = std::fs::read_dir(dir) {
        for entry in entries.flatten() {
            let p = entry.path();
            if let Ok(meta) = std::fs::symlink_metadata(&p) {
                if meta.is_dir() {
                    let _ = std::fs::remove_dir_all(&p);
                } else {
                    let _ = std::fs::remove_file(&p);
                }
            }
        }
    }
    let after = dir_size_bytes(dir);
    before.saturating_sub(after)
}

struct CacheSpec {
    id: &'static str,
    name: &'static str,
    category: &'static str,
    rel_paths: &'static [&'static str],
    safe_note: &'static str,
}

const CACHE_SPECS: &[CacheSpec] = &[
    CacheSpec {
        id: "npm_cache",
        name: "npm 包下载缓存",
        category: "Node.js",
        rel_paths: &[".npm/_cacache"],
        safe_note: "仅删除 npm 本地下载压缩包，不影响已安装依赖",
    },
    CacheSpec {
        id: "pnpm_store",
        name: "pnpm 全局 Store",
        category: "Node.js",
        rel_paths: &["Library/pnpm/store"],
        safe_note: "优先调用 pnpm store prune 清理未被任何项目引用的孤立包",
    },
    CacheSpec {
        id: "bun_cache",
        name: "Bun 安装缓存",
        category: "Node.js",
        rel_paths: &[".bun/install/cache"],
        safe_note: "仅清理 Bun 下载缓存，不影响项目 node_modules",
    },
    CacheSpec {
        id: "go_build",
        name: "Go 编译缓存 (go-build)",
        category: "Go",
        rel_paths: &["Library/Caches/go-build"],
        safe_note: "调用 go clean -cache 释放中间编译产物，下次编译自动重建",
    },
    CacheSpec {
        id: "cargo_cache",
        name: "Rust Cargo Crate 缓存",
        category: "Rust",
        rel_paths: &[".cargo/registry/cache", ".cargo/git/db"],
        safe_note: "清理已下载的 .crate 压缩包缓存，保留已解压源码",
    },
    CacheSpec {
        id: "uv_pip_cache",
        name: "Python uv / pip 缓存",
        category: "Python",
        rel_paths: &["Library/Caches/uv", "Library/Caches/pip"],
        safe_note: "清理 Python Wheel 下载缓存，不影响虚拟环境",
    },
    CacheSpec {
        id: "brew_cache",
        name: "Homebrew 下载缓存",
        category: "系统",
        rel_paths: &["Library/Caches/Homebrew"],
        safe_note: "清理已安装 Formula/Cask 的历史安装包缓存",
    },
    CacheSpec {
        id: "xcode_derived",
        name: "Xcode DerivedData",
        category: "Apple",
        rel_paths: &["Library/Developer/Xcode/DerivedData"],
        safe_note: "清理 Xcode 历史索引与构建产物，下次打开项目自动重建",
    },
];

pub fn scan_dev_caches_sync() -> Vec<DevCacheItem> {
    let home = home_dir();
    let mut items = Vec::with_capacity(CACHE_SPECS.len());
    for spec in CACHE_SPECS {
        let mut total = 0u64;
        let mut exists = false;
        let mut display_paths = Vec::new();
        for rel in spec.rel_paths {
            let p = home.join(rel);
            if p.exists() {
                exists = true;
                total = total.saturating_add(dir_size_bytes(&p));
                display_paths.push(format!("~/{rel}"));
            }
        }
        items.push(DevCacheItem {
            id: spec.id.to_string(),
            name: spec.name.to_string(),
            category: spec.category.to_string(),
            path: if display_paths.is_empty() {
                format!("~/{}", spec.rel_paths[0])
            } else {
                display_paths.join(" · ")
            },
            size_bytes: total,
            exists,
            safe_note: spec.safe_note.to_string(),
        });
    }
    items.sort_by(|a, b| b.size_bytes.cmp(&a.size_bytes));
    items
}

#[tauri::command]
pub async fn scan_dev_caches() -> Result<Vec<DevCacheItem>, String> {
    tokio::task::spawn_blocking(scan_dev_caches_sync)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn clean_dev_caches(ids: Vec<String>) -> Result<CleanSummary, String> {
    let home = home_dir();
    let mut freed_bytes = 0u64;
    let mut cleaned_count = 0usize;
    let mut messages = Vec::new();

    for id in ids {
        let Some(spec) = CACHE_SPECS.iter().find(|s| s.id == id) else {
            continue;
        };
        if id == "pnpm_store" {
            let store_path = home.join("Library/pnpm/store");
            let before = dir_size_bytes(&store_path);
            if let Some(pnpm) = resolve_binary("pnpm", &["/opt/homebrew/bin/pnpm", "~/.local/bin/pnpm"]) {
                let _ = command_with_env(&pnpm).args(["store", "prune"]).output().await;
                let after = dir_size_bytes(&store_path);
                let delta = before.saturating_sub(after);
                freed_bytes += delta;
                cleaned_count += 1;
                messages.push(format!("pnpm store prune 完成，释放 {:.1} MB", delta as f64 / 1_048_576.0));
            } else {
                messages.push("未检测到 pnpm CLI，为保护项目硬链已跳过 pnpm store".to_string());
            }
            continue;
        }

        if id == "go_build" {
            let cache_path = home.join("Library/Caches/go-build");
            let before = dir_size_bytes(&cache_path);
            if let Some(go_bin) = resolve_binary("go", &["~/go/bin/go", "/opt/homebrew/bin/go", "/usr/local/go/bin/go"]) {
                let _ = command_with_env(&go_bin).args(["clean", "-cache"]).output().await;
                let after = dir_size_bytes(&cache_path);
                let delta = before.saturating_sub(after);
                freed_bytes += delta;
                cleaned_count += 1;
                messages.push(format!("go clean -cache 完成，释放 {:.1} MB", delta as f64 / 1_048_576.0));
                continue;
            }
        }

        let paths: Vec<PathBuf> = spec.rel_paths.iter().map(|r| home.join(r)).collect();
        let name = spec.name.to_string();
        let delta = tokio::task::spawn_blocking(move || {
            let mut sum = 0u64;
            for p in paths {
                if p.is_dir() {
                    sum = sum.saturating_add(clear_dir_contents(&p));
                }
            }
            sum
        })
        .await
        .unwrap_or(0);

        freed_bytes += delta;
        cleaned_count += 1;
        messages.push(format!("{name} 已清理，释放 {:.1} MB", delta as f64 / 1_048_576.0));
    }

    Ok(CleanSummary {
        freed_bytes,
        cleaned_count,
        messages,
    })
}

fn walk_project_artifacts(
    dir: &Path,
    depth: usize,
    now_secs: u64,
    out: &mut Vec<ProjectArtifactItem>,
) {
    if depth > 4 {
        return;
    }
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let p = entry.path();
        let Ok(meta) = std::fs::symlink_metadata(&p) else {
            continue;
        };
        if !meta.is_dir() || meta.file_type().is_symlink() {
            continue;
        }
        let name = entry.file_name().to_string_lossy().into_owned();
        if matches!(name.as_str(), ".git" | ".venv" | "vendor" | "Library") {
            continue;
        }

        let matched_kind = if name == "target" && dir.join("Cargo.toml").is_file() {
            Some("Rust target")
        } else if name == "node_modules" && dir.join("package.json").is_file() {
            Some("Node node_modules")
        } else if name == ".next" && dir.join("package.json").is_file() {
            Some("Next.js .next")
        } else {
            None
        };

        if let Some(kind) = matched_kind {
            let size = dir_size_bytes(&p);
            if size >= 20 * 1024 * 1024 {
                let mtime_secs = std::fs::metadata(dir)
                    .and_then(|m| m.modified())
                    .ok()
                    .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                    .map(|d| d.as_secs())
                    .unwrap_or(now_secs);
                let days_inactive = now_secs.saturating_sub(mtime_secs) / 86400;
                let project_name = dir
                    .file_name()
                    .map(|s| s.to_string_lossy().into_owned())
                    .unwrap_or_else(|| dir.to_string_lossy().into_owned());
                out.push(ProjectArtifactItem {
                    path: p.to_string_lossy().into_owned(),
                    project_name,
                    kind: kind.to_string(),
                    size_bytes: size,
                    days_inactive,
                });
            }
            continue;
        }

        if !name.starts_with('.') {
            walk_project_artifacts(&p, depth + 1, now_secs, out);
        }
    }
}

#[tauri::command]
pub async fn scan_project_artifacts(
    custom_root: Option<String>,
) -> Result<Vec<ProjectArtifactItem>, String> {
    tokio::task::spawn_blocking(move || {
        let home = home_dir();
        let roots: Vec<PathBuf> = match custom_root.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()) {
            Some(r) => vec![expand_tilde(&r)],
            None => ["github", "jycode", "code", "projects", "workspace"]
                .iter()
                .map(|d| home.join(d))
                .filter(|p| p.is_dir())
                .collect(),
        };

        let now_secs = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);

        let mut results = Vec::new();
        for root in roots {
            if root.is_dir() {
                walk_project_artifacts(&root, 0, now_secs, &mut results);
            }
        }
        results.sort_by(|a, b| b.size_bytes.cmp(&a.size_bytes));
        results.truncate(80);
        results
    })
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn clean_project_artifacts(paths: Vec<String>) -> Result<CleanSummary, String> {
    tokio::task::spawn_blocking(move || {
        let home_canon = std::fs::canonicalize(home_dir()).unwrap_or_else(|_| home_dir());
        let mut freed_bytes = 0u64;
        let mut cleaned_count = 0usize;
        let mut messages = Vec::new();

        for raw in paths {
            let p = PathBuf::from(&raw);
            let Ok(canon) = std::fs::canonicalize(&p) else {
                continue;
            };
            if !canon.starts_with(&home_canon) {
                messages.push(format!("安全拦截：跳过非用户目录路径 {raw}"));
                continue;
            }
            let fname = canon
                .file_name()
                .map(|s| s.to_string_lossy().into_owned())
                .unwrap_or_default();
            let Some(parent) = canon.parent() else {
                continue;
            };
            let is_safe_artifact = match fname.as_str() {
                "target" => parent.join("Cargo.toml").is_file(),
                "node_modules" | ".next" => parent.join("package.json").is_file(),
                _ => false,
            };
            if !is_safe_artifact {
                messages.push(format!("安全拦截：缺少项目标识文件，已跳过 {raw}"));
                continue;
            }
            let sz = dir_size_bytes(&canon);
            if std::fs::remove_dir_all(&canon).is_ok() {
                freed_bytes += sz;
                cleaned_count += 1;
            }
        }

        CleanSummary {
            freed_bytes,
            cleaned_count,
            messages,
        }
    })
    .await
    .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_scan_dev_caches_works() {
        let caches = scan_dev_caches_sync();
        assert!(!caches.is_empty());
    }
}
