type Grid = (domain: readonly [number, number], reference?: number) => number[];

export interface PlotStyle {
  className: string;
  top: number;
  right: number;
  bottom: number;
  left: number;
  markerRadius: number;
  timeLabels: boolean;
  dividers: boolean;
  grid: Grid;
  minAxisRadius?: number;
  baselineBarFill?: number;
  volumeOverlay?: number;
  formatChange?: (value: number) => string;
}

const full: PlotStyle = {
  className: "charts-plot charts-full-plot",
  top: 6, right: 3, bottom: 20, left: 2,
  markerRadius: 2.3,
  timeLabels: true,
  dividers: true,
  grid: ([low, high], reference) => [high, reference ?? (low + high) / 2, low],
};

const spark: PlotStyle = {
  className: "charts-plot charts-spark",
  top: 0, right: 3, bottom: 0, left: 2,
  markerRadius: 1.65,
  timeLabels: false,
  dividers: true,
  grid: (_, reference) => reference === undefined ? [] : [reference],
};

const turnover = { ...full, bottom: 2, timeLabels: false };
const index = { ...full, minAxisRadius: 0 };

const presets = {
  full,
  turnover,
  turnoverPercent: { ...turnover, minAxisRadius: 1 },
  funding: { ...full, baselineBarFill: 0.9 },
  etfDetail: { ...spark, volumeOverlay: 0.6 },
  spark,
  compact: { ...spark, className: "charts-plot charts-spark charts-spark-compact", dividers: false },
  overseas: { ...spark, className: "charts-plot charts-spark charts-timed-spark", bottom: 14, timeLabels: true },
};

export type PlotPreset = keyof typeof presets | "index";

export function plotStyle(preset: PlotPreset, width: number, timed: boolean, formatChange?: PlotStyle["formatChange"]): PlotStyle {
  // Without a trading session the overseas carousel has no opening or closing ticks.
  if (preset === "overseas" && !timed) return spark;
  if (preset !== "index") return presets[preset];
  if (!formatChange) return full;
  // Keep the scale centered on yesterday's close even when the side labels don't fit.
  if (width < 210) return index;
  return { ...index, top: 10, left: 55, right: 49, formatChange };
}
