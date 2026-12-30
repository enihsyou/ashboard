import type { MarketAnomalyAlertConfig } from './config/config-transfer'
import type { SecurityRef } from './contract'
import { useEffect, useMemo, useState } from 'react'
import { dashboardCapabilities, type DelayPreview } from './dashboard-view'
import { simulationDuration } from './alerts/alert-constants'
import { etfOverlay, type EtfOverlay } from './etf/etf'
import { readIntradayAnomalies } from './market/intraday-history'
import type { MarketView } from './market/market-sync'
import { marketNow } from './market/market-time'
import { canReplay, replaySnapshot, replayTimes } from './playback/replay'
import { createSimulation, type SimulatedMarket } from './playback/simulated-market'
import { replayStockQuotes } from './securities/security-series'
import { useAlerts } from './alerts/use-alerts'
import { useEtfs } from './etf/use-etfs'
import { useMarketStream } from './market/use-market-stream'

const beijingDate = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai', dateStyle: 'short' })

type Display =
  | { kind: 'paused'; at: number; snapshot?: MarketView; etfs: EtfOverlay }
  | { kind: 'replay'; source: MarketView; times: string[]; etfs: EtfOverlay }
  | { kind: 'simulation'; snapshot: SimulatedMarket }

export type DashboardView = ReturnType<typeof useDashboardView>

/** 按显示模式选择看板快照，报警始终接收实盘行情。切换复盘数据会退出当前暂停、回放或模拟。 */
export function useDashboardView(
  review: MarketView | undefined,
  watchlist: SecurityRef[],
  hidden: string[],
  marketAnomalies: MarketAnomalyAlertConfig,
  suspended: boolean,
) {
  const [display, setDisplay] = useState<Display>()
  const [previousReview, setPreviousReview] = useState(review)
  if (previousReview !== review) {
    setPreviousReview(review)
    setDisplay(undefined)
  }
  const [frame, seek] = useState(0)
  const mode = display?.kind ?? (review ? 'review' : 'live')
  const pause = display?.kind === 'paused' ? display : undefined
  const simulation = display?.kind === 'simulation' ? display.snapshot : undefined
  const replay = display?.kind === 'replay' ? display : undefined
  const time = replay?.times[frame]

  // Switching dates only changes the display. The stream, scheduler and PiP keep their live session.
  const { snapshot: live, connection, selectCharts, alertListenerRef } = useMarketStream()
  const [delayPreview, setDelayPreview] = useState<DelayPreview>('off')
  const capabilities = useMemo(
    () => dashboardCapabilities(mode, !!review, suspended, connection, live?.phase, delayPreview),
    [mode, review, suspended, connection, live?.phase, delayPreview],
  )
  if (delayPreview !== capabilities.delayPreview) setDelayPreview('off')
  useEffect(() => {
    if (delayPreview === 'off') return
    const timer = window.setTimeout(() => setDelayPreview('off'), simulationDuration)
    return () => window.clearTimeout(timer)
  }, [delayPreview])
  const alerts = useAlerts(live, capabilities.backgroundAlerts, watchlist, hidden, marketAnomalies, alertListenerRef)
  const { plan } = alerts
  useEffect(() => {
    selectCharts.current?.(capabilities.liveCharts ? undefined : plan.charts)
  }, [selectCharts, capabilities.liveCharts, plan])

  const historicalFunds = useEtfs(review, 'review')
  const funds = review ? historicalFunds : alerts.etfs
  const playback = useMemo(
    () =>
      replay && time
        ? {
            snapshot: replaySnapshot(replay.source, time),
            etfs: etfOverlay(replay.etfs.date, replay.etfs.rows, replay.etfs.review, time, replay.etfs.surges),
          }
        : undefined,
    [replay, time],
  )
  const snapshot = pause ? pause.snapshot : (simulation ?? playback?.snapshot ?? review ?? live)
  const source = review ?? replay?.source
  const playable = review ?? (live?.trade_date === beijingDate.format(marketNow()) ? live : undefined)
  const saved = useMemo(() => (review?.trade_date ? readIntradayAnomalies(review.trade_date) : undefined), [review])
  // Keep incoming rows above the reader's scroll anchor while the rest of the board is paused.
  const events = pause ? live : snapshot
  const anomalies = events?.anomalies
  const simulate = (snapshot: SimulatedMarket) => setDisplay({ kind: 'simulation', snapshot })

  return {
    mode,
    capabilities,
    setDelayPreview,
    alerts,
    live,
    connection,
    snapshot,
    simulation,
    simulate,
    replay,
    frame,
    seek,
    reviewDate: review?.trade_date,
    source,
    events,
    editorSnapshot: simulation ? live : snapshot,
    anomalies: !review && (!anomalies?.trade_date || anomalies.trade_date === events?.trade_date) ? anomalies : undefined,
    intradayItems: replay ? undefined : review ? saved : alerts.intradayAnomalies,
    pausedAt: pause?.at ?? (snapshot && !capabilities.liveClock ? Date.parse(snapshot.generated_at) : undefined),
    etfs: playback?.etfs ?? pause?.etfs ?? funds,
    exit: () => setDisplay(undefined),
    togglePause: capabilities.canPause
      ? () => setDisplay(pause ? undefined : { kind: 'paused', at: marketNow(), snapshot: live, etfs: funds })
      : undefined,
    startSimulation: capabilities.canPause ? () => simulate(createSimulation(beijingDate.format(marketNow()), live)) : undefined,
    startReplay:
      capabilities.canReplay && playable && canReplay(playable)
        ? () => {
            seek(0)
            setDisplay({
              kind: 'replay',
              source: review ?? { ...playable, stocks: replayStockQuotes(playable) },
              times: replayTimes(playable),
              etfs: funds,
            })
          }
        : undefined,
  }
}
