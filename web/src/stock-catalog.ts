export type WatchStock = { symbol: string; name: string; addedAt?: string }

const maxSuggestions = 8

export async function fetchStocks(signal?: AbortSignal, term = '', selectedCount = 0): Promise<WatchStock[]> {
  // Request enough matches to exclude selected symbols locally.
  const query = term ? `?q=${encodeURIComponent(term)}&limit=${maxSuggestions + selectedCount}` : ''
  const response = await fetch('/api/stocks' + query, { signal })
  if (!response.ok) throw new Error('Stock list unavailable')
  return response.json()
}

let catalog: { day: number; request: Promise<WatchStock[] | undefined> } | undefined

export function loadCatalog(now = Date.now()) {
  const day = Math.floor((now + 8 * 3600_000) / 86_400_000)
  if (catalog?.day !== day) {
    const request = fetchStocks().catch(() => {
      if (catalog?.request === request) catalog = undefined
      return undefined
    })
    catalog = { day, request }
  }
  return catalog.request
}

export function stockSuggestions(rows: WatchStock[], stocks: WatchStock[], term: string) {
  const selected = new Set(stocks.map((stock) => stock.symbol))
  const matches: WatchStock[] = []
  for (const stock of rows) {
    if (selected.has(stock.symbol)) continue
    if (stock.symbol.includes(term) || stock.name.toLowerCase().includes(term)) matches.push(stock)
    if (matches.length === maxSuggestions) break
  }
  return matches
}
