import { StockName } from '../StockChart'
import { memo, useId, useLayoutEffect, useMemo, useRef } from 'react'
import { useStockView } from '../use-stock-view'
import { Sparkline } from '../charts'
import type { LoadState, RankedQuote, Rankings } from '../contract'
import { copy } from '../copy'
import { feedLabel, formatDelta, tone } from '../presentation'
import { QuoteDetails } from './quote-details'
import { Empty, OpeningEmpty, Panel } from './shared'
import type { WatchStock } from './watchlist'

function RankRow({
  quote, day,
  rank,
  watched,
}: {
  day?: string | null
  quote: RankedQuote
  rank: number
  watched: boolean
}) {
  const detailsId = useId()
  const view = useStockView(day, quote.symbol, quote)
  const current = view?.quote ?? quote
  return (
    <li className="rank-row" tabIndex={0} aria-describedby={detailsId}>
      <span className="neutral" aria-hidden="true">{rank}</span>
      <StockName symbol={quote.symbol} name={quote.name} className={`rank-name${watched ? ' watched-name' : ''}`} />
      <div className="rank-chart">
        <Sparkline preset="compact" points={view?.points ?? quote.points} previousClose={view?.previousClose ?? quote.previous_close}
          chartState={view?.points.length ? 'ready' : quote.chart_state} label={`${quote.name}分时`} session="mainland" />
      </div>
      <strong className={`rank-speed ${tone(quote.speed_pct)}`}>{formatDelta(quote.speed_pct, '%')}</strong>
      <span className={`rank-change ${tone(current.change_pct)}`}>{formatDelta(current.change_pct, '%')}</span>
      <QuoteDetails id={detailsId} className="rank-detail" quote={current} />
    </li>
  )
}

function RankGroup({
  title, day,
  direction,
  rows,
  state,
  watchlist,
}: {
  day?: string | null
  title: string
  direction: 'positive' | 'negative'
  rows?: RankedQuote[]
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
            <RankRow day={day} key={quote.symbol} quote={quote}
              rank={reversed ? displayed.length - index : index + 1}
              watched={watchlist.some((stock) => stock.symbol === quote.symbol)} />
          ))}
        </ol>
      ) : <Empty state={state} />}
    </section>
  )
}

export const RankingsPanel = memo(function RankingsPanel({ data, watchlist, day }: { day?: string | null; data?: Rankings; watchlist: WatchStock[] }) {
  const hasRows = Boolean(data?.rising.length || data?.falling.length)
  const groups = <>
    <RankGroup day={day} title={copy.rates.topGainers} direction="positive" rows={data?.rising} state={data?.rising_state} watchlist={watchlist} />
    <RankGroup day={day} title={copy.rates.topLosers} direction="negative" rows={data?.falling} state={data?.falling_state} watchlist={watchlist} />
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
