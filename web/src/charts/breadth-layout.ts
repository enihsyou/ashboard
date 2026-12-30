import { breadthLabels } from '../copy.ts'
import type { BreadthPoint } from '../contract'
import { adjacentMinutes } from './geometry.ts'
import type { PlotFrame } from './plot-layout'
import type { Series } from './series-layout'
import type { TextSizes } from './svg-text'

export const distributionSamples = {
  count: { texts: ['0000'], className: 'charts-tick' },
  percent: { texts: ['-10%', '+10%'], className: 'charts-tick' },
}

/** 为涨跌分布生成横轴，每档 1 个百分点，以零为中心，两端容纳超出范围的涨跌幅。 */
export function distributionAxis(count: number, width: number, text: TextSizes<keyof typeof distributionSamples> = {}) {
  const left = 2
  const right = width - left
  const center = Math.floor(count / 2)
  const columnWidth = (right - left) / Math.max(1, count)
  const x = (index: number) => left + (index + 0.5) * columnWidth
  function tickX(index: number, kind: keyof typeof distributionSamples = 'percent') {
    const label = text[kind]
    const inset = label ? label.width / 2 + left : 18
    return Math.max(inset, Math.min(width - inset, x(index)))
  }

  // The outer label moves inward at narrow widths. Check the space after clamping.
  const spacing = (text.percent?.width ?? 0) + 2
  const tickStep =
    [5, 10].find(step => {
      if (step === 5 && right - left < 155) return false
      const first = center - Math.floor((center - 1) / step) * step
      return tickX(first + step) - tickX(first) >= spacing
    }) ?? count
  return {
    left,
    right,
    columnWidth,
    center,
    x,
    tickX,
    markerX: (percent: number) => x(Math.max(0, Math.min(count - 1, center + percent))),
    showTick: (index: number) => index > 0 && index < count - 1 && (index - center) % tickStep === 0,
    indexAt(pointerX: number) {
      const index = Math.floor((pointerX - left) / columnWidth)
      if (index >= 0 && index < count) return index
    },
  }
}

const up: Series<BreadthPoint> = { label: breadthLabels.up, color: 'up', value: point => point.movers.up }
const down: Series<BreadthPoint> = { label: breadthLabels.down, color: 'down', value: point => point.movers.down }
const limitStyle = { overlayScale: true, width: 1 }
const limits: Series<BreadthPoint>[] = [
  { ...limitStyle, label: breadthLabels.limitUp, color: 'limit-up', value: point => point.limits?.up ?? null, tipGap: true },
  { ...limitStyle, label: breadthLabels.limitDown, color: 'limit-down', value: point => point.limits?.down ?? null },
]

export function breadthSeries(points: readonly BreadthPoint[], total: number, area: boolean, showLimits: boolean) {
  const bounded = total > 0 && points.every(point => point.movers.up + point.movers.down <= total)
  const domain = bounded ? ([0, total] as const) : undefined
  const extra = showLimits ? limits : []
  if (!area || !bounded)
    return {
      domain,
      stacked: false,
      label: showLimits ? '涨跌及涨跌停家数分时' : breadthLabels.intraday,
      series: [up, down, ...extra],
    }
  const flat: Series<BreadthPoint> = {
    label: breadthLabels.flat,
    color: 'muted',
    value: point => total - point.movers.up - point.movers.down,
  }
  return {
    domain,
    stacked: true,
    label: '涨跌平家数占比',
    series: extra,
    tipSeries: [up, flat, down, ...extra],
  }
}

/** 按分钟结束时刻绘制涨跌家数区段，缺失和未到的分钟留空。 */
export function breadthSegments(points: readonly BreadthPoint[], frame: PlotFrame) {
  const { positions, x, xPosition, y, high } = frame
  const segments = []
  for (let start = 0; start < points.length;) {
    let end = start
    while (end + 1 < points.length && adjacentMinutes(positions, end + 1)) end++
    const left = xPosition(Math.max(0, positions[start]! - 1))
    const rising = [left, y(high - points[start]!.movers.up)]
    const falling = [left, y(points[start]!.movers.down)]
    for (let i = start; i <= end; i++) {
      rising.push(x(i), y(high - points[i]!.movers.up))
      falling.push(x(i), y(points[i]!.movers.down))
    }
    segments.push({ start, left, right: x(end), up: rising.join(' '), down: falling.join(' ') })
    start = end + 1
  }
  return segments
}
