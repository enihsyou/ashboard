import { FundingChart } from '../charts'
import type { Funding } from '../contract'
import { formatAmount, tone } from '../presentation'
import { useNumberFlash } from '../use-number-flash'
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

function FundingValue({ label, amount }: { label: string; amount: number | null | undefined }) {
  const displayed = formatAmount(amount, true)
  const valueRef = useNumberFlash<HTMLElement>(amount, displayed, true)

  return (
    <li>
      <span>{label}</span>
      <strong className={tone(amount)} ref={valueRef}>{displayed}</strong>
    </li>
  )
}

export function FundingPanel({ data }: { data?: Funding }) {
  const current = data?.current
  const availableAggregates = aggregateFlows.filter(([key]) => current?.[key] != null)

  return (
    <Panel title="资金净额" feed={data?.feed} className="funding-panel">
      {current && (
        <ul className="funding-values">
          {[...availableAggregates, ...fundingTiers].map(([key, label]) => (
            <FundingValue key={key} label={label} amount={current[key]} />
          ))}
        </ul>
      )}
      {data?.points.length ? <FundingChart points={data.points} /> : !current && <Empty feed={data?.feed} />}
    </Panel>
  )
}
