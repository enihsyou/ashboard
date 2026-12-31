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
  function onData(type: string, receive: (data: string) => void) {
    events.addEventListener(type, event => receive((event as MessageEvent<string>).data))
  }
  onData('clock', data => syncMarketTime(Number(data)))
  onData('calendar', data => {
    marketMeta.changes = JSON.parse(data)
  })
  events.addEventListener('error', () => connection('reconnecting'))
  onData('snapshot', data => {
    snapshot(JSON.parse(data))
    connection('connected')
  })
  onData('update', data => update(JSON.parse(data)))
  onData('wave', data => alerts(JSON.parse(data)))
  onData('alerts', data => alerts(JSON.parse(data)))
  return () => events.close()
}
