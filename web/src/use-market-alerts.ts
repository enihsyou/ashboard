import { useEffect, useEffectEvent, useMemo, useRef } from 'react'
import { AlertEngine, priceSpeed, type Notice, type Rule } from './alert-engine'
import { alertSubscriptions } from './alert-subscriptions'
import type { MarketSnapshot, Quote } from './contract'
import { openApiStream } from './diagnostics'
import { measureWork } from './performance-sample'
import { fetchIntraday } from './intraday'
import type { WatchStock } from './stock-catalog'

export function useMarketAlerts(snapshot: MarketSnapshot | undefined, connected: boolean, rules: Rule[],
  watchlist: WatchStock[], hidden: string[], notify: (notices: Notice[]) => void) {
  const plan = useMemo(() => alertSubscriptions(rules, watchlist), [rules, watchlist])
  const engine = useRef<AlertEngine | null>(null)
  const prices = useRef<Quote[]>([])
  const history = useRef(new Map<string, Quote['points']>())
  const loaded = useRef(new Set<Rule>())

  const evaluate = useEffectEvent(() => {
    if (!connected || !snapshot) return
    const current = engine.current ??= new AlertEngine()
    const ready = plan.history.size ? plan.rules.filter(rule =>
      !priceSpeed(rule) || !plan.history.has(rule.symbol) || loaded.current.has(rule)) : plan.rules
    notify(measureWork('报警规则计算', () =>
      current.evaluate(ready, watchlist, snapshot, prices.current, history.current, hidden)))
  })

  const day = connected && snapshot?.phase === 'open' ? snapshot.trade_date : undefined
  const symbols = day ? plan.symbols : ''
  useEffect(() => {
    history.current.clear()
    loaded.current.clear()
  }, [connected, snapshot?.trade_date])

  useEffect(() => {
    if (!day) {
      // Retain active rules over lunch while their minute history refreshes at reopen.
      history.current.clear()
      return
    }
    const controller = new AbortController()
    const { signal } = controller
    loaded.current = new Set(plan.rules.filter(rule => loaded.current.has(rule)))
    for (const [symbol, group] of plan.history) {
      const added = group.filter(rule => !loaded.current.has(rule))
      if (!added.length && history.current.has(symbol)) continue
      // Only new speed rules wait for history. Existing alerts keep receiving quotes.
      void fetchIntraday(symbol, day, { signal })
        .then(chart => chart.kind === 'price' ? chart.points : [])
        .catch(() => [])
        .then(points => {
          if (signal.aborted) return
          history.current.set(symbol, points)
          for (const rule of added) loaded.current.add(rule)
          evaluate()
        })
    }
    return () => controller.abort()
  }, [day, plan])
  useEffect(() => {
    prices.current = []
    if (!symbols) return
    const stream = openApiStream('/api/stock-quotes/events?symbols=' + symbols, 'message')
    stream.onmessage = event => {
      prices.current = measureWork('SSE JSON 解析', () => JSON.parse(event.data) as Quote[])
      evaluate()
    }
    return () => stream.close()
  }, [symbols, day])
  // Only the feeds used by active rules should wake the engine.
  const indexes = plan.indexes ? snapshot?.indexes : undefined
  const funding = plan.funding ? snapshot?.funding : undefined
  // Keep the latest anomaly page as a baseline even before the first stock is added.
  const anomalies = snapshot?.anomalies
  useEffect(() => {
    if (!connected) engine.current = null
    else evaluate()
  }, [connected, plan, snapshot?.trade_date, snapshot?.phase, indexes, funding, anomalies])
}
