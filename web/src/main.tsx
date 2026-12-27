import { createRoot } from 'react-dom/client'
import { fetchJson } from './fetch-json'
import { setMarketMeta } from './market/market-meta'
import type { MarketMeta } from './contract'
import './styles/theme.css'
import './styles/dropdowns.css'
import './styles/layout.css'
import './styles/panels.css'

const root = createRoot(document.getElementById('root')!)
async function start() {
  try {
    setMarketMeta(await fetchJson<MarketMeta>('/api/meta'))
    const { App } = await import('./app')
    root.render(<App />)
  } catch (error) {
    console.error(error)
    root.render(<button onClick={() => void start()}>看板加载失败，点击重试</button>)
  }
}

if (new URLSearchParams(location.search).get('demo') === 'analysis') {
  const { default: AnalysisDemo } = await import('./analysis-demo/AnalysisDemo')
  root.render(<AnalysisDemo />)
} else {
  void start()
}
