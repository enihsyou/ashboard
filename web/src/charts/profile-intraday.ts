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
