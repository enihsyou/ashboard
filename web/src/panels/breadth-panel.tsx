import { useEffect, useId, useRef, useState } from 'react'
import { BreadthChart } from '../charts'
import { BreadthDistribution } from '../charts/BreadthChart'
import type { Breadth } from '../contract'
import { copy } from '../copy'
import { formatInteger } from '../presentation'
import { useNumberFlash } from '../use-number-flash'
import { Empty, Panel } from './shared'

function BreadthCount({ value, label, tone }: { value?: number | null; label: string; tone: string }) {
  const displayed = formatInteger(value)
  const numberRef = useNumberFlash<HTMLElement>(value, displayed)
  return <span className={tone}><strong ref={numberRef} data-ready={value != null}>{displayed}</strong><span>{label}</span></span>
}

export function BreadthPanel({ data, showFlat = true }: { data?: Breadth; showFlat?: boolean }) {
  const [distribution, setDistribution] = useState<'hover' | 'pinned'>()
  const distributionId = useId()
  const triggerRef = useRef<HTMLButtonElement>(null)
  const distributionRef = useRef<HTMLDivElement>(null)
  const bins = data?.bins
  const hasDistribution = Boolean(bins?.length)
  const showDistribution = hasDistribution && Boolean(distribution)
  const feed = showDistribution ? data?.distribution_feed : data?.feed
  const lastPoint = data?.points.at(-1)
  const counts = (
    <>
      <BreadthCount value={data?.up ?? lastPoint?.up} label={copy.breadth.up} tone="positive" />
      <BreadthCount value={data?.down ?? lastPoint?.down} label={copy.breadth.down} tone="negative" />
      {showFlat && <BreadthCount value={data?.flat} label={copy.breadth.flat} tone="neutral" />}
    </>
  )

  useEffect(() => {
    if (!showDistribution) return

    function dismissOnEscape(event: KeyboardEvent) {
      if (event.key !== 'Escape') return
      if (distributionRef.current?.contains(document.activeElement)) triggerRef.current?.focus()
      setDistribution(undefined)
    }

    function dismissOnOutsidePress(event: PointerEvent) {
      const target = event.target as Node
      if (!triggerRef.current?.contains(target) && !distributionRef.current?.contains(target)) {
        setDistribution(undefined)
      }
    }

    document.addEventListener('keydown', dismissOnEscape)
    document.addEventListener('pointerdown', dismissOnOutsidePress)
    return () => {
      document.removeEventListener('keydown', dismissOnEscape)
      document.removeEventListener('pointerdown', dismissOnOutsidePress)
    }
  }, [showDistribution])

  return (
    <Panel title={showDistribution ? '涨跌幅分布' : copy.breadth.title} feed={feed} delayAsOf={feed?.as_of} className="breadth-panel">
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
        {hasDistribution ? (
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
        {data?.sentiment && <p className="sentiment">市场情绪 · {data.sentiment}</p>}
        <div id={distributionId} className="primary-chart" ref={distributionRef}
          data-ready={Boolean(data?.points.length || showDistribution)}>
          {showDistribution && bins
            ? <BreadthDistribution bins={bins} />
            : data?.points.length
              ? <BreadthChart points={data.points} />
              : <Empty state={data?.points_state} />}
        </div>
      </div>
    </Panel>
  )
}
