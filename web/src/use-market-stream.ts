import { useEffect, useState } from 'react'
import type { MarketSnapshot, MarketUpdate } from './contract'
import { openApiStream } from './diagnostics'
import { fetchJson } from './fetch-json'
import { applyChart, chartSymbols, fetchIntraday, type Intraday } from './intraday'
import { readSnapshot, saveSnapshot } from './market-cache'
import { mergeMarketUpdate } from './merge-market-update'

type Connection = 'connecting' | 'connected' | 'reconnecting'

export function useMarketStream(enabled: boolean) {
  const [initial] = useState(() => enabled ? readSnapshot() : undefined)
  const [snapshot, setSnapshot] = useState(initial)
  const [connection, setConnection] = useState<Connection>('connecting')

  useEffect(() => {
    if (!enabled) return
    const request = new AbortController()
    const events = openApiStream('/api/events', 'snapshot', 'update')
    let streamSnapshot = initial
    let bootstrapTime: string | undefined
    const charts = new Map<string, AbortController>()
    const baselines = new Map<string, Intraday>()
    let pending: MarketSnapshot | undefined
    let timer: number | undefined
    function flush() {
      window.clearTimeout(timer)
      timer = undefined
      if (pending) saveSnapshot(pending)
      pending = undefined
    }
    function display(next: MarketSnapshot) {
      // An empty warmup response must not erase a populated browser snapshot.
      setSnapshot((previous) => previous?.trade_date && !next.trade_date && next.breadth.points_state === 'loading'
        ? previous : next)
      if (!next.trade_date) return
      pending = next
      timer ??= window.setTimeout(flush, 15_000)
    }
    function receive(next: MarketSnapshot, update?: MarketUpdate) {
      const day = next.trade_date
      const previous = streamSnapshot
      if (previous?.trade_date !== day) {
        for (const controller of charts.values()) controller.abort()
        baselines.clear()
      }
      const symbols = chartSymbols(next, update)
      // Keep same-day lines visible while their replacement is in flight.
      if (day && previous?.trade_date === day && symbols.length) {
        next = {
          ...next,
          indexes: next.indexes.map(q => symbols.includes(q.symbol)
            ? { ...q, points: previous.indexes.find(old => old.symbol === q.symbol)?.points ?? [] } : q),
          breadth: symbols.includes('breadth') ? { ...next.breadth, points: previous.breadth.points } : next.breadth,
        }
      }
      streamSnapshot = next
      display(next)
      if (!day) return
      for (const symbol of symbols) {
        charts.get(symbol)?.abort()
        const controller = new AbortController()
        charts.set(symbol, controller)
        void fetchIntraday(symbol, day, { signal: controller.signal, previous: baselines.get(symbol) }).then(chart => {
          if (!streamSnapshot || controller.signal.aborted || streamSnapshot.trade_date !== day) return
          baselines.set(symbol, chart)
          streamSnapshot = applyChart(streamSnapshot, chart)
          display(streamSnapshot)
        }).catch(() => {
          // A failed chart read must not interrupt quote updates or erase a previous line.
        })
      }
    }
    window.addEventListener('pagehide', flush)

    events.addEventListener('snapshot', (event: MessageEvent<string>) => {
      request.abort()
      const next: MarketSnapshot = JSON.parse(event.data)
      // HTTP and the first SSE event can deliver the same server snapshot.
      if (next.generated_at !== bootstrapTime) receive(next)
      bootstrapTime = undefined
      setConnection('connected')
    })
    events.addEventListener('update', (event: MessageEvent<string>) => {
      if (!streamSnapshot) return
      const update: MarketUpdate = JSON.parse(event.data)
      receive(mergeMarketUpdate(streamSnapshot, update), update)
    })
    events.onerror = () => setConnection('reconnecting')

    fetchJson<MarketSnapshot>('/api/snapshot', request.signal)
      .then(next => {
        bootstrapTime = next.generated_at
        receive(next)
      })
      .catch(() => {
        if (!request.signal.aborted) setConnection('reconnecting')
      })

    return () => {
      request.abort()
      for (const chart of charts.values()) chart.abort()
      events.close()
      window.removeEventListener('pagehide', flush)
      flush()
    }
  }, [enabled, initial])

  return { snapshot, connection }
}
