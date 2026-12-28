import type { ProfileDay } from './profile-data'

export const recentDays = 5
const overviewRows = 40

export const dayStatus = {
  ready: '', inactive: '当日无成交', no_bar: '停牌或缺日 K', missing: '缺成交明细', mismatch: '明细未通过核对',
}

function row(low: number, volumes: number[]) {
  let max = 0, best = 0, total = 0, recent = 0, active = 0
  for (let i = 0; i < volumes.length; i++) {
    const lots = volumes[i]!
    total += lots
    if (i >= volumes.length - recentDays) recent += lots
    if (lots) active++
    if (lots >= max) {
      max = lots
      best = i
    }
  }
  return { low, volumes, max, best, total, recent, active }
}

export type PriceRow = ReturnType<typeof row>

export function peakRow(rows: PriceRow[]) {
  return rows.reduce((best, item) => item.total > best.total ? item : best)
}

// Use integer cents throughout. A suspended day still occupies one column.
export function priceHistory(days: ProfileDay[]) {
  const byPrice = new Map<number, number[]>()
  days.forEach((day, i) => {
    for (let j = 0; j < day.totals.length; j += 2) {
      const price = day.totals[j]!
      let volumes = byPrice.get(price)
      if (!volumes) {
        volumes = Array<number>(days.length).fill(0)
        byPrice.set(price, volumes)
      }
      volumes[i] = day.totals[j + 1]!
    }
  })
  if (!byPrice.size) return
  const rows = Array.from(byPrice, ([price, values]) => row(price, values)).sort((a, b) => b.low - a.low)
  const closeDay = days.findLast(day => day.close != null)
  const close = closeDay?.close ? Math.round(closeDay.close * 100) : undefined
  const high = Math.max(rows[0]!.low, close ?? -Infinity)
  const low = Math.min(rows.at(-1)!.low, close ?? Infinity)
  const steps = bandWidths(low, high, close)
  return { days, rows, low, high, close, closeDay, steps, peak: peakRow(rows),
    total: days.reduce((sum, d) => sum + d.lots, 0), recent: days.slice(-recentDays).reduce((sum, d) => sum + d.lots, 0) }
}

// Automatic zoom stops at the largest standard step within one basis
// point of the last close. Manual inspection can still reach one cent.
export function bandWidths(low: number, high: number, reference = (low + high) / 2) {
  const steps = [1]
  for (let scale = 1; ; scale *= 10) {
    for (const factor of [2, 5, 10]) {
      const step = steps.at(-1)!
      if (scale * factor > reference / 10_000 && Math.floor(high / step) - Math.floor(low / step) < overviewRows) return steps
      steps.push(scale * factor)
    }
  }
}

export type PriceHistory = NonNullable<ReturnType<typeof priceHistory>>

export function priceBands(history: PriceHistory, step: number, domain: { low: number; high: number } = history) {
  const floor = (price: number) => Math.floor(price / step) * step
  const high = floor(domain.high)
  const bottom = floor(domain.low)
  const count = (high - bottom) / step + 1
  const groups = new Map<number, PriceRow[]>()
  for (const item of history.rows) {
    const low = floor(item.low)
    if (low < bottom || low > high) continue
    const group = groups.get(low)
    if (group) group.push(item)
    else groups.set(low, [item])
  }
  const rows = new Map<number, PriceRow>()
  for (const [price, items] of groups) {
    if (step === 1) rows.set(price, items[0]!)
    else {
      const volumes = Array<number>(history.days.length).fill(0)
      for (const item of items) {
        for (let i = 0; i < volumes.length; i++) volumes[i]! += item.volumes[i]!
      }
      rows.set(price, row(price, volumes))
    }
  }
  const populated = [...rows.values()]
  const empty = Array<number>(history.days.length).fill(0)
  return {
    step, count, populated, peak: peakRow(populated), max: populated.reduce((v, r) => Math.max(v, r.max), 0),
    index: (price: number) => (high - floor(price)) / step,
    at(index: number) {
      const low = high - index * step
      return rows.get(low) ?? row(low, empty)
    },
    // Zoom toward a real trade in the selected cell, even across a price gap.
    focus(low: number, day: number) {
      const items = groups.get(low)
      if (!items) return low
      const best = items.reduce((a, b) => a.volumes[day]! >= b.volumes[day]! ? a : b)
      return (best.volumes[day] ? best : peakRow(items)).low
    },
  }
}

export type PriceBands = ReturnType<typeof priceBands>
