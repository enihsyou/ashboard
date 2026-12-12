import { useEffect, useState } from 'react'
import type { MarketSnapshot } from './contract'
import { mergeMarketUpdate } from './merge-market-update'

type Connection = 'connecting' | 'connected' | 'reconnecting'

export function useMarketStream() {
  const [snapshot, setSnapshot] = useState<MarketSnapshot>()
  const [connection, setConnection] = useState<Connection>('connecting')

  useEffect(() => {
    const request = new AbortController()
    const events = new EventSource('/api/events')
    let streamSnapshot: MarketSnapshot | undefined

    events.addEventListener('snapshot', (event: MessageEvent<string>) => {
      request.abort()
      streamSnapshot = JSON.parse(event.data) as MarketSnapshot
      setSnapshot(streamSnapshot)
      setConnection('connected')
    })
    events.addEventListener('update', (event: MessageEvent<string>) => {
      if (!streamSnapshot) return
      streamSnapshot = mergeMarketUpdate(streamSnapshot, JSON.parse(event.data))
      setSnapshot(streamSnapshot)
    })
    events.onerror = () => setConnection('reconnecting')

    fetch('/api/snapshot', { signal: request.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error(`Snapshot request failed: ${response.status}`)
        const next = await response.json() as MarketSnapshot
        if (!request.signal.aborted) setSnapshot(next)
      })
      .catch(() => {
        if (!request.signal.aborted) setConnection('reconnecting')
      })

    return () => {
      request.abort()
      events.close()
    }
  }, [])

  return { snapshot, connection }
}
