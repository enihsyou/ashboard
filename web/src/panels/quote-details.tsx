import type { CSSProperties } from 'react'
import type { StockQuote } from '../contract'
import { formatAmount, formatDelta, formatPercent, tone } from '../presentation'

export function QuoteDetails({ id, quote, className, style }: {
  id: string
  quote?: StockQuote | null
  className: string
  style?: CSSProperties
}) {
  return <dl className={`quote-detail ${className}`} id={id} style={style}>
    <dt>当日涨跌幅</dt><dd className={tone(quote?.change_pct)}>{formatDelta(quote?.change_pct, '%')}</dd>
    <dt>涨跌额</dt><dd className={tone(quote?.change)}>{formatDelta(quote?.change)}</dd>
    <dt>成交额</dt><dd>{formatAmount(quote?.amount)}</dd>
    <dt>实际换手率</dt><dd>{formatPercent(quote?.actual_turnover_pct)}</dd>
  </dl>
}
