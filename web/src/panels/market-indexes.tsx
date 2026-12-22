import { ignoreKey } from '../keyboard-nav'
import type { ReactNode } from 'react'
import { overseasIndexes, type mainlandIndexes } from '../index-catalog'
import { copy } from '../copy'
import { QuoteSparkline } from '../charts'
import type { MarketSnapshot } from '../contract'
import { oldestQuoteTimestamp } from '../presentation'
import { DelayClock } from './delay-clock'
import { IndexQuote } from './index-quote'
import { OverseasCarousel } from './overseas-carousel'

export function MarketIndexes({ snapshot, reviewing, indexes, onSelect, controls }: {
  controls?: ReactNode
  reviewing?: boolean
  snapshot?: MarketSnapshot
  indexes: typeof mainlandIndexes
  onSelect: (position: number) => void
}) {
  const missingOverseas = reviewing && !overseasIndexes.some(m => snapshot?.[m.source].some(q => q.symbol === m.symbol))
  return (
    <section className="index-grid" aria-label="核心指数">
      {indexes.map(({ symbol, name }, position) => {
        const quote = snapshot?.indexes.find((quote) => quote.symbol === symbol)
        const asOf = oldestQuoteTimestamp(quote)
        return (
          <article className="index-tile index-switch" key={position} tabIndex={0}
            title={`双击将${name}切换到主图`}
            onDoubleClick={() => onSelect(position)}
            onKeyDown={event => {
              if (event.target !== event.currentTarget || ignoreKey(event.nativeEvent)) return
              if (event.key === ' ') {
                event.preventDefault()
                if (!event.repeat) onSelect(position)
              } else if (event.key === 'Enter') {
                event.preventDefault()
                event.currentTarget.querySelector<HTMLElement>('.charts-plot[tabindex]')?.focus()
              }
            }}>
            <div className="index-quote-column">
              <h2><span>{name}</span>{asOf && <DelayClock asOf={asOf} />}</h2>
              <IndexQuote quote={quote} fitRows />
            </div>
            <div className="index-chart">
              {reviewing && !quote?.points.length
                ? <div className="empty-state">{copy.status.historyUnavailable}</div>
                : <QuoteSparkline key={symbol} preset="spark" quote={quote} label={`${name}分时`} session="mainland" />}
            </div>
          </article>
        )
      })}
      {controls ?? (missingOverseas ? (
        <article className="index-tile">
          <div className="index-quote-column">
            <h2><span>海外指数</span></h2>
            <IndexQuote fitRows />
          </div>
          <div className="index-chart empty-state">{copy.status.historyUnavailable}</div>
        </article>
      ) : <OverseasCarousel snapshot={snapshot} reviewing={reviewing} />)}
    </section>
  )
}
