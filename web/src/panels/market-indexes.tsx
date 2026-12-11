import { Sparkline } from '../charts'
import type { MarketSnapshot } from '../contract'
import { oldestQuoteTimestamp } from '../presentation'
import { DelayClock } from './delay-clock'
import { IndexQuote } from './index-quote'
import { OverseasCarousel } from './overseas-carousel'

const indexes = [
  { symbol: 'sz399001', name: '深证成指' },
  { symbol: 'sz399006', name: '创业板指' },
  { symbol: 'sh000688', name: '科创50' },
]

export function MarketIndexes({ snapshot }: { snapshot?: MarketSnapshot }) {
  return (
    <section className="index-grid" aria-label="核心指数">
      {indexes.map(({ symbol, name }) => {
        const quote = snapshot?.indexes.find((quote) => quote.symbol === symbol)
        const asOf = oldestQuoteTimestamp(quote)
        return (
          <article className="index-tile" key={symbol}>
            <div>
              <h2>{name}{asOf && <DelayClock asOf={asOf} />}</h2>
              <IndexQuote quote={quote} fitPrice />
            </div>
            <div className="index-chart">
              <Sparkline
                points={quote?.points ?? []}
                chartState={quote?.chart_state ?? 'loading'}
                previousClose={quote?.previous_close}
                label={`${name}分时`}
                session="mainland"
              />
            </div>
          </article>
        )
      })}
      <OverseasCarousel snapshot={snapshot} />
    </section>
  )
}
