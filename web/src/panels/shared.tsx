import type { ReactNode } from 'react'
import type { Feed } from '../contract'
import { copy } from '../copy'
import { feedLabel } from '../presentation'

export function Panel({
  title,
  feed,
  meta,
  icon,
  className = '',
  children,
}: {
  title: string
  feed?: Feed
  meta?: string
  icon?: ReactNode
  className?: string
  children: ReactNode
}) {
  return (
    <section className={`dashboard-panel ${className}`}>
      <header className="panel-title">
        <h2>{title}{icon}</h2>
        {(meta || feed) && <span className="panel-meta">{meta ?? feedLabel(feed)}</span>}
      </header>
      {children}
    </section>
  )
}

export function Empty({ feed, label }: { feed?: Feed; label?: string }) {
  const message = label ?? (feed?.status === 'unavailable' ? '暂无数据源' : copy.status.waiting)
  return <div className="empty-state">{message}</div>
}
