import type { TextSizes } from './svg-text'

export const sideLabelGap = 5

export interface SideAxisInsets {
  left: number
  right: number
}

export interface SideAxisStyle extends SideAxisInsets {
  minWidth: number
  top: number
}

// Fixed samples keep the plot still when the quote or selected index changes.
const priceTick = 'charts-tick charts-price-tick'
export const sideAxisSamples = {
  left: { texts: ['00000.00'], className: priceTick },
  right: { texts: ['+00.00%', '-00.00%'], className: priceTick },
}

export function sideAxisInsets({ left, right }: TextSizes<keyof typeof sideAxisSamples>): SideAxisInsets | undefined {
  if (left && right) return { left: left.width + sideLabelGap, right: right.width + sideLabelGap }
}

export interface PlotStyle {
  className: string
  sideAxis?: SideAxisStyle
  timeAxis?: { height: number; marketOnly?: boolean; className?: string }
  markerRadius: number
  keepMarkersInside?: boolean
  dividers: boolean
  volume: 'strip' | 'overlay'
  grid: (reference: number | undefined, low: number, high: number) => number[]
}

const full: PlotStyle = {
  className: 'charts-plot charts-full-plot',
  sideAxis: {
    minWidth: 210,
    top: 10,
    left: 60,
    right: 56,
  },
  timeAxis: { height: 20 },
  markerRadius: 2.3,
  dividers: true,
  volume: 'strip',
  grid: (reference, low, high) => [...new Set([high, reference ?? (low + high) / 2, low])],
}

const spark: PlotStyle = {
  className: 'charts-plot charts-spark',
  timeAxis: { height: 14, marketOnly: true, className: 'charts-timed-spark' },
  markerRadius: 1.65,
  dividers: true,
  volume: 'overlay',
  grid(reference) {
    if (reference === undefined) return []
    return [reference]
  },
}

const compact: PlotStyle = {
  ...spark,
  className: 'charts-plot charts-spark charts-spark-compact',
  timeAxis: undefined,
  keepMarkersInside: true,
  dividers: false,
}

export const plotPresets = { full, spark, compact }
export type PlotPreset = keyof typeof plotPresets
