import type { MarketAnomalyAlertConfig } from './config/config-transfer'
import type { SecurityRef } from './contract'
import { useEffect, useMemo, useState } from 'react'
import { dashboardCapabilities, type DelayPreview } from './dashboard-view'
import { simulationDuration } from './alerts/alert-constants'
import type { EtfOverlay } from './etf/etf'
import type { MarketView } from './market/market-sync'
import { marketNow } from './market/market-time'
import { createSimulation, type SimulatedMarket } from './simulation/simulated-market'
import { useAlerts } from './alerts/use-alerts'
import { useMarketStream } from './market/use-market-stream'

const beijingDate = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai', dateStyle: 'short' })

type Display = { kind: 'paused'; at: number; snapshot?: MarketView; etfs: EtfOverlay } | { kind: 'simulation'; snapshot: SimulatedMarket }

export type DashboardView = ReturnType<typeof useDashboardView>

/** 按显示模式选择看板快照，报警始终接收实盘行情。 */
export function useDashboardView(
  watchlist: SecurityRef[],
  hidden: string[],
  marketAnomalies: MarketAnomalyAlertConfig,
  suspended: boolean,
) {
  const [display, setDisplay] = useState<Display>()
  const mode = display?.kind ?? 'live'
  const pause = display?.kind === 'paused' ? display : undefined
  const simulation = display?.kind === 'simulation' ? display.snapshot : undefined

  const { snapshot: live, connection, selectCharts, alertListenerRef } = useMarketStream()
  const [delayPreview, setDelayPreview] = useState<DelayPreview>('off')
  const capabilities = useMemo(
    () => dashboardCapabilities(mode, suspended, connection, live?.phase, delayPreview),
    [mode, suspended, connection, live?.phase, delayPreview],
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

  const snapshot = pause ? pause.snapshot : (simulation ?? live)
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
    events,
    editorSnapshot: simulation ? live : snapshot,
    anomalies: !anomalies?.trade_date || anomalies.trade_date === events?.trade_date ? anomalies : undefined,
    intradayItems: alerts.intradayAnomalies,
    pausedAt: pause?.at ?? (snapshot && !capabilities.liveClock ? Date.parse(snapshot.generated_at) : undefined),
    etfs: pause?.etfs ?? alerts.etfs,
    exit: () => setDisplay(undefined),
    togglePause: capabilities.canPause
      ? () => setDisplay(pause ? undefined : { kind: 'paused', at: marketNow(), snapshot: live, etfs: alerts.etfs })
      : undefined,
    startSimulation: capabilities.canPause ? () => simulate(createSimulation(beijingDate.format(marketNow()), live)) : undefined,
  }
}
