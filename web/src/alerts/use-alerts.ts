import { useEffect, useMemo, useState } from 'react'
import { AlertBook } from './alert-book'
import { simulationDuration, toastLimit } from './alert-constants'
import { anomalyNotice, type Notice } from './alert-notice'
import { readAlertHistory } from './alert-history'
import { AnnouncementScheduler } from './announcement-scheduler'
import type { SecurityRef, Anomaly } from '../contract'
import type { MarketAlert } from '../market/market-stream'
import type { MarketView } from '../market/market-sync'
import { marketNow } from '../market/market-time'
import type { Config, MarketAnomalyAlertConfig } from '../config/config-transfer'
import { readConfig, updateConfig } from '../config/preferences'
import { formatMarketTime } from '../presentation'
import { subscriptionPlan } from '../market/subscription-plan'
import { useMarketAlerts } from './use-market-alerts'

export type Simulation = Pick<Anomaly, 'name' | 'symbol' | 'label' | 'direction'> & { changePct?: number | null }
export type Toast = Notice & { id: number; error?: string }

export function useAlerts(
  snapshot: MarketView | undefined,
  connected: boolean,
  watchlist: SecurityRef[],
  hidden: string[],
  marketAnomalies: MarketAnomalyAlertConfig,
  alertListenerRef: React.RefObject<((items: MarketAlert) => void) | undefined>,
) {
  const [settings, setSettings] = useState(() => {
    const { speech, rules } = readConfig()
    return { ...speech, rules }
  })
  const { rules, speed, voice } = settings
  const plan = useMemo(() => subscriptionPlan(new AlertBook(rules, watchlist)), [rules, watchlist])
  const [toasts, setToasts] = useState<Toast[]>([])
  const [alertHistory, setAlertHistory] = useState(readAlertHistory)
  const [sample, setSample] = useState<Anomaly>()
  const [scheduler] = useState(
    () =>
      new AnnouncementScheduler(alertHistory, {
        notices: incoming => setToasts(items => [...items, ...incoming].slice(-toastLimit)),
        history: setAlertHistory,
        failure: (id, error) => setToasts(items => items.map(item => (item.id === id ? { ...item, error } : item))),
      }),
  )
  useEffect(() => () => scheduler.dispose(), [scheduler])
  useEffect(() => {
    scheduler.configure(voice, speed)
  }, [scheduler, voice, speed])
  useEffect(() => {
    if (!voice) return
    const unlock = () => scheduler.unlock()
    document.addEventListener('click', unlock, true)
    return () => document.removeEventListener('click', unlock, true)
  }, [scheduler, voice])

  const { etfs, intradayAnomalies } = useMarketAlerts(snapshot, connected, plan, hidden, marketAnomalies, scheduler, alertListenerRef)

  function simulate(source: Simulation) {
    scheduler.unlock()
    const now = marketNow()
    const item: Anomaly = {
      ...source,
      id: 'test-' + now,
      kind: 'stock',
      value: null,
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

  function expire(id: number) {
    setToasts(items => items.filter(item => item.id !== id))
  }

  return {
    ...settings,
    plan,
    etfs,
    toasts,
    simulate,
    sample,
    alertHistory,
    intradayAnomalies,
    expire,
    showToasts(notices: Notice[], { audible = voice } = {}) {
      scheduler.publish(notices, { record: false, audible })
    },
    dismiss(id: number) {
      scheduler.dismiss(id)
      expire(id)
    },
    configure(change: Partial<typeof settings>, { persist = true } = {}) {
      if (change.voice) scheduler.unlock()
      if (persist) {
        const patch: Partial<Config> = {}
        if ('rules' in change && change.rules) patch.rules = change.rules
        if ('voice' in change || 'speed' in change) {
          patch.speech = { voice: change.voice ?? voice, speed: change.speed ?? speed }
        }
        if (Object.keys(patch).length) updateConfig(patch)
      }
      setSettings(previous => ({ ...previous, ...change }))
    },
  }
}
