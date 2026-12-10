import { Sparkline } from '../charts'
import type { Anomaly, Quote } from '../contract'
import { formatDelta, formatPrice, quoteFeedLabel, tone } from '../presentation'

const indexNames = ['上证指数', '创业板指', '科创50', '恒生科技']

export function MarketIndexes({
  quotes,
  boardEvents,
}: {
  quotes?: Quote[]
  boardEvents: Anomaly[]
}) {
  return (
    <section className="index-grid" aria-label="核心指数">
      {indexNames.map((name, index) => {
        const quote = quotes?.[index]
        const status = index === 3 ? quoteFeedLabel(quote?.feed) : ''
        return (
          <article className="index-tile" key={name}>
            <div>
              <h2>{name}{status && <span className="index-status">{status}</span>}</h2>
              <div className={`index-meta ${tone(quote?.change_pct)}`}>
                <strong className="index-price">{formatPrice(quote?.price)}</strong>
                <span className="index-change">
                  <span>{formatDelta(quote?.change_pct, '%')}</span>
                  {quote?.change != null && <span>{formatDelta(quote.change)}</span>}
                </span>
              </div>
            </div>
            <div className="index-chart">
              <Sparkline
                points={quote?.points ?? []}
                previousClose={quote?.previous_close}
                label={`${name}分时`}
                annotations={index === 0 ? boardEvents : undefined}
                mainland={index < 3}
                showVolume
                currency={quote?.currency}
              />
            </div>
          </article>
        )
      })}
    </section>
  )
}
