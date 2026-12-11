import { useLayoutEffect, useRef } from 'react'
import { Sparkline } from '../charts'
import type { Anomalies } from '../contract'
import { copy } from '../copy'
import { formatDelta, tone } from '../presentation'
import '../styles/anomalies.css'
import { Empty, Panel } from './shared'

const eventClasses = { up: 'event-up', down: 'event-down', neutral: 'event-neutral' } as const

export function AnomaliesPanel({ data }: { data?: Anomalies }) {
  const list = useRef<HTMLOListElement>(null)
  const previousIds = useRef<Set<string | undefined> | undefined>(undefined)
  const hasFeed = data != null && data.feed.status !== 'unavailable'
  const stocks = data?.items.filter((item) => item.kind === 'stock') ?? []

  useLayoutEffect(() => {
    if (!hasFeed) return
    const rows = Array.from(list.current?.querySelectorAll<HTMLLIElement>('[data-event-id]') ?? [])
    const previous = previousIds.current
    previousIds.current = new Set(rows.map((row) => row.dataset.eventId))
    if (!previous || matchMedia('(prefers-reduced-motion: reduce)').matches) return

    for (const row of rows) {
      if (previous.has(row.dataset.eventId)) continue
      row.animate([
        { opacity: 0.55, transform: 'translateY(-5px)', backgroundColor: 'color-mix(in srgb, var(--event-ink) 18%, transparent)' },
        { opacity: 1, transform: 'translateY(0)', backgroundColor: 'transparent' },
      ], { duration: 420, easing: 'ease-out' })
    }
  }, [data?.items, hasFeed])

  return (
    <Panel title={copy.anomalies.title} feed={data?.feed} className="anomalies-panel">
      {stocks.length ? (
        <ol className="anomaly-list" ref={list} aria-label={copy.anomalies.title} tabIndex={0}>
          {stocks.map((item) => {
            const percent = item.quote?.change_pct
            const name = item.name && item.name !== item.symbol.slice(2) ? item.name : '—'
            return (
              <li key={item.id} data-event-id={item.id} className={eventClasses[item.direction]}>
                <time dateTime={item.time}>{item.time}</time>
                <strong title={name}>{name}</strong>
                <div className="anomaly-chart">
                  {item.quote && item.quote.points.length > 0
                    ? <Sparkline points={item.quote.points} previousClose={item.quote.previous_close}
                        label={`${name}分时`} compact session="mainland" />
                    : <span aria-label="暂无分时">—</span>}
                </div>
                <span className={`anomaly-change ${tone(percent)}`} title="当日涨跌幅">
                  {formatDelta(percent, '%')}
                </span>
                <span className="anomaly-type" title={item.value ? `${item.label} · ${item.value}` : item.label}>
                  {item.label}
                </span>
              </li>
            )
          })}
        </ol>
      ) : <Empty feed={data?.feed} label={data?.feed.status === 'live' ? copy.anomalies.empty : undefined} />}
    </Panel>
  )
}
