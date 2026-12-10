import type { MarketSnapshot } from '../contract'
import { copy } from '../copy'
import { formatMarketTime } from '../presentation'
import { MarketClock } from './market-clock'

const phaseLabels: Record<MarketSnapshot['phase'], string> = {
  preopen: copy.header.marketStatus.preMarket,
  open: copy.header.marketStatus.trading,
  break: copy.header.marketStatus.middayBreak,
  closed: copy.header.marketStatus.closed,
  unknown: copy.status.waiting,
}

export type Theme = keyof typeof copy.controls.themes
export type Layout = keyof typeof copy.controls.modes

export function MarketHeader({
  snapshot,
  demo,
  connection,
  theme,
  onThemeChange,
  layout,
  onLayoutChange,
}: {
  snapshot?: MarketSnapshot
  demo: boolean
  connection: 'connecting' | 'connected' | 'reconnecting'
  theme: Theme
  onThemeChange: (theme: Theme) => void
  layout: Layout
  onLayoutChange: (layout: Layout) => void
}) {
  const status = snapshot?.demo || demo
    ? copy.status.demo
    : snapshot ? phaseLabels[snapshot.phase] : copy.status.waiting
  const marketTime = snapshot?.turnover.feed.as_of
  const displayTime = marketTime ?? snapshot?.generated_at

  return (
    <div className="header-dock">
      <div className="header-rail">
        {(snapshot?.demo || demo) && <span>{copy.status.demo}</span>}
        <MarketClock snapshot={snapshot} demo={snapshot?.demo || demo} />
      </div>
      <header id="market-header" className="market-header">
        <div className="brand">
          <span className="brand-mark" aria-hidden="true">
            <svg viewBox="0 0 18 18">
              <path d="M2 13l4-5 3 3 6-7m-4 0h4v4" fill="none" stroke="currentColor"
                strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.6" />
            </svg>
          </span>
          <h1>{copy.header.brand}</h1>
        </div>
        <div className="market-status">
          <span className={`status-label ${snapshot ? 'status-active' : ''}`}>{status}</span>
          {connection === 'reconnecting' && (
            <span className="status-warn" role="status">行情重连中</span>
          )}
          {displayTime && (
            <time dateTime={displayTime} title={copy.header.updatedAt}>
              {marketTime && snapshot?.trade_date && <span className="trade-date">{snapshot.trade_date.slice(5)} </span>}
              {formatMarketTime(displayTime)}
            </time>
          )}
          <select
            className="view-control"
            aria-label={copy.controls.modeLabel}
            value={layout}
            onChange={(event) => onLayoutChange(event.currentTarget.value as Layout)}
          >
            {Object.entries(copy.controls.modes).map(([value, label]) => (
              <option key={value} value={value}>{label}</option>
            ))}
          </select>
          <select
            className="view-control"
            aria-label={copy.controls.themeLabel}
            value={theme}
            onChange={(event) => onThemeChange(event.currentTarget.value as Theme)}
          >
            {Object.entries(copy.controls.themes).map(([value, label]) => (
              <option key={value} value={value}>{label}</option>
            ))}
          </select>
        </div>
      </header>
    </div>
  )
}
