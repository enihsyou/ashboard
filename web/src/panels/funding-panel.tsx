import { FundingChart } from '../charts'
import type { Funding } from '../contract'
import { Empty, Panel } from './shared'

export function FundingPanel({ data }: { data?: Funding }) {
  return (
    <Panel title="大盘资金流向" feed={data?.feed} delayAsOf={data?.points.length ? data.feed.as_of : undefined}
      meta={data?.source ?? undefined} className="funding-panel">
      {data?.points.length ? <FundingChart points={data.points} /> : <Empty feed={data?.feed} />}
    </Panel>
  )
}
