import { alertHistory } from './alert-history.ts'
import type { MarketState, TurnoverPoint } from './contract'
import { payloadBytes, recordCacheLookup, setCacheBytes } from './diagnostics.ts'
import { intradayHistory } from './intraday-history.ts'
import { marketNow } from './market-time.ts'
import { measureWork } from './performance-sample.ts'
import { DatedLog, isObject } from './storage.ts'

const cacheLifetimeMs = 8 * 86_400_000

function marketCache<T>(kind: 'snapshot' | 'previousTurnover', validate: (value: unknown) => value is T) {
  const log = DatedLog<T>({ prefix: 'ashboard:' + kind, maxDays: 1, validate })
  function clear() {
    log.clear()
    setCacheBytes(kind, 0)
  }
  return {
    clear,
    read() {
      return measureWork('行情缓存读取', () => {
        const cached = log.latest()
        setCacheBytes(kind, cached ? payloadBytes(cached.raw) : 0)
        if (!cached) return
        const age = marketNow() - Date.parse(cached.date + 'T00:00:00+08:00')
        if (age >= 0 && age < cacheLifetimeMs) return cached
        clear()
      })
    },
    write(date: string, data: T) {
      measureWork('行情缓存写入', () => {
        const raw = log.write(date, data)
        if (raw) setCacheBytes(kind, payloadBytes(raw))
      })
    },
  }
}

const snapshots = marketCache('snapshot', (value): value is MarketState => isObject(value) &&
  typeof value.trade_date === 'string' && typeof value.generated_at === 'string' && typeof value.source === 'string' &&
  isObject(value.quotes) && isObject(value.charts) && isObject(value.stocks) && isObject(value.index_funding) &&
  isObject(value.breadth) && isObject(value.breadth.feed) && isObject(value.funding) && isObject(value.funding.feed) &&
  isObject(value.anomalies) && Array.isArray(value.anomalies.items) && isObject(value.rankings) &&
  Array.isArray(value.rankings.rising) && Array.isArray(value.rankings.falling))
const turnover = marketCache('previousTurnover', (value): value is TurnoverPoint[] => Array.isArray(value) &&
  value.every(point => isObject(point) && typeof point.time === 'string' && Number.isFinite(point.total) &&
    Number.isFinite(point.minute) && (point.minute_change === null || Number.isFinite(point.minute_change))))

export function clearMarketCache() {
  snapshots.clear()
  turnover.clear()
  alertHistory.clear()
  intradayHistory.clear()
}

export function readSnapshot() {
  const cached = snapshots.read()
  const valid = !!cached && cached.data.trade_date === cached.date
  recordCacheLookup('snapshot', valid)
  if (valid) return cached.data
}

export function saveSnapshot(snapshot: MarketState) {
  if (snapshot.trade_date) snapshots.write(snapshot.trade_date, snapshot)
}

export function readTurnover(tradeDate?: string | null) {
  const cached = turnover.read()
  const valid = !!cached && cached.date === tradeDate
  recordCacheLookup('previousTurnover', valid)
  if (valid) return { date: cached.date, points: cached.data }
}

export function saveTurnover(tradeDate: string, points: TurnoverPoint[]) {
  if (points.length) turnover.write(tradeDate, points)
}
