import { formatDelta, formatMarketTime } from '../presentation.ts'
import { barTime, tradingSessions } from '../charts/geometry.ts'
import type { MarketView } from './market-sync'
import type { TurnoverPoint } from '../contract'

export type TurnoverComparison = {
  time: string
  today: number | null
  previous: number | null
  minute: number | null
  minute_change: number | null
}

/** 按时刻对齐两日成交额。传入当日行情时间 asOf，首分钟结束前的竞价成交额不与上日比较。 */
export function turnoverByTime(current: readonly TurnoverPoint[], previous: readonly TurnoverPoint[], asOf?: string | null) {
  const points = new Map<string, TurnoverComparison>()
  for (const point of previous) {
    const time = point.time
    points.set(time, { time, today: null, previous: point.total, minute: null, minute_change: null })
  }
  // The first bar already contains auction trades before the first minute closes.
  const opening = current.length === 1 && asOf && formatMarketTime(asOf) < barTime(1) + ':00'
  for (const point of current) {
    const time = point.time
    points.set(time, {
      time,
      today: point.total,
      previous: opening ? null : (points.get(time)?.previous ?? null),
      minute: point.minute,
      minute_change: point.minute_change,
    })
  }
  return points
}

export function turnoverChangePercent({ today, previous }: TurnoverComparison) {
  if (today == null || previous == null || previous <= 0) return null
  return ((today - previous) / previous) * 100
}

export function formatTurnoverChange(value: number) {
  return value === 0 ? '0%' : formatDelta(value, '%')
}

/** 交易中或午休时按两日同期累计额之比推算后续成交额。缺少可比基准或已到收盘时不预测。 */
export function forecastTurnover(
  phase: MarketView['phase'] | undefined,
  latest: TurnoverComparison | undefined,
  points: ReadonlyMap<string, TurnoverComparison>,
) {
  if (phase !== 'open' && phase !== 'break') return
  const close = tradingSessions.mainland.close
  if (latest?.today == null || latest.time >= close || latest.previous == null || latest.previous <= 0) return
  const total = points.get(close)?.previous
  if (total == null || total < latest.previous) return
  const { today, previous, time } = latest
  const project = (amount: number) => today * (amount / previous)
  return {
    total: project(total),
    value(point: TurnoverComparison) {
      if (point.time < time || point.previous == null) return null
      return point.time === time ? today : project(point.previous)
    },
  }
}
