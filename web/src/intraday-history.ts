import { intradayAnomalyPrefix } from './anomaly-types.ts'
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
