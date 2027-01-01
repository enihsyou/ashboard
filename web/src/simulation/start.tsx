import { flushSync } from 'react-dom'
import type { Root } from 'react-dom/client'
import { App } from '../app'
import { setTransport } from '../api-transport'
import { clearMarketCache } from '../market/market-cache'
import { marketMeta } from '../market/market-meta'
import { setMarketClock } from '../market/market-time'
import type { SecurityRef } from '../contract'
import { TargetCatalog } from '../alerts/target-catalog'
import { readConfig } from '../config/preferences'
import { loadCatalog } from '../securities/security-catalog'
import { resetSecuritySession } from '../securities/security-series'
import { installSimulation } from './controller'
import { SimulationController } from './session'

/** 先用股票目录和本机配置开盘，其他 ETF 只用于搜索，不阻塞首屏。 */
export function startSimulation(root: Root, day: string, stocks: SecurityRef[]) {
  marketMeta.changes = {}
  const { watchlist, rules } = readConfig()
  const preferred = new TargetCatalog(watchlist, rules)
  const session = new SimulationController(day, [...stocks, ...preferred.etf], restart, new Set(preferred.securities.keys()))
  installSimulation(session)
  mount()
  void loadCatalog('etf')
    .then(rows => session.addEtfs(rows))
    .catch(error => console.warn('模拟市场加载 ETF 名录失败', error))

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
