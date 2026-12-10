import { useState, type KeyboardEvent, type PointerEvent } from "react";
import type { Anomaly } from "../contract";
import { ChartTip, type TipPosition, type TipRow } from "./ChartTip";
import {
  chartDomain,
  mainlandDuration,
  mainlandMinute,
  mainlandRecess,
  nearestIndex,
  seriesPath,
  timePositions,
  type TimedPoint,
} from "./geometry";
import { usePlotSize } from "./usePlotSize";

type SeriesColor = "up" | "down" | "accent" | "muted" | "amber" | "violet";

export interface Series<T> {
  label: string;
  color: SeriesColor;
  value: (point: T) => number | null;
  dashed?: boolean;
}

interface SeriesPlotProps<T> {
  label: string;
  points: readonly T[];
  series: readonly Series<T>[];
  reference?: number;
  mainland?: boolean;
  compact?: boolean;
  spark?: boolean;
  format: (value: number) => string;
  bars?: (point: T) => number;
  detail?: (point: T) => readonly TipRow[];
  annotations?: readonly Anomaly[];
}

interface Inspection {
  index: number;
  position: TipPosition;
}

export function SeriesPlot<T extends TimedPoint>({
  label,
  points,
  series,
  reference,
  mainland = false,
  compact = false,
  spark = false,
  format,
  bars,
  detail,
  annotations = [],
}: SeriesPlotProps<T>) {
  const { ref, width, height } = usePlotSize();
  const [inspection, setInspection] = useState<Inspection>();
  const positions = timePositions(points, mainland);
  const from = mainland ? 0 : (positions[0] ?? 0);
  const to = mainland ? mainlandDuration : (positions.at(-1) ?? from);
  const left = 2;
  const right = Math.max(left, width - 3);
  const plotEnd = Math.max(5, height - (spark ? 2 : 20));
  const top = spark ? (annotations.length > 0 ? 14 : 3) : 6;
  const bottom = Math.max(top + 1, plotEnd - (bars ? Math.min(26, plotEnd * 0.28) : 0));
  const xPosition = (position: number) => left + ((position - from) / Math.max(1, to - from)) * (right - left);
  const x = (index: number) => xPosition(positions[index] ?? from);
  const domain = chartDomain(
    series.flatMap((item) => points.map(item.value)).filter((value): value is number => value !== null),
    reference,
  );
  const y = (value: number) => bottom - ((value - domain[0]) / (domain[1] - domain[0])) * (bottom - top);
  const activeIndex = inspection ? Math.min(points.length - 1, inspection.index) : -1;
  const activePoint = points[activeIndex];
  const newest = points.at(-1);
  const barMax = bars ? Math.max(1, ...points.map(bars)) : 1;
  const barWidth = Math.max(0.6, Math.min(9, ((right - left) / Math.max(1, to - from)) * 0.8));
  const viewportReady = width > 10 && height > 10;
  const axisTicks = mainland
    ? [{ minute: 0, time: "09:30" }, ...(width >= 105 ? [{ minute: mainlandRecess, time: "午休" }] : []),
      { minute: mainlandDuration, time: "15:00" }]
    : [{ minute: from, time: points[0]?.time }, { minute: to, time: newest?.time }];
  const visibleAnnotations = mainland
    ? annotations.filter((item) => {
      const minute = mainlandMinute(item.time);
      return minute >= Math.max(0, positions[0] ?? 0) && minute <= Math.min(to, positions.at(-1) ?? -1);
    }).sort((a, b) => b.time.localeCompare(a.time))
    : [];
  const marks: { item: Anomaly; x: number; y: number }[] = [];
  if (width >= 85) {
    for (const item of visibleAnnotations) {
      const minute = mainlandMinute(item.time);
      const markX = xPosition(minute);
      const nearest = points[nearestIndex(positions, minute)];
      const value = nearest ? series[0]?.value(nearest) : null;
      if (value != null && marks.every((mark) => Math.abs(mark.x - markX) >= 75)) {
        marks.push({ item, x: markX, y: y(value) });
      }
      if (marks.length === 3) break;
    }
  }

  function inspectPointer(event: PointerEvent<HTMLDivElement>) {
    if (points.length === 0 || right <= left) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const hovered = from + ((event.clientX - rect.left - left) / (right - left)) * (to - from);
    setInspection({
      index: nearestIndex(positions, hovered),
      position: { x: event.clientX, y: event.clientY },
    });
  }

  function inspectKey(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Escape") {
      setInspection(undefined);
      return;
    }
    if (points.length === 0 || !["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    let index = activeIndex < 0 ? points.length - 1 : activeIndex;
    if (event.key === "ArrowLeft") index = Math.max(0, index - 1);
    if (event.key === "ArrowRight") index = Math.min(points.length - 1, index + 1);
    if (event.key === "Home") index = 0;
    if (event.key === "End") index = points.length - 1;
    const rect = event.currentTarget.getBoundingClientRect();
    setInspection({ index, position: { x: rect.left + x(index), y: rect.top + top } });
  }

  const className = spark
    ? `charts-plot charts-spark${compact ? " charts-spark-compact" : ""}`
    : "charts-plot charts-full-plot";

  return (
    <div
      ref={ref}
      className={className}
      role="group"
      aria-label={points.length ? `${label}，用方向键查看分钟明细` : `${label}暂无数据`}
      tabIndex={points.length ? 0 : undefined}
      onPointerMove={inspectPointer}
      onPointerDown={inspectPointer}
      onPointerLeave={() => setInspection(undefined)}
      onBlur={() => setInspection(undefined)}
      onKeyDown={inspectKey}
    >
      {!points.length && <span className="charts-empty" aria-hidden="true">—</span>}
      {viewportReady && points.length > 0 && (
        <svg className="charts-svg" viewBox={`0 0 ${width} ${height}`} aria-hidden="true">
          {!spark && [top, (top + bottom) / 2, bottom].map((tick) => (
            <line key={tick} className="charts-grid" x1={left} x2={right} y1={tick} y2={tick} />
          ))}
          {reference !== undefined && (
            <line className="charts-reference" x1={left} x2={right} y1={y(reference)} y2={y(reference)} />
          )}
          {mainland && !compact && (
            <line className="charts-reference" x1={xPosition(mainlandRecess)} x2={xPosition(mainlandRecess)}
              y1={top} y2={plotEnd} />
          )}
          {bars && points.map((point, index) => {
            const barHeight = (bars(point) / barMax) * (plotEnd - bottom - 2);
            return <rect key={point.time} className="charts-minute-bar" x={x(index) - barWidth / 2}
              y={plotEnd - barHeight} width={barWidth} height={Math.max(0, barHeight)} />;
          })}
          {series.map((item) => {
            const current = newest ? item.value(newest) : null;
            return (
              <g key={item.label} className={`charts-${item.color}`}>
                <path className={item.dashed ? "charts-series charts-dashed" : "charts-series"}
                  d={seriesPath(points, item.value, x, y)} />
                {current !== null && <circle className="charts-marker" cx={x(points.length - 1)}
                  cy={y(current)} r={spark ? 1.65 : 2.3} />}
              </g>
            );
          })}
          {!spark && axisTicks.map((tick, index) => (
            <text key={tick.minute} className="charts-tick" x={xPosition(tick.minute)} y={height - 4}
              textAnchor={index === 0 ? "start" : index === axisTicks.length - 1 ? "end" : "middle"}>
              {tick.time?.slice(0, 5)}
            </text>
          ))}
          {marks.map(({ item, x: markX, y: markY }) => (
            <g key={item.id} className={`charts-${item.direction === "neutral" ? "muted" : item.direction}`}>
              <line className="charts-annotation-line" x1={markX} x2={markX} y1={12} y2={markY} />
              <circle className="charts-marker" cx={markX} cy={markY} r={2} />
              <text className="charts-annotation-label" x={markX < width / 2 ? markX + 3 : markX - 3}
                y={10} textAnchor={markX < width / 2 ? "start" : "end"}>
                {item.name.slice(0, Math.min(6, Math.floor(width / 20)))}
              </text>
            </g>
          ))}
          {activePoint && (
            <line className="charts-crosshair" x1={x(activeIndex)} x2={x(activeIndex)} y1={top} y2={plotEnd} />
          )}
        </svg>
      )}
      {activePoint && inspection && (
        <ChartTip
          position={inspection.position}
          heading={activePoint.time}
          rows={[
            ...series.map((item) => {
              const value = item.value(activePoint);
              return { name: item.label, value: value === null ? "—" : format(value) };
            }),
            ...(detail?.(activePoint) ?? []),
            ...visibleAnnotations.filter((item) => item.time.slice(0, 5) === activePoint.time.slice(0, 5))
              .slice(0, 3).map((item) => ({ name: item.name, value: item.label })),
          ]}
        />
      )}
    </div>
  );
}
