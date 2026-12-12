import type { BreadthIntraday, MarketSnapshot, MarketUpdate, PriceIntraday } from './contract'
import { fetchJson } from './fetch-json.ts'
import { mainlandIndexes } from './index-catalog.ts'

export type Intraday = PriceIntraday | BreadthIntraday

export async function fetchIntraday(symbol: string, day: string, {
  signal, review, previous,
}: { signal?: AbortSignal, review?: boolean, previous?: Intraday } = {}): Promise<Intraday> {
  const base = !review && previous?.symbol === symbol && previous.trade_date === day ? previous : undefined
  const query = review ? '&review=true' : base?.cursor ? `&cursor=${encodeURIComponent(base.cursor)}` : ''
  const chart = await fetchJson<Intraday>(`/api/intraday/${symbol}?date=${day}${query}`, signal)
  if (chart.symbol !== symbol || chart.trade_date !== day) throw new Error('Unexpected intraday series')
  const offset = chart.replace_from
  if (offset == null) return chart
  if (!base?.cursor || offset !== base.points.length - 1) throw new Error('Missing intraday baseline')
  if (chart.kind === 'price' && base.kind === 'price') {
    return { ...chart, replace_from: null, points: base.points.slice(0, offset).concat(chart.points) }
  }
  if (chart.kind === 'breadth' && base.kind === 'breadth') {
    return { ...chart, replace_from: null, points: base.points.slice(0, offset).concat(chart.points) }
  }
  throw new Error('Unexpected intraday kind')
}

export function chartSymbols(snapshot: MarketSnapshot, update?: Partial<MarketUpdate>) {
  const indexes = update ? update.index_charts ?? [] : snapshot.indexes
  const symbols = indexes.filter(q => q.chart_state === 'ready'
    && mainlandIndexes.some(index => index.symbol === q.symbol)).map(q => q.symbol)
  if (update ? update.breadth_points != null : snapshot.breadth.points_state === 'ready') symbols.push('breadth')
  return symbols
}

export function applyChart(snapshot: MarketSnapshot, chart: Intraday): MarketSnapshot {
  if (chart.trade_date !== snapshot.trade_date) return snapshot
  if (chart.kind === 'breadth') {
    return { ...snapshot, breadth: { ...snapshot.breadth, points: chart.points } }
  }
  return { ...snapshot, indexes: snapshot.indexes.map(q => q.symbol === chart.symbol
    ? { ...q, points: chart.points, previous_close: q.previous_close ?? chart.previous_close } : q) }
}

export async function reviewCharts(snapshot: MarketSnapshot, signal: AbortSignal) {
  const charts = await Promise.allSettled(chartSymbols(snapshot).map(symbol =>
    fetchIntraday(symbol, snapshot.trade_date!, { signal, review: true })))
  signal.throwIfAborted()
  for (const chart of charts) {
    if (chart.status === 'fulfilled') snapshot = applyChart(snapshot, chart.value)
  }
  return snapshot
}
