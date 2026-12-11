import { useEffect, useState } from 'react'
import { minuteOfDay, type MarketTimeAxis } from '../charts/geometry'
import { formatMarketTime } from '../presentation'

const mainlandSessions = [[570, 690], [780, 900]] as const

export function DelayClock({ asOf, sessions = mainlandSessions }: {
  asOf: string
  sessions?: MarketTimeAxis['sessions']
}) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1_000)
    return () => window.clearInterval(timer)
  }, [])

  const delayed = now - Date.parse(asOf) > 60_000
  if (!delayed) return null

  const weekday = new Date(now + 8 * 3600_000).getUTCDay()
  const minute = minuteOfDay(formatMarketTime(new Date(now).toISOString()))
  if (weekday === 0 || weekday === 6 || !sessions.some(([start, end]) => minute >= start && minute < end)) return null

  return <span className="delay-clock" role="img" aria-label="行情延迟"
    title={`行情延迟，数据截至 ${formatMarketTime(asOf)}（北京时间）`} />
}
