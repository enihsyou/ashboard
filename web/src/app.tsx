import { dashboardKey } from './keyboard-nav'
import { ShortcutsDialog } from './ShortcutsDialog'
import { AlertHistory } from './AlertHistory'
import { StockCharts } from './StockChart'
import { Activity, memo, useEffect, useLayoutEffect, useMemo, useState } from 'react'
import { mainlandIndexes, swapMainIndex } from './index-catalog'
import { useDashboardView } from './use-dashboard-view'
import { SimulationControls } from './SimulationControls'
import { ReplayControls } from './ReplayControls'
import { replayNotices } from './replay'
import { Review } from './Review'
import { Panel } from './panels/shared'
import { copy } from './copy'
import type { MarketSnapshot } from './contract'
import { AlertDialog } from './AlertDialog'
import { configLabels, configModules, receivedConfig, resolveConfig, type Transfer, type Module } from './config-transfer'
import { useConfigScreen } from './use-config-screen'
import { ConfigDialog } from './ConfigDialog'
import { AlertStack } from './AlertStack'
import './styles/alert-stack.css'
import { useAlerts } from './use-alerts'
import { StreamFailed } from './data-status'
import { DashboardPausedAt } from './dashboard-pause'
import { AnomaliesPanel } from './panels/anomalies-panel'
import { BreadthPanel } from './panels/breadth-panel'
import { DeveloperMenu } from './panels/developer-menu'
import { FundingPanel } from './panels/funding-panel'
import { MarketHeader } from './panels/market-header'
import { MarketIndexes } from './panels/market-indexes'
import { RankingsPanel } from './panels/rankings-panel'
import { MainIndexPanel } from './panels/main-index-panel'
import { TurnoverPanel } from './panels/turnover-panel'
import type { WatchStock } from './stock-catalog'
import { rulesAfterRemoval, rulesAfterWatchlistReplace } from './alert-subscriptions'
import { preferences } from './preferences'
import { observePageActivity, pageActivity } from './page-activity'
import { recordPageActivity } from './performance-sample'
import { needsHistory } from './alert-engine'
import { useMarketStream } from './use-market-stream'

export type Card = 'overview' | 'mainIndex' | 'breadth' | 'funding' | 'rankings' | 'turnover' | 'anomalies'

export function App() {
  const [shortcuts, setShortcuts] = useState(false)
  useEffect(() => {
    function navigate(event: KeyboardEvent) {
      dashboardKey(event, () => setShortcuts(true))
    }
    document.addEventListener('keydown', navigate)
    return () => document.removeEventListener('keydown', navigate)
  }, [])
  const [review, setReview] = useState<MarketSnapshot>()
  const [reviewButton, setReviewButton] = useState<HTMLButtonElement>()
  return <>
    <Dashboard key={review?.trade_date ?? 'live'} review={review}
      reviewOpen={!!reviewButton} onReview={setReviewButton} onExit={() => setReview(undefined)} />
    {shortcuts && <ShortcutsDialog onClose={() => setShortcuts(false)} />}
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

function unavailableCards(review: MarketSnapshot | undefined, view: ReturnType<typeof useDashboardView>) {
  const cards: Partial<Record<Card, React.ReactElement>> = {}
  if (view.simulation) {
    cards.rankings = <Unavailable title={copy.rates.title} message="模拟分时不含个股排行" />
    cards.anomalies = <Unavailable title={copy.anomalies.title} message="模拟分时不含个股异动" />
    return cards
  }
  if (review || view.replay) cards.rankings = <Unavailable title={copy.rates.title} />
  if (!review) return cards

  if (!review.funding.points.length && (view.replay || !review.funding.current)) cards.funding = <Unavailable title="主力净流入" />
  if (!review.breadth.points.length) cards.breadth = <Unavailable title={copy.breadth.title} />
  if (!review.turnover.points.length) cards.turnover = <Unavailable title={copy.turnoverAndCapital.title} />
  return cards
}

function usePreference<T>(preference: { read: () => T; write: (value: T) => void }) {
  const [value, setValue] = useState(preference.read)
  useEffect(() => { preference.write(value) }, [preference, value])
  return [value, setValue] as const
}

// Hidden Activity cleans up subscriptions but still renders new props. Freeze the cards too.
const DisplayOnly = memo(function DisplayOnly({ suspended, children }: {
  suspended: boolean; children: React.ReactNode
}) {
  return <Activity mode={suspended ? 'hidden' : 'visible'}>{children}</Activity>
}, (previous, next) => previous.suspended && next.suspended)

function Dashboard({ review, reviewOpen, onReview, onExit }: {
  review?: MarketSnapshot
  reviewOpen: boolean
  onReview: (button: HTMLButtonElement) => void
  onExit: () => void
}) {
  const [indexes, setIndexes] = useState(mainlandIndexes)
  const mainIndex = indexes[0]!
  const [theme, setTheme] = useState(preferences.theme.read)
  const [layout, setLayout] = usePreference(preferences.layout)
  const [hidden, setHidden] = usePreference(preferences.hiddenAnomalies)
  const [watchlist, setWatchlist] = usePreference(preferences.watchlist)
  const stream = useMarketStream(!review)
  const live = stream.snapshot
  const alerts = useAlerts(review ?? live, stream.connection === 'connected', watchlist, hidden)
  const [{ suspended, pip }, setActivity] = useState(pageActivity)
  useEffect(() => observePageActivity((state, event) => {
    recordPageActivity(state, event)
    setActivity(state)
  }), [])
  const { selectCharts } = stream
  useEffect(() => {
    selectCharts.current?.(suspended ? new Set(alerts.rules
      .filter(rule => rule.enabled && needsHistory(rule)).map(rule => rule.symbol === 'up' || rule.symbol === 'down' ? 'breadth' : rule.symbol)) : undefined)
  }, [selectCharts, suspended, alerts.rules])
  const view = useDashboardView(stream, review, alerts.rules, alerts.etfs)
  const { snapshot, simulation, replay, etfs, frame, seek } = view
  const anomalyRules = useMemo(() => new Map(alerts.rules
    .filter(rule => rule.kind === 'anomaly').map(rule => [rule.symbol, rule])), [alerts.rules])
  const [transferring, setTransferring] = useState(false)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [scope, setScope] = useState<string>()

  useLayoutEffect(() => {
    document.documentElement.dataset.theme = theme
    preferences.theme.write(theme)
  }, [theme])

  const events = replay ? snapshot : review ?? live
  const anomalies = events?.anomalies.trade_date && events.anomalies.trade_date !== events.trade_date
    ? undefined : events?.anomalies
  function removeWatch(target: WatchStock, deleteRules: boolean) {
    alerts.configure({ rules: rulesAfterRemoval(alerts.rules, target, deleteRules) })
    setWatchlist(watchlist.filter(stock => stock.symbol !== target.symbol))
  }

  async function importConfig(input: Transfer) {
    const { theme, layout, watchlist: nextWatchlist, hiddenAnomalies, rules, speech, stockIndicators } = await resolveConfig(input)
    if (theme) setTheme(theme)
    if (layout) setLayout(layout)
    if (nextWatchlist) setWatchlist(nextWatchlist)
    if (hiddenAnomalies) setHidden(hiddenAnomalies)
    const nextRules = rules ?? (nextWatchlist ? rulesAfterWatchlistReplace(alerts.rules, watchlist, nextWatchlist) : undefined)
    if (nextRules || speech) alerts.configure({ ...speech, ...(nextRules && { rules: nextRules }) })
    if (stockIndicators) preferences.stockIndicators.write(stockIndicators)
    setTransferring(false)
  }

  function notifyConfig(name: string, event: string, audible = alerts.voice) {
    const text = name + '，' + event
    const speech = [...text].length <= 20 ? text : name
    alerts.showToasts([{ name, event, direction: 'neutral', speech }], { audible })
  }

  async function receiveConfig(text: string, allowed: Module[]) {
    setTransferring(false)
    try {
      const config = receivedConfig(text, allowed)
      const labels = configModules.filter(key => key in config).map(key => configLabels[key])
      if (!labels.length) return notifyConfig('配置未更新', '没有允许覆盖的模块')
      await importConfig(config)
      notifyConfig('已接收配置', labels.join('、') + '已更新', config.speech?.voice)
    } catch (error) {
      notifyConfig('接收失败', (error as Error).message)
    }
  }

  const screen = useConfigScreen(receiveConfig, () => notifyConfig('配对成功', '已允许此设备发送配置'))

  const unavailable = unavailableCards(review, view)
  const cards: Record<Card, React.ReactNode> = {
    overview: (
      <div className="header-dock">
        <MarketHeader
          unavailable={unavailable}
          onHistory={() => setHistoryOpen(true)}
          connection={view.connection}
          reviewDate={review?.trade_date}
          reviewOpen={reviewOpen}
          onReplay={view.startReplay}
          playback={simulation ? <span className="clock-display simulation-clock">
            <strong>模拟分时</strong>
            <time>{simulation.turnover.points.at(-1)?.time ?? '开盘前'}</time>
            <button className="review-return" onClick={view.exit}>退出模拟</button>
          </span> : replay && <ReplayControls times={replay.times} index={frame} seek={seek}
            onFrame={() => alerts.showToasts(replayNotices(etfs, replay.times[frame]!))}
            exit={view.exit} />}
          onReview={onReview}
          onExit={onExit}
          voice={alerts.voice}
          speed={alerts.speed}
          onVoiceChange={voice => alerts.configure({ voice })}
          onSpeedChange={speed => alerts.configure({ speed })}
          onAlerts={() => setScope('funding')}
          pip={review ? undefined : { stocks: watchlist, day: live?.trade_date, live: live?.phase === 'open' }}
          onTransfer={() => setTransferring(true)}
          developerMenu={<DeveloperMenu stocks={watchlist} onSend={alerts.simulate} events={anomalies?.items} quotes={events?.stock_quotes}
            onSimulateMarket={view.startSimulation} />}
          theme={theme}
          onThemeChange={setTheme}
          layout={layout}
          onLayoutChange={setLayout}
        />
        <DisplayOnly suspended={suspended}>
          <MarketIndexes snapshot={snapshot} reviewing={!!review} indexes={indexes.slice(1)}
            controls={simulation && <SimulationControls snapshot={simulation} onChange={view.simulate} />}
            onSelect={position => setIndexes(current => swapMainIndex(current, position + 1))} />
        </DisplayOnly>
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
    breadth: unavailable.breadth ?? <BreadthPanel key={snapshot?.trade_date} data={snapshot?.breadth}
      showFlat={(!review && !replay) || (review ?? replay?.source)?.breadth.flat != null} live={!review && !replay && !simulation}
      polling={snapshot?.phase === 'preopen' || snapshot?.phase === 'open'} />,
    funding: unavailable.funding ?? <FundingPanel key={snapshot?.trade_date} data={snapshot?.funding} tradeDate={snapshot?.trade_date} reviewing={!!review} />,
    rankings: unavailable.rankings ?? <RankingsPanel live={snapshot?.phase === 'open'} day={review || replay || simulation ? undefined : snapshot?.trade_date} data={snapshot?.rankings} watchlist={watchlist} />,
    turnover: unavailable.turnover ?? (
      <TurnoverPanel key={snapshot?.trade_date} etfs={simulation ? undefined : etfs} turnover={snapshot?.turnover}
        tradeDate={snapshot?.trade_date} previousDate={snapshot?.previous_trade_date} comparisonPoints={simulation?.comparisonPoints}
        phase={snapshot?.phase} />
    ),
    anomalies: unavailable.anomalies ?? (review && (replay || !alerts.intradayAnomalies?.length) ? (
      <Unavailable title={copy.anomalies.title} />
    ) : (
      <AnomaliesPanel
        filter={{ hidden, onChange: setHidden }}
        data={review ? undefined : anomalies} quotes={events?.stock_quotes}
        intradayItems={replay ? undefined : alerts.intradayAnomalies}
        tradeDate={events?.trade_date}
        key={replay ? 'replay' : 'live'}
        replay={!!replay}
        phase={events?.phase}
        onTogglePause={replay || review ? undefined : view.togglePause}
        watchlist={watchlist}
        anomalyRules={anomalyRules}
        sample={alerts.sample}
        onAlerts={setScope}
        onWatchlistChange={setWatchlist}
      />
    )),
  }

  return (
    <DashboardPausedAt value={view.pausedAt}>
      <StockCharts watchlist={watchlist} onChange={setWatchlist} onRemove={removeWatch}
        hasRules={symbol => alerts.rules.some(rule => rule.symbol === symbol)}>
        <main className="dashboard-frame" data-layout={layout}>
          <StreamFailed value={!simulation && view.connection === 'reconnecting'}>
            <div className="dashboard-grid" key={simulation ? 'simulation' : 'market'}>
              {Object.entries(cards).map(([card, content]) => (
                <div className="dashboard-card" id={card} key={card} tabIndex={card === 'mainIndex' ? -1 : undefined} style={{ gridArea: card }}>
                  {card === 'overview' ? content : <DisplayOnly suspended={suspended}>{content}</DisplayOnly>}
                </div>
              ))}
            </div>
          </StreamFailed>
        </main>
        {suspended && <div className="power-saving-status" role="status">
          {pip ? '画中画节能模式中' : '节能模式中'}
        </div>}
        <DisplayOnly suspended={suspended}>
          {historyOpen && <AlertHistory entries={alerts.alertHistory} onClose={() => setHistoryOpen(false)} />}
          {scope && <AlertDialog etfs={alerts.etfs.data} hidden={hidden} snapshot={simulation ? live : snapshot}
            initialSymbol={scope} rules={alerts.rules} watchlist={watchlist} history={alerts.alertHistory}
            onChange={rules => alerts.configure({ rules })} onClose={() => setScope(undefined)} />}
        </DisplayOnly>
      </StockCharts>
      {transferring && <ConfigDialog screen={screen} onReceive={receiveConfig} current={{
        theme, layout, watchlist, hiddenAnomalies: hidden, rules: alerts.rules, speech: { voice: alerts.voice, speed: alerts.speed },
        stockIndicators: preferences.stockIndicators.read(),
      }} onClose={() => setTransferring(false)} onImport={importConfig} />}
      {screen.pairing && <div className="screen-pairing" role="status">
        {screen.name} · 配对码<strong>{screen.pairing}</strong>
      </div>}
      <AlertStack toasts={alerts.toasts} dismiss={alerts.dismiss} expire={alerts.expire} />
    </DashboardPausedAt>
  )
}
