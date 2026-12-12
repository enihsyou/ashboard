import { useEffect, useState } from 'react'
import type { MarketSnapshot } from './contract'
import { readSnapshot, saveSnapshot } from './market-cache'
import { mergeMarketUpdate } from './merge-market-update'

type Connection = 'connecting' | 'connected' | 'reconnecting'

export function useMarketStream(enabled: boolean) {
  const [snapshot, setSnapshot] = useState(() => enabled ? readSnapshot() : undefined)
  const [connection, setConnection] = useState<Connection>('connecting')

  useEffect(() => {
    if (!enabled) return
    const request = new AbortController()
    const events = new EventSource('/api/events')
    let streamSnapshot: MarketSnapshot | undefined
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
    window.addEventListener('pagehide', flush)

    events.addEventListener('snapshot', (event: MessageEvent<string>) => {
      request.abort()
      streamSnapshot = JSON.parse(event.data) as MarketSnapshot
      display(streamSnapshot)
      setConnection('connected')
    })
    events.addEventListener('update', (event: MessageEvent<string>) => {
      if (!streamSnapshot) return
      streamSnapshot = mergeMarketUpdate(streamSnapshot, JSON.parse(event.data))
      display(streamSnapshot)
    })
    events.onerror = () => setConnection('reconnecting')

    fetch('/api/snapshot', { signal: request.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error(`Snapshot request failed: ${response.status}`)
        const next = await response.json() as MarketSnapshot
        if (!request.signal.aborted) display(next)
      })
      .catch(() => {
        if (!request.signal.aborted) setConnection('reconnecting')
      })

    return () => {
      request.abort()
      events.close()
      window.removeEventListener('pagehide', flush)
      flush()
    }
  }, [enabled])

  return { snapshot, connection }
}
