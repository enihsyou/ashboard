import type { MarketSnapshot, MarketUpdate } from './contract'
import { openApiStream } from './diagnostics.ts'
import { fetchJson } from './fetch-json.ts'
import { measureWork } from './performance-sample.ts'

export type Connection = 'connecting' | 'connected' | 'reconnecting'

export function subscribeMarket(
  snapshot: (data: MarketSnapshot) => void,
  update: (data: MarketUpdate) => void,
  connection: (state: Connection) => void,
) {
  const events = openApiStream('/api/events', 'snapshot', 'update')
  const bootstrap = new AbortController()
  let fallbackTime: string | undefined

  // A healthy stream starts with the same summary as GET /api/snapshot.
  // Only ask for it separately if the initial connection fails.
  events.addEventListener('error', () => {
    void fetchJson<MarketSnapshot>('/api/snapshot', bootstrap.signal)
      .then(data => {
        fallbackTime = data.generated_at
        snapshot(data)
      })
      .catch(() => { /* EventSource retries the connection. */ })
  }, { once: true, signal: bootstrap.signal })
  events.addEventListener('error', () => connection('reconnecting'))
  events.addEventListener('snapshot', (event: MessageEvent<string>) => {
    bootstrap.abort()
    const data: MarketSnapshot = measureWork('SSE JSON 解析', () => JSON.parse(event.data))
    if (data.generated_at !== fallbackTime) snapshot(data)
    fallbackTime = undefined
    connection('connected')
  })
  events.addEventListener('update', (event: MessageEvent<string>) => update(measureWork('SSE JSON 解析', () => JSON.parse(event.data))))
  return () => {
    bootstrap.abort()
    events.close()
  }
}
