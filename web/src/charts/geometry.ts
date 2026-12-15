export interface TimedPoint {
  time: string;
}

export interface MarketTimeAxis {
  sessions: readonly (readonly [start: number, end: number])[];
  minutes: readonly number[];
}

const morningOpen = 9 * 60 + 30;
const afternoonOpen = 13 * 60;
const minutesPerDay = 24 * 60;
export const tradingSessions = {
  mainland: { morningMinutes: 120, duration: 240, close: "15:00" },
  hongKong: { morningMinutes: 150, duration: 330, close: "16:00" },
};
export type TradingSession = keyof typeof tradingSessions;

export function minuteOfDay(time: string): number {
  return Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));
}

export function beijingTime(minute: number): string {
  const withinDay = ((minute % minutesPerDay) + minutesPerDay) % minutesPerDay;
  const hours = String(Math.floor(withinDay / 60)).padStart(2, "0");
  const minutes = String(withinDay % 60).padStart(2, "0");
  return `${hours}:${minutes}`;
}

export function outsideMainlandHours(from: number, to: number): [number, number][] {
  const dimmed: [number, number][] = [];
  let cursor = from;
  for (let day = Math.floor(from / minutesPerDay) * minutesPerDay; day < to; day += minutesPerDay) {
    for (const [open, close] of [[morningOpen, 11 * 60 + 30], [afternoonOpen, 15 * 60]] as const) {
      const start = day + open;
      const end = day + close;
      if (end <= cursor || start >= to) continue;
      if (cursor < start) dimmed.push([cursor, start]);
      cursor = Math.min(end, to);
    }
  }
  if (cursor < to) dimmed.push([cursor, to]);
  return dimmed;
}

export function marketTimeLayout({ sessions, minutes }: MarketTimeAxis) {
  const start = sessions[0]?.[0];
  const end = sessions.at(-1)?.[1];
  if (start === undefined || end === undefined) return undefined;

  // Project both prices and background ranges onto the same trading-minute axis.
  const project = (minute: number) => sessions.reduce(
    (total, [open, close]) => total + Math.max(0, Math.min(minute, close) - open), 0,
  );
  const overnight = (minutes.at(-1) ?? Infinity) <= end - minutesPerDay;
  return {
    start,
    end,
    duration: project(end),
    positions: minutes.map((minute) => project(overnight ? minute + minutesPerDay : minute)),
    dividers: sessions.slice(1).map(([open]) => project(open)),
    dimmed: outsideMainlandHours(start, end)
      .map(([from, to]) => [project(from), project(to)] as const)
      .filter(([from, to]) => from < to),
  };
}

export function tradingMinute(minutes: number, session: TradingSession = "mainland") {
  const { morningMinutes, duration } = tradingSessions[session];
  const morningClose = morningOpen + morningMinutes;
  const recess = Math.max(0, Math.min(minutes, afternoonOpen) - morningClose);
  const position = minutes - morningOpen - recess;
  // Place any closing-auction points at the continuous session boundary.
  return session === "hongKong" ? Math.min(position, duration) : position;
}

export function timePositions(points: readonly TimedPoint[], session?: TradingSession): number[] {
  if (session) return points.map(({ time }) => tradingMinute(minuteOfDay(time), session));

  let previousMinute = -1;
  let dayOffset = 0;
  return points.map(({ time }) => {
    const minute = minuteOfDay(time);
    if (minute < previousMinute) dayOffset += minutesPerDay;
    previousMinute = minute;
    return dayOffset + minute;
  });
}

export function nearestIndex(values: readonly number[], target: number): number {
  let nearest = 0;
  let closest = Infinity;
  values.forEach((value, index) => {
    const distance = Math.abs(value - target);
    if (distance <= closest) {
      nearest = index;
      closest = distance;
    }
  });
  return nearest;
}

export function seriesPath(
  values: readonly (number | null)[],
  x: (index: number) => number,
  y: (value: number) => number,
) {
  let path = "";
  let cx = 0;
  let cy = 0;
  values.forEach((value, index) => {
    if (value === null) return;
    cx = x(index);
    cy = y(value);
    const command = values[index - 1] == null ? "M" : "L";
    path += `${command}${cx.toFixed(1)} ${cy.toFixed(1)}`;
  });
  return { path, marker: path ? { cx, cy } : undefined };
}

interface Extremum {
  value: number;
  start: number;
  level: number;
  text: string;
}

const labelRowHeight = 18;
const labelEdgeInset = labelRowHeight / 2;
const labelWidthPadding = 10;
const estimatedCharWidth = 8;
const labelCurveClearance = 12;

export function placeExtrema(
  extrema: Extremum[],
  lines: { values: (number | null)[] }[],
  x: (index: number) => number,
  y: (value: number) => number,
  left: number, right: number, height: number,
) {
  const labels: (Extremum & { end: number; inner: number; toRight: boolean; labelY: number })[] = [];
  for (const [index, point] of extrema.entries()) {
    // Include padding for the 12px label and the series marker.
    const width = labelWidthPadding + point.text.replace(/[^\x20-\x7e]/g, "00").length * estimatedCharWidth;
    const preferred = point.start < (left + right) / 2;
    // Reserve a row below the high so the low never has to sit above it at the bottom edge.
    const high = index === 0;
    const limit = height - labelEdgeInset - (high && extrema.length > 1 ? labelRowHeight : 0);
    const level = Math.max(labelEdgeInset, Math.min(limit, point.level));
    const step = high ? -labelRowHeight : labelRowHeight;
    const edge = (toRight: boolean) => {
      const end = toRight ? right : left;
      return { end, inner: end + (toRight ? -width : width), toRight };
    };
    const sides = [edge(preferred), edge(!preferred)] as const;
    const other = labels[0];
    let chosen: typeof labels[number] | undefined;
    search: for (const offset of [0, step, -step, 2 * step, -2 * step]) {
      const labelY = Math.min(limit, level + offset);
      if (labelY < labelEdgeInset) continue;
      for (const side of sides) {
        const { inner, toRight } = side;
        if (inner < left || inner > right) continue;
        if (other && labelY < other.labelY + labelRowHeight &&
          (toRight === other.toRight || width + Math.abs(other.end - other.inner) > right - left)) continue;
        // A label may cover the curve as a last resort, but never another label.
        // Include segments that cross the label even when both endpoints lie outside it.
        const blocked = lines.some(({ values }) => values.some((value, i) => {
          if (value === null) return false;
          const previous = values[i - 1];
          const from = previous == null ? i : i - 1;
          if (toRight ? x(i) < inner : x(from) > inner) return false;
          const a = y(previous ?? value);
          const b = y(value);
          return Math.min(a, b) <= labelY + labelCurveClearance && Math.max(a, b) >= labelY - labelCurveClearance;
        }));
        if (!chosen || !blocked) chosen = { ...point, ...side, labelY };
        if (!blocked) break search;
      }
    }
    labels.push(chosen ?? { ...point, ...sides[0], labelY: other ? Math.max(level, other.labelY + labelRowHeight) : level });
  }
  return labels;
}

const defaultDomainPadding = 0.08;
const flatSeriesSpanRatio = 0.005;
const minFlatSeriesSpan = 0.001;

export function chartDomain(values: readonly number[], reference?: number, paddingRatio = defaultDomainPadding): [number, number] {
  const extent = reference === undefined ? values : [...values, reference];
  if (extent.length === 0) return [0, 1];
  const min = Math.min(...extent);
  const max = Math.max(...extent);
  // A flat series still needs a nonzero range to place it at the midpoint.
  const padding = max === min
    ? Math.max(Math.abs(min) * flatSeriesSpanRatio, minFlatSeriesSpan) * defaultDomainPadding
    : (max - min) * paddingRatio;
  return [min - padding, max + padding];
}

export const decimalNumber = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 2, useGrouping: false });

export function formatAmount(value: number): string {
  return `${decimalNumber.format(value / 1e8)} 亿`;
}

// Preserve the date under the pointer as the candle spacing changes.
export function zoomCandles(scale: number, left: number, pointer: number, delta: number, minimum = 1) {
  const next = Math.max(minimum, Math.min(5, scale * Math.exp(-delta / 400)))
  return { scale: next, left: (left + pointer) * next / scale - pointer }
}

export function stockChartData<T extends { close: number }>(history: readonly T[]) {
  const candles = history.slice(-120)
  const offset = history.length - candles.length
  const sums = [0]
  for (const { close } of history) sums.push(sums.at(-1)! + close)
  const average = (end: number, days: number) => (sums[end]! - sums[end - days]!) / days
  const ends = candles.map((_, i) => offset + i + 1)
  const ma = (days: number) => ends.map(end => end < days ? null : average(end, days))
  const bbi = ends.map(end => end < 24 ? null :
    [3, 6, 12, 24].reduce((sum, days) => sum + average(end, days), 0) / 4)
  return { candles, indicators: { MA5: ma(5), MA10: ma(10), MA20: ma(20), BBI: bbi } }
}
