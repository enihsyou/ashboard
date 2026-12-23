import { useEffect, useMemo, useState } from 'react'
import { AlertBook } from './alert-book'
import { simulationDuration, toastLimit } from './alert-constants'
import { anomalyNotice, type Notice } from './alert-notice'
import { readAlertHistory } from './alert-history'
import { AnnouncementScheduler } from './announcement-scheduler'
import type { Anomaly } from './contract'
import type { MarketView } from './market-sync'
import { marketNow } from './market-time'
import { preferences } from './preferences'
import { formatMarketTime } from './presentation'
import type { WatchStock } from './stock-catalog'
import { subscriptionPlan } from './subscription-plan'
import { useEtfs } from './use-etfs'
import { useMarketAlerts } from './use-market-alerts'

export type Simulation = Pick<Anomaly, 'name' | 'symbol' | 'label' | 'direction'> & { changePct?: number | null }
export type Toast = Notice & { id: number; error?: string }

export function useAlerts(snapshot: MarketView | undefined, connected: boolean, watchlist: WatchStock[], hidden: string[],
  alertListenerRef: React.RefObject<((items: Anomaly[]) => void) | undefined>) {
  const [settings, setSettings] = useState(() => ({ ...preferences.speech.read(), rules: preferences.rules.read() }))
  const { rules, speed, voice } = settings
  const plan = useMemo(() => subscriptionPlan(new AlertBook(rules, watchlist)), [rules, watchlist])
  const [toasts, setToasts] = useState<Toast[]>([])
  const [alertHistory, setAlertHistory] = useState(readAlertHistory)
  const [sample, setSample] = useState<Anomaly>()
  const [scheduler] = useState(() => new AnnouncementScheduler(alertHistory, {
    notices: incoming => setToasts(items => [...items, ...incoming].slice(-toastLimit)),
    history: setAlertHistory,
    failure: (id, error) => setToasts(items => items.map(item => item.id === id ? { ...item, error } : item)),
  }))
  useEffect(() => () => scheduler.dispose(), [scheduler])
  useEffect(() => { preferences.rules.write(rules) }, [rules])
  useEffect(() => {
    preferences.speech.write({ voice, speed })
    scheduler.configure(voice, speed)
  }, [scheduler, voice, speed])
  useEffect(() => {
    if (!voice) return
    const unlock = () => scheduler.unlock()
    document.addEventListener('click', unlock, true)
    return () => document.removeEventListener('click', unlock, true)
  }, [scheduler, voice])

  const etfs = useEtfs(snapshot, connected, plan, notices => scheduler.publish(notices))
  const intradayAnomalies = useMarketAlerts(snapshot, connected, plan, hidden, scheduler, alertListenerRef)

  function simulate(source: Simulation) {
    scheduler.unlock()
    const now = marketNow()
    const item: Anomaly = {
      ...source, id: 'test-' + now, kind: 'stock', value: null,
      time: formatMarketTime(new Date(now).toISOString()),
    }
    setSample(item)
    scheduler.publish([{ ...anomalyNotice(item, source.changePct), tag: '测试' }], { audible: true })
  }

  useEffect(() => {
    if (!sample) return
    const timer = setTimeout(() => setSample(undefined), simulationDuration)
    return () => clearTimeout(timer)
  }, [sample])

  function expire(id: number) { setToasts(items => items.filter(item => item.id !== id)) }

  return {
    ...settings, plan, etfs, toasts, simulate, sample, alertHistory, intradayAnomalies, expire,
    showToasts(notices: Notice[], { audible = voice } = {}) {
      scheduler.publish(notices, { record: false, audible })
    },
    dismiss(id: number) {
      scheduler.dismiss(id)
      expire(id)
    },
    configure(change: Partial<typeof settings>) {
      if (change.voice) scheduler.unlock()
      setSettings(previous => ({ ...previous, ...change }))
    },
  }
}
