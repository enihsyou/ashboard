import { marketNow } from './market-time.ts'
import type { MarketSnapshot, TurnoverPoint } from './contract'
import { payloadBytes, recordCacheLookup, setCacheBytes } from './diagnostics.ts'
import { startTiming } from './performance-sample.ts'
import { alertHistoryKey, datedHistoryKeys, intradayHistoryKey } from './history-storage.ts'

const keys = {
  snapshot: 'ashboard:snapshot:v3',
  previousTurnover: 'ashboard:turnover:v1',
}
type MarketCacheKind = keyof typeof keys
const day = 86_400_000

// Each series is keyed to its own trading date.
function read<T extends { trade_date: string | null }>(kind: MarketCacheKind): T | undefined {
  const finish = startTiming('work', '行情缓存读取')
  try {
    const key = keys[kind]
    const saved = localStorage.getItem(key)
    setCacheBytes(kind, saved ? payloadBytes(saved) : 0)
    if (!saved) return
    const value = JSON.parse(saved) as T
    const age = marketNow() - Date.parse(value.trade_date + 'T00:00:00+08:00')
    if (age >= 0 && age < 8 * day) return value
    localStorage.removeItem(key)
    setCacheBytes(kind, 0)
  } catch {
    // Storage can be unavailable or contain an incomplete entry.
  } finally {
    finish?.()
  }
}

function save(kind: MarketCacheKind, value: unknown) {
  const finish = startTiming('work', '行情缓存写入')
  try {
    const serialized = JSON.stringify(value)
    localStorage.setItem(keys[kind], serialized)
    setCacheBytes(kind, payloadBytes(serialized))
  } catch {
    // A full browser cache must not interrupt the live stream.
  } finally {
    finish?.()
  }
}

export function clearMarketCache() {
  for (const kind of Object.keys(keys) as MarketCacheKind[]) {
    localStorage.removeItem(keys[kind])
    setCacheBytes(kind, 0)
  }
  for (const prefix of [alertHistoryKey, intradayHistoryKey]) {
    for (const key of [prefix, ...datedHistoryKeys(prefix)]) localStorage.removeItem(key)
  }
}

export function readSnapshot() {
  const snapshot = read<MarketSnapshot>('snapshot')
  const valid = !!(snapshot?.breadth && snapshot.turnover && snapshot.anomalies && Array.isArray(snapshot.indexes) && Array.isArray(snapshot.apac))
  recordCacheLookup('snapshot', valid)
  if (valid) return snapshot
}

export function saveSnapshot(snapshot: MarketSnapshot) {
  if (snapshot.trade_date) save('snapshot', snapshot)
}

export function readTurnover(tradeDate?: string | null) {
  const cached = read<{ trade_date: string; points: TurnoverPoint[] }>('previousTurnover')
  const valid = !!(cached && cached.trade_date === tradeDate && Array.isArray(cached.points))
  recordCacheLookup('previousTurnover', valid)
  if (valid) {
    return { date: cached.trade_date, points: cached.points }
  }
}

export function saveTurnover(tradeDate: string, points: TurnoverPoint[]) {
  if (points.length) save('previousTurnover', { trade_date: tradeDate, points })
}
