import type { SecurityRef } from './contract'
import { dashboardKey } from './keyboard-nav'
import { ShortcutsDialog } from './ShortcutsDialog'
import { AlertHistory } from './AlertHistory'
import { StockCharts } from './StockChart'
import { Activity, memo, useEffect, useLayoutEffect, useState } from 'react'
import { mainlandIndexes, swapMainIndex } from './index-catalog'
import { useDashboardView, type DashboardView } from './use-dashboard-view'
import { SimulationControls } from './SimulationControls'
import { ReplayControls } from './ReplayControls'
import { replayNotices } from './replay'
import { Review } from './Review'
import { Panel } from './panels/shared'
import { copy } from './copy'
import type { MarketView } from './market-sync'
import { AlertDialog } from './AlertDialog'
import { applyBatchRecipe, hasBatchRecipe } from './alert-batch'
import { configLabels, configModules, receivedConfig, type Config, type Module } from './config-transfer'
import { useConfigScreen } from './use-config-screen'
import { ConfigDialog } from './ConfigDialog'
import { AlertStack } from './AlertStack'
import './styles/alert-stack.css'
import { DashboardCapabilities, DashboardPausedAt } from './dashboard-view'
import { AnomaliesPanel } from './panels/anomalies-panel'
import { BreadthPanel } from './panels/breadth-panel'
import { DeveloperMenu } from './panels/developer-menu'
import { FundingPanel } from './panels/funding-panel'
import { MarketHeader } from './panels/market-header'
import { MarketIndexes } from './panels/market-indexes'
import { RankingsPanel } from './panels/rankings-panel'
import { MainIndexPanel } from './panels/main-index-panel'
import { TurnoverPanel } from './panels/turnover-panel'
import { speechLimit } from './alert-constants'
import { readConfig, updateConfig } from './preferences'
import { observePageActivity, pageActivity } from './page-activity'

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
  const [review, setReview] = useState<MarketView>()
  const [reviewButton, setReviewButton] = useState<HTMLButtonElement>()
  return <>
    <Dashboard review={review}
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

function unavailableCards({ capabilities, source, snapshot, intradayItems }: DashboardView) {
  const cards: Partial<Record<Card, React.ReactElement>> = {}
  if (!capabilities.showMarketEvents) {
    cards.rankings = <Unavailable title={copy.rates.title} message="模拟分时不含个股排行" />
    cards.anomalies = <Unavailable title={copy.anomalies.title} message="模拟分时不含个股异动" />
    return cards
  }
  if (!capabilities.showRankings) cards.rankings = <Unavailable title={copy.rates.title} />
  if (!capabilities.historicalEmptyState || !source) return cards
  if (!intradayItems?.length) cards.anomalies = <Unavailable title={copy.anomalies.title} />

  if (!source.funding.points.length && !snapshot?.funding.current) cards.funding = <Unavailable title="主力净流入" />
  if (!source.breadth.points.length) cards.breadth = <Unavailable title={copy.breadth.title} />
  if (!source.turnover.points.length) cards.turnover = <Unavailable title={copy.turnoverAndCapital.title} />
  return cards
}

function useConfigState<K extends Module>(initial: Config, key: K) {
  const [value, setValue] = useState<Config[K]>(initial[key])
  function update(next: Config[K]) {
    setValue(next)
    updateConfig({ [key]: next } as Pick<Config, K>)
  }
  return [value, update, setValue] as const
}

// Hidden Activity cleans up subscriptions but still renders new props. Freeze the cards too.
const DisplayOnly = memo(function DisplayOnly({ suspended, children }: {
  suspended: boolean; children: React.ReactNode
}) {
  return <Activity mode={suspended ? 'hidden' : 'visible'}>{children}</Activity>
}, (previous, next) => previous.suspended && next.suspended)

function Dashboard({ review, reviewOpen, onReview, onExit }: {
  review?: MarketView
  reviewOpen: boolean
  onReview: (button: HTMLButtonElement) => void
  onExit: () => void
}) {
  const [initialConfig] = useState(readConfig)
  const [indexes, setIndexes] = useState(mainlandIndexes)
  const mainIndex = indexes[0]!
  const [theme, setTheme, setThemeState] = useConfigState(initialConfig, 'theme')
  const [layout, setLayout, setLayoutState] = useConfigState(initialConfig, 'layout')
  const [hidden, setHidden, setHiddenState] = useConfigState(initialConfig, 'hiddenAnomalies')
  const [marketAnomalies, setMarketAnomalies, setMarketAnomaliesState] = useConfigState(initialConfig, 'marketAnomalies')
  const [watchlist, setWatchlist, setWatchlistState] = useConfigState(initialConfig, 'watchlist')
  const [watchTemplate, setWatchTemplate, setWatchTemplateState] = useConfigState(initialConfig, 'watchTemplate')
  const [{ suspended, pip }, setActivity] = useState(pageActivity)
  useEffect(() => observePageActivity(setActivity), [])
  const view = useDashboardView(review, watchlist, hidden, marketAnomalies, suspended)
  const { capabilities, alerts, live, snapshot, simulation, replay, etfs, frame, seek, events, anomalies } = view
  const anomalyRules = alerts.plan.book.anomalies
  const [transferring, setTransferring] = useState(false)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [scope, setScope] = useState<string>()

  useLayoutEffect(() => {
    document.documentElement.dataset.theme = theme
  }, [theme])

  function updateWatchlist(next: SecurityRef[]) {
    const existing = new Set(watchlist.map(stock => stock.symbol))
    const added = next.filter(stock => !existing.has(stock.symbol))
    setWatchlist(next)
    if (added.length && hasBatchRecipe(watchTemplate)) {
      const watchedSymbols = new Set(next.map(stock => stock.symbol))
      alerts.configure({ rules: applyBatchRecipe(alerts.rules, added, watchTemplate, 'append', watchedSymbols) })
    }
  }

  function removeWatch(target: SecurityRef, deleteRules: boolean) {
    if (deleteRules) alerts.configure({ rules: alerts.rules.filter(rule => rule.target.symbol !== target.symbol) })
    setWatchlist(watchlist.filter(stock => stock.symbol !== target.symbol))
  }

  function importConfig(input: Partial<Config>) {
    updateConfig(input)
    const {
      theme, layout, watchlist: nextWatchlist, hiddenAnomalies, marketAnomalies: nextMarketAnomalies,
      rules, watchTemplate: nextTemplate, speech,
    } = input
    if (theme) setThemeState(theme)
    if (layout) setLayoutState(layout)
    if (nextWatchlist) setWatchlistState(nextWatchlist)
    if (hiddenAnomalies) setHiddenState(hiddenAnomalies)
    if (nextMarketAnomalies) setMarketAnomaliesState(nextMarketAnomalies)
    if (nextTemplate) setWatchTemplateState(nextTemplate)
    if (rules || speech) alerts.configure({ ...speech, ...(rules && { rules }) }, { persist: false })
    setTransferring(false)
  }

  function notifyConfig(name: string, event: string, audible = alerts.voice) {
    const text = name + '，' + event
    const speech = [...text].length <= speechLimit ? text : name
    alerts.showToasts([{ name, event, direction: 'neutral', speech }], { audible })
  }

  function receiveConfig(text: string, allowed: Module[]) {
    setTransferring(false)
    try {
      const config = receivedConfig(text, allowed)
      const labels = configModules.filter(key => key in config).map(key => configLabels[key])
      if (!labels.length) return notifyConfig('配置未更新', '没有允许覆盖的模块')
      importConfig(config)
      notifyConfig('已接收配置', labels.join('、') + '已更新', config.speech?.voice)
    } catch (error) {
      notifyConfig('接收失败', (error as Error).message)
    }
  }

  const screen = useConfigScreen(receiveConfig, () => notifyConfig('配对成功', '已允许此设备发送配置'))

  const unavailable = unavailableCards(view)
  const cards: Record<Card, React.ReactNode> = {
    overview: (
      <div className="header-dock">
        <MarketHeader
          unavailable={unavailable}
          onHistory={() => setHistoryOpen(true)}
          connection={view.connection}
          reviewDate={view.reviewDate}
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
          pip={{ stocks: watchlist, day: live?.trade_date, live: capabilities.pipLive }}
          onTransfer={() => setTransferring(true)}
          developerMenu={<DeveloperMenu stocks={watchlist.filter(stock => stock.kind === 'stock')} onSend={alerts.simulate} events={anomalies?.items} quotes={events?.stocks}
            onSimulateMarket={view.startSimulation} />}
          theme={theme}
          onThemeChange={setTheme}
          layout={layout}
          onLayoutChange={setLayout}
        />
        <DisplayOnly suspended={suspended}>
          <MarketIndexes key={view.reviewDate} snapshot={snapshot} indexes={indexes.slice(1)}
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
        quote={snapshot?.quotes[mainIndex.symbol]}
        funding={snapshot?.index_funding?.[mainIndex.symbol]}
      />
    ),
    breadth: unavailable.breadth ?? <BreadthPanel key={snapshot?.trade_date} data={snapshot?.breadth}
      showFlat={!view.source || view.source.breadth.flat != null} interactiveCharts={capabilities.interactiveCharts}
      polling={capabilities.liveQuotes && (snapshot?.phase === 'preopen' || snapshot?.phase === 'open')} />,
    funding: unavailable.funding ?? <FundingPanel key={snapshot?.trade_date} data={snapshot?.funding} tradeDate={snapshot?.trade_date} />,
    rankings: unavailable.rankings ?? <RankingsPanel live={snapshot?.phase === 'open'} day={snapshot?.trade_date} data={snapshot?.rankings} watchlist={watchlist} />,
    turnover: unavailable.turnover ?? (
      <TurnoverPanel key={snapshot?.trade_date} etfs={capabilities.showEtfs ? etfs : undefined} turnover={snapshot?.turnover}
        tradeDate={snapshot?.trade_date} previousDate={snapshot?.previous_trade_date} comparisonPoints={simulation?.comparisonPoints}
        phase={snapshot?.phase} />
    ),
    anomalies: unavailable.anomalies ?? (
      <AnomaliesPanel
        filter={{ hidden, onChange: setHidden, marketAnomalies, onMarketAnomaliesChange: setMarketAnomalies }}
        data={anomalies} quotes={events?.stocks}
        intradayItems={view.intradayItems}
        tradeDate={events?.trade_date}
        key={capabilities.snapshotQuotes ? 'snapshot' : 'stream'}
        phase={events?.phase}
        onTogglePause={view.togglePause}
        watchlist={watchlist}
        anomalyRules={anomalyRules}
        sample={alerts.sample}
        onAlerts={setScope}
        onWatchlistChange={updateWatchlist}
      />
    ),
  }

  return (
    <DashboardCapabilities value={capabilities}>
      <DashboardPausedAt value={view.pausedAt}>
        <StockCharts watchlist={watchlist} onChange={updateWatchlist} onRemove={removeWatch}
          hasRules={symbol => alerts.plan.book.bySymbol.has(symbol)}>
          <main className="dashboard-frame" data-layout={layout}>
            <div className="dashboard-grid">
              {Object.entries(cards).map(([card, content]) => (
                <div className="dashboard-card" id={card} key={card} tabIndex={card === 'mainIndex' ? -1 : undefined} style={{ gridArea: card }}>
                  {card === 'overview' ? content : <DisplayOnly suspended={suspended}>{content}</DisplayOnly>}
                </div>
              ))}
            </div>
          </main>
          {suspended && <div className="power-saving-status" role="status">
            {pip ? '画中画节能模式中' : '节能模式中'}
          </div>}
          <DisplayOnly suspended={suspended}>
            {historyOpen && <AlertHistory entries={alerts.alertHistory} onClose={() => setHistoryOpen(false)} />}
            {scope && <AlertDialog etfs={view.funds} hidden={hidden} onHiddenChange={setHidden} snapshot={view.editorSnapshot}
              initialSymbol={scope} rules={alerts.rules} book={alerts.plan.book} history={alerts.alertHistory}
              template={watchTemplate} onTemplateChange={setWatchTemplate}
              marketAnomalies={marketAnomalies} onMarketAnomaliesChange={setMarketAnomalies}
              onChange={rules => alerts.configure({ rules })} onClose={() => setScope(undefined)} />}
          </DisplayOnly>
        </StockCharts>
        {transferring && <ConfigDialog screen={screen} onReceive={receiveConfig} current={{
          theme, layout, watchlist, hiddenAnomalies: hidden, marketAnomalies, rules: alerts.rules, watchTemplate,
          speech: { voice: alerts.voice, speed: alerts.speed },
          stockIndicators: readConfig().stockIndicators,
        }} onClose={() => setTransferring(false)} onImport={importConfig} />}
        {screen.pairing && <div className="screen-pairing" role="status">
          {screen.name} · 配对码<strong>{screen.pairing}</strong>
        </div>}
        <AlertStack toasts={alerts.toasts} dismiss={alerts.dismiss} expire={alerts.expire} />
      </DashboardPausedAt>
    </DashboardCapabilities>
  )
}
