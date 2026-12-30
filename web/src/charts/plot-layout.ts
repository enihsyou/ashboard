import { linearScale } from './kernel.ts'
import type { PlotStyle, SideAxisInsets } from './plot-presets.ts'
import { beijingTime } from '../market/market-time.ts'
import {
  chartDomain,
  labelEdgeInset,
  marketTimeLayout,
  nearestIndex,
  timePositions,
  type MarketTimeAxis,
  type TimedPoint,
} from './geometry.ts'
import { marketMeta } from '../market/market-meta.ts'
import { tradingAxis, type TradingSession } from '../market/trading-time.ts'

const lunchLabelMinWidth = 105
const axisPaddingRatio = 0.08
const maxBarHeightRatio = 0.33
const minBaselineSideRatio = 0.25
const volumeOverlayRatio = 0.6
const volumeStripRatio = 0.22
const maxVolumeStripHeight = 60
const volumeStripGap = 4
const maxBarWidth = 9
const barWidthRatio = 0.92

/** 生成分时坐标和刻度。优先使用显式市场轴，其次用指定市场的全天时段，都省略时按首末采样定范围。 */
export function plotTimeAxis(points: readonly TimedPoint[], width: number, session?: TradingSession, timeAxis?: MarketTimeAxis) {
  const market = timeAxis && marketTimeLayout(timeAxis)
  if (market) {
    return {
      timed: true,
      from: 0,
      to: market.duration,
      positions: market.positions,
      dividers: market.dividers,
      dimmed: market.dimmed,
      ticks: [
        { minute: 0, time: beijingTime(market.start) },
        { minute: market.duration, time: beijingTime(market.end) },
      ],
    }
  }

  const positions = timePositions(points, session)
  if (session) {
    const { start, end, dividers, duration } = tradingAxis(marketMeta.sessions[session]!)
    const ticks = [{ minute: 0, time: beijingTime(start) }]
    if (width >= lunchLabelMinWidth && dividers.length === 1) ticks.push({ minute: dividers[0]!, time: '午休' })
    ticks.push({ minute: duration, time: beijingTime(end) })
    return {
      timed: false,
      from: 0,
      to: duration,
      positions,
      ticks,
      dividers,
      dimmed: [],
    }
  }

  const from = positions[0] ?? 0
  const to = positions.at(-1) ?? from
  const ticks = []
  if (points.length) ticks.push({ minute: from, time: beijingTime(from) })
  if (to !== from) ticks.push({ minute: to, time: beijingTime(to) })
  return { timed: false, from, to, positions, dividers: [], dimmed: [], ticks }
}

function plotDomain(samples: number[], reference: number | undefined, bars?: { above: number; below: number }): [number, number] {
  if (reference === undefined) return chartDomain(samples, reference, axisPaddingRatio)

  const [low, high] = chartDomain(samples, reference, 0)
  const rise = high - reference
  const fall = reference - low
  // With one-sided data, use the opposite excursion to keep the baseline off the edge.
  const above = rise + (rise || fall) * axisPaddingRatio
  const below = fall + (fall || rise) * axisPaddingRatio
  if (!bars) return [reference - below, reference + above]

  // A fraction f of the final span needs f/(1-f) of the opposite side.
  const upperRatio = Math.max(minBaselineSideRatio, bars.above)
  const lowerRatio = Math.max(minBaselineSideRatio, bars.below)
  return [
    reference - Math.max(below, (above * lowerRatio) / (1 - lowerRatio)),
    reference + Math.max(above, (below * upperRatio) / (1 - upperRatio)),
  ]
}

export function volumeLayout(values: readonly (number | null)[], height: number, volume: PlotStyle['volume']) {
  const max = Math.max(0, ...values.map(value => value ?? 0))
  if (!max) return { stripHeight: 0, scale: 0 }
  if (volume === 'overlay') return { stripHeight: 0, scale: (height * volumeOverlayRatio) / max }
  const stripHeight = Math.min(maxVolumeStripHeight, height * volumeStripRatio)
  return { stripHeight, scale: Math.max(0, stripHeight - volumeStripGap) / max }
}

interface FrameInput {
  axis: ReturnType<typeof plotTimeAxis>
  style: PlotStyle
  sideInsets?: SideAxisInsets
  formatChange?: (value: number) => string
  width: number
  height: number
  samples: number[]
  extrema?: number[]
  reference?: number
  priceRange?: readonly [number, number]
  domain?: readonly [number, number]
  barValues: number[]
  bottomValues: (number | null)[]
}

const defaultInsets = { top: 0, left: 2, right: 3 }

function plotBounds({ axis, style, sideInsets, width, height, bottomValues, formatChange }: FrameInput) {
  const time = style.timeAxis
  const showTime = time && (!time.marketOnly || axis.timed)
  const side = style.sideAxis
  const showPrice = side && formatChange && width >= side.minWidth
  const { top, left, right: insetRight } = showPrice ? { ...side, ...sideInsets } : defaultInsets
  const right = Math.max(left, width - insetRight)
  const plotEnd = Math.max(top + 1, height - (showTime ? time.height : 0))
  const { stripHeight, scale: volumeScale } = volumeLayout(bottomValues, plotEnd - top, style.volume)
  return {
    left,
    top,
    right,
    plotEnd,
    stripHeight,
    volumeScale,
    bottom: plotEnd - stripHeight,
    className: showTime && time.className ? `${style.className} ${time.className}` : style.className,
    formatChange: showPrice ? formatChange : undefined,
    ticks: showTime ? axis.ticks : [],
    dividers: style.dividers ? axis.dividers : [],
  }
}

function minuteScale({ from, to, positions }: FrameInput['axis'], left: number, right: number) {
  const pixelsPerMinute = (right - left) / Math.max(1, to - from)
  const xPosition = linearScale(from, Math.max(from + 1, to), left, right)
  const x = (index: number) => xPosition(positions[index] ?? from)
  const minuteAt = linearScale(left, right, from, to)

  function indexAt(pointerX: number) {
    if (!positions.length || right <= left) return
    const minute = minuteAt(pointerX)
    const index = nearestIndex(positions, minute)
    // Snap outside the series, but don't invent a quote inside a missing minute.
    if (minute > positions[0]! && minute < positions.at(-1)! && Math.abs(positions[index]! - minute) > 0.5) return
    return index
  }

  return { x, xPosition, indexAt, positions, pixelsPerMinute, barWidth: Math.min(maxBarWidth, pixelsPerMinute * barWidthRatio) }
}

function baselineBars(values: number[]) {
  const positive = Math.max(0, ...values)
  const negative = -Math.min(0, ...values)
  const peak = Math.max(positive, negative)
  if (!peak) return
  const ratio = maxBarHeightRatio / peak
  return { ratio, above: positive * ratio, below: negative * ratio }
}

type Domain = readonly [number, number]

// Expand around the midpoint to preserve room already reserved on both sides of the baseline.
function insetDomain([low, high]: Domain, values: readonly number[], height: number, inset: number): Domain {
  const dataHeight = height - 2 * inset
  if (dataHeight <= 0 || !values.length) return [low, high]
  const center = (high + low) / 2
  const radius = Math.max(...values.map(value => Math.abs(value - center)))
  const extra = Math.max(0, (radius * height) / dataHeight - (high - low) / 2)
  return [low - extra, high + extra]
}

function verticalDomain(
  { domain, priceRange, samples, reference, style, extrema }: FrameInput,
  height: number,
  bars: ReturnType<typeof baselineBars>,
): Domain {
  if (domain) return domain
  const range = priceRange ? chartDomain(priceRange, undefined, axisPaddingRatio) : plotDomain(samples, reference, bars)
  if (extrema?.length) return insetDomain(range, extrema, height, labelEdgeInset)
  if (style.keepMarkersInside) return insetDomain(range, priceRange ?? samples, height, style.markerRadius)
  return range
}

/** 为曲线、柱形和指针计算共用坐标。显式 domain 固定纵轴两端，适合需要和背景区域对齐的图。 */
export function plotFrame(input: FrameInput) {
  const { axis, style, reference, barValues } = input
  const bounds = plotBounds(input)
  const { top, bottom, left, right } = bounds
  const minutes = minuteScale(axis, left, right)
  const bars = baselineBars(barValues)
  const [low, high] = verticalDomain(input, bottom - top, bars)
  const y = linearScale(high, low, top, bottom)
  const visibleReference = reference !== undefined && reference >= low && reference <= high ? reference : undefined

  return {
    ...bounds,
    ...minutes,
    y,
    low,
    high,
    projection: [left, right, top, bottom, axis.from, axis.to],
    gridValues: style.grid(visibleReference, low, high),
    barZero: bars && visibleReference !== undefined ? y(visibleReference) : undefined,
    barScale: (bottom - top) * (bars?.ratio ?? 0),
  }
}

export type PlotFrame = ReturnType<typeof plotFrame>
