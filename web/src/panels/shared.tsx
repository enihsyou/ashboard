import { copy } from '../copy'
import { use, type ReactNode } from 'react'
import type { Feed, LoadState } from '../contract'
import { DashboardCapabilities, useMarketFlag } from '../dashboard-view'
import { feedLabel, feedLoadState, loadMessage } from '../market/data-status'
import { marketSession, sessionLabels } from '../market/market-session'
import { DelayClock } from './delay-clock'

export function Panel({
  title,
  feed,
  delayAsOf,
  meta,
  headerEnd,
  className = '',
  children,
}: {
  title: ReactNode
  feed?: Feed
  delayAsOf?: string | null
  meta?: string
  headerEnd?: ReactNode
  className?: string
  children: ReactNode
}) {
  const metadata = meta ?? feedLabel(feed)
  return (
    <section className={`dashboard-panel ${className}`}>
      <header className='panel-title'>
        <h2>
          {title}
          {delayAsOf && <DelayClock asOf={delayAsOf} />}
        </h2>
        {metadata && <span className='panel-meta'>{metadata}</span>}
        {headerEnd}
      </header>
      {children}
    </section>
  )
}

export function Empty({ feed, state = feedLoadState(feed), label = copy.noData }: { feed?: Feed; state?: LoadState; label?: string }) {
  const failed = use(DashboardCapabilities).streamFailed
  return (
    <div className='empty-state' role='status' data-loading={state === 'loading' && !failed}>
      {loadMessage(state, label, failed)}
    </div>
  )
}

export function OpeningEmpty({ children }: { children: ReactNode }) {
  const waiting = useMarketFlag(now => {
    const { phase } = marketSession(new Date(now))
    return phase === 'openingAuction' || phase === 'preOpen'
  })
  return waiting ? <Empty state='ready' label={sessionLabels.preOpen} /> : children
}
