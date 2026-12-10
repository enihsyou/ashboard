import { BreadthChart } from '../charts'
import type { Breadth } from '../contract'
import { copy } from '../copy'
import { feedLabel, formatInteger } from '../presentation'
import { Empty, Panel } from './shared'

export function BreadthPanel({ data }: { data?: Breadth }) {
  const availability = data?.feed.status
  const hasChart = Boolean(data?.points.length || data?.bins.length)
  const distributionFeed = data?.distribution_feed

  return (
    <Panel title={copy.breadth.title} feed={data?.feed} className="breadth-panel">
      <div className="breadth-summary">
        <div className="positive"><span>{copy.breadth.up}</span><strong>{formatInteger(data?.up)}</strong></div>
        <div className="negative"><span>{copy.breadth.down}</span><strong>{formatInteger(data?.down)}</strong></div>
        <div className="neutral"><span>{copy.breadth.flat}</span><strong>{formatInteger(data?.flat)}</strong></div>
      </div>
      {data?.sentiment && <p className="sentiment">市场情绪 · {data.sentiment}</p>}
      <div className="primary-chart">
        {hasChart && data ? <BreadthChart points={data.points} bins={data.bins} /> : <Empty feed={data?.feed} />}
      </div>
      {distributionFeed && (
        distributionFeed.scope !== data?.feed.scope || (distributionFeed.status !== availability)
      ) && <p className="distribution-status">分布 · {feedLabel(distributionFeed)}</p>}
    </Panel>
  )
}
