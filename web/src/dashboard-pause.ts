import { marketNow } from './market-time.ts'
import { createContext, use, useEffect, useState } from 'react'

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
