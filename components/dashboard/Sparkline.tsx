// Tiny dependency-free sparkline (custom SVG, preserveAspectRatio none so
// it stretches fluidly inside bento tiles). Time flows left→right.

export function sparklinePoints(
  values: number[],
  width = 100,
  height = 32,
  padding = 2
): string {
  if (!values.length) return "";
  const max = Math.max(...values, 1);
  const min = Math.min(...values, 0);
  const range = max - min || 1;
  const stepX = (width - padding * 2) / Math.max(1, values.length - 1);
  return values
    .map((v, i) => {
      const x = padding + i * stepX;
      const y = height - padding - ((v - min) / range) * (height - padding * 2);
      return `${x.toFixed(2)},${y.toFixed(2)}`;
    })
    .join(" ");
}

export default function Sparkline({
  values,
  className = "",
  stroke = "var(--color-brand)",
  fill = "var(--color-accent)",
}: {
  values: number[];
  className?: string;
  stroke?: string;
  fill?: string;
}) {
  if (!values || values.length < 2) return null;
  const points = sparklinePoints(values);
  const area = `0,32 ${points} 100,32`;
  return (
    <svg
      viewBox="0 0 100 32"
      preserveAspectRatio="none"
      className={`w-full h-12 ${className}`}
      role="img"
      aria-label="مصروفات آخر 14 يوم"
    >
      <polygon points={area} fill={fill} opacity={0.18} />
      <polyline
        points={points}
        fill="none"
        stroke={stroke}
        strokeWidth={2}
        vectorEffect="non-scaling-stroke"
        strokeLinejoin="round"
        strokeLinecap="round"
      />
    </svg>
  );
}
