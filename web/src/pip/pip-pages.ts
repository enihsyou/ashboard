import type { SecurityRef } from '../contract'

export const pipLimit = { min: 1, max: 10 }

export type PipMode = 'document' | 'video'

export type PipSettings = {
  mode?: PipMode
  limit: number
  extras?: SecurityRef[]
  order?: string[]
  // Positive numbers keep a group together. Zero fills automatic pages.
  slots: Record<string, 'pin' | 'hide' | number>
}

/** 合并自选和画中画额外标的，按设置排序。同代码优先保留自选信息。 */
export function pipSecurities(watchlist: SecurityRef[], { extras = [], order = [] }: PipSettings) {
  const items = new Map([...extras, ...watchlist].map(security => [security.symbol, security]))
  const symbols = new Set([...order, ...watchlist.map(s => s.symbol), ...items.keys()])
  return [...symbols].flatMap(symbol => items.get(symbol) ?? [])
}

/** 把固定行与轮播页分开，固定行占用每页容量，隐藏标的不参与分页。 */
export function pipPages(securities: SecurityRef[], { limit, slots }: PipSettings) {
  const pinned = securities.filter(security => slots[security.symbol] === 'pin').slice(0, limit)
  const capacity = limit - pinned.length
  const groups = new Map<number, SecurityRef[]>()
  if (capacity)
    for (const security of securities) {
      const slot = slots[security.symbol] ?? 0
      if (slot === 'hide' || pinned.includes(security)) continue
      const id = slot === 'pin' ? 0 : slot
      const group = groups.get(id) ?? []
      group.push(security)
      groups.set(id, group)
    }
  const pages: SecurityRef[][] = []
  for (const [, group] of [...groups].sort(([a], [b]) => a - b)) {
    for (let i = 0; i < group.length; i += capacity) pages.push(group.slice(i, i + capacity))
  }
  if (!pages.length && pinned.length) pages.push([])
  return { pinned, pages }
}

export type PipZone = 'pin' | 'hide' | number

/** 为布局编辑器分区。轮播页从 1 开始，固定行占满时用 0 存放暂时无法显示的标的。 */
export function pipZones(securities: SecurityRef[], settings: PipSettings) {
  const { pinned, pages } = pipPages(securities, settings)
  const zones = new Map<PipZone, SecurityRef[]>([['pin', pinned]])
  const hidden = securities.filter(s => settings.slots[s.symbol] === 'hide')
  if (pinned.length === settings.limit) {
    zones.set(
      0,
      securities.filter(s => !pinned.includes(s) && !hidden.includes(s)),
    )
  } else {
    pages.forEach((page, i) => {
      if (page.length) zones.set(i + 1, page)
    })
    zones.set(zones.size, [])
  }
  zones.set('hide', hidden)
  return zones
}

/** 将标的移到指定区域并重建排列顺序。跨页移入已满的页面时与目标行交换。 */
export function movePip(securities: SecurityRef[], settings: PipSettings, symbol: string, to: PipZone, before?: string) {
  const zones = pipZones(securities, settings)
  const source = [...zones.values()].find(items => items.some(s => s.symbol === symbol))
  const target = zones.get(to)
  if (!source || !target || before === symbol) return settings
  const index = source.findIndex(s => s.symbol === symbol)
  const at = before ? target.findIndex(s => s.symbol === before) : target.length
  const [item] = source.splice(index, 1)
  const capacity = to === 'pin' ? settings.limit : settings.limit - zones.get('pin')!.length
  // Swap with the destination row when the page has no spare position.
  if (to !== 'hide' && to !== 0 && target.length >= capacity) {
    const [other] = target.splice(Math.min(at, target.length - 1), 1, item!)
    source.splice(index, 0, other!)
  } else target.splice(at, 0, item!)
  const slots: PipSettings['slots'] = {}
  for (const [zone, items] of zones) for (const security of items) slots[security.symbol] = zone
  return { ...settings, slots, order: Object.keys(slots) }
}

export function restorePip(securities: SecurityRef[], settings: PipSettings, symbol: string) {
  const { pinned, pages } = pipPages(securities, settings)
  const capacity = settings.limit - pinned.length
  if (!capacity) return movePip(securities, settings, symbol, 0)
  const last = pages.findLastIndex(page => page.length < capacity)
  return movePip(securities, settings, symbol, last < 0 ? pages.length + 1 : last + 1)
}
