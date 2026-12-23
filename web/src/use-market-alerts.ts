import { useEffect, useEffectEvent, useMemo, useRef, useState } from 'react'
import { AlertEngine } from './alert-engine'
import type { AnnouncementScheduler } from './announcement-scheduler'
import { marketNow } from './market-time'
import { ruleSpecs, type Rule } from './alert-book'
import { dailyRetryDelay } from './alert-constants'
import { dailyRanges, type DailyRanges } from './breakout'
import { needsDaily, type SubscriptionPlan } from './subscription-plan'
import type { MarketView } from './market-sync'
import type { Anomaly, Quote, PricePoint } from './contract'
import { measureWork } from './performance-sample'
import { intradayHistory } from './intraday-history'
import { stockSeries, subscribeQuotes } from './stock-series'

export function useMarketAlerts(snapshot: MarketView | undefined, connected: boolean, plan: SubscriptionPlan,
  hidden: string[], scheduler: AnnouncementScheduler,
  alertListenerRef: React.RefObject<((items: Anomaly[]) => void) | undefined>) {
  const { book } = plan
  const engine = useRef<AlertEngine | null>(null)
  const initialized = useRef(new Set<string>())
  const ranges = useRef(new Map<string, DailyRanges | undefined>())
  const loaded = useRef(new Set<Rule>())
  const tradeDate = snapshot?.trade_date
  const savedIntraday = useMemo(() => tradeDate ? intradayHistory.read(tradeDate) : undefined, [tradeDate])
  const [intraday, setIntraday] = useState<{ date: string; items: Anomaly[] }>()
  const day = connected && snapshot?.phase === 'open' ? tradeDate : undefined
  const { symbols } = plan
  const evaluate = useEffectEvent((alerts?: Anomaly[]) => {
    if (!connected || !snapshot) return
    const current = engine.current ??= new AlertEngine()
    const ready = plan.history.size || plan.daily.size ? book.active.filter(rule => {
      if (ruleSpecs[rule.kind].history && plan.history.has(rule.target.symbol) && !loaded.current.has(rule)) return false
      // Wait for the initial daily read before deciding which period wins.
      return !needsDaily(rule) || ranges.current.has(rule.target.symbol)
    }) : book.active
    const prices: Quote[] = []
    const history = new Map<string, PricePoint[]>()
    if (day) for (const symbol of symbols) {
      const entry = stockSeries(day, symbol)
      if (entry.liveQuote) prices.push(entry.liveQuote)
      if (plan.history.has(symbol)) history.set(symbol, entry.officialPoints)
    }
    const result = measureWork('报警规则计算', () => current.evaluate(book, snapshot, {
      now: marketNow(), quotes: prices, history, hidden, daily: ranges.current, alerts, rules: ready,
    }))
    scheduler.accept(result)
    const items = result.anomalies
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
    if (intraday) intradayHistory.write(intraday.date, intraday.items)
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
    loaded.current = new Set(book.active.filter(rule => loaded.current.has(rule)))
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
        if (!rows) retry = window.setTimeout(load, dailyRetryDelay)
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
  }, [day, plan, book])
  useEffect(() => {
    if (day && symbols.length) return subscribeQuotes(day, symbols, () => evaluate())
  }, [symbols, day])
  // Only the feeds used by active rules should wake the engine.
  const indexes = plan.indexes ? snapshot?.quotes : undefined
  const breadth = plan.breadth ? snapshot?.breadth : undefined
  const funding = plan.funding ? snapshot?.funding : undefined
  // Keep the latest anomaly page as a baseline even before the first stock is added.
  const anomalies = snapshot?.anomalies
  useEffect(() => {
    if (!connected) {
      engine.current = null
      scheduler.clear()
    } else evaluate()
  }, [connected, plan, scheduler, snapshot?.trade_date, snapshot?.phase, indexes, funding, breadth, anomalies])
  return intraday?.date === tradeDate ? intraday?.items : savedIntraday
}
