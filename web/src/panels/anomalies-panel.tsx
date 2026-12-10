import type { Anomalies } from '../contract'
import { copy } from '../copy'
import { Empty, Panel } from './shared'

const eventClasses = { up: 'event-up', down: 'event-down', neutral: 'event-neutral' } as const

export function AnomaliesPanel({ data }: { data?: Anomalies }) {
  const stocks = data?.items.filter((item) => item.kind === 'stock') ?? []
  return (
    <Panel title={copy.anomalies.title} feed={data?.feed} className="anomalies-panel">
      {stocks.length ? (
        <ol className="anomaly-list" aria-label={copy.anomalies.title} tabIndex={0}>
          {stocks.map((item) => (
            <li key={item.id} className={eventClasses[item.direction]}>
              <time dateTime={item.time}>{item.time}</time>
              <strong title={item.name}>{item.name}</strong>
              <span className="anomaly-code">{item.symbol.replace(/^(sh|sz|bj)/i, '')}</span>
              <span className="anomaly-type" title={item.value ? `${item.label} · ${item.value}` : item.label}>
                {item.label}
              </span>
            </li>
          ))}
        </ol>
      ) : <Empty feed={data?.feed} label={data?.feed.status === 'live' ? copy.anomalies.empty : undefined} />}
    </Panel>
  )
}
