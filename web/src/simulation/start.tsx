import { flushSync } from 'react-dom'
import type { Root } from 'react-dom/client'
import { App } from '../app'
import { setTransport } from '../api-transport'
import { clearMarketCache } from '../market/market-cache'
import { marketMeta } from '../market/market-meta'
import { setMarketClock } from '../market/market-time'
import { loadCatalog } from '../securities/security-catalog'
import { resetSecuritySession } from '../securities/security-series'
import { installSimulation } from './controller'
import { previousWeekday } from './prices'
import { SimulationController } from './session'

/** 元数据已就绪后再加载模拟市场。休市日也提供完整的常规交易时段。 */
export async function startSimulation(root: Root) {
  const today = Temporal.Now.plainDateISO('Asia/Shanghai')
  const day = (today.dayOfWeek > 5 ? previousWeekday(today) : today).toString()
  const now = Date.parse(day + 'T00:00:00+08:00')
  const [stocks, etfs] = await Promise.all([loadCatalog('stock', now), loadCatalog('etf', now)])
  marketMeta.changes = {}
  const session = new SimulationController(day, [...stocks, ...etfs], restart)
  installSimulation(session)
  mount()

  function mount() {
    setTransport(session.transport)
    setMarketClock(session)
    root.render(<App />)
  }

  function restart() {
    // 卸载会补写快照，必须在清理本次运行记录之前完成。
    flushSync(() => root.render(null))
    resetSecuritySession()
    clearMarketCache()
    mount()
  }
}
