import { useI18n } from "../i18n";
import React, { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { ArrowDown, ArrowUp, Gauge, History, Play, Square, Wifi } from "lucide-react";
import { SpeedTestProgress, SpeedTestResult, SystemSnapshot } from "../types";
import { AreaSparkline } from "../components/AreaSparkline";
import { SpeedGauge } from "../components/SpeedGauge";
import { formatBytes, formatSpeed } from "../utils/format";

interface NetworkViewProps {
  history: SystemSnapshot[];
}

export const NetworkView: React.FC<NetworkViewProps> = ({ history }) => {
  const { t, locale } = useI18n();
  const latest = history[history.length - 1];
  const [progress, setProgress] = useState<SpeedTestProgress | null>(null);
  const running = progress?.phase === "running";
  const result = progress?.phase === "done" ? progress.result : null;
  const rates = running ? progress : result;
  const [testHistory, setTestHistory] = useState<SpeedTestResult[]>([]);

  const loadHistory = async () => {
    try {
      const list = await invoke<SpeedTestResult[]>("get_speed_test_history");
      setTestHistory(list);
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    loadHistory();
    const unlistenPromise = listen<SpeedTestProgress>("speedtest://progress", (event) => {
      const p = event.payload;
      setProgress(p);
      if (p.phase === "done") loadHistory();
    });
    return () => {
      unlistenPromise.then((u) => u());
    };
  }, []);

  const handleStart = async () => {
    setProgress({ phase: "running", download_mbps: null, upload_mbps: null });
    try {
      await invoke("start_speed_test");
    } catch (err) {
      setProgress({ phase: "error", error: String(err) });
    }
  };

  const handleStop = async () => {
    await invoke("cancel_speed_test");
  };

  const rxSeries = history.map((s) => s.network.rx_bytes_per_sec / 1024);
  const txSeries = history.map((s) => s.network.tx_bytes_per_sec / 1024);

  return (
    <div className="space-y-4 pb-6">
      {/* Live traffic card */}
      <div className="mac-card p-4">
        <div className="flex items-center justify-between mb-3">
          <div className="flex items-center gap-2.5">
            <div
              className="p-1.5 rounded-lg"
              style={{ background: "var(--mac-accent-soft)", color: "var(--mac-accent)" }}
            >
              <Wifi className="w-4 h-4" />
            </div>
            <div>
              <h2 className="text-[13px] font-semibold text-[var(--mac-text)]">{t("实时网络吞吐")}</h2>
              <p className="text-[11px] text-[var(--mac-text-secondary)] tabular-nums">
                {t("接口")} {latest?.network.interface_name ?? "en0"} · IPv4 {latest?.network.local_ipv4 ?? "-"}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-5 text-xs tabular-nums">
            <div className="flex items-center gap-1.5">
              <ArrowDown className="w-3.5 h-3.5" style={{ color: "var(--mac-green)" }} />
              <span className="text-[var(--mac-text-secondary)]">{t("下行")}</span>
              <span className="font-semibold text-sm" style={{ color: "var(--mac-green)" }}>
                {formatSpeed(latest?.network.rx_bytes_per_sec ?? 0)}
              </span>
            </div>
            <div className="flex items-center gap-1.5">
              <ArrowUp className="w-3.5 h-3.5" style={{ color: "var(--mac-purple)" }} />
              <span className="text-[var(--mac-text-secondary)]">{t("上行")}</span>
              <span className="font-semibold text-sm" style={{ color: "var(--mac-purple)" }}>
                {formatSpeed(latest?.network.tx_bytes_per_sec ?? 0)}
              </span>
            </div>
            <div className="text-[11px] text-[var(--mac-text-tertiary)] border-l border-[var(--mac-divider)] pl-4">
              {t("累计 ↓")} {formatBytes(latest?.network.total_rx_bytes ?? 0)} · ↑{" "}
              {formatBytes(latest?.network.total_tx_bytes ?? 0)}
            </div>
          </div>
        </div>
        <AreaSparkline
          series={[
            { data: rxSeries, color: "#34c759", fillOpacity: 0.25 },
            { data: txSeries, color: "#af52de", fillOpacity: 0.22 },
          ]}
          height={82}
        />
      </div>

      {/* Apple networkQuality */}
      <div className="grid grid-cols-12 gap-4">
        <div className="col-span-7 mac-card p-5">
          <div className="flex items-center justify-between mb-4">
            <div className="flex items-center gap-2">
              <Gauge className="w-4 h-4" style={{ color: "var(--mac-accent)" }} />
              <h3 className="text-[13px] font-semibold text-[var(--mac-text)]">{t("网络测速")}</h3>
            </div>
            <span className="text-xs text-[var(--mac-text-secondary)]">Apple networkQuality</span>
          </div>

          <div className="flex flex-col items-center py-2">
            <SpeedGauge mbps={rates?.download_mbps ?? null} phase={progress?.phase ?? "idle"} />

            {progress?.phase === "error" && (
              <div
                className="mt-2 text-xs px-3 py-1.5 rounded-lg"
                style={{ background: "var(--mac-red-soft)", color: "var(--mac-red)" }}
              >
                {progress.error}
              </div>
            )}

            <div className="mt-4">
              {!running ? (
                <button onClick={handleStart} className="mac-btn-primary px-5 py-2">
                  <Play className="w-3.5 h-3.5 fill-current" />
                  {t("开始测速")}
                </button>
              ) : (
                <button
                  onClick={handleStop}
                  className="inline-flex items-center gap-1.5 rounded-lg px-5 py-2 text-xs font-medium cursor-pointer"
                  style={{ background: "var(--mac-red-soft)", color: "var(--mac-red)" }}
                >
                  <Square className="w-3.5 h-3.5 fill-current" />
                  {t("停止测速")}
                </button>
              )}
            </div>
          </div>

          <div className="mt-4 grid grid-cols-4 gap-2 pt-3 border-t border-[var(--mac-divider)] text-center">
            <div className="mac-subcard p-2">
              <div className="text-[10px] text-[var(--mac-text-secondary)]">{t("下载带宽")}</div>
              <div className="mt-0.5 text-sm font-semibold tabular-nums" style={{ color: "var(--mac-green)" }}>
                {rates?.download_mbps != null ? `${rates.download_mbps.toFixed(1)} Mbps` : "-"}
              </div>
            </div>
            <div className="mac-subcard p-2">
              <div className="text-[10px] text-[var(--mac-text-secondary)]">{t("上传带宽")}</div>
              <div className="mt-0.5 text-sm font-semibold tabular-nums" style={{ color: "var(--mac-purple)" }}>
                {rates?.upload_mbps != null ? `${rates.upload_mbps.toFixed(1)} Mbps` : "-"}
              </div>
            </div>
            <div className="mac-subcard p-2">
              <div className="text-[10px] text-[var(--mac-text-secondary)]">{t("空闲延迟")}</div>
              <div className="mt-0.5 text-sm font-semibold tabular-nums" style={{ color: "var(--mac-accent)" }}>
                {result?.ping_ms != null ? `${result.ping_ms.toFixed(0)} ms` : "-"}
              </div>
            </div>
            <div className="mac-subcard p-2">
              <div className="text-[10px] text-[var(--mac-text-secondary)]" title={t("响应度")}>
                {t("响应度 (RPM)")}
              </div>
              <div className="mt-0.5 text-sm font-semibold tabular-nums text-[var(--mac-text)]">
                {result?.responsiveness_rpm != null ? Math.round(result.responsiveness_rpm) : "-"}
              </div>
            </div>
          </div>
        </div>

        {/* History card */}
        <div className="col-span-5 mac-card p-4 flex flex-col">
          <div className="flex items-center gap-2 mb-3">
            <History className="w-4 h-4 text-[var(--mac-text-secondary)]" />
            <h3 className="text-[13px] font-semibold text-[var(--mac-text)]">{t("测速历史记录")}</h3>
          </div>
          {testHistory.length === 0 ? (
            <div className="flex-1 flex items-center justify-center text-xs text-[var(--mac-text-tertiary)]">
              {t("暂无测速记录，点击左侧「开始测速」")}
            </div>
          ) : (
            <div className="space-y-2 overflow-y-auto max-h-[340px] pr-1">
              {testHistory.map((item) => (
                <div key={item.id} className="mac-subcard p-3 text-xs">
                  <div className="flex items-center justify-between text-[11px] text-[var(--mac-text-secondary)] mb-1.5">
                    <span className="font-medium text-[var(--mac-text)]">Apple networkQuality</span>
                    <span>{new Date(item.timestamp_ms).toLocaleTimeString(locale)}</span>
                  </div>
                  <div className="flex items-center justify-between tabular-nums">
                    <span className="font-semibold" style={{ color: "var(--mac-green)" }}>
                      ↓ {item.download_mbps.toFixed(1)} Mbps
                    </span>
                    <span className="font-semibold" style={{ color: "var(--mac-purple)" }}>
                      ↑ {item.upload_mbps.toFixed(1)} Mbps
                    </span>
                    <span style={{ color: "var(--mac-accent)" }}>
                      {item.ping_ms != null ? `${item.ping_ms.toFixed(0)} ms` : "-"}
                    </span>
                    {item.responsiveness_rpm != null && (
                      <span
                        className="text-[10px] px-1.5 py-0.5 rounded font-medium"
                        style={{ background: "var(--mac-accent-soft)", color: "var(--mac-accent)" }}
                      >
                        RPM {Math.round(item.responsiveness_rpm)}
                      </span>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
