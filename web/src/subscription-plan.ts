import { ruleSpecs, type AlertBook, type Rule } from './alert-book.ts'
import { capabilities, isSecurityTarget } from './target-catalog.ts'

export function needsDaily(rule: Rule) {
  return ruleSpecs[rule.kind].daily && capabilities(rule.target).supportsDailyBreakout &&
    rule.periods?.some(period => period > 1)
}

export type ViewDemand =
  | { source: 'rankings' | 'anomalies' | 'watchlist'; symbol: string }
  | { source: 'pip'; symbols: string[]; visible: Iterable<string> }

export function subscriptionPlan(book: AlertBook, views: Iterable<ViewDemand> = []) {
  const symbols = new Set<string>()
  const series = new Set<string>()
  const daily = new Set<string>()
  const history = new Map<string, Rule[]>()
  const charts = new Set<string>()
  let indexes = false
  let funding = false
  let breadth = false
  for (const rule of book.active) {
    const { target } = rule
    const { symbol, kind } = target
    const spec = ruleSpecs[rule.kind]
    if (needsDaily(rule)) daily.add(symbol)
    if (isSecurityTarget(target)) {
      symbols.add(symbol)
      if (!spec.history) continue
      series.add(symbol)
      const group = history.get(symbol) ?? []
      group.push(rule)
      history.set(symbol, group)
    } else {
      if (kind === 'funding') funding = true
      else if (kind === 'breadth') breadth = true
      else indexes = true
      if (spec.history) charts.add(kind === 'breadth' ? kind : symbol)
    }
  }
  // Rankings and anomalies already receive public quotes. Only visible charts need minute history.
  for (const view of views) {
    if (view.source === 'pip') {
      for (const symbol of view.symbols) symbols.add(symbol)
      for (const symbol of view.visible) series.add(symbol)
    } else {
      series.add(view.symbol)
      if (view.source === 'watchlist') symbols.add(view.symbol)
    }
  }
  const etfSymbols = book.volumes.map(rule => rule.target.symbol).sort().join(',')
  return { book, symbols: [...symbols].sort(), history, daily, series, indexes, funding, breadth, charts, etfSymbols }
}

export type SubscriptionPlan = ReturnType<typeof subscriptionPlan>
