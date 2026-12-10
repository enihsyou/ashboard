import { Sparkline } from '../charts'
import type { Quote } from '../contract'
import { copy } from '../copy'
import { formatDelta, formatMarketTime, formatPrice, quoteFeedLabel, tone } from '../presentation'
import { Panel } from './shared'

const apacMarkets = [
  { city: '东京', name: '日经225', x: 59, y: 35 },
  { city: '台北', name: '台湾加权', x: 21, y: 83 },
  { city: '首尔', name: '韩国KOSPI', x: 35, y: 44 },
]

const globalMarkets = [copy.globals.spotGold, copy.globals.wtiCrude, copy.globals.eMiniNasdaq]

function AsiaMap({ quotes }: { quotes?: Quote[] }) {
  return (
    <svg className="asia-map" viewBox="0 0 72 111" aria-hidden="true">
      <defs>
        <pattern id="asia-dots" width="3.2" height="3.2" patternUnits="userSpaceOnUse">
          <circle cx="1.6" cy="1.6" r=".75" fill="currentColor" />
        </pattern>
      </defs>
      <path fill="url(#asia-dots)" d="M0 5h33l10 10-7 10-11 1-8 11 5 7-8 10 6 10-5 10-12 4H0Zm27 22 8-3 5 9-3 9-3 8-6-4 2-8Zm30-7 9-11 6 3-1 10-8 2-3 12-8 11-10 4-2-4 9-7 7-8Zm-17 29 7 1-5 9-5-2Zm-18 25 5 4-3 10-4 3-3-7Z" />
      {apacMarkets.map(({ city, x, y }, index) => (
        <circle className={tone(quotes?.[index]?.change_pct)}
          key={city} cx={x} cy={y} r="2.25" fill="currentColor" />
      ))}
    </svg>
  )
}

function Ticker({ name, city, quote }: { name: string; city?: string; quote?: Quote }) {
  const state = quote?.feed.status === 'partial' && quote.price != null && !quote.feed.as_of
    ? '时效待核'
    : quote ? quoteFeedLabel(quote.feed) : ''
  return (
    <article className="ticker">
      <div className="ticker-heading">
        <h3>{quote?.name ?? name}</h3>
        <span>{city ?? quote?.currency}</span>
      </div>
      <div className="ticker-values">
        <strong>{formatPrice(quote?.price)}</strong>
        <span className={tone(quote?.change_pct)}>{formatDelta(quote?.change_pct, '%')}</span>
        {quote?.change != null && <span className={tone(quote.change)}>{formatDelta(quote.change)}</span>}
      </div>
      <div className="ticker-chart">
        <Sparkline
          points={quote?.points ?? []}
          previousClose={quote?.previous_close}
          label={`${quote?.name ?? name}分时`}
          compact
        />
      </div>
      {state && (
        <p className="ticker-state">
          {state}
          {quote?.feed.as_of && (
            <time dateTime={quote.feed.as_of}> {formatMarketTime(quote.feed.as_of).slice(0, 5)}</time>
          )}
        </p>
      )}
    </article>
  )
}

export function ApacPanel({ quotes }: { quotes?: Quote[] }) {
  return (
    <Panel title="亚太联动" className="apac-panel">
      <AsiaMap quotes={quotes} />
      <div className="ticker-list">
        {apacMarkets.map(({ city, name }, index) => (
          <Ticker key={city} name={name} city={city} quote={quotes?.[index]} />
        ))}
      </div>
    </Panel>
  )
}

export function GlobalsPanel({ quotes }: { quotes?: Quote[] }) {
  return (
    <Panel title="全球资产">
      <div className="ticker-list">
        {globalMarkets.map((name, index) => <Ticker key={name} name={name} quote={quotes?.[index]} />)}
      </div>
    </Panel>
  )
}
