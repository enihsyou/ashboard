import { breadthLabels } from '../copy'
import { memo, useId } from 'react'
import { useInspection } from './useInspection'
import type { BreadthBin, BreadthDistributionStats, BreadthPoint } from '../contract'
import { ChartTip } from './ChartTip'
import { formatDelta, formatInteger } from '../presentation'
import { SeriesPlot } from './SeriesPlot'
import { breadthSegments, breadthSeries, distributionAxis, distributionSamples } from './breadth-layout'
import type { PlotFrame } from './plot-layout'
import { usePlotSize } from './usePlotSize'

interface DistributionProps {
  stale: boolean
  bins: readonly BreadthBin[]
  stats: BreadthDistributionStats | null
}

export function BreadthDistribution({ bins, stats, stale }: DistributionProps) {
  const { ref, width, height, text } = usePlotSize(distributionSamples)
  const legendId = useId()
  const orderedBins = bins.toReversed()
  const { left, right, columnWidth, center, x, tickX, markerX, showTick, indexAt } = distributionAxis(bins.length, width, text)
  const top = (stats ? 16 : 0) + Math.max(17, (text.count?.height ?? 0) + 3)
  const bottom = height - Math.max(17, (text.percent?.height ?? 0) + 3)
  const size = columnWidth * 0.76
  const max = Math.max(0, ...orderedBins.map(bin => bin.count))
  const peak = orderedBins.findIndex(bin => bin.count === max)
  // Offset the 3px dashes so both colors remain visible when the lines coincide.
  const markers = stats
    ? [
        { label: '平均', value: stats.mean_pct, color: 'charts-violet', offset: 0 },
        { label: breadthLabels.median, value: stats.median_pct, color: 'charts-amber', offset: 3 },
      ]
    : []
  const { active, handlers } = useInspection({
    width,
    x,
    indexAt,
    anchorYRatio: 0.5,
    items: orderedBins,
    initial: center,
  })

  return (
    <div
      ref={ref}
      className='charts-plot charts-full-plot'
      aria-label={`最新${breadthLabels.distribution}，按回车查看各档`}
      aria-describedby={stats ? legendId : undefined}
      tabIndex={0}
      {...handlers}
    >
      {stats && (
        <div id={legendId} className='charts-distribution-legend'>
          {markers.map(({ label, value, color, offset }) => (
            <span key={label} className={color}>
              <svg aria-hidden='true' width='15' height='6'>
                <line className='charts-distribution-marker charts-dashed' x1='0' x2='15' y1='3' y2='3' strokeDashoffset={offset} />
              </svg>
              {label} {formatDelta(value, '%')}
            </span>
          ))}
        </div>
      )}
      {right > left && bottom > top && (
        <svg className='charts-svg' viewBox={`0 0 ${width} ${height}`} aria-hidden='true'>
          <line className='charts-grid' x1={left} x2={right} y1={bottom} y2={bottom} />
          {max > 0 && (
            <>
              <line className='charts-grid' x1={left} x2={right} y1={top} y2={top} />
              <text className='charts-tick' x={tickX(peak, 'count')} y={top - 4} textAnchor='middle'>
                {formatInteger(max)}
              </text>
            </>
          )}
          {orderedBins.map((bin, index) => {
            const mid = x(index)
            const barHeight = max ? (bin.count / max) * (bottom - top) : 0
            const color = stale || bin.direction === 'neutral' ? 'muted' : bin.direction
            return (
              <g key={bin.range} className={`charts-${color}`}>
                {active?.index === index && (
                  <rect className='charts-bin-highlight' x={mid - columnWidth / 2} y={top} width={columnWidth} height={bottom - top} />
                )}
                <rect
                  className='charts-bin-bar'
                  x={mid - size / 2}
                  y={bottom - barHeight}
                  width={size}
                  height={barHeight}
                  rx={Math.min(1.5, size / 2)}
                />
                {showTick(index) && (
                  <text className='charts-tick' textAnchor='middle' x={tickX(index)} y={height - 3}>
                    {bin.label}
                  </text>
                )}
              </g>
            )
          })}
          {active && <line className='charts-crosshair' x1={x(active.index)} x2={x(active.index)} y1={top} y2={bottom} />}
          {markers.map(({ label, value, color, offset }) => {
            const position = markerX(value)
            return (
              <line
                key={label}
                className={`charts-distribution-marker charts-dashed ${color}`}
                x1={position}
                x2={position}
                y1={top}
                y2={bottom}
                strokeDashoffset={offset}
              />
            )
          })}
        </svg>
      )}
      {active && (
        <ChartTip
          heading={active.item.range}
          position={active.position}
          rows={[{ name: '家数', value: formatInteger(active.item.count) }]}
        />
      )}
    </div>
  )
}

const gradients = [
  { direction: 'up', y1: '0%', y2: '100%' },
  { direction: 'down', y1: '100%', y2: '0%' },
] as const

function StackedBreadth({ points, frame }: { points: readonly BreadthPoint[]; frame: PlotFrame }) {
  const id = useId()
  const segments = breadthSegments(points, frame)
  return (
    <>
      <defs>
        {gradients.map(({ direction, y1, y2 }) => (
          <linearGradient key={direction} id={`${id}-${direction}`} x1='0' x2='0' y1={y1} y2={y2} className={`charts-${direction}`}>
            <stop offset='0%' stopColor='color-mix(in srgb, currentColor 82%, gray)' stopOpacity={0.05} />
            <stop offset='100%' stopColor='color-mix(in srgb, currentColor 82%, gray)' stopOpacity={0.25} />
          </linearGradient>
        ))}
      </defs>
      {segments.map(({ start, left, right, up, down }) => (
        <g key={start}>
          <polygon points={`${left} ${frame.top} ${up} ${right} ${frame.top}`} fill={`url(#${id}-up)`} />
          <polygon points={`${left} ${frame.bottom} ${down} ${right} ${frame.bottom}`} fill={`url(#${id}-down)`} />
          <polyline points={up} className='charts-series charts-up' />
          <polyline points={down} className='charts-series charts-down' />
        </g>
      ))}
    </>
  )
}

export const BreadthChart = memo(function BreadthChart({
  points,
  total = 0,
  area = false,
  showLimits,
  onToggle,
}: {
  total?: number
  area?: boolean
  points: readonly BreadthPoint[]
  showLimits: boolean
  onToggle?: () => void
}) {
  const { stacked, ...series } = breadthSeries(points, total, area, showLimits)
  return (
    <SeriesPlot
      {...series}
      preset='full'
      points={points}
      session='mainland'
      onToggle={onToggle}
      format={value => `${formatInteger(value)} 家`}
      underlay={stacked ? frame => <StackedBreadth points={points} frame={frame} /> : undefined}
    />
  )
})
