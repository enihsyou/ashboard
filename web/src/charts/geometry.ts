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

export function timePositions(points: readonly TimedPoint[], session?: TradingSession): number[] {
  if (session) {
    const { morningMinutes, duration } = tradingSessions[session];
    const morningClose = morningOpen + morningMinutes;
    return points.map(({ time }) => {
      const minutes = minuteOfDay(time);
      const recess = Math.max(0, Math.min(minutes, afternoonOpen) - morningClose);
      const position = minutes - morningOpen - recess;
      // Place any closing-auction points at the continuous session boundary.
      return session === "hongKong" ? Math.min(position, duration) : position;
    });
  }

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

export function chartDomain(values: readonly number[], reference?: number): [number, number] {
  const extent = reference === undefined ? values : [...values, reference];
  if (extent.length === 0) return [0, 1];
  const min = Math.min(...extent);
  const max = Math.max(...extent);
  const padding = (max - min || Math.max(Math.abs(min) * 0.005, 0.001)) * 0.08;
  return [min - padding, max + padding];
}

export const floorNumber = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 0, useGrouping: false });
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
