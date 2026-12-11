import { useEffect, useState } from 'react'
import type { MarketSnapshot, MarketUpdate } from './contract'
import { mergeMarketUpdate } from './merge-market-update'

type Connection = 'connecting' | 'connected' | 'reconnecting'

export function useMarketStream(demo: boolean) {
  const [snapshot, setSnapshot] = useState<MarketSnapshot>()
  const [connection, setConnection] = useState<Connection>('connecting')

  useEffect(() => {
    const suffix = demo ? '?demo=1' : ''
    const request = new AbortController()
    const events = new EventSource('/api/events' + suffix)
    let receivedStreamSnapshot = false

    events.addEventListener('snapshot', (event: MessageEvent<string>) => {
      const next = JSON.parse(event.data) as MarketSnapshot
      receivedStreamSnapshot = true
      setSnapshot(next)
      setConnection('connected')
    })
    events.addEventListener('update', (event: MessageEvent<string>) => {
      if (!receivedStreamSnapshot) return
      const update = JSON.parse(event.data) as MarketUpdate
      setSnapshot((current) => current && mergeMarketUpdate(current, update))
    })
    events.onerror = () => setConnection('reconnecting')

    fetch('/api/snapshot' + suffix, { signal: request.signal })
      .then(async (response) => {
        if (!response.ok) return
        const next = await response.json() as MarketSnapshot
        if (!request.signal.aborted && !receivedStreamSnapshot) setSnapshot(next)
      })
      .catch(() => {
        if (!request.signal.aborted && !receivedStreamSnapshot) setConnection('reconnecting')
      })

    return () => {
      request.abort()
      events.close()
    }
  }, [demo])

  return { snapshot, connection }
}
