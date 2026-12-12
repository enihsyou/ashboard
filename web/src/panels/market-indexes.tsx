import { secondaryIndexes } from '../index-catalog'
import { copy } from '../copy'
import { QuoteSparkline } from '../charts'
import type { MarketSnapshot } from '../contract'
import { oldestQuoteTimestamp } from '../presentation'
import { DelayClock } from './delay-clock'
import { IndexQuote } from './index-quote'
import { OverseasCarousel } from './overseas-carousel'

export function MarketIndexes({ snapshot, reviewing }: { reviewing?: boolean; snapshot?: MarketSnapshot }) {
  return (
    <section className="index-grid" aria-label="核心指数">
      {secondaryIndexes.map(({ symbol, name }) => {
        const quote = snapshot?.indexes.find((quote) => quote.symbol === symbol)
        const asOf = oldestQuoteTimestamp(quote)
        return (
          <article className="index-tile" key={symbol}>
            <div>
              <h2>{name}{asOf && <DelayClock asOf={asOf} />}</h2>
              <IndexQuote quote={quote} fitPrice />
            </div>
            <div className="index-chart">
              {reviewing && !quote?.points.length
                ? <div className="empty-state">{copy.status.historyUnavailable}</div>
                : <QuoteSparkline quote={quote} label={`${name}分时`} session="mainland" />}
            </div>
          </article>
        )
      })}
      {reviewing ? (
        <article className="index-tile">
          <div className="carousel-quote">
            <h2><span>海外指数</span></h2>
            <IndexQuote fitPrice />
          </div>
          <div className="index-chart empty-state">{copy.status.historyUnavailable}</div>
        </article>
      ) : <OverseasCarousel snapshot={snapshot} />}
    </section>
  )
}
