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
  bars?: { series: readonly Series<T>[]; signed?: boolean };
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
  const sortedAnnotations = mainland && points.length
    ? [...annotations].sort((a, b) => b.time.localeCompare(a.time))
    : [];
  const rising = sortedAnnotations.find((item) => item.direction === "up");
  const falling = sortedAnnotations.find((item) => item.direction === "down");
  const marks = [rising, falling].filter((item) => item !== undefined);
  const top = spark ? (rising ? 14 : 3) : 6;
  const endWithoutLabels = height - (spark ? 2 : 20);
  const plotEnd = Math.max(5, endWithoutLabels - (falling ? 13 : 0));
  const stripHeight = bars ? Math.min(bars.signed ? 68 : 26, Math.max(0, endWithoutLabels - top) * 0.32) : 0;
  const bottom = Math.max(top + 1, plotEnd - stripHeight);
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
  const barValues = bars?.series.map((item) => ({ item, values: points.map(item.value) })) ?? [];
  const barMax = Math.max(1, ...barValues.flatMap(({ values }) => values.map((value) => Math.abs(value ?? 0))));
  const barGroupWidth = Math.min(9, ((right - left) / Math.max(1, to - from)) * 0.92);
  const barWidth = barGroupWidth / Math.max(1, barValues.length);
  const showStripLabel = bars?.signed && stripHeight >= 40;
  const barTop = bottom + (showStripLabel ? 14 : 2);
  const barZero = bars?.signed ? (barTop + plotEnd) / 2 : plotEnd;
  const barScale = Math.max(0, barZero - barTop) / barMax;
  const viewportReady = width > 10 && height > 10;
  const axisTicks = mainland
    ? [{ minute: 0, time: "09:30" }, ...(width >= 105 ? [{ minute: mainlandRecess, time: "午休" }] : []),
      { minute: mainlandDuration, time: "15:00" }]
    : [{ minute: from, time: points[0]?.time }, { minute: to, time: newest?.time }];

  function inspectPointer(event: PointerEvent<HTMLDivElement>) {
    if (points.length === 0 || right <= left) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const pointerX = (event.clientX - rect.left) * (width / rect.width);
    const hovered = from + ((pointerX - left) / (right - left)) * (to - from);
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
    setInspection({ index, position: { x: rect.left + x(index) * (rect.width / width), y: rect.top + top * (rect.height / height) } });
  }

  const className = spark
    ? `charts-plot charts-spark${compact ? " charts-spark-compact" : ""}${marks.length ? " charts-spark-annotated" : ""}`
    : "charts-plot charts-full-plot";

  return (
    <div
      ref={ref}
      className={className}
      role="group"
      aria-label={points.length ? [label, ...marks.map((item) => `${item.time} ${item.name} ${item.label}`),
        "用方向键查看分钟明细"].join("，") : `${label}暂无数据`}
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
          {showStripLabel && <text className="charts-tick" x={left} y={bottom + 11}>较前一分钟</text>}
          {bars?.signed && <line className="charts-reference" x1={left} x2={right} y1={barZero} y2={barZero} />}
          {barValues.map(({ item, values }, groupIndex) => (
            <g key={item.label} className={`charts-${item.color}`}>
              {values.map((value, index) => {
                if (!value) return null;
                const barHeight = Math.abs(value) * barScale;
                return (
                  <rect key={index} className={bars?.signed ? "charts-delta-bar" : spark ? "charts-volume-bar" : "charts-minute-bar"}
                    x={x(index) - barGroupWidth / 2 + groupIndex * barWidth}
                    y={value > 0 ? barZero - barHeight : barZero} width={barWidth} height={barHeight} />
                );
              })}
            </g>
          ))}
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
          {marks.map((item) => {
            const time = item.time.slice(0, 5);
            const minute = mainlandMinute(time);
            const match = points.findIndex((point) => point.time.slice(0, 5) === time);
            const point = points[match < 0 ? nearestIndex(positions, minute) : match];
            const inRange = minute >= 0 && minute <= to
              && time >= (points[0]?.time.slice(0, 5) ?? "") && time <= (newest?.time.slice(0, 5) ?? "");
            const value = inRange && point ? series[0]?.value(point) : null;
            const markX = xPosition(Math.max(from, Math.min(to, minute)));
            const above = item.direction === "up";
            const labelY = above ? 11 : height - 2;
            const capacity = Math.floor((right - left) / 11);
            const name = item.name.length > capacity ? `${item.name.slice(0, Math.max(0, capacity - 1))}…` : item.name;
            const halfWidth = name.length * 5.5;
            const labelX = Math.max(left + halfWidth, Math.min(markX, right - halfWidth));
            return (
              <g key={item.id} className={`charts-${item.direction}`}>
                <title>{[item.time, item.name, item.label, item.value].filter(Boolean).join(" ")}</title>
                {value != null && <>
                  <line className="charts-annotation-line" x1={markX} x2={markX}
                    y1={above ? labelY + 2 : labelY - 11} y2={y(value)} />
                  <circle className="charts-marker" cx={markX} cy={y(value)} r={2} />
                </>}
                <text className="charts-annotation-label" x={labelX} y={labelY} textAnchor="middle">{name}</text>
              </g>
            );
          })}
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
            ...[...marks, ...sortedAnnotations.filter((item) => !marks.includes(item))]
              .filter((item) => item.time.slice(0, 5) === activePoint.time.slice(0, 5))
              .slice(0, 3).map((item) => ({ name: item.name, value: item.value ? `${item.label} ${item.value}` : item.label })),
          ]}
        />
      )}
    </div>
  );
}
