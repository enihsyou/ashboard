import { FundingChart } from '../charts'
import type { Funding } from '../contract'
import { formatAmount, tone } from '../presentation'
import { Empty, Panel } from './shared'

const aggregateFlows = [
  ['main_net', '主力净额'],
  ['main_buy_net', '主买净额'],
] as const
const fundingTiers = [
  ['super_large', '超大单'],
  ['large', '大单'],
  ['medium', '中单'],
  ['small', '小单'],
] as const

export function FundingPanel({ data }: { data?: Funding }) {
  const current = data?.current
  const availableAggregates = aggregateFlows.filter(([key]) => current?.[key] != null)

  return (
    <Panel title="资金净额" feed={data?.feed} className="funding-panel">
      {current && (
        <ul className="funding-values">
          {[...availableAggregates, ...fundingTiers].map(([key, label]) => (
            <li key={key}>
              <span>{label}</span>
              <strong className={tone(current[key])}>{formatAmount(current[key], true)}</strong>
            </li>
          ))}
        </ul>
      )}
      {data?.points.length ? <FundingChart points={data.points} /> : !current && <Empty feed={data?.feed} />}
    </Panel>
  )
}
