import { bandWidths, peakRow, priceHistory, type PriceBands, type PriceHistory } from './price-profile.ts'
import { inspectionIndex } from '../keyboard-nav.ts'
import type { Windows } from './profile-analysis'
import type { TextSizes } from './svg-text'

// Cover four-digit stock prices across zoom levels, including the heavier cursor.
const prices = ['0000.00']
const dates = ['00/00']
export const profileSamples = {
  price: { texts: prices },
  priceCursor: { texts: prices, className: 'cursor' },
  date: { texts: dates, className: 'middle' },
  dateCursor: { texts: dates, className: 'cursor' },
}

export function profileAxes(text: TextSizes<keyof typeof profileSamples>) {
  const priceWidth = Math.max(text.price?.width ?? 0, text.priceCursor?.width ?? 0) || 49
  const dateWidth = Math.max(text.date?.width ?? 0, text.dateCursor?.width ?? 0) || 34
  const textHeight = Math.max(0, ...Object.values(text).map(size => size?.height ?? 0))
  const cursorHeight = Math.max(18, textHeight + 4)
  const cursorWidth = dateWidth + 8
  return { left: priceWidth + 15, cursorWidth, cursorHeight, bottom: cursorHeight + 6 }
}

export type Cell = { index: number; day: number }
export type ProfileArea = { low: number; high: number; first: number; last: number }

export type ProfileView = {
  area?: ProfileArea & { automatic?: number }
  windows?: Windows
  previous?: ProfileView
}
export type Tool = 'zoom' | keyof Windows

export function fullArea(history: PriceHistory): ProfileArea {
  return { first: 0, last: history.days.length - 1, low: history.low, high: history.high }
}

export function zoomView(view: ProfileView, history: PriceHistory, target: ProfileArea): ProfileView {
  const bounds = fullArea(history)
  const current = view.area ?? bounds
  const next = { ...target, low: Math.max(bounds.low, target.low), high: Math.min(bounds.high, target.high) }
  if (sameArea(next, current)) return view
  const sameDates = current.first === next.first && current.last === next.last
  const windows = sameDates ? view.windows : undefined
  if (sameArea(next, bounds)) return { windows }

  // Empty selections have no peak and cannot be inspected.
  const traded = history.rows.some(
    row => row.low >= next.low && row.low <= next.high && row.volumes.some((value, day) => value && day >= next.first && day <= next.last),
  )
  if (!traded) return view
  return { area: next, windows, previous: view }
}

export function visibleHistory(history: PriceHistory, area?: ProfileArea) {
  if (!area || (area.first === 0 && area.last === history.days.length - 1)) return history
  return priceHistory(history.days.slice(area.first, area.last + 1), history.metric)!
}

export function automaticStep(period: PriceHistory, area?: ProfileView['area']) {
  if (!area) return period.steps.at(-1)!
  return area.automatic ?? bandWidths(area.low, area.high, period.close).at(-1)!
}

export function initialCell(bands: PriceBands, focus?: { low: number; high: number }): Cell {
  const marked = focus && bands.populated.filter(row => row.low + bands.step > focus.low && row.low <= focus.high)
  const row = marked?.length ? peakRow(marked) : bands.peak
  return { index: bands.index(row.low), day: row.best }
}

export function moveCell(key: string, bands: PriceBands, { index, day }: Cell): Cell | undefined {
  if (key === 'ArrowUp') return { index: Math.max(0, index - 1), day }
  if (key === 'ArrowDown') return { index: Math.min(bands.count - 1, index + 1), day }
  if (key === 'Enter') return { index, day: bands.at(index).best }
  const next = inspectionIndex(key, bands.history.days.length, day)
  if (next !== undefined) return { index, day: next }
}

export function selectedArea(bands: PriceBands, from: Cell, to: Cell, dayOffset = 0): ProfileArea {
  return {
    low: bands.at(Math.max(from.index, to.index)).low,
    high: bands.at(Math.min(from.index, to.index)).low + bands.step - 1,
    first: dayOffset + Math.min(from.day, to.day),
    last: dayOffset + Math.max(from.day, to.day),
  }
}

// When several price bands share a pixel, show the busiest one. Keep the
// original bands for inspection and zoom instead of adding their volumes.
export function displayRows(bands: PriceBands, height: number) {
  const { count } = bands
  const lines = Math.max(1, Math.min(count, Math.floor(height)))
  const stride = count / lines
  const indices = Array.from({ length: lines }, (_, i) => Math.floor((i + 0.5) * stride))
  const lineAt = (index: number) => Math.floor((index + 0.5) / stride)
  if (lines < count) {
    for (const row of bands.populated) {
      const index = bands.index(row.low)
      const line = lineAt(index)
      if (row.total > bands.at(indices[line]!).total) indices[line] = index
    }
  }
  return { indices, lineAt, rowHeight: height / lines }
}

export function plotCell(value: number, size: number, count: number) {
  return Math.min(count - 1, Math.max(0, Math.floor((value * count) / size)))
}

const dragThreshold = 8
export type Hit = Cell & { x: number; y: number; bar: boolean }

export function dragBox(bands: PriceBands, start: Hit, end: Hit, editing?: keyof Windows) {
  const horizontal = !!editing || (!start.bar && Math.abs(start.x - end.x) >= dragThreshold)
  const vertical = !editing && Math.abs(start.y - end.y) >= dragThreshold
  if (!horizontal && !vertical) return
  return {
    from: {
      index: vertical ? Math.min(start.index, end.index) : 0,
      day: horizontal ? Math.min(start.day, end.day) : 0,
    },
    to: {
      index: vertical ? Math.max(start.index, end.index) : bands.count - 1,
      day: horizontal ? Math.max(start.day, end.day) : bands.history.days.length - 1,
    },
  }
}

const zoomFactor = 1.25

// Keep the pointer over the same fraction of the window, including at either edge.
function scaleInterval(start: number, end: number, limit: number, anchor: number, inward: boolean) {
  const size = end - start + 1
  const next = inward ? Math.max(1, Math.floor(size / zoomFactor)) : Math.min(limit, Math.ceil(size * zoomFactor))
  const first = Math.max(0, Math.min(limit - next, start + Math.round((size - next) * anchor)))
  return [first, first + next - 1] as const
}

export type ZoomAnchor = { x?: number; y: number; inward: boolean }

export function wheelArea(view: ProfileArea, bounds: ProfileArea, step: number, { x, y, inward }: ZoomAnchor): ProfileArea {
  const [first, last] = x === undefined ? [view.first, view.last] : scaleInterval(view.first, view.last, bounds.last + 1, x, inward)
  const top = Math.floor(bounds.high / step)
  const index = (price: number) => top - Math.floor(price / step)
  const [start, end] = scaleInterval(index(view.high), index(view.low), index(bounds.low) + 1, y, inward)
  return { first, last, low: (top - end) * step, high: (top - start + 1) * step - 1 }
}

function sameArea(a: ProfileArea, b: ProfileArea) {
  return a.low === b.low && a.high === b.high && a.first === b.first && a.last === b.last
}

export type SlotColumns = { gap: number; widths: number[]; starts: number[] }

// Place every intraday slot and gap on integer CSS pixels so rounded bars stay equidistant across widths and DPRs.
export function slotColumns(width: number, count: number): SlotColumns | undefined {
  const total = Math.floor(width)
  if (!Number.isFinite(total) || total < 1 || count < 1) return
  const gaps = count - 1
  // Prefer a 2px gap (exact device pixels at 1x/1.5x/2x/3x DPR) while bars stay at least 4px wide.
  let gap = total >= count + gaps ? 1 : 0
  if (total >= count * 4 + gaps * 2) gap = 2
  const available = total - gap * gaps
  if (available < count) return
  const base = Math.floor(available / count)
  const extra = available - base * count
  const widths: number[] = []
  const starts: number[] = []
  let x = 0
  for (let i = 0; i < count; i++) {
    const columnWidth = base + Math.floor(((i + 1) * extra) / count) - Math.floor((i * extra) / count)
    starts.push(x)
    widths.push(columnWidth)
    x += columnWidth + gap
  }
  return { gap, widths, starts }
}

export function slotAtOffset(offset: number, { gap, starts, widths }: SlotColumns) {
  for (let i = 0; i < widths.length - 1; i++) {
    if (offset < starts[i]! + widths[i]! + gap / 2) return i
  }
  return widths.length - 1
}
