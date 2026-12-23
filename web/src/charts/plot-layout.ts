import { linearScale } from "./kernel.ts";
import { plotPresets, type PlotStyle } from "./plot-presets.ts";
import {
  beijingTime, chartDomain, labelEdgeInset, marketTimeLayout, timePositions, tradingSessions,
  type MarketTimeAxis, type TimedPoint, type TradingSession,
} from "./geometry.ts";

const lunchLabelMinWidth = 105;
const axisPaddingRatio = 0.08;
const maxBarHeightRatio = 0.33;
const minBaselineSideRatio = 0.25;
const volumeOverlayRatio = 0.6;
const volumeStripRatio = 0.22;
const maxVolumeStripHeight = 60;
const volumeStripGap = 4;
const maxBarWidth = 9;
const barWidthRatio = 0.92;

export function plotTimeAxis(
  points: readonly TimedPoint[], width: number,
  session?: TradingSession, timeAxis?: MarketTimeAxis,
) {
  const market = timeAxis && marketTimeLayout(timeAxis);
  if (market) {
    return {
      timed: true, from: 0, to: market.duration, positions: market.positions,
      dividers: market.dividers, dimmed: market.dimmed,
      ticks: [
        { minute: 0, time: beijingTime(market.start) },
        { minute: market.duration, time: beijingTime(market.end) },
      ],
    };
  }

  const positions = timePositions(points, session);
  if (session) {
    const { start, morningMinutes, duration, close } = tradingSessions[session];
    const ticks = [{ minute: 0, time: beijingTime(start) }];
    if (width >= lunchLabelMinWidth) ticks.push({ minute: morningMinutes, time: "午休" });
    ticks.push({ minute: duration, time: close });
    return {
      timed: false, from: 0, to: duration, positions, ticks,
      dividers: [morningMinutes], dimmed: [],
    };
  }

  const from = positions[0] ?? 0;
  const to = positions.at(-1) ?? from;
  return {
    timed: false, from, to, positions, dividers: [], dimmed: [],
    ticks: [{ minute: from, time: points[0]?.time }, { minute: to, time: points.at(-1)?.time }],
  };
}

function plotDomain(
  samples: number[], reference: number | undefined,
  bars?: { above: number; below: number },
): [number, number] {
  if (reference === undefined) return chartDomain(samples, reference, axisPaddingRatio);

  const [low, high] = chartDomain(samples, reference, 0);
  const rise = high - reference;
  const fall = reference - low;
  // With one-sided data, use the opposite excursion to keep the baseline off the edge.
  const above = rise + (rise || fall) * axisPaddingRatio;
  const below = fall + (fall || rise) * axisPaddingRatio;
  if (!bars) return [reference - below, reference + above];

  // A fraction f of the final span needs f/(1-f) of the opposite side.
  const upperRatio = Math.max(minBaselineSideRatio, bars.above);
  const lowerRatio = Math.max(minBaselineSideRatio, bars.below);
  return [
    reference - Math.max(below, above * lowerRatio / (1 - lowerRatio)),
    reference + Math.max(above, below * upperRatio / (1 - upperRatio)),
  ];
}

export function volumeLayout(values: readonly (number | null)[], height: number, volume: PlotStyle["volume"]) {
  const max = Math.max(0, ...values.map(value => value ?? 0));
  if (!max) return { stripHeight: 0, scale: 0 };
  if (volume === "overlay") return { stripHeight: 0, scale: height * volumeOverlayRatio / max };
  const stripHeight = Math.min(maxVolumeStripHeight, height * volumeStripRatio);
  return { stripHeight, scale: Math.max(0, stripHeight - volumeStripGap) / max };
}

interface FrameInput {
  axis: ReturnType<typeof plotTimeAxis>;
  style: PlotStyle;
  formatChange?: (value: number) => string;
  width: number;
  height: number;
  samples: number[];
  extrema?: number[];
  reference?: number;
  priceRange?: readonly [number, number];
  domain?: readonly [number, number];
  barValues: number[];
  bottomValues: (number | null)[];
}

const defaultInsets = { top: 0, left: 2, right: 3 };

export function plotFrame({
  axis, style, width, height, samples, extrema = [], reference, priceRange, domain, barValues, bottomValues, formatChange,
}: FrameInput) {
  let { timeAxis, className } = style;
  if (timeAxis?.marketOnly && !axis.timed) timeAxis = undefined;
  if (timeAxis?.className) className += ` ${timeAxis.className}`;

  const priceAxis = formatChange && style.sideAxis;
  let insets = defaultInsets;
  let changeLabel;
  if (priceAxis && width >= priceAxis.minWidth) {
    insets = priceAxis;
    changeLabel = formatChange;
  }
  const { left, top, right: insetRight } = insets;
  const right = Math.max(left, width - insetRight);
  const plotEnd = Math.max(top + 1, height - (timeAxis?.height ?? 0));
  const { stripHeight, scale: volumeScale } = volumeLayout(bottomValues, plotEnd - top, style.volume);
  const bottom = plotEnd - stripHeight;

  const pixelsPerMinute = (right - left) / Math.max(1, axis.to - axis.from);
  const xPosition = linearScale(axis.from, Math.max(axis.from + 1, axis.to), left, right);
  const x = (index: number) => xPosition(axis.positions[index] ?? axis.from);

  const positive = Math.max(0, ...barValues);
  const negative = -Math.min(0, ...barValues);
  const peak = Math.max(positive, negative);
  const barRatio = peak ? maxBarHeightRatio / peak : 0;
  let [low, high] = domain
    ? [domain[0], domain[1]]
    : priceRange ? chartDomain(priceRange, undefined, axisPaddingRatio) : plotDomain(samples, reference, peak ? {
        above: positive * barRatio, below: negative * barRatio,
      } : undefined);
  // Expand around the midpoint so the baseline can only move toward the center.
  // This preserves the space already reserved for bars on either side.
  // Near the previous close, proportional padding can be thinner than the stroke.
  const edgeValues = style === plotPresets.compact && !extrema.length ? priceRange ?? samples : extrema;
  const edgeInset = extrema.length ? labelEdgeInset : style.markerRadius;
  const dataHeight = bottom - top - 2 * edgeInset;
  if (!domain && edgeValues.length && dataHeight > 0) {
    const center = (high + low) / 2;
    const radius = Math.max(...edgeValues.map(value => Math.abs(value - center)));
    const extra = radius * (bottom - top) / dataHeight - (high - low) / 2;
    if (extra > 0) {
      low -= extra;
      high += extra;
    }
  }
  const y = linearScale(high, low, top, bottom);

  const barZero = reference !== undefined && peak > 0 ? y(reference) : undefined;
  const barScale = (bottom - top) * barRatio;

  return {
    className, left, top, right, bottom, plotEnd, xPosition, x, y, low, high, pixelsPerMinute,
    formatChange: changeLabel,
    ticks: timeAxis ? axis.ticks : [],
    dividers: style.dividers ? axis.dividers : [],
    gridValues: style.grid((domain || priceRange) && reference !== undefined && (reference < low || reference > high)
      ? undefined : reference, low, high),
    barZero, barScale, barWidth: Math.min(maxBarWidth, pixelsPerMinute * barWidthRatio),
    stripHeight, volumeScale,
  };
}
