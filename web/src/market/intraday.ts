import type { Series } from '../contract'
import { fetchJson } from '../fetch-json.ts'

/** 合并分时增量，从基线末点开始替换。收到全量时直接返回，增量与基线不匹配时抛错。 */
export function applySeriesDelta<T extends Series>(base: Series | undefined, delta: T): T {
  const offset = delta.replace_from
  if (offset == null) return delta
  if (
    !base?.cursor ||
    base.symbol !== delta.symbol ||
    base.trade_date !== delta.trade_date ||
    base.kind !== delta.kind ||
    offset !== Math.max(0, base.points.length - 1)
  ) {
    throw new Error('Missing series baseline')
  }
  const points = [...base.points.slice(0, offset), ...delta.points]
  return { ...delta, replace_from: null, points, ...(base.kind === 'etf' && { means: base.means }) }
}

/** 按标的顺序拼接分时游标，缺项要留空位。复盘请求忽略游标。 */
export function seriesUrl(day: string, symbols: string[], cursors: (string | null | undefined)[] = [], review = false) {
  const suffix = review ? '&review=true' : cursors.some(Boolean) ? '&cursors=' + cursors.join(',') : ''
  return '/api/series?date=' + day + '&symbols=' + symbols.join(',') + suffix
}

/** 批量取同一天的分时，用同日游标续取并还原完整序列。单个标的缺失时需要报错就用 fetchLine。 */
export async function fetchSeries(
  day: string,
  symbols: string[],
  { signal, review, previous = {} }: { signal?: AbortSignal; review?: boolean; previous?: Record<string, Series> } = {},
) {
  const cursors = symbols.map(key => (previous[key]?.trade_date === day ? previous[key]?.cursor : null))
  const rows = await fetchJson<Record<string, Series>>(seriesUrl(day, symbols, cursors, review), signal)
  for (const [symbol, delta] of Object.entries(rows)) {
    if (!symbols.includes(symbol) || delta.symbol !== symbol || delta.trade_date !== day) throw new Error('Unexpected series')
    rows[symbol] = applySeriesDelta(previous[symbol], delta)
  }
  return rows
}

export async function fetchLine(
  symbol: string,
  day: string,
  options: {
    signal?: AbortSignal
    review?: boolean
    previous?: Series
  } = {},
) {
  const { previous, ...rest } = options
  const rows = await fetchSeries(day, [symbol], { ...rest, previous: previous ? { [symbol]: previous } : {} })
  if (!rows[symbol]) throw new Error('Missing series ' + symbol)
  return rows[symbol]
}
