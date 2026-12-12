import { useEffect, useState } from 'react'
import { Sparkline } from '../charts'
import { timePositions } from '../charts/geometry'
import type { MarketSnapshot } from '../contract'
import { copy } from '../copy'
import { formatMarketTime } from '../presentation'
import { DelayClock } from './delay-clock'
import { IndexQuote } from './index-quote'

const markets = [
  { symbol: 'HZ5017', name: '恒生科技' },
  { symbol: 'N225', name: '日经 225' },
  { symbol: 'KS11', name: '韩国 KOSPI' },
  { symbol: 'TWII', name: '台湾加权' },
] as const
const beijingDate = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai', dateStyle: 'short' })
const hongKongSessions = [[570, 720], [780, 970]] as const
const rotationMs = 10_000

type Market = (typeof markets)[number]

function MarketSlide({ market, snapshot, switching }: {
  market: Market
  snapshot?: MarketSnapshot
  switching: boolean
}) {
  const { symbol, name } = market
  const isHongKong = symbol === 'HZ5017'
  const quote = (isHongKong ? snapshot?.indexes : snapshot?.apac)
    ?.find((item) => item.symbol === symbol)
  const [chartReadyOnSwitch] = useState(() => switching && !!quote)
  const timeAxis = quote ? {
    sessions: isHongKong ? hongKongSessions : quote.sessions,
    minutes: timePositions(quote.points),
  } : undefined
  const asOf = quote?.feed.as_of
  const timestamp = asOf ? `${beijingDate.format(new Date(asOf))} ${formatMarketTime(asOf)} 北京时间` : ''
  const headingDetails = [name, timestamp, quote?.feed.status === 'delayed' ? copy.status.delayed : ''].filter(Boolean)

  return (
    <div className="carousel-slide">
      <div className="carousel-quote">
        <h2 title={headingDetails.join(' · ')}>
          <span>{name}</span>
          {asOf && timeAxis && <DelayClock asOf={asOf} sessions={timeAxis.sessions} />}
        </h2>
        <IndexQuote quote={quote} fitPrice />
      </div>
      <div className="index-chart carousel-chart" data-ready-on-switch={chartReadyOnSwitch}>
        <Sparkline points={quote?.points ?? []} previousClose={quote?.previous_close}
          chartState={quote?.chart_state ?? 'loading'} label={`${name}分时（北京时间）`} timeAxis={timeAxis} />
      </div>
    </div>
  )
}

export function OverseasCarousel({ snapshot }: { snapshot?: MarketSnapshot }) {
  const [selection, setSelection] = useState<{ market: Market; direction: 'next' | 'previous' }>()
  const [hovering, setHovering] = useState(false)
  const [keyboardFocus, setKeyboardFocus] = useState(false)
  const current = selection?.market ?? markets[0]
  const active = markets.indexOf(current)

  useEffect(() => {
    if (hovering || keyboardFocus) return
    const timer = window.setTimeout(() => {
      setSelection({ market: markets[(active + 1) % markets.length]!, direction: 'next' })
    }, rotationMs)
    return () => window.clearTimeout(timer)
  }, [active, hovering, keyboardFocus])

  return (
    <article
      className="index-tile index-carousel"
      aria-label="海外市场行情轮播"
      onPointerEnter={(event) => { if (event.pointerType === 'mouse') setHovering(true) }}
      onPointerLeave={() => setHovering(false)}
      onFocusCapture={(event) => setKeyboardFocus(event.target.matches(':focus-visible, .charts-plot'))}
      onBlurCapture={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setKeyboardFocus(false)
      }}
    >
      <div className="carousel-viewport" data-direction={selection?.direction}>
        <MarketSlide key={current.symbol} market={current} snapshot={snapshot} switching={!!selection} />
      </div>
      <div className="carousel-segments" role="group" aria-label="切换海外市场">
        {markets.map((item) => (
          <button key={item.symbol} type="button" aria-pressed={item === current}
            aria-label={item.name} title={item.name} onClick={() => {
              if (item !== current) setSelection({ market: item, direction: markets.indexOf(item) > active ? 'next' : 'previous' })
            }}>
            {item === current && !hovering && !keyboardFocus &&
              <span className="carousel-progress" style={{ animationDuration: `${rotationMs}ms` }} />}
          </button>
        ))}
      </div>
    </article>
  )
}
