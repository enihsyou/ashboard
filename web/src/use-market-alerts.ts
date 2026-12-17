import { useEffect, useEffectEvent, useMemo, useRef } from 'react'
import { AlertEngine, needsHistory, type Notice, type Rule } from './alert-engine'
import { alertSubscriptions } from './alert-subscriptions'
import type { MarketSnapshot, Quote } from './contract'
import { measureWork } from './performance-sample'
import { stockSeries, subscribeQuotes } from './stock-series'
import type { WatchStock } from './stock-catalog'

export function useMarketAlerts(snapshot: MarketSnapshot | undefined, connected: boolean, rules: Rule[],
  watchlist: WatchStock[], hidden: string[], notify: (notices: Notice[]) => void) {
  const plan = useMemo(() => alertSubscriptions(rules, watchlist), [rules, watchlist])
  const engine = useRef<AlertEngine | null>(null)
  const initialized = useRef(new Set<string>())
  const loaded = useRef(new Set<Rule>())

  const day = connected && snapshot?.phase === 'open' ? snapshot.trade_date : undefined
  const { symbols } = plan
  const evaluate = useEffectEvent(() => {
    if (!connected || !snapshot) return
    const current = engine.current ??= new AlertEngine()
    const ready = plan.history.size ? plan.rules.filter(rule =>
      !needsHistory(rule) || !plan.history.has(rule.symbol) || loaded.current.has(rule)) : plan.rules
    const prices: Quote[] = []
    const history = new Map<string, Quote['points']>()
    if (day) for (const symbol of symbols) {
      const entry = stockSeries(day, symbol)
      if (entry.liveQuote) prices.push(entry.liveQuote)
      if (plan.history.has(symbol)) history.set(symbol, entry.officialPoints)
    }
    notify(measureWork('报警规则计算', () =>
      current.evaluate(ready, watchlist, snapshot, prices, history, hidden)))
  })

  useEffect(() => {
    initialized.current.clear()
    loaded.current.clear()
  }, [connected, snapshot?.trade_date])

  useEffect(() => {
    if (!day) {
      // Retain active rules over lunch while their minute history refreshes at reopen.
      initialized.current.clear()
      return
    }
    const controller = new AbortController()
    const subscriptions: (() => void)[] = []
    const { signal } = controller
    loaded.current = new Set(plan.rules.filter(rule => loaded.current.has(rule)))
    for (const [symbol, group] of plan.history) {
      const series = stockSeries(day, symbol)
      subscriptions.push(series.subscribe('live', () => {}))
      const added = group.filter(rule => !loaded.current.has(rule))
      if (!added.length && initialized.current.has(symbol)) continue
      // Only new rules using minute data wait for history. Existing alerts keep receiving quotes.
      void series.read()
        .then(() => {
          if (signal.aborted) return
          initialized.current.add(symbol)
          for (const rule of added) loaded.current.add(rule)
          evaluate()
        })
    }
    return () => {
      controller.abort()
      for (const unsubscribe of subscriptions) unsubscribe()
    }
  }, [day, plan])
  useEffect(() => {
    if (day && symbols.length) return subscribeQuotes(day, symbols, () => evaluate())
  }, [symbols, day])
  // Only the feeds used by active rules should wake the engine.
  const indexes = plan.indexes ? snapshot?.indexes : undefined
  const breadth = plan.rules.some(rule => rule.symbol === 'up' || rule.symbol === 'down') ? snapshot?.breadth : undefined
  const funding = plan.funding ? snapshot?.funding : undefined
  // Keep the latest anomaly page as a baseline even before the first stock is added.
  const anomalies = snapshot?.anomalies
  useEffect(() => {
    if (!connected) engine.current = null
    else evaluate()
  }, [connected, plan, snapshot?.trade_date, snapshot?.phase, indexes, funding, breadth, anomalies])
}
