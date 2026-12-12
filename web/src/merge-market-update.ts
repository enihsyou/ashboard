import { hongKong, mainlandIndexes } from './index-catalog.ts'
import type { MarketSnapshot, MarketUpdate, Quote } from './contract'

// SSE sends only set fields. Direct replacements have the snapshot's nullability.
type Update = Partial<MarketUpdate & Pick<MarketSnapshot, keyof MarketSnapshot & keyof MarketUpdate>>

function withChart(quote: Quote, chart: Quote): Quote {
  return { ...quote, points: chart.points, chart_state: chart.chart_state, chart_feed: chart.chart_feed }
}

// Match the service's index order even when Hong Kong arrives first.
const indexOrder = [...mainlandIndexes, hongKong]

export function mergeMarketUpdate(snapshot: MarketSnapshot, update: Update): MarketSnapshot {
  const {
    index_charts, index_quotes, hong_kong,
    breadth_counts, breadth_points, breadth_points_state, breadth_distribution,
    ...fields
  } = update
  const next = { ...snapshot, ...fields }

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

  if (breadth_counts || breadth_points || breadth_points_state || breadth_distribution) {
    next.breadth = { ...snapshot.breadth, ...breadth_counts }
    if (breadth_points) next.breadth.points = breadth_points
    if (breadth_points_state) next.breadth.points_state = breadth_points_state
    if (breadth_distribution) {
      next.breadth.bins = breadth_distribution.bins
      next.breadth.distribution_feed = breadth_distribution.feed
    }
  }
  return next
}
