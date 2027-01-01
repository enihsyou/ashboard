import type { SecurityRef } from '../contract'
import { dayMs, shanghaiOffset } from '../alerts/alert-constants.ts'
import { marketMeta } from '../market/market-meta.ts'
import { marketNow } from '../market/market-time.ts'
import { payloadBytes, recordCacheLookup, setCacheBytes } from '../telemetry.ts'
import { fetchJson } from '../fetch-json.ts'

export function priceDecimals(kind: SecurityRef['kind'] | 'index' | 'funding' | 'breadth') {
  return kind === 'breadth' ? 0 : kind === 'etf' ? 3 : 2
}

export type WatchCategory = SecurityRef['kind'] | 'all'

/** 选择器中仅境内证券和指数省略交易所前缀，亚太指数保留原代码。 */
export function pickerCode(item: Pick<SecurityRef, 'symbol'>) {
  const domestic = 'kind' in item || marketMeta.indexes.some(index => index.symbol === item.symbol && index.session_key === 'CN')
  return domestic ? item.symbol.slice(2) : item.symbol
}

/** 根据输入前缀缩小搜索范围。选中后的证券类型以目录中的 kind 为准。 */
export function watchCategory(query: string) {
  const code = query.trim().toLowerCase()
  if (/^(?:(?:sh)?5|(?:sz)?15)\d*$/.test(code)) return 'etf'
  if (/^(?:(?:sh)?6|(?:sz)?[03])\d*$/.test(code)) return 'stock'
}

export function addToWatchlist(watchlist: SecurityRef[], { symbol, name, kind }: SecurityRef) {
  if (watchlist.some(security => security.symbol === symbol)) return watchlist
  return [...watchlist, { symbol, name, kind }]
}

export type WatchImportMode = 'append' | 'replace'

export type WatchImportPlan = {
  matched: SecurityRef[]
  added: SecurityRef[]
  existing: SecurityRef[]
  unknown: string[]
  next: SecurityRef[]
}

const watchCodePattern = /(?<![a-z0-9.])(?:(sh|sz|bj|hk)[._-]?)?(\d{6})(?:\.(sh|sz|bj|hk))?(?![a-z0-9]|\.\d)/gi

/** 从文本提取代码并按出现顺序去重，预览追加或替换后的自选列表，不写入配置。 */
export function planWatchImport(
  text: string,
  catalog: readonly SecurityRef[],
  current: readonly SecurityRef[],
  mode: WatchImportMode,
): WatchImportPlan {
  const bySymbol = new Map<string, SecurityRef>()
  const byCode = new Map<string, SecurityRef>()
  for (const item of catalog) {
    const clean: SecurityRef = { symbol: item.symbol, name: item.name, kind: item.kind }
    bySymbol.set(clean.symbol, clean)
    byCode.set(clean.symbol.slice(2), clean)
  }

  const matched: SecurityRef[] = []
  const seenSymbols = new Set<string>()
  const unknown: string[] = []
  const seenUnknown = new Set<string>()

  for (const match of text.matchAll(watchCodePattern)) {
    const raw = match[0]
    const prefix = match[1]?.toLowerCase()
    const code = match[2]!
    const suffix = match[3]?.toLowerCase()
    let found: SecurityRef | undefined
    if (!prefix || !suffix || prefix === suffix) {
      const market = prefix ?? suffix
      found = market ? bySymbol.get(market + code) : byCode.get(code)
    }
    if (found) {
      if (!seenSymbols.has(found.symbol)) {
        seenSymbols.add(found.symbol)
        matched.push(found)
      }
    } else {
      const key = raw.toLowerCase()
      if (!seenUnknown.has(key)) {
        seenUnknown.add(key)
        unknown.push(raw)
      }
    }
  }

  const watched = new Set(current.map(security => security.symbol))
  const added = matched.filter(security => !watched.has(security.symbol))
  const existing = matched.filter(security => watched.has(security.symbol))
  const next = mode === 'replace' ? matched : [...current, ...added]
  return { matched, added, existing, unknown, next }
}

const maxSuggestions = 8

type Kind = SecurityRef['kind']
type Catalog = { request: Promise<SecurityRef[]>; bytes: number }
const catalogs = new Map<Kind, Catalog>()
let cachedDay: number

/** 按证券类型共享目录请求，以北京时间零点为换日边界。now 是毫秒时间戳。 */
export function loadCatalog(kind: Kind, now = marketNow()) {
  const day = Math.floor((now + shanghaiOffset) / dayMs)
  if (day !== cachedDay) {
    cachedDay = day
    catalogs.clear()
    setCacheBytes('securityCatalog', 0)
  }
  const cached = catalogs.get(kind)
  recordCacheLookup('securityCatalog', !!cached)
  if (cached) return cached.request

  const request = fetchJson<SecurityRef[]>('/api/catalog?kind=' + kind)
    .then(rows => {
      if (catalogs.get(kind) === entry) {
        entry.bytes = payloadBytes(JSON.stringify(rows))
        setCacheBytes(
          'securityCatalog',
          [...catalogs.values()].reduce((total, item) => total + item.bytes, 0),
        )
      }
      return rows
    })
    .catch(error => {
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

function matchesSecurity(security: SecurityRef, term: string) {
  return security.symbol.includes(term) || security.name.toLowerCase().includes(term)
}

export function targetChoices(targets: SecurityRef[], term: string, catalog?: SecurityRef[]) {
  const matches = targets.filter(item => matchesSecurity(item, term))
  return catalog && term ? [...matches, ...securitySuggestions(catalog, targets, term)] : matches
}

/** 分开返回已有自选和可新增候选。精确命中已有自选时避免回车误加其他标的。 */
export function watchResults(watchlist: SecurityRef[], shares: SecurityRef[], funds: SecurityRef[], category: WatchCategory, term: string) {
  const selected = watchlist.filter(security => (category === 'all' || security.kind === category) && matchesSecurity(security, term))
  // Enter must not add a different security when the exact match is already watched.
  const exact = selected.some(({ symbol, name }) => symbol === term || symbol.slice(2) === term || name.toLowerCase() === term)
  const suggestions = exact
    ? []
    : [
        ...(category === 'etf' ? [] : securitySuggestions(shares, watchlist, term)),
        ...(category === 'stock' ? [] : securitySuggestions(funds, watchlist, term)),
      ]
  return { selected, suggestions }
}

export function securitySuggestions(rows: SecurityRef[], watchlist: Pick<SecurityRef, 'symbol'>[], term: string) {
  term = term.trim().toLowerCase()
  if (!term) return []
  const selected = new Set(watchlist.map(item => item.symbol))
  const matches: SecurityRef[] = []
  for (const security of rows) {
    if (selected.has(security.symbol)) continue
    if (matchesSecurity(security, term)) matches.push(security)
    if (matches.length === maxSuggestions) break
  }
  return matches
}
