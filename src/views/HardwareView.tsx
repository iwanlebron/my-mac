import { useI18n } from "../i18n";
import React, { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { Activity, BatteryCharging, ChevronRight, Cpu, Fan, Gauge, HardDrive, MemoryStick, Monitor, Thermometer, Zap } from "lucide-react";
import { SystemSnapshot } from "../types";
import { AreaSparkline } from "../components/AreaSparkline";
import { formatBytes, formatSpeed, formatUptime } from "../utils/format";

interface DiskHistoryEntry {
  timestamp_ms: number;
  read_bytes_per_sec: number;
  write_bytes_per_sec: number;
}

type DiskBenchProgress =
  | { phase: "running"; read_mbps: number; write_mbps: number }
  | { phase: "done"; result: DiskHistoryEntry }
  | { phase: "error"; error: string };

interface HardwareViewProps {
  history: SystemSnapshot[];
  onOpenProcesses?: () => void;
}

export const HardwareView: React.FC<HardwareViewProps> = ({ history, onOpenProcesses }) => {
  const { t, locale } = useI18n();
  const latest = history[history.length - 1];
  const [diskHistory, setDiskHistory] = useState<DiskHistoryEntry[]>([]);
  const [diskPhase, setDiskPhase] = useState<"idle" | "running" | "error">("idle");
  const [diskError, setDiskError] = useState<string | null>(null);
  const [diskLive, setDiskLive] = useState<{ read_mbps: number; write_mbps: number } | null>(null);

  const loadDiskHistory = async () => {
    try {
      setDiskHistory(await invoke<DiskHistoryEntry[]>("get_disk_history"));
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    loadDiskHistory();
    const unlistenPromise = listen<DiskBenchProgress>("diskbench://progress", (event) => {
      const p = event.payload;
      if (p.phase === "running") {
        setDiskPhase("running");
        setDiskLive({ read_mbps: p.read_mbps, write_mbps: p.write_mbps });
      } else if (p.phase === "done") {
        setDiskPhase("idle");
        setDiskLive(null);
        setDiskHistory((prev) => [p.result, ...prev].slice(0, 5));
      } else {
        setDiskPhase("error");
        setDiskError(p.error);
      }
    });
    return () => {
      unlistenPromise.then((u) => u());
    };
  }, []);

  const startDiskBench = async () => {
    setDiskError(null);
    setDiskPhase("running");
    setDiskLive(null);
    try {
      await invoke("start_disk_bench");
    } catch (err) {
      setDiskPhase("error");
      setDiskError(String(err));
    }
  };

  if (!latest) {
    return (
      <div className="flex h-full items-center justify-center text-[var(--mac-text-secondary)] text-sm">
        {t("正在采集 Apple Silicon 硬件指标...")}
      </div>
    );
  }

  const cpuSeries = history.map((s) => s.cpu.total_usage);
  const memSeries = history.map((s) => s.memory.usage_percent);
  const gpuSeries = history.map((s) => s.gpu.device_utilization);
  const tempSeries = history.map((s) => s.thermal_power?.soc_temp_avg_c ?? 0);
  const diskReadSeries = history.map((s) => s.disk.read_bytes_per_sec / 1_048_576);
  const diskWriteSeries = history.map((s) => s.disk.write_bytes_per_sec / 1_048_576);
  const tp = latest.thermal_power;

  const mem = latest.memory;
  const totalMem = Math.max(mem.total_bytes, 1);
  const appPct = (mem.app_bytes / totalMem) * 100;
  const wiredPct = (mem.wired_bytes / totalMem) * 100;
  const compPct = (mem.compressed_bytes / totalMem) * 100;
  const cachedPct = Math.min(
    (mem.cached_bytes / totalMem) * 100,
    Math.max(0, 100 - appPct - wiredPct - compPct),
  );

  const pressureStyle =
    mem.pressure_level === "critical"
      ? { background: "var(--mac-red-soft)", color: "var(--mac-red)" }
      : mem.pressure_level === "warn"
        ? { background: "var(--mac-orange-soft)", color: "var(--mac-orange)" }
        : { background: "var(--mac-green-soft)", color: "var(--mac-green)" };

  const eCoresCount = latest.cpu.e_cores;
  const pCoresCount = latest.cpu.p_cores;
  const hasSplit =
    eCoresCount > 0 && pCoresCount > 0 && eCoresCount + pCoresCount === latest.cpu.per_core_usage.length;

  return (
    <div className="space-y-4 pb-6">
      {/* Top macOS System Information Strip */}
      <div className="grid grid-cols-4 gap-3">
        <div className="mac-card px-4 py-3">
          <div className="text-[11px] font-medium text-[var(--mac-text-secondary)]">{t("处理器芯片")}</div>
          <div className="mt-0.5 text-[14px] font-semibold text-[var(--mac-text)] truncate">
            {latest.cpu.brand}
          </div>
          <div className="text-[11px] text-[var(--mac-text-tertiary)] tabular-nums">
            {pCoresCount} {t("性能核")} + {eCoresCount} {t("能效核")}
          </div>
        </div>
        <div className="mac-card px-4 py-3">
          <div className="text-[11px] font-medium text-[var(--mac-text-secondary)]">{t("系统负载 (1 / 5 / 15m)")}</div>
          <div className="mt-0.5 text-[14px] font-semibold text-[var(--mac-text)] tabular-nums">
            {latest.cpu.load_avg.map((v) => v.toFixed(2)).join(" · ")}
          </div>
          <div className="text-[11px] text-[var(--mac-text-tertiary)]">
            {t("已运行")} {formatUptime(latest.cpu.uptime_secs, locale)}
          </div>
        </div>
        <div className="mac-card px-4 py-3">
          <div className="text-[11px] font-medium text-[var(--mac-text-secondary)]">{t("网络接口 / 局域网 IP")}</div>
          <div className="mt-0.5 text-[14px] font-semibold text-[var(--mac-text)] tabular-nums">
            {latest.network.local_ipv4}
          </div>
          <div className="text-[11px] text-[var(--mac-text-tertiary)] tabular-nums">
            {latest.network.interface_name} · ↓ {formatSpeed(latest.network.rx_bytes_per_sec)}
          </div>
        </div>
        <div className="mac-card px-4 py-3">
          <div className="text-[11px] font-medium text-[var(--mac-text-secondary)]">{t("图形处理器")}</div>
          <div className="mt-0.5 text-[14px] font-semibold text-[var(--mac-text)] truncate">
            {latest.gpu.model}
          </div>
          <div className="text-[11px] text-[var(--mac-text-tertiary)] tabular-nums">
            {t("活跃显存")} {formatBytes(latest.gpu.in_use_memory_bytes)}
          </div>
        </div>
      </div>

      {/* Main 2-column grid */}
      <div className="grid grid-cols-12 gap-4">
        {/* CPU Card */}
        <div className="col-span-7 mac-card p-4">
          <div className="flex items-center justify-between mb-3">
            <div className="flex items-center gap-2.5">
              <div
                className="p-1.5 rounded-lg"
                style={{ background: "var(--mac-green-soft)", color: "var(--mac-green)" }}
              >
                <Cpu className="w-4 h-4" />
              </div>
              <div>
                <h2 className="text-[13px] font-semibold text-[var(--mac-text)]">{t("CPU 处理器")}</h2>
                <p className="text-[11px] text-[var(--mac-text-secondary)] tabular-nums">
                  {t("性能核均值")} {latest.cpu.p_core_avg.toFixed(0)}% · {t("能效核均值")} {latest.cpu.e_core_avg.toFixed(0)}%
                </p>
              </div>
            </div>
            <div
              className="text-2xl font-semibold tabular-nums"
              style={{ color: "var(--mac-green)" }}
            >
              {latest.cpu.total_usage.toFixed(1)}%
            </div>
          </div>

          <AreaSparkline series={[{ data: cpuSeries, color: "#34c759" }]} max={100} height={74} />

          <div className="mt-3 pt-3 border-t border-[var(--mac-divider)]">
            <div className="flex items-center justify-between text-[11px] text-[var(--mac-text-secondary)] mb-2">
              <span>{t("各核心实时负载")}</span>
              {hasSplit && (
                <div className="flex items-center gap-3">
                  <span className="flex items-center gap-1.5">
                    <span className="w-2 h-2 rounded-full" style={{ background: "var(--mac-accent)" }} /> {t("能效核 (E)")}
                  </span>
                  <span className="flex items-center gap-1.5">
                    <span className="w-2 h-2 rounded-full" style={{ background: "var(--mac-green-bar)" }} /> {t("性能核 (P)")}
                  </span>
                </div>
              )}
            </div>
            <div className="grid grid-cols-7 max-[1110px]:grid-cols-5 gap-1.5">
              {latest.cpu.per_core_usage.map((val, idx) => {
                const isE = hasSplit && idx < eCoresCount;
                const label = hasSplit ? (isE ? `E${idx + 1}` : `P${idx - eCoresCount + 1}`) : `C${idx + 1}`;
                return (
                  <div key={idx} className="mac-subcard px-2 py-1.5">
                    <div className="flex items-center justify-between text-[10px] text-[var(--mac-text-secondary)] tabular-nums">
                      <span>{label}</span>
                      <span className="text-[var(--mac-text)] font-medium">{val.toFixed(0)}%</span>
                    </div>
                    <div
                      className="mt-1 h-1.5 w-full rounded-full overflow-hidden"
                      style={{ background: "var(--mac-track)" }}
                    >
                      <div
                        className="h-full rounded-full transition-all duration-300"
                        style={{
                          width: `${Math.min(100, val)}%`,
                          background: isE ? "var(--mac-accent)" : "var(--mac-green-bar)",
                        }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>

        {/* Memory Card */}
        <div className="col-span-5 mac-card p-4 flex flex-col justify-between">
          <div>
            <div className="flex flex-wrap items-center justify-between gap-1 mb-3">
              <div className="flex items-center gap-2.5">
                <div
                  className="p-1.5 rounded-lg"
                  style={{ background: "var(--mac-accent-soft)", color: "var(--mac-accent)" }}
                >
                  <MemoryStick className="w-4 h-4" />
                </div>
                <div>
                  <h2 className="text-[13px] font-semibold text-[var(--mac-text)]">{t("统一内存")}</h2>
                  <p className="text-[11px] text-[var(--mac-text-secondary)] tabular-nums">
                    {formatBytes(mem.used_bytes)} / {formatBytes(mem.total_bytes)}
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <span className="px-2 py-0.5 text-[10px] font-medium rounded-full" style={pressureStyle}>
                  {mem.pressure_level === "normal" ? t("压力正常") : mem.pressure_level === "warn" ? t("压力偏高") : t("压力紧缺")}
                </span>
                <span
                  className="text-xl font-semibold tabular-nums"
                  style={{ color: "var(--mac-accent)" }}
                >
                  {mem.usage_percent.toFixed(1)}%
                </span>
              </div>
            </div>

            <AreaSparkline series={[{ data: memSeries, color: "#007aff" }]} max={100} height={64} />

            {/* Activity Monitor Segmented Bar */}
            <div className="mt-3">
              <div
                className="h-2.5 w-full rounded-full overflow-hidden flex"
                style={{ background: "var(--mac-track)" }}
              >
                <div
                  style={{ width: `${appPct}%`, background: "var(--mac-accent)" }}
                  className="h-full transition-all duration-300"
                  title={t("App 内存")}
                />
                <div
                  style={{ width: `${wiredPct}%`, background: "var(--mac-orange-bar)" }}
                  className="h-full transition-all duration-300"
                  title={t("联动内存")}
                />
                <div
                  style={{ width: `${compPct}%`, background: "var(--mac-purple-bar)" }}
                  className="h-full transition-all duration-300"
                  title={t("已压缩")}
                />
                <div
                  style={{ width: `${cachedPct}%`, background: "var(--mac-text-tertiary)" }}
                  className="h-full opacity-55 transition-all duration-300"
                  title={t("缓存文件")}
                />
              </div>
              <div className="mt-3 grid grid-cols-2 gap-y-2 gap-x-3 text-xs [&>div]:gap-1 [&>div]:flex-wrap [&>div]:max-[1240px]:flex-col [&>div]:max-[1240px]:items-start [&>div>span]:whitespace-nowrap">
                <div className="flex items-center justify-between">
                  <span className="flex items-center gap-1.5 text-[var(--mac-text-secondary)]">
                    <span className="w-2 h-2 rounded-full" style={{ background: "var(--mac-accent)" }} /> {t("App 内存")}
                  </span>
                  <span className="font-medium text-[var(--mac-text)] tabular-nums">
                    {formatBytes(mem.app_bytes)}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="flex items-center gap-1.5 text-[var(--mac-text-secondary)]">
                    <span className="w-2 h-2 rounded-full" style={{ background: "var(--mac-orange-bar)" }} /> {t("联动")}
                  </span>
                  <span className="font-medium text-[var(--mac-text)] tabular-nums">
                    {formatBytes(mem.wired_bytes)}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="flex items-center gap-1.5 text-[var(--mac-text-secondary)]">
                    <span className="w-2 h-2 rounded-full" style={{ background: "var(--mac-purple-bar)" }} /> {t("已压缩")}
                  </span>
                  <span className="font-medium text-[var(--mac-text)] tabular-nums">
                    {formatBytes(mem.compressed_bytes)}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="flex items-center gap-1.5 text-[var(--mac-text-secondary)]">
                    <span className="w-2 h-2 rounded-full opacity-60" style={{ background: "var(--mac-text-tertiary)" }} /> {t("缓存文件")}
                  </span>
                  <span className="font-medium text-[var(--mac-text)] tabular-nums">
                    {formatBytes(mem.cached_bytes)}
                  </span>
                </div>
              </div>
            </div>
          </div>

          <div className="mt-3 pt-2.5 border-t border-[var(--mac-divider)] flex items-center justify-between text-xs text-[var(--mac-text-secondary)]">
            <span>{t("Swap 交换空间")}</span>
            <span className="tabular-nums font-medium text-[var(--mac-text)]">
              {formatBytes(mem.swap_used_bytes)} / {formatBytes(mem.swap_total_bytes)}
            </span>
          </div>
        </div>

        {/* GPU Card */}
        <div className="col-span-5 mac-card p-4">
          <div className="flex items-center justify-between mb-3">
            <div className="flex items-center gap-2.5">
              <div
                className="p-1.5 rounded-lg"
                style={{ background: "var(--mac-purple-soft)", color: "var(--mac-purple)" }}
              >
                <Monitor className="w-4 h-4" />
              </div>
              <div>
                <h2 className="text-[13px] font-semibold text-[var(--mac-text)]">{t("GPU 图形引擎")}</h2>
                <p className="text-[11px] text-[var(--mac-text-secondary)]">{latest.gpu.model}</p>
              </div>
            </div>
            <div
              className="text-2xl font-semibold tabular-nums"
              style={{ color: "var(--mac-purple)" }}
            >
              {latest.gpu.device_utilization.toFixed(0)}%
            </div>
          </div>

          <AreaSparkline series={[{ data: gpuSeries, color: "#af52de" }]} max={100} height={64} />

          <div className="mt-3 space-y-2.5 text-xs">
            {[
              { label: t("渲染器 (Renderer)"), val: latest.gpu.renderer_utilization, color: "var(--mac-purple-bar)" },
              { label: t("分块器 (Tiler)"), val: latest.gpu.tiler_utilization, color: "var(--mac-accent)" },
            ].map((item) => (
              <div key={item.label}>
                <div className="flex justify-between text-[var(--mac-text-secondary)] mb-1">
                  <span>{item.label}</span>
                  <span className="tabular-nums font-medium text-[var(--mac-text)]">{item.val.toFixed(0)}%</span>
                </div>
                <div className="h-1.5 rounded-full overflow-hidden" style={{ background: "var(--mac-track)" }}>
                  <div className="h-full rounded-full" style={{ width: `${item.val}%`, background: item.color }} />
                </div>
              </div>
            ))}
            <div className="pt-2 border-t border-[var(--mac-divider)] flex justify-between text-[var(--mac-text-secondary)]">
              <span>{t("GPU 活跃 / 已分配显存")}</span>
              <span className="tabular-nums font-medium text-[var(--mac-text)]">
                {formatBytes(latest.gpu.in_use_memory_bytes)} / {formatBytes(latest.gpu.alloc_memory_bytes)}
              </span>
            </div>
          </div>
        </div>

        {/* Disk Card */}
        <div className="col-span-7 mac-card p-4">
          <div className="flex items-center justify-between mb-3">
            <div className="flex items-center gap-2.5">
              <div
                className="p-1.5 rounded-lg"
                style={{ background: "var(--mac-orange-soft)", color: "var(--mac-orange)" }}
              >
                <HardDrive className="w-4 h-4" />
              </div>
              <div>
                <h2 className="text-[13px] font-semibold text-[var(--mac-text)]">{t("磁盘存储与实时 I/O")}</h2>
                <p className="text-[11px] text-[var(--mac-text-secondary)]">{t("APFS 容器去重 · 实时吞吐速率")}</p>
              </div>
            </div>
            <div className="flex flex-wrap justify-end gap-x-4 text-xs font-medium tabular-nums whitespace-nowrap">
              <span style={{ color: "var(--mac-green)" }}>{t("读")} {formatSpeed(latest.disk.read_bytes_per_sec)}</span>
              <span style={{ color: "var(--mac-orange)" }}>{t("写")} {formatSpeed(latest.disk.write_bytes_per_sec)}</span>
            </div>
          </div>

          <AreaSparkline
            series={[
              { data: diskReadSeries, color: "#34c759", fillOpacity: 0.22 },
              { data: diskWriteSeries, color: "#ff9500", fillOpacity: 0.22 },
            ]}
            height={58}
          />

          <div className="mt-3 space-y-2">
            {latest.disk.volumes.map((vol) => (
              <div key={vol.mount_point} className="mac-subcard p-2.5">
                <div className="flex items-center justify-between text-xs mb-1.5">
                  <div className="flex items-center gap-2">
                    <span className="font-semibold text-[var(--mac-text)]">{vol.name}</span>
                    <span className="text-[10px] px-1.5 py-0.5 rounded bg-[var(--mac-hover)] text-[var(--mac-text-secondary)]">
                      {vol.mount_point}
                    </span>
                  </div>
                  <span className="tabular-nums text-[var(--mac-text-secondary)]">
                    {t("可用")} <strong className="text-[var(--mac-text)]">{formatBytes(vol.available_bytes)}</strong> / {formatBytes(vol.total_bytes)}
                  </span>
                </div>
                <div className="h-2 rounded-full overflow-hidden" style={{ background: "var(--mac-track)" }}>
                  <div
                    className="h-full rounded-full"
                    style={{
                      width: `${Math.min(100, vol.usage_percent)}%`,
                      background:
                        vol.usage_percent > 88
                          ? "var(--mac-red-bar)"
                          : vol.usage_percent > 75
                            ? "var(--mac-orange-bar)"
                            : "var(--mac-accent)",
                    }}
                  />
                </div>
              </div>
            ))}
          </div>

          {/* Disk benchmark */}
          <div className="mt-3 pt-3 border-t border-[var(--mac-divider)]">
            <div className="flex items-center justify-between gap-2 mb-2">
              <div className="flex items-center gap-2">
                <Gauge className="w-3.5 h-3.5" style={{ color: "var(--mac-orange)" }} />
                <span className="text-xs font-semibold text-[var(--mac-text)]">{t("磁盘测速")}</span>
                <span className="text-[10px] text-[var(--mac-text-tertiary)] truncate">
                  {t("顺序读写基准测试（临时文件，自动清理）")}
                </span>
              </div>
              <button
                onClick={startDiskBench}
                disabled={diskPhase === "running"}
                className="mac-btn-secondary shrink-0"
              >
                {diskPhase === "running" ? t("磁盘测速中...") : t("开始磁盘测速")}
              </button>
            </div>

            {diskPhase === "error" && diskError && (
              <div
                className="mb-2 text-[11px] px-2 py-1.5 rounded-lg"
                style={{ background: "var(--mac-red-soft)", color: "var(--mac-red)" }}
              >
                {diskError}
              </div>
            )}

            {diskPhase === "running" && diskLive && (
              <div className="mb-2 flex items-center gap-4 text-xs tabular-nums">
                <span style={{ color: "var(--mac-green)" }}>
                  {t("顺序读")} {diskLive.read_mbps.toFixed(0)} MB/s
                </span>
                <span style={{ color: "var(--mac-orange)" }}>
                  {t("顺序写")} {diskLive.write_mbps.toFixed(0)} MB/s
                </span>
              </div>
            )}

            {diskHistory.length === 0 ? (
              <div className="text-[11px] text-[var(--mac-text-tertiary)] py-1">
                {t("暂无磁盘测速记录")}
              </div>
            ) : (
              <div className="grid grid-cols-5 gap-2">
                {diskHistory.map((item) => (
                  <div key={item.timestamp_ms} className="mac-subcard px-2 py-1.5 text-[10px] tabular-nums">
                    <div className="text-[var(--mac-text-tertiary)] mb-0.5">
                      {new Date(item.timestamp_ms).toLocaleTimeString(locale)}
                    </div>
                    <div className="font-semibold" style={{ color: "var(--mac-green)" }}>
                      ↓ {formatBytes(item.read_bytes_per_sec)}/s
                    </div>
                    <div className="font-semibold" style={{ color: "var(--mac-orange)" }}>
                      ↑ {formatBytes(item.write_bytes_per_sec)}/s
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Thermal, Fans, Power & Battery Health */}
      {tp && (
        <div className="grid grid-cols-12 gap-4">
          {/* SoC Temperature, Fans & Live Watts */}
          <div className={`${tp.has_battery ? "col-span-7" : "col-span-12"} mac-card p-4`}>
            <div className="flex items-center justify-between mb-3">
              <div className="flex items-center gap-2.5">
                <div
                  className="p-1.5 rounded-lg"
                  style={{
                    background:
                      tp.soc_temp_avg_c >= 78
                        ? "var(--mac-red-soft)"
                        : tp.soc_temp_avg_c >= 62
                          ? "var(--mac-orange-soft)"
                          : "var(--mac-green-soft)",
                    color:
                      tp.soc_temp_avg_c >= 78
                        ? "var(--mac-red)"
                        : tp.soc_temp_avg_c >= 62
                          ? "var(--mac-orange)"
                          : "var(--mac-green)",
                  }}
                >
                  <Thermometer className="w-4 h-4" />
                </div>
                <div>
                  <h2 className="text-[13px] font-semibold text-[var(--mac-text)]">{t("芯片温度、风扇与实时功耗")}</h2>
                  <p className="text-[11px] text-[var(--mac-text-secondary)] tabular-nums">
                    {t("SoC 热点峰值")} {tp.soc_temp_max_c.toFixed(1)}°C · {t("整机功耗")} {tp.system_power_watts.toFixed(1)} W
                    {tp.adapter_input_watts > 0.5 ? ` · ${t("输入")} ${tp.adapter_input_watts.toFixed(1)} W` : ""}
                  </p>
                </div>
              </div>
              <div className="text-right tabular-nums">
                <div
                  className="text-2xl font-semibold"
                  style={{
                    color:
                      tp.soc_temp_avg_c >= 78
                        ? "var(--mac-red)"
                        : tp.soc_temp_avg_c >= 62
                          ? "var(--mac-orange)"
                          : "var(--mac-green)",
                  }}
                >
                  {tp.soc_temp_avg_c.toFixed(1)}°C
                </div>
              </div>
            </div>

            <AreaSparkline series={[{ data: tempSeries, color: "#ff9500" }]} max={105} height={54} />

            <div className="mt-3 pt-3 border-t border-[var(--mac-divider)] grid grid-cols-2 gap-3">
              {tp.fans.length > 0 ? (
                tp.fans.map((fan) => {
                  const pct = fan.max_rpm > 0 ? Math.min(100, (fan.rpm / fan.max_rpm) * 100) : 0;
                  return (
                    <div key={fan.id} className="mac-subcard p-2.5 text-xs">
                      <div className="flex items-center justify-between mb-1.5">
                        <span className="flex items-center gap-1.5 text-[var(--mac-text-secondary)]">
                          <Fan className={`w-3.5 h-3.5 ${fan.rpm >= 100 ? "animate-spin" : ""}`} />
                          {t("风扇 #")}{fan.id}
                        </span>
                        <span className="font-medium tabular-nums text-[var(--mac-text)]">
                          {fan.rpm < 50 ? t("静音停转") : `${Math.round(fan.rpm)} RPM`}
                        </span>
                      </div>
                      <div className="h-1.5 rounded-full overflow-hidden" style={{ background: "var(--mac-track)" }}>
                        <div
                          className="h-full rounded-full transition-all duration-300"
                          style={{ width: `${pct}%`, background: "var(--mac-accent)" }}
                        />
                      </div>
                    </div>
                  );
                })
              ) : (
                <div className="col-span-2 mac-subcard px-3 py-2 text-xs text-[var(--mac-text-secondary)]">
                  {t("无风扇静音散热机型")}
                </div>
              )}
            </div>
          </div>

          {/* Battery Health & Adapter Power */}
          {tp.has_battery && (
            <div className="col-span-5 mac-card p-4 flex flex-col justify-between">
              <div>
                <div className="flex items-center justify-between mb-3">
                  <div className="flex items-center gap-2.5">
                    <div
                      className="p-1.5 rounded-lg"
                      style={{ background: "var(--mac-green-soft)", color: "var(--mac-green)" }}
                    >
                      <BatteryCharging className="w-4 h-4" />
                    </div>
                    <div>
                      <h2 className="text-[13px] font-semibold text-[var(--mac-text)]">{t("电池健康与供电")}</h2>
                      <p className="text-[11px] text-[var(--mac-text-secondary)]">
                        {tp.is_charging
                          ? t("正在充电")
                          : tp.external_connected
                            ? t("外接电源供电")
                            : t("电池独立供电")}
                      </p>
                    </div>
                  </div>
                  <div className="text-2xl font-semibold tabular-nums" style={{ color: "var(--mac-green)" }}>
                    {tp.charge_percent}%
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2.5 text-xs">
                  <div className="mac-subcard p-2.5">
                    <div className="text-[10px] text-[var(--mac-text-secondary)]">{t("电池最大容量 (健康度)")}</div>
                    <div className="mt-0.5 text-base font-semibold text-[var(--mac-text)] tabular-nums">
                      {tp.health_percent != null ? `${tp.health_percent}%` : "-"}
                      <span className="ml-1.5 text-[10px] font-normal text-[var(--mac-text-tertiary)]">
                        {tp.battery_condition}
                      </span>
                    </div>
                  </div>
                  <div className="mac-subcard p-2.5">
                    <div className="text-[10px] text-[var(--mac-text-secondary)]">{t("电池循环次数")}</div>
                    <div className="mt-0.5 text-base font-semibold text-[var(--mac-text)] tabular-nums">
                      {tp.cycle_count}{locale === "zh-CN" && " 次"}
                    </div>
                  </div>
                  <div className="mac-subcard p-2.5">
                    <div className="text-[10px] text-[var(--mac-text-secondary)]">{t("电池温度")}</div>
                    <div className="mt-0.5 text-sm font-semibold text-[var(--mac-text)] tabular-nums">
                      {tp.battery_temp_c != null ? `${tp.battery_temp_c.toFixed(1)}°C` : "-"}
                    </div>
                  </div>
                  <div className="mac-subcard p-2.5">
                    <div className="text-[10px] text-[var(--mac-text-secondary)]">{t("整机实时功耗")}</div>
                    <div className="mt-0.5 text-sm font-semibold tabular-nums flex items-center gap-1" style={{ color: "var(--mac-orange)" }}>
                      <Zap className="w-3.5 h-3.5" /> {tp.system_power_watts.toFixed(1)} W
                    </div>
                  </div>
                </div>
              </div>

              <div className="mt-3 pt-2.5 border-t border-[var(--mac-divider)] flex items-center justify-between text-[11px] text-[var(--mac-text-secondary)]">
                <span className="truncate">{tp.adapter_name ?? t("未连接电源适配器")}</span>
                {tp.adapter_watts != null && (
                  <span className="tabular-nums font-medium text-[var(--mac-text)] shrink-0 ml-2">
                    {t("握手")} {tp.adapter_watts}W
                  </span>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Top Processes */}
      <div className="mac-card p-4">
        <div className="flex items-center justify-between mb-3">
          <div className="flex items-center gap-2">
            <Activity className="w-4 h-4" style={{ color: "var(--mac-accent)" }} />
            <h3 className="text-[13px] font-semibold text-[var(--mac-text)]">{t("活跃高负载进程 (Top 6)")}</h3>
          </div>
          {onOpenProcesses && (
            <button
              onClick={onOpenProcesses}
              className="inline-flex items-center gap-1 text-[11.5px] font-medium text-[var(--mac-accent)] hover:underline cursor-pointer"
            >
              <span>{t("查看全部进程")}</span>
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
        <div className="grid grid-cols-2 gap-2">
          {latest.cpu.top_processes.map((proc) => (
            <div
              key={proc.pid}
              className="mac-subcard flex items-center justify-between px-3 py-2 text-xs"
            >
              <div className="flex items-center gap-2 min-w-0">
                <span className="text-[10px] text-[var(--mac-text-tertiary)] tabular-nums w-12">
                  #{proc.pid}
                </span>
                <span className="text-[var(--mac-text)] font-medium truncate">{proc.name}</span>
              </div>
              <div className="flex items-center gap-3 shrink-0 tabular-nums">
                <span className="font-semibold w-14 text-right" style={{ color: "var(--mac-green)" }}>
                  {proc.cpu_usage.toFixed(1)}%
                </span>
                <span className="text-[var(--mac-text-secondary)] w-16 text-right">
                  {formatBytes(proc.memory_bytes)}
                </span>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};
