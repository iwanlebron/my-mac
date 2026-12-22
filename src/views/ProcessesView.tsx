import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  Activity,
  AlertTriangle,
  AppWindow,
  ArrowDown,
  ArrowUp,
  Check,
  ChevronRight,
  Copy,
  Cpu,
  HardDrive,
  Layers,
  ListTree,
  MemoryStick,
  Pause,
  Play,
  RefreshCw,
  Search,
  Shield,
  Wifi,
  X,
  XCircle,
} from "lucide-react";
import { useI18n } from "../i18n";
import { ProcessItem, ProcessesSnapshot, TerminateGroupResult } from "../types";
import { formatBytes, formatSpeed, formatUptime } from "../utils/format";
import {
  compareProcessMetrics,
  groupProcessesByApp,
  ProcessGroup,
  ProcessScopeFilter,
  ProcessSortKey,
} from "../utils/processGroups";

type ViewMode = "grouped" | "flat";
type ConfirmTarget =
  | { kind: "process"; process: ProcessItem }
  | { kind: "group"; group: ProcessGroup };

const VIEW_MODE_STORAGE_KEY = "mymacpulse.processes.viewMode";
const MAX_RENDERED_ROWS = 120;

function readInitialViewMode(): ViewMode {
  try {
    const saved = window.localStorage.getItem(VIEW_MODE_STORAGE_KEY);
    if (saved === "flat" || saved === "grouped") return saved;
  } catch {
    // ignore storage errors
  }
  return "grouped";
}

export const ProcessesView: React.FC = () => {
  const { t, locale } = useI18n();

  const [snapshot, setSnapshot] = useState<ProcessesSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<{ kind: "load" | "kill" | "partial"; detail: string } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [viewMode, setViewMode] = useState<ViewMode>(readInitialViewMode);
  const [sortBy, setSortBy] = useState<ProcessSortKey>("cpu");
  const [sortAsc, setSortAsc] = useState(false);
  const [scope, setScope] = useState<ProcessScopeFilter>("all");
  const [query, setQuery] = useState("");
  const [paused, setPaused] = useState(false);

  const [expandedPid, setExpandedPid] = useState<number | null>(null);
  const [expandedGroupId, setExpandedGroupId] = useState<string | null>(null);
  const [expandedSubPid, setExpandedSubPid] = useState<number | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [confirmTarget, setConfirmTarget] = useState<ConfirmTarget | null>(null);
  const [terminating, setTerminating] = useState(false);

  const inFlightRef = useRef(false);
  const pausedRef = useRef(paused);
  pausedRef.current = paused;

  const handleViewModeChange = (mode: ViewMode) => {
    setViewMode(mode);
    setExpandedPid(null);
    setExpandedGroupId(null);
    setExpandedSubPid(null);
    try {
      window.localStorage.setItem(VIEW_MODE_STORAGE_KEY, mode);
    } catch {
      // ignore storage errors
    }
  };

  const fetchSnapshot = useCallback(async (manual = false) => {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    if (manual) setRefreshing(true);
    try {
      const data = await invoke<ProcessesSnapshot>("get_processes_snapshot");
      setSnapshot(data);
      setError((cur) => (cur?.kind === "load" ? null : cur));
    } catch (e) {
      setError({ kind: "load", detail: String(e) });
    } finally {
      inFlightRef.current = false;
      setLoading(false);
      if (manual) setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    let followupTimer: ReturnType<typeof setTimeout> | null = null;

    const runInitial = async () => {
      await fetchSnapshot();
      // Quickly take a second sample so live disk/network delta rates populate right away
      if (active) {
        followupTimer = setTimeout(() => {
          if (active && !pausedRef.current) fetchSnapshot();
        }, 700);
      }
    };
    runInitial();

    return () => {
      active = false;
      if (followupTimer) clearTimeout(followupTimer);
    };
  }, [fetchSnapshot]);

  useEffect(() => {
    if (paused) return;
    const id = setInterval(() => {
      fetchSnapshot();
    }, 2000);
    return () => clearInterval(id);
  }, [paused, fetchSnapshot]);

  useEffect(() => {
    if (!notice) return;
    const id = setTimeout(() => setNotice(null), 3200);
    return () => clearTimeout(id);
  }, [notice]);

  const handleColumnSort = (key: ProcessSortKey) => {
    if (sortBy === key) {
      setSortAsc((prev) => !prev);
    } else {
      setSortBy(key);
      setSortAsc(false);
    }
  };

  const handleCopyText = async (key: string, text: string) => {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey((cur) => (cur === key ? null : cur)), 1500);
    } catch {
      // ignore clipboard errors
    }
  };

  const handleTerminateTarget = async (target: ConfirmTarget, force: boolean) => {
    if (terminating) return;
    setTerminating(true);
    setError(null);
    try {
      if (target.kind === "process") {
        const proc = target.process;
        await invoke("terminate_process", { pid: proc.pid, force });
        setConfirmTarget(null);
        setExpandedPid((cur) => (cur === proc.pid ? null : cur));
        setExpandedSubPid((cur) => (cur === proc.pid ? null : cur));
        setNotice(`${t("已向进程发送退出信号")}: ${proc.name} (#${proc.pid})`);
      } else {
        const group = target.group;
        const terminable = group.processes.filter((p) => !p.is_protected);
        // Signal the primary process first so macOS apps can clean up child helpers gracefully.
        const orderedPids = [
          ...terminable.filter((p) => p.pid === group.primary_pid).map((p) => p.pid),
          ...terminable.filter((p) => p.pid !== group.primary_pid).map((p) => p.pid),
        ];
        const res = await invoke<TerminateGroupResult>("terminate_process_group", {
          pids: orderedPids,
          force,
        });
        setConfirmTarget(null);
        if (res.failed_count === 0) {
          setExpandedGroupId((cur) => (cur === group.id ? null : cur));
        }
        const affected = res.terminated + res.already_exited;
        const skippedCount = res.skipped_protected + (group.process_count - terminable.length);
        const suffix =
          skippedCount > 0 ? ` (${skippedCount} ${t("已跳过受保护进程")})` : "";
        setNotice(`${t("已向应用进程发送退出信号")}: ${group.name} (${affected})${suffix}`);
        if (res.failed_count > 0 && res.first_error) {
          setError({
            kind: "partial",
            detail: `${res.failed_count} · ${res.first_error}`,
          });
        }
      }
      setTimeout(() => fetchSnapshot(true), 350);
    } catch (e) {
      setError({ kind: "kill", detail: String(e) });
    } finally {
      setTerminating(false);
    }
  };

  // Unfiltered groups for consistent top summary cards in grouped view.
  const allAppGroups = useMemo(() => {
    if (!snapshot) return [];
    return groupProcessesByApp(snapshot.processes, {
      scope: "all",
      query: "",
      sortBy: "cpu",
      sortAsc: false,
    });
  }, [snapshot]);

  const summary = useMemo(() => {
    if (!snapshot || snapshot.processes.length === 0) return null;
    let totalDiskBps = 0;
    let totalNetBps = 0;
    for (const p of snapshot.processes) {
      totalDiskBps += p.disk_read_bps + p.disk_write_bps;
      totalNetBps += p.net_rx_bps + p.net_tx_bps;
    }

    if (viewMode === "grouped" && allAppGroups.length > 0) {
      let topCpuGroup = allAppGroups[0];
      let topMemGroup = allAppGroups[0];
      for (const g of allAppGroups) {
        if (g.cpu_usage > topCpuGroup.cpu_usage) topCpuGroup = g;
        if (g.memory_bytes > topMemGroup.memory_bytes) topMemGroup = g;
      }
      return {
        topCpuValue: topCpuGroup.cpu_usage,
        topCpuLabel:
          topCpuGroup.process_count > 1
            ? `${topCpuGroup.name} (${topCpuGroup.process_count})`
            : topCpuGroup.name,
        topMemValue: topMemGroup.memory_bytes,
        topMemLabel:
          topMemGroup.process_count > 1
            ? `${topMemGroup.name} (${topMemGroup.process_count})`
            : topMemGroup.name,
        totalDiskBps,
        totalNetBps,
        groupCount: allAppGroups.length,
      };
    }

    let topCpu = snapshot.processes[0];
    let topMem = snapshot.processes[0];
    for (const p of snapshot.processes) {
      if (p.cpu_usage > topCpu.cpu_usage) topCpu = p;
      if (p.memory_bytes > topMem.memory_bytes) topMem = p;
    }
    return {
      topCpuValue: topCpu.cpu_usage,
      topCpuLabel: topCpu.name,
      topMemValue: topMem.memory_bytes,
      topMemLabel: topMem.name,
      totalDiskBps,
      totalNetBps,
      groupCount: allAppGroups.length,
    };
  }, [snapshot, viewMode, allAppGroups]);

  const filteredProcesses = useMemo(() => {
    if (!snapshot || viewMode !== "flat") return [];
    const needle = query.trim().toLowerCase();
    const list = snapshot.processes.filter((p) => {
      if (scope === "user" && p.is_system) return false;
      if (!needle) return true;
      return (
        p.name.toLowerCase().includes(needle) ||
        String(p.pid).includes(needle) ||
        p.cmd.toLowerCase().includes(needle) ||
        p.exe_path.toLowerCase().includes(needle)
      );
    });

    list.sort((a, b) => compareProcessMetrics(a, b, sortBy, sortAsc));
    return list;
  }, [snapshot, viewMode, scope, query, sortBy, sortAsc]);

  const filteredGroups = useMemo(() => {
    if (!snapshot || viewMode !== "grouped") return [];
    return groupProcessesByApp(snapshot.processes, {
      scope,
      query,
      sortBy,
      sortAsc,
    });
  }, [snapshot, viewMode, scope, query, sortBy, sortAsc]);

  const visibleProcesses = useMemo(
    () => filteredProcesses.slice(0, MAX_RENDERED_ROWS),
    [filteredProcesses],
  );

  const visibleGroups = useMemo(
    () => filteredGroups.slice(0, MAX_RENDERED_ROWS),
    [filteredGroups],
  );

  const groupedTotalProcesses = useMemo(
    () => filteredGroups.reduce((acc, g) => acc + g.process_count, 0),
    [filteredGroups],
  );

  const sortOptions: Array<{ id: ProcessSortKey; label: string; icon: React.ReactNode }> = [
    { id: "cpu", label: "CPU", icon: <Cpu className="w-3.5 h-3.5" /> },
    { id: "memory", label: t("内存"), icon: <MemoryStick className="w-3.5 h-3.5" /> },
    { id: "disk", label: t("磁盘 I/O"), icon: <HardDrive className="w-3.5 h-3.5" /> },
    { id: "network", label: t("网络"), icon: <Wifi className="w-3.5 h-3.5" /> },
  ];

  const renderSortArrow = (key: ProcessSortKey) => {
    if (sortBy !== key) return null;
    return sortAsc ? (
      <ArrowUp className="w-3 h-3 inline ml-0.5 text-[var(--mac-accent)]" />
    ) : (
      <ArrowDown className="w-3 h-3 inline ml-0.5 text-[var(--mac-accent)]" />
    );
  };

  const renderProcessInspector = (proc: ProcessItem, nested = false) => {
    const copyId = `proc:${proc.pid}`;
    return (
      <div
        className={`${
          nested
            ? "px-4 pb-2.5 pt-1 bg-[var(--mac-canvas)]/60 border-t border-[var(--mac-divider)]"
            : "px-4 pb-3 pt-1 bg-[var(--mac-grouped)]/40 border-t border-[var(--mac-divider)]"
        }`}
      >
        <div className="mac-subcard p-3 space-y-2.5 text-[11.5px]">
          <div className="grid grid-cols-4 gap-3">
            <div>
              <div className="text-[10px] text-[var(--mac-text-tertiary)]">{t("父进程 PID")}</div>
              <div className="mt-0.5 font-medium tabular-nums">
                {proc.parent_pid != null ? `#${proc.parent_pid}` : "—"}
              </div>
            </div>
            <div>
              <div className="text-[10px] text-[var(--mac-text-tertiary)]">{t("运行时长")}</div>
              <div className="mt-0.5 font-medium tabular-nums">
                {formatUptime(proc.run_time_secs, locale)}
              </div>
            </div>
            <div>
              <div className="text-[10px] text-[var(--mac-text-tertiary)]">{t("累计磁盘读写")}</div>
              <div className="mt-0.5 font-medium tabular-nums">
                {t("读")} {formatBytes(proc.total_disk_read_bytes)} · {t("写")}{" "}
                {formatBytes(proc.total_disk_write_bytes)}
              </div>
            </div>
            <div>
              <div className="text-[10px] text-[var(--mac-text-tertiary)]">{t("累计网络流量")}</div>
              <div className="mt-0.5 font-medium tabular-nums">
                ↓ {formatBytes(proc.total_net_rx_bytes)} · ↑ {formatBytes(proc.total_net_tx_bytes)}
              </div>
            </div>
          </div>

          {proc.exe_path && (
            <div>
              <div className="text-[10px] text-[var(--mac-text-tertiary)]">{t("可执行路径")}</div>
              <div className="mt-0.5 font-mono text-[11px] text-[var(--mac-text-secondary)] break-all select-text">
                {proc.exe_path}
              </div>
            </div>
          )}

          {proc.cmd && (
            <div>
              <div className="text-[10px] text-[var(--mac-text-tertiary)]">{t("启动命令")}</div>
              <div className="mt-0.5 font-mono text-[11px] text-[var(--mac-text-secondary)] break-all select-text max-h-20 overflow-y-auto">
                {proc.cmd}
              </div>
            </div>
          )}

          <div className="pt-1.5 border-t border-[var(--mac-divider)] flex items-center justify-between gap-2">
            <button
              onClick={() => handleCopyText(copyId, proc.exe_path || proc.cmd || proc.name)}
              className="mac-btn-secondary text-[11px] py-1 px-2.5"
            >
              {copiedKey === copyId ? (
                <>
                  <Check className="w-3 h-3 text-[var(--mac-green)]" />
                  <span>{t("已复制")}</span>
                </>
              ) : (
                <>
                  <Copy className="w-3 h-3" />
                  <span>{t("复制路径")}</span>
                </>
              )}
            </button>

            {!proc.is_protected && (
              <div className="flex items-center gap-2">
                <button
                  onClick={() => setConfirmTarget({ kind: "process", process: proc })}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[11px] font-medium bg-[var(--mac-red-soft)] text-[var(--mac-red)] hover:opacity-90 transition cursor-pointer"
                >
                  <XCircle className="w-3.5 h-3.5" />
                  <span>{t("结束")}</span>
                </button>
              </div>
            )}
          </div>
        </div>
      </div>
    );
  };

  if (loading && !snapshot) {
    return (
      <div className="flex items-center justify-center h-64 text-[var(--mac-text-secondary)] text-[13px] gap-2">
        <RefreshCw className="w-4 h-4 animate-spin" />
        <span>{t("正在扫描系统进程...")}</span>
      </div>
    );
  }

  const totalMem = snapshot?.total_memory_bytes || 1;
  const maxCpuBar = (snapshot?.cpu_core_count || 1) * 100;

  return (
    <div className="space-y-4 pb-6">
      {/* Top Summary Strip */}
      {snapshot && summary && (
        <div className="grid grid-cols-4 gap-3">
          <div className="mac-card p-3.5">
            <div className="flex items-center gap-1.5 text-[11px] text-[var(--mac-text-secondary)]">
              <ListTree className="w-3.5 h-3.5 text-[var(--mac-accent)]" />
              <span>{t("活跃进程数")}</span>
            </div>
            <div className="mt-1 text-xl font-semibold tabular-nums text-[var(--mac-text)]">
              {snapshot.total_count}
            </div>
            <div className="mt-0.5 text-[11px] text-[var(--mac-text-tertiary)] tabular-nums truncate">
              {viewMode === "grouped"
                ? `${summary.groupCount} ${t("个应用")} · ${t("用户")} ${snapshot.user_count} · ${t("系统")} ${snapshot.system_count}`
                : `${t("用户")} ${snapshot.user_count} · ${t("系统")} ${snapshot.system_count}`}
            </div>
          </div>

          <div className="mac-card p-3.5">
            <div className="flex items-center gap-1.5 text-[11px] text-[var(--mac-text-secondary)]">
              <Cpu className="w-3.5 h-3.5 text-[var(--mac-green)]" />
              <span>{t("CPU 最高占用")}</span>
            </div>
            <div className="mt-1 text-xl font-semibold tabular-nums text-[var(--mac-green)]">
              {summary.topCpuValue.toFixed(1)}%
            </div>
            <div className="mt-0.5 text-[11px] text-[var(--mac-text-tertiary)] truncate">
              {summary.topCpuLabel}
            </div>
          </div>

          <div className="mac-card p-3.5">
            <div className="flex items-center gap-1.5 text-[11px] text-[var(--mac-text-secondary)]">
              <MemoryStick className="w-3.5 h-3.5 text-[var(--mac-purple)]" />
              <span>{t("内存最高占用")}</span>
            </div>
            <div className="mt-1 text-xl font-semibold tabular-nums text-[var(--mac-purple)]">
              {formatBytes(summary.topMemValue)}
            </div>
            <div className="mt-0.5 text-[11px] text-[var(--mac-text-tertiary)] truncate">
              {summary.topMemLabel}
            </div>
          </div>

          <div className="mac-card p-3.5">
            <div className="flex items-center gap-1.5 text-[11px] text-[var(--mac-text-secondary)]">
              <Activity className="w-3.5 h-3.5 text-[var(--mac-orange)]" />
              <span>{t("实时进程 I/O")}</span>
            </div>
            <div className="mt-1 text-sm font-semibold tabular-nums text-[var(--mac-text)] flex items-center gap-2 pt-0.5">
              <span className="text-[var(--mac-orange)]">
                {t("磁盘")} {formatSpeed(summary.totalDiskBps)}
              </span>
            </div>
            <div className="mt-1 text-[11px] text-[var(--mac-accent)] tabular-nums font-medium">
              {t("网络")} {formatSpeed(summary.totalNetBps)}
            </div>
          </div>
        </div>
      )}

      {/* Alerts / Notices */}
      {error && (
        <div className="mac-card px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs text-[var(--mac-red)] bg-[var(--mac-red-soft)]">
          <span className="flex items-center gap-2 min-w-0">
            <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate">
              {error.kind === "load"
                ? t("获取进程列表失败:")
                : error.kind === "partial"
                ? t("部分进程结束失败:")
                : t("结束进程失败:")}{" "}
              {error.detail}
            </span>
          </span>
          <button
            onClick={() => setError(null)}
            className="text-[var(--mac-text-secondary)] hover:text-[var(--mac-text)] cursor-pointer shrink-0"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {notice && (
        <div className="mac-card px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs text-[var(--mac-green)] bg-[var(--mac-green-soft)]">
          <span className="flex items-center gap-2">
            <Check className="w-3.5 h-3.5 shrink-0" />
            <span>{notice}</span>
          </span>
          <button
            onClick={() => setNotice(null)}
            className="text-[var(--mac-text-secondary)] hover:text-[var(--mac-text)] cursor-pointer shrink-0"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Toolbar: Sort Dimension + View Mode + Scope + Search + Pause/Refresh */}
      <div className="mac-card p-3 flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex items-center gap-2 flex-wrap">
          <div className="mac-segmented">
            {sortOptions.map((opt) => (
              <button
                key={opt.id}
                onClick={() => handleColumnSort(opt.id)}
                className={`mac-segment-btn inline-flex items-center gap-1.5 ${
                  sortBy === opt.id ? "mac-segment-btn-active" : ""
                }`}
              >
                {opt.icon}
                <span>{opt.label}</span>
              </button>
            ))}
          </div>

          <div className="mac-segmented">
            <button
              onClick={() => handleViewModeChange("grouped")}
              className={`mac-segment-btn inline-flex items-center gap-1.5 ${
                viewMode === "grouped" ? "mac-segment-btn-active" : ""
              }`}
            >
              <Layers className="w-3.5 h-3.5" />
              <span>{t("按应用")}</span>
            </button>
            <button
              onClick={() => handleViewModeChange("flat")}
              className={`mac-segment-btn inline-flex items-center gap-1.5 ${
                viewMode === "flat" ? "mac-segment-btn-active" : ""
              }`}
            >
              <ListTree className="w-3.5 h-3.5" />
              <span>{t("按进程")}</span>
            </button>
          </div>

          <div className="mac-segmented">
            <button
              onClick={() => setScope("all")}
              className={`mac-segment-btn ${scope === "all" ? "mac-segment-btn-active" : ""}`}
            >
              {t("全部")}
            </button>
            <button
              onClick={() => setScope("user")}
              className={`mac-segment-btn ${scope === "user" ? "mac-segment-btn-active" : ""}`}
            >
              {t("仅用户进程")}
            </button>
          </div>
        </div>

        <div className="flex items-center gap-2 flex-1 justify-end min-w-[240px]">
          <div className="relative flex-1 max-w-[260px]">
            <Search className="w-3.5 h-3.5 text-[var(--mac-text-tertiary)] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={
                viewMode === "grouped"
                  ? t("搜索应用、进程名、PID 或命令行...")
                  : t("搜索进程名、PID 或命令行...")
              }
              className="mac-input w-full pl-8 pr-7 py-1.5 text-[12px]"
            />
            {query && (
              <button
                onClick={() => setQuery("")}
                className="absolute right-2 top-1/2 -translate-y-1/2 text-[var(--mac-text-tertiary)] hover:text-[var(--mac-text)] cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          <button
            onClick={() => setPaused((v) => !v)}
            className="mac-btn-secondary"
            title={paused ? t("恢复刷新") : t("暂停刷新")}
          >
            {paused ? (
              <Play className="w-3.5 h-3.5 text-[var(--mac-green)]" />
            ) : (
              <Pause className="w-3.5 h-3.5" />
            )}
            <span>{paused ? t("恢复刷新") : t("暂停刷新")}</span>
          </button>

          <button
            onClick={() => fetchSnapshot(true)}
            disabled={refreshing}
            className="mac-btn-secondary"
            title={t("刷新")}
          >
            <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? "animate-spin" : ""}`} />
          </button>
        </div>
      </div>

      {/* Process Table */}
      <div className="mac-card overflow-hidden">
        {/* Table Header */}
        <div className="grid grid-cols-12 gap-2 px-4 py-2.5 border-b border-[var(--mac-divider)] text-[11px] font-semibold text-[var(--mac-text-tertiary)] bg-[var(--mac-grouped)]/60">
          <div className="col-span-4 flex items-center gap-1.5">
            <span>{viewMode === "grouped" ? t("应用 / 进程") : t("进程名称")}</span>
            {paused && (
              <span className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-[var(--mac-orange-soft)] text-[var(--mac-orange)]">
                {t("已暂停实时采样")}
              </span>
            )}
          </div>
          <div className="col-span-1 text-right">
            {viewMode === "grouped" ? t("进程数") : "PID"}
          </div>
          <button
            onClick={() => handleColumnSort("cpu")}
            className="col-span-1 text-right hover:text-[var(--mac-text)] cursor-pointer"
          >
            CPU{renderSortArrow("cpu")}
          </button>
          <button
            onClick={() => handleColumnSort("memory")}
            className="col-span-2 text-right hover:text-[var(--mac-text)] cursor-pointer"
          >
            {t("内存")}
            {renderSortArrow("memory")}
          </button>
          <button
            onClick={() => handleColumnSort("disk")}
            className="col-span-2 text-right hover:text-[var(--mac-text)] cursor-pointer"
          >
            {t("磁盘 I/O")}
            {renderSortArrow("disk")}
          </button>
          <button
            onClick={() => handleColumnSort("network")}
            className="col-span-1 text-right hover:text-[var(--mac-text)] cursor-pointer"
          >
            {t("网络")}
            {renderSortArrow("network")}
          </button>
          <div className="col-span-1 text-right">{t("操作")}</div>
        </div>

        {/* Rows: Grouped by App */}
        {viewMode === "grouped" ? (
          visibleGroups.length === 0 ? (
            <div className="py-12 text-center text-[13px] text-[var(--mac-text-tertiary)]">
              {t("没有匹配的进程")}
            </div>
          ) : (
            <div className="divide-y divide-[var(--mac-divider)]">
              {visibleGroups.map((group) => {
                const expanded = expandedGroupId === group.id;
                const isMulti = group.process_count > 1;
                const singleProc = !isMulti ? group.processes[0] : null;
                const memPct = (group.memory_bytes / totalMem) * 100;
                const diskTotalBps = group.disk_read_bps + group.disk_write_bps;
                const netTotalBps = group.net_rx_bps + group.net_tx_bps;
                const cpuBarPct = Math.min(
                  100,
                  (group.cpu_usage / Math.min(maxCpuBar, 100)) * 100,
                );
                const bundleCopyKey = `bundle:${group.id}`;

                return (
                  <div key={group.id}>
                    <div
                      onClick={() => {
                        setExpandedGroupId(expanded ? null : group.id);
                        setExpandedSubPid(null);
                      }}
                      className={`grid grid-cols-12 gap-2 items-center px-4 py-2 text-[12px] hover:bg-[var(--mac-hover)] transition cursor-pointer ${
                        expanded ? "bg-[var(--mac-hover)]/70" : ""
                      }`}
                    >
                      {/* App / Group Name */}
                      <div className="col-span-4 flex items-center gap-2 min-w-0">
                        <ChevronRight
                          className={`w-3.5 h-3.5 text-[var(--mac-text-tertiary)] shrink-0 transition-transform duration-150 ${
                            expanded ? "rotate-90" : ""
                          }`}
                        />
                        {group.kind === "app" ? (
                          <AppWindow className="w-3.5 h-3.5 text-[var(--mac-accent)] shrink-0" />
                        ) : isMulti ? (
                          <Layers className="w-3.5 h-3.5 text-[var(--mac-text-tertiary)] shrink-0" />
                        ) : null}
                        <span className="font-medium text-[var(--mac-text)] truncate">
                          {group.name}
                        </span>
                        {group.all_protected ? (
                          <span
                            title={t("系统关键进程受保护")}
                            className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[10px] bg-[var(--mac-track)] text-[var(--mac-text-tertiary)] shrink-0"
                          >
                            <Shield className="w-2.5 h-2.5" />
                            <span>{group.is_system ? t("系统") : t("受保护")}</span>
                          </span>
                        ) : group.is_system ? (
                          <span className="px-1.5 py-0.5 rounded text-[10px] bg-[var(--mac-track)] text-[var(--mac-text-tertiary)] shrink-0">
                            {t("系统")}
                          </span>
                        ) : null}
                      </div>

                      {/* Count or Single PID */}
                      <div className="col-span-1 text-right text-[11px] tabular-nums">
                        {isMulti ? (
                          <span
                            title={`${group.process_count} ${t("个进程")}`}
                            className="inline-flex items-center justify-center min-w-[22px] px-1.5 py-0.5 rounded-full text-[10.5px] font-medium bg-[var(--mac-accent-soft)] text-[var(--mac-accent)]"
                          >
                            {group.process_count}
                          </span>
                        ) : (
                          <span className="text-[var(--mac-text-tertiary)]">
                            #{group.primary_pid}
                          </span>
                        )}
                      </div>

                      {/* CPU */}
                      <div className="col-span-1 text-right tabular-nums">
                        <div
                          className="font-semibold"
                          style={{
                            color:
                              group.cpu_usage >= 80
                                ? "var(--mac-red)"
                                : group.cpu_usage >= 30
                                ? "var(--mac-orange)"
                                : group.cpu_usage >= 1
                                ? "var(--mac-green)"
                                : "var(--mac-text-secondary)",
                          }}
                        >
                          {group.cpu_usage.toFixed(1)}%
                        </div>
                        <div className="mt-0.5 h-1 rounded-full bg-[var(--mac-track)] overflow-hidden">
                          <div
                            className="h-full rounded-full"
                            style={{
                              width: `${cpuBarPct}%`,
                              background:
                                group.cpu_usage >= 80
                                  ? "var(--mac-red-bar)"
                                  : group.cpu_usage >= 30
                                  ? "var(--mac-orange-bar)"
                                  : "var(--mac-green-bar)",
                            }}
                          />
                        </div>
                      </div>

                      {/* Memory */}
                      <div className="col-span-2 text-right tabular-nums">
                        <span className="font-medium text-[var(--mac-text)]">
                          {formatBytes(group.memory_bytes)}
                        </span>
                        <span className="ml-1.5 text-[10.5px] text-[var(--mac-text-tertiary)]">
                          {memPct >= 0.1 ? `${memPct.toFixed(1)}%` : "<0.1%"}
                        </span>
                      </div>

                      {/* Disk I/O */}
                      <div className="col-span-2 text-right text-[11px] tabular-nums">
                        {diskTotalBps >= 512 ? (
                          <span className="text-[var(--mac-orange)] font-medium">
                            {t("读")} {formatSpeed(group.disk_read_bps)} · {t("写")}{" "}
                            {formatSpeed(group.disk_write_bps)}
                          </span>
                        ) : (
                          <span className="text-[var(--mac-text-tertiary)]">—</span>
                        )}
                      </div>

                      {/* Network */}
                      <div className="col-span-1 text-right text-[11px] tabular-nums">
                        {netTotalBps >= 128 ? (
                          <span className="text-[var(--mac-accent)] font-medium">
                            {formatSpeed(netTotalBps)}
                          </span>
                        ) : (
                          <span className="text-[var(--mac-text-tertiary)]">—</span>
                        )}
                      </div>

                      {/* Actions */}
                      <div className="col-span-1 flex justify-end">
                        {group.all_protected ? (
                          <span
                            title={t("系统关键进程受保护")}
                            className="p-1 text-[var(--mac-text-tertiary)] opacity-50"
                          >
                            <Shield className="w-3.5 h-3.5" />
                          </span>
                        ) : (
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              if (singleProc) {
                                setConfirmTarget({ kind: "process", process: singleProc });
                              } else {
                                setConfirmTarget({ kind: "group", group });
                              }
                            }}
                            className="px-2 py-0.5 rounded-md text-[11px] font-medium text-[var(--mac-red)] hover:bg-[var(--mac-red-soft)] transition cursor-pointer"
                          >
                            {t("结束")}
                          </button>
                        )}
                      </div>
                    </div>

                    {/* Expanded content: single process -> inline inspector; multi-process -> child list */}
                    {expanded &&
                      (singleProc ? (
                        renderProcessInspector(singleProc)
                      ) : (
                        <div className="bg-[var(--mac-grouped)]/40 border-t border-[var(--mac-divider)]">
                          {/* Group metadata bar */}
                          <div className="px-4 py-2 flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--mac-text-secondary)] border-b border-[var(--mac-divider)]/70">
                            <div className="flex items-center gap-3 min-w-0 flex-1">
                              {group.bundle_path && (
                                <span
                                  className="font-mono text-[10.5px] text-[var(--mac-text-tertiary)] truncate"
                                  title={group.bundle_path}
                                >
                                  {group.bundle_path}
                                </span>
                              )}
                              <span className="tabular-nums shrink-0 text-[var(--mac-text-tertiary)]">
                                {t("累计磁盘读写")}: {t("读")}{" "}
                                {formatBytes(group.total_disk_read_bytes)} · {t("写")}{" "}
                                {formatBytes(group.total_disk_write_bytes)}
                              </span>
                              <span className="tabular-nums shrink-0 text-[var(--mac-text-tertiary)]">
                                {t("累计网络流量")}: ↓ {formatBytes(group.total_net_rx_bytes)} · ↑{" "}
                                {formatBytes(group.total_net_tx_bytes)}
                              </span>
                            </div>
                            {group.bundle_path && (
                              <button
                                onClick={() => handleCopyText(bundleCopyKey, group.bundle_path!)}
                                className="mac-btn-secondary text-[10.5px] py-0.5 px-2 shrink-0"
                              >
                                {copiedKey === bundleCopyKey ? (
                                  <>
                                    <Check className="w-3 h-3 text-[var(--mac-green)]" />
                                    <span>{t("已复制")}</span>
                                  </>
                                ) : (
                                  <>
                                    <Copy className="w-3 h-3" />
                                    <span>{t("复制路径")}</span>
                                  </>
                                )}
                              </button>
                            )}
                          </div>

                          {/* Child process rows */}
                          <div className="divide-y divide-[var(--mac-divider)]/60">
                            {group.processes.map((child) => {
                              const subExpanded = expandedSubPid === child.pid;
                              const childMemPct = (child.memory_bytes / totalMem) * 100;
                              const childDiskBps = child.disk_read_bps + child.disk_write_bps;
                              const childNetBps = child.net_rx_bps + child.net_tx_bps;

                              return (
                                <div key={child.pid}>
                                  <div
                                    onClick={() =>
                                      setExpandedSubPid(subExpanded ? null : child.pid)
                                    }
                                    className={`grid grid-cols-12 gap-2 items-center px-4 py-1.5 text-[11.5px] hover:bg-[var(--mac-hover)]/80 transition cursor-pointer ${
                                      subExpanded ? "bg-[var(--mac-hover)]/60" : ""
                                    }`}
                                  >
                                    <div className="col-span-4 pl-5 flex items-center gap-1.5 min-w-0">
                                      <ChevronRight
                                        className={`w-3 h-3 text-[var(--mac-text-tertiary)] shrink-0 transition-transform duration-150 ${
                                          subExpanded ? "rotate-90" : ""
                                        }`}
                                      />
                                      <span className="text-[var(--mac-text-secondary)] truncate">
                                        {child.name}
                                      </span>
                                      {child.is_protected && (
                                        <span
                                          title={t("系统关键进程受保护")}
                                          className="inline-flex items-center px-1 py-0.2 rounded text-[9.5px] bg-[var(--mac-track)] text-[var(--mac-text-tertiary)] shrink-0"
                                        >
                                          <Shield className="w-2.5 h-2.5" />
                                        </span>
                                      )}
                                    </div>

                                    <div className="col-span-1 text-right text-[10.5px] text-[var(--mac-text-tertiary)] tabular-nums">
                                      {child.pid}
                                    </div>

                                    <div
                                      className="col-span-1 text-right tabular-nums font-medium"
                                      style={{
                                        color:
                                          child.cpu_usage >= 80
                                            ? "var(--mac-red)"
                                            : child.cpu_usage >= 30
                                            ? "var(--mac-orange)"
                                            : child.cpu_usage >= 1
                                            ? "var(--mac-green)"
                                            : "var(--mac-text-tertiary)",
                                      }}
                                    >
                                      {child.cpu_usage.toFixed(1)}%
                                    </div>

                                    <div className="col-span-2 text-right tabular-nums text-[var(--mac-text-secondary)]">
                                      <span>{formatBytes(child.memory_bytes)}</span>
                                      <span className="ml-1 text-[10px] text-[var(--mac-text-tertiary)]">
                                        {childMemPct >= 0.1 ? `${childMemPct.toFixed(1)}%` : "<0.1%"}
                                      </span>
                                    </div>

                                    <div className="col-span-2 text-right text-[10.5px] tabular-nums">
                                      {childDiskBps >= 512 ? (
                                        <span className="text-[var(--mac-orange)]">
                                          {t("读")} {formatSpeed(child.disk_read_bps)} · {t("写")}{" "}
                                          {formatSpeed(child.disk_write_bps)}
                                        </span>
                                      ) : (
                                        <span className="text-[var(--mac-text-tertiary)]">—</span>
                                      )}
                                    </div>

                                    <div className="col-span-1 text-right text-[10.5px] tabular-nums">
                                      {childNetBps >= 128 ? (
                                        <span className="text-[var(--mac-accent)]">
                                          {formatSpeed(childNetBps)}
                                        </span>
                                      ) : (
                                        <span className="text-[var(--mac-text-tertiary)]">—</span>
                                      )}
                                    </div>

                                    <div className="col-span-1 flex justify-end">
                                      {child.is_protected ? (
                                        <span
                                          title={t("系统关键进程受保护")}
                                          className="p-0.5 text-[var(--mac-text-tertiary)] opacity-50"
                                        >
                                          <Shield className="w-3 h-3" />
                                        </span>
                                      ) : (
                                        <button
                                          onClick={(e) => {
                                            e.stopPropagation();
                                            setConfirmTarget({ kind: "process", process: child });
                                          }}
                                          className="px-1.5 py-0.5 rounded text-[10.5px] font-medium text-[var(--mac-red)] hover:bg-[var(--mac-red-soft)] transition cursor-pointer"
                                        >
                                          {t("结束")}
                                        </button>
                                      )}
                                    </div>
                                  </div>

                                  {subExpanded && renderProcessInspector(child, true)}
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      ))}
                  </div>
                );
              })}
            </div>
          )
        ) : /* Rows: Flat Process List */ visibleProcesses.length === 0 ? (
          <div className="py-12 text-center text-[13px] text-[var(--mac-text-tertiary)]">
            {t("没有匹配的进程")}
          </div>
        ) : (
          <div className="divide-y divide-[var(--mac-divider)]">
            {visibleProcesses.map((proc) => {
              const expanded = expandedPid === proc.pid;
              const memPct = (proc.memory_bytes / totalMem) * 100;
              const diskTotalBps = proc.disk_read_bps + proc.disk_write_bps;
              const netTotalBps = proc.net_rx_bps + proc.net_tx_bps;
              const cpuBarPct = Math.min(100, (proc.cpu_usage / Math.min(maxCpuBar, 100)) * 100);

              return (
                <div key={proc.pid}>
                  <div
                    onClick={() => setExpandedPid(expanded ? null : proc.pid)}
                    className={`grid grid-cols-12 gap-2 items-center px-4 py-2 text-[12px] hover:bg-[var(--mac-hover)] transition cursor-pointer ${
                      expanded ? "bg-[var(--mac-hover)]/70" : ""
                    }`}
                  >
                    {/* Process Name */}
                    <div className="col-span-4 flex items-center gap-2 min-w-0">
                      <ChevronRight
                        className={`w-3.5 h-3.5 text-[var(--mac-text-tertiary)] shrink-0 transition-transform duration-150 ${
                          expanded ? "rotate-90" : ""
                        }`}
                      />
                      <span className="font-medium text-[var(--mac-text)] truncate">
                        {proc.name}
                      </span>
                      {proc.is_protected ? (
                        <span
                          title={t("系统关键进程受保护")}
                          className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[10px] bg-[var(--mac-track)] text-[var(--mac-text-tertiary)] shrink-0"
                        >
                          <Shield className="w-2.5 h-2.5" />
                          <span>{proc.is_system ? t("系统") : t("受保护")}</span>
                        </span>
                      ) : proc.is_system ? (
                        <span className="px-1.5 py-0.5 rounded text-[10px] bg-[var(--mac-track)] text-[var(--mac-text-tertiary)] shrink-0">
                          {t("系统")}
                        </span>
                      ) : null}
                    </div>

                    {/* PID */}
                    <div className="col-span-1 text-right text-[11px] text-[var(--mac-text-tertiary)] tabular-nums">
                      {proc.pid}
                    </div>

                    {/* CPU */}
                    <div className="col-span-1 text-right tabular-nums">
                      <div
                        className="font-semibold"
                        style={{
                          color:
                            proc.cpu_usage >= 80
                              ? "var(--mac-red)"
                              : proc.cpu_usage >= 30
                              ? "var(--mac-orange)"
                              : proc.cpu_usage >= 1
                              ? "var(--mac-green)"
                              : "var(--mac-text-secondary)",
                        }}
                      >
                        {proc.cpu_usage.toFixed(1)}%
                      </div>
                      <div className="mt-0.5 h-1 rounded-full bg-[var(--mac-track)] overflow-hidden">
                        <div
                          className="h-full rounded-full"
                          style={{
                            width: `${cpuBarPct}%`,
                            background:
                              proc.cpu_usage >= 80
                                ? "var(--mac-red-bar)"
                                : proc.cpu_usage >= 30
                                ? "var(--mac-orange-bar)"
                                : "var(--mac-green-bar)",
                          }}
                        />
                      </div>
                    </div>

                    {/* Memory */}
                    <div className="col-span-2 text-right tabular-nums">
                      <span className="font-medium text-[var(--mac-text)]">
                        {formatBytes(proc.memory_bytes)}
                      </span>
                      <span className="ml-1.5 text-[10.5px] text-[var(--mac-text-tertiary)]">
                        {memPct >= 0.1 ? `${memPct.toFixed(1)}%` : "<0.1%"}
                      </span>
                    </div>

                    {/* Disk I/O */}
                    <div className="col-span-2 text-right text-[11px] tabular-nums">
                      {diskTotalBps >= 512 ? (
                        <span className="text-[var(--mac-orange)] font-medium">
                          {t("读")} {formatSpeed(proc.disk_read_bps)} · {t("写")}{" "}
                          {formatSpeed(proc.disk_write_bps)}
                        </span>
                      ) : (
                        <span className="text-[var(--mac-text-tertiary)]">—</span>
                      )}
                    </div>

                    {/* Network */}
                    <div className="col-span-1 text-right text-[11px] tabular-nums">
                      {netTotalBps >= 128 ? (
                        <span className="text-[var(--mac-accent)] font-medium">
                          {formatSpeed(netTotalBps)}
                        </span>
                      ) : (
                        <span className="text-[var(--mac-text-tertiary)]">—</span>
                      )}
                    </div>

                    {/* Actions */}
                    <div className="col-span-1 flex justify-end">
                      {proc.is_protected ? (
                        <span
                          title={t("系统关键进程受保护")}
                          className="p-1 text-[var(--mac-text-tertiary)] opacity-50"
                        >
                          <Shield className="w-3.5 h-3.5" />
                        </span>
                      ) : (
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            setConfirmTarget({ kind: "process", process: proc });
                          }}
                          className="px-2 py-0.5 rounded-md text-[11px] font-medium text-[var(--mac-red)] hover:bg-[var(--mac-red-soft)] transition cursor-pointer"
                        >
                          {t("结束")}
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Expanded Inline Inspector */}
                  {expanded && renderProcessInspector(proc)}
                </div>
              );
            })}
          </div>
        )}

        {/* Footer Count */}
        <div className="px-4 py-2 border-t border-[var(--mac-divider)] flex items-center justify-between text-[11px] text-[var(--mac-text-tertiary)] tabular-nums">
          <span>
            {viewMode === "grouped"
              ? `${t("共显示")} ${visibleGroups.length} / ${filteredGroups.length} ${t("个应用")} · ${groupedTotalProcesses} ${t("个进程")}`
              : `${t("共显示")} ${visibleProcesses.length} / ${filteredProcesses.length} ${t("个进程")}`}
          </span>
          <span>
            {t("网络")} / {t("磁盘 I/O")}: 2s
          </span>
        </div>
      </div>

      {/* Confirmation Sheet Modal */}
      {confirmTarget && (
        <div
          className="fixed inset-0 z-50 bg-black/40 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => !terminating && setConfirmTarget(null)}
        >
          <div
            className="mac-card w-full max-w-md p-5 space-y-4 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start gap-3">
              <div className="p-2 rounded-xl bg-[var(--mac-red-soft)] text-[var(--mac-red)] shrink-0">
                <AlertTriangle className="w-5 h-5" />
              </div>
              <div className="min-w-0">
                <h3 className="text-[14px] font-semibold text-[var(--mac-text)]">
                  {confirmTarget.kind === "group" ? t("确认结束应用") : t("确认结束进程")}
                </h3>
                {confirmTarget.kind === "process" ? (
                  <>
                    <p className="mt-1 text-[12px] text-[var(--mac-text-secondary)]">
                      <span className="font-semibold text-[var(--mac-text)]">
                        {confirmTarget.process.name}
                      </span>{" "}
                      <span className="text-[var(--mac-text-tertiary)] tabular-nums">
                        (#{confirmTarget.process.pid})
                      </span>
                    </p>
                    {confirmTarget.process.exe_path && (
                      <p className="mt-1 font-mono text-[10.5px] text-[var(--mac-text-tertiary)] break-all">
                        {confirmTarget.process.exe_path}
                      </p>
                    )}
                    <p className="mt-2 text-[11.5px] text-[var(--mac-text-secondary)] leading-relaxed">
                      {t(
                        "将向该进程发送 SIGTERM（优雅退出）或 SIGKILL（强制立即终止）。未保存的工作可能会丢失。",
                      )}
                    </p>
                  </>
                ) : (
                  <>
                    <p className="mt-1 text-[12px] text-[var(--mac-text-secondary)]">
                      <span className="font-semibold text-[var(--mac-text)]">
                        {confirmTarget.group.name}
                      </span>{" "}
                      <span className="text-[var(--mac-text-tertiary)] tabular-nums">
                        ({confirmTarget.group.process_count} {t("个进程")})
                      </span>
                    </p>
                    {confirmTarget.group.bundle_path && (
                      <p className="mt-1 font-mono text-[10.5px] text-[var(--mac-text-tertiary)] break-all">
                        {confirmTarget.group.bundle_path}
                      </p>
                    )}
                    <p className="mt-2 text-[11.5px] text-[var(--mac-text-secondary)] leading-relaxed">
                      {t(
                        "将向该应用下的所有可结束进程发送 SIGTERM（优雅退出）或 SIGKILL（强制立即终止）。未保存的工作可能会丢失。",
                      )}
                      {confirmTarget.group.has_protected &&
                        ` ${t("其中受系统保护的进程将自动跳过。")}`}
                    </p>
                  </>
                )}
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-[var(--mac-divider)]">
              <button
                onClick={() => setConfirmTarget(null)}
                disabled={terminating}
                className="mac-btn-secondary"
              >
                {t("取消")}
              </button>
              <button
                onClick={() => handleTerminateTarget(confirmTarget, false)}
                disabled={terminating}
                className="mac-btn-primary"
              >
                {terminating ? t("正在结束...") : `${t("优雅退出")} (SIGTERM)`}
              </button>
              <button
                onClick={() => handleTerminateTarget(confirmTarget, true)}
                disabled={terminating}
                className="inline-flex items-center justify-center px-3 py-1.5 rounded-[7px] text-[12px] font-medium bg-[var(--mac-red-bar)] text-white hover:opacity-90 transition cursor-pointer disabled:opacity-45"
              >
                {t("强制退出")} (SIGKILL)
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
