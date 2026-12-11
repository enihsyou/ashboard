import { useEffect, useState } from 'react'
import type { CSSProperties } from 'react'
import type { MarketSnapshot } from '../contract'
import { formatMarketTime } from '../presentation'

const secondsAt = (hour: number, minute: number) => hour * 3600 + minute * 60

export function MarketClock({ snapshot, demo }: { snapshot?: MarketSnapshot; demo: boolean }) {
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 1000)
    return () => window.clearInterval(timer)
  }, [])

  const iso = now.toISOString()
  const clock = formatMarketTime(iso)
  const [hour = 0, minute = 0, second = 0] = clock.split(':').map(Number)
  const seconds = secondsAt(hour, minute) + second
  const marketDate = new Date(now.getTime() + 8 * 3600_000).toISOString().slice(0, 10)
  const sameSession = snapshot?.trade_date === marketDate
  const deadlines = [
    { at: secondsAt(9, 30), color: 'open', active: snapshot?.phase === 'preopen' },
    { at: secondsAt(11, 30), color: 'close', active: sameSession && snapshot?.phase === 'open' },
    { at: secondsAt(13, 0), color: 'open', active: sameSession && snapshot?.phase === 'break' },
    { at: secondsAt(14, 57), color: 'close', active: sameSession && snapshot?.phase === 'open' },
  ]
  const warning = demo ? undefined : deadlines.find(({ at, active }) =>
    active && seconds >= at - 60 && seconds < at,
  )
  const open = sameSession && snapshot?.phase === 'open'
    && (seconds >= secondsAt(9, 30) && seconds < secondsAt(11, 30)
      || seconds >= secondsAt(13, 0) && seconds < secondsAt(15, 0))
  const collectedAt = open ? snapshot?.breadth.feed.as_of : undefined
  const updatedAt = collectedAt ?? snapshot?.turnover.feed.as_of
  const delay = !demo && collectedAt
    ? Math.max(0, Math.floor((now.getTime() - Date.parse(collectedAt)) / 1000))
    : null

  return (
    <>
      <span className="clock-time">
        <span className="clock-label">北京时间，查看选项</span>
        <time
          dateTime={iso}
          data-warning={warning?.color}
          style={warning && { '--clock-stroke': `${(seconds - warning.at + 60) / 59}px` } as CSSProperties}
        >
          {clock}
        </time>
      </span>
      {updatedAt && (
        <span className="clock-freshness" title={collectedAt ? '沪深京最近一次采集时间' : '沪深京最新分时数据时间'}>
          <time dateTime={updatedAt} aria-label={`最新数据 ${formatMarketTime(updatedAt)}`}>{formatMarketTime(updatedAt)}</time>
          {delay !== null && <span>延迟+{delay}秒</span>}
        </span>
      )}
    </>
  )
}
