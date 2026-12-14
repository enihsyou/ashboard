import { StockCharts } from './StockChart'
import { useEffect, useLayoutEffect, useState } from 'react'
import { mainlandIndexes, swapMainIndex } from './index-catalog'
import { createSimulation } from './simulated-market'
import { SimulationControls } from './SimulationControls'
import { ReplayControls } from './ReplayControls'
import { replayEtfs, replayNotices, replaySnapshot, replayTimes } from './replay'
import { Review } from './Review'
import { Panel } from './panels/shared'
import { copy } from './copy'
import type { MarketSnapshot } from './contract'
import { AlertDialog } from './AlertDialog'
import { ConfigDialog } from './ConfigDialog'
import { AlertStack } from './AlertStack'
import './styles/alert-stack.css'
import type { EtfData, EtfOverlay } from './etf'
import { useAlerts } from './use-alerts'
import { StreamFailed } from './data-status'
import { DashboardPausedAt } from './dashboard-pause'
import { AnomaliesPanel } from './panels/anomalies-panel'
import { BreadthPanel } from './panels/breadth-panel'
import { Hdr, useHdrDisplay } from './hdr'
import { HdrMenu } from './panels/hdr-menu'
import { DeveloperMenu } from './panels/developer-menu'
import { FundingPanel } from './panels/funding-panel'
import { MarketHeader } from './panels/market-header'
import { MarketIndexes } from './panels/market-indexes'
import { RankingsPanel } from './panels/rankings-panel'
import { MainIndexPanel } from './panels/main-index-panel'
import { TurnoverPanel } from './panels/turnover-panel'
import type { WatchStock } from './stock-catalog'
import { preferences } from './preferences'
import { useMarketStream } from './use-market-stream'

const beijingDate = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai', dateStyle: 'short' })

const defaultSlots = {
  rail: 'overview',
  main: 'mainIndex',
  upper: 'breadth',
  lower: 'funding',
  list: 'rankings',
  strip: 'turnover',
  feed: 'anomalies',
} as const

export type Card = typeof defaultSlots[keyof typeof defaultSlots]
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

function Unavailable({ title, message = copy.status.historyUnavailable }: { title: string; message?: string }) {
  return <Panel title={title}><div className="empty-state">{message}</div></Panel>
}

function usePreference<T>(preference: { read: () => T; write: (value: T) => void }) {
  const [value, setValue] = useState(preference.read)
  useEffect(() => { preference.write(value) }, [preference, value])
  return [value, setValue] as const
}

function Dashboard({ slots, review, reviewOpen, onReview, onExit }: {
  slots: Slots
  review?: MarketSnapshot
  reviewOpen: boolean
  onReview: (button: HTMLButtonElement) => void
  onExit: () => void
}) {
  const [indexes, setIndexes] = useState(mainlandIndexes)
  const mainIndex = indexes[0]!
  const [theme, setTheme] = useState(preferences.theme.read)
  const [hdr, setHdr] = usePreference(preferences.hdr)
  const supported = useHdrDisplay()
  const activeHdr = hdr.enabled && supported ? hdr : null
  const [layout, setLayout] = usePreference(preferences.layout)
  const [hidden, setHidden] = usePreference(preferences.hiddenAnomalies)
  const [watchlist, setWatchlist] = usePreference(preferences.watchlist)
  const { snapshot: live, connection } = useMarketStream(!review)
  const [pause, setPause] = useState<{ at: number; etfs: EtfOverlay; snapshot: typeof live; connection: typeof connection }>()
  const [replay, setReplay] = useState<{ source: MarketSnapshot; times: string[]; data: EtfData }>()
  const [simulation, setSimulation] = useState<MarketSnapshot>()
  const [frame, seek] = useState(0)
  const time = replay?.times[frame]
  const snapshot = simulation ?? (replay && time ? replaySnapshot(replay.source, time) : review ?? (pause ? pause.snapshot : live))
  const displayedConnection = pause?.connection ?? connection
  const alerts = useAlerts(review ?? live, connection === 'connected', watchlist, hidden)
  const [transferring, setTransferring] = useState(false)
  const [scope, setScope] = useState<string>()

  useLayoutEffect(() => {
    document.documentElement.dataset.theme = theme
    preferences.theme.write(theme)
  }, [theme])

  const events = replay ? snapshot : live
  const anomalies = events?.anomalies.trade_date && events.anomalies.trade_date !== events.trade_date
    ? undefined : events?.anomalies
  const etfs = replay && time ? replayEtfs(replay.data, alerts.rules, time) : pause?.etfs ?? alerts.etfs.events
  const times = !simulation && !replay && live?.trade_date === beijingDate.format() ? replayTimes(live) : []
  function changeWatchlist(stocks: WatchStock[]) {
    const removed = watchlist.find(stock => !stocks.some(item => item.symbol === stock.symbol))
    if (removed) alerts.configure({ rules: alerts.rules.filter(rule => rule.symbol !== removed.symbol) })
    setWatchlist(stocks)
  }

  const cards = {
    overview: (
      <div className="header-dock">
        <MarketHeader
          connection={displayedConnection}
          reviewDate={review?.trade_date}
          reviewOpen={reviewOpen}
          onReplay={live && times.length > 1 ? () => {
            setPause(undefined)
            seek(0)
            setReplay({ source: live, times, data: alerts.etfs.data ?? {} })
          } : undefined}
          playback={simulation ? <span className="clock-display simulation-clock">
            <strong>模拟分时</strong>
            <time>{simulation.turnover.points.at(-1)?.time ?? '开盘前'}</time>
            <button className="review-return" onClick={() => setSimulation(undefined)}>退出模拟</button>
          </span> : replay && <ReplayControls times={replay.times} index={frame} seek={seek}
            onFrame={() => alerts.showToasts(replayNotices(etfs, replay.times[frame]!))}
            exit={() => setReplay(undefined)} />}
          onReview={onReview}
          onExit={onExit}
          voice={alerts.voice}
          speed={alerts.speed}
          onVoiceChange={voice => alerts.configure({ voice })}
          onSpeedChange={speed => alerts.configure({ speed })}
          onAlerts={() => setScope('*')}
          onTransfer={() => setTransferring(true)}
          developerMenu={<>
            <HdrMenu settings={hdr} supported={supported} onChange={setHdr} />
            <DeveloperMenu stocks={watchlist} onSend={alerts.simulate} events={anomalies?.items}
              onSimulateMarket={review || replay || simulation ? undefined : () => {
                setPause(undefined)
                setSimulation(createSimulation(beijingDate.format(), live))
              }} />
          </>}
          theme={theme}
          onThemeChange={setTheme}
          layout={layout}
          onLayoutChange={setLayout}
        />
        <MarketIndexes snapshot={snapshot} reviewing={!!review} indexes={indexes.slice(1)}
          controls={simulation && <SimulationControls snapshot={simulation} onChange={setSimulation} />}
          onSelect={position => setIndexes(current => swapMainIndex(current, position + 1))} />
      </div>
    ),
    mainIndex: (
      <MainIndexPanel
        key={mainIndex.symbol}
        name={mainIndex.name}
        leadingLabel={mainIndex.leadingLabel}
        quote={snapshot?.indexes.find((quote) => quote.symbol === mainIndex.symbol)}
        reviewing={!!review}
        funding={snapshot?.index_funding?.[mainIndex.symbol]}
      />
    ),
    breadth: review && !review.breadth.points.length
      ? <Unavailable title={copy.breadth.title} />
      : <BreadthPanel data={snapshot?.breadth} showFlat={!review && !replay} />,
    funding: review ? <Unavailable title="大盘资金流向" /> : <FundingPanel data={snapshot?.funding} />,
    rankings: simulation ? <Unavailable title={copy.rates.title} message="模拟分时不含个股排行" />
      : review || replay ? <Unavailable title={copy.rates.title} /> : <RankingsPanel data={snapshot?.rankings} watchlist={watchlist} />,
    turnover: review && !review.turnover.points.length
      ? <Unavailable title={copy.turnoverAndCapital.title} />
      : <TurnoverPanel etfs={simulation ? undefined : etfs} turnover={snapshot?.turnover}
          tradeDate={review || simulation ? undefined : snapshot?.trade_date} phase={snapshot?.phase} />,
    anomalies: simulation ? <Unavailable title={copy.anomalies.title} message="模拟分时不含个股异动" />
      : review ? <Unavailable title={copy.anomalies.title} /> : (
      <AnomaliesPanel
        filter={{ hidden, onChange: setHidden }}
        data={anomalies}
        key={replay ? 'replay' : 'live'}
        phase={events?.phase}
        onTogglePause={replay ? undefined : () => setPause(pause ? undefined : { at: Date.now(), etfs: alerts.etfs.events, snapshot: live, connection })}
        watchlist={watchlist}
        anomalyRules={new Map(alerts.rules.filter(rule => rule.kind === 'anomaly').map(rule => [rule.symbol, rule]))}
        sample={alerts.sample}
        onAlerts={setScope}
        onWatchlistChange={changeWatchlist}
      />
    ),
  }

  return (
    <DashboardPausedAt value={simulation || replay ? Date.parse(snapshot!.generated_at) : pause?.at}>
      <StockCharts watchlist={watchlist} onChange={changeWatchlist}
        hasRules={symbol => alerts.rules.some(rule => rule.symbol === symbol)}>
        <Hdr value={activeHdr}>
          <main className="dashboard-frame" data-layout={layout} data-hdr={activeHdr?.gain} data-hdr-names={activeHdr?.names}
            style={activeHdr ? { '--hdr-gain': activeHdr.gain } as React.CSSProperties : undefined}>
            <StreamFailed value={!simulation && displayedConnection === 'reconnecting'}>
              <div className="dashboard-grid" key={simulation ? 'simulation' : 'market'}>
                {Object.entries(slots).map(([slot, card]) => (
                  <div className="dashboard-card" id={card} key={card} style={{ gridArea: slot }}>
                    {cards[card]}
                  </div>
                ))}
              </div>
            </StreamFailed>
          </main>
        </Hdr>
        {scope && <AlertDialog etfs={alerts.etfs.data} hidden={hidden} snapshot={simulation ? live : snapshot} initialSymbol={scope} rules={alerts.rules} watchlist={watchlist}
          history={alerts.alertHistory} onChange={rules => alerts.configure({ rules })} onClose={() => setScope(undefined)} />}
      </StockCharts>
      {transferring && <ConfigDialog current={{
        theme, layout, watchlist, hiddenAnomalies: hidden, rules: alerts.rules, speech: { voice: alerts.voice, speed: alerts.speed },
        stockIndicators: preferences.stockIndicators.read(),
      }} onClose={() => setTransferring(false)} onImport={({ theme, layout, watchlist, hiddenAnomalies, rules, speech, stockIndicators }) => {
        if (theme) setTheme(theme)
        if (layout) setLayout(layout)
        if (watchlist) setWatchlist(watchlist)
        if (hiddenAnomalies) setHidden(hiddenAnomalies)
        if (rules || speech) alerts.configure({ ...speech, rules: rules ?? alerts.rules })
        if (stockIndicators) preferences.stockIndicators.write(stockIndicators)
        setTransferring(false)
      }} />}
      <AlertStack toasts={alerts.toasts} dismiss={alerts.dismiss} expire={alerts.expire} />
    </DashboardPausedAt>
  )
}
