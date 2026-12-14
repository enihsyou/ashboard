import { memo } from 'react'
import { FundingChart } from '../charts'
import type { Funding } from '../contract'
import { formatAmount, tone } from '../presentation'
import { Empty, Panel } from './shared'

export const FundingPanel = memo(function FundingPanel({ data }: { data?: Funding }) {
  const net = data?.current?.main_net
  return (
    <Panel title="大盘资金流向" feed={data?.feed} delayAsOf={data?.points.length ? data.feed.as_of : undefined}
      meta="" className="funding-panel"
      headerEnd={net != null && (
        <div className="shanghai-funding">
          <span>主力净流入<strong className={tone(net)}>{formatAmount(net, true)}</strong></span>
        </div>
      )}>
      {data?.points.length ? <FundingChart points={data.points} /> : <Empty feed={data?.feed} />}
    </Panel>
  )
})
