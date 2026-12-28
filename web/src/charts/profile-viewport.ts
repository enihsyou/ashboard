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
