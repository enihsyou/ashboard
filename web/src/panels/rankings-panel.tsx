import { useId } from 'react'
import { Sparkline } from '../charts'
import type { Feed, Quote, Rankings } from '../contract'
import { copy } from '../copy'
import { formatAmount, formatDelta, formatPercent, formatPrice, tone } from '../presentation'
import { Empty, Panel } from './shared'

function RankRow({ quote }: { quote: Quote }) {
  const detailsId = useId()
  return (
    <li className="rank-row" tabIndex={0} aria-describedby={detailsId}>
      <span className="rank-name">{quote.name}</span>
      <strong className={tone(quote.speed_pct)}>{formatDelta(quote.speed_pct, '%')}</strong>
      <span className="rank-price">{formatPrice(quote.price)}</span>
      <span className={tone(quote.change_pct)}>{formatDelta(quote.change_pct, '%')}</span>
      <div className="rank-chart">
        <Sparkline
          points={quote.points}
          previousClose={quote.previous_close}
          label={`${quote.name}分时`}
          compact
          mainland
        />
      </div>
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
    <section className="rank-group">
      <h3 className={direction}>{title}</h3>
      {rows?.length ? (
        <ol className="rank-list">
          {rows.slice(0, 5).map((quote) => <RankRow key={quote.symbol} quote={quote} />)}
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
          <span /> <span>涨速</span> <span>现价</span> <span>涨跌幅</span>
        </div>
      )}
      <RankGroup title={copy.rates.topGainers} rows={data?.rising} feed={data?.feed} direction="positive" />
      <RankGroup title={copy.rates.topLosers} rows={data?.falling} feed={data?.feed} direction="negative" />
    </Panel>
  )
}
