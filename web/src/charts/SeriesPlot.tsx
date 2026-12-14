import { Hdr } from "../hdr";
import { useInspection } from "./useInspection";
import { use, useId, type ReactNode } from "react";
import type { LoadState } from "../contract";
import { loadMessage, StreamFailed } from "../data-status";
import { ChartTip, type TipRow } from "./ChartTip";
import {
  beijingTime,
  chartDomain,
  marketTimeLayout,
  nearestIndex,
  placeExtrema,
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
  behind?: boolean;
  width?: number;
  showExtrema?: boolean;
}

interface SeriesPlotProps<T> {
  label: string;
  points: readonly T[];
  chartState?: LoadState;
  series: readonly Series<T>[];
  tipSeries?: readonly Series<T>[];
  reference?: number;
  minAxisRadius?: number;
  onToggle?: () => void;
  session?: TradingSession;
  timeAxis?: MarketTimeAxis;
  hideTimeLabels?: boolean;
  compact?: boolean;
  spark?: boolean;
  format: (value: number) => string;
  formatChange?: (value: number) => string;
  baselineBars?: (point: T) => number | null;
  baselineBarFill?: number;
  bottomBars?: {
    label: string;
    value: (point: T) => number | null;
    color: (point: T, index: number) => SeriesColor;
    overlayRatio?: number;
  };
  bands?: readonly { start: number; end: number; count: number }[];
  tipContent?: (point: T) => ReactNode;
  detail?: (point: T) => readonly TipRow[];
}

export function SeriesPlot<T extends TimedPoint>({
  label,
  points,
  chartState = "ready",
  series,
  tipSeries = series,
  reference,
  minAxisRadius,
  onToggle,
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
  bands,
  tipContent,
  detail,
}: SeriesPlotProps<T>) {
  const { ref, width, height } = usePlotSize();
  const hdr = use(Hdr);
  const extremeBackground = useId();
  const streamFailed = use(StreamFailed);
  const emptyMessage = loadMessage(chartState, "暂无分时", streamFailed);
  const marketTime = timeAxis && marketTimeLayout(timeAxis);
  const showTimeAxis = !!marketTime;
  const showTimeLabels = !hideTimeLabels && (!spark || showTimeAxis);
  const positions = marketTime?.positions ?? timePositions(points, session);
  const schedule = session && !showTimeAxis ? tradingSessions[session] : undefined;
  const from = marketTime || schedule ? 0 : (positions[0] ?? 0);
  const to = marketTime?.duration ?? schedule?.duration ?? positions.at(-1) ?? from;
  const dividers = marketTime?.dividers ?? (schedule && !compact ? [schedule.morningMinutes] : []);
  const centeredAxis = minAxisRadius !== undefined;
  const showPriceAxes = formatChange !== undefined && width >= 210;
  const left = showPriceAxes ? 55 : 2;
  const right = Math.max(left, width - (showPriceAxes ? 49 : 3));
  const top = spark ? 3 : showPriceAxes ? 10 : 6;
  const plotEnd = Math.max(top + 1, height - (showTimeLabels ? (showTimeAxis ? 14 : 20) : 2));
  const bottomValues = bottomBars ? points.map(bottomBars.value) : [];
  const bottomMax = Math.max(0, ...bottomValues.map((value) => value ?? 0));
  const overlayRatio = bottomBars?.overlayRatio;
  const stripHeight = bottomMax > 0 && overlayRatio === undefined ? Math.min(60, (plotEnd - top) * 0.22) : 0;
  const maxBarHeight = overlayRatio === undefined ? Math.max(0, stripHeight - 4) : (plotEnd - top) * overlayRatio;
  const bottom = plotEnd - stripHeight;
  const xPosition = (position: number) => left + ((position - from) / Math.max(1, to - from)) * (right - left);
  const x = (index: number) => xPosition(positions[index] ?? from);
  const barValues = baselineBars ? points.map((point) => baselineBars(point) ?? 0) : [];
  const positiveBarMax = Math.max(0, ...barValues);
  const negativeBarMax = -Math.min(0, ...barValues);
  const barMax = Math.max(positiveBarMax, negativeBarMax);
  const lines = series.map((item) => ({ item, values: points.map(item.value) }));
  const samples = lines.flatMap(({ values }) => values).filter((value) => value !== null);
  const domain = chartDomain(samples, reference);
  const marked = lines.find(({ item }) => item.showExtrema);
  const values = marked?.values.filter((value) => value !== null);
  const extrema = marked && values?.length
    ? [...new Set([Math.max(...values), Math.min(...values)])].map((value) => ({
        value, start: x(marked.values.indexOf(value)),
      }))
    : [];
  if ((centeredAxis || formatChange) && reference !== undefined) {
    const radius = Math.max(minAxisRadius ?? 0, reference - domain[0], domain[1] - reference);
    domain[0] = reference - radius;
    domain[1] = reference + radius;
  } else if (barMax > 0 && reference !== undefined) {
    // Keep at least a quarter of the plot available for bars on either side.
    const room = Math.max(reference - domain[0], domain[1] - reference) / 3;
    domain[0] = Math.min(domain[0], reference - room);
    domain[1] = Math.max(domain[1], reference + room);
  }
  const y = (value: number) => bottom - ((value - domain[0]) / (domain[1] - domain[0])) * (bottom - top);
  const extremeLabels = placeExtrema(
    extrema.map(point => ({ ...point, level: y(point.value), text: format(point.value) })),
    lines, x, y, left, right, plotEnd,
  );
  const gridValues = spark
    ? reference === undefined ? [] : [reference]
    : [domain[1], reference ?? (domain[0] + domain[1]) / 2, domain[0]];
  const lastIndex = points.length - 1;
  const { active: inspection, handlers } = useInspection({
    width, x, anchorYRatio: top / height,
    indexAt(pointerX) {
      if (!points.length || right <= left) return;
      const hovered = from + ((pointerX - left) / (right - left)) * (to - from);
      return nearestIndex(positions, hovered);
    },
    keyIndex(key, current = lastIndex) {
      if (!points.length) return;
      const index = Math.min(lastIndex, current);
      if (key === "ArrowLeft") return Math.max(0, index - 1);
      if (key === "ArrowRight") return Math.min(lastIndex, index + 1);
      if (key === "Home") return 0;
      if (key === "End") return lastIndex;
    },
  });
  const activeIndex = inspection ? Math.min(lastIndex, inspection.index) : -1;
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

  const className = spark
    ? `charts-plot charts-spark${compact ? " charts-spark-compact" : ""}${showTimeAxis ? " charts-timed-spark" : ""}`
    : "charts-plot charts-full-plot";

  return (
    <div
      ref={ref}
      className={className}
      role={onToggle ? "button" : "group"}
      onDoubleClick={onToggle}
      aria-label={points.length ? `${label}，用方向键查看分钟明细` : `${label}，${emptyMessage}`}
      tabIndex={points.length ? 0 : undefined}
      {...handlers}
      onKeyDown={(event) => {
        if (onToggle && (event.key === "Enter" || event.key === " ")) {
          event.preventDefault();
          onToggle();
        } else handlers.onKeyDown(event);
      }}
    >
      {viewportReady && (points.length > 0 || showTimeAxis) && (
        <svg className="charts-svg" data-bands={bands?.length || undefined} viewBox={`0 0 ${width} ${height}`} aria-hidden="true">
          {extremeLabels.length > 0 && <defs>
            <filter id={extremeBackground} x="-6%" y="-12%" width="112%" height="124%" colorInterpolationFilters="sRGB">
              <feFlood floodColor="var(--charts-surface)" result="background" />
              <feMerge>
                <feMergeNode in="background" />
                <feMergeNode in="SourceGraphic" />
              </feMerge>
            </filter>
          </defs>}
          {bands?.map(({ start, end, count }) => {
            const bounds = { x: xPosition(start), y: top, width: xPosition(end) - xPosition(start), height: plotEnd - top };
            // The sparkline uses a band as a minute cursor, independent of ETF activity.
            if (hdr?.bands && !spark) {
              return <foreignObject key={start} {...bounds}>
                <div className="hdr-band" style={{ opacity: 1 - .65 ** count }} />
              </foreignObject>;
            }
            return <rect key={start} {...bounds} fill="var(--charts-amber)" opacity={.68 - .52 * .8 ** (count - 1)} />;
          })}
          {marketTime?.dimmed.map(([start, end]) => (
            <rect key={start} className="charts-outside-hours" x={xPosition(start)} y={top}
              width={xPosition(end) - xPosition(start)} height={plotEnd - top} />
          ))}
          {gridValues.map((value) => (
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
          {extremeLabels.map(({ value, start, level, inner, end, labelY }) => (
            <polyline key={value} className="charts-reference charts-baseline"
              points={`${start},${level} ${inner},${level} ${inner},${labelY} ${end},${labelY}`} />
          ))}
          {[...lines].sort((a, b) => Number(!!b.item.behind) - Number(!!a.item.behind)).map(({ item, values }) => {
            const { path, marker } = seriesPath(values, x, y);
            if (!marker) return null;
            return (
              <g key={item.label} className={`charts-${item.color}${item.behind ? " charts-series-behind" : ""}`}>
                <path className={item.dashed ? "charts-series charts-dashed" : "charts-series"}
                  style={item.width ? { strokeWidth: item.width } : undefined} d={path} />
                <circle className="charts-marker" {...marker} r={spark ? 1.65 : 2.3} />
              </g>
            );
          })}
          {bottomBars && bottomMax > 0 && maxBarHeight > 0 && <>
            {showPriceAxes && stripHeight > 0 && <text className="charts-tick" x={left - 5} y={bottom + stripHeight / 2}
              textAnchor="end" dominantBaseline="central">{bottomBars.label}</text>}
            {bottomValues.map((value, index) => {
              const point = points[index];
              if (!point || !value) return null;
              const barHeight = value / bottomMax * maxBarHeight;
              return (
                <rect key={index} className={`charts-minute-bar charts-${bottomBars.color(point, index)}`}
                  x={x(index) - barWidth / 2} y={plotEnd - barHeight} width={barWidth} height={barHeight} />
              );
            })}
          </>}
          {showTimeLabels && axisTicks.map((tick, index) => (
            <text key={tick.minute} className="charts-tick" x={xPosition(tick.minute)} y={height - 4}
              textAnchor={index === 0 ? "start" : index === axisTicks.length - 1 ? "end" : "middle"}>
              {tick.time?.slice(0, 5)}
            </text>
          ))}
          {activePoint && (
            <line className="charts-crosshair" x1={x(activeIndex)} x2={x(activeIndex)} y1={top} y2={plotEnd} />
          )}
          {extremeLabels.map(({ value, text, labelY, end, toRight }) => (
            <text key={value} className="charts-tick" x={end} y={labelY}
              filter={`url(#${extremeBackground})`} textAnchor={toRight ? "end" : "start"} dominantBaseline="central">
              {text}
            </text>
          ))}
        </svg>
      )}
      {!points.length && <span className="charts-empty" data-loading={chartState === "loading" && !streamFailed} aria-hidden="true">{emptyMessage}</span>}
      {activePoint && inspection && (
        <ChartTip
          position={inspection.position}
          content={tipContent?.(activePoint)}
          pinned={handlers["data-pinned"]}
          heading={activePoint.time}
          rows={[
            ...tipSeries.map((item) => {
              const value = item.value(activePoint);
              return { name: item.label, color: tipSeries.length > 1 ? item.color : undefined, value: value === null ? "—" : format(value) };
            }),
            ...(detail?.(activePoint) ?? []),
          ]}
        />
      )}
    </div>
  );
}
