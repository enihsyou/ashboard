import type { SecurityRef } from './contract'
import { marketNow } from './market-time.ts'
import { payloadBytes, recordCacheLookup, setCacheBytes } from './diagnostics.ts'
import { fetchJson } from './fetch-json.ts'

export type WatchStock = SecurityRef

export function priceDecimals(kind: SecurityRef['kind'] | 'index' | 'funding' | 'breadth') {
  return kind === 'breadth' ? 0 : kind === 'etf' ? 3 : 2
}

export function watchCategory(query: string) {
  const code = query.trim().toLowerCase()
  if (/^(?:(?:sh)?5|(?:sz)?15)\d*$/.test(code)) return 'ETF'
  if (/^(?:(?:sh)?6|(?:sz)?[03])\d*$/.test(code)) return '证券'
}

export function addWatchStock(stocks: WatchStock[], { symbol, name, kind }: WatchStock) {
  if (stocks.some(stock => stock.symbol === symbol)) return stocks
  return [...stocks, { symbol, name, kind }]
}

const maxSuggestions = 8

export function fetchStocks(signal?: AbortSignal, term = '', selectedCount = 0): Promise<WatchStock[]> {
  // Request enough matches to exclude selected symbols locally.
  const query = term ? `&q=${encodeURIComponent(term)}&limit=${maxSuggestions + selectedCount}` : ''
  return fetchJson<WatchStock[]>('/api/catalog?kind=stock' + query, signal)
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

function matchesStock(stock: WatchStock, term: string) {
  return stock.symbol.includes(term) || stock.name.toLowerCase().includes(term)
}

export function watchResults(stocks: WatchStock[], shares: WatchStock[], funds: WatchStock[],
  category: '全部' | '证券' | 'ETF', term: string) {
  const selected = stocks.filter(stock =>
    (category === '全部' || (stock.kind === 'etf') === (category === 'ETF')) && matchesStock(stock, term))
  // Enter must not add a different security when the exact match is already watched.
  const exact = selected.some(({ symbol, name }) =>
    symbol === term || symbol.slice(2) === term || name.toLowerCase() === term)
  const suggestions = exact ? [] : [
    ...(category === 'ETF' ? [] : stockSuggestions(shares, stocks, term)),
    ...(category === '证券' ? [] : stockSuggestions(funds, stocks, term)),
  ]
  return { selected, suggestions }
}

export function stockSuggestions(rows: WatchStock[], stocks: Pick<WatchStock, 'symbol'>[], term: string) {
  term = term.trim().toLowerCase()
  if (!term) return []
  const selected = new Set(stocks.map((stock) => stock.symbol))
  const matches: WatchStock[] = []
  for (const stock of rows) {
    if (selected.has(stock.symbol)) continue
    if (matchesStock(stock, term)) matches.push(stock)
    if (matches.length === maxSuggestions) break
  }
  return matches
}
