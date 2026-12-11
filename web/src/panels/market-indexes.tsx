import { Sparkline } from '../charts'
import type { MarketSnapshot } from '../contract'
import { copy } from '../copy'
import { formatMarketTime, quoteFeedLabel } from '../presentation'
import { IndexQuote } from './index-quote'

const indexes = [
  { symbol: 'sz399001', name: '深证成指' },
  { symbol: 'sz399006', name: '创业板指' },
  { symbol: 'sh000688', name: '科创50' },
  { symbol: 'HZ5017', name: '恒生科技' },
]

export function MarketIndexes({ snapshot }: { snapshot?: MarketSnapshot }) {
  return (
    <section className="index-grid" aria-label="核心指数">
      {indexes.map(({ symbol, name }) => {
        const quote = snapshot?.indexes.find((quote) => quote.symbol === symbol)
        const isHangSeng = symbol === 'HZ5017'
        const asOf = isHangSeng ? quote?.feed.as_of : null
        const quoteDate = asOf?.slice(0, 10)
        const updatedAt = asOf ? `${quoteDate} ${formatMarketTime(asOf)}` : undefined
        let status = isHangSeng ? quoteFeedLabel(quote?.feed) : ''
        if (isHangSeng && quote?.feed.status === 'delayed') {
          status = quoteDate && quoteDate !== snapshot?.trade_date
            ? `${quoteDate.slice(5)} ${copy.status.delayed}` : copy.status.delayed
        }
        return (
          <article className="index-tile" key={symbol}>
            <div>
              <h2 title={updatedAt}>{name}{status && <span className="index-status">{status}</span>}</h2>
              <IndexQuote quote={quote} fitPrice />
            </div>
            <div className="index-chart">
              <Sparkline
                points={quote?.points ?? []}
                previousClose={quote?.previous_close}
                label={`${name}分时`}
                session={isHangSeng ? 'hongKong' : 'mainland'}
              />
            </div>
          </article>
        )
      })}
    </section>
  )
}
