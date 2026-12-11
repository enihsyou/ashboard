import { useState, type KeyboardEvent, type PointerEvent } from "react";
import { ChartTip, type TipPosition, type TipRow } from "./ChartTip";
import {
  chartDomain,
  nearestIndex,
  seriesPath,
  timePositions,
  tradingSessions,
  type TimedPoint,
  type TradingSession,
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
  session?: TradingSession;
  compact?: boolean;
  spark?: boolean;
  format: (value: number) => string;
  formatChange?: (value: number) => string;
  baselineBars?: (point: T) => number | null;
  bottomBars?: { label: string; value: (point: T) => number | null; color: (point: T, index: number) => SeriesColor };
  detail?: (point: T) => readonly TipRow[];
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
  session,
  compact = false,
  spark = false,
  format,
  formatChange,
  baselineBars,
  bottomBars,
  detail,
}: SeriesPlotProps<T>) {
  const { ref, width, height } = usePlotSize();
  const [inspection, setInspection] = useState<Inspection>();
  const positions = timePositions(points, session);
  const schedule = session ? tradingSessions[session] : undefined;
  const from = schedule ? 0 : (positions[0] ?? 0);
  const to = schedule?.duration ?? positions.at(-1) ?? from;
  const showPriceAxes = formatChange !== undefined && width >= 210;
  const left = showPriceAxes ? 55 : 2;
  const right = Math.max(left, width - (showPriceAxes ? 49 : 3));
  const top = spark ? 3 : showPriceAxes ? 10 : 6;
  const plotEnd = Math.max(top + 1, height - (spark ? 2 : 20));
  const bottomValues = bottomBars ? points.map(bottomBars.value) : [];
  const bottomMax = Math.max(0, ...bottomValues.map((value) => value ?? 0));
  const stripHeight = bottomMax > 0 ? Math.min(60, (plotEnd - top) * 0.22) : 0;
  const bottom = plotEnd - stripHeight;
  const xPosition = (position: number) => left + ((position - from) / Math.max(1, to - from)) * (right - left);
  const x = (index: number) => xPosition(positions[index] ?? from);
  const domain = chartDomain(
    series.flatMap((item) => points.map(item.value)).filter((value): value is number => value !== null),
    reference,
  );
  if (formatChange && reference !== undefined) {
    const radius = Math.max(reference - domain[0], domain[1] - reference);
    domain[0] = reference - radius;
    domain[1] = reference + radius;
  }
  const y = (value: number) => bottom - ((value - domain[0]) / (domain[1] - domain[0])) * (bottom - top);
  const activeIndex = inspection ? Math.min(points.length - 1, inspection.index) : -1;
  const activePoint = points[activeIndex];
  const newest = points.at(-1);
  const barValues = baselineBars ? points.map(baselineBars) : [];
  const barMax = Math.max(0, ...barValues.map((value) => Math.abs(value ?? 0)));
  const barZero = reference === undefined ? undefined : y(reference);
  const barWidth = Math.min(9, ((right - left) / Math.max(1, to - from)) * 0.92);
  const barScale = barZero === undefined || barMax === 0
    ? 0 : Math.min(barZero - top, bottom - barZero) * 0.62 / barMax;
  const viewportReady = width > 10 && height > 10;
  const axisTicks = schedule
    ? [{ minute: 0, time: "09:30" }, ...(width >= 105 ? [{ minute: schedule.morningMinutes, time: "午休" }] : []),
      { minute: schedule.duration, time: schedule.close }]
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
          {!spark && [domain[1], (domain[0] + domain[1]) / 2, domain[0]].map((value) => (
            <g key={value}>
              <line className="charts-grid" x1={left} x2={right} y1={y(value)} y2={y(value)} />
              {showPriceAxes && <>
                <text className="charts-tick charts-price-tick" x={left - 5} y={y(value)} textAnchor="end" dominantBaseline="central">
                  {format(value)}
                </text>
                <text className="charts-tick charts-price-tick" x={right + 5} y={y(value)} dominantBaseline="central">
                  {formatChange(value)}
                </text>
              </>}
            </g>
          ))}
          {reference !== undefined && (
            <line className={formatChange ? "charts-reference charts-baseline" : "charts-reference"}
              x1={left} x2={right} y1={y(reference)} y2={y(reference)} />
          )}
          {schedule && !compact && (
            <line className="charts-reference" x1={xPosition(schedule.morningMinutes)} x2={xPosition(schedule.morningMinutes)}
              y1={top} y2={plotEnd} />
          )}
          {barZero !== undefined && barScale > 0 && barValues.map((value, index) => {
            if (!value) return null;
            const barHeight = Math.abs(value) * barScale;
            return (
              <rect key={index} className={`charts-baseline-bar charts-${value > 0 ? "up" : "down"}`}
                x={x(index) - barWidth / 2} y={value > 0 ? barZero - barHeight : barZero}
                width={barWidth} height={barHeight} />
            );
          })}
          {bottomBars && stripHeight > 0 && <>
            {showPriceAxes && <text className="charts-tick" x={left - 5} y={bottom + stripHeight / 2}
              textAnchor="end" dominantBaseline="central">{bottomBars.label}</text>}
            {bottomValues.map((value, index) => {
              const point = points[index];
              if (!point || !value) return null;
              const barHeight = value / bottomMax * Math.max(0, stripHeight - 4);
              return (
                <rect key={index} className={`charts-minute-bar charts-${bottomBars.color(point, index)}`}
                  x={x(index) - barWidth / 2} y={plotEnd - barHeight} width={barWidth} height={barHeight} />
              );
            })}
          </>}
          {series.map((item) => {
            const lastIndex = points.findLastIndex((point) => item.value(point) !== null);
            const lastPoint = points[lastIndex];
            const current = lastPoint ? item.value(lastPoint) : null;
            return (
              <g key={item.label} className={`charts-${item.color}`}>
                <path className={item.dashed ? "charts-series charts-dashed" : "charts-series"}
                  d={seriesPath(points, item.value, x, y)} />
                {current !== null && <circle className="charts-marker" cx={x(lastIndex)}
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
          ]}
        />
      )}
    </div>
  );
}
