import { createContext, use, useEffect, useState } from 'react'

export const DashboardPausedAt = createContext<number | undefined>(undefined)

export function useDashboardTime() {
  const pausedAt = use(DashboardPausedAt)
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (pausedAt !== undefined) return
    const tick = () => setNow(Date.now())
    const refresh = window.setTimeout(tick, 0)
    const timer = window.setInterval(tick, 1000)
    return () => {
      window.clearTimeout(refresh)
      window.clearInterval(timer)
    }
  }, [pausedAt])

  return { now: pausedAt ?? now, paused: pausedAt !== undefined }
}
