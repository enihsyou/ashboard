import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { markAnnounced, readAlertHistory, recordAlerts } from './alert-history'
import { AlertEngine, anomalyNotice, priceSpeed, type Notice, type Rule } from './alert-engine'
import type { Anomaly, MarketSnapshot, Quote } from './contract'
import { openApiStream } from './diagnostics'
import { fetchIntraday } from './intraday'
import { preferences } from './preferences'
import { useEtfs } from './use-etfs'
import { SpeechPlayer } from './speech-player'
import { formatMarketTime } from './presentation'
import type { WatchStock } from './stock-catalog'

const toastLimit = 3

export type Simulation = Pick<Anomaly, 'name' | 'symbol' | 'label' | 'direction' | 'quote'>
export type Toast = Notice & { id: number; error?: string }

function needsHistory(rule: Rule, watchlist: WatchStock[]) {
  return rule.enabled && priceSpeed(rule)
    && watchlist.some(stock => stock.symbol === rule.symbol)
}

export function useAlerts(snapshot: MarketSnapshot | undefined, connected: boolean, watchlist: WatchStock[], hidden: string[]) {
  const [settings, setSettings] = useState(() => preferences.alerts.read(watchlist))
  const { rules, speed, voice } = settings
  const [toasts, setToasts] = useState<Toast[]>([])
  const [alertHistory, setAlertHistory] = useState(readAlertHistory)
  const latestHistory = useRef(alertHistory)
  const [sample, setSample] = useState<Anomaly>()
  const sequence = useRef(0)
  const [player] = useState(() => new SpeechPlayer())
  const engine = useRef<AlertEngine | null>(null)
  const prices = useRef<Quote[]>([])
  const history = useRef(new Map<string, Quote['points']>())
  const loaded = useRef(new Set<Rule>())

  useEffect(() => () => player.dispose(), [player])
  useEffect(() => { preferences.alerts.write(settings) }, [settings])
  useEffect(() => { player.setSpeed(speed) }, [player, speed])
  useEffect(() => { if (!voice) player.stop() }, [player, voice])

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
  const evaluate = useEffectEvent(() => {
    if (!connected || !snapshot) return
    engine.current ??= new AlertEngine()
    const ready = rules.filter(rule => !needsHistory(rule, watchlist) || loaded.current.has(rule))
    notify(engine.current.evaluate(ready, watchlist, snapshot, prices.current, history.current, hidden))
  })

  const day = connected && snapshot?.phase === 'open' ? snapshot.trade_date : undefined
  const symbols = day
    ? watchlist.filter(stock => rules.some(rule =>
      rule.enabled && rule.symbol === stock.symbol && rule.kind !== 'anomaly')).map(stock => stock.symbol).join(',')
    : ''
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
    const active = rules.filter(rule => needsHistory(rule, watchlist))
    loaded.current = new Set(active.filter(rule => loaded.current.has(rule)))
    for (const symbol of new Set(active.map(rule => rule.symbol))) {
      const added = active.filter(rule => rule.symbol === symbol && !loaded.current.has(rule))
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
  }, [day, rules, watchlist])
  useEffect(() => {
    prices.current = []
    if (!symbols) return
    const stream = openApiStream('/api/alert-quotes?symbols=' + symbols, 'message')
    stream.onmessage = event => {
      prices.current = JSON.parse(event.data) as Quote[]
      evaluate()
    }
    return () => stream.close()
  }, [symbols])
  useEffect(() => {
    if (!connected) engine.current = null
    else evaluate()
  }, [snapshot, connected, rules, watchlist])

  function simulate(source: Simulation) {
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
      setSettings(previous => ({ ...previous, ...change }))
    },
  }
}
