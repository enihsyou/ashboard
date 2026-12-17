import { memo, useEffect, useId, useRef, useState } from 'react'
import { usePopoverDismiss } from '../use-popover-dismiss'
import { BreadthChart } from '../charts'
import { BreadthDistribution } from '../charts/BreadthChart'
import { watchDistribution } from '../watch-distribution'
import type { Breadth, BreadthDistribution as Distribution } from '../contract'
import { copy } from '../copy'
import { formatInteger } from '../presentation'
import { RollingNumber } from '../RollingNumber'
import { Empty, OpeningEmpty, Panel } from './shared'

function BreadthCount({ value, label, tone }: { value?: number | null; label: string; tone: string }) {
  const displayed = formatInteger(value)
  return (
    <span className={tone}>
      <strong><RollingNumber value={value} displayed={displayed} /></strong>
      <span>{label}</span>
    </span>
  )
}

export const BreadthPanel = memo(function BreadthPanel({ data, showFlat, live, polling }: {
  data?: Breadth
  showFlat: boolean
  live: boolean
  polling: boolean
}) {
  const { points = [], up, down, flat, feed, points_state } = data ?? {}
  const lastPoint = points.at(-1)
  const counts = (
    <>
      <BreadthCount value={up ?? lastPoint?.up} label={copy.breadth.up} tone="positive" />
      <BreadthCount value={down ?? lastPoint?.down} label={copy.breadth.down} tone="negative" />
      {showFlat && <BreadthCount value={flat} label={copy.breadth.flat} tone="neutral" />}
    </>
  )

  const [distribution, setDistribution] = useState<'hover' | 'pinned'>()
  const [cached, setCached] = useState<Distribution>()
  const [status, setStatus] = useState<'loading' | 'ready' | 'failed'>('loading')
  const distributionId = useId()
  const triggerRef = useRef<HTMLButtonElement>(null)
  const distributionRef = useRef<HTMLDivElement>(null)
  const interactive = live && !!data
  const [showLimits, setShowLimits] = useState(false)
  function toggleLimits() {
    if (distribution) close()
    setShowLimits(value => distribution ? true : !value)
  }
  const open = interactive && !!distribution
  function close() {
    setDistribution(undefined)
    setStatus('loading')
  }
  usePopoverDismiss(open, distributionRef, close, triggerRef)
  useEffect(() => {
    if (!open) return
    return watchDistribution(polling, result => {
      if (result) setCached(result)
      setStatus(result ? 'ready' : 'failed')
    })
  }, [open, polling])

  const currentFeed = open ? cached?.feed : feed
  const title = open ? <>涨跌幅分布{status === 'loading' && (
    <svg className="breadth-hourglass" viewBox="0 0 20 20" role="img" aria-label="加载中">
      <path d="M4 2h12M4 18h12M5 2v3c0 3 5 4 5 5s-5 2-5 5v3m10 0v-3c0-3-5-4-5-5s5-2 5-5V2"
        stroke="currentColor" fill="none" strokeWidth="1.6" strokeLinecap="round" />
      <path d="M7 5h6l-3 3zM6 17l4-3 4 3z" fill="currentColor" />
    </svg>
  )}</> : copy.breadth.title
  const chart = open && cached
    ? <BreadthDistribution bins={cached.bins} stats={cached.stats} stale={status !== 'ready'} />
    : (!open || status === 'loading') && points.length ? <BreadthChart points={points} showLimits={interactive && showLimits}
        onToggle={interactive ? toggleLimits : undefined} /> : null

  const empty = <Empty state={open ? status : points_state} />
  return (
    <Panel title={title} feed={currentFeed} delayAsOf={currentFeed?.as_of} meta={open && cached && status === 'failed' ? '加载失败' : undefined} className="breadth-panel"
      headerEnd={interactive && <span className="breadth-limits">
        <BreadthCount value={data.limit_up ?? lastPoint?.limit_up} label="涨停" tone="positive" />
        <BreadthCount value={data.limit_down ?? lastPoint?.limit_down} label="跌停" tone="negative" />
      </span>}>
      <div
        className="primary-chart"
        onPointerLeave={() => {
          if (distribution === 'hover' && !distributionRef.current?.contains(document.activeElement)) close()
        }}
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) close()
        }}
      >
        {interactive ? (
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
            onClick={() => distribution === 'pinned' ? close() : setDistribution('pinned')}
          >
            {counts}
          </button>
        ) : <div className="breadth-summary">{counts}</div>}
        <div id={distributionId} className="primary-chart" ref={distributionRef} data-ready={!!chart}
          onDoubleClick={open && cached ? toggleLimits : undefined}>
          {chart ?? (live && !open ? <OpeningEmpty>{empty}</OpeningEmpty> : empty)}
        </div>
      </div>
    </Panel>
  )
})
