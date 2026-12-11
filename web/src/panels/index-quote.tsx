import type { Quote } from '../contract'
import { formatDelta, formatPrice, tone } from '../presentation'
import { useNumberFlash } from '../use-number-flash'

export function IndexQuote({ quote }: { quote?: Quote }) {
  const price = quote?.price
  const displayed = formatPrice(price)
  const numbers = useNumberFlash<HTMLDivElement>(price, displayed, true)

  return (
    <div className={`index-meta ${tone(quote?.change_pct)}`} ref={numbers}>
      <strong className="index-price">{displayed}</strong>
      <span className="index-change">
        <span>{formatDelta(quote?.change_pct, '%')}</span>
        {quote?.change != null && <span>{formatDelta(quote.change)}</span>}
      </span>
    </div>
  )
}
