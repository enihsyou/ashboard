import { memo, useId } from "react";
import { useInspection } from "./useInspection";
import type { BreadthBin, BreadthDistributionStats, BreadthPoint } from "../contract";
import { ChartTip } from "./ChartTip";
import { formatDelta, formatInteger } from "../presentation";
import { SeriesPlot, type Series } from "./SeriesPlot";
import { usePlotSize } from "./usePlotSize";

interface DistributionProps {
  stale: boolean;
  bins: readonly BreadthBin[];
  stats: BreadthDistributionStats | null;
}

export function BreadthDistribution({ bins, stats, stale }: DistributionProps) {
  const { ref, width, height } = usePlotSize();
  const legendId = useId();
  const orderedBins = [...bins].reverse();
  const left = 2;
  const right = width - left;
  const top = stats ? 33 : 17;
  const bottom = height - 17;
  const columnWidth = (right - left) / bins.length;
  const max = Math.max(0, ...orderedBins.map((bin) => bin.count));
  const peak = orderedBins.findIndex((bin) => bin.count === max);
  const x = (index: number) => left + (index + 0.5) * columnWidth;
  const tickX = (index: number) => Math.max(18, Math.min(width - 18, x(index)));
  // Offset the 3px dashes so both colors remain visible when the lines coincide.
  const markers = stats ? [
    { label: "平均", value: stats.mean_pct, color: "charts-violet", offset: 0 },
    { label: "中位数", value: stats.median_pct, color: "charts-amber", offset: 3 },
  ] : [];
  const { active, handlers } = useInspection({
    width, x, anchorYRatio: 0.5,
    indexAt(pointerX) {
      const index = Math.floor((pointerX - left) / columnWidth);
      return orderedBins[index] ? index : undefined;
    },
    count: bins.length, initial: Math.floor(bins.length / 2),
  });
  const activeBin = active ? orderedBins[active.index] : undefined;
  const tickStep = right - left >= 155 ? 5 : 10;

  return (
    <div
      ref={ref}
      className="charts-plot charts-full-plot"
      role="group"
      aria-label="最新涨跌幅分布，按回车查看各档"
      aria-describedby={stats ? legendId : undefined}
      tabIndex={0}
      {...handlers}
    >
      {stats && (
        <div id={legendId} className="charts-distribution-legend">
          {markers.map(({ label, value, color, offset }) => (
            <span key={label} className={color}>
              <svg aria-hidden="true" width="15" height="6">
                <line className="charts-distribution-marker charts-dashed"
                  x1="0" x2="15" y1="3" y2="3" strokeDashoffset={offset} />
              </svg>
              {label} {formatDelta(value, "%")}
            </span>
          ))}
        </div>
      )}
      {right > left && bottom > top && (
        <svg className="charts-svg" viewBox={`0 0 ${width} ${height}`} aria-hidden="true">
          <line className="charts-grid" x1={left} x2={right} y1={bottom} y2={bottom} />
          {max > 0 && <>
            <line className="charts-grid" x1={left} x2={right} y1={top} y2={top} />
            <text className="charts-tick" x={tickX(peak)} y={top - 4} textAnchor="middle">
              {formatInteger(max)}
            </text>
          </>}
          {orderedBins.map((bin, index) => {
            const mid = x(index);
            const size = columnWidth * 0.76;
            const barHeight = max ? (bin.count / max) * (bottom - top) : 0;
            const color = stale || bin.direction === "neutral" ? "muted" : bin.direction;
            const label = bin.label.replace("−", "-");
            const axisValue = Number.parseFloat(label);
            const showLabel = axisValue % tickStep === 0;
            return (
              <g key={bin.range} className={`charts-${color}`}>
                {active?.index === index && (
                  <rect className="charts-bin-highlight" x={mid - columnWidth / 2} y={top} width={columnWidth} height={bottom - top} />
                )}
                <rect className="charts-bin-bar" x={mid - size / 2} y={bottom - barHeight}
                  width={size} height={barHeight} rx={Math.min(1.5, size / 2)} />
                {showLabel && (
                  <text className="charts-tick" textAnchor="middle" x={tickX(index)}
                    y={height - 3}>
                    {label}
                  </text>
                )}
              </g>
            );
          })}
          {activeBin && active && <line className="charts-crosshair" x1={x(active.index)} x2={x(active.index)} y1={top} y2={bottom} />}
          {markers.map(({ label, value, color, offset }) => {
            // Integer ticks sit at bin centers, with zero in the middle.
            const index = Math.max(0, Math.min(bins.length - 1, (bins.length - 1) / 2 + value));
            const markerX = x(index);
            return (
              <line key={label} className={`charts-distribution-marker charts-dashed ${color}`}
                x1={markerX} x2={markerX} y1={top} y2={bottom} strokeDashoffset={offset} />
            );
          })}
        </svg>
      )}
      {active && activeBin && (
        <ChartTip heading={activeBin.range} position={active.position}
          rows={[{ name: "家数", value: formatInteger(activeBin.count) }]} />
      )}
    </div>
  );
}

export const BreadthChart = memo(function BreadthChart({ points, total = 0, area = false, showLimits, onToggle }: {
  total?: number;
  area?: boolean;
  points: readonly BreadthPoint[];
  showLimits: boolean;
  onToggle?: () => void;
}) {
  const gradientId = useId();
  const bounded = total > 0 && points.every(point => point.up + point.down <= total);
  const stacked = area && bounded;
  const up: Series<BreadthPoint> = { label: "上涨", color: "up", value: point => point.up };
  const down: Series<BreadthPoint> = { label: "下跌", color: "down", value: point => point.down };
  const extra = showLimits ? [
    { label: "涨停", color: "limit-up", value: (point: BreadthPoint) => point.limit_up ?? null, overlayScale: true, width: 1 },
    { label: "跌停", color: "limit-down", value: (point: BreadthPoint) => point.limit_down ?? null, overlayScale: true, width: 1 },
  ] as const : [];
  return (
    <SeriesPlot
      preset="full"
      label={stacked ? "涨跌平家数占比" : showLimits ? "涨跌及涨跌停家数分时" : "涨跌家数分时"}
      onToggle={onToggle}
      points={points}
      session="mainland"
      domain={bounded ? [0, total] : undefined}
      format={(value) => `${formatInteger(value)} 家`}
      series={stacked ? extra : [up, down, ...extra]}
      tipSeries={stacked ? [
        up,
        { label: "平盘", color: "muted", value: point => total - point.up - point.down },
        down,
        ...extra,
      ] : undefined}
      underlay={stacked ? ({ top, bottom, positions, xPosition }) => {
        const scale = (bottom - top) / total;
        const segments = [];
        // Minute labels mark the end of a bar. Leave gaps and future minutes empty.
        for (let start = 0; start < points.length;) {
          let end = start;
          while (end + 1 < points.length && positions[end + 1]! - positions[end]! <= 1) end++;
          const left = xPosition(Math.max(0, positions[start]! - 1));
          const right = xPosition(positions[end]!);
          const rising: number[] = [], falling: number[] = [];
          for (let i = start; i <= end; i++) {
            const point = points[i]!;
            const x = xPosition(positions[i]!);
            const upper = top + point.up * scale;
            const lower = bottom - point.down * scale;
            if (i === start) {
              rising.push(left, upper);
              falling.push(left, lower);
            }
            rising.push(x, upper);
            falling.push(x, lower);
          }
          const upperEdge = rising.join(" "), lowerEdge = falling.join(" ");
          segments.push(
            <g key={start}>
              <polygon points={`${left} ${top} ${upperEdge} ${right} ${top}`} fill={`url(#${gradientId}-up)`} />
              <polygon points={`${left} ${bottom} ${lowerEdge} ${right} ${bottom}`} fill={`url(#${gradientId}-down)`} />
              <polyline points={upperEdge} className="charts-series charts-up" />
              <polyline points={lowerEdge} className="charts-series charts-down" />
            </g>
          );
          start = end + 1;
        }
        return <>
          <defs>
            {(["up", "down"] as const).map(direction => (
              <linearGradient key={direction} id={`${gradientId}-${direction}`} x1="0" x2="0"
                y1={direction === "up" ? "0%" : "100%"} y2={direction === "up" ? "100%" : "0%"}
                className={`charts-${direction}`}>
                <stop offset="0%" stopColor="color-mix(in srgb, currentColor 82%, gray)" stopOpacity={0.05} />
                <stop offset="100%" stopColor="color-mix(in srgb, currentColor 82%, gray)" stopOpacity={0.25} />
              </linearGradient>
            ))}
          </defs>
          {segments}
        </>;
      } : undefined}
    />
  );
})
