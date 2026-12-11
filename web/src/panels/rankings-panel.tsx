import { useId } from 'react'
import { Sparkline } from '../charts'
import type { Feed, Quote, Rankings } from '../contract'
import { copy } from '../copy'
import { formatAmount, formatDelta, formatPercent, formatPrice, tone } from '../presentation'
import { useNumberFlash } from '../use-number-flash'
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
  const price = formatPrice(quote.price)
  const priceRef = useNumberFlash<HTMLSpanElement>(quote.price, price, true)
  return (
    <li className="rank-row" tabIndex={0} aria-describedby={detailsId}>
      <span className={direction} aria-hidden="true">{rank}</span>
      <span className="rank-name" title={quote.name}>{quote.name}</span>
      <div className="rank-chart">
        <Sparkline
          points={quote.points}
          previousClose={quote.previous_close}
          label={`${quote.name}分时`}
          compact
          session="mainland"
        />
      </div>
      <strong className={tone(quote.speed_pct)}>{formatDelta(quote.speed_pct, '%')}</strong>
      <span className="rank-price" ref={priceRef}>{price}</span>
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
  feed,
}: {
  title: string
  direction: 'positive' | 'negative'
  rows?: Quote[]
  feed?: Feed
}) {
  return (
    <section className="rank-group" aria-label={title}>
      {rows?.length ? (
        <ol className="rank-list" role="list">
          {rows.slice(0, 5).map((quote, index) => (
            <RankRow key={quote.symbol} quote={quote} rank={index + 1} direction={direction} />
          ))}
        </ol>
      ) : <Empty feed={feed} />}
    </section>
  )
}

export function RankingsPanel({ data }: { data?: Rankings }) {
  return (
    <Panel title={copy.rates.title} feed={data?.feed} className="rankings-panel">
      {Boolean(data?.rising.length || data?.falling.length) && (
        <div className="rank-columns" aria-hidden="true">
          <span /> <span /> <span /> <span>涨速</span> <span>现价</span> <span>涨跌幅</span>
        </div>
      )}
      <RankGroup title={copy.rates.topGainers} direction="positive" rows={data?.rising} feed={data?.feed} />
      <RankGroup title={copy.rates.topLosers} direction="negative" rows={data?.falling} feed={data?.feed} />
    </Panel>
  )
}
