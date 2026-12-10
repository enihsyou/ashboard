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

  return (
    <button
      type="button"
      className="market-clock"
      title="北京时间 · 看板选项"
      aria-label={`北京时间 ${clock}，看板选项`}
      aria-controls="market-header"
      onClick={(event) => event.currentTarget.focus()}
    >
      <time
        dateTime={iso}
        data-warning={warning?.color}
        style={warning && { '--clock-stroke': `${(seconds - warning.at + 60) / 59}px` } as CSSProperties}
      >
        {clock}
      </time>
    </button>
  )
}
