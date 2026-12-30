import { marketMeta } from './market-meta.ts'
import { syncMarketTime } from './market-time.ts'
import type { Anomaly, LimitWave, MarketState, MarketPatch } from '../contract'
import { openApiStream } from '../telemetry.ts'

export type MarketAlert = Anomaly[] | LimitWave
export type Connection = 'connecting' | 'connected' | 'reconnecting'

/** 打开行情流，同时校时并更新交易日历。收到快照后才报告已连接，调用返回的函数断开。 */
export function subscribeMarket(
  snapshot: (data: MarketState) => void,
  update: (data: MarketPatch) => void,
  alerts: (data: MarketAlert) => void,
  connection: (state: Connection) => void,
) {
  const events = openApiStream('/api/events', 'clock', 'calendar', 'snapshot', 'update', 'alerts', 'wave')
  events.addEventListener('clock', (event: MessageEvent<string>) => syncMarketTime(Number(event.data)))
  events.addEventListener('calendar', (event: MessageEvent<string>) => {
    marketMeta.changes = JSON.parse(event.data)
  })
  events.addEventListener('error', () => connection('reconnecting'))
  events.addEventListener('snapshot', (event: MessageEvent<string>) => {
    const data: MarketState = JSON.parse(event.data)
    snapshot(data)
    connection('connected')
  })
  events.addEventListener('update', (event: MessageEvent<string>) => update(JSON.parse(event.data)))
  events.addEventListener('wave', (event: MessageEvent<string>) => alerts(JSON.parse(event.data)))
  events.addEventListener('alerts', (event: MessageEvent<string>) => alerts(JSON.parse(event.data)))
  return () => events.close()
}
