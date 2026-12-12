import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { AlertEngine, anomalyNotice, type Notice, type Rule } from './alert-engine'
import type { Anomaly, MarketSnapshot, Quote } from './contract'
import { SpeechPlayer } from './speech-player'
import { formatMarketTime } from './presentation'
import type { WatchStock } from './stock-catalog'

const key = 'ashboard:alerts:v1'
const defaults = {
  voice: false, speed: 1.25,
  rules: [{ id: 'anomaly-*', kind: 'anomaly', symbol: '*', enabled: true, minutes: 1, threshold: 0 }] as Rule[],
}

function readSettings(): typeof defaults {
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? 'null')
    if (Array.isArray(saved?.rules) && typeof saved.voice === 'boolean' &&
        saved.speed >= .75 && saved.speed <= 2.5 && typeof saved.speed === 'number') {
      saved.rules = saved.rules.flatMap((rule: Rule) => rule.kind === 'move'
        ? [{ ...rule, kind: 'rise' }, { ...rule, id: rule.id + '-fall', kind: 'fall' }]
        : [rule])
      return saved
    }
  } catch {
    return defaults
  }
  return defaults
}

export type Toast = Notice & { id: number; error?: string }

export function useAlerts(snapshot: MarketSnapshot | undefined, connected: boolean, watchlist: WatchStock[]) {
  const [settings, setSettings] = useState(readSettings)
  const { rules, speed, voice } = settings
  const [toasts, setToasts] = useState<Toast[]>([])
  const [sample, setSample] = useState<Anomaly>()
  const sequence = useRef(0)
  const [player] = useState(() => new SpeechPlayer())
  const engine = useRef<AlertEngine | null>(null)
  const prices = useRef<Quote[]>([])

  useEffect(() => () => player.stop(), [player])
  useEffect(() => { localStorage.setItem(key, JSON.stringify(settings)) }, [settings])
  useEffect(() => { player.setSpeed(speed) }, [player, speed])
  useEffect(() => { if (!voice) player.stop() }, [player, voice])

  function notify(notices: Notice[], audible = voice) {
    if (!notices.length) return
    const incoming = notices.map(notice => ({ ...notice, id: ++sequence.current }))
    const interrupted = player.current
    setToasts(items => [...items.filter(item => item.id !== interrupted), ...incoming].slice(-3))
    if (!audible) {
      player.stop()
      return
    }
    const latest = incoming[incoming.length - 1]!
    void player.play(latest.id, latest.speech, speed).then(error => {
      if (error) setToasts(items => items.map(item => item.id === latest.id ? { ...item, error } : item))
    })
  }

  const evaluate = useEffectEvent(() => {
    if (!connected || !snapshot) return
    engine.current ??= new AlertEngine()
    notify(engine.current.evaluate(rules, watchlist, snapshot, prices.current))
  })

  const symbols = connected && snapshot?.phase === 'open'
    ? watchlist.filter(stock => rules.some(rule =>
      rule.enabled && rule.symbol === stock.symbol && rule.kind !== 'anomaly')).map(stock => stock.symbol).join(',')
    : ''
  useEffect(() => {
    prices.current = []
    if (!symbols) return
    const stream = new EventSource('/api/alert-quotes?symbols=' + symbols)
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

  function simulate() {
    const stock = watchlist[0] ?? { symbol: 'sz000001', name: '平安银行' }
    const item: Anomaly = {
      id: 'test-' + Date.now(), symbol: stock.symbol, name: stock.name,
      time: formatMarketTime(new Date().toISOString()), kind: 'stock', direction: 'up',
      label: '快速拉升', value: null, quote: null,
    }
    setSample(item)
    const notice = anomalyNotice(item)
    notify([{ ...notice, text: '测试，' + notice.text }], true)
  }

  useEffect(() => {
    if (!sample) return
    const timer = setTimeout(() => setSample(undefined), 15_000)
    return () => clearTimeout(timer)
  }, [sample])

  return {
    ...settings, toasts, simulate, sample,
    dismiss(id: number) {
      if (player.current === id) player.stop()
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
