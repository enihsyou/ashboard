import { copy } from '../copy'
import { useInspection } from './useInspection'
import { memo, use, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { LoadState } from '../contract'
import { DashboardCapabilities } from '../dashboard-view'
import { loadMessage } from '../market/data-status'
import { ChartTip, type TipRow } from './ChartTip'
import type { TimedPoint } from './geometry'
import type { PlotFrame } from './plot-layout'
import { measureSideAxis, plotPresets, sideLabelGap, type SideAxisInsets, type SideAxisStyle } from './plot-presets'
import { diffSeriesPoints } from './kernel'
import { prepareSeries, type Series, type SeriesColor, type SeriesHistory, type SeriesInput } from './series-layout'
import { usePlotSize } from './usePlotSize'

export type { Series } from './series-layout'

interface SeriesPlotProps<T> extends SeriesInput<T> {
  label: string
  chartState?: LoadState
  tipSeries?: readonly Series<T>[]
  onToggle?: () => void
  initialIndex?: number
  tabIndex?: number
  bands?: readonly { start: number; end: number; count: number }[]
  underlay?: (frame: PlotFrame) => ReactNode
  tipContent?: (point: T) => ReactNode
  detail?: (point: T) => readonly TipRow[]
}

interface BarProps {
  values: readonly (number | null)[]
  colors?: readonly SeriesColor[]
  positions: readonly number[]
  origin: number
  pixels: number
  zero: number
  scale: number
  width: number
}

function bar({ values, colors, positions, origin, pixels, zero, scale, width }: BarProps, index: number) {
  const value = values[index]
  if (!value) return null
  const height = Math.abs(value) * scale
  const color = colors?.[index] ?? (value > 0 ? 'up' : 'down')
  return (
    <rect
      key={index}
      className={`charts-${colors ? 'minute' : 'baseline'}-bar charts-${color}`}
      x={origin + positions[index]! * pixels - width / 2}
      y={value > 0 ? zero - height : zero}
      width={width}
      height={height}
    />
  )
}

const HistoryBars = memo(
  function HistoryBars(props: BarProps) {
    return props.values.slice(0, -1).map((_, index) => bar(props, index))
  },
  (a, b) =>
    a.origin === b.origin &&
    a.pixels === b.pixels &&
    a.width === b.width &&
    a.zero === b.zero &&
    a.scale === b.scale &&
    diffSeriesPoints(a.positions, b.positions) === 'same' &&
    diffSeriesPoints(a.values, b.values) !== 'rebuild' &&
    diffSeriesPoints(a.colors ?? [], b.colors ?? []) !== 'rebuild',
)

function Bars(props: BarProps) {
  return (
    <>
      <HistoryBars {...props} />
      {bar(props, props.values.length - 1)}
    </>
  )
}

function ExtremeLabel({ text, x, y, toRight }: { text: string; x: number; y: number; toRight: boolean }) {
  const label = useRef<SVGTextElement>(null)
  const background = useRef<SVGRectElement>(null)

  useLayoutEffect(() => {
    const number = label.current!
    const rect = background.current!
    const fitBackground = () => {
      const bounds = number.getBBox()
      const horizontalPadding = 1.5
      rect.setAttribute('x', String(bounds.x - horizontalPadding))
      rect.setAttribute('y', String(bounds.y))
      rect.setAttribute('width', String(bounds.width + 2 * horizontalPadding))
      rect.setAttribute('height', String(bounds.height))
    }
    fitBackground()
    document.fonts.addEventListener('loadingdone', fitBackground)
    return () => document.fonts.removeEventListener('loadingdone', fitBackground)
  }, [text, toRight])

  return (
    <g transform={`translate(${x}, ${y})`}>
      <rect ref={background} fill='var(--surface)' />
      <text ref={label} className='charts-tick' textAnchor={toRight ? 'end' : 'start'} dominantBaseline='central'>
        {text}
      </text>
    </g>
  )
}

const timeLabelBottomInset = 4
const sideAxisCache = new WeakMap<SideAxisStyle, SideAxisInsets>()

function useSideAxis(sideAxis?: SideAxisStyle) {
  const [insets, setInsets] = useState<SideAxisInsets | undefined>(() => sideAxis && sideAxisCache.get(sideAxis))

  useLayoutEffect(() => {
    if (!sideAxis?.samples) return
    const update = () => {
      const next = measureSideAxis(sideAxis)
      sideAxisCache.set(sideAxis, next)
      setInsets(current => (current?.left === next.left && current?.right === next.right ? current : next))
    }
    if (!sideAxisCache.has(sideAxis)) update()
    document.fonts.addEventListener('loadingdone', update)
    return () => document.fonts.removeEventListener('loadingdone', update)
  }, [sideAxis])

  return insets
}

function tickAnchor(index: number, count: number) {
  if (index === 0) return 'start'
  return index === count - 1 ? 'end' : 'middle'
}

function renderSeries<T extends TimedPoint>(
  props: SeriesPlotProps<T>,
  width: number,
  height: number,
  histories: SeriesHistory[],
  sideInsets?: SideAxisInsets,
) {
  const {
    frame,
    visible,
    paths,
    labels: extrema,
    markerRadius,
    dimmed,
    baseline,
    volume,
  } = prepareSeries(props, width, height, histories, sideInsets)
  const { top, left, right, bottom, plotEnd, formatChange, xPosition, y, ticks, dividers, gridValues } = frame

  function interval(start: number, end: number) {
    const x = xPosition(start)
    return { x, y: top, width: xPosition(end) - x, height: plotEnd - top }
  }

  function renderLine({ item, path, marker, tail }: (typeof paths)[number]) {
    const stroke = item.width ? { strokeWidth: item.width } : undefined
    if (!marker) return null
    return (
      <g key={item.label} className={`charts-${item.color}${item.behind ? ' charts-series-behind' : ''}`}>
        <path className={item.dashed ? 'charts-series charts-dashed' : 'charts-series'} style={stroke} d={path} />
        {tail && <path className='charts-series' style={stroke} d={tail} />}
        <circle className='charts-marker' {...marker} r={markerRadius} />
      </g>
    )
  }

  const content = visible && (
    <>
      {props.bands?.map(({ start, end, count }) => (
        <rect key={start} {...interval(start, end)} fill='var(--amber)' opacity={0.68 - 0.52 * 0.8 ** (count - 1)} />
      ))}
      {dimmed.map(([start, end]) => (
        <rect key={start} className='charts-outside-hours' {...interval(start, end)} />
      ))}
      {gridValues.map(value => (
        <g key={value}>
          <line className='charts-grid' x1={left} x2={right} y1={y(value)} y2={y(value)} />
          {formatChange && (
            <>
              <text
                className='charts-tick charts-price-tick'
                x={left - sideLabelGap}
                y={y(value)}
                textAnchor='end'
                dominantBaseline='central'
              >
                {props.format(value)}
              </text>
              <text className='charts-tick charts-price-tick' x={right + sideLabelGap} y={y(value)} dominantBaseline='central'>
                {formatChange(value)}
              </text>
            </>
          )}
        </g>
      ))}
      {props.underlay?.(frame)}
      {dividers.map(minute => (
        <line key={minute} className='charts-reference' x1={xPosition(minute)} x2={xPosition(minute)} y1={top} y2={plotEnd} />
      ))}
      {baseline && <Bars {...baseline} />}
      {extrema.map(({ value, start, level, inner, end, labelY }) =>
        level === labelY ? (
          <line key={value} className='charts-reference charts-baseline' x1={start} x2={end} y1={level} y2={level} />
        ) : (
          <polyline
            key={value}
            className='charts-reference charts-baseline'
            points={`${start},${level} ${inner},${level} ${inner},${labelY} ${end},${labelY}`}
          />
        ),
      )}
      {paths.map(renderLine)}
      {volume && (
        <>
          {volume.label && (
            <text
              className='charts-tick'
              x={left - sideLabelGap}
              y={bottom + frame.stripHeight / 2}
              textAnchor='end'
              dominantBaseline='central'
            >
              {volume.label}
            </text>
          )}
          <Bars {...volume} />
        </>
      )}
      {ticks.map((tick, index) => (
        <text
          key={tick.minute}
          className='charts-tick'
          x={xPosition(tick.minute)}
          y={height - timeLabelBottomInset}
          textAnchor={tickAnchor(index, ticks.length)}
        >
          {tick.time}
        </text>
      ))}
    </>
  )
  const labels = extrema.map(({ value, text, labelY, end, toRight }) => (
    <ExtremeLabel key={value} text={text} x={end} y={labelY} toRight={toRight} />
  ))
  return { frame, visible, content, labels }
}

export function SeriesPlot<T extends TimedPoint>(props: SeriesPlotProps<T>) {
  const { label, points, chartState = 'ready', tipSeries = props.series, onToggle, format, tipContent, detail, bands } = props
  const { ref, width, height } = usePlotSize()
  const streamFailed = use(DashboardCapabilities).streamFailed
  const hint = points.length ? '按回车查看分钟明细' : loadMessage(chartState, copy.noIntraday, streamFailed)
  const histories = useMemo<SeriesHistory[]>(() => [], [])
  const sideInsets = useSideAxis(props.formatChange ? plotPresets[props.preset].sideAxis : undefined)
  // Pointer movement updates the crosshair and tooltip without rebuilding SVG paths.
  const { frame, visible, content, labels } = useMemo(
    () => renderSeries(props, width, height, histories, sideInsets),
    [props, width, height, histories, sideInsets],
  )
  const { x, top, indexAt, className, plotEnd } = frame
  const { active, handlers } = useInspection({
    width,
    x,
    indexAt,
    anchorYRatio: top / height,
    items: points,
    initial: props.initialIndex ?? points.length - 1,
    onToggle,
  })

  function tipRows(point: T): TipRow[] {
    const rows = tipSeries.map(item => {
      const value = item.value(point)
      const color = tipSeries.length > 1 ? item.color : undefined
      return { name: item.label, color, value: value === null ? '—' : format(value) }
    })
    return [...rows, ...(detail?.(point) ?? [])]
  }

  return (
    <div
      ref={ref}
      className={className}
      aria-label={`${label}，${hint}`}
      tabIndex={points.length ? (props.tabIndex ?? 0) : undefined}
      {...handlers}
    >
      {visible && (
        <svg className='charts-svg' data-bands={bands?.length || undefined} viewBox={`0 0 ${width} ${height}`} aria-hidden='true'>
          {content}
          {active && <line className='charts-crosshair' x1={x(active.index)} x2={x(active.index)} y1={top} y2={plotEnd} />}
          {labels}
        </svg>
      )}
      {!points.length && (
        <span className='charts-empty' data-loading={chartState === 'loading' && !streamFailed} aria-hidden='true'>
          {hint}
        </span>
      )}
      {active && (
        <ChartTip
          position={active.position}
          content={tipContent?.(active.item)}
          pinned={active.pinned}
          heading={active.item.time}
          rows={tipRows(active.item)}
        />
      )}
    </div>
  )
}
