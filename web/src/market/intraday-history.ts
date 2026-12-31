import { intradayInterval } from '../alerts/alert-constants.ts'
import { tradingMs } from './trading-time.ts'
import type { StockAnomaly } from '../alerts/rule-events.ts'

/** 合并同日异动并按时间倒序返回。同股同向的日内新高或新低按交易时间限频。 */
export function compactIntradayAnomalies<T extends StockAnomaly>(items: readonly T[]): T[] {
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
