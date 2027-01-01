import { exitSimulation, simulationMode } from './simulation/mode'
import { createRoot } from 'react-dom/client'
import { fetchJson } from './fetch-json'
import { copy } from './copy'
import { loadCatalog } from './securities/security-catalog'
import { setMarketMeta } from './market/market-meta'
import type { MarketMeta } from './contract'
import './styles/theme.css'
import './styles/dropdowns.css'
import './styles/layout.css'
import './styles/panels.css'

const root = createRoot(document.getElementById('root')!)

async function prepareMarket() {
  setMarketMeta(await fetchJson<MarketMeta>('/api/meta'))
}

async function prepareSimulation() {
  root.render(
    <div className='empty-state' role='status' style={{ height: '100svh' }}>
      {copy.simulation}
      {copy.loading}…
    </div>,
  )
  const today = Temporal.Now.plainDateISO('Asia/Shanghai')
  const day = today.subtract({ days: Math.max(0, today.dayOfWeek - 5) }).toString()
  const now = Date.parse(day + 'T00:00:00+08:00')
  // 看板模块在导入时读取交易时段，股票名录可以和元数据同时请求。
  const [{ startSimulation }, stocks] = await Promise.all([
    prepareMarket().then(() => import('./simulation/start')),
    loadCatalog('stock', now),
  ])
  startSimulation(root, day, stocks)
}

async function start() {
  try {
    if (simulationMode) return await prepareSimulation()
    await prepareMarket()
    const { App } = await import('./app')
    root.render(<App />)
  } catch (error) {
    console.error(error)
    root.render(
      <>
        <button onClick={() => void start()}>看板加载失败，点击重试</button>
        {simulationMode && <button onClick={exitSimulation}>退出模拟</button>}
      </>,
    )
  }
}

if (new URLSearchParams(location.search).get('demo') === 'analysis') {
  const { default: AnalysisDemo } = await import('./analysis-demo/AnalysisDemo')
  root.render(<AnalysisDemo />)
} else {
  void start()
}
