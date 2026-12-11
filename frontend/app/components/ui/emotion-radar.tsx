import * as React from "react";

export type EmotionValues = {
  valence: number;
  arousal: number;
  control: number;
  trust: number;
  distance: number;
  boundary: number;
};

export type EmotionDimension = { key: keyof EmotionValues; label: string; explanation?: string };

const DIMS: readonly EmotionDimension[] = [
  { key: "valence", label: "心情" },
  { key: "arousal", label: "活跃" },
  { key: "control", label: "从容" },
  { key: "trust", label: "信任" },
  { key: "distance", label: "距离" },
  { key: "boundary", label: "边界" },
];

function normalize(v: number, key: keyof EmotionValues): number {
  if (key === "valence") return (v + 1) / 2;
  return Math.max(0, Math.min(1, v));
}

function toPoint(value: number, index: number, total: number, cx: number, cy: number, r: number): [number, number] {
  const angle = (Math.PI * 2 * index) / total - Math.PI / 2;
  return [cx + r * value * Math.cos(angle), cy + r * value * Math.sin(angle)];
}

function polygonPoints(values: EmotionValues, dimensions: readonly EmotionDimension[], cx: number, cy: number, r: number): string {
  return dimensions.map(({ key }, i) => {
    const [x, y] = toPoint(normalize(values[key], key), i, dimensions.length, cx, cy, r);
    return `${x},${y}`;
  }).join(" ");
}

export function EmotionRadar({
  base,
  current,
  size = 200,
  dimensions = DIMS,
}: {
  base: EmotionValues;
  current?: EmotionValues;
  size?: number;
  /** 可选展示定义；未传入时保留既有 RoleEdit/能力页行为及数值方向。 */
  dimensions?: readonly EmotionDimension[];
}) {
  const cx = size / 2;
  const cy = size / 2;
  const r = size * 0.38;
  const levels = [0.25, 0.5, 0.75, 1];
  const hasDiff = current && JSON.stringify(current) !== JSON.stringify(base);

  return (
    // CSS 变量在 SVG 内通过 style 传递，确保跨主题正确渲染
    <svg
      width={size}
      height={size}
      viewBox={`0 0 ${size} ${size}`}
      aria-label="情感雷达图"
      style={{
        "--radar-grid": "color-mix(in srgb, currentColor 15%, transparent)",
        "--radar-base-fill": "color-mix(in srgb, currentColor 12%, transparent)",
        "--radar-base-stroke": "color-mix(in srgb, currentColor 40%, transparent)",
        "--radar-curr-fill": "color-mix(in srgb, currentColor 22%, transparent)",
        "--radar-curr-stroke": "currentColor",
        "--radar-label": "color-mix(in srgb, currentColor 60%, transparent)",
      } as React.CSSProperties}
    >
      {/* grid rings */}
      {levels.map((l) => (
        <polygon
          key={l}
          points={dimensions.map((_, i) => {
            const [x, y] = toPoint(l, i, dimensions.length, cx, cy, r);
            return `${x},${y}`;
          }).join(" ")}
          fill="none"
          stroke="var(--radar-grid)"
          strokeWidth={1}
        />
      ))}
      {/* axes */}
      {dimensions.map(({ key }, i) => {
        const [x, y] = toPoint(1, i, dimensions.length, cx, cy, r);
        return <line key={key} x1={cx} y1={cy} x2={x} y2={y} stroke="var(--radar-grid)" strokeWidth={1} />;
      })}
      {/* base polygon */}
      <polygon
        points={polygonPoints(base, dimensions, cx, cy, r)}
        fill="var(--radar-base-fill)"
        stroke="var(--radar-base-stroke)"
        strokeWidth={1.5}
        strokeDasharray="4 3"
      />
      {/* current polygon — only when it differs from base */}
      {hasDiff && (
        <polygon
          points={polygonPoints(current!, dimensions, cx, cy, r)}
          fill="var(--radar-curr-fill)"
          stroke="var(--radar-curr-stroke)"
          strokeWidth={2}
        />
      )}
      {/* labels */}
      {dimensions.map(({ key, label, explanation }, i) => {
        const [x, y] = toPoint(1.22, i, dimensions.length, cx, cy, r);
        return (
          <text
            key={key}
            x={x}
            y={y}
            textAnchor="middle"
            dominantBaseline="middle"
            fontSize={size * 0.058}
            fill="var(--radar-label)"
          >
            {explanation ? <title>{`${label}：${explanation}`}</title> : null}
            {label}
          </text>
        );
      })}
    </svg>
  );
}
