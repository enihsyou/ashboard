import {
  chartDomain,
  placeExtrema,
  placePointLabel,
  type MarketTimeAxis,
  type PointLabel,
  type TimedPoint,
  type TradingSession,
} from './geometry.ts'
import { linearScale } from './kernel.ts'
import { plotFrame, plotTimeAxis, type PlotFrame } from './plot-layout.ts'
import { plotPresets, type PlotPreset, type SideAxisInsets } from './plot-presets.ts'
import { createSeriesHistory } from './series-history.ts'

export type SeriesColor = 'limit-up' | 'limit-down' | 'up' | 'down' | 'accent' | 'muted' | 'amber' | 'violet'

export interface Series<T> {
  label: string
  color: SeriesColor
  value: (point: T) => number | null
  overlayScale?: boolean
  lineStyle?: 'dashed' | 'forecast'
  behind?: boolean
  width?: number
  showExtrema?: boolean
}

export interface SeriesInput<T> {
  points: readonly T[]
  series: readonly Series<T>[]
  reference?: number
  priceRange?: readonly [number, number]
  domain?: readonly [number, number]
  session?: TradingSession
  timeAxis?: MarketTimeAxis
  preset: PlotPreset
  format: (value: number) => string
  formatChange?: (value: number) => string
  pointLabel?: PointLabel
  baselineBars?: (point: T) => number | null
  bottomBars?: {
    label: string
    value: (point: T) => number | null
    color: (point: T, index: number) => SeriesColor
  }
}

export type SeriesHistory = ReturnType<typeof createSeriesHistory>

const minViewportSize = 10

function sampleLines<T>({ points, series }: SeriesInput<T>, histories: SeriesHistory[]) {
  const lines = series.map((item, index) => {
    const values = points.map(item.value)
    const history = (histories[index] ??= createSeriesHistory())
    return { item, values, ...history(values) }
  })
  const samples: number[] = []
  const overlay: number[] = []
  for (const { item, samples: values } of lines) {
    const target = item.overlayScale ? overlay : samples
    target.push(...values)
  }
  const marked = lines.find(({ item }) => item.showExtrema)
  const values = marked?.samples ?? []
  const extrema = values.length ? [...new Set([Math.max(...values), Math.min(...values)])] : []
  return { lines, samples, overlay, marked, extrema }
}

function projectLines<T>(
  { lines, overlay, marked, extrema }: ReturnType<typeof sampleLines<T>>,
  frame: PlotFrame,
  format: SeriesInput<T>['format'],
  label?: PointLabel,
) {
  const { x, top, bottom, positions, projection } = frame
  const main = { y: frame.y, key: [...projection, frame.low, frame.high] }
  // Overlay lines share the rectangle without affecting the primary scale.
  const [low, high] = chartDomain(overlay)
  const secondary = { y: linearScale(high, low, top, bottom), key: [...projection, low, high] }
  const scale = (item: Series<T>) => (item.overlayScale ? secondary : main)
  const paths = lines
    .toSorted((a, b) => Number(!!b.item.behind) - Number(!!a.item.behind))
    .map(({ item, path, values }) => {
      const { y, key } = scale(item)
      return { item, values, y, ...path(x, y, positions, key, !!item.lineStyle) }
    })
  const value = label && lines[0]?.values[label.index]
  const pointLabel = label && value != null ? placePointLabel(label, value, frame) : undefined
  if (!marked) return { paths, labels: [], pointLabel }
  const labeledValue = pointLabel && marked.values[pointLabel.index]
  const labels = placeExtrema(
    extrema
      .filter(value => value !== labeledValue)
      .map(value => ({
        value,
        start: x(marked.values.indexOf(value)),
        level: scale(marked.item).y(value),
        text: format(value),
      })),
    paths,
    frame,
    pointLabel,
  )
  return { paths, labels, pointLabel }
}

function projectBars<T>({ points, bottomBars }: SeriesInput<T>, frame: PlotFrame, barValues: number[], bottomValues: (number | null)[]) {
  const bars = {
    positions: frame.positions,
    origin: frame.xPosition(0),
    pixels: frame.pixelsPerMinute,
    width: frame.barWidth,
  }
  const baseline =
    frame.barZero === undefined
      ? undefined
      : {
          ...bars,
          values: barValues,
          zero: frame.barZero,
          scale: frame.barScale,
        }
  const volume =
    bottomBars && frame.volumeScale > 0
      ? {
          ...bars,
          values: bottomValues,
          zero: frame.plotEnd,
          scale: frame.volumeScale,
          colors: points.map(bottomBars.color),
          label: frame.formatChange && frame.stripHeight > 0 ? bottomBars.label : undefined,
        }
      : undefined
  return { baseline, volume }
}

export function prepareSeries<T extends TimedPoint>(
  input: SeriesInput<T>,
  width: number,
  height: number,
  histories: SeriesHistory[],
  sideInsets?: SideAxisInsets,
) {
  const { points, session, timeAxis, preset, format, baselineBars, bottomBars } = input
  const axis = plotTimeAxis(points, width, session, timeAxis)
  const style = plotPresets[preset]
  const data = sampleLines(input, histories)
  const barValues = baselineBars ? points.map(point => baselineBars(point) ?? 0) : []
  const bottomValues = bottomBars ? points.map(bottomBars.value) : []
  const frame = plotFrame({
    ...input,
    width,
    height,
    axis,
    style,
    sideInsets,
    samples: data.samples,
    extrema: data.marked?.item.overlayScale ? undefined : data.extrema,
    barValues,
    bottomValues,
  })
  const visible = width > minViewportSize && height > minViewportSize && (points.length > 0 || axis.timed)
  const projected = visible ? projectLines(data, frame, format, input.pointLabel) : { paths: [], labels: [], pointLabel: undefined }
  return {
    frame,
    visible,
    dimmed: axis.dimmed,
    markerRadius: style.markerRadius,
    ...projected,
    ...projectBars(input, frame, barValues, bottomValues),
  }
}
