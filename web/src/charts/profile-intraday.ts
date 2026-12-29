import { recentDays, type Metric } from './price-profile.ts'
import type { ProfileDay } from './profile-data.ts'
import { marketMeta } from '../market/market-meta.ts'
import { beijingTime } from '../market/market-time.ts'

const interval = 5

// 离线分析只有每日分价合计，打开分时明细时才需要市场日历。
function slotSchedule() {
  const sessions = marketMeta.sessions.CN!
  const [morningOpen, morningClose] = sessions[0]!
  const [afternoonOpen, afternoonClose] = sessions[1]!
  const morningSlots = (morningClose - morningOpen) / interval
  const closeSlot = morningSlots + (afternoonClose - afternoonOpen) / interval + 1
  return { morningOpen, morningSlots, afternoonOpen, afternoonClose, closeSlot }
}

export function slotLabel(slot: number) {
  const { morningOpen, morningSlots, afternoonOpen, afternoonClose, closeSlot } = slotSchedule()
  if (!slot) return beijingTime(marketMeta.auction[1]) + ' 开盘撮合'
  if (slot === closeSlot) return beijingTime(afternoonClose) + ' 收盘撮合'
  const start = slot <= morningSlots ? morningOpen + (slot - 1) * interval : afternoonOpen + (slot - morningSlots - 1) * interval
  return beijingTime(start) + (slot === closeSlot - 1 ? ' 至收盘撮合前' : '–' + beijingTime(start + interval))
}

export function intraday(day: ProfileDay, low: number, step: number, metric: Metric = 'volume') {
  const { closeSlot } = slotSchedule()
  const slots = Array<number>(closeSlot + 1).fill(0)
  const { trades } = day
  for (let i = 0; i < trades.length; i += 3) {
    if (trades[i]! < low) continue
    if (trades[i]! >= low + step) break
    const lots = trades[i + 2]!
    slots[trades[i + 1]!]! += metric === 'amount' ? trades[i]! * lots : lots
  }
  return slots
}

// Each day's prices are sorted, so a slot only needs the last band it counted.
export function activeSlots(days: ProfileDay[], step: number) {
  const { closeSlot } = slotSchedule()
  const bands = new Map<number, { count: number; lots: number; recent: number }>()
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

// A price in cents times a 100-share lot is the trade amount in yuan.
function printAmount(trades: Float64Array, i: number, closeSlot: number) {
  const slot = trades[i + 1]!
  return slot === 0 || slot === closeSlot ? 0 : trades[i]! * trades[i + 2]!
}

const largePercentile = 0.95

export function largeThresholds(days: ProfileDay[]) {
  const { closeSlot } = slotSchedule()
  const amounts = new Float64Array(days.reduce((sum, day) => sum + day.trades.length / 3, 0))
  let count = 0
  for (const { trades } of days) {
    for (let i = 0; i < trades.length; i += 3) {
      const amount = printAmount(trades, i, closeSlot)
      if (amount) amounts[count++] = amount
    }
  }
  if (!count) return
  const sorted = amounts.subarray(0, count).sort()
  const cutoff = sorted[Math.ceil(count * largePercentile) - 1]!
  const unit = Math.max(1, 10 ** (Math.floor(Math.log10(cutoff)) - 1))
  const recommended = Math.floor(cutoff / unit) * unit
  const largest = sorted[count - 1]!
  const steps = new Set([recommended])
  for (let n = 1; n < 10 && n * unit <= largest; n++) steps.add(n * unit)
  // Above 10 units, limit each increase to 25% even across powers of ten.
  for (let scale = unit; 10 * scale <= largest; scale *= 10) {
    for (const n of [10, 12, 15, 18]) {
      if (n * scale <= largest) steps.add(n * scale)
    }
    for (let n = 20; n < 100 && n * scale <= largest; n += 5) steps.add(n * scale)
  }
  return { recommended, steps: [...steps].sort((a, b) => a - b) }
}

export function filterDay(day: ProfileDay, minimum: number) {
  const { closeSlot } = slotSchedule()
  const { trades } = day
  // Keep zero-volume prices so a slider change never moves the axes or invalidates a zoom.
  const totals = day.totals.slice()
  for (let j = 1; j < totals.length; j += 2) totals[j] = 0
  const included: number[] = []
  let includedLots = 0
  let j = 0
  for (let i = 0; i < trades.length; i += 3) {
    if (printAmount(trades, i, closeSlot) < minimum) continue
    const price = trades[i]!
    while (totals[j]! < price) j += 2
    const lots = trades[i + 2]!
    totals[j + 1]! += lots
    includedLots += lots
    included.push(price, trades[i + 1]!, lots)
  }
  // Keep the full-session average and peak as fixed references for the filtered trades.
  return { ...day, totals, trades: new Float64Array(included), lots: includedLots }
}

export type LargeThresholds = NonNullable<ReturnType<typeof largeThresholds>>
export type LargeFilter = { kind: 'off' } | { kind: 'recommended' } | { kind: 'manual'; minimum: number }

export function resolveLargeFilter(filter: LargeFilter, thresholds?: LargeThresholds) {
  if (!thresholds) return { max: 1, index: 0, recommendedIndex: undefined, minimum: undefined, isRecommended: false }
  const max = thresholds.steps.length
  const recommendedIndex = thresholds.steps.indexOf(thresholds.recommended) + 1
  let index = 0
  if (filter.kind === 'recommended') index = recommendedIndex
  else if (filter.kind === 'manual') {
    const manualIndex = thresholds.steps.indexOf(filter.minimum)
    index = manualIndex >= 0 ? manualIndex + 1 : recommendedIndex
  }
  const minimum = index > 0 ? thresholds.steps[index - 1] : undefined
  return { max, index, recommendedIndex, minimum, isRecommended: index > 0 && index === recommendedIndex }
}

export function largeFilterForIndex(index: number, thresholds?: LargeThresholds): LargeFilter {
  if (!thresholds || index <= 0) return { kind: 'off' }
  const clamped = Math.min(thresholds.steps.length, Math.round(index))
  const minimum = thresholds.steps[clamped - 1]!
  return minimum === thresholds.recommended ? { kind: 'recommended' } : { kind: 'manual', minimum }
}

export function resetLargeFilter(filter: LargeFilter): LargeFilter {
  return filter.kind === 'off' ? filter : { kind: 'recommended' }
}

// Widen pointer capture around the recommended mark without swallowing adjacent steps or the 0 (off) endpoint.
const snapRadiusPx = 12
const snapStepRatio = 0.85

export function snapLargeIndex(
  rawIndex: number,
  pointerOffset: number,
  trackWidth: number,
  thumbSize: number,
  max: number,
  recommendedIndex?: number,
) {
  if (recommendedIndex === undefined || max < 1) return rawIndex
  const travel = trackWidth - thumbSize
  if (travel <= 0) return rawIndex
  const stepWidth = travel / max
  const recommendedX = thumbSize / 2 + recommendedIndex * stepWidth
  const radius = Math.min(snapRadiusPx, stepWidth * snapStepRatio)
  return Math.abs(pointerOffset - recommendedX) <= radius ? recommendedIndex : rawIndex
}
