import { TurnoverChart } from '../charts'
import type { Turnover } from '../contract'
import { copy } from '../copy'
import { formatAmount, tone } from '../presentation'
import { useNumberFlash } from '../use-number-flash'
import { Empty, Panel } from './shared'

const labels = copy.turnoverAndCapital

export function TurnoverPanel({ turnover }: { turnover?: Turnover }) {
  const latest = turnover?.points.findLast((point) => point.today != null)
  const displayed = formatAmount(latest?.today)
  const numberRef = useNumberFlash<HTMLElement>(latest?.today, displayed)
  const comparison = turnover?.points.findLast((point) => point.today != null && point.previous != null)
  const difference = comparison?.today != null && comparison.previous != null
    ? comparison.today - comparison.previous : null

  return (
    <Panel title={labels.title} feed={turnover?.feed} className="turnover-panel">
      <div className="turnover-summary">
        <strong ref={numberRef}>{displayed}</strong>
        {comparison && difference != null && (
          <span title={`较上一交易日同刻（${comparison.time}）`} className={tone(difference)}>
            较上日同期 {formatAmount(difference, true)}
          </span>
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
