import { useInspection } from "./useInspection";
import { use, useLayoutEffect, useMemo, useRef, type ReactNode } from "react";
import type { LoadState } from "../contract";
import { loadMessage, StreamFailed } from "../data-status";
import { ChartTip, type TipRow } from "./ChartTip";
import {
  nearestIndex,
  placeExtrema,
  seriesPath,
  type MarketTimeAxis,
  type TimedPoint,
  type TradingSession,
} from "./geometry";
import { baselineScale, plotDomain, plotTimeAxis, volumeLayout } from "./plot-layout";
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

function ExtremeLabel({ text, x, y, toRight }: { text: string; x: number; y: number; toRight: boolean }) {
  const label = useRef<SVGTextElement>(null);
  const background = useRef<SVGRectElement>(null);

  useLayoutEffect(() => {
    const number = label.current!;
    const rect = background.current!;
    const fitBackground = () => {
      const bounds = number.getBBox();
      const padding = 1.5;
      rect.setAttribute("x", String(bounds.x - padding));
      rect.setAttribute("y", String(bounds.y - padding));
      rect.setAttribute("width", String(bounds.width + 2 * padding));
      rect.setAttribute("height", String(bounds.height + 2 * padding));
    };
    fitBackground();
    document.fonts.addEventListener("loadingdone", fitBackground);
    return () => document.fonts.removeEventListener("loadingdone", fitBackground);
  }, [text, toRight]);

  return (
    <g transform={`translate(${x}, ${y})`}>
      <rect ref={background} fill="var(--charts-surface)" />
      <text ref={label} className="charts-tick" textAnchor={toRight ? "end" : "start"} dominantBaseline="central">
        {text}
      </text>
    </g>
  );
}

function renderSeries<T extends TimedPoint>(props: SeriesPlotProps<T>, width: number, height: number) {
  const {
    points, series, reference, minAxisRadius, session, timeAxis, hideTimeLabels,
    compact = false, spark = false, format, formatChange, baselineBars, baselineBarFill, bottomBars, bands,
  } = props;
  const { positions, from, to, dividers, dimmed, ticks: axisTicks, timed: showTimeAxis } =
    plotTimeAxis(points, width, compact, session, timeAxis);
  const showTimeLabels = !hideTimeLabels && (!spark || showTimeAxis);
  const showPriceAxes = formatChange !== undefined && width >= 210;
  const left = showPriceAxes ? 55 : 2;
  const right = Math.max(left, width - (showPriceAxes ? 49 : 3));
  const top = spark ? 0 : showPriceAxes ? 10 : 6;
  const bottomInset = showTimeLabels ? (showTimeAxis ? 14 : 20) : (spark ? 0 : 2);
  const plotEnd = Math.max(top + 1, height - bottomInset);
  const bottomValues = bottomBars ? points.map(bottomBars.value) : [];
  const { stripHeight, scale: volumeScale } = volumeLayout(bottomValues, plotEnd - top, bottomBars?.overlayRatio);
  const bottom = plotEnd - stripHeight;
  const xPosition = (position: number) => left + ((position - from) / Math.max(1, to - from)) * (right - left);
  const x = (index: number) => xPosition(positions[index] ?? from);
  const barValues = baselineBars ? points.map((point) => baselineBars(point) ?? 0) : [];
  const lines = series.map((item) => ({ item, values: points.map(item.value) }));
  const samples = lines.flatMap(({ values }) => values).filter((value) => value !== null);
  const minRadius = minAxisRadius ?? (formatChange ? 0 : undefined);
  const domain = plotDomain(samples, reference, minRadius, barValues.some(Boolean));
  const marked = lines.find(({ item }) => item.showExtrema);
  const values = marked?.values.filter((value) => value !== null);
  const extrema = marked && values?.length
    ? [...new Set([Math.max(...values), Math.min(...values)])].map((value) => ({
        value, start: x(marked.values.indexOf(value)),
      }))
    : [];
  const y = (value: number) => bottom - ((value - domain[0]) / (domain[1] - domain[0])) * (bottom - top);
  const extremeLabels = placeExtrema(
    extrema.map(point => ({ ...point, level: y(point.value), text: format(point.value) })),
    lines, x, y, left, right, plotEnd,
  );
  const gridValues = spark
    ? reference === undefined ? [] : [reference]
    : [domain[1], reference ?? (domain[0] + domain[1]) / 2, domain[0]];
  const barZero = reference === undefined ? undefined : y(reference);
  const barWidth = Math.min(9, ((right - left) / Math.max(1, to - from)) * 0.92);
  const barScale = barZero === undefined ? 0 : baselineScale(barValues, barZero - top, bottom - barZero, baselineBarFill);
  const viewportReady = width > 10 && height > 10;
  const className = spark
    ? `charts-plot charts-spark${compact ? " charts-spark-compact" : ""}${showTimeAxis ? " charts-timed-spark" : ""}`
    : "charts-plot charts-full-plot";

  const visible = viewportReady && (points.length > 0 || showTimeAxis);
  const content = visible && (
    <>
      {bands?.map(({ start, end, count }) => {
        const bounds = { x: xPosition(start), y: top, width: xPosition(end) - xPosition(start), height: plotEnd - top };
        return <rect key={start} {...bounds} fill="var(--charts-amber)" opacity={.68 - .52 * .8 ** (count - 1)} />;
      })}
      {dimmed.map(([start, end]) => (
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
      {bottomBars && volumeScale > 0 && <>
        {showPriceAxes && stripHeight > 0 && <text className="charts-tick" x={left - 5} y={bottom + stripHeight / 2}
          textAnchor="end" dominantBaseline="central">{bottomBars.label}</text>}
        {bottomValues.map((value, index) => {
          const point = points[index];
          if (!point || !value) return null;
          const barHeight = value * volumeScale;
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
    </>
  );
  const labels = extremeLabels.map(({ value, text, labelY, end, toRight }) => (
    <ExtremeLabel key={value} text={text} x={end} y={labelY} toRight={toRight} />
  ));
  return { x, top, left, right, from, to, positions, plotEnd, visible, className, content, labels };
}

export function SeriesPlot<T extends TimedPoint>(props: SeriesPlotProps<T>) {
  const { label, points, chartState = "ready", tipSeries = props.series, onToggle, format, tipContent, detail, bands } = props;
  const { ref, width, height } = usePlotSize();
  const streamFailed = use(StreamFailed);
  const emptyMessage = loadMessage(chartState, "暂无分时", streamFailed);
  // Pointer movement updates the crosshair and tooltip without rebuilding SVG paths.
  const { x, top, left, right, from, to, positions, plotEnd, visible, className, content, labels } = useMemo(
    () => renderSeries(props, width, height), [props, width, height],
  );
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
      {visible && (
        <svg className="charts-svg" data-bands={bands?.length || undefined} viewBox={`0 0 ${width} ${height}`} aria-hidden="true">
          {content}
          {activePoint && (
            <line className="charts-crosshair" x1={x(activeIndex)} x2={x(activeIndex)} y1={top} y2={plotEnd} />
          )}
          {labels}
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
