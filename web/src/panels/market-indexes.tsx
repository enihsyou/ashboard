import { ignoreKey } from '../keyboard-nav'
import { type ReactNode } from 'react'
import { type mainlandIndexes } from '../market/index-catalog'
import { QuoteSparkline } from '../charts'
import type { MarketView } from '../market/market-sync'
import { oldestQuoteTimestamp } from '../presentation'
import { MarketLabel } from './market-label'
import { IndexQuote } from './index-quote'
import { OverseasCarousel } from './overseas-carousel'

export function MarketIndexes({
  snapshot,
  indexes,
  onSelect,
  controls,
}: {
  controls?: ReactNode
  snapshot?: MarketView
  indexes: typeof mainlandIndexes
  onSelect: (position: number) => void
}) {
  function navigateIndex(event: React.KeyboardEvent<HTMLElement>, position: number) {
    if (event.target !== event.currentTarget || ignoreKey(event.nativeEvent)) return
    if (event.key === ' ') {
      event.preventDefault()
      if (!event.repeat) onSelect(position)
    } else if (event.key === 'Enter') {
      event.preventDefault()
      event.currentTarget.querySelector<HTMLElement>('.charts-plot[tabindex]')?.focus()
    }
  }

  return (
    <section className='index-grid' aria-label='核心指数'>
      {indexes.map(({ symbol, name }, position) => {
        const quote = snapshot?.quotes[symbol]
        const asOf = oldestQuoteTimestamp(quote)
        return (
          <article
            className='index-tile index-switch'
            key={position}
            tabIndex={0}
            title={`双击将${name}切换到主图`}
            onDoubleClick={() => onSelect(position)}
            onKeyDown={event => navigateIndex(event, position)}
          >
            <div className='index-quote-column'>
              <h2>
                <MarketLabel name={name} asOf={asOf} />
              </h2>
              <IndexQuote quote={quote} fitRows />
            </div>
            <div className='index-chart'>
              <QuoteSparkline key={symbol} preset='spark' quote={quote} label={`${name}分时`} session='CN' />
            </div>
          </article>
        )
      })}
      {controls ?? <OverseasCarousel snapshot={snapshot} />}
    </section>
  )
}
