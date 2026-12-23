import { marketNow } from './market-time.ts'
import { useEffect, useEffectEvent, useMemo, useRef, useState } from 'react'
import { setSpeechStatus, readAlertHistory, recordAlerts } from './alert-history'
import { anomalyNotice, noticeSpeechKey, type Notice } from './alert-engine'
import type { MarketView } from './market-sync'
import type { Anomaly } from './contract'
import { useMarketAlerts } from './use-market-alerts'
import { preferences } from './preferences'
import { useEtfs } from './use-etfs'
import { SpeechPlayer } from './speech-player'
import { formatMarketTime } from './presentation'
import type { WatchStock } from './stock-catalog'

const toastLimit = 3

export type Simulation = Pick<Anomaly, 'name' | 'symbol' | 'label' | 'direction'> & { changePct?: number | null }
export type Toast = Notice & { id: number; error?: string }

export function useAlerts(snapshot: MarketView | undefined, connected: boolean, watchlist: WatchStock[], hidden: string[],
  alertListenerRef: React.RefObject<((items: Anomaly[]) => void) | undefined>) {
  const [settings, setSettings] = useState(() => ({ ...preferences.speech.read(), rules: preferences.rules.read() }))
  const { rules, speed, voice } = settings
  const etfSymbols = useMemo(() => new Set([
    ...watchlist.filter(item => item.kind === 'etf').map(item => item.symbol),
    ...rules.filter(rule => rule.etfName || rule.kind === 'etf').map(rule => rule.symbol),
  ]), [watchlist, rules])
  const [toasts, setToasts] = useState<Toast[]>([])
  const [alertHistory, setAlertHistory] = useState(readAlertHistory)
  const latestHistory = useRef(alertHistory)
  const [sample, setSample] = useState<Anomaly>()
  const sequence = useRef(0)
  const [player] = useState(() => new SpeechPlayer())
  useEffect(() => () => player.dispose(), [player])
  useEffect(() => { preferences.rules.write(rules) }, [rules])
  useEffect(() => { preferences.speech.write({ voice, speed }) }, [voice, speed])
  useEffect(() => { player.setSpeed(speed) }, [player, speed])
  useEffect(() => {
    if (!voice) return player.stop()
    const unlock = () => player.unlock()
    document.addEventListener('click', unlock, true)
    return () => document.removeEventListener('click', unlock, true)
  }, [player, voice])

  function showToasts(notices: Notice[], { record = false, audible = voice } = {}) {
    if (!notices.length) return
    const incoming = notices.map(notice => ({ ...notice, id: ++sequence.current }))
    setToasts(items => [...items, ...incoming].slice(-toastLimit))
    const at = marketNow()
    if (record) {
      latestHistory.current = recordAlerts(latestHistory.current, incoming, at,
        notice => !audible ? '语音已关闭' : notice.quiet, etfSymbols)
      setAlertHistory(latestHistory.current)
    }
    if (!audible) return
    if (incoming.some(item => item.anomaly)) player.beginAnomalyBatch()
    for (const notice of incoming) {
      if (notice.quiet) continue
      const key = record ? noticeSpeechKey(notice) : `toast-${notice.id}`
      void player.play(notice.id, notice.speech, speed, key, {
        anomaly: notice.anomaly, retain: !record || !!notice.episode,
        onStatus(status) {
          if (!record) return
          latestHistory.current = setSpeechStatus(latestHistory.current, at, notice.id, status)
          setAlertHistory(latestHistory.current)
        },
      }).then(error => {
        if (error) setToasts(items => items.map(item => item.id === notice.id ? { ...item, error } : item))
      })
    }
  }

  function notify(notices: Notice[], audible = voice) {
    showToasts(notices, { record: true, audible })
  }

  const etfs = useEtfs(snapshot, connected, rules, notify)
  const intradayLimit = () => !voice ? Infinity : player.intradayReady ? 1 : 0
  const { items: intradayAnomalies, drain } = useMarketAlerts(snapshot, connected, rules, watchlist, hidden, notify, intradayLimit, alertListenerRef)
  const drainIntraday = useEffectEvent(() => drain(intradayLimit()))
  useEffect(() => {
    player.setOnSlot(() => drainIntraday())
    return () => player.setOnSlot(undefined)
  }, [player])
  useEffect(() => {
    if (!voice) drainIntraday()
  }, [voice])

  function simulate(source: Simulation) {
    player.unlock()
    const item: Anomaly = {
      ...source, id: 'test-' + (sequence.current + 1), kind: 'stock', value: null,
      time: formatMarketTime(new Date(marketNow()).toISOString()),
    }
    setSample(item)
    const notice = anomalyNotice(item, source.changePct)
    notify([{ ...notice, tag: '测试' }], true)
  }

  useEffect(() => {
    if (!sample) return
    const timer = setTimeout(() => setSample(undefined), 15_000)
    return () => clearTimeout(timer)
  }, [sample])

  return {
    ...settings, etfs, toasts, showToasts, simulate, sample, alertHistory, intradayAnomalies,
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
