import { ignoreKey } from '../keyboard-nav'
import { memo, use, useEffect, useMemo, useState, type Touch } from 'react'
import { QuoteSparkline } from '../charts'
import { timePositions } from '../charts/geometry'
import type { MarketSnapshot, Quote } from '../contract'
import { overseasIndexes } from '../index-catalog'
import { copy } from '../copy'
import { DashboardPausedAt } from '../dashboard-pause'
import { formatMarketTime } from '../presentation'
import { DelayClock } from './delay-clock'
import { IndexQuote } from './index-quote'

const beijingDate = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai', dateStyle: 'short' })
const rotationMs = 10_000

type Market = (typeof overseasIndexes)[number]

const MarketSlide = memo(function MarketSlide({ market, quote, switching }: {
  market: Market
  quote?: Quote
  switching: boolean
}) {
  const { name } = market
  const [chartReadyOnSwitch] = useState(() => switching && !!quote)
  const timeAxis = quote ? {
    sessions: 'sessions' in market ? market.sessions : quote.sessions,
    minutes: timePositions(quote.points),
  } : undefined
  const asOf = quote?.feed.as_of
  const timestamp = asOf ? `${beijingDate.format(new Date(asOf))} ${formatMarketTime(asOf)} 北京时间` : ''
  const headingDetails = [name, timestamp, quote?.feed.status === 'delayed' ? copy.status.delayed : ''].filter(Boolean)

  return (
    <div className="carousel-slide">
      <div className="index-quote-column">
        <h2 title={headingDetails.join(' · ')}>
          <span>{name}</span>
          {asOf && timeAxis && <DelayClock asOf={asOf} sessions={timeAxis.sessions} />}
        </h2>
        <IndexQuote quote={quote} fitRows />
      </div>
      <div className="index-chart carousel-chart" data-ready-on-switch={chartReadyOnSwitch}>
        <QuoteSparkline preset="spark" quote={quote} label={`${name}分时（北京时间）`} timeAxis={timeAxis} />
      </div>
    </div>
  )
})

export function OverseasCarousel({ snapshot, reviewing }: { snapshot?: MarketSnapshot; reviewing?: boolean }) {
  const markets = useMemo(() => reviewing
    ? overseasIndexes.filter(m => snapshot?.[m.source].some(q => q.symbol === m.symbol))
    : overseasIndexes, [reviewing, snapshot])
  const paused = use(DashboardPausedAt) !== undefined
  const [selection, setSelection] = useState<{ market: Market; direction: 'next' | 'previous' }>()
  const [switching, setSwitching] = useState(false)
  const [locked, setLocked] = useState(false)
  const [hovering, setHovering] = useState(false)
  const [keyboardFocus, setKeyboardFocus] = useState(false)
  const [touchStart, setTouchStart] = useState<Touch>()
  const current = selection?.market ?? markets[0]!
  const active = markets.indexOf(current)
  const rotating = markets.length > 1 && !locked && !paused && !hovering && !keyboardFocus && !touchStart
  const action = locked ? '恢复轮播' : '锁定当前指数'

  function step(delta: number) {
    const market = markets[(active + delta + markets.length) % markets.length]!
    setSelection({ market, direction: delta > 0 ? 'next' : 'previous' })
  }

  useEffect(() => {
    if (!rotating) return
    const timer = window.setTimeout(() => {
      setSelection({ market: markets[(active + 1) % markets.length]!, direction: 'next' })
    }, rotationMs)
    return () => window.clearTimeout(timer)
  }, [active, rotating, markets])

  return (
    <article
      className="index-tile index-carousel"
      aria-label={locked ? `海外市场行情，已锁定${current.name}` : '海外市场行情轮播'}
      title={`双击${action}`}
      tabIndex={0}
      data-switching={switching}
      onBlur={() => setSwitching(false)}
      onKeyDown={event => {
        if (event.target !== event.currentTarget || ignoreKey(event.nativeEvent)) return
        setKeyboardFocus(true)
        const key = event.key
        if (key === 'Enter') setSwitching(true)
        else if (key === ' ') {
          if (!event.repeat) setLocked(value => !value)
        } else if (key === '[' || (switching && key === 'ArrowLeft')) step(-1)
        else if (key === ']' || (switching && key === 'ArrowRight')) step(1)
        else if (switching && key === 'Escape') setSwitching(false)
        else if (!switching || (key !== 'ArrowUp' && key !== 'ArrowDown')) return
        event.preventDefault()
      }}
      onDoubleClick={event => {
        // A chart click focuses the plot, which would keep rotation paused after unlocking.
        event.currentTarget.querySelector<HTMLElement>('.charts-plot:focus')?.blur()
        setLocked(value => !value)
      }}
      onPointerEnter={(event) => { if (event.pointerType === 'mouse') setHovering(true) }}
      onPointerLeave={() => setHovering(false)}
      onTouchStart={event => setTouchStart(event.touches.length === 1 ? event.touches[0] : undefined)}
      onTouchCancel={() => setTouchStart(undefined)}
      onTouchEnd={event => {
        setTouchStart(undefined)
        const end = event.changedTouches[0]
        if (!touchStart || !end || event.touches.length) return
        const dx = end.clientX - touchStart.clientX
        const dy = end.clientY - touchStart.clientY
        if (Math.abs(dx) < 40 || Math.abs(dx) <= Math.abs(dy)) return

        // A swipe across the plot should neither pin a tip nor leave rotation paused.
        event.preventDefault()
        event.currentTarget.querySelector<HTMLElement>('.charts-plot:focus')?.blur()
        step(dx < 0 ? 1 : -1)
      }}
      onFocusCapture={(event) => setKeyboardFocus(event.target.matches(':focus-visible, .charts-plot'))}
      onBlurCapture={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setKeyboardFocus(false)
      }}
    >
      <div className="carousel-viewport" data-direction={selection?.direction}>
        <MarketSlide key={current.symbol} market={current}
          quote={snapshot?.[current.source].find(item => item.symbol === current.symbol)} switching={!!selection} />
      </div>
      <div className="carousel-segments" role="group" aria-label="切换海外市场">
        {markets.map((item, index) => (
          <button tabIndex={-1} key={item.symbol} type="button" aria-pressed={item === current}
            aria-label={item === current ? `${item.name}，${action}` : item.name}
            title={item === current ? `${item.name} · 双击${action}` : item.name}
            onClick={event => {
              if (item !== current) setSelection({ market: item, direction: index > active ? 'next' : 'previous' })
              else if (event.detail === 0) setLocked(value => !value)
            }}>
            {item === current && locked && (
              <svg className="carousel-pin" width="12" height="12" viewBox="0 0 12 12"
                fill="currentColor" aria-hidden="true">
                <path d="M3 1h6v1H8v3l2 2H6.75L6 11l-.75-4H2l2-2V2H3Z" />
              </svg>
            )}
          </button>
        ))}
      </div>
    </article>
  )
}
