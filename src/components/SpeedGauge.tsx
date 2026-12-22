import { useI18n } from "../i18n";
import React from "react";
import type { SpeedTestProgress } from "../types";

interface SpeedGaugeProps {
  mbps: number | null;
  phase: SpeedTestProgress["phase"] | "idle";
}

export const SpeedGauge: React.FC<SpeedGaugeProps> = ({ mbps, phase }) => {
  const { t } = useI18n();
  const norm = mbps == null || mbps <= 0 ? 0 : Math.min(1, Math.log10(mbps + 1) / Math.log10(1001));
  const r = 84;
  const cx = 110;
  const cy = 110;
  const startAngle = 140;
  const sweep = 260;
  const circumference = 2 * Math.PI * r;
  const arcLen = (sweep / 360) * circumference;
  const dashOffset = arcLen * (1 - norm);

  const phaseColor = phase === "running" ? "var(--mac-accent)" : "var(--mac-green-bar)";
  const phaseLabel = {
    idle: t("就绪"),
    running: mbps == null ? t("准备中…") : t("实时下载"),
    done: t("测速完成 · 下载"),
    cancelled: t("已停止"),
    error: t("测速失败"),
  };

  return (
    <div className="relative flex flex-col items-center justify-center">
      <svg width={220} height={195} viewBox="0 0 220 195">
        <g transform={`rotate(${startAngle} ${cx} ${cy})`}>
          <circle
            cx={cx}
            cy={cy}
            r={r}
            fill="none"
            style={{ stroke: "var(--mac-track)" }}
            strokeWidth={12}
            strokeDasharray={`${arcLen} ${circumference}`}
            strokeLinecap="round"
          />
          <circle
            cx={cx}
            cy={cy}
            r={r}
            fill="none"
            style={{
              stroke: phaseColor,
              transition: "stroke-dashoffset 180ms ease-out, stroke 200ms ease",
            }}
            strokeWidth={12}
            strokeDasharray={`${arcLen} ${circumference}`}
            strokeDashoffset={dashOffset}
            strokeLinecap="round"
          />
        </g>
        <text
          x={cx}
          y={cy - 4}
          textAnchor="middle"
          className="font-semibold tabular-nums"
          style={{ fontSize: 34, fill: "var(--mac-text)" }}
        >
          {mbps != null ? mbps.toFixed(1) : phase === "idle" ? "0.0" : "—"}
        </text>
        <text
          x={cx}
          y={cy + 20}
          textAnchor="middle"
          className="text-xs font-medium"
          style={{ fill: "var(--mac-text-secondary)" }}
        >
          Mbps
        </text>
        <text
          x={cx}
          y={cy + 46}
          textAnchor="middle"
          className="text-xs"
          style={{ fill: "var(--mac-text-secondary)" }}
        >
          {phaseLabel[phase]}
        </text>
      </svg>
    </div>
  );
};
