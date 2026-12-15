import type { WatchStock } from './stock-catalog'

export type PipSettings = {
  limit: number
  // Positive numbers keep a group together. Zero fills automatic pages.
  slots: Record<string, 'pin' | 'hide' | number>
}

export function pipPages(stocks: WatchStock[], { limit, slots }: PipSettings) {
  const pinned = stocks.filter(stock => slots[stock.symbol] === 'pin').slice(0, limit)
  const capacity = limit - pinned.length
  const groups = new Map<number, WatchStock[]>()
  if (capacity) for (const stock of stocks) {
    const slot = slots[stock.symbol] ?? 0
    if (slot === 'hide' || pinned.includes(stock)) continue
    const id = slot === 'pin' ? 0 : slot
    const group = groups.get(id) ?? []
    group.push(stock)
    groups.set(id, group)
  }
  const pages: WatchStock[][] = []
  for (const [, group] of [...groups].sort(([a], [b]) => a - b)) {
    for (let i = 0; i < group.length; i += capacity) pages.push(group.slice(i, i + capacity))
  }
  if (!pages.length && pinned.length) pages.push([])
  return { pinned, pages }
}
