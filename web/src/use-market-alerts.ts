import { useEffect, useEffectEvent, useMemo, useRef, useState } from 'react'
import { AlertEngine } from './alert-engine'
import { AlertSources } from './alert-sources'
import type { AnnouncementScheduler } from './announcement-scheduler'
import type { Anomaly } from './contract'
import { intradayHistory } from './intraday-history'
import type { MarketView } from './market-sync'
import { marketNow } from './market-time'
import { measureWork } from './performance-sample'
import { useEtfs } from './use-etfs'
import type { SubscriptionPlan } from './subscription-plan'

export function useMarketAlerts(snapshot: MarketView | undefined, connected: boolean, plan: SubscriptionPlan,
  hidden: string[], scheduler: AnnouncementScheduler,
  alertListenerRef: React.RefObject<((items: Anomaly[]) => void) | undefined>) {
  const tradeDate = snapshot?.trade_date
  const day = connected && snapshot?.phase === 'open' ? tradeDate : undefined
  const session = useRef<{ engine: AlertEngine; sources: AlertSources } | undefined>(undefined)
  useEffect(() => {
    session.current = connected && tradeDate ? { engine: new AlertEngine(), sources: new AlertSources() } : undefined
  }, [connected, tradeDate])
  const etfs = useEtfs(snapshot, connected, plan, analysis => {
    if (session.current && tradeDate) scheduler.publish(session.current.engine.evaluateEtfs(analysis, tradeDate, marketNow()))
  })
  const saved = useMemo(() => tradeDate ? intradayHistory.read(tradeDate) : undefined, [tradeDate])
  const [intraday, setIntraday] = useState<{ date: string; items: Anomaly[] }>()
  const evaluate = useEffectEvent((alerts?: Anomaly[]) => {
    if (!session.current || !snapshot) return
    const { engine, sources } = session.current
    const inputs = sources.inputs(day, plan)
    const result = measureWork('报警规则计算', () => engine.evaluate(plan.book, snapshot, {
      ...inputs, now: marketNow(), hidden, alerts,
    }))
    scheduler.accept(result)
    const items = result.anomalies
    if (day && items.length) {
      items.reverse()
      setIntraday(previous => {
        const byId = new Map(items.map(item => [item.id, item]))
        const existing = previous?.date === day ? previous.items : saved
        for (const item of existing ?? []) if (!byId.has(item.id)) byId.set(item.id, item)
        const recent = [...byId.values()].sort((left, right) => right.time.localeCompare(left.time))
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
    if (day) return session.current?.sources.observe(day, plan, () => evaluate())
  }, [day, plan])

  // Keep the anomaly page as a baseline even before the first stock is added.
  const indexes = plan.indexes ? snapshot?.quotes : undefined
  const breadth = plan.breadth ? snapshot?.breadth : undefined
  const funding = plan.funding ? snapshot?.funding : undefined
  useEffect(() => {
    if (session.current) evaluate()
    else scheduler.clear()
  }, [connected, tradeDate, plan, scheduler, snapshot?.phase, indexes, funding, breadth, snapshot?.anomalies])
  return { etfs, intradayAnomalies: intraday?.date === tradeDate ? intraday?.items : saved }
}
