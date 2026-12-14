import type { Connection } from '../market-stream'
import { useDashboardTime } from '../dashboard-pause'
import { formatMarketTime } from '../presentation'
import { marketSession, secondsAt } from '../market-session'

export function MarketClock({ connection }: { connection: Connection }) {
  const { now: timestamp, paused } = useDashboardTime()
  const now = new Date(timestamp)
  const iso = now.toISOString()
  const clock = formatMarketTime(iso)
  const { label, seconds } = marketSession(now)
  const deadlines = [
    { at: secondsAt(9, 30), color: 'open', active: label === '待开盘' },
    { at: secondsAt(11, 30), color: 'close', active: label === '交易中' },
    { at: secondsAt(13, 0), color: 'open', active: label === '午间休市' },
    { at: secondsAt(14, 57), color: 'close', active: label === '交易中' },
  ]
  const warning = !paused ? deadlines.find(({ at, active }) =>
    active && seconds >= at - 60 && seconds < at,
  ) : undefined
  const remaining = warning ? warning.at - seconds : 0
  return (
    <>
      <span className="clock-time">
        <span className="clock-label">北京时间</span>
        <time
          dateTime={iso}
          data-warning={warning?.color}
          style={warning && {
            fontWeight: 600 + Math.min(50, 60 - remaining) * 2,
            // Aim one tick ahead so the fill reaches the right edge at the deadline.
            backgroundPositionX: `${Math.min(100, (remaining - 1) * 10)}%`,
          }}
        >
          {clock}
        </time>
      </span>
      {paused ? <span className="clock-status">已暂停</span> : connection === 'reconnecting'
        ? <span className="clock-warning">行情重连中</span>
        : <span className="clock-status">{label}</span>}
    </>
  )
}
