import { FundingChart, TurnoverChart } from '../charts'
import type { Funding, Turnover } from '../contract'
import { copy } from '../copy'
import { feedLabel, formatAmount, tone } from '../presentation'
import { useNumberFlash } from '../use-number-flash'
import { Empty, Panel } from './shared'

const labels = copy.turnoverAndCapital
const fundingTiers = [
  ['super_large', '超大单'],
  ['large', '大单'],
  ['medium', '中单'],
  ['small', '小单'],
] as const

function FundingSection({ data }: { data?: Funding }) {
  const hasSeries = Boolean(data?.points.length)
  const scope = feedLabel(data?.feed)
  return (
    <section className={hasSeries ? 'split-section' : 'split-section funding-summary'} aria-label="资金">
      <div className="section-title">
        <h3>{data?.points.length ? labels.capitalFlowLabel : '四档资金净额'}</h3>
        {scope && <span className="panel-meta">{scope}</span>}
      </div>
      {data?.current && (
        <ul className="funding-values">
          {fundingTiers.map(([key, label]) => (
            <li key={key}>
              <span>{label}</span>
              <strong className={tone(data.current?.[key])}>{formatAmount(data.current?.[key], true)}</strong>
            </li>
          ))}
        </ul>
      )}
      {data?.points.length ? (
        <div className="primary-chart"><FundingChart points={data.points} /></div>
      ) : !data?.current && <Empty feed={data?.feed} />}
    </section>
  )
}

export function TurnoverPanel({
  turnover,
  funding,
}: {
  turnover?: Turnover
  funding?: Funding
}) {
  const latest = turnover?.points.at(-1)
  const difference = latest && latest.previous != null ? latest.today - latest.previous : null
  const displayed = formatAmount(latest?.today)
  const numberRef = useNumberFlash<HTMLElement>(latest?.today, displayed)

  return (
    <Panel title={labels.title} feed={turnover?.feed} className="turnover-panel">
      <section className="split-section turnover-section" aria-label="累计成交额">
        <div className="section-title">
          <h3>累计成交额</h3>
          {turnover?.forecast != null && (
            <span className="panel-meta">{labels.forecastLabel} {formatAmount(turnover.forecast)}</span>
          )}
        </div>
        <div className="turnover-summary">
          <strong ref={numberRef}>{displayed}</strong>
          {difference != null && (
            <span title="较上一交易日同刻" className={tone(difference)}>较昨 {formatAmount(difference, true)}</span>
          )}
        </div>
        <div className="primary-chart">
          {turnover?.points.length
            ? <TurnoverChart points={turnover.points} />
            : <Empty feed={turnover?.feed} />}
        </div>
      </section>
      <FundingSection data={funding} />
    </Panel>
  )
}
