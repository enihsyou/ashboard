import { formatMarketTime } from './presentation.ts'
import { tradingSessions } from './charts/geometry.ts'
import type { MarketSnapshot, TurnoverPoint } from './contract'

export type TurnoverComparison = {
  time: string
  today: number | null
  previous: number | null
  minute: number | null
  minute_change: number | null
}

// TDX can stamp the last morning bar 13:00 instead of 11:30.
const minuteLabel = (time: string) => time === '13:00' ? '11:30' : time

export function turnoverByTime(current: readonly TurnoverPoint[], previous: readonly TurnoverPoint[], asOf?: string | null) {
  const points = new Map<string, TurnoverComparison>()
  for (const point of previous) {
    const time = minuteLabel(point.time)
    points.set(time, { time, today: null, previous: point.total, minute: null, minute_change: null })
  }
  // The 09:31 bar already contains auction trades before the first minute closes.
  const opening = current.length === 1 && asOf && formatMarketTime(asOf) < '09:31:00'
  for (const point of current) {
    const time = minuteLabel(point.time)
    points.set(time, { time, today: point.total, previous: opening ? null : points.get(time)?.previous ?? null,
      minute: point.minute, minute_change: point.minute_change })
  }
  return points
}

export function turnoverChangePercent({ today, previous }: TurnoverComparison) {
  if (today == null || previous == null || previous <= 0) return null
  return (today - previous) / previous * 100
}

export function forecastTurnover(
  phase: MarketSnapshot['phase'] | undefined,
  latest: TurnoverComparison | undefined,
  points: ReadonlyMap<string, TurnoverComparison>,
) {
  if (phase !== 'open' && phase !== 'break') return
  const close = tradingSessions.mainland.close
  if (latest?.today == null || latest.time >= close || latest.previous == null || latest.previous <= 0) return
  const total = points.get(close)?.previous
  if (total == null || total < latest.previous) return
  return latest.today * (total / latest.previous)
}
