import { hongKong, mainlandIndexes, overseasIndexes } from './index-catalog.ts'
import type { MarketSnapshot, MarketUpdate, Quote } from './contract'

function withChart(quote: Quote, chart: Quote): Quote {
  return { ...quote, points: chart.points, chart_state: chart.chart_state, chart_feed: chart.chart_feed }
}

// Match the service's index order even when Hong Kong arrives first.
const indexOrder = [...mainlandIndexes, hongKong]

export function mergeMarketUpdate(snapshot: MarketSnapshot, update: MarketUpdate): MarketSnapshot {
  const {
    index_charts, index_quotes, hong_kong,
    breadth_counts, breadth_points, breadth_points_state,
    ...fields
  } = update
  const next = { ...snapshot, ...fields }

  if (update.apac) {
    const quotes = new Map(snapshot.apac.map(q => [q.symbol, q]))
    for (const quote of update.apac) quotes.set(quote.symbol, quote)
    next.apac = overseasIndexes.flatMap(({ symbol }) => quotes.get(symbol) ?? [])
  }

  if (update.stock_quotes) {
    const symbols = new Set([...next.rankings.rising, ...next.rankings.falling, ...next.anomalies.items].map(row => row.symbol))
    next.stock_quotes = {}
    for (const symbol of symbols) {
      const quote = update.stock_quotes[symbol] ?? snapshot.stock_quotes[symbol]
      if (quote) next.stock_quotes[symbol] = quote
    }
  }

  if (index_charts?.length || index_quotes?.length || hong_kong) {
    const indexes = new Map(snapshot.indexes.map((quote) => [quote.symbol, quote]))
    // The server already filtered failures. A coalesced update can skip a chart reset.
    for (const chart of index_charts ?? []) {
      const previous = indexes.get(chart.symbol)
      indexes.set(chart.symbol, previous ? withChart(previous, chart) : chart)
    }
    for (const quote of index_quotes ?? []) {
      const previous = indexes.get(quote.symbol)
      indexes.set(quote.symbol, previous ? withChart(quote, previous) : quote)
    }
    if (hong_kong) indexes.set(hong_kong.symbol, hong_kong)
    next.indexes = []
    for (const { symbol } of indexOrder) {
      const quote = indexes.get(symbol)
      if (quote) next.indexes.push(quote)
      indexes.delete(symbol)
    }
    next.indexes.push(...indexes.values())
  }

  if (breadth_counts || breadth_points || breadth_points_state) {
    next.breadth = { ...snapshot.breadth, ...breadth_counts }
    if (breadth_points) next.breadth.points = breadth_points
    if (breadth_points_state) next.breadth.points_state = breadth_points_state
  }
  return next
}
