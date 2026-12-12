import type { MarketSnapshot, TurnoverPoint } from './contract'

const snapshotKey = 'ashboard:snapshot:v1'
const previousKey = 'ashboard:previous:v1'
const day = 86_400_000

// One current snapshot and one previous-session series, both keyed to the active trade date.
function read<T extends { trade_date: string | null }>(key: string): T | undefined {
  try {
    const saved = localStorage.getItem(key)
    if (!saved) return
    const value = JSON.parse(saved) as T
    const age = Date.now() - Date.parse(value.trade_date + 'T00:00:00+08:00')
    if (age >= 0 && age < 8 * day) return value
    localStorage.removeItem(key)
  } catch {
    // Storage can be unavailable or contain an incomplete entry.
  }
}

function save(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch {
    // A full browser cache must not interrupt the live stream.
  }
}

export function clearMarketCache() {
  localStorage.removeItem(snapshotKey)
  localStorage.removeItem(previousKey)
}

export function readSnapshot() {
  const snapshot = read<MarketSnapshot>(snapshotKey)
  if (snapshot?.breadth && snapshot.turnover && snapshot.anomalies && Array.isArray(snapshot.indexes)) {
    return snapshot
  }
}

export function saveSnapshot(snapshot: MarketSnapshot) {
  if (snapshot.trade_date) save(snapshotKey, snapshot)
}

export function readPrevious(tradeDate?: string | null) {
  const cached = read<{ trade_date: string; points: TurnoverPoint[] }>(previousKey)
  if (cached && cached.trade_date === tradeDate && Array.isArray(cached.points)) {
    return { date: cached.trade_date, points: cached.points }
  }
}

export function savePrevious(tradeDate: string, points: TurnoverPoint[]) {
  if (points.length) save(previousKey, { trade_date: tradeDate, points })
}
