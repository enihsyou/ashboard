import {
  beijingTime, chartDomain, marketTimeLayout, timePositions, tradingSessions,
  type MarketTimeAxis, type TimedPoint, type TradingSession,
} from "./geometry.ts";

export function plotTimeAxis(
  points: readonly TimedPoint[], width: number, compact: boolean,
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
    const { morningMinutes, duration, close } = tradingSessions[session];
    const ticks = [{ minute: 0, time: "09:30" }];
    if (width >= 105) ticks.push({ minute: morningMinutes, time: "午休" });
    ticks.push({ minute: duration, time: close });
    return {
      timed: false, from: 0, to: duration, positions, ticks,
      dividers: compact ? [] : [morningMinutes], dimmed: [],
    };
  }

  const from = positions[0] ?? 0;
  const to = positions.at(-1) ?? from;
  return {
    timed: false, from, to, positions, dividers: [], dimmed: [],
    ticks: [{ minute: from, time: points[0]?.time }, { minute: to, time: points.at(-1)?.time }],
  };
}

export function plotDomain(
  samples: number[], reference: number | undefined, minRadius: number | undefined, hasBars: boolean,
): [number, number] {
  const [low, high] = chartDomain(samples, reference);
  if (reference === undefined) return [low, high];
  const radius = Math.max(reference - low, high - reference);
  if (minRadius !== undefined) {
    const span = Math.max(minRadius, radius);
    return [reference - span, reference + span];
  }
  if (!hasBars) return [low, high];
  // Reserve at least a quarter of the plot on each side of the baseline.
  return [Math.min(low, reference - radius / 3), Math.max(high, reference + radius / 3)];
}

export function volumeLayout(values: readonly (number | null)[], height: number, overlayRatio?: number) {
  const max = Math.max(0, ...values.map(value => value ?? 0));
  if (!max) return { stripHeight: 0, scale: 0 };
  if (overlayRatio !== undefined) return { stripHeight: 0, scale: height * overlayRatio / max };
  const stripHeight = Math.min(60, height * 0.22);
  return { stripHeight, scale: Math.max(0, stripHeight - 4) / max };
}

export function baselineScale(values: number[], above: number, below: number, fill?: number) {
  const positive = Math.max(0, ...values);
  const negative = -Math.min(0, ...values);
  if (!positive && !negative) return 0;
  // Fit both directions with one scale, using the space available on each side.
  if (fill === undefined) return Math.min(above, below) * 0.62 / Math.max(positive, negative);
  return fill / Math.max(positive / above, negative / below);
}
