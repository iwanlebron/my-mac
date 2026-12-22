import React from "react";

interface Series {
  data: number[];
  color: string;
  fillOpacity?: number;
}

interface AreaSparklineProps {
  series: Series[];
  max?: number;
  height?: number;
  className?: string;
}

export const AreaSparkline: React.FC<AreaSparklineProps> = ({
  series,
  max,
  height = 72,
  className = "",
}) => {
  const width = 320;
  const allValues = series.flatMap((s) => s.data);
  const computedMax = max ?? Math.max(10, ...allValues, 1);

  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      preserveAspectRatio="none"
      className={`w-full overflow-visible ${className}`}
      style={{ height }}
    >
      <defs>
        {series.map((s, idx) => (
          <linearGradient
            key={idx}
            id={`spark-grad-${idx}-${s.color.replace(/[^a-zA-Z0-9]/g, "")}`}
            x1="0"
            y1="0"
            x2="0"
            y2="1"
          >
            <stop offset="0%" stopColor={s.color} stopOpacity={s.fillOpacity ?? 0.26} />
            <stop offset="100%" stopColor={s.color} stopOpacity={0.0} />
          </linearGradient>
        ))}
      </defs>
      {[0.25, 0.5, 0.75].map((ratio) => (
        <line
          key={ratio}
          x1={0}
          y1={height * ratio}
          x2={width}
          y2={height * ratio}
          style={{ stroke: "var(--mac-grid-line)" }}
          strokeDasharray="3 3"
        />
      ))}
      {series.map((s, idx) => {
        const pts = s.data.length > 0 ? s.data : [0, 0];
        const padded = pts.length === 1 ? [pts[0], pts[0]] : pts;
        const stepX = width / Math.max(padded.length - 1, 1);
        const coords = padded.map((v, i) => {
          const x = i * stepX;
          const clamped = Math.max(0, Math.min(v, computedMax));
          const y = height - (clamped / computedMax) * (height - 4) - 2;
          return [x, y] as const;
        });
        const linePath = coords
          .map(([x, y], i) => `${i === 0 ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`)
          .join(" ");
        const areaPath = `${linePath} L${width},${height} L0,${height} Z`;
        const gradId = `spark-grad-${idx}-${s.color.replace(/[^a-zA-Z0-9]/g, "")}`;

        return (
          <g key={idx}>
            <path d={areaPath} fill={`url(#${gradId})`} />
            <path
              d={linePath}
              fill="none"
              stroke={s.color}
              strokeWidth={1.8}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </g>
        );
      })}
    </svg>
  );
};
