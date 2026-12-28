import type { Activities } from './profile-analysis'
import { recentDays } from './price-profile.ts'
import type { PriceDay } from '../contract'
import { marketMeta } from '../market/market-meta.ts'
import { afternoonClose, afternoonOpen, beijingTime, morningClose, morningOpen } from './geometry.ts'

const interval = 5
const morningSlots = (morningClose - morningOpen) / interval
const closeSlot = morningSlots + (afternoonClose - afternoonOpen) / interval + 1

export function slotLabel(slot: number) {
  if (!slot) return beijingTime(marketMeta.auction[1]) + ' 开盘撮合'
  if (slot === closeSlot) return beijingTime(afternoonClose) + ' 收盘撮合'
  const start = slot <= morningSlots ? morningOpen + (slot - 1) * interval
    : afternoonOpen + (slot - morningSlots - 1) * interval
  return beijingTime(start) + (slot === closeSlot - 1 ? ' 至收盘撮合前' : '–' + beijingTime(start + interval))
}

export function intraday(day: PriceDay, low: number, step: number) {
  const slots = Array<number>(closeSlot + 1).fill(0)
  for (let price = low; price < low + step; price++) {
    const cells = day.cells[price]
    if (!cells) continue
    for (const [slot, lots] of Object.entries(cells)) slots[+slot]! += lots
  }
  return slots
}

// Count each (day, five-minute slot) once per band, even if several prices traded.
export function activeSlots(days: PriceDay[], step: number) {
  const bands: Activities = new Map()
  for (const [i, day] of days.entries()) {
    const seen = new Map<number, Set<number>>()
    for (const [price, cells] of Object.entries(day.cells)) {
      const low = Math.floor(+price / step) * step
      const slots = seen.get(low) ?? new Set<number>()
      const band = bands.get(low) ?? { count: 0, lots: 0, recent: 0 }
      for (const [key, volume] of Object.entries(cells)) {
        const slot = +key
        if (!volume || slot === 0 || slot === closeSlot) continue
        band.lots += volume
        if (slots.has(slot)) continue
        slots.add(slot)
        band.count++
        if (i >= days.length - recentDays) band.recent++
      }
      seen.set(low, slots)
      bands.set(low, band)
    }
  }
  return bands
}
