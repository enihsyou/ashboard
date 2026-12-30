import { intradayInterval, minute } from '../alerts/alert-constants.ts'
import { intradayAnomalyPrefix } from '../alerts/anomaly-types.ts'
import { minuteOfDay, tradingMinute } from '../charts/geometry.ts'
import { isRuleEventKey, ruleEvents, type StockAnomaly } from '../alerts/rule-events.ts'
import { DatedLog, historyDays, isObject } from '../storage.ts'

type StoredAnomaly = Omit<StockAnomaly, 'label' | 'direction'>

function validAnomaly(item: unknown): item is StoredAnomaly {
  return (
    isObject(item) &&
    isRuleEventKey(item.eventKey) &&
    typeof item.id === 'string' &&
    item.id.startsWith(intradayAnomalyPrefix) &&
    typeof item.symbol === 'string' &&
    typeof item.name === 'string' &&
    typeof item.time === 'string' &&
    item.kind === 'stock' &&
    (item.value === null || typeof item.value === 'string')
  )
}

export const intradayHistory = DatedLog<StoredAnomaly[]>({
  prefix: 'ashboard:intraday-anomalies',
  maxDays: historyDays,
  validate: (items): items is StoredAnomaly[] => Array.isArray(items) && items.every(validAnomaly),
})

function tradingMs(time: string) {
  const seconds = Number(time.slice(6, 8)) || 0
  return Math.round(tradingMinute(minuteOfDay(time) + seconds / 60) * minute)
}

/** 合并同日异动并按时间倒序返回。同股同向的日内新高或新低按交易时间限频。 */
export function compactIntradayAnomalies<T extends StoredAnomaly>(items: readonly T[]): T[] {
  const byId = new Map<string, T>()
  for (const item of items) if (!byId.has(item.id)) byId.set(item.id, item)
  const ordered = [...byId.values()].sort((left, right) => left.time.localeCompare(right.time) || left.id.localeCompare(right.id))
  const last = new Map<string, number>()
  const kept: T[] = []
  for (const item of ordered) {
    if (item.eventKey === 'newHigh1' || item.eventKey === 'newLow1') {
      const key = `${item.symbol}:${item.eventKey}`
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
  return intradayHistory.read(date)?.map(item => ({ ...item, ...ruleEvents[item.eventKey] }))
}

export function recordIntradayAnomalies(date: string, items: readonly StockAnomaly[]) {
  if (!items.length) return
  const stored = intradayHistory.read(date) ?? []
  const events = items.map(({ label: _label, direction: _direction, ...event }) => event)
  const merged = compactIntradayAnomalies([...stored, ...events])
  if (merged.length !== stored.length || merged.some((item, index) => item.id !== stored[index]?.id)) {
    intradayHistory.write(date, merged)
  }
}
