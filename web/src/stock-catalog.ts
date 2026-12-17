import { marketNow } from './market-time.ts'
import { payloadBytes, recordCacheLookup, setCacheBytes } from './diagnostics.ts'
import { fetchJson } from './fetch-json.ts'

export type WatchStock = { symbol: string; name: string; addedAt?: string }

export function isEtfSymbol(symbol: string) {
  return /^(?:sh5[12368]\d{4}|sz15[89]\d{3})$/.test(symbol)
}

export function addWatchStock(stocks: WatchStock[], { symbol, name }: WatchStock) {
  if (stocks.some(stock => stock.symbol === symbol)) return stocks
  return [...stocks, { symbol, name, addedAt: new Date(marketNow()).toISOString() }]
}

const maxSuggestions = 8

export function fetchStocks(signal?: AbortSignal, term = '', selectedCount = 0): Promise<WatchStock[]> {
  // Request enough matches to exclude selected symbols locally.
  const query = term ? `?q=${encodeURIComponent(term)}&limit=${maxSuggestions + selectedCount}` : ''
  return fetchJson<WatchStock[]>('/api/stocks' + query, signal)
}

let catalog: { day: number; request: Promise<WatchStock[] | undefined> } | undefined

export function loadCatalog(now = marketNow()) {
  const day = Math.floor((now + 8 * 3600_000) / 86_400_000)
  const cached = catalog?.day === day ? catalog.request : undefined
  recordCacheLookup('stockCatalog', !!cached)
  if (cached) return cached

  setCacheBytes('stockCatalog', 0)
  const request = fetchStocks()
    .then(rows => {
      if (catalog?.request === request) setCacheBytes('stockCatalog', payloadBytes(JSON.stringify(rows)))
      return rows
    })
    .catch(() => {
      if (catalog?.request === request) catalog = undefined
      return undefined
    })
  catalog = { day, request }
  return request
}

export function stockSuggestions(rows: WatchStock[], stocks: WatchStock[], term: string) {
  term = term.trim().toLowerCase()
  if (!term) return []
  const selected = new Set(stocks.map((stock) => stock.symbol))
  const matches: WatchStock[] = []
  for (const stock of rows) {
    if (selected.has(stock.symbol)) continue
    if (stock.symbol.includes(term) || stock.name.toLowerCase().includes(term)) matches.push(stock)
    if (matches.length === maxSuggestions) break
  }
  return matches
}
