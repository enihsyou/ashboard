import { intradayInterval, minute } from '../alerts/alert-constants.ts'
import { intradayAnomalyPrefix } from '../alerts/anomaly-types.ts'
import { minuteOfDay, tradingMinute } from '../charts/geometry.ts'
import { ruleEvents, type StockAnomaly, type RuleEventKey } from '../alerts/rule-events.ts'
import type { Anomaly } from '../contract'
import { DatedLog, historyDays, isObject } from '../storage.ts'

// 早期记录只保存名称。旧称只在读缓存时识别，后续冷却和展示都用事件键。
const legacyKeys = new Map<string, RuleEventKey>([
  ['当日新高', 'newHigh1'], ['当日新低', 'newLow1'],
  ['日内冲高', 'highPoint'], ['新高未稳', 'highPoint'],
  ['日内冲低', 'lowPoint'], ['新低未稳', 'lowPoint'],
])
for (const key of Object.keys(ruleEvents) as RuleEventKey[]) legacyKeys.set(ruleEvents[key].legacyLabel, key)

type StoredAnomaly = Anomaly & { eventKey?: RuleEventKey }

function storedKey(key: unknown, label: string) {
  if (key === undefined) return legacyKeys.get(label)
  if (typeof key === 'string' && Object.hasOwn(ruleEvents, key)) return key as RuleEventKey
}

function validAnomaly(item: unknown): item is StoredAnomaly {
  if (!isObject(item) || typeof item.label !== 'string') return false
  const key = storedKey(item.eventKey, item.label)
  return key !== undefined && ruleEvents[key].direction === item.direction &&
    typeof item.id === 'string' && item.id.startsWith(intradayAnomalyPrefix) &&
    typeof item.symbol === 'string' && typeof item.name === 'string' && typeof item.time === 'string' &&
    item.kind === 'stock' && (item.value === null || typeof item.value === 'string')
}

export const intradayHistory = DatedLog<StoredAnomaly[]>({
  prefix: 'ashboard:intraday-anomalies', maxDays: historyDays,
  validate: (items): items is StoredAnomaly[] => Array.isArray(items) && items.every(validAnomaly),
})

function tradingMs(time: string) {
  const seconds = Number(time.slice(6, 8)) || 0
  return Math.round(tradingMinute(minuteOfDay(time) + seconds / 60) * minute)
}

export function compactIntradayAnomalies(items: readonly StockAnomaly[]): StockAnomaly[] {
  const byId = new Map<string, StockAnomaly>()
  for (const item of items) if (!byId.has(item.id)) byId.set(item.id, item)
  const ordered = [...byId.values()].sort((left, right) =>
    left.time.localeCompare(right.time) || left.id.localeCompare(right.id))
  const last = new Map<string, number>()
  const kept: StockAnomaly[] = []
  for (const item of ordered) {
    if (item.eventKey === 'newHigh1' || item.eventKey === 'newLow1') {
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
  const items = saved.map(item => {
    const eventKey = item.eventKey ?? legacyKeys.get(item.label)!
    return { ...item, eventKey, label: ruleEvents[eventKey].label }
  })
  const compacted = compactIntradayAnomalies(items)
  if (compacted.length < saved.length) intradayHistory.write(date, compacted)
  return compacted
}

export function recordIntradayAnomalies(date: string, items: readonly StockAnomaly[]) {
  if (!items.length) return
  const stored = readIntradayAnomalies(date) ?? []
  const merged = compactIntradayAnomalies([...stored, ...items])
  if (merged.length !== stored.length || merged.some((item, index) => item.id !== stored[index]?.id)) {
    intradayHistory.write(date, merged)
  }
}
