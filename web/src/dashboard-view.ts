import { marketClock, marketNow } from './market/market-time.ts'
import { createContext, use, useEffect, useState, useSyncExternalStore } from 'react'
import type { Connection } from './market/market-stream'
import type { MarketView } from './market/market-sync'

type Mode = 'live' | 'fast' | 'paused' | 'seeking'
export type DelayPreview = 'off' | 'single' | 'multiple'

/** 根据看板模式、页面活动和连接状态决定各功能是否启用。后台报警独立于当前显示模式。 */
export function dashboardCapabilities(
  mode: Mode,
  suspended: boolean,
  connection: Connection,
  phase?: MarketView['phase'],
  delayPreview: DelayPreview = 'off',
) {
  const live = mode === 'live' || mode === 'fast'
  const paused = mode === 'paused'
  const showQuoteDelay = live && connection === 'connected'
  return {
    paused,
    freezeCards: mode === 'seeking',
    liveQuotes: live,
    showQuoteDelay,
    delayPreview: showQuoteDelay ? delayPreview : ('off' as const),
    liveCharts: live && !suspended,
    backgroundAlerts: connection === 'connected',
    pipLive: phase === 'open',
    streamFailed: connection === 'reconnecting',
    animateNumbers: !suspended && !paused && mode !== 'fast',
    interactiveCharts: !suspended,
    rotateMarkets: live,
    loadComparison: live,
  }
}

export const DashboardCapabilities = createContext(dashboardCapabilities('live', false, 'connecting'))
export const DashboardTiming = createContext<{ pausedAt?: number; frameAt?: number }>({})

const pausedSubscription = () => () => {}
const displayTime = () => marketClock?.displayTime

function playbackMode(): Mode {
  if (!marketClock) return 'live'
  if (marketClock.displayTime !== marketClock.now) return 'seeking'
  // 每秒走完一个交易分钟时，上一轮报价数字还没滚完就会被打断。
  return marketClock.running && marketClock.speed >= 60 ? 'fast' : 'live'
}

/** 读取看板显示的时间，单位为毫秒。暂停时冻结，快进时显示目标，实时任务用 marketNow。 */
export function useDashboardTime() {
  const { pausedAt } = use(DashboardTiming)
  const simulated = useSyncExternalStore(marketClock?.subscribe ?? pausedSubscription, displayTime, displayTime)
  const [now, setNow] = useState(marketNow)
  useEffect(() => {
    if (pausedAt !== undefined || marketClock) return
    let timer: number
    function tick() {
      const current = marketNow()
      setNow(current)
      timer = window.setTimeout(tick, 1000 - (current % 1000))
    }
    timer = window.setTimeout(tick, 0)
    return () => window.clearTimeout(timer)
  }, [pausedAt])

  return { now: pausedAt ?? simulated ?? now, paused: pausedAt !== undefined }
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
  if (marketClock) return pausedSubscription()
  listeners.add(notify)
  if (listeners.size === 1) scheduleCheck()
  return () => {
    listeners.delete(notify)
    if (!listeners.size) clearTimeout(timer)
  }
}

/** 快进只在开始和结束时切换显示模式，报警订阅仍跟随每个市场分钟。 */
export function useDashboardMode(paused: boolean): Mode {
  const mode = useSyncExternalStore(marketClock?.subscribe ?? pausedSubscription, playbackMode, playbackMode)
  return paused ? 'paused' : mode
}

/** 实盘每 3 秒共用一次检查。模拟盘按画面时间检查，避免秒针先走导致旧画面短暂报延迟。 */
export function useMarketFlag<T extends boolean | string>(check: (now: number) => T) {
  const { pausedAt, frameAt } = use(DashboardTiming)
  const snapshot = () => check(pausedAt ?? frameAt ?? marketNow())
  return useSyncExternalStore(pausedAt === undefined ? subscribeMarketCheck : pausedSubscription, snapshot, snapshot)
}
