import { Sparkline } from '../charts'
import type { Quote } from '../contract'
import { copy } from '../copy'
import { formatDelta, formatPrice, quoteFeedLabel, tone } from '../presentation'
import { Panel } from './shared'

const apacMarkets = [
  { city: '东京', name: '日经225' },
  { city: '台北', name: '台湾加权' },
  { city: '首尔', name: '韩国KOSPI' },
]

const globalMarkets = [copy.globals.spotGold, copy.globals.wtiCrude, copy.globals.eMiniNasdaq]

function Ticker({ name, city, quote }: { name: string; city?: string; quote?: Quote }) {
  const state = quoteFeedLabel(quote?.feed)
  return (
    <article className="ticker">
      <div className="ticker-heading">
        <h3>{quote?.name ?? name}</h3>
        {quote?.points.length ? (
          <div className="ticker-chart">
            <Sparkline
              points={quote.points}
              previousClose={quote.previous_close}
              label={`${quote.name}分时`}
              compact
            />
          </div>
        ) : null}
      </div>
      <div className="ticker-values">
        <strong>{formatPrice(quote?.price)}</strong>
        {quote?.change_pct != null && <span className={tone(quote.change_pct)}>{formatDelta(quote.change_pct, '%')}</span>}
        {quote?.change != null && <span className={tone(quote.change)}>{formatDelta(quote.change)}</span>}
        <span className="ticker-meta">{[city ?? quote?.currency, state].filter(Boolean).join(' · ')}</span>
      </div>
    </article>
  )
}

export function ApacPanel({ quotes }: { quotes?: Quote[] }) {
  return (
    <Panel title="亚太联动">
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
