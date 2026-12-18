import { marketNow } from './market-time.ts'
import { createContext, use, useEffect, useState, useSyncExternalStore } from 'react'

export const DashboardPausedAt = createContext<number | undefined>(undefined)

export function useDashboardTime() {
  const pausedAt = use(DashboardPausedAt)
  const [now, setNow] = useState(marketNow)
  useEffect(() => {
    if (pausedAt !== undefined) return
    let timer: number
    function tick() {
      const current = marketNow()
      setNow(current)
      timer = window.setTimeout(tick, 1000 - current % 1000)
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
  timer = setTimeout(() => {
    listeners.forEach(notify => notify())
    if (listeners.size) scheduleCheck()
  }, checkPeriod - marketNow() % checkPeriod)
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

export function useMarketFlag(check: (now: number) => boolean) {
  const pausedAt = use(DashboardPausedAt)
  const snapshot = () => check(pausedAt ?? marketNow())
  return useSyncExternalStore(pausedAt === undefined ? subscribeMarketCheck : pausedSubscription, snapshot, snapshot)
}
