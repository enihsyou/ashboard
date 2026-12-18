import type { BreadthIntraday, MarketSnapshot, MarketUpdate, PriceIntraday, TurnoverIntraday } from './contract'
import { fetchJson } from './fetch-json.ts'
import { mainlandIndexes } from './index-catalog.ts'

export type Intraday = PriceIntraday | BreadthIntraday | TurnoverIntraday

export async function fetchIntraday(symbol: string, day: string, {
  signal, review, previous, source = '大盘',
}: { signal?: AbortSignal, review?: boolean, source?: '大盘' | '个股' | '昨日成交额', previous?: Intraday } = {}): Promise<Intraday> {
  const base = !review && previous?.symbol === symbol && previous.trade_date === day ? previous : undefined
  const query = review ? '&review=true' : base?.cursor ? `&cursor=${encodeURIComponent(base.cursor)}` : ''
  const endpoint = symbol === 'turnover' ? '/api/turnover' : '/api/intraday/' + symbol
  const chart = await fetchJson<Intraday>(`${endpoint}?date=${day}${query}`, signal,
    `${review ? '复盘' : source} · ${symbol}`)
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
  if (chart.kind === 'turnover' && base.kind === 'turnover') {
    return { ...chart, replace_from: null, points: base.points.slice(0, offset).concat(chart.points) }
  }
  throw new Error('Unexpected intraday kind')
}

export function chartSymbols(snapshot: MarketSnapshot, update?: MarketUpdate) {
  const indexes = update ? update.index_charts ?? [] : snapshot.indexes
  const symbols = indexes.filter(q => q.chart_state === 'ready'
    && mainlandIndexes.some(index => index.symbol === q.symbol)).map(q => q.symbol)
  if (update ? update.breadth_points != null : snapshot.breadth.points_state === 'ready') symbols.push('breadth')
  const turnover = update ? update.turnover : snapshot.turnover
  if (turnover && !['loading', 'unavailable'].includes(turnover.feed.status)) symbols.push('turnover')
  return symbols
}

// Change chart demand without reconnecting the feed or resetting alert baselines.
export function createChartLoader(display: (chart: Intraday) => void) {
  const requests = new Map<string, AbortController>()
  const baselines = new Map<string, Intraday>()
  let allowed: Set<string> | undefined

  function refresh(day: string, symbols: string[]) {
    for (const symbol of symbols) {
      if (allowed && !allowed.has(symbol)) continue
      requests.get(symbol)?.abort()
      const controller = new AbortController()
      requests.set(symbol, controller)
      void fetchIntraday(symbol, day, { signal: controller.signal, previous: baselines.get(symbol) }).then(chart => {
        if (controller.signal.aborted) return
        baselines.set(symbol, chart)
        display(chart)
      }).catch(() => {
        // Keep the last successful line until the next update.
      })
    }
  }

  return {
    refresh,
    select(symbols?: Set<string>, snapshot?: MarketSnapshot) {
      const previous = allowed
      allowed = symbols
      for (const [symbol, controller] of requests) {
        if (allowed && !allowed.has(symbol)) controller.abort()
      }
      if (previous && snapshot?.trade_date) {
        refresh(snapshot.trade_date, chartSymbols(snapshot).filter(symbol => !previous.has(symbol)))
      }
    },
    reset() {
      for (const controller of requests.values()) controller.abort()
      requests.clear()
      baselines.clear()
    },
  }
}

export function applyChart(snapshot: MarketSnapshot, chart: Intraday): MarketSnapshot {
  if (chart.trade_date !== snapshot.trade_date) return snapshot
  if (chart.kind === 'turnover') {
    return { ...snapshot, turnover: { ...snapshot.turnover, points: chart.points } }
  }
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
