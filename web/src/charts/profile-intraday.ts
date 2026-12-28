import type { Activities } from './profile-analysis'
import { recentDays } from './price-profile.ts'
import type { ProfileDay } from './profile-data'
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

export function intraday(day: ProfileDay, low: number, step: number) {
  const slots = Array<number>(closeSlot + 1).fill(0)
  const { trades } = day
  for (let i = 0; i < trades.length; i += 3) {
    if (trades[i]! < low) continue
    if (trades[i]! >= low + step) break
    slots[trades[i + 1]!]! += trades[i + 2]!
  }
  return slots
}

// Each day's prices are sorted, so a slot only needs the last band it counted.
export function activeSlots(days: ProfileDay[], step: number) {
  const bands: Activities = new Map()
  for (const [day, { trades }] of days.entries()) {
    const seen = Array<number>(closeSlot).fill(-1)
    for (let i = 0; i < trades.length; i += 3) {
      const slot = trades[i + 1]!
      const volume = trades[i + 2]!
      const low = Math.floor(trades[i]! / step) * step
      let band = bands.get(low)
      if (!band) {
        band = { count: 0, lots: 0, recent: 0 }
        bands.set(low, band)
      }
      if (!volume || slot === 0 || slot === closeSlot) continue
      band.lots += volume
      if (seen[slot] === low) continue
      seen[slot] = low
      band.count++
      if (day >= days.length - recentDays) band.recent++
    }
  }
  return bands
}
