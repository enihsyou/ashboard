import { breadthLabels, copy, panels } from '../copy'
import { ignoreKey } from '../keyboard-nav'
import { memo, useEffect, useId, useRef, useState } from 'react'
import { usePopoverDismiss } from '../ui/use-popover-dismiss'
import { BreadthChart } from '../charts'
import { BreadthDistribution } from '../charts/BreadthChart'
import { watchDistribution } from '../market/watch-distribution'
import type { Breadth } from '../market/market-sync'
import type { BreadthDistribution as Distribution } from '../contract'
import { formatInteger } from '../presentation'
import { RollingNumber } from '../ui/RollingNumber'
import { MarketLabel } from './market-label'
import { Empty, OpeningEmpty, Panel } from './shared'

function BreadthCount({ value, label, tone }: { value?: number | null; label: string; tone: string }) {
  const displayed = formatInteger(value)
  return (
    <span className={tone}>
      <strong>
        <RollingNumber value={value} displayed={displayed} />
      </strong>
      <span>{label}</span>
    </span>
  )
}

export const BreadthPanel = memo(function BreadthPanel({
  data,
  showFlat,
  interactiveCharts,
  polling,
}: {
  data?: Breadth
  showFlat: boolean
  interactiveCharts: boolean
  polling: boolean
}) {
  const { points = [], up, down, flat, feed, points_state } = data ?? {}
  const [area, setArea] = useState(false)
  const total = up != null && down != null && flat != null ? up + down + flat : 0
  const lastPoint = points.at(-1)
  const counts = (
    <>
      <BreadthCount value={up ?? lastPoint?.up} label={breadthLabels.up} tone='positive' />
      <BreadthCount value={down ?? lastPoint?.down} label={breadthLabels.down} tone='negative' />
      {showFlat && <BreadthCount value={flat} label={breadthLabels.flat} tone='neutral' />}
    </>
  )

  const [distribution, setDistribution] = useState<'hover' | 'pinned'>()
  const hoverTimer = useRef<number | undefined>(undefined)
  function cancelHover() {
    window.clearTimeout(hoverTimer.current)
  }
  const [cached, setCached] = useState<Distribution>()
  const [status, setStatus] = useState<'loading' | 'ready' | 'failed'>('loading')
  const distributionId = useId()
  const triggerRef = useRef<HTMLButtonElement>(null)
  const distributionRef = useRef<HTMLDivElement>(null)
  const interactive = interactiveCharts && !!data
  const [hoverLimits, setHoverLimits] = useState(false)
  const [pinnedLimits, setPinnedLimits] = useState(false)
  const showLimits = hoverLimits || pinnedLimits
  function leavePanel(event: React.FocusEvent) {
    if (!event.relatedTarget?.closest('.breadth-panel')) close()
  }
  function previewLimits() {
    if (open) close()
    setHoverLimits(true)
  }
  function toggleArea() {
    if (distribution) close()
    setArea(value => (distribution ? true : !value))
  }
  const open = interactive && !!distribution
  function close() {
    setDistribution(undefined)
    setStatus('loading')
  }
  useEffect(() => cancelHover, [interactive])
  usePopoverDismiss(open, distributionRef, close, triggerRef)
  useEffect(() => {
    if (!open) return
    return watchDistribution(polling, result => {
      if (result) setCached(result)
      setStatus(result ? 'ready' : 'failed')
    })
  }, [open, polling])

  const currentFeed = open ? cached?.feed : feed
  const title = (
    <>
      <MarketLabel name={open ? breadthLabels.distribution : panels.breadth} asOf={currentFeed?.as_of} />
      {open && status === 'loading' && (
        <svg className='breadth-hourglass' viewBox='0 0 20 20' role='img' aria-label={copy.loading}>
          <path
            d='M4 2h12M4 18h12M5 2v3c0 3 5 4 5 5s-5 2-5 5v3m10 0v-3c0-3-5-4-5-5s5-2 5-5V2'
            stroke='currentColor'
            fill='none'
            strokeWidth='1.6'
            strokeLinecap='round'
          />
          <path d='M7 5h6l-3 3zM6 17l4-3 4 3z' fill='currentColor' />
        </svg>
      )}
    </>
  )
  function renderChart() {
    if (open && cached) return <BreadthDistribution bins={cached.bins} stats={cached.stats} stale={status !== 'ready'} />
    if (!points.length || (open && status !== 'loading')) return null
    return (
      <BreadthChart
        points={points}
        total={total}
        area={area}
        showLimits={interactive && showLimits}
        onToggle={total ? toggleArea : undefined}
      />
    )
  }

  function toggleLimits(event: React.KeyboardEvent<HTMLSpanElement>) {
    if (ignoreKey(event.nativeEvent) || (event.key !== ' ' && event.key !== 'Enter')) return
    event.preventDefault()
    if (event.repeat) return
    cancelHover()
    if (open) close()
    setPinnedLimits(open || !pinnedLimits)
  }

  function touchLimits(event: React.PointerEvent<HTMLSpanElement>) {
    if (event.pointerType !== 'touch') return
    // Let a finger sliding off the counts trigger pointerleave immediately.
    event.currentTarget.releasePointerCapture(event.pointerId)
    previewLimits()
  }

  const chart = renderChart()
  const empty = <Empty state={open ? status : points_state} />
  const limits = interactive && (
    <span
      className='breadth-limits'
      tabIndex={0}
      role='button'
      onBlur={leavePanel}
      aria-pressed={pinnedLimits}
      aria-description='悬停或按住预览，按空格固定涨跌停曲线'
      onKeyDown={toggleLimits}
      onPointerEnter={event => {
        if (event.pointerType === 'touch') return
        previewLimits()
      }}
      onPointerDown={touchLimits}
      onPointerUp={event => {
        if (event.pointerType === 'touch') setHoverLimits(false)
      }}
      onPointerCancel={() => setHoverLimits(false)}
      onPointerLeave={() => setHoverLimits(false)}
    >
      <BreadthCount value={data.limit_up ?? lastPoint?.limit_up} label={breadthLabels.limitUp} tone='positive' />
      <BreadthCount value={data.limit_down ?? lastPoint?.limit_down} label={breadthLabels.limitDown} tone='negative' />
    </span>
  )

  return (
    <Panel
      className='breadth-panel'
      title={title}
      feed={currentFeed}
      meta={open && cached && status === 'failed' ? copy.loadFailed : undefined}
      headerEnd={limits}
    >
      <div
        className='primary-chart'
        onPointerLeave={() => {
          if (distribution === 'hover' && !distributionRef.current?.contains(document.activeElement)) close()
        }}
        onBlur={leavePanel}
      >
        {interactive ? (
          <button
            type='button'
            className='breadth-summary'
            ref={triggerRef}
            aria-description={`查看${breadthLabels.distribution}`}
            aria-pressed={distribution === 'pinned'}
            onPointerEnter={event => {
              if (event.pointerType !== 'mouse' || open) return
              // Crossing the summary on the way to the chart should not replace it.
              hoverTimer.current = window.setTimeout(() => setDistribution('hover'), 300)
            }}
            onPointerLeave={cancelHover}
            onPointerCancel={cancelHover}
            aria-controls={distributionId}
            onClick={() => {
              cancelHover()
              if (distribution === 'pinned') close()
              else setDistribution('pinned')
            }}
          >
            {counts}
          </button>
        ) : (
          <div className='breadth-summary'>{counts}</div>
        )}
        <div
          id={distributionId}
          className='primary-chart'
          ref={distributionRef}
          data-ready={!!chart}
          onDoubleClick={open && cached && total ? toggleArea : undefined}
        >
          {chart ?? (interactiveCharts && !open ? <OpeningEmpty>{empty}</OpeningEmpty> : empty)}
        </div>
      </div>
    </Panel>
  )
})
