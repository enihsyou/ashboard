import { syncMarketTime } from './market-time.ts'
import type { Anomaly, MarketState, MarketPatch } from './contract'
import { openApiStream } from './diagnostics.ts'
import { measureWork } from './performance-sample.ts'

export type Connection = 'connecting' | 'connected' | 'reconnecting'

export function subscribeMarket(
  snapshot: (data: MarketState) => void,
  update: (data: MarketPatch) => void,
  alerts: (data: Anomaly[]) => void,
  connection: (state: Connection) => void,
) {
  const events = openApiStream('/api/events', 'clock', 'snapshot', 'update', 'alerts')
  events.addEventListener('clock', (event: MessageEvent<string>) => syncMarketTime(Number(event.data)))
  events.addEventListener('error', () => connection('reconnecting'))
  events.addEventListener('snapshot', (event: MessageEvent<string>) => {
    const data: MarketState = measureWork('SSE JSON 解析', () => JSON.parse(event.data))
    snapshot(data)
    connection('connected')
  })
  events.addEventListener('update', (event: MessageEvent<string>) => update(measureWork('SSE JSON 解析', () => JSON.parse(event.data))))
  events.addEventListener('alerts', (event: MessageEvent<string>) => alerts(JSON.parse(event.data)))
  return () => events.close()
}
