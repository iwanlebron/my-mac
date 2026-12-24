import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  AlertTriangle,
  ArrowUp,
  Check,
  ChevronRight,
  Copy,
  File,
  Folder,
  FolderOpen,
  FolderSearch,
  HardDrive,
  RefreshCw,
  Search,
  ShieldCheck,
  Square,
  Trash2,
  X,
} from "lucide-react";
import { useI18n } from "../i18n";
import type {
  DiskAnalyzerSnapshot,
  DiskChildrenResponse,
  DiskEntry,
  DiskPreset,
  DiskScanProgress,
  TrashResult,
} from "../types";
import { formatBytes } from "../utils/format";

type SortKey = "size" | "name" | "files";

// Remember the last browsed directory across tab switches inside the same session.
let lastDiskViewPath: string | null = null;

const STACK_COLORS = [
  "var(--mac-accent)",
  "var(--mac-orange-bar)",
  "var(--mac-purple-bar)",
  "var(--mac-teal-bar)",
  "var(--mac-green-bar)",
  "var(--mac-red-bar)",
];

function basename(p: string): string {
  if (p === "/") return "/";
  const trimmed = p.replace(/\/+$/, "");
  const idx = trimmed.lastIndexOf("/");
  return idx >= 0 ? trimmed.slice(idx + 1) : trimmed;
}

function buildBreadcrumbs(rootPath: string, currentPath: string): Array<{ label: string; path: string }> {
  const normRoot = rootPath.replace(/\/+$/, "") || "/";
  const normCur = currentPath.replace(/\/+$/, "") || "/";
  const crumbs: Array<{ label: string; path: string }> = [
    { label: basename(normRoot), path: normRoot },
  ];
  if (normCur === normRoot || !normCur.startsWith(normRoot + "/")) {
    return crumbs;
  }
  const rel = normCur.slice(normRoot.length + 1);
  let acc = normRoot;
  for (const part of rel.split("/").filter(Boolean)) {
    acc = `${acc}/${part}`;
    crumbs.push({ label: part, path: acc });
  }
  return crumbs;
}

export const DiskAnalyzerView: React.FC = () => {
  const { locale, t } = useI18n();
  const [presets, setPresets] = useState<DiskPreset[]>([]);
  const [selectedRoot, setSelectedRoot] = useState<string | null>(null);
  const [data, setData] = useState<DiskChildrenResponse | null>(null);
  const [scanning, setScanning] = useState(false);
  const [progress, setProgress] = useState<DiskScanProgress | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ kind: "ok" | "warn"; text: string } | null>(null);
  const [search, setSearch] = useState("");
  const [sortBy, setSortBy] = useState<SortKey>("size");
  const [selectedPaths, setSelectedPaths] = useState<Set<string>>(new Set());
  const [copiedPath, setCopiedPath] = useState<string | null>(null);
  const [hoveredSegment, setHoveredSegment] = useState<string | null>(null);
  const [confirmTrashPaths, setConfirmTrashPaths] = useState<string[] | null>(null);
  const [trashing, setTrashing] = useState(false);

  const activeScanRef = useRef(0);
  const noticeTimerRef = useRef<number | null>(null);

  const showNotice = useCallback((kind: "ok" | "warn", text: string) => {
    setNotice({ kind, text });
    if (noticeTimerRef.current !== null) {
      window.clearTimeout(noticeTimerRef.current);
    }
    noticeTimerRef.current = window.setTimeout(() => {
      setNotice(null);
      noticeTimerRef.current = null;
    }, 4500);
  }, []);

  useEffect(() => {
    return () => {
      if (noticeTimerRef.current !== null) {
        window.clearTimeout(noticeTimerRef.current);
      }
    };
  }, []);

  const runScan = useCallback(async (targetPath: string, force = true) => {
    activeScanRef.current += 1;
    const reqId = activeScanRef.current;
    setSelectedRoot(targetPath);
    setScanning(true);
    setError(null);
    setSelectedPaths(new Set());
    setSearch("");
    setProgress({
      scan_id: 0,
      phase: "scanning",
      root_path: targetPath,
      scanned_files: 0,
      scanned_dirs: 0,
      scanned_bytes: 0,
      skipped_count: 0,
      current_path: targetPath,
      duration_ms: 0,
      error: null,
    });

    try {
      const resp = await invoke<DiskChildrenResponse>("start_disk_scan", {
        path: targetPath,
        force,
      });
      if (activeScanRef.current !== reqId) return;
      lastDiskViewPath = resp.current_path;
      setData(resp);
      setError(null);
    } catch (err) {
      if (activeScanRef.current !== reqId) return;
      const msg = String(err);
      if (msg.includes("取消") || msg.toLowerCase().includes("cancel")) {
        showNotice("warn", t("已停止扫描"));
      } else {
        setError(msg);
      }
    } finally {
      if (activeScanRef.current === reqId) {
        setScanning(false);
      }
    }
  }, [showNotice, t]);

  const openOrScanRoot = useCallback(async (targetPath: string) => {
    // Reuse any cached scan that already covers this path without flashing a progress bar.
    if (!scanning) {
      try {
        const cached = await invoke<DiskChildrenResponse>("get_disk_analyzer_children", {
          path: targetPath,
        });
        activeScanRef.current += 1;
        lastDiskViewPath = cached.current_path;
        setSelectedRoot(targetPath);
        setData(cached);
        setSelectedPaths(new Set());
        setSearch("");
        setHoveredSegment(null);
        setError(null);
        return;
      } catch {
        // Cache miss: fall through to scan.
      }
    }
    await runScan(targetPath, false);
  }, [runScan, scanning]);

  useEffect(() => {
    const unlisten = listen<DiskScanProgress>("disk-analyzer://progress", ({ payload }) => {
      setProgress(payload);
      if (payload.phase === "done") {
        setScanning(false);
        setSelectedRoot(payload.root_path);
        void invoke<DiskChildrenResponse>("get_disk_analyzer_children", {
          path: payload.root_path,
        })
          .then((resp) => {
            lastDiskViewPath = resp.current_path;
            setData(resp);
            setError(null);
          })
          .catch(() => {});
      } else if (payload.phase === "cancelled") {
        setScanning(false);
      } else if (payload.phase === "error") {
        setScanning(false);
        if (payload.error) setError(payload.error);
      }
    });
    return () => {
      unlisten.then((off) => off()).catch(() => {});
    };
  }, []);

  useEffect(() => {
    let active = true;
    Promise.all([
      invoke<DiskPreset[]>("get_disk_analyzer_presets"),
      invoke<DiskAnalyzerSnapshot>("get_disk_analyzer_state", {
        preferredPath: lastDiskViewPath,
      }),
    ])
      .then(([list, snapshot]) => {
        if (!active) return;
        setPresets(list);
        if (snapshot.cached) {
          setData(snapshot.cached);
          setSelectedRoot(snapshot.active_root ?? snapshot.cached.summary.root_path);
          lastDiskViewPath = snapshot.cached.current_path;
        }
        if (snapshot.scanning) {
          setScanning(true);
          if (snapshot.active_root) {
            setSelectedRoot(snapshot.active_root);
          }
          return;
        }
        // Only auto-scan on very first open when there is no cached result yet.
        if (!snapshot.cached && list.length > 0) {
          void runScan(list[0].path);
        }
      })
      .catch((err) => {
        if (!active) return;
        setError(String(err));
      });
    return () => {
      active = false;
    };
  }, [runScan]);

  const handleCancel = useCallback(async () => {
    await invoke("cancel_disk_scan").catch(() => {});
  }, []);

  const handlePickFolder = useCallback(async () => {
    try {
      const picked = await invoke<string | null>("pick_disk_analyzer_folder");
      if (picked) {
        await openOrScanRoot(picked);
      }
    } catch (err) {
      showNotice("warn", String(err));
    }
  }, [openOrScanRoot, showNotice]);

  const handleOpenDir = useCallback(async (dirPath: string) => {
    try {
      const resp = await invoke<DiskChildrenResponse>("get_disk_analyzer_children", {
        path: dirPath,
      });
      lastDiskViewPath = resp.current_path;
      setData(resp);
      setSelectedPaths(new Set());
      setSearch("");
      setHoveredSegment(null);
    } catch (err) {
      showNotice("warn", String(err));
    }
  }, [showNotice]);

  const handleReveal = useCallback(async (targetPath: string) => {
    try {
      await invoke("reveal_in_finder", { path: targetPath });
    } catch (err) {
      showNotice("warn", String(err));
    }
  }, [showNotice]);

  const handleCopyPath = useCallback(async (targetPath: string) => {
    try {
      await navigator.clipboard.writeText(targetPath);
      setCopiedPath(targetPath);
      window.setTimeout(() => {
        setCopiedPath((prev) => (prev === targetPath ? null : prev));
      }, 1500);
    } catch {
      showNotice("warn", t("复制路径失败"));
    }
  }, [showNotice, t]);

  const toggleSelect = useCallback((entry: DiskEntry) => {
    if (entry.is_protected) return;
    setSelectedPaths((prev) => {
      const next = new Set(prev);
      if (next.has(entry.path)) {
        next.delete(entry.path);
      } else {
        next.add(entry.path);
      }
      return next;
    });
  }, []);

  const confirmTrashItems = useMemo(() => {
    if (!confirmTrashPaths || !data) return [];
    const byPath = new Map(data.entries.map((e) => [e.path, e]));
    return confirmTrashPaths
      .map((p) => byPath.get(p))
      .filter((e): e is DiskEntry => Boolean(e));
  }, [confirmTrashPaths, data]);

  const confirmTrashTotalBytes = useMemo(
    () => confirmTrashItems.reduce((sum, item) => sum + item.size_bytes, 0),
    [confirmTrashItems]
  );

  const executeTrash = useCallback(async () => {
    if (!confirmTrashPaths || confirmTrashPaths.length === 0 || !data) return;
    setTrashing(true);
    try {
      const result = await invoke<TrashResult>("move_paths_to_trash", {
        paths: confirmTrashPaths,
      });
      if (result.moved_paths.length > 0) {
        const msg =
          locale === "en"
            ? `Moved ${result.moved_paths.length} item(s) to Trash (${formatBytes(result.freed_bytes)})`
            : `已将 ${result.moved_paths.length} 项移入废纸篓（释放 ${formatBytes(result.freed_bytes)}）`;
        showNotice(result.failed.length > 0 ? "warn" : "ok", msg);
      } else if (result.failed.length > 0) {
        showNotice("warn", `${t("移入废纸篓失败")}: ${result.failed[0].error}`);
      }
      setSelectedPaths(new Set());
      setConfirmTrashPaths(null);
      const refreshed = await invoke<DiskChildrenResponse>("get_disk_analyzer_children", {
        path: data.current_path,
      });
      setData(refreshed);
    } catch (err) {
      showNotice("warn", String(err));
    } finally {
      setTrashing(false);
    }
  }, [confirmTrashPaths, data, locale, showNotice, t]);

  const filteredEntries = useMemo(() => {
    if (!data) return [];
    const q = search.trim().toLowerCase();
    const list = q
      ? data.entries.filter((e) => e.name.toLowerCase().includes(q))
      : [...data.entries];
    list.sort((a, b) => {
      if (sortBy === "name") return a.name.localeCompare(b.name);
      if (sortBy === "files") return b.file_count - a.file_count || b.size_bytes - a.size_bytes;
      return b.size_bytes - a.size_bytes || a.name.localeCompare(b.name);
    });
    return list;
  }, [data, search, sortBy]);

  const selectedSummary = useMemo(() => {
    if (!data || selectedPaths.size === 0) return { count: 0, bytes: 0 };
    let bytes = 0;
    let count = 0;
    for (const e of data.entries) {
      if (selectedPaths.has(e.path)) {
        count += 1;
        bytes += e.size_bytes;
      }
    }
    return { count, bytes };
  }, [data, selectedPaths]);

  const stackSegments = useMemo(() => {
    if (!data || data.current_size_bytes <= 0) return [];
    const top = data.entries.slice(0, 6).filter((e) => e.size_bytes > 0);
    const used = top.reduce((s, e) => s + e.size_bytes, 0);
    const segs = top.map((e, i) => ({
      id: e.path,
      label: e.name,
      bytes: e.size_bytes,
      percent: (e.size_bytes / data.current_size_bytes) * 100,
      color: STACK_COLORS[i % STACK_COLORS.length],
      isDir: e.is_dir,
    }));
    const other = data.current_size_bytes - used;
    if (other > 0) {
      segs.push({
        id: "__other__",
        label: t("其他"),
        bytes: other,
        percent: (other / data.current_size_bytes) * 100,
        color: "var(--mac-track)",
        isDir: false,
      });
    }
    return segs;
  }, [data, t]);

  const breadcrumbs = useMemo(() => {
    if (!data) return [];
    return buildBreadcrumbs(data.summary.root_path, data.current_path);
  }, [data]);

  const volumeUsedPercent = useMemo(() => {
    if (!data || data.summary.volume_total_bytes <= 0) return 0;
    const used = data.summary.volume_total_bytes - data.summary.volume_available_bytes;
    return Math.min(100, Math.max(0, (used / data.summary.volume_total_bytes) * 100));
  }, [data]);

  return (
    <div className="space-y-4 pb-6">
      {/* Top scope & action toolbar */}
      <div className="mac-card p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex flex-wrap items-center gap-1.5">
            {presets.map((p) => {
              const active = selectedRoot === p.path;
              return (
                <button
                  key={p.id}
                  onClick={() => void openOrScanRoot(p.path)}
                  disabled={scanning && active}
                  className={`px-2.5 py-1 rounded-lg text-[12px] font-medium transition cursor-pointer ${
                    active
                      ? "bg-[var(--mac-accent)] text-white shadow-xs"
                      : "bg-[var(--mac-grouped)] text-[var(--mac-text-secondary)] hover:text-[var(--mac-text)] hover:bg-[var(--mac-hover)]"
                  }`}
                >
                  {locale === "en" ? p.label_en : p.label_zh}
                </button>
              );
            })}
            <button
              onClick={() => void handlePickFolder()}
              className="mac-btn-secondary"
            >
              <FolderSearch className="w-3.5 h-3.5" />
              <span>{t("选择文件夹…")}</span>
            </button>
          </div>

          <div className="flex items-center gap-2">
            {scanning ? (
              <button onClick={() => void handleCancel()} className="mac-btn-secondary">
                <Square className="w-3.5 h-3.5" />
                <span>{t("停止扫描")}</span>
              </button>
            ) : (
              <button
                onClick={() => selectedRoot && void runScan(selectedRoot, true)}
                disabled={!selectedRoot}
                className="mac-btn-primary"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>{t("重新扫描")}</span>
              </button>
            )}
          </div>
        </div>

        {/* Live scanning bar */}
        {scanning && (
          <div className="mac-subcard px-3 py-2.5 space-y-1.5">
            <div className="flex items-center justify-between gap-3 text-[12px]">
              <div className="flex items-center gap-2 text-[var(--mac-text)] font-medium min-w-0">
                <RefreshCw className="w-3.5 h-3.5 animate-spin text-[var(--mac-accent)] shrink-0" />
                <span className="shrink-0 whitespace-nowrap">{t("正在扫描磁盘…")}</span>
                <span className="text-[var(--mac-text-tertiary)] font-normal truncate min-w-0">
                  {progress?.current_path || selectedRoot || ""}
                </span>
              </div>
              {progress && (
                <div className="shrink-0 whitespace-nowrap tabular-nums text-[var(--mac-text-secondary)]">
                  {formatBytes(progress.scanned_bytes)} · {progress.scanned_files.toLocaleString()} {t("个文件")}
                </div>
              )}
            </div>
            <div className="h-1 rounded-full overflow-hidden bg-[var(--mac-track)]">
              <div className="mac-indeterminate-bar" />
            </div>
          </div>
        )}

        {error && (
          <div className="flex items-center gap-2 px-3 py-2 rounded-lg text-[12px] bg-[var(--mac-red-soft)] text-[var(--mac-red)]">
            <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate">{error}</span>
          </div>
        )}

        {notice && (
          <div
            className={`flex items-center justify-between gap-2 px-3 py-2 rounded-lg text-[12px] ${
              notice.kind === "ok"
                ? "bg-[var(--mac-green-soft)] text-[var(--mac-green)]"
                : "bg-[var(--mac-orange-soft)] text-[var(--mac-orange)]"
            }`}
          >
            <span>{notice.text}</span>
            <button onClick={() => setNotice(null)} className="cursor-pointer opacity-75 hover:opacity-100">
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}
      </div>

      {/* Summary metrics */}
      {data && (
        <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
          <div className="mac-card p-3.5">
            <div className="text-[11px] font-medium text-[var(--mac-text-tertiary)]">
              {t("已扫描占用")}
            </div>
            <div className="mt-1 text-[20px] font-semibold tracking-tight tabular-nums text-[var(--mac-text)]">
              {formatBytes(data.summary.total_bytes)}
            </div>
            <div className="mt-0.5 text-[11px] text-[var(--mac-text-secondary)] truncate" title={data.summary.root_path}>
              {data.summary.root_path}
            </div>
          </div>

          <div className="mac-card p-3.5">
            <div className="text-[11px] font-medium text-[var(--mac-text-tertiary)]">
              {t("文件与文件夹")}
            </div>
            <div className="mt-1 text-[20px] font-semibold tracking-tight tabular-nums text-[var(--mac-text)]">
              {data.summary.file_count.toLocaleString()}
            </div>
            <div className="mt-0.5 text-[11px] text-[var(--mac-text-secondary)] tabular-nums">
              {data.summary.dir_count.toLocaleString()} {t("个文件夹")} · {(data.summary.duration_ms / 1000).toFixed(2)}s
            </div>
          </div>

          <div className="mac-card p-3.5">
            <div className="flex items-center gap-1.5 text-[11px] font-medium text-[var(--mac-text-tertiary)]">
              <HardDrive className="w-3.5 h-3.5" />
              <span>{t("所在磁盘容量")}</span>
            </div>
            <div className="mt-1 text-[14px] font-semibold tabular-nums text-[var(--mac-text)]">
              {formatBytes(data.summary.volume_total_bytes - data.summary.volume_available_bytes)}
              <span className="text-[11px] font-normal text-[var(--mac-text-tertiary)]">
                {" "}/ {formatBytes(data.summary.volume_total_bytes)}
              </span>
            </div>
            <div className="mt-2 h-1.5 rounded-full overflow-hidden bg-[var(--mac-track)]">
              <div
                className="h-full rounded-full transition-all"
                style={{
                  width: `${volumeUsedPercent}%`,
                  background: volumeUsedPercent > 88 ? "var(--mac-red-bar)" : volumeUsedPercent > 75 ? "var(--mac-orange-bar)" : "var(--mac-accent)",
                }}
              />
            </div>
            <div className="mt-1 text-[11px] text-[var(--mac-text-secondary)] tabular-nums">
              {t("可用")} {formatBytes(data.summary.volume_available_bytes)}
            </div>
          </div>

          <div className="mac-card p-3.5">
            <div className="flex items-center gap-1.5 text-[11px] font-medium text-[var(--mac-text-tertiary)]">
              <ShieldCheck className="w-3.5 h-3.5" />
              <span>{t("安全保护")}</span>
            </div>
            <div className="mt-1 text-[13px] font-medium text-[var(--mac-text)]">
              {t("仅支持移入废纸篓")}
            </div>
            <div className="mt-1 text-[11px] text-[var(--mac-text-secondary)] tabular-nums">
              {data.summary.skipped_count > 0
                ? `${t("已跳过受保护或无权限项")}: ${data.summary.skipped_count}`
                : t("已忽略符号链接与跨卷挂载")}
            </div>
          </div>
        </div>
      )}

      {/* Main directory explorer card */}
      {data && (
        <div
          className={`mac-card overflow-hidden transition-opacity ${
            scanning ? "opacity-55 pointer-events-none" : ""
          }`}
        >
          {/* Breadcrumbs, filter, sort */}
          <div className="px-4 py-3 border-b border-[var(--mac-divider)] flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex items-center gap-1.5 min-w-0 flex-1">
              <button
                onClick={() => data.parent_path && void handleOpenDir(data.parent_path)}
                disabled={!data.parent_path}
                className="mac-btn-secondary px-2 py-1 shrink-0"
                title={t("返回上级")}
              >
                <ArrowUp className="w-3.5 h-3.5" />
              </button>
              <div className="flex items-center gap-0.5 text-[12px] overflow-x-auto whitespace-nowrap min-w-0">
                {breadcrumbs.map((crumb, idx) => {
                  const isLast = idx === breadcrumbs.length - 1;
                  return (
                    <React.Fragment key={crumb.path}>
                      {idx > 0 && (
                        <ChevronRight className="w-3.5 h-3.5 text-[var(--mac-text-tertiary)] shrink-0" />
                      )}
                      <button
                        onClick={() => !isLast && void handleOpenDir(crumb.path)}
                        disabled={isLast}
                        className={`px-1.5 py-0.5 rounded-md transition ${
                          isLast
                            ? "font-semibold text-[var(--mac-text)] cursor-default"
                            : "text-[var(--mac-text-secondary)] hover:text-[var(--mac-text)] hover:bg-[var(--mac-hover)] cursor-pointer"
                        }`}
                      >
                        {crumb.label}
                      </button>
                    </React.Fragment>
                  );
                })}
              </div>
              <span className="ml-2 text-[11px] font-medium tabular-nums text-[var(--mac-text-tertiary)] shrink-0">
                {formatBytes(data.current_size_bytes)}
              </span>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <div className="relative">
                <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--mac-text-tertiary)] pointer-events-none" />
                <input
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder={t("筛选名称…")}
                  className="mac-input pl-7 pr-2.5 py-1 w-36"
                />
              </div>
              <div className="mac-segmented">
                {(
                  [
                    ["size", t("大小")],
                    ["name", t("名称")],
                    ["files", t("文件数")],
                  ] as Array<[SortKey, string]>
                ).map(([key, label]) => (
                  <button
                    key={key}
                    onClick={() => setSortBy(key)}
                    className={`mac-segment-btn ${sortBy === key ? "mac-segment-btn-active" : ""}`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Stacked visual proportion bar */}
          {stackSegments.length > 0 && (
            <div className="px-4 py-2.5 border-b border-[var(--mac-divider)] space-y-2">
              <div className="h-3 rounded-md overflow-hidden flex gap-0.5 bg-[var(--mac-grouped)]">
                {stackSegments.map((seg) => (
                  <button
                    key={seg.id}
                    type="button"
                    onMouseEnter={() => setHoveredSegment(seg.id)}
                    onMouseLeave={() => setHoveredSegment(null)}
                    onClick={() => seg.isDir && seg.id !== "__other__" && void handleOpenDir(seg.id)}
                    style={{
                      width: `${Math.max(seg.percent, 0.8)}%`,
                      background: seg.color,
                      opacity: hoveredSegment && hoveredSegment !== seg.id ? 0.35 : 1,
                    }}
                    className={`h-full transition-opacity ${seg.isDir ? "cursor-pointer" : "cursor-default"}`}
                    title={`${seg.label}: ${formatBytes(seg.bytes)} (${seg.percent.toFixed(1)}%)`}
                  />
                ))}
              </div>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-[var(--mac-text-secondary)]">
                {stackSegments.map((seg) => (
                  <div
                    key={seg.id}
                    className="flex items-center gap-1.5"
                    onMouseEnter={() => setHoveredSegment(seg.id)}
                    onMouseLeave={() => setHoveredSegment(null)}
                  >
                    <span
                      className="w-2 h-2 rounded-xs shrink-0"
                      style={{ background: seg.color }}
                    />
                    <span className="max-w-[140px] truncate">{seg.label}</span>
                    <span className="tabular-nums text-[var(--mac-text-tertiary)]">
                      {seg.percent.toFixed(1)}%
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Selection batch action bar */}
          {selectedSummary.count > 0 && (
            <div className="px-4 py-2 border-b border-[var(--mac-divider)] bg-[var(--mac-accent-soft)] flex items-center justify-between gap-3">
              <div className="text-[12px] font-medium text-[var(--mac-text)] tabular-nums">
                {locale === "en"
                  ? `${selectedSummary.count} selected · ${formatBytes(selectedSummary.bytes)}`
                  : `已选择 ${selectedSummary.count} 项 · 合计 ${formatBytes(selectedSummary.bytes)}`}
              </div>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => setSelectedPaths(new Set())}
                  className="mac-btn-secondary py-1"
                >
                  {t("取消选择")}
                </button>
                <button
                  onClick={() => setConfirmTrashPaths(Array.from(selectedPaths))}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[12px] font-medium bg-[var(--mac-red-bar)] text-white cursor-pointer hover:opacity-90 transition"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>{t("移入废纸篓")}</span>
                </button>
              </div>
            </div>
          )}

          {/* Entries table */}
          {filteredEntries.length === 0 ? (
            <div className="py-12 text-center text-[13px] text-[var(--mac-text-tertiary)]">
              {t("当前目录没有匹配项")}
            </div>
          ) : (
            <div className="divide-y divide-[var(--mac-divider)]">
              {filteredEntries.map((entry) => {
                const percent =
                  data.current_size_bytes > 0
                    ? (entry.size_bytes / data.current_size_bytes) * 100
                    : 0;
                const checked = selectedPaths.has(entry.path);
                const highlighted = hoveredSegment === entry.path;

                return (
                  <div
                    key={entry.path}
                    className={`group flex items-center gap-3 px-4 py-2 transition ${
                      highlighted || checked
                        ? "bg-[var(--mac-accent-soft)]"
                        : "hover:bg-[var(--mac-hover)]"
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={entry.is_protected}
                      onChange={() => toggleSelect(entry)}
                      title={entry.is_protected ? t("受保护路径") : undefined}
                      className="w-3.5 h-3.5 rounded accent-[var(--mac-accent)] shrink-0 disabled:opacity-30 cursor-pointer disabled:cursor-not-allowed"
                    />

                    {/* Name & drill-down click */}
                    <button
                      type="button"
                      onClick={() => entry.is_dir && void handleOpenDir(entry.path)}
                      className={`flex items-center gap-2 min-w-0 flex-1 text-left ${
                        entry.is_dir ? "cursor-pointer" : "cursor-default"
                      }`}
                    >
                      {entry.is_dir ? (
                        <Folder className="w-4 h-4 text-[var(--mac-accent)] shrink-0" />
                      ) : (
                        <File className="w-4 h-4 text-[var(--mac-text-tertiary)] shrink-0" />
                      )}
                      <span className="text-[13px] font-medium text-[var(--mac-text)] truncate">
                        {entry.name}
                      </span>
                      {entry.dev_tag && (
                        <span className="shrink-0 px-1.5 py-0.5 rounded text-[10px] font-medium bg-[var(--mac-orange-soft)] text-[var(--mac-orange)]">
                          {entry.dev_tag}
                        </span>
                      )}
                      {entry.is_protected && (
                        <span className="shrink-0 px-1.5 py-0.5 rounded text-[10px] font-medium bg-[var(--mac-grouped)] text-[var(--mac-text-tertiary)]">
                          {t("受保护")}
                        </span>
                      )}
                    </button>

                    {/* File count */}
                    <div className="hidden sm:block w-20 text-right text-[11px] tabular-nums text-[var(--mac-text-tertiary)] shrink-0">
                      {entry.is_dir ? `${entry.file_count.toLocaleString()} ${t("项")}` : "-"}
                    </div>

                    {/* Relative proportion bar */}
                    <div className="hidden md:flex items-center gap-2 w-32 shrink-0">
                      <div className="flex-1 h-1.5 rounded-full overflow-hidden bg-[var(--mac-track)]">
                        <div
                          className="h-full rounded-full"
                          style={{
                            width: `${Math.min(100, Math.max(percent, entry.size_bytes > 0 ? 2 : 0))}%`,
                            background: entry.dev_tag ? "var(--mac-orange-bar)" : "var(--mac-accent)",
                          }}
                        />
                      </div>
                      <span className="w-10 text-right text-[11px] tabular-nums text-[var(--mac-text-tertiary)]">
                        {percent.toFixed(1)}%
                      </span>
                    </div>

                    {/* Size */}
                    <div className="w-20 text-right text-[12px] font-semibold tabular-nums text-[var(--mac-text)] shrink-0">
                      {formatBytes(entry.size_bytes)}
                    </div>

                    {/* Quick row actions */}
                    <div className="flex items-center gap-0.5 shrink-0 opacity-75 group-hover:opacity-100 transition">
                      <button
                        type="button"
                        onClick={() => void handleReveal(entry.path)}
                        title={t("在 Finder 中显示")}
                        className="p-1.5 rounded-md hover:bg-[var(--mac-hover)] text-[var(--mac-text-secondary)] hover:text-[var(--mac-text)] cursor-pointer"
                      >
                        <FolderOpen className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleCopyPath(entry.path)}
                        title={t("复制路径")}
                        className="p-1.5 rounded-md hover:bg-[var(--mac-hover)] text-[var(--mac-text-secondary)] hover:text-[var(--mac-text)] cursor-pointer"
                      >
                        {copiedPath === entry.path ? (
                          <Check className="w-3.5 h-3.5 text-[var(--mac-green)]" />
                        ) : (
                          <Copy className="w-3.5 h-3.5" />
                        )}
                      </button>
                      <button
                        type="button"
                        disabled={entry.is_protected}
                        onClick={() => setConfirmTrashPaths([entry.path])}
                        title={entry.is_protected ? t("受保护路径") : t("移入废纸篓")}
                        className="p-1.5 rounded-md hover:bg-[var(--mac-red-soft)] text-[var(--mac-text-secondary)] hover:text-[var(--mac-red)] disabled:opacity-25 cursor-pointer disabled:cursor-not-allowed"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Trash confirmation modal */}
      {confirmTrashPaths && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/35 backdrop-blur-xs p-4">
          <div className="mac-card w-full max-w-md p-5 space-y-4">
            <div className="flex items-start gap-3">
              <div className="p-2 rounded-lg bg-[var(--mac-red-soft)] text-[var(--mac-red)] shrink-0">
                <Trash2 className="w-4 h-4" />
              </div>
              <div className="min-w-0">
                <h3 className="text-[14px] font-semibold text-[var(--mac-text)]">
                  {t("确认移入废纸篓")}
                </h3>
                <p className="mt-1 text-[12px] text-[var(--mac-text-secondary)]">
                  {locale === "en"
                    ? `Selected ${confirmTrashItems.length} item(s) (${formatBytes(confirmTrashTotalBytes)}). You can restore them from Finder Trash if needed.`
                    : `已选 ${confirmTrashItems.length} 项，预计释放 ${formatBytes(confirmTrashTotalBytes)}。文件会先移入废纸篓，需要时可在 Finder 中恢复。`}
                </p>
              </div>
            </div>

            <div className="mac-subcard max-h-40 overflow-y-auto divide-y divide-[var(--mac-divider)] px-3 py-1">
              {confirmTrashItems.map((item) => (
                <div key={item.path} className="flex items-center justify-between gap-3 py-1.5 text-[12px]">
                  <span className="truncate text-[var(--mac-text)]" title={item.path}>
                    {item.name}
                  </span>
                  <span className="shrink-0 tabular-nums text-[var(--mac-text-tertiary)]">
                    {formatBytes(item.size_bytes)}
                  </span>
                </div>
              ))}
            </div>

            <div className="flex items-center justify-end gap-2">
              <button
                onClick={() => setConfirmTrashPaths(null)}
                disabled={trashing}
                className="mac-btn-secondary"
              >
                {t("取消")}
              </button>
              <button
                onClick={() => void executeTrash()}
                disabled={trashing}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[12px] font-medium bg-[var(--mac-red-bar)] text-white hover:opacity-90 disabled:opacity-50 cursor-pointer transition"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>{trashing ? t("正在移入…") : t("移入废纸篓")}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
