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
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Copy,
  Download,
  HardDrive,
  HeartPulse,
  Info,
  LayoutGrid,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Smartphone,
  Terminal,
  Trash2,
  Wifi,
  Zap,
} from "lucide-react";
import {
  IphoneApp,
  IphoneAppsResponse,
  IphoneDevice,
  IphoneInstallLogEvent,
  IphoneSnapshot,
} from "../types";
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
  const [subTab, setSubTab] = useState<"overview" | "apps">("overview");
  const [installing, setInstalling] = useState(false);
  const [installLogs, setInstallLogs] = useState<Array<{ line: string; stream: string }>>([]);
  const [logOpen, setLogOpen] = useState(false);
  const [appsData, setAppsData] = useState<IphoneAppsResponse | null>(null);
  const [appsLoading, setAppsLoading] = useState(false);
  const [appsError, setAppsError] = useState<string | null>(null);
  const [appsQuery, setAppsQuery] = useState("");
  const [appsSort, setAppsSort] = useState<"name" | "bundle">("name");
  const [appsPage, setAppsPage] = useState(1);
  const [appIcons, setAppIcons] = useState<Record<string, string>>({});
  const [brokenIcons, setBrokenIcons] = useState<Record<string, boolean>>({});
  const [uninstallTarget, setUninstallTarget] = useState<IphoneApp | null>(null);
  const [uninstalling, setUninstalling] = useState(false);
  const [appsInstalling, setAppsInstalling] = useState(false);
  const [appsInstallLogs, setAppsInstallLogs] = useState<Array<{ line: string; stream: string }>>([]);
  const [appsLogOpen, setAppsLogOpen] = useState(false);
  const [copiedBundle, setCopiedBundle] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const logEndRef = useRef<HTMLDivElement>(null);

  const loadApps = async (udid: string) => {
    setAppsLoading(true);
    setAppsError(null);
    try {
      const res = await invoke<IphoneAppsResponse>("get_iphone_apps", { udid });
      setAppsData(res);
      if (res.ideviceinstaller_installed && res.apps.length > 0) {
        const ids = res.apps.map((a) => a.bundle_id);
        invoke<Record<string, string>>("get_iphone_app_icons", { bundleIds: ids })
          .then((icons) => {
            if (icons && Object.keys(icons).length > 0) {
              setAppIcons((prev) => ({ ...prev, ...icons }));
            }
          })
          .catch(() => {});
      }
    } catch (e) {
      setAppsError(String(e));
    } finally {
      setAppsLoading(false);
    }
  };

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
    const unlistenApps = listen<IphoneInstallLogEvent>("iphone://apps-install-log", (ev) => {
      const p = ev.payload;
      setAppsInstallLogs((prev) => [...prev.slice(-200), { line: p.line, stream: p.stream }]);
      if (p.done) {
        setAppsInstalling(false);
        if (p.success) {
          const targetUdid = selectedUdid ?? snapshot?.devices[0]?.udid;
          if (targetUdid) loadApps(targetUdid);
        }
      }
    });
    return () => {
      unlisten.then((off) => off()).catch(() => {});
      unlistenApps.then((off) => off()).catch(() => {});
    };
  }, [onRefresh, selectedUdid, snapshot?.devices]);

  useEffect(() => {
    if (logOpen) {
      logEndRef.current?.scrollIntoView({ behavior: "smooth" });
    }
  }, [installLogs, logOpen]);

  useEffect(() => {
    setAppsPage(1);
  }, [appsQuery, appsSort, selectedUdid]);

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

  const handleCopyCommand = async (cmd = "brew install libimobiledevice") => {
    try {
      await navigator.clipboard.writeText(cmd);
      setCopied(true);
      setToast(t("已复制命令"));
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  const handleInstallAppsTool = async () => {
    setAppsInstallLogs([]);
    setAppsLogOpen(true);
    setAppsInstalling(true);
    try {
      await invoke("install_ideviceinstaller");
    } catch (e) {
      setAppsInstalling(false);
      setToast(`${t("安装启动失败:")} ${e}`);
    }
  };

  const handleCopyBundleId = async (bundleId: string) => {
    try {
      await navigator.clipboard.writeText(bundleId);
      setCopiedBundle(bundleId);
      setToast(t("已复制 Bundle ID"));
      setTimeout(() => setCopiedBundle(null), 1600);
    } catch {
      // ignore
    }
  };

  const handleConfirmUninstall = async () => {
    if (!uninstallTarget || !activeDevice) return;
    const target = uninstallTarget;
    setUninstalling(true);
    try {
      await invoke("uninstall_iphone_app", {
        udid: activeDevice.udid,
        bundleId: target.bundle_id,
      });
      setAppsData((prev) =>
        prev
          ? { ...prev, apps: prev.apps.filter((a) => a.bundle_id !== target.bundle_id) }
          : prev
      );
      setUninstallTarget(null);
      setToast(`${t("已卸载")} ${target.name}`);
    } catch (e) {
      setToast(`${t("卸载失败:")} ${e}`);
    } finally {
      setUninstalling(false);
    }
  };

  const filteredApps = (appsData?.apps ?? [])
    .filter((app) => {
      const q = appsQuery.trim().toLowerCase();
      if (!q) return true;
      return (
        app.name.toLowerCase().includes(q) ||
        app.bundle_id.toLowerCase().includes(q) ||
        app.version.toLowerCase().includes(q)
      );
    })
    .slice()
    .sort((a, b) =>
      appsSort === "bundle"
        ? a.bundle_id.toLowerCase().localeCompare(b.bundle_id.toLowerCase())
        : a.name.toLowerCase().localeCompare(b.name.toLowerCase())
    );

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
      activeDevice.hardware_platform ||
      activeDevice.cpu_architecture ||
      activeDevice.baseband_version ||
      activeDevice.carrier_name ||
      activeDevice.sim_status ||
      activeDevice.password_protected !== null ||
      activeDevice.model_number ||
      activeDevice.activation_state
  );

  const hasNetworkDetails = Boolean(
    activeDevice.wifi_mac || activeDevice.bluetooth_mac || activeDevice.timezone
  );

  const modelRegion = [activeDevice.model_number, activeDevice.region_info].filter(Boolean).join(" / ");
  const carrierSim = [activeDevice.carrier_name, activeDevice.sim_status].filter(Boolean).join(" · ");
  const adapterLabel = (() => {
    const parts: string[] = [];
    if (activeDevice.adapter_description) parts.push(activeDevice.adapter_description);
    if (activeDevice.adapter_watts !== null) parts.push(`${activeDevice.adapter_watts}W`);
    if (activeDevice.adapter_voltage_mv && activeDevice.adapter_current_ma) {
      parts.push(
        `${(activeDevice.adapter_voltage_mv / 1000).toFixed(0)}V/${(activeDevice.adapter_current_ma / 1000).toFixed(1)}A`
      );
    }
    if (activeDevice.adapter_is_wireless === true) parts.push(t("无线充电"));
    return parts.join(" · ");
  })();
  const liveInputWatts =
    activeDevice.system_power_in_mw !== null
      ? (activeDevice.system_power_in_mw / 1000).toFixed(2)
      : null;
  const batteryPowerWatts =
    activeDevice.battery_power_mw !== null
      ? (activeDevice.battery_power_mw / 1000).toFixed(2)
      : null;
  const systemLoadWatts =
    activeDevice.system_load_mw !== null
      ? (activeDevice.system_load_mw / 1000).toFixed(2)
      : null;
  const formatMinutes = (min: number) => {
    const h = Math.floor(min / 60);
    const m = min % 60;
    return h > 0 ? `${h}h ${m}m` : `${m}m`;
  };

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
                  onClick={() => handleCopyCommand()}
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

      {/* Sub-tab switcher when device is trusted */}
      {activeDevice.trusted && (
        <div className="flex items-center justify-between gap-3">
          <div className="mac-segmented">
            <button
              onClick={() => setSubTab("overview")}
              className={`mac-segment-btn inline-flex items-center gap-1.5 ${
                subTab === "overview" ? "mac-segment-btn-active" : ""
              }`}
            >
              <Info className="w-3.5 h-3.5" />
              <span>{t("概览")}</span>
            </button>
            <button
              onClick={() => {
                setSubTab("apps");
                if (!appsData && !appsLoading) {
                  loadApps(activeDevice.udid);
                }
              }}
              className={`mac-segment-btn inline-flex items-center gap-1.5 ${
                subTab === "apps" ? "mac-segment-btn-active" : ""
              }`}
            >
              <LayoutGrid className="w-3.5 h-3.5" />
              <span>{t("已安装应用")}</span>
              {appsData?.ideviceinstaller_installed && (
                <span className="text-[11px] text-[var(--mac-text-tertiary)] tabular-nums">
                  {appsData.apps.length}
                </span>
              )}
            </button>
          </div>
        </div>
      )}

      {/* Installed Apps tab */}
      {activeDevice.trusted && subTab === "apps" && (
        <section className="space-y-3">
          {appsLoading ? (
            <div className="mac-card p-10 flex flex-col items-center justify-center gap-2.5 text-[var(--mac-text-secondary)]">
              <RefreshCw className="w-5 h-5 animate-spin text-[var(--mac-text-tertiary)]" />
              <span className="text-[12.5px]">{t("正在读取应用列表…")}</span>
            </div>
          ) : appsData && !appsData.ideviceinstaller_installed ? (
            <div className="mac-card p-5 border border-[var(--mac-accent)]/20">
              <div className="flex items-start gap-3.5">
                <div className="w-9 h-9 rounded-xl bg-[var(--mac-accent-soft)] text-[var(--mac-accent)] flex items-center justify-center shrink-0">
                  <Download className="w-4.5 h-4.5" />
                </div>
                <div className="flex-1 min-w-0">
                  <h3 className="text-[14px] font-semibold text-[var(--mac-text)]">
                    {t("安装 ideviceinstaller 以查看应用列表")}
                  </h3>
                  <p className="mt-1 text-[12px] leading-relaxed text-[var(--mac-text-secondary)]">
                    {t("安装轻量命令行工具 ideviceinstaller 后，可读取 iPhone 上已安装的用户应用名称、版本号和 Bundle ID。")}
                  </p>
                  <div className="mt-3 flex flex-wrap items-center gap-2.5">
                    {appsData.brew_available && (
                      <button
                        onClick={handleInstallAppsTool}
                        disabled={appsInstalling}
                        className="mac-btn-primary"
                      >
                        {appsInstalling ? (
                          <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Download className="w-3.5 h-3.5" />
                        )}
                        <span>{appsInstalling ? t("正在安装…") : t("通过 Homebrew 安装")}</span>
                      </button>
                    )}
                    <button
                      onClick={() => handleCopyCommand("brew install ideviceinstaller")}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[12px] font-mono bg-[var(--mac-grouped)] hover:bg-[var(--mac-hover)] text-[var(--mac-text)] transition cursor-pointer"
                    >
                      <Terminal className="w-3.5 h-3.5 text-[var(--mac-text-tertiary)]" />
                      <span>brew install ideviceinstaller</span>
                      <Copy className="w-3.5 h-3.5 text-[var(--mac-text-tertiary)] ml-1" />
                    </button>
                    {appsInstallLogs.length > 0 && (
                      <button
                        onClick={() => setAppsLogOpen((v) => !v)}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[12px] text-[var(--mac-text-secondary)] hover:bg-[var(--mac-hover)] cursor-pointer"
                      >
                        <span>{appsLogOpen ? t("收起日志") : t("显示日志")}</span>
                      </button>
                    )}
                  </div>
                  {appsLogOpen && appsInstallLogs.length > 0 && (
                    <div
                      className="mt-3 rounded-lg p-3 max-h-48 overflow-y-auto font-mono text-[11px] leading-relaxed select-text"
                      style={{ background: "var(--mac-console-bg)" }}
                    >
                      {appsInstallLogs.map((entry, idx) => (
                        <div
                          key={idx}
                          className={entry.stream === "stderr" ? "text-amber-300" : "text-zinc-200"}
                        >
                          {entry.line}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </div>
          ) : (
            <div className="mac-card p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2.5">
                <div className="relative flex-1 min-w-[200px]">
                  <Search className="w-3.5 h-3.5 text-[var(--mac-text-tertiary)] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={appsQuery}
                    onChange={(e) => setAppsQuery(e.target.value)}
                    placeholder={t("搜索应用名称或 Bundle ID…")}
                    className="w-full pl-8 pr-3 py-1.5 rounded-lg text-[12px] bg-[var(--mac-input-bg)] border border-[var(--mac-border)] text-[var(--mac-text)] placeholder:text-[var(--mac-text-tertiary)] outline-none focus:border-[var(--mac-accent)]"
                  />
                </div>
                <div className="flex items-center gap-2">
                  <div className="mac-segmented">
                    <button
                      onClick={() => setAppsSort("name")}
                      className={`mac-segment-btn ${appsSort === "name" ? "mac-segment-btn-active" : ""}`}
                    >
                      {t("按名称")}
                    </button>
                    <button
                      onClick={() => setAppsSort("bundle")}
                      className={`mac-segment-btn ${appsSort === "bundle" ? "mac-segment-btn-active" : ""}`}
                    >
                      {t("按 Bundle ID")}
                    </button>
                  </div>
                  <button
                    onClick={() => loadApps(activeDevice.udid)}
                    disabled={appsLoading}
                    className="mac-btn-secondary inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-[12px] font-medium cursor-pointer"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${appsLoading ? "animate-spin" : ""}`} />
                  </button>
                </div>
              </div>

              {appsError && (
                <div className="text-[12px] text-[var(--mac-red)] px-2">{appsError}</div>
              )}

              <div className="text-[11px] text-[var(--mac-text-tertiary)] px-1 tabular-nums">
                {t("共")} {filteredApps.length} {t("个应用")}
              </div>

              {filteredApps.length === 0 ? (
                <div className="py-10 text-center text-[12.5px] text-[var(--mac-text-secondary)]">
                  {t("没有匹配的应用")}
                </div>
              ) : (() => {
                const APPS_PER_PAGE = 8;
                const totalPages = Math.max(1, Math.ceil(filteredApps.length / APPS_PER_PAGE));
                const currentPage = Math.min(appsPage, totalPages);
                const startIdx = (currentPage - 1) * APPS_PER_PAGE;
                const pagedApps = filteredApps.slice(startIdx, startIdx + APPS_PER_PAGE);

                return (
                  <>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                      {pagedApps.map((app) => (
                        <div
                          key={app.bundle_id}
                          className="mac-subcard px-4 py-3.5 flex items-center justify-between gap-3.5 hover:bg-[var(--mac-hover)] transition"
                        >
                          <div className="flex items-center gap-3.5 min-w-0">
                            {appIcons[app.bundle_id] && !brokenIcons[app.bundle_id] ? (
                              <img
                                src={appIcons[app.bundle_id]}
                                alt={app.name}
                                className="w-11 h-11 rounded-[12px] object-cover shrink-0 shadow-xs border border-[var(--mac-border)]"
                                decoding="async"
                                onError={() =>
                                  setBrokenIcons((prev) => ({ ...prev, [app.bundle_id]: true }))
                                }
                              />
                            ) : (
                              <div className="w-11 h-11 rounded-[12px] bg-[var(--mac-accent-soft)] text-[var(--mac-accent)] flex items-center justify-center text-[16px] font-semibold shrink-0">
                                {app.name.slice(0, 1).toUpperCase()}
                              </div>
                            )}
                            <div className="min-w-0 space-y-0.5">
                              <div className="flex items-center gap-2">
                                <span className="text-[14px] font-medium text-[var(--mac-text)] truncate">
                                  {app.name}
                                </span>
                                {app.version && (
                                  <span className="text-[11px] px-1.5 py-0.5 rounded bg-[var(--mac-card)] text-[var(--mac-text-tertiary)] tabular-nums shrink-0">
                                    {app.version}
                                  </span>
                                )}
                              </div>
                              <div
                                className="text-[11.5px] font-mono text-[var(--mac-text-tertiary)] truncate select-text"
                                title={app.bundle_id}
                              >
                                {app.bundle_id}
                              </div>
                            </div>
                          </div>
                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              onClick={() => handleCopyBundleId(app.bundle_id)}
                              className="p-2 rounded-lg text-[var(--mac-text-tertiary)] hover:text-[var(--mac-text)] hover:bg-[var(--mac-card)] transition cursor-pointer"
                              title={app.bundle_id}
                            >
                              {copiedBundle === app.bundle_id ? (
                                <Check className="w-4 h-4 text-[var(--mac-green-bar)]" />
                              ) : (
                                <Copy className="w-4 h-4" />
                              )}
                            </button>
                            <button
                              onClick={() => setUninstallTarget(app)}
                              className="p-2 rounded-lg text-[var(--mac-text-tertiary)] hover:text-[var(--mac-red)] hover:bg-[var(--mac-red-soft)] transition cursor-pointer"
                              title={t("卸载")}
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>

                    {totalPages > 1 && (
                      <div className="flex items-center justify-between pt-2 border-t border-[var(--mac-divider)]">
                        <span className="text-[11px] text-[var(--mac-text-tertiary)] tabular-nums">
                          {startIdx + 1}–{Math.min(startIdx + APPS_PER_PAGE, filteredApps.length)} / {filteredApps.length}
                        </span>
                        <div className="flex items-center gap-1.5">
                          <button
                            onClick={() => setAppsPage(Math.max(1, currentPage - 1))}
                            disabled={currentPage <= 1}
                            title={t("上一页")}
                            className="p-1 rounded-md text-[var(--mac-text-secondary)] hover:text-[var(--mac-text)] hover:bg-[var(--mac-hover)] transition cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed"
                          >
                            <ChevronLeft className="w-4 h-4" />
                          </button>
                          <span className="text-[11.5px] font-medium text-[var(--mac-text-secondary)] tabular-nums min-w-[44px] text-center">
                            {currentPage} / {totalPages}
                          </span>
                          <button
                            onClick={() => setAppsPage(Math.min(totalPages, currentPage + 1))}
                            disabled={currentPage >= totalPages}
                            title={t("下一页")}
                            className="p-1 rounded-md text-[var(--mac-text-secondary)] hover:text-[var(--mac-text)] hover:bg-[var(--mac-hover)] transition cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed"
                          >
                            <ChevronRight className="w-4 h-4" />
                          </button>
                        </div>
                      </div>
                    )}
                  </>
                );
              })()}
            </div>
          )}
        </section>
      )}

      {/* Core Metric Cards (visible when trusted & overview tab) */}
      {activeDevice.trusted && subTab === "overview" && (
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
              {activeDevice.full_charge_capacity_mah !== null &&
                activeDevice.full_charge_capacity_mah !== activeDevice.nominal_capacity_mah && (
                  <div className="flex justify-between">
                    <span className="text-[var(--mac-text-secondary)]">{t("当前满充")}</span>
                    <span className="font-medium tabular-nums text-[var(--mac-text)]">
                      {activeDevice.full_charge_capacity_mah} mAh
                    </span>
                  </div>
                )}
              {activeDevice.avg_time_to_empty_min !== null && !isCharging && (
                <div className="flex justify-between">
                  <span className="text-[var(--mac-text-secondary)]">{t("预计续航")}</span>
                  <span className="font-medium tabular-nums text-[var(--mac-text)]">
                    {formatMinutes(activeDevice.avg_time_to_empty_min)}
                  </span>
                </div>
              )}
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
                {liveInputWatts !== null ? (
                  <span className="text-[12px] font-medium text-[var(--mac-text-tertiary)] tabular-nums">
                    · {liveInputWatts} W
                  </span>
                ) : (
                  activeDevice.adapter_watts !== null && (
                    <span className="text-[12px] font-medium text-[var(--mac-text-tertiary)] tabular-nums">
                      · {activeDevice.adapter_watts} W
                    </span>
                  )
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
              {liveInputWatts !== null && (
                <div className="flex justify-between">
                  <span className="text-[var(--mac-text-secondary)]">{t("实时输入功率")}</span>
                  <span className="font-medium tabular-nums text-[var(--mac-text)]">
                    {liveInputWatts} W
                  </span>
                </div>
              )}
              {batteryPowerWatts !== null && (
                <div className="flex justify-between">
                  <span className="text-[var(--mac-text-secondary)]">{t("电池充入功率")}</span>
                  <span className="font-medium tabular-nums text-[var(--mac-text)]">
                    {batteryPowerWatts} W
                  </span>
                </div>
              )}
              {systemLoadWatts !== null && (
                <div className="flex justify-between">
                  <span className="text-[var(--mac-text-secondary)]">{t("整机实时功耗")}</span>
                  <span className="font-medium tabular-nums text-[var(--mac-text)]">
                    {systemLoadWatts} W
                  </span>
                </div>
              )}
              {adapterLabel && (
                <div className="flex justify-between gap-2">
                  <span className="text-[var(--mac-text-secondary)] shrink-0">{t("适配器规格")}</span>
                  <span className="font-medium tabular-nums text-[var(--mac-text)] text-right truncate" title={adapterLabel}>
                    {adapterLabel}
                  </span>
                </div>
              )}
              {activeDevice.battery_temp_c !== null && (
                <div className="flex justify-between">
                  <span className="text-[var(--mac-text-secondary)]">{t("电池温度")}</span>
                  <span className="font-medium tabular-nums text-[var(--mac-text)]">
                    {activeDevice.battery_temp_c.toFixed(1)} °C
                  </span>
                </div>
              )}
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
              {activeDevice.storage_immediate_available_bytes !== null &&
                activeDevice.storage_immediate_available_bytes !== availBytes && (
                  <div className="flex justify-between">
                    <span className="text-[var(--mac-text-secondary)]">{t("立即可用")}</span>
                    <span className="font-medium tabular-nums text-[var(--mac-text)]">
                      {formatBytes(activeDevice.storage_immediate_available_bytes)}
                    </span>
                  </div>
                )}
              {activeDevice.storage_reserved_bytes !== null && activeDevice.storage_reserved_bytes > 0 && (
                <div className="flex justify-between">
                  <span className="text-[var(--mac-text-secondary)]">{t("系统预留")}</span>
                  <span className="font-medium tabular-nums text-[var(--mac-text)]">
                    {formatBytes(activeDevice.storage_reserved_bytes)}
                  </span>
                </div>
              )}
            </div>
          </div>
        </section>
      )}

      {/* Detail Grids */}
      {subTab === "overview" && (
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
              <DetailRow label={t("芯片平台")} value={activeDevice.hardware_platform} mono />
              <DetailRow label={t("CPU 架构")} value={activeDevice.cpu_architecture} mono />
              <DetailRow label={t("基带版本")} value={activeDevice.baseband_version} mono />
              <DetailRow label={t("运营商 / SIM")} value={carrierSim} />
              <DetailRow
                label={t("锁屏密码")}
                value={
                  activeDevice.password_protected === null
                    ? null
                    : activeDevice.password_protected
                    ? t("已开启")
                    : t("未开启")
                }
              />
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
      )}

      {uninstallTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 backdrop-blur-xs px-4"
          onClick={() => {
            if (!uninstalling) setUninstallTarget(null);
          }}
        >
          <div
            className="mac-card p-5 max-w-sm w-full space-y-4 shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start gap-3">
              {appIcons[uninstallTarget.bundle_id] && !brokenIcons[uninstallTarget.bundle_id] ? (
                <img
                  src={appIcons[uninstallTarget.bundle_id]}
                  alt={uninstallTarget.name}
                  className="w-10 h-10 rounded-[10px] object-cover shrink-0 border border-[var(--mac-border)]"
                />
              ) : (
                <div className="w-10 h-10 rounded-[10px] bg-[var(--mac-red-soft)] text-[var(--mac-red)] flex items-center justify-center shrink-0">
                  <Trash2 className="w-5 h-5" />
                </div>
              )}
              <div className="min-w-0">
                <h3 className="text-[14px] font-semibold text-[var(--mac-text)]">
                  {t("确定卸载此应用吗？")}
                </h3>
                <p className="mt-1 text-[12px] font-medium text-[var(--mac-text)] truncate">
                  {uninstallTarget.name}
                  {uninstallTarget.version ? ` (${uninstallTarget.version})` : ""}
                </p>
                <p className="mt-0.5 text-[11px] font-mono text-[var(--mac-text-tertiary)] truncate">
                  {uninstallTarget.bundle_id}
                </p>
              </div>
            </div>
            <p className="text-[12px] leading-relaxed text-[var(--mac-text-secondary)]">
              {t("卸载将删除该应用及其在 iPhone 上的本地数据，操作不可恢复。")}
            </p>
            <div className="flex items-center justify-end gap-2">
              <button
                onClick={() => setUninstallTarget(null)}
                disabled={uninstalling}
                className="mac-btn-secondary px-3 py-1.5 rounded-lg text-[12px] font-medium cursor-pointer disabled:opacity-50"
              >
                {t("取消")}
              </button>
              <button
                onClick={handleConfirmUninstall}
                disabled={uninstalling}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[12px] font-medium bg-[var(--mac-red-bar)] hover:opacity-90 text-white transition cursor-pointer disabled:opacity-50"
              >
                {uninstalling ? (
                  <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Trash2 className="w-3.5 h-3.5" />
                )}
                <span>{uninstalling ? t("正在卸载…") : t("确认卸载")}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {toast && (
        <div className="fixed bottom-5 right-6 px-3.5 py-2 rounded-lg text-[12px] font-medium bg-[var(--mac-console-bg)] text-white shadow-lg">
          {toast}
        </div>
      )}
    </div>
  );
};
