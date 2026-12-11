import { use, useState, type KeyboardEvent, type PointerEvent } from "react";
import type { LoadState } from "../contract";
import { loadMessage, StreamFailed } from "../data-status";
import { ChartTip, type TipPosition, type TipRow } from "./ChartTip";
import {
  beijingTime,
  chartDomain,
  marketTimeLayout,
  nearestIndex,
  seriesPath,
  timePositions,
  tradingSessions,
  type MarketTimeAxis,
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
  revealOnArrival?: boolean;
}

interface SeriesPlotProps<T> {
  label: string;
  points: readonly T[];
  chartState?: LoadState;
  series: readonly Series<T>[];
  reference?: number;
  session?: TradingSession;
  timeAxis?: MarketTimeAxis;
  hideTimeLabels?: boolean;
  compact?: boolean;
  spark?: boolean;
  format: (value: number) => string;
  formatChange?: (value: number) => string;
  baselineBars?: (point: T) => number | null;
  baselineBarFill?: number;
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
  chartState = "ready",
  series,
  reference,
  session,
  timeAxis,
  hideTimeLabels = false,
  compact = false,
  spark = false,
  format,
  formatChange,
  baselineBars,
  baselineBarFill,
  bottomBars,
  detail,
}: SeriesPlotProps<T>) {
  const { ref, width, height } = usePlotSize();
  const [inspection, setInspection] = useState<Inspection>();
  const emptyMessage = loadMessage(chartState, "暂无分时", use(StreamFailed));
  const marketTime = timeAxis && marketTimeLayout(timeAxis);
  const showTimeAxis = !!marketTime;
  const showTimeLabels = !hideTimeLabels && (!spark || showTimeAxis);
  const positions = marketTime?.positions ?? timePositions(points, session);
  const schedule = session && !showTimeAxis ? tradingSessions[session] : undefined;
  const from = marketTime || schedule ? 0 : (positions[0] ?? 0);
  const to = marketTime?.duration ?? schedule?.duration ?? positions.at(-1) ?? from;
  const dividers = marketTime?.dividers ?? (schedule && !compact ? [schedule.morningMinutes] : []);
  const showPriceAxes = formatChange !== undefined && width >= 210;
  const left = showPriceAxes ? 55 : 2;
  const right = Math.max(left, width - (showPriceAxes ? 49 : 3));
  const top = spark ? 3 : showPriceAxes ? 10 : 6;
  const plotEnd = Math.max(top + 1, height - (showTimeLabels ? (showTimeAxis ? 14 : 20) : 2));
  const bottomValues = bottomBars ? points.map(bottomBars.value) : [];
  const bottomMax = Math.max(0, ...bottomValues.map((value) => value ?? 0));
  const stripHeight = bottomMax > 0 ? Math.min(60, (plotEnd - top) * 0.22) : 0;
  const bottom = plotEnd - stripHeight;
  const xPosition = (position: number) => left + ((position - from) / Math.max(1, to - from)) * (right - left);
  const x = (index: number) => xPosition(positions[index] ?? from);
  const barValues = baselineBars ? points.map((point) => baselineBars(point) ?? 0) : [];
  const positiveBarMax = Math.max(0, ...barValues);
  const negativeBarMax = -Math.min(0, ...barValues);
  const barMax = Math.max(positiveBarMax, negativeBarMax);
  const domain = chartDomain(
    series.flatMap((item) => points.map(item.value)).filter((value): value is number => value !== null),
    reference,
  );
  if (formatChange && reference !== undefined) {
    const radius = Math.max(reference - domain[0], domain[1] - reference);
    domain[0] = reference - radius;
    domain[1] = reference + radius;
  } else if (barMax > 0 && reference !== undefined) {
    // Keep at least a quarter of the plot available for bars on either side.
    const room = Math.max(reference - domain[0], domain[1] - reference) / 3;
    domain[0] = Math.min(domain[0], reference - room);
    domain[1] = Math.max(domain[1], reference + room);
  }
  const y = (value: number) => bottom - ((value - domain[0]) / (domain[1] - domain[0])) * (bottom - top);
  const activeIndex = inspection ? Math.min(points.length - 1, inspection.index) : -1;
  const activePoint = points[activeIndex];
  const newest = points.at(-1);
  const barZero = reference === undefined ? undefined : y(reference);
  const barWidth = Math.min(9, ((right - left) / Math.max(1, to - from)) * 0.92);
  let barScale = 0;
  if (barZero !== undefined && barMax > 0) {
    const above = barZero - top;
    const below = bottom - barZero;
    // Fit both directions with one scale, using the space available on each side.
    barScale = baselineBarFill === undefined
      ? Math.min(above, below) * 0.62 / barMax
      : baselineBarFill / Math.max(positiveBarMax / above, negativeBarMax / below);
  }
  const viewportReady = width > 10 && height > 10;
  const axisTicks = marketTime
    ? [{ minute: from, time: beijingTime(marketTime.start) }, { minute: to, time: beijingTime(marketTime.end) }]
    : schedule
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
    ? `charts-plot charts-spark${compact ? " charts-spark-compact" : ""}${showTimeAxis ? " charts-timed-spark" : ""}`
    : "charts-plot charts-full-plot";

  return (
    <div
      ref={ref}
      className={className}
      role="group"
      aria-label={points.length ? `${label}，用方向键查看分钟明细` : `${label}，${emptyMessage}`}
      tabIndex={points.length ? 0 : undefined}
      onPointerMove={inspectPointer}
      onPointerDown={inspectPointer}
      onPointerLeave={() => setInspection(undefined)}
      onBlur={() => setInspection(undefined)}
      onKeyDown={inspectKey}
    >
      {viewportReady && (points.length > 0 || showTimeAxis) && (
        <svg className="charts-svg" viewBox={`0 0 ${width} ${height}`} aria-hidden="true">
          {marketTime?.dimmed.map(([start, end]) => (
            <rect key={start} className="charts-outside-hours" x={xPosition(start)} y={top}
              width={xPosition(end) - xPosition(start)} height={plotEnd - top} />
          ))}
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
          {dividers.map((minute) => (
            <line key={minute} className="charts-reference" x1={xPosition(minute)} x2={xPosition(minute)}
              y1={top} y2={plotEnd} />
          ))}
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
            if (item.revealOnArrival && current === null) return null;
            return (
              <g key={item.label} className={`charts-${item.color}${item.revealOnArrival ? " charts-series-reveal" : ""}`}>
                <path className={item.dashed ? "charts-series charts-dashed" : "charts-series"}
                  d={seriesPath(points, item.value, x, y)} />
                {current !== null && <circle className="charts-marker" cx={x(lastIndex)}
                  cy={y(current)} r={spark ? 1.65 : 2.3} />}
              </g>
            );
          })}
          {showTimeLabels && axisTicks.map((tick, index) => (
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
      {!points.length && <span className="charts-empty" aria-hidden="true">{emptyMessage}</span>}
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
