import { memo, useId, useRef, useState, type ReactNode } from 'react'
import { usePopoverDismiss } from '../use-popover-dismiss'
import { BreadthChart } from '../charts'
import { BreadthDistribution } from '../charts/BreadthChart'
import type { Breadth } from '../contract'
import { copy } from '../copy'
import { formatInteger } from '../presentation'
import { RollingNumber } from '../RollingNumber'
import { Empty, Panel } from './shared'

function BreadthCount({ value, label, tone }: { value?: number | null; label: string; tone: string }) {
  const displayed = formatInteger(value)
  return (
    <span className={tone}>
      <strong><RollingNumber value={value} displayed={displayed} /></strong>
      <span>{label}</span>
    </span>
  )
}

export const BreadthPanel = memo(function BreadthPanel({ data, showFlat = true }: { data?: Breadth; showFlat?: boolean }) {
  const { points = [], bins = [], stats = null, up, down, flat, feed, distribution_feed, points_state } = data ?? {}
  const lastPoint = points.at(-1)
  const counts = (
    <>
      <BreadthCount value={up ?? lastPoint?.up} label={copy.breadth.up} tone="positive" />
      <BreadthCount value={down ?? lastPoint?.down} label={copy.breadth.down} tone="negative" />
      {showFlat && <BreadthCount value={flat} label={copy.breadth.flat} tone="neutral" />}
    </>
  )

  const trend = {
    title: copy.breadth.title, feed,
    chart: points.length ? <BreadthChart points={points} /> : null,
  }
  const histogram = bins.length ? {
    title: '涨跌幅分布', feed: distribution_feed,
    chart: <BreadthDistribution bins={bins} stats={stats} />,
  } : undefined
  return <BreadthViews counts={counts} trend={trend} histogram={histogram} state={points_state} />
})

type View = { title: string; feed?: Breadth['feed']; chart: ReactNode }

function BreadthViews({ counts, trend, histogram, state }: {
  counts: ReactNode
  trend: View
  histogram?: View
  state?: Breadth['points_state']
}) {
  const [distribution, setDistribution] = useState<'hover' | 'pinned'>()
  const distributionId = useId()
  const triggerRef = useRef<HTMLButtonElement>(null)
  const distributionRef = useRef<HTMLDivElement>(null)
  const view = (distribution && histogram) || trend
  usePopoverDismiss(view === histogram, distributionRef, () => setDistribution(undefined), triggerRef)

  return (
    <Panel title={view.title} feed={view.feed} delayAsOf={view.feed?.as_of} className="breadth-panel">
      <div
        className="primary-chart"
        onPointerLeave={() => {
          if (!distributionRef.current?.contains(document.activeElement)) {
            setDistribution((open) => open === 'hover' ? undefined : open)
          }
        }}
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) setDistribution(undefined)
        }}
      >
        {histogram ? (
          <button
            type="button"
            className="breadth-summary"
            ref={triggerRef}
            aria-description="查看涨跌幅分布"
            aria-pressed={distribution === 'pinned'}
            onPointerEnter={(event) => {
              if (event.pointerType === 'mouse') setDistribution((open) => open ?? 'hover')
            }}
            aria-controls={distributionId}
            onClick={() => setDistribution((open) => open === 'pinned' ? undefined : 'pinned')}
          >
            {counts}
          </button>
        ) : <div className="breadth-summary">{counts}</div>}
        <div id={distributionId} className="primary-chart" ref={distributionRef} data-ready={!!view.chart}>
          {view.chart ?? <Empty state={state} />}
        </div>
      </div>
    </Panel>
  )
}
