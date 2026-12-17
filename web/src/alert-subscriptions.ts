import { priceSpeed, type Rule } from './alert-engine.ts'
import type { WatchStock } from './stock-catalog'

export function alertSubscriptions(rules: Rule[], watchlist: WatchStock[]) {
  const watched = new Set(watchlist.map(stock => stock.symbol))
  const symbols = new Set<string>()
  const history = new Map<string, Rule[]>()
  let indexes = false
  let funding = false
  // Disabled anomaly rules override the watchlist's default opt-in.
  const active = rules.filter(rule => rule.kind === 'anomaly' || rule.enabled)
  for (const rule of active) {
    if (rule.kind === 'anomaly') continue
    if (rule.kind === 'flow') funding = true
    else if (!rule.etfName && !watched.has(rule.symbol)) indexes = true
    else {
      symbols.add(rule.symbol)
      if (!priceSpeed(rule)) continue
      const group = history.get(rule.symbol) ?? []
      group.push(rule)
      history.set(rule.symbol, group)
    }
  }
  return { rules: active, symbols: [...symbols].sort(), history, indexes, funding }
}
