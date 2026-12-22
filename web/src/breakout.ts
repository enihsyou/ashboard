import type { StockCandle } from './contract'

const multiDayPeriods = [5, 10, 20] as const
export const periods = [1, ...multiDayPeriods] as const
export type Period = typeof periods[number]
export type BreakoutKind = 'newHigh' | 'newLow'
type Range = Pick<StockCandle, 'high' | 'low'>
export type DailyRanges = Partial<Record<typeof multiDayPeriods[number], Range>>

export function isMarketIndicator(symbol: string) {
  return symbol === '*' || symbol === 'up' || symbol === 'down'
}

export function isBreadthTarget(symbol: string) {
  return symbol === 'up' || symbol === 'down' || symbol === 'breadth'
}

export function periodLabel(period: Period) {
  return period === 1 ? '日内' : period + '日'
}

export function breakoutLabel(period: Period, high: boolean) {
  return periodLabel(period) + (high ? '新高' : '新低')
}

// Today contributes the live record. Only completed sessions go into the fixed part.
export function dailyRanges(closed: Range[]): DailyRanges {
  const result: DailyRanges = {}
  for (const days of multiDayPeriods) {
    if (closed.length < days - 1) continue
    const rows = closed.slice(1 - days)
    result[days] = { high: Math.max(...rows.map(row => row.high)), low: Math.min(...rows.map(row => row.low)) }
  }
  return result
}

export function breakoutLevel(high: boolean, period: Period, today: number, ranges?: DailyRanges) {
  if (period === 1) return today
  const range = ranges?.[period]
  if (range) return high ? Math.max(today, range.high) : Math.min(today, range.low)
}

export function winningPeriod(selected: readonly Period[], high: boolean, price: number, today: number, ranges?: DailyRanges) {
  return periods.findLast(period => {
    if (!selected.includes(period)) return false
    const level = breakoutLevel(high, period, today, ranges)
    return level != null && (high ? price > level : price < level)
  })
}

export function breakoutOrigin(rows: Range[], period: Period, high: boolean, level: number) {
  const first = rows.length - period
  return rows.findIndex((row, i) => i >= first && (high ? row.high : row.low) === level)
}

export function priceScale(low: number, high: number, decimals: number, height: number, floor = 10 ** -decimals) {
  const tick = 10 ** -decimals
  const padding = Math.max((high - low) * 0.08, tick * 3)
  const min = Math.max(floor, low - padding)
  const max = high + padding
  return {
    y: (value: number) => (max - value) / (max - min) * height,
    price: (y: number) => (max - Math.max(0, Math.min(height, y)) / height * (max - min)).toFixed(decimals),
  }
}
