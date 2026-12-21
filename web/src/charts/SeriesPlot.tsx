import { useInspection } from "./useInspection";
import { memo, use, useLayoutEffect, useMemo, useRef, type ReactNode } from "react";
import type { LoadState } from "../contract";
import { loadMessage, StreamFailed } from "../data-status";
import { ChartTip, type TipRow } from "./ChartTip";
import {
  chartDomain,
  nearestIndex,
  placeExtrema,
  type MarketTimeAxis,
  type TimedPoint,
  type TradingSession,
} from "./geometry";
import { createSeriesHistory, sameValues } from "./series-history";
import { plotFrame, plotTimeAxis } from "./plot-layout";
import { plotPresets, type PlotPreset } from "./plot-presets";
import { usePlotSize } from "./usePlotSize";
import { measureWork } from "../performance-sample";

type SeriesColor = "limit-up" | "limit-down" | "up" | "down" | "accent" | "muted" | "amber" | "violet";

export interface Series<T> {
  label: string;
  color: SeriesColor;
  value: (point: T) => number | null;
  overlayScale?: boolean;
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
  priceRange?: readonly [number, number];
  onToggle?: () => void;
  session?: TradingSession;
  timeAxis?: MarketTimeAxis;
  preset: PlotPreset;
  format: (value: number) => string;
  formatChange?: (value: number) => string;
  baselineBars?: (point: T) => number | null;
  bottomBars?: {
    label: string;
    value: (point: T) => number | null;
    color: (point: T, index: number) => SeriesColor;
  };
  bands?: readonly { start: number; end: number; count: number }[];
  underlay?: (frame: {
    top: number; bottom: number; positions: readonly number[]; xPosition: (minute: number) => number;
  }) => ReactNode;
  tipContent?: (point: T) => ReactNode;
  detail?: (point: T) => readonly TipRow[];
}

interface BarProps {
  values: readonly (number | null)[];
  colors?: readonly SeriesColor[];
  positions: readonly number[];
  origin: number;
  pixels: number;
  zero: number;
  scale: number;
  width: number;
}

function bar({ values, colors, positions, origin, pixels, zero, scale, width }: BarProps, index: number) {
  const value = values[index];
  if (!value) return null;
  const height = Math.abs(value) * scale;
  const color = colors ? colors[index] : value > 0 ? "up" : "down";
  return <rect key={index} className={`charts-${colors ? "minute" : "baseline"}-bar charts-${color}`}
    x={origin + positions[index]! * pixels - width / 2} y={value > 0 ? zero - height : zero}
    width={width} height={height} />;
}

const HistoryBars = memo(function HistoryBars(props: BarProps) {
  return props.values.slice(0, -1).map((_, index) => bar(props, index));
}, (a, b) => a.origin === b.origin && a.pixels === b.pixels && a.width === b.width &&
  a.zero === b.zero && a.scale === b.scale && sameValues(a.positions, b.positions) &&
  a.values.length === b.values.length && a.values.every((value, i) =>
    i === a.values.length - 1 || (value === b.values[i] && a.colors?.[i] === b.colors?.[i])));

function Bars(props: BarProps) {
  return <><HistoryBars {...props} />{bar(props, props.values.length - 1)}</>;
}

function ExtremeLabel({ text, x, y, toRight }: { text: string; x: number; y: number; toRight: boolean }) {
  const label = useRef<SVGTextElement>(null);
  const background = useRef<SVGRectElement>(null);

  useLayoutEffect(() => {
    const number = label.current!;
    const rect = background.current!;
    const fitBackground = () => measureWork("图表极值标签布局", () => {
      const bounds = number.getBBox();
      const horizontalPadding = 1.5;
      rect.setAttribute("x", String(bounds.x - horizontalPadding));
      rect.setAttribute("y", String(bounds.y));
      rect.setAttribute("width", String(bounds.width + 2 * horizontalPadding));
      rect.setAttribute("height", String(bounds.height));
    });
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

const plotNames = { full: "完整分时图", spark: "分时迷你图", compact: "紧凑分时图" };
const minViewportSize = 10;
const sideLabelGap = 5;
const timeLabelBottomInset = 4;

function renderSeries<T extends TimedPoint>(props: SeriesPlotProps<T>, width: number, height: number, histories: ReturnType<typeof createSeriesHistory>[]) {
  const { points, series, reference, format, baselineBars, bottomBars, bands } = props;
  const axis = plotTimeAxis(points, width, props.session, props.timeAxis);
  const style = plotPresets[props.preset];
  const lines = series.map((item, index) => {
    const values = points.map(item.value);
    const history = histories[index] ??= createSeriesHistory();
    return { item, values, ...history(values) };
  });
  const samples: number[] = [];
  const overlay: number[] = [];
  for (const line of lines) (line.item.overlayScale ? overlay : samples).push(...line.samples);
  const marked = lines.find(({ item }) => item.showExtrema);
  const values = marked?.samples;
  const extrema = marked && values?.length
    ? [...new Set([Math.max(...values), Math.min(...values)])]
    : [];
  const barValues = baselineBars ? points.map((point) => baselineBars(point) ?? 0) : [];
  const bottomValues = bottomBars ? points.map(bottomBars.value) : [];
  const {
    top, left, className, formatChange, right, bottom, plotEnd, xPosition, x, y, ticks, dividers, gridValues,
    pixelsPerMinute, barZero, barWidth, barScale, stripHeight, volumeScale, low: priceLow, high: priceHigh,
  } = plotFrame({
    axis, style, width, height, samples, extrema, reference, priceRange: props.priceRange, barValues, bottomValues,
    formatChange: props.formatChange,
  });
  // Overlay lines share the plot rectangle without contributing to its layout or domain.
  const [low, high] = chartDomain(overlay);
  const overlayY = (value: number) => top + (high - value) / (high - low) * (bottom - top);
  const projection = [left, right, top, bottom, axis.from, axis.to];
  const extremeLabels = placeExtrema(
    extrema.map(value => ({
      value, start: x(marked!.values.indexOf(value)), level: y(value), text: format(value),
    })),
    lines, x, y, left, right, plotEnd,
  );
  const viewportReady = width > minViewportSize && height > minViewportSize;
  const visible = viewportReady && (points.length > 0 || axis.timed);
  const bars = { positions: axis.positions, origin: xPosition(0), pixels: pixelsPerMinute, width: barWidth };
  const content = visible && (
    <>
      {bands?.map(({ start, end, count }) => {
        const bounds = { x: xPosition(start), y: top, width: xPosition(end) - xPosition(start), height: plotEnd - top };
        return <rect key={start} {...bounds} fill="var(--charts-amber)" opacity={.68 - .52 * .8 ** (count - 1)} />;
      })}
      {axis.dimmed.map(([start, end]) => (
        <rect key={start} className="charts-outside-hours" x={xPosition(start)} y={top}
          width={xPosition(end) - xPosition(start)} height={plotEnd - top} />
      ))}
      {gridValues.map((value) => (
        <g key={value}>
          <line className="charts-grid" x1={left} x2={right} y1={y(value)} y2={y(value)} />
          {formatChange && <>
            <text className="charts-tick charts-price-tick" x={left - sideLabelGap} y={y(value)} textAnchor="end" dominantBaseline="central">
              {format(value)}
            </text>
            <text className="charts-tick charts-price-tick" x={right + sideLabelGap} y={y(value)} dominantBaseline="central">
              {formatChange(value)}
            </text>
          </>}
        </g>
      ))}
      {props.underlay?.({ top, bottom, positions: axis.positions, xPosition })}
      {dividers.map((minute) => (
        <line key={minute} className="charts-reference" x1={xPosition(minute)} x2={xPosition(minute)}
          y1={top} y2={plotEnd} />
      ))}
      {barZero !== undefined && barScale > 0 &&
        <Bars {...bars} values={barValues} zero={barZero} scale={barScale} />}
      {extremeLabels.map(({ value, start, level, inner, end, labelY }) => level === labelY ? (
        <line key={value} className="charts-reference charts-baseline" x1={start} x2={end} y1={level} y2={level} />
      ) : (
        <polyline key={value} className="charts-reference charts-baseline"
          points={`${start},${level} ${inner},${level} ${inner},${labelY} ${end},${labelY}`} />
      ))}
      {[...lines].sort((a, b) => Number(!!b.item.behind) - Number(!!a.item.behind)).map(({ item, path: project }) => {
        const domain = item.overlayScale ? [low, high] : [priceLow, priceHigh];
        const { path, marker, tail } = project(x, item.overlayScale ? overlayY : y, axis.positions,
          [...projection, ...domain], item.dashed);
        const stroke = item.width ? { strokeWidth: item.width } : undefined;
        if (!marker) return null;
        return (
          <g key={item.label} className={`charts-${item.color}${item.behind ? " charts-series-behind" : ""}`}>
            <path className={item.dashed ? "charts-series charts-dashed" : "charts-series"}
              style={stroke} d={path} />
            {tail && <path className="charts-series" style={stroke} d={tail} />}
            <circle className="charts-marker" {...marker} r={style.markerRadius} />
          </g>
        );
      })}
      {bottomBars && volumeScale > 0 && <>
        {formatChange && stripHeight > 0 && <text className="charts-tick" x={left - sideLabelGap} y={bottom + stripHeight / 2}
          textAnchor="end" dominantBaseline="central">{bottomBars.label}</text>}
        <Bars {...bars} values={bottomValues} colors={points.map(bottomBars.color)} zero={plotEnd} scale={volumeScale} />
      </>}
      {ticks.map((tick, index) => (
        <text key={tick.minute} className="charts-tick" x={xPosition(tick.minute)} y={height - timeLabelBottomInset}
          textAnchor={index === 0 ? "start" : index === ticks.length - 1 ? "end" : "middle"}>
          {tick.time?.slice(0, 5)}
        </text>
      ))}
    </>
  );
  const labels = extremeLabels.map(({ value, text, labelY, end, toRight }) => (
    <ExtremeLabel key={value} text={text} x={end} y={labelY} toRight={toRight} />
  ));
  const { from, to, positions } = axis;
  return { x, top, left, right, from, to, positions, plotEnd, visible, className, content, labels };
}

export function SeriesPlot<T extends TimedPoint>(props: SeriesPlotProps<T>) {
  const { label, points, chartState = "ready", tipSeries = props.series, onToggle, format, tipContent, detail, bands } = props;
  const { ref, width, height } = usePlotSize();
  const streamFailed = use(StreamFailed);
  const emptyMessage = loadMessage(chartState, "暂无分时", streamFailed);
  const histories = useMemo(() => new Array<ReturnType<typeof createSeriesHistory>>(), []);
  // Pointer movement updates the crosshair and tooltip without rebuilding SVG paths.
  const { x, top, left, right, from, to, positions, plotEnd, visible, className, content, labels } = useMemo(
    () => measureWork(plotNames[props.preset], () => renderSeries(props, width, height, histories)), [props, width, height, histories],
  );
  const lastIndex = points.length - 1;
  const { active: inspection, handlers } = useInspection({
    width, x, anchorYRatio: top / height,
    indexAt(pointerX) {
      if (!points.length || right <= left) return;
      const hovered = from + ((pointerX - left) / (right - left)) * (to - from);
      const index = nearestIndex(positions, hovered);
      if (hovered > positions[0]! && hovered < positions[lastIndex]! && Math.abs(positions[index]! - hovered) > 0.5) return;
      return index;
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
