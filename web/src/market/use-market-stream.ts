import { useEffect, useRef, useState } from 'react'
import type { MarketState } from '../contract'
import { subscribeMarket, type Connection, type MarketAlert } from './market-stream'
import { MarketSyncEngine, projectMarket, type MarketView } from './market-sync'
import { readSnapshot, saveSnapshot } from './market-cache'
import { finishSecuritySession, receiveSecurityQuotes } from '../securities/security-series'

/** 先用本地快照显示行情，再接入实时流。定期保存最新快照，触发 pagehide 或组件卸载时补写。 */
export function useMarketStream() {
  const [initial] = useState(readSnapshot)
  const [snapshot, setSnapshot] = useState(() => initial && projectMarket(initial))
  const [connection, setConnection] = useState<Connection>('connecting')

  const alertListenerRef = useRef<((items: MarketAlert) => void) | undefined>(undefined)
  const selectCharts = useRef<((symbols?: Set<string>) => void) | undefined>(undefined)

  useEffect(() => {
    if (initial?.trade_date) receiveSecurityQuotes(initial.trade_date, initial.stocks)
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
      setSnapshot(previous => (previous?.trade_date && !next.trade_date && next.breadth.points_state === 'loading' ? previous : next))
      if (!next.trade_date) return
      pending = sync.state
      timer ??= window.setTimeout(flush, 15_000)
    }
    const sync = new MarketSyncEngine(display)
    selectCharts.current = symbols => sync.select(symbols)
    window.addEventListener('pagehide', flush)
    const disconnect = subscribeMarket(
      state => {
        if (state.trade_date) receiveSecurityQuotes(state.trade_date, state.stocks)
        sync.snapshot(state)
      },
      patch => {
        const day = sync.state?.trade_date
        if (day && patch.stocks) receiveSecurityQuotes(day, patch.stocks)
        if (day && sync.state?.phase === 'open' && (patch.phase === 'break' || patch.phase === 'closed')) finishSecuritySession(day)
        sync.update(patch)
      },
      items => alertListenerRef.current?.(items),
      setConnection,
    )

    return () => {
      selectCharts.current = undefined
      disconnect()
      sync.stop()
      window.removeEventListener('pagehide', flush)
      flush()
    }
  }, [initial])

  return { snapshot, connection, selectCharts, alertListenerRef }
}
