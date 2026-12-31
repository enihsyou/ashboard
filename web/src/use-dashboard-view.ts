import type { MarketAnomalyAlertConfig } from './config/config-transfer'
import type { SecurityRef } from './contract'
import { useEffect, useMemo, useState } from 'react'
import { dashboardCapabilities, useDashboardMode, type DelayPreview } from './dashboard-view'
import { simulationDuration } from './alerts/alert-constants'
import type { EtfOverlay } from './etf/etf'
import type { MarketView } from './market/market-sync'
import { marketNow } from './market/market-time'
import { useAlerts } from './alerts/use-alerts'
import { useMarketStream } from './market/use-market-stream'
import { previewIntraday } from './simulation/intraday'

type Pause = { at: number; snapshot?: MarketView; etfs: EtfOverlay }

/** 按显示模式选择看板快照，暂停显示时报警仍接收行情。 */
export function useDashboardView(
  watchlist: SecurityRef[],
  hidden: string[],
  marketAnomalies: MarketAnomalyAlertConfig,
  suspended: boolean,
) {
  const [pause, setPause] = useState<Pause>()
  const mode = useDashboardMode(!!pause)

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

  const current = pause ? pause.snapshot : live
  const snapshot = useMemo(
    () => (current?.source === 'simulation' && !capabilities.freezeCards ? previewIntraday(current) : current),
    [current, capabilities.freezeCards],
  )
  // Keep incoming rows above the reader's scroll anchor while the rest of the board is paused.
  const anomalies = live?.anomalies

  return {
    capabilities,
    setDelayPreview,
    alerts,
    live,
    connection,
    snapshot,
    anomalies: !anomalies?.trade_date || anomalies.trade_date === live?.trade_date ? anomalies : undefined,
    intradayItems: alerts.intradayAnomalies,
    pausedAt: pause?.at,
    etfs: pause?.etfs ?? alerts.etfs,
    togglePause: () => setPause(pause ? undefined : { at: marketNow(), snapshot: live, etfs: alerts.etfs }),
  }
}
