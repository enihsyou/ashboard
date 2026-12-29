import { copy } from '../copy'
import type { Connection } from '../market/market-stream'
import { useDashboardTime } from '../dashboard-view'
import { formatMarketTime } from '../presentation'
import { marketSession, sessionLabels } from '../market/market-session'
import { useCountdownSound } from './use-countdown-sound'

export function MarketClock({ connection }: { connection: Connection }) {
  const { now: timestamp, paused } = useDashboardTime()
  const now = new Date(timestamp)
  const iso = now.toISOString()
  const clock = formatMarketTime(iso)
  const session = marketSession(now)
  const warning = paused ? undefined : session.warning
  const remaining = warning?.remaining ?? 0
  useCountdownSound(warning ? timestamp + remaining * 1000 - (timestamp % 1000) : undefined, warning?.color)
  return (
    <>
      <span className='clock-time'>
        <span className='clock-label'>北京时间</span>
        <time
          dateTime={iso}
          data-warning={warning?.color}
          style={
            warning && {
              fontWeight: 600 + Math.min(50, 60 - remaining) * 2,
              // Aim one tick ahead so the fill reaches the right edge at the deadline.
              backgroundPositionX: `${Math.min(100, (remaining - 1) * 10)}%`,
            }
          }
        >
          {clock}
        </time>
      </span>
      {paused ? (
        <span className='clock-status'>已暂停</span>
      ) : connection === 'reconnecting' ? (
        <span className='clock-warning'>重连中</span>
      ) : (
        <>
          <span className='clock-status clock-phase'>{sessionLabels[session.phase]}</span>
          <span className='clock-warning clock-delay'>{copy.delayed}</span>
        </>
      )}
    </>
  )
}
