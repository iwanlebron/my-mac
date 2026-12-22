import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  Activity,
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Check,
  ChevronRight,
  Copy,
  Cpu,
  HardDrive,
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
import { ProcessItem, ProcessesSnapshot } from "../types";
import { formatBytes, formatSpeed, formatUptime } from "../utils/format";

type SortKey = "cpu" | "memory" | "disk" | "network";
type ScopeFilter = "all" | "user";

const MAX_RENDERED_ROWS = 120;

export const ProcessesView: React.FC = () => {
  const { t, locale } = useI18n();

  const [snapshot, setSnapshot] = useState<ProcessesSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<{ kind: "load" | "kill"; detail: string } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [sortBy, setSortBy] = useState<SortKey>("cpu");
  const [sortAsc, setSortAsc] = useState(false);
  const [scope, setScope] = useState<ScopeFilter>("all");
  const [query, setQuery] = useState("");
  const [paused, setPaused] = useState(false);

  const [expandedPid, setExpandedPid] = useState<number | null>(null);
  const [copiedPid, setCopiedPid] = useState<number | null>(null);
  const [confirmTarget, setConfirmTarget] = useState<ProcessItem | null>(null);
  const [terminating, setTerminating] = useState(false);

  const inFlightRef = useRef(false);
  const pausedRef = useRef(paused);
  pausedRef.current = paused;

  const fetchSnapshot = useCallback(async (manual = false) => {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    if (manual) setRefreshing(true);
    try {
      const data = await invoke<ProcessesSnapshot>("get_processes_snapshot");
      setSnapshot(data);
      setError(null);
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

  const handleColumnSort = (key: SortKey) => {
    if (sortBy === key) {
      setSortAsc((prev) => !prev);
    } else {
      setSortBy(key);
      setSortAsc(false);
    }
  };

  const handleCopyPath = async (proc: ProcessItem) => {
    const text = proc.exe_path || proc.cmd || proc.name;
    try {
      await navigator.clipboard.writeText(text);
      setCopiedPid(proc.pid);
      setTimeout(() => setCopiedPid((cur) => (cur === proc.pid ? null : cur)), 1500);
    } catch {
      // ignore clipboard errors
    }
  };

  const handleTerminate = async (proc: ProcessItem, force: boolean) => {
    if (terminating) return;
    setTerminating(true);
    setError(null);
    try {
      await invoke("terminate_process", { pid: proc.pid, force });
      setConfirmTarget(null);
      setExpandedPid((cur) => (cur === proc.pid ? null : cur));
      setNotice(`${t("已向进程发送退出信号")}: ${proc.name} (#${proc.pid})`);
      setTimeout(() => fetchSnapshot(true), 350);
    } catch (e) {
      setError({ kind: "kill", detail: String(e) });
    } finally {
      setTerminating(false);
    }
  };

  const summary = useMemo(() => {
    if (!snapshot || snapshot.processes.length === 0) return null;
    let topCpu = snapshot.processes[0];
    let topMem = snapshot.processes[0];
    let totalDiskBps = 0;
    let totalNetBps = 0;
    for (const p of snapshot.processes) {
      if (p.cpu_usage > topCpu.cpu_usage) topCpu = p;
      if (p.memory_bytes > topMem.memory_bytes) topMem = p;
      totalDiskBps += p.disk_read_bps + p.disk_write_bps;
      totalNetBps += p.net_rx_bps + p.net_tx_bps;
    }
    return { topCpu, topMem, totalDiskBps, totalNetBps };
  }, [snapshot]);

  const filteredProcesses = useMemo(() => {
    if (!snapshot) return [];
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

    const dir = sortAsc ? 1 : -1;
    list.sort((a, b) => {
      let diff = 0;
      if (sortBy === "cpu") {
        diff = a.cpu_usage - b.cpu_usage;
      } else if (sortBy === "memory") {
        diff = a.memory_bytes - b.memory_bytes;
      } else if (sortBy === "disk") {
        const da = a.disk_read_bps + a.disk_write_bps;
        const db = b.disk_read_bps + b.disk_write_bps;
        diff = da - db;
        if (Math.abs(diff) < 1) {
          diff = (a.total_disk_read_bytes + a.total_disk_write_bytes) - (b.total_disk_read_bytes + b.total_disk_write_bytes);
        }
      } else {
        const na = a.net_rx_bps + a.net_tx_bps;
        const nb = b.net_rx_bps + b.net_tx_bps;
        diff = na - nb;
        if (Math.abs(diff) < 1) {
          diff = (a.total_net_rx_bytes + a.total_net_tx_bytes) - (b.total_net_rx_bytes + b.total_net_tx_bytes);
        }
      }
      if (diff !== 0) return diff * dir;
      return b.cpu_usage - a.cpu_usage || b.memory_bytes - a.memory_bytes;
    });

    return list;
  }, [snapshot, scope, query, sortBy, sortAsc]);

  const visibleProcesses = useMemo(
    () => filteredProcesses.slice(0, MAX_RENDERED_ROWS),
    [filteredProcesses]
  );

  const sortOptions: Array<{ id: SortKey; label: string; icon: React.ReactNode }> = [
    { id: "cpu", label: "CPU", icon: <Cpu className="w-3.5 h-3.5" /> },
    { id: "memory", label: t("内存"), icon: <MemoryStick className="w-3.5 h-3.5" /> },
    { id: "disk", label: t("磁盘 I/O"), icon: <HardDrive className="w-3.5 h-3.5" /> },
    { id: "network", label: t("网络"), icon: <Wifi className="w-3.5 h-3.5" /> },
  ];

  const renderSortArrow = (key: SortKey) => {
    if (sortBy !== key) return null;
    return sortAsc ? (
      <ArrowUp className="w-3 h-3 inline ml-0.5 text-[var(--mac-accent)]" />
    ) : (
      <ArrowDown className="w-3 h-3 inline ml-0.5 text-[var(--mac-accent)]" />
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
            <div className="mt-0.5 text-[11px] text-[var(--mac-text-tertiary)] tabular-nums">
              {t("用户")} {snapshot.user_count} · {t("系统")} {snapshot.system_count}
            </div>
          </div>

          <div className="mac-card p-3.5">
            <div className="flex items-center gap-1.5 text-[11px] text-[var(--mac-text-secondary)]">
              <Cpu className="w-3.5 h-3.5 text-[var(--mac-green)]" />
              <span>{t("CPU 最高占用")}</span>
            </div>
            <div className="mt-1 text-xl font-semibold tabular-nums text-[var(--mac-green)]">
              {summary.topCpu.cpu_usage.toFixed(1)}%
            </div>
            <div className="mt-0.5 text-[11px] text-[var(--mac-text-tertiary)] truncate">
              {summary.topCpu.name}
            </div>
          </div>

          <div className="mac-card p-3.5">
            <div className="flex items-center gap-1.5 text-[11px] text-[var(--mac-text-secondary)]">
              <MemoryStick className="w-3.5 h-3.5 text-[var(--mac-purple)]" />
              <span>{t("内存最高占用")}</span>
            </div>
            <div className="mt-1 text-xl font-semibold tabular-nums text-[var(--mac-purple)]">
              {formatBytes(summary.topMem.memory_bytes)}
            </div>
            <div className="mt-0.5 text-[11px] text-[var(--mac-text-tertiary)] truncate">
              {summary.topMem.name}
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
              {error.kind === "load" ? t("获取进程列表失败:") : t("结束进程失败:")} {error.detail}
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

      {/* Toolbar: Sort Dimension + Scope + Search + Pause/Refresh */}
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
              placeholder={t("搜索进程名、PID 或命令行...")}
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
            {paused ? <Play className="w-3.5 h-3.5 text-[var(--mac-green)]" /> : <Pause className="w-3.5 h-3.5" />}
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
            <span>{t("进程名称")}</span>
            {paused && (
              <span className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-[var(--mac-orange-soft)] text-[var(--mac-orange)]">
                {t("已暂停实时采样")}
              </span>
            )}
          </div>
          <div className="col-span-1 text-right">PID</div>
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
            {t("内存")}{renderSortArrow("memory")}
          </button>
          <button
            onClick={() => handleColumnSort("disk")}
            className="col-span-2 text-right hover:text-[var(--mac-text)] cursor-pointer"
          >
            {t("磁盘 I/O")}{renderSortArrow("disk")}
          </button>
          <button
            onClick={() => handleColumnSort("network")}
            className="col-span-1 text-right hover:text-[var(--mac-text)] cursor-pointer"
          >
            {t("网络")}{renderSortArrow("network")}
          </button>
          <div className="col-span-1 text-right">{t("操作")}</div>
        </div>

        {/* Rows */}
        {visibleProcesses.length === 0 ? (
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
                      <span className="font-medium text-[var(--mac-text)] truncate">{proc.name}</span>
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
                          {t("读")} {formatSpeed(proc.disk_read_bps)} · {t("写")} {formatSpeed(proc.disk_write_bps)}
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
                            setConfirmTarget(proc);
                          }}
                          className="px-2 py-0.5 rounded-md text-[11px] font-medium text-[var(--mac-red)] hover:bg-[var(--mac-red-soft)] transition cursor-pointer"
                        >
                          {t("结束")}
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Expanded Inline Inspector */}
                  {expanded && (
                    <div className="px-4 pb-3 pt-1 bg-[var(--mac-grouped)]/40 border-t border-[var(--mac-divider)]">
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
                            onClick={() => handleCopyPath(proc)}
                            className="mac-btn-secondary text-[11px] py-1 px-2.5"
                          >
                            {copiedPid === proc.pid ? (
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
                                onClick={() => setConfirmTarget(proc)}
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
                  )}
                </div>
              );
            })}
          </div>
        )}

        {/* Footer Count */}
        <div className="px-4 py-2 border-t border-[var(--mac-divider)] flex items-center justify-between text-[11px] text-[var(--mac-text-tertiary)] tabular-nums">
          <span>
            {t("共显示")} {visibleProcesses.length} / {filteredProcesses.length} {t("个进程")}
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
                  {t("确认结束进程")}
                </h3>
                <p className="mt-1 text-[12px] text-[var(--mac-text-secondary)]">
                  <span className="font-semibold text-[var(--mac-text)]">{confirmTarget.name}</span>{" "}
                  <span className="text-[var(--mac-text-tertiary)] tabular-nums">
                    (#{confirmTarget.pid})
                  </span>
                </p>
                {confirmTarget.exe_path && (
                  <p className="mt-1 font-mono text-[10.5px] text-[var(--mac-text-tertiary)] break-all">
                    {confirmTarget.exe_path}
                  </p>
                )}
                <p className="mt-2 text-[11.5px] text-[var(--mac-text-secondary)] leading-relaxed">
                  {t(
                    "将向该进程发送 SIGTERM（优雅退出）或 SIGKILL（强制立即终止）。未保存的工作可能会丢失。"
                  )}
                </p>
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
                onClick={() => handleTerminate(confirmTarget, false)}
                disabled={terminating}
                className="mac-btn-primary"
              >
                {terminating ? t("正在结束...") : `${t("优雅退出")} (SIGTERM)`}
              </button>
              <button
                onClick={() => handleTerminate(confirmTarget, true)}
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
