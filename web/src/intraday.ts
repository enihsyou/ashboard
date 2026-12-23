import type { Series } from './contract'
import { fetchJson } from './fetch-json.ts'

export function applySeriesDelta<T extends Series>(base: Series | undefined, delta: T): T {
  const offset = delta.replace_from
  if (offset == null) return delta
  if (!base?.cursor || base.symbol !== delta.symbol || base.trade_date !== delta.trade_date ||
      base.kind !== delta.kind || offset !== Math.max(0, base.points.length - 1)) {
    throw new Error('Missing series baseline')
  }
  const points = [...base.points.slice(0, offset), ...delta.points]
  return { ...delta, replace_from: null, points, ...(base.kind === 'etf' && { means: base.means }) }
}

export function seriesUrl(day: string, symbols: string[], cursors: (string | null | undefined)[] = [], review = false) {
  const suffix = review ? '&review=true' : cursors.some(Boolean) ? '&cursors=' + cursors.join(',') : ''
  return '/api/series?date=' + day + '&symbols=' + symbols.join(',') + suffix
}

export async function fetchSeries(day: string, symbols: string[], {
  signal, review, previous = {}, source = '大盘',
}: { signal?: AbortSignal; review?: boolean; previous?: Record<string, Series>; source?: string } = {}) {
  const cursors = symbols.map(key => previous[key]?.trade_date === day ? previous[key]?.cursor : null)
  const rows = await fetchJson<Record<string, Series>>(seriesUrl(day, symbols, cursors, review), signal,
    (review ? '复盘' : source) + ' · ' + symbols.join(','))
  for (const [symbol, delta] of Object.entries(rows)) {
    if (!symbols.includes(symbol) || delta.symbol !== symbol || delta.trade_date !== day) throw new Error('Unexpected series')
    rows[symbol] = applySeriesDelta(previous[symbol], delta)
  }
  return rows
}

export async function fetchLine(symbol: string, day: string, options: {
  signal?: AbortSignal; review?: boolean; previous?: Series; source?: string
} = {}) {
  const { previous, ...rest } = options
  const rows = await fetchSeries(day, [symbol], { ...rest, previous: previous ? { [symbol]: previous } : {} })
  if (!rows[symbol]) throw new Error('Missing series ' + symbol)
  return rows[symbol]
}
