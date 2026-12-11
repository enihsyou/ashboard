import { useEffect, useState } from 'react'
import { StreamFailed } from './data-status'
import { AnomaliesPanel } from './panels/anomalies-panel'
import { BreadthPanel } from './panels/breadth-panel'
import { FundingPanel } from './panels/funding-panel'
import { MarketHeader, type Layout, type Theme } from './panels/market-header'
import { MarketIndexes } from './panels/market-indexes'
import { RankingsPanel } from './panels/rankings-panel'
import { ShanghaiPanel } from './panels/shanghai-panel'
import { TurnoverPanel } from './panels/turnover-panel'
import { useMarketStream } from './use-market-stream'

const themeStorageKey = 'ashboard:theme'
const layoutStorageKey = 'ashboard:layout'

function storedTheme(): Theme {
  const saved = window.localStorage.getItem(themeStorageKey)
  return saved === 'light' || saved === 'dark' ? saved : 'system'
}

export function App() {
  const [theme, setTheme] = useState(storedTheme)
  const [layout, setLayout] = useState<Layout>(() =>
    window.localStorage.getItem(layoutStorageKey) === 'tv' ? 'tv' : 'auto',
  )
  const { snapshot, connection } = useMarketStream()

  useEffect(() => {
    document.documentElement.dataset.theme = theme
    window.localStorage.setItem(themeStorageKey, theme)
  }, [theme])

  useEffect(() => {
    window.localStorage.setItem(layoutStorageKey, layout)
  }, [layout])

  return (
    <main className="dashboard-frame" data-layout={layout}>
      <StreamFailed value={connection === 'reconnecting'}>
        <div className="dashboard">
          <div className="dashboard-grid">
            <div className="header-dock">
              <MarketHeader
                snapshot={snapshot}
                connection={connection}
                theme={theme}
                onThemeChange={setTheme}
                layout={layout}
                onLayoutChange={setLayout}
              />
              <MarketIndexes snapshot={snapshot} />
            </div>
            <ShanghaiPanel
              quote={snapshot?.indexes.find((quote) => quote.symbol === 'sh000001')}
              funding={snapshot?.shanghai_funding}
            />
            <div className="market-analysis">
              <BreadthPanel data={snapshot?.breadth} />
              <FundingPanel data={snapshot?.funding} />
            </div>
            <div className="market-rankings">
              <RankingsPanel data={snapshot?.rankings} />
              <TurnoverPanel turnover={snapshot?.turnover} tradeDate={snapshot?.trade_date} />
            </div>
            <AnomaliesPanel
              data={snapshot?.anomalies.trade_date && snapshot.anomalies.trade_date !== snapshot.trade_date
                ? undefined : snapshot?.anomalies}
              phase={snapshot?.phase}
            />
          </div>
        </div>
      </StreamFailed>
    </main>
  )
}
