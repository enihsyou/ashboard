import { intradayAnomalyPrefix } from './anomaly-types.ts'
import type { Anomaly } from './contract'
import { intradayHistoryKey } from './history-storage.ts'

export function readIntradayHistory(date: string): Anomaly[] | undefined {
  try {
    const saved = localStorage.getItem(`${intradayHistoryKey}:${date}`)
    let items: unknown
    if (saved != null) {
      items = JSON.parse(saved)
    } else {
      const legacy = JSON.parse(localStorage.getItem(intradayHistoryKey) ?? 'null')
      if (legacy?.date !== date) return
      items = legacy.items
    }
    if (!Array.isArray(items)) return
    return items.filter(item =>
      typeof item?.id === 'string' && item.id.startsWith(intradayAnomalyPrefix) &&
      typeof item.symbol === 'string' && typeof item.name === 'string' && typeof item.time === 'string' &&
      item.kind === 'stock' && (item.value === null || typeof item.value === 'string') &&
      ((item.direction === 'up' && item.label === '当日新高') ||
        (item.direction === 'down' && item.label === '当日新低')))
  } catch {
    return undefined
  }
}

export function saveIntradayHistory(date: string, items: Anomaly[]) {
  try {
    localStorage.setItem(`${intradayHistoryKey}:${date}`, JSON.stringify(items))
  } catch {
    // Keep the live list available if browser storage fails.
  }
}
