import React from "react";

interface SpeedGaugeProps {
  mbps: number;
  phase: string;
  progressPct: number;
}

export const SpeedGauge: React.FC<SpeedGaugeProps> = ({ mbps, phase, progressPct }) => {
  const norm = mbps <= 0 ? 0 : Math.min(1, Math.log10(mbps + 1) / Math.log10(1001));
  const r = 84;
  const cx = 110;
  const cy = 110;
  const startAngle = 140;
  const sweep = 260;
  const circumference = 2 * Math.PI * r;
  const arcLen = (sweep / 360) * circumference;
  const dashOffset = arcLen * (1 - norm);

  const phaseColor =
    phase === "upload"
      ? "var(--mac-purple-bar)"
      : phase === "apple_nq"
        ? "var(--mac-accent)"
        : phase === "error"
          ? "var(--mac-red-bar)"
          : "var(--mac-green-bar)";

  const phaseLabel: Record<string, string> = {
    idle: "就绪",
    ping: "测延迟中...",
    download: "下行测速中",
    upload: "上行测速中",
    apple_nq: "Apple 官方综合评估中...",
    done: "测速完成",
    cancelled: "已停止",
    error: "测速失败",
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
          {mbps >= 100 ? mbps.toFixed(0) : mbps.toFixed(1)}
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
          {phaseLabel[phase] ?? phase}
        </text>
      </svg>
      {progressPct > 0 && progressPct < 100 && (
        <div
          className="mt-1 w-44 h-1.5 rounded-full overflow-hidden"
          style={{ background: "var(--mac-track)" }}
        >
          <div
            className="h-full rounded-full transition-all duration-200"
            style={{ width: `${Math.min(100, progressPct)}%`, background: phaseColor }}
          />
        </div>
      )}
    </div>
  );
};
