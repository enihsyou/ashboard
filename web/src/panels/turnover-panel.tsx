import { TurnoverChart } from '../charts'
import type { Turnover } from '../contract'
import { copy } from '../copy'
import { formatAmount, tone } from '../presentation'
import { useNumberFlash } from '../use-number-flash'
import { Empty, Panel } from './shared'

const labels = copy.turnoverAndCapital

export function TurnoverPanel({ turnover }: { turnover?: Turnover }) {
  const latest = turnover?.points.at(-1)
  const displayed = formatAmount(latest?.today)
  const numberRef = useNumberFlash<HTMLElement>(latest?.today, displayed)
  const difference = latest && latest.previous != null ? latest.today - latest.previous : null

  return (
    <Panel title={labels.title} feed={turnover?.feed} className="turnover-panel">
      <div className="turnover-summary">
        <strong ref={numberRef}>{displayed}</strong>
        {difference != null && (
          <span title="较上一交易日同刻" className={tone(difference)}>较昨 {formatAmount(difference, true)}</span>
        )}
        {turnover?.forecast != null && (
          <span className="panel-meta">{labels.forecastLabel} {formatAmount(turnover.forecast)}</span>
        )}
      </div>
      <div className="primary-chart">
        {turnover?.points.length
          ? <TurnoverChart points={turnover.points} />
          : <Empty feed={turnover?.feed} />}
      </div>
    </Panel>
  )
}
