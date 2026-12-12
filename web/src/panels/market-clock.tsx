import { useEffect, useState } from 'react'
import type { CSSProperties } from 'react'
import { formatMarketTime } from '../presentation'
import { marketSession, secondsAt } from '../market-session'

export function MarketClock({ connection }: { connection: 'connecting' | 'connected' | 'reconnecting' }) {
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 1000)
    return () => window.clearInterval(timer)
  }, [])

  const iso = now.toISOString()
  const clock = formatMarketTime(iso)
  const { label, seconds } = marketSession(now)
  const deadlines = [
    { at: secondsAt(9, 30), color: 'open', active: label === '待开盘' },
    { at: secondsAt(11, 30), color: 'close', active: label === '交易中' },
    { at: secondsAt(13, 0), color: 'open', active: label === '午间休市' },
    { at: secondsAt(14, 57), color: 'close', active: label === '交易中' },
  ]
  const warning = deadlines.find(({ at, active }) =>
    active && seconds >= at - 60 && seconds < at,
  )
  return (
    <>
      <span className="clock-time">
        <span className="clock-label">北京时间，显示设置</span>
        <time
          dateTime={iso}
          data-warning={warning?.color}
          style={warning && { '--clock-stroke': `${(seconds - warning.at + 60) / 59}px` } as CSSProperties}
        >
          {clock}
        </time>
      </span>
      {connection === 'reconnecting'
        ? <span className="clock-warning">行情重连中</span>
        : <span className="clock-status">{label}</span>}
    </>
  )
}
