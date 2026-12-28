import { intradayInterval, minute } from '../alerts/alert-constants.ts'
import { intradayAnomalyPrefix } from '../alerts/anomaly-types.ts'
import { minuteOfDay, tradingMinute } from '../charts/geometry.ts'
import type { Anomaly, Direction } from '../contract'
import { DatedLog, historyDays, isObject } from '../storage.ts'

const localAnomalyDirections: Record<string, Direction> = {
  当日新高: 'up', 当日新低: 'down',
  日内新高: 'up', 日内新低: 'down',
  '5日新高': 'up', '10日新高': 'up', '20日新高': 'up',
  '5日新低': 'down', '10日新低': 'down', '20日新低': 'down',
  日内高点: 'down', 日内冲高: 'down', 新高未稳: 'down', 冲高回落: 'down', 触顶反转: 'down',
  日内低点: 'up', 日内冲低: 'up', 新低未稳: 'up', 探低回升: 'up', 触底反弹: 'up',
  由跌转涨: 'up', 由涨转跌: 'down',
  突破目标位: 'up', 跌破目标位: 'down',
  涨幅达标: 'up', 跌幅达标: 'down',
  快速拉升: 'up', 快速下跌: 'down',
}

const intradayExtremes = new Set(['当日新高', '当日新低', '日内新高', '日内新低'])

export const intradayHistory = DatedLog<Anomaly[]>({
  prefix: 'ashboard:intraday-anomalies', maxDays: historyDays,
  validate: (items): items is Anomaly[] => Array.isArray(items) && items.every(item =>
    isObject(item) && typeof item.id === 'string' && item.id.startsWith(intradayAnomalyPrefix) &&
    typeof item.symbol === 'string' && typeof item.name === 'string' && typeof item.time === 'string' &&
    item.kind === 'stock' && (item.value === null || typeof item.value === 'string') &&
    typeof item.label === 'string' && localAnomalyDirections[item.label] === item.direction),
})

function tradingMs(time: string) {
  const seconds = Number(time.slice(6, 8)) || 0
  return Math.round(tradingMinute(minuteOfDay(time) + seconds / 60) * minute)
}

export function compactIntradayAnomalies(items: readonly Anomaly[]): Anomaly[] {
  const byId = new Map<string, Anomaly>()
  for (const item of items) if (!byId.has(item.id)) byId.set(item.id, item)
  const ordered = [...byId.values()].sort((left, right) =>
    left.time.localeCompare(right.time) || left.id.localeCompare(right.id))
  const last = new Map<string, number>()
  const kept: Anomaly[] = []
  for (const item of ordered) {
    if (intradayExtremes.has(item.label)) {
      const key = `${item.symbol}:${item.direction}`
      const at = tradingMs(item.time)
      const previous = last.get(key)
      if (previous != null && at - previous < intradayInterval) continue
      last.set(key, at)
    }
    kept.push(item)
  }
  return kept.reverse()
}

export function readIntradayAnomalies(date: string) {
  const saved = intradayHistory.read(date)
  if (!saved) return
  const compacted = compactIntradayAnomalies(saved)
  if (compacted.length < saved.length) intradayHistory.write(date, compacted)
  return compacted
}

export function recordIntradayAnomalies(date: string, items: readonly Anomaly[]) {
  if (!items.length) return
  const stored = readIntradayAnomalies(date) ?? []
  const merged = compactIntradayAnomalies([...stored, ...items])
  if (merged.length !== stored.length || merged.some((item, index) => item.id !== stored[index]?.id)) {
    intradayHistory.write(date, merged)
  }
}
