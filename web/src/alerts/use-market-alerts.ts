import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { AlertEngine } from './alert-engine'
import { AlertSources } from './alert-sources'
import type { AnnouncementScheduler } from './announcement-scheduler'
import type { MarketAnomalyAlertConfig } from '../config/config-transfer'
import type { Anomaly } from '../contract'
import { compactIntradayAnomalies, recordIntradayAnomalies } from '../market/intraday-history'
import type { MarketAlert } from '../market/market-stream'
import type { MarketView } from '../market/market-sync'
import { marketNow } from '../market/market-time'
import { useEtfs } from '../etf/use-etfs'
import type { SubscriptionPlan } from '../market/subscription-plan'

export function useMarketAlerts(snapshot: MarketView | undefined, connected: boolean, plan: SubscriptionPlan,
  hidden: string[], marketAnomalies: MarketAnomalyAlertConfig, scheduler: AnnouncementScheduler,
  alertListenerRef: React.RefObject<((items: MarketAlert) => void) | undefined>) {
  const tradeDate = snapshot?.trade_date
  const day = connected && snapshot?.phase === 'open' ? tradeDate : undefined
  const session = useRef<{ engine: AlertEngine; sources: AlertSources } | undefined>(undefined)
  useEffect(() => {
    session.current = connected && tradeDate ? { engine: new AlertEngine(), sources: new AlertSources() } : undefined
  }, [connected, tradeDate])
  const etfs = useEtfs(snapshot, connected ? 'live' : 'offline', analysis => {
    if (!session.current || !tradeDate) return
    const notices = session.current.engine.evaluateEtfs(analysis, tradeDate, marketNow())
    scheduler.publish(notices, marketAnomalies.etfVoice ? undefined : { audible: false })
  })
  const [intraday, setIntraday] = useState<{ date: string; items: Anomaly[] }>()
  const evaluate = useEffectEvent((alerts?: MarketAlert) => {
    if (!session.current || !snapshot) return
    const { engine, sources } = session.current
    if (alerts && !Array.isArray(alerts)) {
      if (!day) return
      const notice = engine.evaluateWave(alerts, day, marketNow())
      if (notice) {
        const voice = alerts.label === '炸板潮' ? marketAnomalies.upperBreakVoice : marketAnomalies.lowerBreakVoice
        scheduler.publish([notice], voice ? undefined : { audible: false })
      }
      return
    }
    const inputs = sources.inputs(day, plan)
    const result = engine.evaluate(plan.book, snapshot, {
      ...inputs, now: marketNow(), hidden, alerts, marketAnomalies,
    })
    scheduler.accept(result)
    const items = result.anomalies
    if (day && items.length) {
      recordIntradayAnomalies(day, items)
      setIntraday(previous => {
        const existing = previous?.date === day ? previous.items : []
        const recent = compactIntradayAnomalies([...existing, ...items])
        if (previous?.date === day && recent.length === existing.length &&
            recent.every((item, index) => item.id === existing[index]!.id)) return previous
        return { date: day, items: recent }
      })
    }
  })
  useEffect(() => {
    alertListenerRef.current = items => evaluate(items)
    return () => { alertListenerRef.current = undefined }
  }, [alertListenerRef])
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
  return { etfs, intradayAnomalies: intraday && intraday.date === tradeDate ? intraday.items : undefined }
}
