import { tradingSessions } from './charts/geometry.ts'
import type { MarketSnapshot, TurnoverPoint } from './contract'

export function turnoverByTime(current: readonly TurnoverPoint[], previous: readonly TurnoverPoint[]) {
  const points = new Map<string, TurnoverPoint>()
  for (const point of [...previous, ...current]) {
    // TDX can stamp the last morning bar 13:00 instead of 11:30.
    const time = point.time === '13:00' ? '11:30' : point.time
    const existing = points.get(time)
    const amounts = point.today == null && existing?.today != null ? existing : point
    points.set(time, { ...amounts, time, previous: point.previous ?? existing?.previous ?? null })
  }
  return points
}

export function turnoverChangePercent({ today, previous }: TurnoverPoint) {
  if (today == null || previous == null || previous <= 0) return null
  return (today - previous) / previous * 100
}

export function forecastTurnover(
  phase: MarketSnapshot['phase'] | undefined,
  latest: TurnoverPoint | undefined,
  points: ReadonlyMap<string, TurnoverPoint>,
) {
  if (phase !== 'open' && phase !== 'break') return
  const close = tradingSessions.mainland.close
  if (latest?.today == null || latest.time >= close || latest.previous == null || latest.previous <= 0) return
  const total = points.get(close)?.previous
  if (total == null || total < latest.previous) return
  return latest.today * (total / latest.previous)
}
