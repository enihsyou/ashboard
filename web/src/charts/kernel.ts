export function linearScale(from: number, to: number, start: number, end: number) {
  if (from === to) return () => (start + end) / 2
  return (value: number) => start + ((value - from) / (to - from)) * (end - start)
}

// Merge overlapping groups around their mean. Keep indices so dragged handles retain their identity.
export function relaxPositions(positions: readonly number[], top: number, bottom: number, spacing: number) {
  const order = positions.map((_, i) => i).sort((a, b) => positions[a]! - positions[b]!)
  const gap = Math.min(spacing, Math.max(0, bottom - top) / Math.max(1, order.length - 1))
  const groups: { start: number; center: number }[] = []
  for (const [i, index] of order.entries()) {
    let start = i
    let center = positions[index]! - i * gap
    while (groups.length && groups.at(-1)!.center > center) {
      const previous = groups.pop()!
      center += ((previous.center - center) * (start - previous.start)) / (i + 1 - previous.start)
      start = previous.start
    }
    groups.push({ start, center })
  }
  const result: number[] = []
  const limit = bottom - gap * (order.length - 1)
  for (const [i, group] of groups.entries()) {
    const origin = Math.max(top, Math.min(limit, group.center))
    for (let j = group.start; j < (groups[i + 1]?.start ?? order.length); j++) result[order[j]!] = origin + j * gap
  }
  return result
}

// Only a same-length series with an unchanged completed prefix can reuse the cached path.
export function diffSeriesPoints<T>(previous: readonly T[], next: readonly T[], equal: (a: T, b: T) => boolean = Object.is) {
  if (previous === next) return 'same'
  if (previous.length !== next.length) return 'rebuild'
  for (let i = 0; i < next.length; i++) {
    if (!equal(previous[i]!, next[i]!)) return i === next.length - 1 ? 'tail' : 'rebuild'
  }
  return 'same'
}
