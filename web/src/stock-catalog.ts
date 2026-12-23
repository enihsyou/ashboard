import type { SecurityRef } from './contract'
import { dayMs, shanghaiOffset } from './alert-constants.ts'
import { marketNow } from './market-time.ts'
import { payloadBytes, recordCacheLookup, setCacheBytes } from './diagnostics.ts'
import { fetchJson } from './fetch-json.ts'

export function priceDecimals(kind: SecurityRef['kind'] | 'index' | 'funding' | 'breadth') {
  return kind === 'breadth' ? 0 : kind === 'etf' ? 3 : 2
}

export function watchCategory(query: string) {
  const code = query.trim().toLowerCase()
  if (/^(?:(?:sh)?5|(?:sz)?15)\d*$/.test(code)) return 'ETF'
  if (/^(?:(?:sh)?6|(?:sz)?[03])\d*$/.test(code)) return '证券'
}

export function addWatchStock(stocks: SecurityRef[], { symbol, name, kind }: SecurityRef) {
  if (stocks.some(stock => stock.symbol === symbol)) return stocks
  return [...stocks, { symbol, name, kind }]
}

const maxSuggestions = 8

type Kind = SecurityRef['kind']
type Catalog = { request: Promise<SecurityRef[]>; bytes: number }
const catalogs = new Map<Kind, Catalog>()
let cachedDay: number

export function loadCatalog(kind: Kind, now = marketNow()) {
  const day = Math.floor((now + shanghaiOffset) / dayMs)
  if (day !== cachedDay) {
    cachedDay = day
    catalogs.clear()
    setCacheBytes('stockCatalog', 0)
  }
  const cached = catalogs.get(kind)
  recordCacheLookup('stockCatalog', !!cached)
  if (cached) return cached.request

  const request = fetchJson<SecurityRef[]>('/api/catalog?kind=' + kind).then(rows => {
    if (catalogs.get(kind) === entry) {
      entry.bytes = payloadBytes(JSON.stringify(rows))
      setCacheBytes('stockCatalog', [...catalogs.values()].reduce((total, item) => total + item.bytes, 0))
    }
    return rows
  }).catch(error => {
    if (catalogs.get(kind) === entry) catalogs.delete(kind)
    throw error
  })
  const entry = { request, bytes: 0 }
  catalogs.set(kind, entry)
  return request
}

export function searchStocks(term: string, selectedCount: number, signal: AbortSignal) {
  const query = `&q=${encodeURIComponent(term)}&limit=${maxSuggestions + selectedCount}`
  return fetchJson<SecurityRef[]>('/api/catalog?kind=stock' + query, signal)
}

export function matchesStock(stock: SecurityRef, term: string) {
  return stock.symbol.includes(term) || stock.name.toLowerCase().includes(term)
}

export function watchResults(stocks: SecurityRef[], shares: SecurityRef[], funds: SecurityRef[],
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

export function stockSuggestions(rows: SecurityRef[], stocks: Pick<SecurityRef, 'symbol'>[], term: string) {
  term = term.trim().toLowerCase()
  if (!term) return []
  const selected = new Set(stocks.map((stock) => stock.symbol))
  const matches: SecurityRef[] = []
  for (const stock of rows) {
    if (selected.has(stock.symbol)) continue
    if (matchesStock(stock, term)) matches.push(stock)
    if (matches.length === maxSuggestions) break
  }
  return matches
}
