export const sideLabelGap = 5

export interface SideAxisInsets {
  left: number
  right: number
}

export interface SideAxisStyle extends SideAxisInsets {
  minWidth: number
  top: number
  samples?: {
    left: readonly string[]
    right: readonly string[]
  }
}

export function sideAxisInset(samples: readonly string[], measure: (sample: string) => number, gap = sideLabelGap) {
  const maxWidth = Math.max(0, ...samples.map(measure))
  return Math.ceil(maxWidth + gap)
}

export function measureSideAxis(sideAxis: SideAxisStyle): SideAxisInsets {
  const fallback = { left: sideAxis.left, right: sideAxis.right }
  const { samples } = sideAxis
  if (typeof document === 'undefined' || !samples) return fallback
  const host = document.createElement('div')
  host.className = 'charts-plot'
  host.style.cssText = 'position:absolute;visibility:hidden;pointer-events:none;inset:0;overflow:hidden'
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  const text = document.createElementNS('http://www.w3.org/2000/svg', 'text')
  text.setAttribute('class', 'charts-tick charts-price-tick')
  svg.append(text)
  host.append(svg)
  document.body.append(host)
  try {
    const measure = (sample: string) => {
      text.textContent = sample
      return text.getComputedTextLength()
    }
    const left = sideAxisInset(samples.left, measure)
    const right = sideAxisInset(samples.right, measure)
    return {
      left: left > sideLabelGap ? left : fallback.left,
      right: right > sideLabelGap ? right : fallback.right,
    }
  } finally {
    host.remove()
  }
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
    samples: { left: ['00000.00'], right: ['+00.00%'] },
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
