import { isBreadthTarget, isMarketIndicator } from './breakout.ts'
import { needsHistory, type Rule } from './alert-engine.ts'
import { isEtfSymbol, type WatchStock } from './stock-catalog.ts'

export function rulesAfterRemoval(rules: Rule[], target: WatchStock, deleteRules: boolean) {
  if (deleteRules) return rules.filter(rule => rule.symbol !== target.symbol)
  if (isEtfSymbol(target.symbol)) return rules
  // Keep the name with detached rules so alerts and their editor survive a reload.
  return rules.map(rule => rule.symbol === target.symbol ? { ...rule, stockName: target.name } : rule)
}

export function rulesAfterWatchlistReplace(
  rules: Rule[],
  previousWatchlist: WatchStock[],
  nextWatchlist: WatchStock[],
) {
  const kept = new Set(nextWatchlist.map(stock => stock.symbol))
  let next = rules
  for (const stock of previousWatchlist) {
    if (!kept.has(stock.symbol)) next = rulesAfterRemoval(next, stock, false)
  }
  return next
}

export function needsDaily(rule: Rule) {
  return !isMarketIndicator(rule.symbol) && rule.symbol !== 'breadth' && rule.periods?.some(period => period > 1)
}

export function alertSubscriptions(rules: Rule[], watchlist: WatchStock[]) {
  const watched = new Set(watchlist.map(stock => stock.symbol))
  const symbols = new Set<string>()
  const daily = new Set<string>()
  const history = new Map<string, Rule[]>()
  let indexes = false
  let funding = false
  // Disabled anomaly rules override the watchlist's default opt-in.
  const active = rules.filter(rule => rule.kind === 'anomaly' || rule.enabled)
  for (const rule of active) {
    if (rule.kind === 'anomaly') continue
    if (needsDaily(rule)) daily.add(rule.symbol)
    if (isBreadthTarget(rule.symbol)) continue
    if (rule.symbol === 'funding') funding = true
    else if (!rule.stockName && !rule.etfName && !watched.has(rule.symbol)) indexes = true
    else {
      symbols.add(rule.symbol)
      if (!needsHistory(rule)) continue
      const group = history.get(rule.symbol) ?? []
      group.push(rule)
      history.set(rule.symbol, group)
    }
  }
  return { rules: active, symbols: [...symbols].sort(), history, daily, indexes, funding }
}
