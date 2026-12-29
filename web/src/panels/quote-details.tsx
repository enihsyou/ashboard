import { copy } from '../copy'
import type { CSSProperties } from 'react'
import type { SecurityQuote } from '../contract'
import { formatAmount } from '../market/amount'
import { formatDelta, formatPercent, tone } from '../presentation'

export function QuoteDetails({
  id,
  quote,
  className,
  style,
}: {
  id: string
  quote?: SecurityQuote | null
  className: string
  style?: CSSProperties
}) {
  return (
    <dl className={`quote-detail ${className}`} id={id} style={style}>
      <dt>当日涨跌幅</dt>
      <dd className={tone(quote?.change_pct)}>{formatDelta(quote?.change_pct, '%')}</dd>
      <dt>涨跌额</dt>
      <dd className={tone(quote?.change)}>{formatDelta(quote?.change)}</dd>
      <dt>{copy.turnover}</dt>
      <dd>{formatAmount(quote?.amount)}</dd>
      {quote?.turnover_pct != null && (
        <>
          <dt>换手率</dt>
          <dd>{formatPercent(quote.turnover_pct)}</dd>
        </>
      )}
    </dl>
  )
}
