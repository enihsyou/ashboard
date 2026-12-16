import { useEffect, useRef, useState } from 'react'
import { markAnnounced, readAlertHistory, recordAlerts } from './alert-history'
import { anomalyNotice, type Notice } from './alert-engine'
import type { Anomaly, MarketSnapshot } from './contract'
import { useMarketAlerts } from './use-market-alerts'
import { preferences } from './preferences'
import { useEtfs } from './use-etfs'
import { SpeechPlayer } from './speech-player'
import { formatMarketTime } from './presentation'
import type { WatchStock } from './stock-catalog'

const toastLimit = 3

export type Simulation = Pick<Anomaly, 'name' | 'symbol' | 'label' | 'direction' | 'quote'>
export type Toast = Notice & { id: number; error?: string }

export function useAlerts(snapshot: MarketSnapshot | undefined, connected: boolean, watchlist: WatchStock[], hidden: string[]) {
  const [settings, setSettings] = useState(() => preferences.alerts.read(watchlist))
  const { rules, speed, voice } = settings
  const [toasts, setToasts] = useState<Toast[]>([])
  const [alertHistory, setAlertHistory] = useState(readAlertHistory)
  const latestHistory = useRef(alertHistory)
  const [sample, setSample] = useState<Anomaly>()
  const sequence = useRef(0)
  const [player] = useState(() => new SpeechPlayer())
  useEffect(() => () => player.dispose(), [player])
  useEffect(() => { preferences.alerts.write(settings) }, [settings])
  useEffect(() => { player.setSpeed(speed) }, [player, speed])
  useEffect(() => {
    if (!voice) return player.stop()
    const unlock = () => player.unlock()
    document.addEventListener('click', unlock, true)
    return () => document.removeEventListener('click', unlock, true)
  }, [player, voice])

  function showToasts(notices: Notice[]) {
    if (!notices.length) return []
    const incoming = notices.map(notice => ({ ...notice, id: ++sequence.current }))
    setToasts(items => [...items, ...incoming].slice(-toastLimit))
    return incoming
  }

  function notify(notices: Notice[], audible = voice) {
    const incoming = showToasts(notices)
    if (!incoming.length) return
    const at = Date.now()
    latestHistory.current = recordAlerts(latestHistory.current, incoming, at)
    setAlertHistory(latestHistory.current)
    if (!audible) return
    if (incoming.some(item => item.anomaly)) player.beginAnomalyBatch()
    for (const notice of incoming) {
      void player.play(notice.id, notice.speech, speed, notice.episode ?? notice.stockSymbol ?? notice.name, {
        anomaly: notice.anomaly, retain: !!notice.episode,
        onStarted() {
          latestHistory.current = markAnnounced(latestHistory.current, at, notice.id)
          setAlertHistory(latestHistory.current)
        },
      }).then(error => {
        if (error) setToasts(items => items.map(item => item.id === notice.id ? { ...item, error } : item))
      })
    }
  }

  const etfs = useEtfs(snapshot, connected, rules, notify)
  useMarketAlerts(snapshot, connected, rules, watchlist, hidden, notify)

  function simulate(source: Simulation) {
    player.unlock()
    const item: Anomaly = {
      ...source, id: 'test-' + (sequence.current + 1), kind: 'stock', value: null,
      time: formatMarketTime(new Date().toISOString()),
    }
    setSample(item)
    const notice = anomalyNotice(item)
    notify([{ ...notice, tag: '测试' }], true)
  }

  useEffect(() => {
    if (!sample) return
    const timer = setTimeout(() => setSample(undefined), 15_000)
    return () => clearTimeout(timer)
  }, [sample])

  return {
    ...settings, etfs, toasts, showToasts, simulate, sample, alertHistory,
    dismiss(id: number) {
      player.dismiss(id)
      setToasts(items => items.filter(item => item.id !== id))
    },
    expire(id: number) {
      setToasts(items => items.filter(item => item.id !== id))
    },
    configure(change: Partial<typeof settings>) {
      if (change.voice) player.unlock()
      setSettings(previous => ({ ...previous, ...change }))
    },
  }
}
