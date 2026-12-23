import { useEffect, useRef, useState } from 'react'
import type { Anomaly, MarketState } from './contract'
import { subscribeMarket, type Connection } from './market-stream'
import { MarketSyncEngine, projectMarket, type MarketView } from './market-sync'
import { readSnapshot, saveSnapshot } from './market-cache'
import { finishStockSession, receiveSeriesRevision, receiveStockQuotes } from './stock-series'
import { measureWork } from './performance-sample'

export function useMarketStream(enabled: boolean) {
  const [initial] = useState(() => enabled ? readSnapshot() : undefined)
  const [snapshot, setSnapshot] = useState(() => initial && projectMarket(initial))
  const [connection, setConnection] = useState<Connection>('connecting')

  const alertListenerRef = useRef<((items: Anomaly[]) => void) | undefined>(undefined)
  const selectCharts = useRef<((symbols?: Set<string>) => void) | undefined>(undefined)

  useEffect(() => {
    if (!enabled) return
    if (initial?.trade_date) receiveStockQuotes(initial.trade_date, initial.stocks)
    let pending: MarketState | undefined
    let timer: number | undefined
    function flush() {
      window.clearTimeout(timer)
      timer = undefined
      if (pending) saveSnapshot(pending)
      pending = undefined
    }
    function display(next: MarketView) {
      // An empty warmup response must not erase a populated browser snapshot.
      setSnapshot((previous) => previous?.trade_date && !next.trade_date && next.breadth.points_state === 'loading'
        ? previous : next)
      if (!next.trade_date) return
      pending = sync.state
      timer ??= window.setTimeout(flush, 15_000)
    }
    const sync = new MarketSyncEngine(display)
    selectCharts.current = symbols => sync.select(symbols)
    window.addEventListener('pagehide', flush)
    const disconnect = subscribeMarket(state => {
      if (state.trade_date) receiveStockQuotes(state.trade_date, state.stocks)
      sync.snapshot(state)
    }, patch => {
      const day = sync.state?.trade_date
      if (day && patch.charts) for (const [key, meta] of Object.entries(patch.charts)) {
        if (meta.trade_date === day && meta.rev !== sync.state?.charts[key]?.rev) receiveSeriesRevision(day, key)
      }
      if (day && patch.stocks) receiveStockQuotes(day, patch.stocks)
      if (day && sync.state?.phase === 'open' && (patch.phase === 'break' || patch.phase === 'closed')) finishStockSession(day)
      measureWork('合并行情增量', () => sync.update(patch))
    }, items => alertListenerRef.current?.(items), setConnection)

    return () => {
      selectCharts.current = undefined
      disconnect()
      sync.stop()
      window.removeEventListener('pagehide', flush)
      flush()
    }
  }, [enabled, initial])

  return { snapshot, connection, selectCharts, alertListenerRef }
}
