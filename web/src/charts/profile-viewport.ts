import type { PriceBands } from './price-profile'

export type Cell = { index: number; day: number }
export type ProfileArea = { low: number; high: number; first: number; last: number }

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
export function displayRows(bands: PriceBands, first: number, last: number, height: number) {
  const count = last - first + 1
  const lines = Math.max(1, Math.min(count, Math.floor(height)))
  const stride = count / lines
  const indices = Array.from({ length: lines }, (_, i) => first + Math.floor((i + .5) * stride))
  const lineAt = (index: number) => Math.floor((index - first + .5) / stride)
  if (lines < count) {
    for (const row of bands.populated) {
      const index = bands.index(row.low)
      if (index < first || index > last) continue
      const line = lineAt(index)
      if (row.total > bands.at(indices[line]!).total) indices[line] = index
    }
  }
  return { indices, lineAt, rowHeight: height / lines }
}

export function plotCell(value: number, size: number, count: number) {
  return Math.min(count - 1, Math.max(0, Math.floor(value * count / size)))
}

const dragThreshold = 8
export type Hit = Cell & { x: number; y: number; bar: boolean }

export function dragBox(start: Hit, end: Hit, first: number, last: number, days: number) {
  const horizontal = !start.bar && Math.abs(start.x - end.x) >= dragThreshold
  const vertical = Math.abs(start.y - end.y) >= dragThreshold
  if (!horizontal && !vertical) return
  return {
    from: { index: vertical ? Math.min(start.index, end.index) : first, day: horizontal ? Math.min(start.day, end.day) : 0 },
    to: { index: vertical ? Math.max(start.index, end.index) : last, day: horizontal ? Math.max(start.day, end.day) : days - 1 },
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
  const [first, last] = x === undefined ? [view.first, view.last]
    : scaleInterval(view.first, view.last, bounds.last + 1, x, inward)
  const top = Math.floor(bounds.high / step)
  const index = (price: number) => top - Math.floor(price / step)
  const [start, end] = scaleInterval(index(view.high), index(view.low), index(bounds.low) + 1, y, inward)
  return { first, last, low: (top - end) * step, high: (top - start + 1) * step - 1 }
}

export function sameArea(a: ProfileArea, b: ProfileArea) {
  return a.low === b.low && a.high === b.high && a.first === b.first && a.last === b.last
}
