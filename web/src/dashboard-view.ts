import { marketNow } from './market/market-time.ts'
import { createContext, use, useEffect, useState, useSyncExternalStore } from 'react'
import type { Connection } from './market/market-stream'
import type { MarketView } from './market/market-sync'

type Mode = 'live' | 'paused' | 'review' | 'replay' | 'simulation'
export type DelayPreview = 'off' | 'single' | 'multiple'

/** 根据看板模式、页面活动和连接状态决定各功能是否启用。后台报警独立于当前显示模式。 */
export function dashboardCapabilities(
  mode: Mode,
  historical: boolean,
  suspended: boolean,
  connection: Connection,
  phase?: MarketView['phase'],
  delayPreview: DelayPreview = 'off',
) {
  const live = mode === 'live'
  const paused = mode === 'paused'
  const simulation = mode === 'simulation'
  const canPause = live || paused
  const showQuoteDelay = live && connection === 'connected'
  return {
    paused,
    canPause,
    canReplay: canPause || mode === 'review',
    liveClock: live,
    liveQuotes: live,
    showQuoteDelay,
    delayPreview: showQuoteDelay ? delayPreview : ('off' as const),
    liveCharts: live && !suspended,
    backgroundAlerts: connection === 'connected',
    pipLive: phase === 'open',
    streamFailed: canPause && connection === 'reconnecting',
    animateNumbers: !suspended && (live || simulation),
    interactiveCharts: canPause && !suspended,
    rotateMarkets: live || mode === 'review',
    loadComparison: live || mode === 'review',
    historicalEmptyState: historical,
    snapshotQuotes: historical || mode === 'replay',
    showRankings: canPause,
    showMarketEvents: !simulation,
    showEtfs: !simulation,
  }
}

export const DashboardCapabilities = createContext(dashboardCapabilities('live', false, false, 'connecting'))
export const DashboardPausedAt = createContext<number | undefined>(undefined)

/** 读取按秒刷新的看板时间，单位为毫秒。暂停时冻结，实时任务用 marketNow。 */
export function useDashboardTime() {
  const pausedAt = use(DashboardPausedAt)
  const [now, setNow] = useState(marketNow)
  useEffect(() => {
    if (pausedAt !== undefined) return
    let timer: number
    function tick() {
      const current = marketNow()
      setNow(current)
      timer = window.setTimeout(tick, 1000 - (current % 1000))
    }
    timer = window.setTimeout(tick, 0)
    return () => window.clearTimeout(timer)
  }, [pausedAt])

  return { now: pausedAt ?? now, paused: pausedAt !== undefined }
}

const listeners = new Set<() => void>()
const checkPeriod = 3000
let timer: ReturnType<typeof setTimeout>

function scheduleCheck() {
  // Align checks with session boundaries, including after a clock correction.
  timer = setTimeout(
    () => {
      listeners.forEach(notify => notify())
      if (listeners.size) scheduleCheck()
    },
    checkPeriod - (marketNow() % checkPeriod),
  )
}

export function subscribeMarketCheck(notify: () => void) {
  listeners.add(notify)
  if (listeners.size === 1) scheduleCheck()
  return () => {
    listeners.delete(notify)
    if (!listeners.size) clearTimeout(timer)
  }
}

const pausedSubscription = () => () => {}

/** 每 3 秒共用一次时钟检查，暂停时按冻结时间求值。逐秒显示用 useDashboardTime。 */
export function useMarketFlag<T extends boolean | string>(check: (now: number) => T) {
  const pausedAt = use(DashboardPausedAt)
  const snapshot = () => check(pausedAt ?? marketNow())
  return useSyncExternalStore(pausedAt === undefined ? subscribeMarketCheck : pausedSubscription, snapshot, snapshot)
}
