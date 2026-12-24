import { intradayInterval, minute } from './alert-constants.ts'
import { intradayAnomalyPrefix } from './anomaly-types.ts'
import { minuteOfDay, tradingMinute } from './charts/geometry.ts'
import type { Anomaly } from './contract'
import { DatedLog, historyDays, isObject } from './storage.ts'

export const intradayHistory = DatedLog<Anomaly[]>({
  prefix: 'ashboard:intraday-anomalies', maxDays: historyDays,
  validate: (items): items is Anomaly[] => Array.isArray(items) && items.every(item =>
    isObject(item) && typeof item.id === 'string' && item.id.startsWith(intradayAnomalyPrefix) &&
    typeof item.symbol === 'string' && typeof item.name === 'string' && typeof item.time === 'string' &&
    item.kind === 'stock' && (item.value === null || typeof item.value === 'string') &&
    ((item.direction === 'up' && item.label === '当日新高') ||
      (item.direction === 'down' && item.label === '当日新低'))),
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
    const key = `${item.symbol}:${item.direction}`
    const at = tradingMs(item.time)
    const previous = last.get(key)
    if (previous != null && at - previous < intradayInterval) continue
    last.set(key, at)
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
