import { useEffect, useState } from 'react'
import { AnomaliesPanel } from './panels/anomalies-panel'
import { BreadthPanel } from './panels/breadth-panel'
import { MarketHeader, type Layout, type Theme } from './panels/market-header'
import { MarketIndexes } from './panels/market-indexes'
import { ApacPanel, GlobalsPanel } from './panels/outside-markets'
import { RankingsPanel } from './panels/rankings-panel'
import { TurnoverPanel } from './panels/turnover-panel'
import { useMarketStream } from './use-market-stream'

const themeStorageKey = 'ashboard:theme'
const layoutStorageKey = 'ashboard:layout'
const demo = new URLSearchParams(window.location.search).get('demo') === '1'

function storedTheme(): Theme {
  const saved = window.localStorage.getItem(themeStorageKey)
  return saved === 'light' || saved === 'dark' ? saved : 'system'
}

export function App() {
  const [theme, setTheme] = useState(storedTheme)
  const [layout, setLayout] = useState<Layout>(() =>
    window.localStorage.getItem(layoutStorageKey) === 'tv' ? 'tv' : 'auto',
  )
  const { snapshot, connection } = useMarketStream(demo)
  const boardEvents = snapshot?.anomalies.items.filter((item) => item.kind === 'board') ?? []

  useEffect(() => {
    document.documentElement.dataset.theme = theme
    window.localStorage.setItem(themeStorageKey, theme)
  }, [theme])

  useEffect(() => {
    window.localStorage.setItem(layoutStorageKey, layout)
  }, [layout])

  return (
    <main className="dashboard-frame" data-layout={layout}>
      <div className="dashboard">
        <MarketHeader
          snapshot={snapshot}
          demo={demo}
          connection={connection}
          theme={theme}
          onThemeChange={setTheme}
          layout={layout}
          onLayoutChange={setLayout}
        />
        <MarketIndexes quotes={snapshot?.indexes} boardEvents={boardEvents} />
        <div className="dashboard-grid">
          <BreadthPanel data={snapshot?.breadth} />
          <TurnoverPanel turnover={snapshot?.turnover} funding={snapshot?.funding} />
          <ApacPanel quotes={snapshot?.apac} />
          <GlobalsPanel quotes={snapshot?.globals} />
          <RankingsPanel data={snapshot?.rankings} />
          <AnomaliesPanel data={snapshot?.anomalies} />
        </div>
      </div>
    </main>
  )
}
