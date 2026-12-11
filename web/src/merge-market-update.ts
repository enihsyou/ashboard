import type { MarketSnapshot, MarketUpdate, Quote } from './contract'

function mergeIndexes(
  current: Quote[],
  { index_quotes, index_charts, hong_kong }: MarketUpdate,
): Quote[] {
  if (!index_quotes?.length && !index_charts?.length && !hong_kong) return current

  const bySymbol = new Map(current.map((quote) => [quote.symbol, quote]))
  for (const quote of index_quotes ?? []) {
    bySymbol.set(quote.symbol, {
      ...quote,
      points: bySymbol.get(quote.symbol)?.points ?? quote.points,
    })
  }
  for (const chart of index_charts ?? []) {
    const quote = bySymbol.get(chart.symbol)
    bySymbol.set(chart.symbol, quote ? { ...quote, points: chart.points } : chart)
  }
  if (hong_kong) bySymbol.set(hong_kong.symbol, hong_kong)
  return [...bySymbol.values()]
}

export function mergeMarketUpdate(snapshot: MarketSnapshot, update: MarketUpdate): MarketSnapshot {
  const { breadth_counts, breadth_points, breadth_distribution } = update
  const breadth = breadth_counts || breadth_points || breadth_distribution
    ? {
      ...snapshot.breadth,
      ...breadth_counts,
      points: breadth_points ?? snapshot.breadth.points,
      bins: breadth_distribution?.bins ?? snapshot.breadth.bins,
      distribution_feed: breadth_distribution?.feed ?? snapshot.breadth.distribution_feed,
    }
    : snapshot.breadth

  return {
    ...snapshot,
    generated_at: update.generated_at ?? snapshot.generated_at,
    trade_date: update.trade_date === undefined ? snapshot.trade_date : update.trade_date,
    phase: update.phase ?? snapshot.phase,
    indexes: mergeIndexes(snapshot.indexes, update),
    apac: update.apac ?? snapshot.apac,
    globals: update.globals ?? snapshot.globals,
    breadth,
    turnover: update.turnover ?? snapshot.turnover,
    funding: update.funding ?? snapshot.funding,
    rankings: update.rankings ?? snapshot.rankings,
    anomalies: update.anomalies ?? snapshot.anomalies,
    anomaly_charts: update.anomaly_charts ?? snapshot.anomaly_charts,
  }
}
