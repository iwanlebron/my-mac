import React, { useState } from "react";
import {
  BatteryCharging,
  BatteryFull,
  BatteryLow,
  BatteryMedium,
  Bluetooth,
  BluetoothConnected,
  Headphones,
  RefreshCw,
  Signal,
} from "lucide-react";
import { useI18n } from "../i18n";
import { AirPodsDevice, AirPodsSnapshot } from "../types";

interface AirPodsViewProps {
  snapshot: AirPodsSnapshot | null;
  onRefresh: () => Promise<void>;
  refreshing: boolean;
}

function formatTime(ms: number): string {
  if (!ms) return "—";
  return new Date(ms).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

function batteryColor(pct: number): string {
  if (pct <= 20) return "var(--mac-red-bar)";
  if (pct <= 40) return "var(--mac-orange-bar)";
  return "var(--mac-green-bar)";
}

function BatteryIcon({ pct }: { pct: number }) {
  if (pct <= 20) return <BatteryLow className="w-4 h-4 text-[var(--mac-red-bar)]" />;
  if (pct <= 55) return <BatteryMedium className="w-4 h-4 text-[var(--mac-orange-bar)]" />;
  return <BatteryFull className="w-4 h-4 text-[var(--mac-green-bar)]" />;
}

function rssiLabel(rssi: number): "极佳" | "良好" | "一般" | "较弱" {
  if (rssi >= -55) return "极佳";
  if (rssi >= -70) return "良好";
  if (rssi >= -82) return "一般";
  return "较弱";
}

function BatteryCard({
  label,
  percent,
  sublabel,
}: {
  label: string;
  percent: number | null;
  sublabel?: string;
}) {
  const hasVal = percent !== null && Number.isFinite(percent);
  const clamped = hasVal ? Math.max(0, Math.min(100, percent)) : 0;

  return (
    <div className="mac-card p-4 space-y-2.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[12px] font-medium text-[var(--mac-text-secondary)]">{label}</span>
        {hasVal ? (
          <BatteryIcon pct={clamped} />
        ) : (
          <BatteryCharging className="w-4 h-4 text-[var(--mac-text-tertiary)] opacity-60" />
        )}
      </div>

      <div className="flex items-baseline justify-between gap-2">
        <span className="text-[24px] font-semibold tracking-tight tabular-nums text-[var(--mac-text)]">
          {hasVal ? `${clamped}%` : "—"}
        </span>
        {sublabel && (
          <span className="text-[11px] text-[var(--mac-text-tertiary)] truncate">{sublabel}</span>
        )}
      </div>

      <div className="h-1.5 rounded-full bg-[var(--mac-grouped)] overflow-hidden">
        <div
          className="h-full rounded-full transition-all duration-300"
          style={{
            width: `${hasVal ? clamped : 0}%`,
            background: hasVal ? batteryColor(clamped) : "transparent",
          }}
        />
      </div>
    </div>
  );
}

function DetailRow({
  label,
  value,
  mono = false,
}: {
  label: string;
  value?: string | number | null;
  mono?: boolean;
}) {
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

export const AirPodsView: React.FC<AirPodsViewProps> = ({ snapshot, onRefresh, refreshing }) => {
  const { t } = useI18n();
  const [selectedAddress, setSelectedAddress] = useState<string | null>(null);

  const devices = snapshot?.devices.filter((d) => d.connected) ?? [];
  const activeDevice: AirPodsDevice | undefined =
    devices.find((d) => d.address === selectedAddress) ?? devices[0];

  if (!snapshot) {
    return (
      <div className="flex flex-col h-full items-center justify-center gap-3 text-center">
        <RefreshCw className="w-5 h-5 animate-spin text-[var(--mac-text-tertiary)]" />
        <div className="text-[13px] text-[var(--mac-text-secondary)]">
          {t("正在读取 AirPods 信息…")}
        </div>
      </div>
    );
  }

  if (!activeDevice) {
    return (
      <div className="flex h-full items-center justify-center px-4">
        <div className="mac-card p-8 max-w-md w-full text-center space-y-4">
          <div className="w-14 h-14 mx-auto rounded-2xl bg-[var(--mac-grouped)] flex items-center justify-center text-[var(--mac-text-tertiary)]">
            <Headphones className="w-7 h-7" />
          </div>
          <div className="space-y-1.5">
            <h2 className="text-[16px] font-semibold tracking-tight text-[var(--mac-text)]">
              {t("未连接 AirPods")}
            </h2>
            <p className="text-[12.5px] leading-relaxed text-[var(--mac-text-secondary)]">
              {t("将 AirPods 连接到这台 Mac 后，这里会自动显示电量、信号强度与设备信息。")}
            </p>
          </div>
          <button
            onClick={onRefresh}
            disabled={refreshing}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-[12.5px] font-medium bg-[var(--mac-accent)] text-white hover:opacity-90 transition cursor-pointer disabled:opacity-60"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? "animate-spin" : ""}`} />
            <span>{t("重新检测")}</span>
          </button>
        </div>
      </div>
    );
  }

  const hasEarBattery =
    activeDevice.battery_left !== null ||
    activeDevice.battery_right !== null ||
    activeDevice.battery_case !== null;
  const isOverEarOnly = activeDevice.battery_main !== null && !hasEarBattery;

  return (
    <div className="space-y-5 max-w-4xl mx-auto">
      {/* Device Selector (if multiple AirPods paired) */}
      {devices.length > 1 && (
        <div className="flex items-center gap-2 flex-wrap">
          {devices.map((d) => {
            const selected = d.address === activeDevice.address;
            return (
              <button
                key={d.address}
                onClick={() => setSelectedAddress(d.address)}
                className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-lg text-[12.5px] font-medium transition cursor-pointer ${
                  selected
                    ? "bg-[var(--mac-accent)] text-white"
                    : "mac-card text-[var(--mac-text)] hover:bg-[var(--mac-hover)]"
                }`}
              >
                <span
                  className={`w-2 h-2 rounded-full ${
                    d.connected ? "bg-[var(--mac-green-bar)]" : "bg-[var(--mac-text-tertiary)]"
                  }`}
                />
                <span>{d.name}</span>
              </button>
            );
          })}
        </div>
      )}

      {/* Hero Status Card */}
      <div className="mac-card p-5 flex items-center justify-between gap-4 flex-wrap">
        <div className="flex items-center gap-4 min-w-0">
          <div
            className={`w-14 h-14 rounded-2xl flex items-center justify-center shrink-0 ${
              activeDevice.connected
                ? "bg-[var(--mac-accent)]/12 text-[var(--mac-accent)]"
                : "bg-[var(--mac-grouped)] text-[var(--mac-text-tertiary)]"
            }`}
          >
            <Headphones className="w-7 h-7" />
          </div>
          <div className="min-w-0 space-y-1">
            <div className="flex items-center gap-2 flex-wrap">
              <h2 className="text-[18px] font-semibold tracking-tight text-[var(--mac-text)] truncate">
                {activeDevice.name}
              </h2>
              <span
                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium ${
                  activeDevice.connected
                    ? "bg-[var(--mac-green-bar)]/15 text-[var(--mac-green-bar)]"
                    : "bg-[var(--mac-grouped)] text-[var(--mac-text-secondary)]"
                }`}
              >
                {activeDevice.connected ? (
                  <BluetoothConnected className="w-3 h-3" />
                ) : (
                  <Bluetooth className="w-3 h-3" />
                )}
                <span>{activeDevice.connected ? t("已连接") : t("未连接")}</span>
              </span>
            </div>
            <div className="text-[12px] text-[var(--mac-text-secondary)] flex items-center gap-3 flex-wrap">
              {activeDevice.model_name && <span>{activeDevice.model_name}</span>}
              {activeDevice.connected && activeDevice.rssi !== null && (
                <span className="inline-flex items-center gap-1 tabular-nums">
                  <Signal className="w-3.5 h-3.5 text-[var(--mac-text-tertiary)]" />
                  <span>
                    {activeDevice.rssi} dBm ({t(rssiLabel(activeDevice.rssi))})
                  </span>
                </span>
              )}
              <span className="text-[var(--mac-text-tertiary)]">
                {t("更新于")} {formatTime(snapshot.updated_at_ms)}
              </span>
            </div>
          </div>
        </div>

        <button
          onClick={onRefresh}
          disabled={refreshing}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[12px] font-medium bg-[var(--mac-btn-bg)] hover:bg-[var(--mac-btn-hover)] text-[var(--mac-text)] shadow-[var(--mac-btn-shadow)] transition cursor-pointer disabled:opacity-50"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? "animate-spin" : ""}`} />
          <span>{t("刷新")}</span>
        </button>
      </div>

      {/* Battery Cards */}
      {isOverEarOnly ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <BatteryCard
            label={t("整机电量")}
            percent={activeDevice.battery_main}
          />
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <BatteryCard
            label={t("左耳")}
            percent={activeDevice.battery_left}
            sublabel={activeDevice.battery_left === null ? t("未上报") : undefined}
          />
          <BatteryCard
            label={t("右耳")}
            percent={activeDevice.battery_right}
            sublabel={activeDevice.battery_right === null ? t("未上报") : undefined}
          />
          <BatteryCard
            label={t("充电盒")}
            percent={activeDevice.battery_case}
            sublabel={activeDevice.battery_case === null ? t("合盖时可能不上报") : undefined}
          />
        </div>
      )}

      {/* Details Card */}
      <div className="mac-card p-5 space-y-2">
        <div className="text-[13px] font-semibold text-[var(--mac-text)] pb-1">
          {t("设备与固件信息")}
        </div>
        <div>
          <DetailRow label={t("型号")} value={activeDevice.model_name ?? activeDevice.minor_type} />
          <DetailRow label={t("蓝牙地址")} value={activeDevice.address} mono />
          <DetailRow label={t("固件版本")} value={activeDevice.firmware_version} mono />
          <DetailRow label={t("充电盒固件版本")} value={activeDevice.case_version} mono />
          <DetailRow label={t("产品 ID")} value={activeDevice.product_id} mono />
          <DetailRow label={t("厂商 ID")} value={activeDevice.vendor_id} mono />
          <DetailRow label={t("整机序列号")} value={activeDevice.serial_number} mono />
          <DetailRow label={t("左耳序列号")} value={activeDevice.serial_number_left} mono />
          <DetailRow label={t("右耳序列号")} value={activeDevice.serial_number_right} mono />
        </div>
      </div>
    </div>
  );
};
