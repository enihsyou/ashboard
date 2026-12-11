export interface TimedPoint {
  time: string;
}

const morningOpen = 9 * 60 + 30;
const afternoonOpen = 13 * 60;
export const tradingSessions = {
  mainland: { morningMinutes: 120, duration: 240, close: "15:00" },
  hongKong: { morningMinutes: 150, duration: 330, close: "16:00" },
};
export type TradingSession = keyof typeof tradingSessions;

export function minuteOfDay(time: string): number {
  return Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));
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
    if (minute < previousMinute) dayOffset += 24 * 60;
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

export function seriesPath<T>(
  points: readonly T[],
  valueAt: (point: T) => number | null,
  x: (index: number) => number,
  y: (value: number) => number,
): string {
  let connected = false;
  let path = "";
  points.forEach((point, index) => {
    const value = valueAt(point);
    if (value === null) {
      connected = false;
      return;
    }
    path += `${connected ? "L" : "M"}${x(index).toFixed(1)} ${y(value).toFixed(1)}`;
    connected = true;
  });
  return path;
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
