import { StockCharts } from './StockChart'
import { useEffect, useLayoutEffect, useState } from 'react'
import { Review } from './Review'
import { Panel } from './panels/shared'
import { copy } from './copy'
import type { MarketSnapshot } from './contract'
import { AlertDialog } from './AlertDialog'
import { AlertStack } from './AlertStack'
import { useAlerts } from './use-alerts'
import { StreamFailed } from './data-status'
import { AnomaliesPanel } from './panels/anomalies-panel'
import { BreadthPanel } from './panels/breadth-panel'
import { DeveloperMenu } from './panels/developer-menu'
import { FundingPanel } from './panels/funding-panel'
import { MarketHeader, type Layout, type Theme } from './panels/market-header'
import { MarketIndexes } from './panels/market-indexes'
import { RankingsPanel } from './panels/rankings-panel'
import { ShanghaiPanel } from './panels/shanghai-panel'
import { TurnoverPanel } from './panels/turnover-panel'
import { useMarketStream } from './use-market-stream'
import type { WatchStock } from './panels/watchlist'

const themeStorageKey = 'ashboard:theme'
const layoutStorageKey = 'ashboard:layout'
const watchlistStorageKey = 'ashboard:watchlist'

function storedTheme(): Theme {
  const saved = window.localStorage.getItem(themeStorageKey)
  return saved === 'light' || saved === 'dark' ? saved : 'system'
}

const defaultSlots = {
  rail: 'overview',
  main: 'shanghai',
  upper: 'breadth',
  lower: 'funding',
  list: 'rankings',
  strip: 'turnover',
  feed: 'anomalies',
} as const

type Card = typeof defaultSlots[keyof typeof defaultSlots]
type Slots = Record<keyof typeof defaultSlots, Card>

export function App({ slots = defaultSlots }: { slots?: Slots }) {
  const [review, setReview] = useState<MarketSnapshot>()
  const [reviewButton, setReviewButton] = useState<HTMLButtonElement>()
  return <>
    <Dashboard key={review?.trade_date ?? 'live'} slots={slots} review={review}
      reviewOpen={!!reviewButton} onReview={setReviewButton} onExit={() => setReview(undefined)} />
    {reviewButton && <Review anchor={reviewButton} selected={review?.trade_date ?? undefined} onClose={() => setReviewButton(undefined)}
      onSelect={snapshot => {
        setReview(snapshot)
        setReviewButton(undefined)
      }} />}
  </>
}

function Unavailable({ title }: { title: string }) {
  return <Panel title={title}><div className="empty-state">{copy.status.historyUnavailable}</div></Panel>
}

function Dashboard({ slots, review, reviewOpen, onReview, onExit }: {
  slots: Slots
  review?: MarketSnapshot
  reviewOpen: boolean
  onReview: (button: HTMLButtonElement) => void
  onExit: () => void
}) {
  const [theme, setTheme] = useState(storedTheme)
  const [layout, setLayout] = useState<Layout>(() =>
    window.localStorage.getItem(layoutStorageKey) === 'tv' ? 'tv' : 'auto',
  )
  const [watchlist, setWatchlist] = useState<WatchStock[]>(() => {
    try {
      const saved: unknown = JSON.parse(window.localStorage.getItem(watchlistStorageKey) ?? '[]')
      return Array.isArray(saved) ? saved.filter((item): item is WatchStock =>
        item && typeof item.symbol === 'string' && typeof item.name === 'string') : []
    } catch {
      return []
    }
  })
  const { snapshot: live, connection } = useMarketStream(!review)
  const snapshot = review ?? live
  const alerts = useAlerts(snapshot, connection === 'connected', watchlist)
  const [scope, setScope] = useState<string>()

  useEffect(() => {
    window.localStorage.setItem(watchlistStorageKey, JSON.stringify(watchlist))
  }, [watchlist])

  useLayoutEffect(() => {
    document.documentElement.dataset.theme = theme
    window.localStorage.setItem(themeStorageKey, theme)
  }, [theme])

  useEffect(() => {
    window.localStorage.setItem(layoutStorageKey, layout)
  }, [layout])

  const anomalies = snapshot?.anomalies.trade_date && snapshot.anomalies.trade_date !== snapshot.trade_date
    ? undefined : snapshot?.anomalies
  const cards = {
    overview: (
      <div className="header-dock">
        <MarketHeader
          connection={connection}
          reviewDate={review?.trade_date}
          reviewOpen={reviewOpen}
          onReview={onReview}
          onExit={onExit}
          voice={alerts.voice}
          speed={alerts.speed}
          onVoiceChange={voice => alerts.configure({ voice })}
          onSpeedChange={speed => alerts.configure({ speed })}
          onAlerts={() => setScope('*')}
          developerMenu={<DeveloperMenu stocks={watchlist} onSend={alerts.simulate}
            events={anomalies?.items} />}
          theme={theme}
          onThemeChange={setTheme}
          layout={layout}
          onLayoutChange={setLayout}
        />
        <MarketIndexes snapshot={snapshot} reviewing={!!review} />
      </div>
    ),
    shanghai: (
      <ShanghaiPanel
        quote={snapshot?.indexes.find((quote) => quote.symbol === 'sh000001')}
        reviewing={!!review}
        funding={snapshot?.shanghai_funding}
      />
    ),
    breadth: review && !review.breadth.points.length
      ? <Unavailable title={copy.breadth.title} />
      : <BreadthPanel data={snapshot?.breadth} showFlat={!review} />,
    funding: review ? <Unavailable title="大盘资金流向" /> : <FundingPanel data={snapshot?.funding} />,
    rankings: review ? <Unavailable title={copy.rates.title} /> : <RankingsPanel data={snapshot?.rankings} watchlist={watchlist} />,
    turnover: review && !review.turnover.points.length
      ? <Unavailable title={copy.turnoverAndCapital.title} />
      : <TurnoverPanel turnover={snapshot?.turnover} tradeDate={live?.trade_date} />,
    anomalies: review ? <Unavailable title={copy.anomalies.title} /> : (
      <AnomaliesPanel
        data={anomalies}
        phase={snapshot?.phase}
        watchlist={watchlist}
        sample={alerts.sample}
        onAlerts={setScope}
        onWatchlistChange={stocks => {
          const removed = watchlist.find(stock => !stocks.some(item => item.symbol === stock.symbol))
          if (removed) alerts.configure({ rules: alerts.rules.filter(rule => rule.symbol !== removed.symbol) })
          setWatchlist(stocks)
        }}
      />
    ),
  }

  return (
    <>
      <StockCharts>
        <main className="dashboard-frame" data-layout={layout}>
          <StreamFailed value={connection === 'reconnecting'}>
            <div className="dashboard-grid">
              {Object.entries(slots).map(([slot, card]) => (
                <div className="dashboard-card" key={card} style={{ gridArea: slot }}>
                  {cards[card]}
                </div>
              ))}
            </div>
          </StreamFailed>
        </main>
      </StockCharts>
      {scope && <AlertDialog snapshot={snapshot} initialSymbol={scope} rules={alerts.rules} watchlist={watchlist}
        onChange={rules => alerts.configure({ rules })} onClose={() => setScope(undefined)} />}
      <AlertStack toasts={alerts.toasts} dismiss={alerts.dismiss} expire={alerts.expire} />
    </>
  )
}
