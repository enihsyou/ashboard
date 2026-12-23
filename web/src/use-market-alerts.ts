import { useEffect, useEffectEvent, useMemo, useRef, useState } from 'react'
import { AlertEngine, needsHistory, type Notice, type Rule } from './alert-engine'
import { dailyRanges, isBreadthTarget, type DailyRanges } from './breakout'
import { alertSubscriptions, needsDaily } from './alert-subscriptions'
import type { MarketView } from './market-sync'
import type { Anomaly, Quote, PricePoint } from './contract'
import { measureWork } from './performance-sample'
import { readIntradayHistory, saveIntradayHistory } from './intraday-history'
import { stockSeries, subscribeQuotes } from './stock-series'
import type { WatchStock } from './stock-catalog'

export function useMarketAlerts(snapshot: MarketView | undefined, connected: boolean, rules: Rule[],
  watchlist: WatchStock[], hidden: string[], notify: (notices: Notice[]) => void, intradayLimit: () => number,
  alertListenerRef: React.RefObject<((items: Anomaly[]) => void) | undefined>) {
  const plan = useMemo(() => alertSubscriptions(rules, watchlist), [rules, watchlist])
  const engine = useRef<AlertEngine | null>(null)
  const initialized = useRef(new Set<string>())
  const ranges = useRef(new Map<string, DailyRanges | undefined>())
  const loaded = useRef(new Set<Rule>())
  const tradeDate = snapshot?.trade_date
  const savedIntraday = useMemo(() => tradeDate ? readIntradayHistory(tradeDate) : undefined, [tradeDate])
  const [intraday, setIntraday] = useState<{ date: string; items: Anomaly[] }>()
  const day = connected && snapshot?.phase === 'open' ? tradeDate : undefined
  const { symbols } = plan
  const evaluate = useEffectEvent((alerts?: Anomaly[]) => {
    if (!connected || !snapshot) return
    const current = engine.current ??= new AlertEngine()
    const ready = plan.history.size || plan.daily.size ? plan.rules.filter(rule => {
      if (needsHistory(rule) && plan.history.has(rule.symbol) && !loaded.current.has(rule)) return false
      // Wait for the initial daily read before deciding which period wins.
      return !needsDaily(rule) || ranges.current.has(rule.symbol)
    }) : plan.rules
    const prices: Quote[] = []
    const history = new Map<string, PricePoint[]>()
    if (day) for (const symbol of symbols) {
      const entry = stockSeries(day, symbol)
      if (entry.liveQuote) prices.push(entry.liveQuote)
      if (plan.history.has(symbol)) history.set(symbol, entry.officialPoints)
    }
    const items: Anomaly[] = []
    notify(measureWork('报警规则计算', () =>
      current.evaluate(ready, watchlist, snapshot, prices, history, hidden, ranges.current, items, intradayLimit(), alerts)))
    if (day && items.length) {
      items.reverse()
      setIntraday(previous => {
        const byId = new Map(items.map(item => [item.id, item]))
        const existing = previous?.date === day ? previous.items : savedIntraday
        for (const item of existing ?? []) if (!byId.has(item.id)) byId.set(item.id, item)
        const recent = [...byId.values()]
        recent.sort((left, right) => right.time.localeCompare(left.time))
        return { date: day, items: recent }
      })
    }
  })

  useEffect(() => {
    alertListenerRef.current = items => evaluate(items)
    return () => { alertListenerRef.current = undefined }
  }, [alertListenerRef])

  useEffect(() => {
    if (intraday) saveIntradayHistory(intraday.date, intraday.items)
  }, [intraday])

  useEffect(() => {
    initialized.current.clear()
    loaded.current.clear()
    ranges.current.clear()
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
    // MarketSyncEngine supplies index and indicator history.
    for (const symbol of plan.daily) {
      if (ranges.current.get(symbol)) continue
      const series = stockSeries(day, symbol)
      let retry: number
      async function load() {
        const rows = await series.closedCandles().catch(() => undefined)
        if (signal.aborted) return
        // A failed read releases intraday alerts while the missing daily data retries.
        ranges.current.set(symbol, rows && dailyRanges(rows))
        if (!rows) retry = window.setTimeout(load, 30_000)
        evaluate()
      }
      subscriptions.push(() => clearTimeout(retry))
      void load()
    }
    for (const [symbol, group] of plan.history) {
      const series = stockSeries(day, symbol)
      subscriptions.push(series.subscribe('live', () => {}))
      const added = group.filter(rule => !loaded.current.has(rule))
      if (!added.length && initialized.current.has(symbol)) continue
      // Only new rules using minute data wait for history. Existing alerts keep receiving quotes.
      void series.read().then(() => {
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
  const indexes = plan.indexes ? snapshot?.quotes : undefined
  const breadth = plan.rules.some(rule => isBreadthTarget(rule.symbol)) ? snapshot?.breadth : undefined
  const funding = plan.funding ? snapshot?.funding : undefined
  // Keep the latest anomaly page as a baseline even before the first stock is added.
  const anomalies = snapshot?.anomalies
  useEffect(() => {
    if (!connected) engine.current = null
    else evaluate()
  }, [connected, plan, snapshot?.trade_date, snapshot?.phase, indexes, funding, breadth, anomalies])
  const drain = (limit: number) => {
    const notices = engine.current?.drainIntraday(limit)
    if (notices?.length) notify(notices)
  }
  return { items: intraday?.date === tradeDate ? intraday?.items : savedIntraday, drain }
}
