import { StockName } from '../StockChart'
import { memo, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useStockView } from '../use-stock-view'
import { StockSparkline } from './stock-sparkline'
import type { LoadState, Rank, Rankings } from '../contract'
import { copy } from '../copy'
import { feedLabel, formatDelta, tone } from '../presentation'
import { QuoteDetails } from './quote-details'
import { Empty, OpeningEmpty, Panel } from './shared'
import type { WatchStock } from './watchlist'

function RankRow({
  quote, day, live, active, onFocus,
  rank,
  watched,
}: {
  live: boolean
  day?: string | null
  active: boolean
  onFocus: () => void
  quote: Rank
  rank: number
  watched: boolean
}) {
  const detailsId = useId()
  const view = useStockView(day, quote.symbol)
  const current = view?.quote
  return (
    <li className="rank-row" tabIndex={active ? 0 : -1} onFocus={onFocus} aria-describedby={detailsId}>
      <span className="neutral" aria-hidden="true">{rank}</span>
      <StockName tabIndex={-1} symbol={quote.symbol} name={quote.name} className={`rank-name${watched ? ' watched-name' : ''}`} />
      <StockSparkline source="rankings" key={day + quote.symbol} className="rank-chart" tradeDate={day} live={live} symbol={quote.symbol} name={quote.name} />
      <strong className={`rank-speed ${tone(quote.speed_pct)}`}>{formatDelta(quote.speed_pct, '%')}</strong>
      <span className={`rank-change ${tone(current?.change_pct)}`}>{formatDelta(current?.change_pct, '%')}</span>
      <QuoteDetails id={detailsId} className="rank-detail" quote={current} />
    </li>
  )
}

function RankGroup({
  title, day, live, offset, active, onFocus,
  direction,
  rows,
  state,
  watchlist,
}: {
  live: boolean
  day?: string | null
  offset: number
  active: number
  onFocus: (index: number) => void
  title: string
  direction: 'positive' | 'negative'
  rows?: Rank[]
  state?: LoadState
  watchlist: WatchStock[]
}) {
  const list = useRef<HTMLOListElement>(null)
  const previousSymbols = useRef<string[]>([])
  const reversed = direction === 'negative'
  const displayed = useMemo(() => {
    const top = rows?.slice(0, 5) ?? []
    return reversed ? top.reverse() : top
  }, [rows, reversed])

  useLayoutEffect(() => {
    const previous = previousSymbols.current
    const symbols = displayed.map((quote) => quote.symbol)
    previousSymbols.current = symbols
    if (!previous.length || matchMedia('(prefers-reduced-motion: reduce)').matches) return

    symbols.forEach((symbol, index) => {
      if (previous[index] === symbol) return
      list.current?.children[index]?.animate(
        [{ backgroundColor: 'var(--surface-alt)', opacity: .65 }, { backgroundColor: 'transparent', opacity: 1 }],
        { duration: 240, easing: 'ease-out' },
      )
    })
  }, [displayed])

  return (
    <section className="rank-group" aria-label={title}>
      {displayed.length ? (
        <ol className="rank-list" ref={list} role="list">
          {displayed.map((quote, index) => (
            <RankRow day={day} live={live} key={index} quote={quote}
              active={active === offset + index} onFocus={() => onFocus(offset + index)}
              rank={reversed ? displayed.length - index : index + 1}
              watched={watchlist.some((stock) => stock.symbol === quote.symbol)} />
          ))}
        </ol>
      ) : <Empty state={state} />}
    </section>
  )
}

export const RankingsPanel = memo(function RankingsPanel({ data, watchlist, day, live }: { live: boolean; day?: string | null; data?: Rankings; watchlist: WatchStock[] }) {
  const [position, setPosition] = useState(0)
  const rising = Math.min(5, data?.rising.length ?? 0)
  const count = rising + Math.min(5, data?.falling.length ?? 0)
  const hasRows = count > 0
  const active = Math.min(position, count - 1)
  const groups = <>
    <RankGroup offset={0} active={active} onFocus={setPosition}
      day={day} live={live} title={copy.rates.topGainers} direction="positive" rows={data?.rising} state={data?.rising_state} watchlist={watchlist} />
    <RankGroup offset={rising} active={active} onFocus={setPosition}
      day={day} live={live} title={copy.rates.topLosers} direction="negative" rows={data?.falling} state={data?.falling_state} watchlist={watchlist} />
  </>
  return (
    <Panel
      title={<span title={feedLabel(data?.feed) || undefined}>{copy.rates.title}</span>}
      feed={data?.feed}
      delayAsOf={hasRows ? data?.feed.as_of : undefined}
      meta={hasRows ? '' : undefined}
      headerEnd={hasRows && (
        <>
          <span className="rank-column rank-speed" aria-hidden="true">涨速</span>
          <span className="rank-column" aria-hidden="true">涨跌幅</span>
        </>
      )}
      className="rankings-panel"
    >
      {hasRows ? groups : <OpeningEmpty>{groups}</OpeningEmpty>}
    </Panel>
  )
})
