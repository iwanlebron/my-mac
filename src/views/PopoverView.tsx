import React, { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  Activity,
  ArrowUpRight,
  Battery,
  BatteryCharging,
  Bot,
  Box,
  ChevronRight,
  Clock,
  Cpu,
  Gauge,
  HardDrive,
  Headphones,
  Layers,
  Loader2,
  MemoryStick,
  Monitor,
  Package,
  Power,
  RefreshCw,
  Settings,
  Sun,
  Thermometer,
  Wifi,
} from "lucide-react";
import { useI18n } from "../i18n";
import { AirPodsSnapshot, BrewService, DisplaySnapshot, DockerEngineStatus, SystemSnapshot, TrayDevStatus } from "../types";
import {
  formatBytes,
  formatCountdownFromEpoch,
  formatCountdownFromIso,
  formatResetTimeFromEpoch,
  formatResetTimeFromIso,
  formatSpeed,
} from "../utils/format";

function clampPercent(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.max(0, Math.min(100, v));
}

function loadBarColor(pct: number): string {
  if (pct >= 85) return "var(--mac-red-bar)";
  if (pct >= 65) return "var(--mac-orange-bar)";
  return "var(--mac-accent)";
}

function memoryPressureColor(level: string): string {
  if (level === "critical") return "var(--mac-red-bar)";
  if (level === "warn") return "var(--mac-orange-bar)";
  return "var(--mac-green-bar)";
}

function quotaColor(pct: number | null): string {
  if (pct === null) return "var(--mac-text-tertiary)";
  if (pct <= 15) return "var(--mac-red-bar)";
  if (pct <= 35) return "var(--mac-orange-bar)";
  return "var(--mac-green-bar)";
}

export const PopoverView: React.FC = () => {
  const { t, locale } = useI18n();
  const containerRef = useRef<HTMLDivElement>(null);

  const [snap, setSnap] = useState<SystemSnapshot | null>(null);
  const [devStatus, setDevStatus] = useState<TrayDevStatus>({
    services: null,
    docker: null,
    quotas: null,
  });
  const [airpods, setAirpods] = useState<AirPodsSnapshot | null>(null);
  const [displaySnap, setDisplaySnap] = useState<DisplaySnapshot | null>(null);
  const [refreshingDev, setRefreshingDev] = useState(false);
  const [brewExpanded, setBrewExpanded] = useState(false);
  const [togglingDocker, setTogglingDocker] = useState(false);
  const [togglingBrew, setTogglingBrew] = useState<Record<string, boolean>>({});

  // Auto-fit native popover window height to content
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    let rafId = 0;
    const syncHeight = () => {
      cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => {
        const h = Math.ceil(el.getBoundingClientRect().height);
        if (h > 100) {
          invoke("resize_popover", { height: h }).catch(() => {});
        }
      });
    };
    syncHeight();
    const observer = new ResizeObserver(syncHeight);
    observer.observe(el);
    return () => {
      cancelAnimationFrame(rafId);
      observer.disconnect();
    };
  }, [brewExpanded, devStatus.services?.length, snap !== null, airpods?.connected, displaySnap?.connected, displaySnap?.externals.length]);

  const [visible, setVisible] = useState(true);

  // Track popover visibility so hidden WebView does zero work in the background
  useEffect(() => {
    const unlistenShown = listen("popover://shown", () => {
      setVisible(true);
      invoke<SystemSnapshot[]>("get_metrics_history")
        .then((samples) => {
          if (samples.length > 0) setSnap(samples[samples.length - 1]);
        })
        .catch(() => {});
      invoke<TrayDevStatus>("get_tray_dev_status")
        .then((status) => setDevStatus(status))
        .catch(() => {});
      invoke<AirPodsSnapshot>("get_airpods_status", { force: false })
        .then((status) => setAirpods(status))
        .catch(() => {});
      invoke<DisplaySnapshot>("get_display_status", { force: false })
        .then((status) => setDisplaySnap(status))
        .catch(() => {});
    });
    const unlistenHidden = listen("popover://hidden", () => {
      setVisible(false);
    });

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        invoke("hide_popover").catch(() => {});
      } else if ((e.metaKey || e.ctrlKey) && e.key === ",") {
        e.preventDefault();
        invoke("open_settings_window").catch(() => {});
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "q") {
        e.preventDefault();
        invoke("quit_app").catch(() => {});
      }
    };
    window.addEventListener("keydown", onKeyDown);

    return () => {
      unlistenShown.then((off) => off()).catch(() => {});
      unlistenHidden.then((off) => off()).catch(() => {});
      window.removeEventListener("keydown", onKeyDown);
    };
  }, []);

  // Subscribe to live hardware metrics & cached dev status only while visible
  useEffect(() => {
    if (!visible) return;
    let active = true;

    invoke<SystemSnapshot[]>("get_metrics_history")
      .then((samples) => {
        if (active && samples.length > 0) {
          setSnap(samples[samples.length - 1]);
        }
      })
      .catch(() => {});

    invoke<TrayDevStatus>("get_tray_dev_status")
      .then((status) => {
        if (active) setDevStatus(status);
      })
      .catch(() => {});

    invoke<AirPodsSnapshot>("get_airpods_status", { force: false })
      .then((status) => {
        if (active) setAirpods(status);
      })
      .catch(() => {});

    invoke<DisplaySnapshot>("get_display_status", { force: false })
      .then((status) => {
        if (active) setDisplaySnap(status);
      })
      .catch(() => {});

    const unlistenTick = listen<SystemSnapshot>("metrics://tick", ({ payload }) => {
      if (active) setSnap(payload);
    });

    const unlistenDev = listen<TrayDevStatus>("tray://dev-status", ({ payload }) => {
      if (active) setDevStatus(payload);
    });

    const unlistenAirpods = listen<AirPodsSnapshot>("airpods://status", ({ payload }) => {
      if (active) setAirpods(payload);
    });

    const unlistenDisplay = listen<DisplaySnapshot>("display://status", ({ payload }) => {
      if (active) setDisplaySnap(payload);
    });

    return () => {
      active = false;
      unlistenTick.then((off) => off()).catch(() => {});
      unlistenDev.then((off) => off()).catch(() => {});
      unlistenAirpods.then((off) => off()).catch(() => {});
      unlistenDisplay.then((off) => off()).catch(() => {});
    };
  }, [visible]);

  const openMain = useCallback((tab?: string) => {
    invoke("open_main_window", { tab: tab ?? null }).catch(() => {});
  }, []);

  const handleRefreshDev = async (forceAi: boolean) => {
    if (refreshingDev) return;
    setRefreshingDev(true);
    try {
      const next = await invoke<TrayDevStatus>("refresh_tray_dev_status_cmd", { forceAi });
      setDevStatus(next);
    } catch {
      // ignore
    } finally {
      setRefreshingDev(false);
    }
  };

  const handleToggleDocker = async (e: React.MouseEvent, docker: DockerEngineStatus) => {
    e.stopPropagation();
    if (togglingDocker) return;
    setTogglingDocker(true);
    try {
      const action = docker.running ? "stop" : "start";
      const updated = await invoke<DockerEngineStatus>("tray_toggle_docker_engine", { action });
      setDevStatus((prev) => ({ ...prev, docker: updated }));
    } catch {
      // ignore
    } finally {
      setTogglingDocker(false);
    }
  };

  const handleToggleBrew = async (e: React.MouseEvent, svc: BrewService) => {
    e.stopPropagation();
    if (togglingBrew[svc.name]) return;
    setTogglingBrew((prev) => ({ ...prev, [svc.name]: true }));
    try {
      const action = svc.status === "started" ? "stop" : "start";
      const updated = await invoke<BrewService[]>("tray_toggle_brew_service", {
        name: svc.name,
        action,
      });
      setDevStatus((prev) => ({ ...prev, services: updated }));
    } catch {
      // ignore
    } finally {
      setTogglingBrew((prev) => ({ ...prev, [svc.name]: false }));
    }
  };

  // Derived metrics
  const cpuPct = snap ? clampPercent(snap.cpu.total_usage) : 0;
  const memPct = snap ? clampPercent(snap.memory.usage_percent) : 0;
  const gpuPct = snap ? clampPercent(snap.gpu.device_utilization) : 0;
  const pressureLabel =
    snap?.memory.pressure_level === "critical"
      ? t("紧缺")
      : snap?.memory.pressure_level === "warn"
      ? t("偏高")
      : t("正常");

  const maxFan = snap?.thermal_power.fans.reduce((acc, f) => Math.max(acc, f.rpm), 0) ?? 0;
  const fanLabel = !snap
    ? "—"
    : snap.thermal_power.fans.length === 0 || maxFan < 50
    ? t("静音")
    : `${Math.round(maxFan)} RPM`;

  const rootVol = snap?.disk.volumes.find((v) => v.mount_point === "/");

  // Derived AI quota rows (5h + weekly, with reset countdowns)
  const agy = devStatus.quotas?.agy;
  const gpt = devStatus.quotas?.gpt;
  const aiItems: Array<{
    label: string;
    windows: Array<{
      key: string;
      label: string;
      pct: number | null;
      resetText: string | null;
      resetTitle?: string;
    }>;
  }> = [];
  if (agy?.available) {
    const geminiGroup =
      agy.groups.find((g) => !/claude/i.test(g.name)) ?? agy.groups[0];
    if (geminiGroup) {
      const w5Bucket = geminiGroup.buckets.find((b) => b.window === "5h");
      const wkBucket = geminiGroup.buckets.find((b) => b.window === "weekly");
      aiItems.push({
        label: "Gemini",
        windows: [
          {
            key: "5h",
            label: "5h",
            pct: w5Bucket?.remaining_percent ?? null,
            resetText: w5Bucket ? formatCountdownFromIso(locale, w5Bucket.reset_time) : null,
            resetTitle: formatResetTimeFromIso(locale, w5Bucket?.reset_time),
          },
          {
            key: "weekly",
            label: t("周"),
            pct: wkBucket?.remaining_percent ?? null,
            resetText: wkBucket ? formatCountdownFromIso(locale, wkBucket.reset_time) : null,
            resetTitle: formatResetTimeFromIso(locale, wkBucket?.reset_time),
          },
        ],
      });
    }
  }
  if (gpt?.available) {
    const primaryLabel = gpt.primary
      ? `${Math.round(gpt.primary.window_minutes / 60)}h`
      : "5h";
    aiItems.push({
      label: gpt.plan_type ? `GPT ${gpt.plan_type}` : "Codex",
      windows: [
        {
          key: "primary",
          label: primaryLabel,
          pct: gpt.primary?.remaining_percent ?? null,
          resetText: gpt.primary
            ? formatCountdownFromEpoch(locale, gpt.primary.resets_at_epoch)
            : null,
          resetTitle: formatResetTimeFromEpoch(locale, gpt.primary?.resets_at_epoch),
        },
        {
          key: "secondary",
          label: t("周"),
          pct: gpt.secondary?.remaining_percent ?? null,
          resetText: gpt.secondary
            ? formatCountdownFromEpoch(locale, gpt.secondary.resets_at_epoch)
            : null,
          resetTitle: formatResetTimeFromEpoch(locale, gpt.secondary?.resets_at_epoch),
        },
      ],
    });
  }

  const services = devStatus.services ?? [];
  const runningBrewCount = services.filter((s) => s.status === "started").length;
  const docker = devStatus.docker;

  return (
    <div
      ref={containerRef}
      className="w-screen select-none rounded-[14px] border border-[var(--mac-popover-border)] text-[var(--mac-text)] overflow-hidden"
      style={{ background: "var(--mac-popover-tint)" }}
    >
      <div className="p-3 space-y-2.5">
        {/* Header */}
        <header className="flex items-center justify-between px-0.5">
          <div className="flex items-center gap-2 min-w-0">
            <div className="w-6 h-6 rounded-[7px] bg-[var(--mac-accent-soft)] text-[var(--mac-accent)] flex items-center justify-center shrink-0">
              <Activity className="w-3.5 h-3.5 stroke-[2.2]" />
            </div>
            <div className="min-w-0">
              <div className="text-[13px] font-semibold tracking-tight leading-none truncate">
                MyMacPulse
              </div>
              <div className="text-[10.5px] text-[var(--mac-text-secondary)] leading-tight mt-0.5 truncate">
                {snap?.cpu.brand || t("采集中…")}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            <button
              onClick={() => handleRefreshDev(true)}
              disabled={refreshingDev}
              title={t("刷新")}
              className="w-6 h-6 rounded-full flex items-center justify-center text-[var(--mac-text-secondary)] hover:text-[var(--mac-text)] hover:bg-[var(--mac-hover)] transition cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${refreshingDev ? "animate-spin" : ""}`} />
            </button>
            <button
              onClick={() => openMain()}
              title={t("打开主控制台")}
              className="w-6 h-6 rounded-full flex items-center justify-center text-[var(--mac-text-secondary)] hover:text-[var(--mac-text)] hover:bg-[var(--mac-hover)] transition cursor-pointer"
            >
              <ArrowUpRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </header>

        {/* 2x2 Apple Control Center Hardware Bento Grid */}
        <div className="grid grid-cols-2 gap-2">
          {/* CPU Tile */}
          <button
            onClick={() => openMain("hardware")}
            className="mac-popover-tile mac-popover-tile-interactive p-2.5 text-left cursor-pointer"
          >
            <div className="flex items-center justify-between">
              <span className="flex items-center gap-1.5 text-[11.5px] font-medium text-[var(--mac-text-secondary)]">
                <span className="w-4 h-4 rounded-[5px] bg-[var(--mac-accent-soft)] text-[var(--mac-accent)] flex items-center justify-center">
                  <Cpu className="w-2.5 h-2.5" />
                </span>
                CPU
              </span>
              <span className="text-[14px] font-semibold tabular-nums tracking-tight">
                {snap ? `${snap.cpu.total_usage.toFixed(1)}%` : "—"}
              </span>
            </div>
            <div className="mt-2 h-1.5 w-full rounded-full bg-[var(--mac-track)] overflow-hidden">
              <div
                className="h-full rounded-full transition-all duration-300"
                style={{ width: `${cpuPct}%`, background: loadBarColor(cpuPct) }}
              />
            </div>
            <div className="mt-1.5 text-[10.5px] text-[var(--mac-text-secondary)] tabular-nums truncate">
              {snap
                ? `P ${Math.round(snap.cpu.p_core_avg)}% · E ${Math.round(snap.cpu.e_core_avg)}%`
                : t("采集中…")}
            </div>
          </button>

          {/* Memory Tile */}
          <button
            onClick={() => openMain("hardware")}
            className="mac-popover-tile mac-popover-tile-interactive p-2.5 text-left cursor-pointer"
          >
            <div className="flex items-center justify-between">
              <span className="flex items-center gap-1.5 text-[11.5px] font-medium text-[var(--mac-text-secondary)]">
                <span className="w-4 h-4 rounded-[5px] bg-[var(--mac-purple-soft)] text-[var(--mac-purple)] flex items-center justify-center">
                  <MemoryStick className="w-2.5 h-2.5" />
                </span>
                {t("内存")}
              </span>
              <span className="text-[14px] font-semibold tabular-nums tracking-tight">
                {snap ? `${snap.memory.usage_percent.toFixed(1)}%` : "—"}
              </span>
            </div>
            <div className="mt-2 h-1.5 w-full rounded-full bg-[var(--mac-track)] overflow-hidden">
              <div
                className="h-full rounded-full transition-all duration-300"
                style={{
                  width: `${memPct}%`,
                  background: memoryPressureColor(snap?.memory.pressure_level ?? "normal"),
                }}
              />
            </div>
            <div className="mt-1.5 flex items-center justify-between text-[10.5px] text-[var(--mac-text-secondary)] tabular-nums">
              <span className="truncate">
                {snap
                  ? `${formatBytes(snap.memory.used_bytes)} / ${formatBytes(snap.memory.total_bytes, 0)}`
                  : t("采集中…")}
              </span>
              {snap && (
                <span className="inline-flex items-center gap-1 shrink-0 ml-1">
                  <span
                    className="w-1.5 h-1.5 rounded-full"
                    style={{ background: memoryPressureColor(snap.memory.pressure_level) }}
                  />
                  <span>{pressureLabel}</span>
                </span>
              )}
            </div>
          </button>

          {/* GPU Tile */}
          <button
            onClick={() => openMain("hardware")}
            className="mac-popover-tile mac-popover-tile-interactive p-2.5 text-left cursor-pointer"
          >
            <div className="flex items-center justify-between">
              <span className="flex items-center gap-1.5 text-[11.5px] font-medium text-[var(--mac-text-secondary)]">
                <span
                  className="w-4 h-4 rounded-[5px] flex items-center justify-center"
                  style={{
                    background: "rgba(50, 173, 230, 0.16)",
                    color: "var(--mac-teal)",
                  }}
                >
                  <Layers className="w-2.5 h-2.5" />
                </span>
                GPU
              </span>
              <span className="text-[14px] font-semibold tabular-nums tracking-tight">
                {snap ? `${Math.round(snap.gpu.device_utilization)}%` : "—"}
              </span>
            </div>
            <div className="mt-2 h-1.5 w-full rounded-full bg-[var(--mac-track)] overflow-hidden">
              <div
                className="h-full rounded-full transition-all duration-300"
                style={{
                  width: `${gpuPct}%`,
                  background: gpuPct >= 85 ? "var(--mac-orange-bar)" : "var(--mac-teal-bar)",
                }}
              />
            </div>
            <div className="mt-1.5 text-[10.5px] text-[var(--mac-text-secondary)] tabular-nums truncate">
              {snap ? `${t("显存")} ${formatBytes(snap.gpu.in_use_memory_bytes)}` : t("采集中…")}
            </div>
          </button>

          {/* Thermal & Power Tile */}
          <button
            onClick={() => openMain("hardware")}
            className="mac-popover-tile mac-popover-tile-interactive p-2.5 text-left cursor-pointer"
          >
            <div className="flex items-center justify-between">
              <span className="flex items-center gap-1.5 text-[11.5px] font-medium text-[var(--mac-text-secondary)]">
                <span className="w-4 h-4 rounded-[5px] bg-[var(--mac-orange-soft)] text-[var(--mac-orange)] flex items-center justify-center">
                  <Thermometer className="w-2.5 h-2.5" />
                </span>
                {t("温控")}
              </span>
              <span className="text-[14px] font-semibold tabular-nums tracking-tight">
                {snap ? `${snap.thermal_power.soc_temp_avg_c.toFixed(1)}°C` : "—"}
              </span>
            </div>
            <div className="mt-2 flex items-center justify-between text-[10.5px] text-[var(--mac-text-secondary)] tabular-nums">
              <span>{snap ? `${snap.thermal_power.system_power_watts.toFixed(1)} W` : "—"}</span>
              <span className="truncate ml-1">{fanLabel}</span>
            </div>
            <div className="mt-1 flex items-center justify-between text-[10.5px] text-[var(--mac-text-secondary)] tabular-nums">
              {snap?.thermal_power.has_battery ? (
                <span className="inline-flex items-center gap-1">
                  {snap.thermal_power.is_charging ? (
                    <BatteryCharging className="w-3 h-3 text-[var(--mac-green)]" />
                  ) : (
                    <Battery className="w-3 h-3 text-[var(--mac-text-secondary)]" />
                  )}
                  <span>{snap.thermal_power.charge_percent}%</span>
                </span>
              ) : (
                <span className="truncate">{t("外接电源供电")}</span>
              )}
            </div>
          </button>
        </div>

        {/* Network & Disk Grouped Tile */}
        <div className="mac-popover-tile divide-y divide-[var(--mac-divider)] overflow-hidden">
          {/* Network Row */}
          <div
            onClick={() => openMain("network")}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => e.key === "Enter" && openMain("network")}
            className="flex items-center justify-between gap-2 px-2.5 py-2 hover:bg-[var(--mac-hover)] transition cursor-pointer"
          >
            <div className="flex items-center gap-2 min-w-0">
              <span className="w-6 h-6 rounded-full bg-[var(--mac-accent-soft)] text-[var(--mac-accent)] flex items-center justify-center shrink-0">
                <Wifi className="w-3.5 h-3.5" />
              </span>
              <div className="min-w-0">
                <div className="flex items-center gap-1.5">
                  <span className="text-[12px] font-medium">{t("网络")}</span>
                  {snap?.network.interface_name && (
                    <span className="text-[10px] px-1.5 py-0.2 rounded bg-[var(--mac-track)] text-[var(--mac-text-secondary)] font-mono">
                      {snap.network.interface_name}
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-2.5 mt-0.5 text-[11px] tabular-nums">
                  <span className="text-[var(--mac-accent)] font-medium">
                    ↓ {snap ? formatSpeed(snap.network.rx_bytes_per_sec) : "0 B/s"}
                  </span>
                  <span className="text-[var(--mac-green)] font-medium">
                    ↑ {snap ? formatSpeed(snap.network.tx_bytes_per_sec) : "0 B/s"}
                  </span>
                </div>
              </div>
            </div>

            <button
              onClick={(e) => {
                e.stopPropagation();
                openMain("network");
              }}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-full text-[11px] font-medium bg-[var(--mac-btn-bg)] hover:bg-[var(--mac-btn-hover)] text-[var(--mac-text)] shadow-[var(--mac-btn-shadow)] transition cursor-pointer shrink-0"
            >
              <Gauge className="w-3 h-3 text-[var(--mac-accent)]" />
              <span>{t("测速")}</span>
            </button>
          </div>

          {/* Disk Row */}
          <button
            onClick={() => openMain("hardware")}
            className="w-full flex items-center justify-between gap-2 px-2.5 py-2 hover:bg-[var(--mac-hover)] transition text-left cursor-pointer"
          >
            <div className="flex items-center gap-2 min-w-0">
              <span className="w-6 h-6 rounded-full bg-[var(--mac-track)] text-[var(--mac-text-secondary)] flex items-center justify-center shrink-0">
                <HardDrive className="w-3.5 h-3.5" />
              </span>
              <div className="min-w-0">
                <div className="text-[12px] font-medium flex items-center gap-1.5">
                  <span>{t("磁盘")}</span>
                  <span className="text-[11px] text-[var(--mac-text-secondary)] font-normal tabular-nums">
                    {rootVol ? `${formatBytes(rootVol.available_bytes)} ${t("可用")}` : "—"}
                  </span>
                </div>
              </div>
            </div>
            <div className="text-[10.5px] text-[var(--mac-text-secondary)] tabular-nums shrink-0">
              {snap
                ? `${t("读")} ${formatSpeed(snap.disk.read_bytes_per_sec)} · ${t("写")} ${formatSpeed(
                    snap.disk.write_bytes_per_sec
                  )}`
                : "—"}
            </div>
          </button>

          {/* External Display Row (shown only when connected) */}
          {displaySnap?.connected &&
            displaySnap.externals.map((ext) => {
              const pct =
                ext.brightness !== null && ext.brightness_max > 0
                  ? Math.round((ext.brightness / ext.brightness_max) * 100)
                  : null;
              return (
                <div key={ext.display_id} className="px-2.5 py-2 space-y-1.5">
                  <button
                    onClick={() => openMain("display")}
                    className="w-full flex items-center justify-between gap-2 hover:opacity-80 transition text-left cursor-pointer"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="w-6 h-6 rounded-full bg-[var(--mac-accent-soft)] text-[var(--mac-accent)] flex items-center justify-center shrink-0">
                        <Monitor className="w-3.5 h-3.5" />
                      </span>
                      <span className="text-[12px] font-medium truncate">{ext.name}</span>
                    </div>
                    <div className="flex items-center gap-1 text-[10.5px] text-[var(--mac-text-secondary)] tabular-nums shrink-0">
                      <span>{pct !== null ? `${pct}%` : `${ext.width}×${ext.height}`}</span>
                      <ChevronRight className="w-3.5 h-3.5 text-[var(--mac-text-tertiary)]" />
                    </div>
                  </button>
                  {ext.ddc_supported && ext.brightness !== null && (
                    <div className="flex items-center gap-2 pl-8 pr-0.5">
                      <Sun className="w-3 h-3 text-[var(--mac-text-tertiary)] shrink-0" />
                      <input
                        type="range"
                        min={0}
                        max={ext.brightness_max}
                        value={ext.brightness}
                        onChange={(e) => {
                          const val = Number(e.target.value);
                          setDisplaySnap((prev) =>
                            prev
                              ? {
                                  ...prev,
                                  externals: prev.externals.map((d) =>
                                    d.display_id === ext.display_id ? { ...d, brightness: val } : d
                                  ),
                                }
                              : prev
                          );
                          invoke<DisplaySnapshot>("set_display_ddc", {
                            displayId: ext.display_id,
                            control: "brightness",
                            value: val,
                          }).catch(() => {});
                        }}
                        className="w-full h-1.5 accent-[var(--mac-accent)] cursor-pointer"
                      />
                    </div>
                  )}
                </div>
              );
            })}

          {/* AirPods Row (shown only when connected) */}
          {(() => {
            const connectedAirpods = airpods?.devices.find((d) => d.connected);
            if (!connectedAirpods) return null;
            const parts: string[] = [];
            if (connectedAirpods.battery_main !== null) {
              parts.push(`${connectedAirpods.battery_main}%`);
            } else {
              if (connectedAirpods.battery_left !== null) parts.push(`L ${connectedAirpods.battery_left}%`);
              if (connectedAirpods.battery_right !== null) parts.push(`R ${connectedAirpods.battery_right}%`);
              if (connectedAirpods.battery_case !== null) parts.push(`${t("盒")} ${connectedAirpods.battery_case}%`);
            }
            return (
              <button
                onClick={() => openMain("airpods")}
                className="w-full flex items-center justify-between gap-2 px-2.5 py-2 hover:bg-[var(--mac-hover)] transition text-left cursor-pointer"
              >
                <div className="flex items-center gap-2 min-w-0">
                  <span className="w-6 h-6 rounded-full bg-[var(--mac-accent-soft)] text-[var(--mac-accent)] flex items-center justify-center shrink-0">
                    <Headphones className="w-3.5 h-3.5" />
                  </span>
                  <span className="text-[12px] font-medium truncate">{connectedAirpods.name}</span>
                </div>
                <div className="flex items-center gap-1.5 text-[10.5px] text-[var(--mac-text-secondary)] tabular-nums shrink-0">
                  <span>{parts.length > 0 ? parts.join(" · ") : t("已连接")}</span>
                  <ChevronRight className="w-3.5 h-3.5 text-[var(--mac-text-tertiary)]" />
                </div>
              </button>
            );
          })()}
        </div>

        {/* Developer Services & AI Quotas Grouped Tile */}
        <div className="mac-popover-tile divide-y divide-[var(--mac-divider)] overflow-hidden">
          {/* AI Quotas Section */}
          <div
            onClick={() => openMain("ai")}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => e.key === "Enter" && openMain("ai")}
            className="px-2.5 py-2 hover:bg-[var(--mac-hover)] transition cursor-pointer"
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <span className="w-5 h-5 rounded-[6px] bg-[var(--mac-purple-soft)] text-[var(--mac-purple)] flex items-center justify-center">
                  <Bot className="w-3 h-3" />
                </span>
                <span className="text-[12px] font-medium">{t("AI 剩余额度")}</span>
              </div>
              <ChevronRight className="w-3.5 h-3.5 text-[var(--mac-text-tertiary)]" />
            </div>

            {devStatus.quotas === null ? (
              <div className="mt-1.5 pl-7 text-[11px] text-[var(--mac-text-tertiary)]">
                {t("同步中…")}
              </div>
            ) : aiItems.length === 0 ? (
              <div className="mt-1.5 pl-7 text-[11px] text-[var(--mac-text-tertiary)]">
                {t("暂不可用")}
              </div>
            ) : (
              <div className="mt-2 pl-7 divide-y divide-[var(--mac-divider)]">
                {aiItems.map((item, idx) => (
                  <div
                    key={item.label}
                    className={`flex items-start gap-2 ${idx > 0 ? "pt-1.5" : ""} ${
                      idx < aiItems.length - 1 ? "pb-1.5" : ""
                    }`}
                  >
                    <span className="w-[58px] shrink-0 text-[11px] font-medium text-[var(--mac-text-secondary)] truncate leading-[16px]">
                      {item.label}
                    </span>
                    <div className="flex-1 min-w-0 space-y-1 tabular-nums">
                      {item.windows.map((w) => (
                        <div
                          key={w.key}
                          className="flex items-center justify-between gap-2 text-[11px] leading-[16px]"
                        >
                          <span className="inline-flex items-center gap-1 shrink-0">
                            <span
                              className="w-1.5 h-1.5 rounded-full shrink-0"
                              style={{ background: quotaColor(w.pct) }}
                            />
                            <span className="w-[20px] text-[var(--mac-text-tertiary)]">
                              {w.label}
                            </span>
                            <span className="w-[32px] text-right font-medium">
                              {w.pct !== null ? `${Math.round(w.pct)}%` : "-"}
                            </span>
                          </span>
                          {w.resetText && w.resetText !== "-" && (
                            <span
                              title={w.resetTitle}
                              className="inline-flex items-center justify-end gap-1 min-w-0 text-[10px] text-[var(--mac-text-tertiary)] truncate"
                            >
                              <Clock className="w-2.5 h-2.5 shrink-0 opacity-75" />
                              <span className="truncate">{w.resetText}</span>
                            </span>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Docker Engine Row */}
          <div
            onClick={() => openMain("docker")}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => e.key === "Enter" && openMain("docker")}
            className="flex items-center justify-between gap-2 px-2.5 py-2 hover:bg-[var(--mac-hover)] transition cursor-pointer"
          >
            <div className="flex items-center gap-2 min-w-0">
              <span
                className="w-5 h-5 rounded-[6px] flex items-center justify-center shrink-0"
                style={{ background: "rgba(50, 173, 230, 0.16)", color: "var(--mac-teal)" }}
              >
                <Box className="w-3 h-3" />
              </span>
              <div className="min-w-0">
                <div className="text-[12px] font-medium truncate">
                  {docker ? docker.engine_name : "Docker"}
                </div>
                <div className="flex items-center gap-1.5 text-[10.5px] text-[var(--mac-text-secondary)]">
                  {docker === null ? (
                    <span>{t("检测中…")}</span>
                  ) : docker.running ? (
                    <>
                      <span className="w-1.5 h-1.5 rounded-full bg-[var(--mac-green-bar)]" />
                      <span className="tabular-nums">
                        {t("运行中")} · {docker.running_count}/{docker.total} {t("容器")}
                      </span>
                    </>
                  ) : (
                    <>
                      <span className="w-1.5 h-1.5 rounded-full bg-[var(--mac-text-tertiary)]" />
                      <span>{t("已停止")}</span>
                    </>
                  )}
                </div>
              </div>
            </div>

            {docker && (
              <button
                onClick={(e) => handleToggleDocker(e, docker)}
                disabled={togglingDocker}
                className={`px-2.5 py-1 rounded-full text-[11px] font-medium transition cursor-pointer shrink-0 disabled:opacity-50 ${
                  docker.running
                    ? "bg-[var(--mac-btn-bg)] hover:bg-[var(--mac-btn-hover)] text-[var(--mac-text)] shadow-[var(--mac-btn-shadow)]"
                    : "bg-[var(--mac-accent)] hover:bg-[var(--mac-accent-hover)] text-white"
                }`}
              >
                {togglingDocker ? (
                  <Loader2 className="w-3 h-3 animate-spin" />
                ) : docker.running ? (
                  t("停止")
                ) : (
                  t("启动")
                )}
              </button>
            )}
          </div>

          {/* Homebrew Services Row (Expandable) */}
          <div>
            <button
              onClick={() => setBrewExpanded((v) => !v)}
              className="w-full flex items-center justify-between gap-2 px-2.5 py-2 hover:bg-[var(--mac-hover)] transition text-left cursor-pointer"
            >
              <div className="flex items-center gap-2 min-w-0">
                <span className="w-5 h-5 rounded-[6px] bg-[var(--mac-orange-soft)] text-[var(--mac-orange)] flex items-center justify-center shrink-0">
                  <Package className="w-3 h-3" />
                </span>
                <span className="text-[12px] font-medium truncate">{t("Homebrew 服务")}</span>
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                <span className="text-[10.5px] px-1.5 py-0.5 rounded-full bg-[var(--mac-track)] text-[var(--mac-text-secondary)] tabular-nums">
                  {devStatus.services === null
                    ? t("检测中…")
                    : services.length === 0
                    ? t("暂无服务")
                    : `${runningBrewCount}/${services.length} ${t("运行中")}`}
                </span>
                <ChevronRight
                  className={`w-3.5 h-3.5 text-[var(--mac-text-tertiary)] transition-transform duration-150 ${
                    brewExpanded ? "rotate-90" : ""
                  }`}
                />
              </div>
            </button>

            {brewExpanded && (
              <div className="border-t border-[var(--mac-divider)] px-2.5 py-1.5 space-y-1 max-h-36 overflow-y-auto">
                {services.length === 0 ? (
                  <div className="py-1.5 text-center text-[11px] text-[var(--mac-text-tertiary)]">
                    {t("暂无服务")}
                  </div>
                ) : (
                  services.slice(0, 12).map((svc) => {
                    const running = svc.status === "started";
                    const busy = Boolean(togglingBrew[svc.name]);
                    return (
                      <div
                        key={svc.name}
                        className="flex items-center justify-between gap-2 py-1 px-1 rounded-md hover:bg-[var(--mac-hover)]"
                      >
                        <span className="flex items-center gap-1.5 min-w-0 text-[11.5px]">
                          <span
                            className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                              running ? "bg-[var(--mac-green-bar)]" : "bg-[var(--mac-text-tertiary)]"
                            }`}
                          />
                          <span className="truncate">{svc.name}</span>
                        </span>
                        <button
                          onClick={(e) => handleToggleBrew(e, svc)}
                          disabled={busy}
                          className="px-2 py-0.5 rounded-full text-[10.5px] font-medium bg-[var(--mac-btn-bg)] hover:bg-[var(--mac-btn-hover)] text-[var(--mac-text)] shadow-[var(--mac-btn-shadow)] transition cursor-pointer shrink-0 disabled:opacity-50"
                        >
                          {busy ? (
                            <Loader2 className="w-2.5 h-2.5 animate-spin" />
                          ) : running ? (
                            t("停止")
                          ) : (
                            t("启动")
                          )}
                        </button>
                      </div>
                    );
                  })
                )}
                <button
                  onClick={() => openMain("homebrew")}
                  className="w-full pt-1 pb-0.5 text-center text-[11px] font-medium text-[var(--mac-accent)] hover:underline cursor-pointer"
                >
                  {t("打开 Homebrew 管理")}
                </button>
              </div>
            )}
          </div>
        </div>

        {/* Native macOS Footer Bar */}
        <footer className="pt-1.5 border-t border-[var(--mac-divider)] flex items-center justify-between gap-2">
          <button
            onClick={() => openMain()}
            className="px-2 py-1 rounded-md text-[11.5px] font-medium text-[var(--mac-text)] hover:bg-[var(--mac-hover)] transition cursor-pointer"
          >
            {t("打开主控制台")}
          </button>

          <div className="flex items-center gap-1">
            <button
              onClick={() => invoke("open_settings_window").catch(() => {})}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11.5px] text-[var(--mac-text-secondary)] hover:text-[var(--mac-text)] hover:bg-[var(--mac-hover)] transition cursor-pointer"
            >
              <Settings className="w-3 h-3" />
              <span>{t("设置")}</span>
            </button>
            <button
              onClick={() => invoke("quit_app").catch(() => {})}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11.5px] text-[var(--mac-text-secondary)] hover:text-[var(--mac-red)] hover:bg-[var(--mac-hover)] transition cursor-pointer"
            >
              <Power className="w-3 h-3" />
              <span>{t("退出")}</span>
            </button>
          </div>
        </footer>
      </div>
    </div>
  );
};
