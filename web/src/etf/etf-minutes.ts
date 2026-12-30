import type { EtfFrame } from '../contract'
import { openApiStream } from '../telemetry.ts'

/** 订阅指定交易日的 ETF 异动。数据不可用或连接出错时回调不带快照，收到最终状态后关闭。 */
export function watchEtfActivity(date: string, receive: (frame?: EtfFrame) => void) {
  const stream = openApiStream('/api/etf-activity/events?trade_date=' + date, 'message', 'final', 'unavailable')
  stream.onmessage = event => receive(JSON.parse(event.data))
  stream.addEventListener('final', event => {
    stream.close()
    receive(JSON.parse((event as MessageEvent).data))
  })
  stream.addEventListener('unavailable', event => {
    if (JSON.parse((event as MessageEvent).data).final) stream.close()
    receive()
  })
  stream.onerror = () => receive()
  return () => stream.close()
}
