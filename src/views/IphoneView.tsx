import { useI18n } from "../i18n";
import React, { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  BatteryCharging,
  BatteryFull,
  BatteryLow,
  BatteryMedium,
  Cable,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  HardDrive,
  HeartPulse,
  Info,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Smartphone,
  Terminal,
  Wifi,
  Zap,
} from "lucide-react";
import { IphoneDevice, IphoneInstallLogEvent, IphoneSnapshot } from "../types";
import { formatBytes } from "../utils/format";

interface IphoneViewProps {
  snapshot: IphoneSnapshot | null;
  onRefresh: () => Promise<void>;
  refreshing: boolean;
}

function formatUsbSpeed(speed: string | null): string {
  if (!speed) return "—";
  switch (speed) {
    case "super_speed":
      return "USB 3 (5 Gb/s)";
    case "super_speed_plus":
      return "USB 3.2 (10 Gb/s)";
    case "high_speed":
      return "USB 2.0 (480 Mb/s)";
    case "full_speed":
      return "USB 1.1 (12 Mb/s)";
    default:
      return speed.replace(/_/g, " ");
  }
}

function formatTime(ms: number): string {
  if (!ms) return "—";
  return new Date(ms).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

function DetailRow({ label, value, mono = false }: { label: string; value?: string | number | null; mono?: boolean }) {
  if (value === null || value === undefined || value === "") return null;
  return (
    <div className="flex items-center justify-between gap-4 py-2 border-b border-[var(--mac-divider)] last:border-b-0">
      <span className="text-[12px] text-[var(--mac-text-secondary)] shrink-0">{label}</span>
      <span
        className={`text-[12px] font-medium text-[var(--mac-text)] text-right truncate select-text ${
          mono ? "font-mono text-[11px]" : "tabular-nums"
        }`}
        title={String(value)}
      >
        {value}
      </span>
    </div>
  );
}

export const IphoneView: React.FC<IphoneViewProps> = ({ snapshot, onRefresh, refreshing }) => {
  const { t } = useI18n();
  const [selectedUdid, setSelectedUdid] = useState<string | null>(null);
  const [installing, setInstalling] = useState(false);
  const [installLogs, setInstallLogs] = useState<Array<{ line: string; stream: string }>>([]);
  const [logOpen, setLogOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const logEndRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const unlisten = listen<IphoneInstallLogEvent>("iphone://install-log", (ev) => {
      const p = ev.payload;
      setInstallLogs((prev) => [...prev.slice(-200), { line: p.line, stream: p.stream }]);
      if (p.done) {
        setInstalling(false);
        if (p.success) {
          onRefresh();
        }
      }
    });
    return () => {
      unlisten.then((off) => off()).catch(() => {});
    };
  }, [onRefresh]);

  useEffect(() => {
    if (logOpen) {
      logEndRef.current?.scrollIntoView({ behavior: "smooth" });
    }
  }, [installLogs, logOpen]);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 2600);
    return () => clearTimeout(timer);
  }, [toast]);

  const devices = snapshot?.devices ?? [];
  const activeDevice: IphoneDevice | undefined =
    devices.find((d) => d.udid === selectedUdid) ?? devices[0];

  if (!snapshot) {
    return (
      <div className="flex flex-col h-full items-center justify-center gap-3 text-center">
        <RefreshCw className="w-5 h-5 animate-spin text-[var(--mac-text-tertiary)]" />
        <div className="text-[13px] text-[var(--mac-text-secondary)]">
          {t("正在读取 iPhone 信息…")}
        </div>
      </div>
    );
  }

  if (!activeDevice) {
    return (
      <div className="flex h-full items-center justify-center px-4">
        <div className="mac-card p-8 max-w-md w-full text-center space-y-4">
          <div className="w-14 h-14 mx-auto rounded-2xl bg-[var(--mac-grouped)] flex items-center justify-center text-[var(--mac-text-tertiary)]">
            <Smartphone className="w-7 h-7" />
          </div>
          <div className="space-y-1.5">
            <h2 className="text-[16px] font-semibold tracking-tight text-[var(--mac-text)]">
              {t("未连接 iPhone")}
            </h2>
            <p className="text-[12.5px] leading-relaxed text-[var(--mac-text-secondary)]">
              {t("请使用数据线将 iPhone 连接到 Mac")}
            </p>
          </div>
          <div className="pt-1">
            <button
              onClick={onRefresh}
              disabled={refreshing}
              className="mac-btn-primary"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? "animate-spin" : ""}`} />
              <span>{t("重新检测")}</span>
            </button>
          </div>
        </div>
      </div>
    );
  }

  const handleInstall = async () => {
    setInstallLogs([]);
    setLogOpen(true);
    setInstalling(true);
    try {
      await invoke("install_libimobiledevice");
    } catch (e) {
      setInstalling(false);
      setToast(`${t("安装启动失败:")} ${e}`);
    }
  };

  const handleCopyCommand = async () => {
    try {
      await navigator.clipboard.writeText("brew install libimobiledevice");
      setCopied(true);
      setToast(t("已复制命令"));
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  const displayTitle = activeDevice.device_name || activeDevice.product_name || activeDevice.name || "iPhone";
  const modelSubtitle =
    activeDevice.product_name && activeDevice.product_name !== displayTitle
      ? activeDevice.product_name
      : activeDevice.product_type || activeDevice.model_hint || "iPhone";

  const battPct = activeDevice.battery_percent;
  const isCharging = Boolean(activeDevice.is_charging);
  const externalConnected = Boolean(activeDevice.external_connected);

  const healthPct = activeDevice.health_percent;
  const healthTone =
    healthPct === null
      ? { text: "text-[var(--mac-text-secondary)]", bar: "bg-[var(--mac-accent)]", soft: "bg-[var(--mac-accent-soft)]", label: "" }
      : healthPct >= 90
      ? { text: "text-[var(--mac-green)]", bar: "bg-[var(--mac-green-bar)]", soft: "bg-[var(--mac-green-soft)]", label: t("健康状况良好") }
      : healthPct >= 80
      ? { text: "text-[var(--mac-orange)]", bar: "bg-[var(--mac-orange-bar)]", soft: "bg-[var(--mac-orange-soft)]", label: t("建议关注") }
      : { text: "text-[var(--mac-red)]", bar: "bg-[var(--mac-red-bar)]", soft: "bg-[var(--mac-red-soft)]", label: t("建议更换") };

  const battBarColor =
    battPct !== null && battPct <= 20 && !isCharging
      ? "bg-[var(--mac-red-bar)]"
      : isCharging || (battPct !== null && battPct >= 80)
      ? "bg-[var(--mac-green-bar)]"
      : "bg-[var(--mac-accent)]";

  const totalBytes = activeDevice.storage_total_bytes ?? 0;
  const availBytes = activeDevice.storage_available_bytes ?? 0;
  const sysBytes = activeDevice.storage_system_bytes ?? 0;
  const usedDataBytes =
    activeDevice.storage_data_capacity_bytes !== null && activeDevice.storage_available_bytes !== null
      ? Math.max(0, activeDevice.storage_data_capacity_bytes - activeDevice.storage_available_bytes)
      : totalBytes > 0 && availBytes > 0
      ? Math.max(0, totalBytes - availBytes - sysBytes)
      : 0;
  const totalUsedBytes = Math.max(0, totalBytes - availBytes);
  const sysPct = totalBytes > 0 ? Math.min(100, (sysBytes / totalBytes) * 100) : 0;
  const dataPct = totalBytes > 0 ? Math.min(100 - sysPct, (usedDataBytes / totalBytes) * 100) : 0;

  const BatteryIcon = isCharging
    ? BatteryCharging
    : battPct !== null && battPct <= 20
    ? BatteryLow
    : battPct !== null && battPct < 75
    ? BatteryMedium
    : BatteryFull;

  const hasSystemDetails = Boolean(
    activeDevice.product_name ||
      activeDevice.product_type ||
      activeDevice.ios_version ||
      activeDevice.build_version ||
      activeDevice.hardware_model ||
      activeDevice.model_number ||
      activeDevice.activation_state
  );

  const hasNetworkDetails = Boolean(
    activeDevice.wifi_mac || activeDevice.bluetooth_mac || activeDevice.timezone
  );

  const modelRegion = [activeDevice.model_number, activeDevice.region_info].filter(Boolean).join(" / ");

  return (
    <div className="space-y-4 max-w-5xl mx-auto pb-4">
      {/* Multi-device switcher */}
      {devices.length > 1 && (
        <div className="flex items-center justify-between">
          <div className="mac-segmented">
            {devices.map((dev) => {
              const active = dev.udid === activeDevice.udid;
              return (
                <button
                  key={dev.udid}
                  onClick={() => setSelectedUdid(dev.udid)}
                  className={`mac-segment-btn flex items-center gap-1.5 ${
                    active ? "mac-segment-btn-active" : ""
                  }`}
                >
                  <Smartphone className="w-3.5 h-3.5" />
                  <span>{dev.device_name || dev.product_name || dev.name}</span>
                  {dev.battery_percent !== null && (
                    <span className="text-[11px] text-[var(--mac-text-tertiary)] tabular-nums">
                      {dev.battery_percent}%
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Hero Card */}
      <section className="mac-card p-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-4 min-w-0">
            <div
              className={`relative w-14 h-14 rounded-2xl flex items-center justify-center shrink-0 border ${
                isCharging
                  ? "bg-[var(--mac-green-soft)] border-[var(--mac-green-bar)]/30 text-[var(--mac-green)]"
                  : "bg-[var(--mac-accent-soft)] border-[var(--mac-accent)]/20 text-[var(--mac-accent)]"
              }`}
            >
              <Smartphone className="w-7 h-7" />
              {isCharging && (
                <span className="absolute -bottom-1 -right-1 w-5 h-5 rounded-full bg-[var(--mac-green-bar)] text-white flex items-center justify-center shadow-sm">
                  <Zap className="w-3 h-3 fill-current" />
                </span>
              )}
            </div>

            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-[18px] font-semibold tracking-tight text-[var(--mac-text)] truncate">
                  {displayTitle}
                </h2>
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-[var(--mac-green-soft)] text-[var(--mac-green)]">
                  <Cable className="w-3 h-3" />
                  {t("USB 已连接")}
                </span>
                {snapshot.libimobiledevice_installed ? (
                  activeDevice.trusted ? (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-[var(--mac-accent-soft)] text-[var(--mac-accent)]">
                      <ShieldCheck className="w-3 h-3" />
                      {t("已信任")}
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-[var(--mac-orange-soft)] text-[var(--mac-orange)]">
                      <ShieldAlert className="w-3 h-3" />
                      {t("待信任")}
                    </span>
                  )
                ) : (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-[var(--mac-grouped)] text-[var(--mac-text-secondary)]">
                    {t("基础模式")}
                  </span>
                )}
              </div>

              <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[12px] text-[var(--mac-text-secondary)]">
                <span>{modelSubtitle}</span>
                {activeDevice.ios_version && (
                  <span className="tabular-nums">
                    iOS {activeDevice.ios_version}
                    {activeDevice.build_version ? ` (${activeDevice.build_version})` : ""}
                  </span>
                )}
                <span className="text-[var(--mac-text-tertiary)] tabular-nums">
                  {t("更新于")} {formatTime(snapshot.updated_at_ms)}
                </span>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            {battPct !== null && (
              <div className="text-right pr-2 border-r border-[var(--mac-divider)]">
                <div className="flex items-center justify-end gap-1.5 text-[22px] font-semibold tracking-tight tabular-nums text-[var(--mac-text)] leading-none">
                  <BatteryIcon
                    className={`w-5 h-5 ${
                      isCharging
                        ? "text-[var(--mac-green-bar)]"
                        : battPct <= 20
                        ? "text-[var(--mac-red-bar)]"
                        : "text-[var(--mac-text-secondary)]"
                    }`}
                  />
                  <span>{battPct}%</span>
                </div>
                <div className="mt-1 text-[11px] text-[var(--mac-text-tertiary)]">
                  {isCharging
                    ? t("正在充电")
                    : externalConnected
                    ? t("已接通电源")
                    : t("未在充电")}
                </div>
              </div>
            )}

            <button
              onClick={onRefresh}
              disabled={refreshing}
              className="mac-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[12px] font-medium cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? "animate-spin" : ""}`} />
              <span>{t("刷新")}</span>
            </button>
          </div>
        </div>
      </section>

      {/* Install prompt when libimobiledevice is missing */}
      {!snapshot.libimobiledevice_installed && (
        <section className="mac-card p-5 border border-[var(--mac-accent)]/20">
          <div className="flex items-start gap-3.5">
            <div className="w-9 h-9 rounded-xl bg-[var(--mac-accent-soft)] text-[var(--mac-accent)] flex items-center justify-center shrink-0">
              <Download className="w-4.5 h-4.5" />
            </div>
            <div className="flex-1 min-w-0">
              <h3 className="text-[14px] font-semibold text-[var(--mac-text)]">
                {t("安装 libimobiledevice 以解锁完整信息")}
              </h3>
              <p className="mt-1 text-[12px] leading-relaxed text-[var(--mac-text-secondary)]">
                {t(
                  "当前已通过 macOS 原生接口检测到 iPhone 连接。安装轻量命令行工具 libimobiledevice 后，可读取电池健康度、循环次数、温度、实时电量、存储空间及详细机型信息。"
                )}
              </p>

              {!snapshot.brew_available && (
                <p className="mt-2 text-[12px] text-[var(--mac-orange)]">
                  {t("未检测到 Homebrew，请在终端手动运行以下命令：")}
                </p>
              )}

              <div className="mt-3 flex flex-wrap items-center gap-2.5">
                {snapshot.brew_available && (
                  <button
                    onClick={handleInstall}
                    disabled={installing}
                    className="mac-btn-primary"
                  >
                    {installing ? (
                      <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Download className="w-3.5 h-3.5" />
                    )}
                    <span>{installing ? t("正在安装…") : t("通过 Homebrew 安装")}</span>
                  </button>
                )}

                <button
                  onClick={handleCopyCommand}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[12px] font-mono bg-[var(--mac-grouped)] hover:bg-[var(--mac-hover)] text-[var(--mac-text)] transition cursor-pointer"
                >
                  <Terminal className="w-3.5 h-3.5 text-[var(--mac-text-tertiary)]" />
                  <span>brew install libimobiledevice</span>
                  {copied ? (
                    <Check className="w-3.5 h-3.5 text-[var(--mac-green-bar)] ml-1" />
                  ) : (
                    <Copy className="w-3.5 h-3.5 text-[var(--mac-text-tertiary)] ml-1" />
                  )}
                </button>

                {installLogs.length > 0 && (
                  <button
                    onClick={() => setLogOpen((v) => !v)}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[12px] text-[var(--mac-text-secondary)] hover:bg-[var(--mac-hover)] cursor-pointer"
                  >
                    <span>{logOpen ? t("收起日志") : t("显示日志")}</span>
                    {logOpen ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                  </button>
                )}
              </div>

              {logOpen && installLogs.length > 0 && (
                <div
                  className="mt-3 rounded-lg p-3 max-h-48 overflow-y-auto font-mono text-[11px] leading-relaxed select-text"
                  style={{ background: "var(--mac-console-bg)" }}
                >
                  {installLogs.map((entry, idx) => (
                    <div
                      key={idx}
                      className={entry.stream === "stderr" ? "text-amber-300" : "text-zinc-200"}
                    >
                      {entry.line}
                    </div>
                  ))}
                  <div ref={logEndRef} />
                </div>
              )}
            </div>
          </div>
        </section>
      )}

      {/* Trust prompt when libimobiledevice is installed but device is not trusted */}
      {snapshot.libimobiledevice_installed && !activeDevice.trusted && (
        <section className="mac-card p-5 border border-[var(--mac-orange-bar)]/25">
          <div className="flex items-start gap-3.5">
            <div className="w-9 h-9 rounded-xl bg-[var(--mac-orange-soft)] text-[var(--mac-orange)] flex items-center justify-center shrink-0">
              <ShieldAlert className="w-5 h-5" />
            </div>
            <div className="flex-1 min-w-0">
              <h3 className="text-[14px] font-semibold text-[var(--mac-text)]">
                {t("请在 iPhone 上完成信任授权")}
              </h3>
              {activeDevice.trust_error && (
                <p className="mt-1 text-[12px] text-[var(--mac-orange)]">
                  {activeDevice.trust_error}
                </p>
              )}
              <div className="mt-2.5 grid grid-cols-1 sm:grid-cols-3 gap-2">
                <div className="mac-subcard px-3 py-2 text-[12px] text-[var(--mac-text-secondary)]">
                  {t("1. 解锁 iPhone 屏幕")}
                </div>
                <div className="mac-subcard px-3 py-2 text-[12px] text-[var(--mac-text-secondary)]">
                  {t("2. 在弹窗中点击「信任」")}
                </div>
                <div className="mac-subcard px-3 py-2 text-[12px] text-[var(--mac-text-secondary)]">
                  {t("3. 输入锁屏密码后点击重新检测")}
                </div>
              </div>
              <div className="mt-3">
                <button
                  onClick={onRefresh}
                  disabled={refreshing}
                  className="mac-btn-primary"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? "animate-spin" : ""}`} />
                  <span>{t("重新检测")}</span>
                </button>
              </div>
            </div>
          </div>
        </section>
      )}

      {/* Core Metric Cards (visible when trusted) */}
      {activeDevice.trusted && (
        <section className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {/* Battery Health */}
          <div className="mac-card p-4 flex flex-col justify-between">
            <div>
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2 text-[12px] font-semibold text-[var(--mac-text-secondary)]">
                  <HeartPulse className="w-4 h-4 text-[var(--mac-green-bar)]" />
                  <span>{t("电池健康")}</span>
                </div>
                {healthTone.label && (
                  <span className={`px-2 py-0.5 rounded-full text-[11px] font-medium ${healthTone.soft} ${healthTone.text}`}>
                    {healthTone.label}
                  </span>
                )}
              </div>

              <div className="mt-3 flex items-baseline gap-1.5">
                <span className={`text-[28px] font-semibold tracking-tight tabular-nums leading-none ${healthTone.text}`}>
                  {healthPct !== null ? `${healthPct.toFixed(1)}%` : "—"}
                </span>
              </div>

              <div className="mt-3 h-2 w-full rounded-full bg-[var(--mac-track)] overflow-hidden">
                <div
                  className={`h-full rounded-full transition-all duration-300 ${healthTone.bar}`}
                  style={{ width: `${healthPct ?? 0}%` }}
                />
              </div>
            </div>

            <div className="mt-3.5 pt-2.5 border-t border-[var(--mac-divider)] space-y-1.5 text-[12px]">
              <div className="flex justify-between">
                <span className="text-[var(--mac-text-secondary)]">{t("循环次数")}</span>
                <span className="font-medium tabular-nums text-[var(--mac-text)]">
                  {activeDevice.cycle_count !== null ? `${activeDevice.cycle_count} ${t("次")}` : "—"}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-[var(--mac-text-secondary)]">{t("设计容量")}</span>
                <span className="font-medium tabular-nums text-[var(--mac-text)]">
                  {activeDevice.design_capacity_mah !== null ? `${activeDevice.design_capacity_mah} mAh` : "—"}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-[var(--mac-text-secondary)]">{t("实际满充")}</span>
                <span className="font-medium tabular-nums text-[var(--mac-text)]">
                  {(activeDevice.nominal_capacity_mah ?? activeDevice.raw_max_capacity_mah) !== null
                    ? `${activeDevice.nominal_capacity_mah ?? activeDevice.raw_max_capacity_mah} mAh`
                    : "—"}
                </span>
              </div>
            </div>
          </div>

          {/* Charge & Power */}
          <div className="mac-card p-4 flex flex-col justify-between">
            <div>
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2 text-[12px] font-semibold text-[var(--mac-text-secondary)]">
                  <BatteryIcon className="w-4 h-4 text-[var(--mac-accent)]" />
                  <span>{t("电量与供电")}</span>
                </div>
                <span
                  className={`px-2 py-0.5 rounded-full text-[11px] font-medium ${
                    isCharging
                      ? "bg-[var(--mac-green-soft)] text-[var(--mac-green)]"
                      : "bg-[var(--mac-grouped)] text-[var(--mac-text-secondary)]"
                  }`}
                >
                  {isCharging ? t("正在充电") : externalConnected ? t("已接通电源") : t("未在充电")}
                </span>
              </div>

              <div className="mt-3 flex items-baseline gap-1.5">
                <span className="text-[28px] font-semibold tracking-tight tabular-nums leading-none text-[var(--mac-text)]">
                  {battPct !== null ? `${battPct}%` : "—"}
                </span>
                {activeDevice.adapter_watts !== null && (
                  <span className="text-[12px] font-medium text-[var(--mac-text-tertiary)] tabular-nums">
                    · {activeDevice.adapter_watts} W
                  </span>
                )}
              </div>

              <div className="mt-3 h-2 w-full rounded-full bg-[var(--mac-track)] overflow-hidden">
                <div
                  className={`h-full rounded-full transition-all duration-300 ${battBarColor}`}
                  style={{ width: `${battPct ?? 0}%` }}
                />
              </div>
            </div>

            <div className="mt-3.5 pt-2.5 border-t border-[var(--mac-divider)] space-y-1.5 text-[12px]">
              <div className="flex justify-between">
                <span className="text-[var(--mac-text-secondary)]">{t("电池温度")}</span>
                <span className="font-medium tabular-nums text-[var(--mac-text)]">
                  {activeDevice.battery_temp_c !== null ? `${activeDevice.battery_temp_c.toFixed(1)} °C` : "—"}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-[var(--mac-text-secondary)]">{t("电池电压")}</span>
                <span className="font-medium tabular-nums text-[var(--mac-text)]">
                  {activeDevice.battery_voltage_mv !== null
                    ? `${(activeDevice.battery_voltage_mv / 1000).toFixed(2)} V`
                    : "—"}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-[var(--mac-text-secondary)]">{t("瞬时电流")}</span>
                <span className="font-medium tabular-nums text-[var(--mac-text)]">
                  {activeDevice.instant_amperage_ma !== null
                    ? `${activeDevice.instant_amperage_ma > 0 ? "+" : ""}${activeDevice.instant_amperage_ma} mA`
                    : "—"}
                </span>
              </div>
            </div>
          </div>

          {/* Storage */}
          <div className="mac-card p-4 flex flex-col justify-between">
            <div>
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2 text-[12px] font-semibold text-[var(--mac-text-secondary)]">
                  <HardDrive className="w-4 h-4 text-[var(--mac-teal-bar)]" />
                  <span>{t("存储空间")}</span>
                </div>
                {totalBytes > 0 && (
                  <span className="text-[11px] text-[var(--mac-text-tertiary)] tabular-nums">
                    {Math.round((totalUsedBytes / totalBytes) * 100)}%
                  </span>
                )}
              </div>

              <div className="mt-3 flex items-baseline gap-1.5">
                <span className="text-[24px] font-semibold tracking-tight tabular-nums leading-none text-[var(--mac-text)]">
                  {totalBytes > 0 ? formatBytes(availBytes) : "—"}
                </span>
                {totalBytes > 0 && (
                  <span className="text-[12px] text-[var(--mac-text-tertiary)]">
                    {t("可用空间")}
                  </span>
                )}
              </div>

              <div className="mt-3 h-2 w-full rounded-full bg-[var(--mac-track)] overflow-hidden flex">
                {sysPct > 0 && (
                  <div
                    className="h-full bg-[var(--mac-text-tertiary)]/70 transition-all duration-300"
                    style={{ width: `${sysPct}%` }}
                  />
                )}
                {dataPct > 0 && (
                  <div
                    className="h-full bg-[var(--mac-teal-bar)] transition-all duration-300"
                    style={{ width: `${dataPct}%` }}
                  />
                )}
              </div>
            </div>

            <div className="mt-3.5 pt-2.5 border-t border-[var(--mac-divider)] space-y-1.5 text-[12px]">
              <div className="flex justify-between">
                <span className="text-[var(--mac-text-secondary)]">{t("总容量")}</span>
                <span className="font-medium tabular-nums text-[var(--mac-text)]">
                  {totalBytes > 0 ? formatBytes(totalBytes) : "—"}
                </span>
              </div>
              <div className="flex justify-between items-center">
                <span className="inline-flex items-center gap-1.5 text-[var(--mac-text-secondary)]">
                  <span className="w-2 h-2 rounded-full bg-[var(--mac-teal-bar)]" />
                  {t("数据已用")}
                </span>
                <span className="font-medium tabular-nums text-[var(--mac-text)]">
                  {totalBytes > 0 ? formatBytes(usedDataBytes) : "—"}
                </span>
              </div>
              <div className="flex justify-between items-center">
                <span className="inline-flex items-center gap-1.5 text-[var(--mac-text-secondary)]">
                  <span className="w-2 h-2 rounded-full bg-[var(--mac-text-tertiary)]/70" />
                  {t("系统与固件")}
                </span>
                <span className="font-medium tabular-nums text-[var(--mac-text)]">
                  {sysBytes > 0 ? formatBytes(sysBytes) : "—"}
                </span>
              </div>
            </div>
          </div>
        </section>
      )}

      {/* Detail Grids */}
      <section className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {hasSystemDetails && (
          <div className="mac-card p-4">
            <div className="flex items-center gap-2 mb-2 text-[12px] font-semibold text-[var(--mac-text-secondary)]">
              <Info className="w-4 h-4 text-[var(--mac-accent)]" />
              <span>{t("系统与固件")}</span>
            </div>
            <div>
              <DetailRow label={t("机型名称")} value={activeDevice.product_name} />
              <DetailRow label={t("型号标识符")} value={activeDevice.product_type} mono />
              <DetailRow label={t("iOS 版本")} value={activeDevice.ios_version} />
              <DetailRow label={t("构建版本")} value={activeDevice.build_version} mono />
              <DetailRow label={t("硬件型号")} value={activeDevice.hardware_model} mono />
              <DetailRow label={t("型号与地区")} value={modelRegion} mono />
              <DetailRow label={t("激活状态")} value={activeDevice.activation_state} />
            </div>
          </div>
        )}

        <div className={`mac-card p-4 ${!hasSystemDetails && !hasNetworkDetails ? "md:col-span-2" : ""}`}>
          <div className="flex items-center gap-2 mb-2 text-[12px] font-semibold text-[var(--mac-text-secondary)]">
            <Cable className="w-4 h-4 text-[var(--mac-green-bar)]" />
            <span>{t("USB 与连接")}</span>
          </div>
          <div>
            <DetailRow label={t("制造商")} value={activeDevice.manufacturer || "Apple Inc."} />
            <DetailRow label={t("USB 连接速率")} value={formatUsbSpeed(activeDevice.usb_speed)} />
            <DetailRow
              label={t("USB 供电电流")}
              value={activeDevice.usb_power_ma ? `${activeDevice.usb_power_ma} mA` : null}
            />
            <DetailRow label={t("序列号")} value={activeDevice.serial_number} mono />
            <DetailRow label="UDID" value={activeDevice.udid} mono />
          </div>
        </div>

        {hasNetworkDetails && (
          <div className="mac-card p-4 md:col-span-2">
            <div className="flex items-center gap-2 mb-2 text-[12px] font-semibold text-[var(--mac-text-secondary)]">
              <Wifi className="w-4 h-4 text-[var(--mac-purple-bar)]" />
              <span>{t("设备标识与网络")}</span>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-x-8">
              <div>
                <DetailRow label={t("Wi-Fi 地址")} value={activeDevice.wifi_mac} mono />
                <DetailRow label={t("蓝牙地址")} value={activeDevice.bluetooth_mac} mono />
              </div>
              <div>
                <DetailRow label="Timezone" value={activeDevice.timezone} />
                <DetailRow label="Phone" value={activeDevice.phone_number} />
              </div>
            </div>
          </div>
        )}
      </section>

      {toast && (
        <div className="fixed bottom-5 right-6 px-3.5 py-2 rounded-lg text-[12px] font-medium bg-[var(--mac-console-bg)] text-white shadow-lg">
          {toast}
        </div>
      )}
    </div>
  );
};
