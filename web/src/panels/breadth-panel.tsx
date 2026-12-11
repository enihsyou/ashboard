import { BreadthChart } from '../charts'
import type { Breadth } from '../contract'
import { copy } from '../copy'
import { feedLabel, formatInteger } from '../presentation'
import { useNumberFlash } from '../use-number-flash'
import { Empty, Panel } from './shared'

function BreadthCount({ value, label, tone }: { value?: number | null; label: string; tone: string }) {
  const displayed = formatInteger(value)
  const numberRef = useNumberFlash<HTMLElement>(value, displayed)
  return <div className={tone}><strong ref={numberRef}>{displayed}</strong><span>{label}</span></div>
}

export function BreadthPanel({ data }: { data?: Breadth }) {
  const hasChart = Boolean(data?.points.length || data?.bins.length)
  const distributionScope = feedLabel(data?.distribution_feed)
  const lastPoint = data?.points.at(-1)

  return (
    <Panel title={copy.breadth.title} feed={data?.feed} className="breadth-panel">
      <div className="breadth-summary">
        <BreadthCount value={data?.up ?? lastPoint?.up} label={copy.breadth.up} tone="positive" />
        <BreadthCount value={data?.down ?? lastPoint?.down} label={copy.breadth.down} tone="negative" />
        <BreadthCount value={data?.flat} label={copy.breadth.flat} tone="neutral" />
      </div>
      {data?.sentiment && <p className="sentiment">市场情绪 · {data.sentiment}</p>}
      <div className="primary-chart">
        {hasChart && data
          ? <BreadthChart points={data.points} bins={data.bins} />
          : <Empty feed={data?.feed} />}
      </div>
      {distributionScope && distributionScope !== feedLabel(data?.feed)
        && <p className="distribution-status">分布 · {distributionScope}</p>}
    </Panel>
  )
}
