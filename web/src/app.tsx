import { Analysts } from './analysis/Analysts'
import { copy, panels } from './copy'
import type { SecurityRef } from './contract'
import { ActiveDialog, DialogDispatch, dashboardDialog, useDashboardDialogs } from './dashboard-dialog'
import { dashboardKey } from './keyboard-nav'
import { ShortcutsDialog } from './ShortcutsDialog'
import { AlertHistory } from './alerts/AlertHistory'
import { SecurityCharts } from './securities/SecurityChart'
import { Activity, memo, useEffect, useLayoutEffect, useReducer, useState } from 'react'
import { mainlandIndexes, swapMainIndex } from './market/index-catalog'
import { useDashboardView, type DashboardView } from './use-dashboard-view'
import { SimulationControls } from './playback/SimulationControls'
import { ReplayControls } from './playback/ReplayControls'
import { replayNotices } from './playback/replay'
import { Review } from './playback/Review'
import { Panel } from './panels/shared'
import { mainlandQuote, type MarketView } from './market/market-sync.ts'
import { AlertDialog } from './alerts/AlertDialog'
import { RuleBatch } from './alerts/alert-batch'
import { configLabels } from './config/config-labels'
import { configModules, receivedConfig, type Config, type Module } from './config/config-transfer'
import { useConfigScreen } from './config/use-config-screen'
import { ConfigDialog } from './config/ConfigDialog'
import { AlertStack } from './alerts/AlertStack'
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
import { speechLimit } from './alerts/alert-constants'
import { readConfig, updateConfig } from './config/preferences'
import { observePageActivity, pageActivity } from './page-activity'

export type Card = 'overview' | 'mainIndex' | 'breadth' | 'funding' | 'rankings' | 'turnover' | 'anomalies'

export function App() {
  const [dialog, dispatch] = useReducer(dashboardDialog, undefined)
  useEffect(() => {
    function navigate(event: KeyboardEvent) {
      dashboardKey(event, () => dispatch({ kind: 'shortcuts' }))
    }
    document.addEventListener('keydown', navigate)
    return () => document.removeEventListener('keydown', navigate)
  }, [])
  const [review, setReview] = useState<MarketView>()
  const [reviewButton, setReviewButton] = useState<HTMLButtonElement>()
  function selectReview(snapshot: MarketView | undefined) {
    setReview(snapshot)
    setReviewButton(undefined)
  }

  return (
    <DialogDispatch value={dispatch}>
      <ActiveDialog value={dialog}>
        <Dashboard review={review} reviewOpen={!!reviewButton} onReview={setReviewButton} onExit={() => setReview(undefined)} />
      </ActiveDialog>
      {reviewButton && (
        <Review
          anchor={reviewButton}
          selected={review?.trade_date ?? undefined}
          onClose={() => setReviewButton(undefined)}
          onSelect={selectReview}
        />
      )}
    </DialogDispatch>
  )
}

function Unavailable({ title, message = copy.historyUnavailable }: { title: string; message?: string }) {
  return (
    <Panel title={title}>
      <div className='empty-state'>{message}</div>
    </Panel>
  )
}

function unavailableCards({ capabilities, source, snapshot, intradayItems }: DashboardView) {
  const cards: Partial<Record<Card, React.ReactElement>> = {}
  if (!capabilities.showMarketEvents) {
    cards.rankings = <Unavailable title={panels.rankings} message={`${copy.simulation}不含${copy.rankingList}`} />
    cards.anomalies = <Unavailable title={panels.anomalies} message={`${copy.simulation}不含${panels.anomalies}`} />
    return cards
  }
  if (!capabilities.showRankings) cards.rankings = <Unavailable title={panels.rankings} />
  if (!capabilities.historicalEmptyState || !source) return cards
  if (!intradayItems?.length) cards.anomalies = <Unavailable title={panels.anomalies} />

  if (!source.funding.points.length && !snapshot?.funding.current) cards.funding = <Unavailable title={panels.funding} />
  if (!source.breadth.points.length) cards.breadth = <Unavailable title={panels.breadth} />
  if (!source.turnover.points.length) cards.turnover = <Unavailable title={panels.turnover} />
  return cards
}

function playbackControls(view: DashboardView, audible: boolean) {
  const { simulation, replay, frame, seek, exit, alerts, etfs } = view
  if (simulation)
    return (
      <span className='clock-display simulation-clock'>
        <strong>{copy.simulation}</strong>
        <time>{simulation.turnover.points.at(-1)?.time ?? '开盘前'}</time>
        <button className='review-return' onClick={exit}>
          退出模拟
        </button>
      </span>
    )
  if (!replay) return null
  const { times } = replay
  return (
    <ReplayControls
      times={times}
      index={frame}
      seek={seek}
      exit={exit}
      onFrame={() => alerts.showToasts(replayNotices(etfs, times[frame]!), { audible })}
    />
  )
}

// Hidden Activity cleans up subscriptions but still renders new props. Freeze the cards too.
const DisplayOnly = memo(
  function DisplayOnly({ suspended, children }: { suspended: boolean; children: React.ReactNode }) {
    return <Activity mode={suspended ? 'hidden' : 'visible'}>{children}</Activity>
  },
  (previous, next) => previous.suspended && next.suspended,
)

function Dashboard({
  review,
  reviewOpen,
  onReview,
  onExit,
}: {
  review?: MarketView
  reviewOpen: boolean
  onReview: (button: HTMLButtonElement) => void
  onExit: () => void
}) {
  const [config, setConfig] = useState(readConfig)
  const { theme, layout, hiddenAnomalies: hidden, marketAnomalies, watchlist, watchTemplate } = config
  const [indexes, setIndexes] = useState(mainlandIndexes)
  const mainIndex = indexes[0]!
  const [{ suspended, pip }, setActivity] = useState(pageActivity)
  useEffect(() => observePageActivity(setActivity), [])
  const view = useDashboardView(review, watchlist, hidden, marketAnomalies, suspended)
  const { capabilities, alerts, live, snapshot, simulation, etfs, events, anomalies } = view
  const anomalyRules = alerts.plan.book.anomalies
  const { dialog, closeCurrent, closeIfActive } = useDashboardDialogs()

  useLayoutEffect(() => {
    document.documentElement.dataset.theme = theme
  }, [theme])

  function changeConfig(patch: Partial<Config>) {
    updateConfig(patch)
    setConfig(previous => ({ ...previous, ...patch }))
  }

  function updateWatchlist(next: SecurityRef[]) {
    const existing = new Set(watchlist.map(item => item.symbol))
    const added = next.filter(item => !existing.has(item.symbol))
    changeConfig({ watchlist: next })
    const rules = RuleBatch.addWatches(alerts.rules, added, watchTemplate)
    if (rules !== alerts.rules) alerts.configure({ rules })
  }

  function removeWatch(target: SecurityRef, deleteRules: boolean) {
    if (deleteRules) alerts.configure({ rules: alerts.rules.filter(rule => rule.target.symbol !== target.symbol) })
    changeConfig({ watchlist: watchlist.filter(item => item.symbol !== target.symbol) })
  }

  function applyConfig(input: Partial<Config>) {
    changeConfig(input)
    const { rules, speech } = input
    if (rules || speech) {
      alerts.configure({ ...speech, ...(rules && { rules }) }, { persist: false })
    }
  }

  function importConfig(input: Partial<Config>) {
    applyConfig(input)
    closeCurrent()
  }

  function notifyConfig(name: string, event: string, audible = alerts.voice) {
    const text = name + '，' + event
    const speech = [...text].length <= speechLimit ? text : name
    alerts.showToasts([{ name, event, direction: 'neutral', speech }], { audible })
  }

  function receiveConfig(text: string, allowed: Module[]) {
    closeIfActive('config')
    try {
      const config = receivedConfig(text, allowed)
      const labels = configModules.filter(key => key in config).map(key => configLabels[key])
      if (!labels.length) return notifyConfig('配置未更新', '没有允许覆盖的模块')
      applyConfig(config)
      notifyConfig('已接收配置', labels.join('、') + '已更新', config.speech?.voice)
    } catch (error) {
      notifyConfig('接收失败', (error as Error).message)
    }
  }

  const screen = useConfigScreen(receiveConfig, () => notifyConfig(copy.paired, '已允许此设备发送配置'))

  const unavailable = unavailableCards(view)
  const developerMenu = (
    <DeveloperMenu
      stocks={watchlist.filter(stock => stock.kind === 'stock')}
      quotes={events?.stocks}
      events={anomalies?.items}
      onSend={alerts.simulate}
      onSimulateMarket={view.startSimulation}
      onDelayPreview={view.setDelayPreview}
    />
  )
  const day = snapshot?.trade_date
  const cards: Record<Card, React.ReactNode> = {
    overview: (
      <div className='header-dock'>
        <MarketHeader
          unavailable={unavailable}
          connection={view.connection}
          reviewDate={view.reviewDate}
          reviewOpen={reviewOpen}
          onReplay={view.startReplay}
          playback={playbackControls(view, alerts.voice && marketAnomalies.etfVoice)}
          onReview={onReview}
          onExit={onExit}
          voice={alerts.voice}
          speed={alerts.speed}
          onVoiceChange={voice => alerts.configure({ voice })}
          onSpeedChange={speed => alerts.configure({ speed })}
          pip={{ watchlist, day: live?.trade_date, live: capabilities.pipLive }}
          developerMenu={developerMenu}
          theme={theme}
          onThemeChange={theme => changeConfig({ theme })}
          layout={layout}
          onLayoutChange={layout => changeConfig({ layout })}
        />
        <DisplayOnly suspended={suspended}>
          <MarketIndexes
            key={view.reviewDate}
            snapshot={snapshot}
            indexes={indexes.slice(1)}
            controls={simulation && <SimulationControls snapshot={simulation} onChange={view.simulate} />}
            onSelect={position => setIndexes(current => swapMainIndex(current, position + 1))}
          />
        </DisplayOnly>
      </div>
    ),
    mainIndex: (
      <MainIndexPanel
        key={mainIndex.symbol}
        name={mainIndex.name}
        leadingLabel={mainIndex.leadingLabel}
        quote={mainlandQuote(snapshot, mainIndex.symbol)}
        funding={snapshot?.index_funding?.[mainIndex.symbol]}
        flows={snapshot?.funding.points}
      />
    ),
    breadth: unavailable.breadth ?? (
      <BreadthPanel
        key={day}
        data={snapshot?.breadth}
        showFlat={!view.source || view.source.breadth.flat != null}
        interactiveCharts={capabilities.interactiveCharts}
        polling={capabilities.liveQuotes && (snapshot?.phase === 'preopen' || snapshot?.phase === 'open')}
      />
    ),
    funding: unavailable.funding ?? <FundingPanel key={day} data={snapshot?.funding} tradeDate={day} />,
    rankings: unavailable.rankings ?? (
      <RankingsPanel live={snapshot?.phase === 'open'} day={day} data={snapshot?.rankings} watchlist={watchlist} />
    ),
    turnover: unavailable.turnover ?? (
      <TurnoverPanel
        key={day}
        etfs={capabilities.showEtfs ? etfs : undefined}
        turnover={snapshot?.turnover}
        tradeDate={day}
        previousDate={snapshot?.previous_trade_date}
        comparisonPoints={simulation?.comparisonPoints}
        phase={snapshot?.phase}
      />
    ),
    anomalies: unavailable.anomalies ?? (
      <AnomaliesPanel
        hidden={hidden}
        data={anomalies}
        quotes={events?.stocks}
        intradayItems={view.intradayItems}
        tradeDate={events?.trade_date}
        key={capabilities.snapshotQuotes ? 'snapshot' : 'stream'}
        phase={events?.phase}
        onTogglePause={view.togglePause}
        watchlist={watchlist}
        anomalyRules={anomalyRules}
        sample={alerts.sample}
        onWatchlistChange={updateWatchlist}
      />
    ),
  }

  const dialogs = (
    <DisplayOnly suspended={suspended}>
      {dialog?.kind === 'history' && <AlertHistory entries={alerts.alertHistory} onClose={closeCurrent} />}
      {dialog?.kind === 'alerts' && (
        <AlertDialog
          initialSymbol={dialog.symbol}
          snapshot={view.editorSnapshot}
          book={alerts.plan.book}
          history={alerts.alertHistory}
          onChange={rules => alerts.configure({ rules })}
          hidden={hidden}
          onHiddenChange={hiddenAnomalies => changeConfig({ hiddenAnomalies })}
          template={watchTemplate}
          onTemplateChange={watchTemplate => changeConfig({ watchTemplate })}
          marketAnomalies={marketAnomalies}
          onMarketAnomaliesChange={marketAnomalies => changeConfig({ marketAnomalies })}
          onClose={closeCurrent}
        />
      )}
    </DisplayOnly>
  )
  const current = dialog?.kind === 'config' && {
    ...config,
    rules: alerts.rules,
    speech: { voice: alerts.voice, speed: alerts.speed },
    stockIndicators: readConfig().stockIndicators,
  }

  return (
    <DashboardCapabilities value={capabilities}>
      <DashboardPausedAt value={view.pausedAt}>
        <SecurityCharts
          watchlist={watchlist}
          onChange={updateWatchlist}
          onRemove={removeWatch}
          hasRules={symbol => alerts.plan.book.bySymbol.has(symbol)}
        >
          <main className='dashboard-frame' data-layout={layout}>
            <div className='dashboard-grid'>
              {Object.entries(cards).map(([card, content]) => (
                <div
                  className='dashboard-card'
                  id={card}
                  key={card}
                  tabIndex={card === 'mainIndex' ? -1 : undefined}
                  style={{ gridArea: card }}
                >
                  {card === 'overview' ? content : <DisplayOnly suspended={suspended}>{content}</DisplayOnly>}
                </div>
              ))}
            </div>
          </main>
          {suspended && (
            <div className='power-saving-status' role='status'>
              {pip ? '画中画节能模式中' : '节能模式中'}
            </div>
          )}
          {dialogs}
        </SecurityCharts>
        {dialog?.kind === 'analysts' && <Analysts onClose={closeCurrent} />}
        {dialog?.kind === 'shortcuts' && <ShortcutsDialog onClose={closeCurrent} />}
        {current && (
          <ConfigDialog current={current} screen={screen} onReceive={receiveConfig} onImport={importConfig} onClose={closeCurrent} />
        )}
        {screen.pairing && (
          <div className='screen-pairing' role='status'>
            {screen.name} · 配对码<strong>{screen.pairing}</strong>
          </div>
        )}
        <AlertStack toasts={alerts.toasts} dismiss={alerts.dismiss} expire={alerts.expire} />
      </DashboardPausedAt>
    </DashboardCapabilities>
  )
}
