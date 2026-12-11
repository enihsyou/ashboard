import { useId, useLayoutEffect, useRef } from 'react'
import { Sparkline } from '../charts'
import type { LoadState, Quote, Rankings } from '../contract'
import { copy } from '../copy'
import { feedLabel, formatAmount, formatDelta, formatPercent, tone } from '../presentation'
import { Empty, Panel } from './shared'

function RankRow({
  quote,
  rank,
  direction,
}: {
  quote: Quote
  rank: number
  direction: 'positive' | 'negative'
}) {
  const detailsId = useId()
  return (
    <li className="rank-row" data-symbol={quote.symbol} tabIndex={0} aria-describedby={detailsId}>
      <span className={direction} aria-hidden="true">{rank}</span>
      <span className="rank-name" title={quote.name}>{quote.name}</span>
      <div className="rank-chart">
        <Sparkline
          points={quote.points}
          chartState={quote.chart_state}
          previousClose={quote.previous_close}
          label={`${quote.name}分时`}
          compact
          session="mainland"
        />
      </div>
      <strong className={tone(quote.speed_pct)}>{formatDelta(quote.speed_pct, '%')}</strong>
      <span className={`rank-change ${tone(quote.change_pct)}`}>{formatDelta(quote.change_pct, '%')}</span>
      <dl className="rank-detail" id={detailsId}>
        <dt>当日涨跌幅</dt><dd className={tone(quote.change_pct)}>{formatDelta(quote.change_pct, '%')}</dd>
        <dt>涨跌额</dt><dd className={tone(quote.change)}>{formatDelta(quote.change)}</dd>
        <dt>成交额</dt><dd>{formatAmount(quote.amount)}</dd>
        <dt>实际换手率</dt><dd>{formatPercent(quote.actual_turnover_pct)}</dd>
      </dl>
    </li>
  )
}

function RankGroup({
  title,
  direction,
  rows,
  state,
}: {
  title: string
  direction: 'positive' | 'negative'
  rows?: Quote[]
  state?: LoadState
}) {
  const list = useRef<HTMLOListElement>(null)
  const previousPositions = useRef<Map<string, { index: number; top: number }>>(undefined)
  const displayed = rows?.slice(0, 5) ?? []
  const reversed = direction === 'negative'
  if (reversed) displayed.reverse()

  useLayoutEffect(() => {
    if (!rows) return
    const items = Array.from(list.current?.querySelectorAll<HTMLLIElement>('[data-symbol]') ?? [])
    const listTop = items[0]?.offsetTop ?? 0
    const previous = previousPositions.current
    // Measure layout positions so a running animation does not affect the next snapshot.
    const positions = new Map(items.map((item, index) => [item.dataset.symbol!, {
      index,
      top: item.offsetTop - listTop,
    }]))
    previousPositions.current = positions
    if (!previous || matchMedia('(prefers-reduced-motion: reduce)').matches) return

    for (const [index, item] of items.entries()) {
      const symbol = item.dataset.symbol!
      const before = previous.get(symbol)
      if (before?.index === index) continue

      const distance = before ? before.top - positions.get(symbol)!.top : -5
      if (distance === 0) continue
      item.getAnimations().forEach((animation) => animation.cancel())
      item.animate([
        { opacity: before ? 1 : 0.55, transform: `translateY(${distance}px)` },
        { opacity: 1, transform: 'translateY(0)' },
      ], { duration: before ? 240 : 420, easing: 'ease-out' })
    }
  }, [rows])

  return (
    <section className="rank-group" aria-label={title}>
      {displayed.length ? (
        <ol className="rank-list" ref={list} role="list">
          {displayed.map((quote, index) => (
            <RankRow key={quote.symbol} quote={quote}
              rank={reversed ? displayed.length - index : index + 1} direction={direction} />
          ))}
        </ol>
      ) : <Empty state={state} />}
    </section>
  )
}

export function RankingsPanel({ data }: { data?: Rankings }) {
  const hasRows = Boolean(data?.rising.length || data?.falling.length)
  return (
    <Panel
      title={<span title={feedLabel(data?.feed) || undefined}>{copy.rates.title}</span>}
      feed={data?.feed}
      delayAsOf={hasRows ? data?.feed.as_of : undefined}
      meta={hasRows ? '' : undefined}
      headerEnd={hasRows && (
        <>
          <span className="rank-column" aria-hidden="true">涨速</span>
          <span className="rank-column" aria-hidden="true">涨跌幅</span>
        </>
      )}
      className="rankings-panel"
    >
      <RankGroup title={copy.rates.topGainers} direction="positive" rows={data?.rising} state={data?.rising_state} />
      <RankGroup title={copy.rates.topLosers} direction="negative" rows={data?.falling} state={data?.falling_state} />
    </Panel>
  )
}
