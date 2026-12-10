import { Sparkline } from '../charts'
import type { Anomalies } from '../contract'
import { copy } from '../copy'
import { formatDelta, tone } from '../presentation'
import '../styles/anomalies.css'
import { Empty, Panel } from './shared'

const eventClasses = { up: 'event-up', down: 'event-down', neutral: 'event-neutral' } as const

export function AnomaliesPanel({ data }: { data?: Anomalies }) {
  const stocks = data?.items.filter((item) => item.kind === 'stock') ?? []
  return (
    <Panel title={copy.anomalies.title} feed={data?.feed} className="anomalies-panel">
      {stocks.length ? (
        <ol className="anomaly-list" aria-label={copy.anomalies.title} tabIndex={0}>
          {stocks.map((item) => {
            const percent = item.quote?.change_pct
            const name = item.name && item.name !== item.symbol.slice(2) ? item.name : '—'
            return (
              <li key={item.id} className={eventClasses[item.direction]}>
                <time dateTime={item.time}>{item.time}</time>
                <strong title={name}>{name}</strong>
                <div className="anomaly-chart">
                  {item.quote && item.quote.points.length > 0
                    ? <Sparkline points={item.quote.points} previousClose={item.quote.previous_close}
                        label={`${name}分时`} compact mainland />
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
