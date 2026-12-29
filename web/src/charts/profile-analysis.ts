import { recentDays, type Metric, type PriceBands, type PriceHistory, type PriceRow } from './price-profile.ts'
import { activeSlots } from './profile-intraday.ts'

export type Zone = { low: number; high: number; kind: 'dense' | 'sparse' }
export type DayRange = { first: number; last: number }
export const windowKeys = ['a', 'b'] as const
export type Windows = Record<(typeof windowKeys)[number], DayRange>
export type Mode = Metric | 'comparison' | 'activity'
export type Trace = 'average' | 'peak'

export function heatMetric(mode: Mode): Metric {
  return mode === 'comparison' || mode === 'activity' ? 'volume' : mode
}

// Normalize to the cells actually drawn, including when several bands share a pixel.
export function heatScale(rows: readonly PriceRow[]) {
  const max = Math.max(1, ...rows.map(row => row.max))
  const minOpacity = 0.14
  return (value: number) => {
    if (!value) return 0
    return minOpacity + (1 - minOpacity) * Math.sqrt(value / max)
  }
}

export function volumeParts(row: PriceRow) {
  return [row.total - row.recent, row.recent] as const
}

// Relative to the strongest smoothed band. Leave a neutral gap between the two thresholds.
const dense = 0.5
const sparse = 0.3
const minimumBands = 5

export function volumeZones({ populated, step }: PriceBands) {
  const zones: Zone[] = []
  if (populated.length < minimumBands) return zones
  // Smooth within contiguous runs only. A jump between prices is not a low-volume node.
  const neighbor = (i: number, direction: number) => {
    const row = populated[i + direction]
    return row?.low === populated[i]!.low - direction * step ? row.total : 0
  }
  const scores = populated.map((row, i) => (neighbor(i, -1) + 2 * row.total + neighbor(i, 1)) / 4)
  const peak = scores.reduce((max, value) => Math.max(max, value), 0)
  if (!peak || scores.every(score => score >= dense * peak)) return zones
  function extend(target: Zone[], kind: Zone['kind'], low: number) {
    const previous = target.at(-1)
    if (previous?.kind === kind && previous.low === low + step) previous.low = low
    else target.push({ kind, low, high: low + step - 1 })
  }

  let upperDense = false
  let pending: Zone[] = []
  for (const [i, row] of populated.entries()) {
    if (!neighbor(i, -1)) {
      upperDense = false
      pending = []
    }
    const ratio = scores[i]! / peak
    if (ratio >= dense) {
      // A valley needs traded shoulders on both sides.
      zones.push(...pending)
      pending = []
      upperDense = true
      extend(zones, 'dense', row.low)
    } else if (upperDense && ratio <= sparse) {
      extend(pending, 'sparse', row.low)
    }
  }
  return zones
}

// Both daily traces use the original prices, even when the view crops or merges bands.
export function dailyTrace(history: PriceHistory, trace: Trace) {
  return history.days.map(day => day[trace] || undefined)
}

export function concentration(row: PriceRow, history: PriceHistory) {
  if (!row.total || !history.recent || history.recent === history.total) return
  return row.recent / row.total / (history.recent / history.total)
}

export function defaultWindows(count: number): Windows {
  const split = count > recentDays ? count - recentDays : Math.ceil(count / 2)
  return { a: { first: 0, last: split - 1 }, b: { first: split, last: count - 1 } }
}

function shares(history: PriceHistory, { first, last }: DayRange) {
  const volume = (row: PriceRow) => {
    let lots = 0
    for (let day = first; day <= last; day++) lots += row.volumes[day]!
    return lots
  }
  const total = history.days.slice(first, last + 1).reduce((sum, day) => sum + day.lots, 0)
  return (row: PriceRow) => (total ? volume(row) / total : undefined)
}

function compareWindows(bands: PriceBands, windows: Windows) {
  const { history, populated } = bands
  const a = shares(history, windows.a)
  const b = shares(history, windows.b)
  const max = populated.reduce((max, row) => Math.max(max, a(row) ?? 0, b(row) ?? 0), 0)
  return {
    mode: 'comparison' as const,
    bands,
    windows,
    a,
    b,
    max,
    values: (row: PriceRow) => [a(row) ?? 0, b(row) ?? 0] as const,
  }
}

function activityBars(bands: PriceBands) {
  const { history, populated, step } = bands
  const slots = activeSlots(history.days, step)
  const activity = (row: PriceRow) => slots.get(row.low) ?? { count: 0, recent: 0, lots: 0 }
  return {
    mode: 'activity' as const,
    bands,
    activity,
    max: populated.reduce((max, row) => Math.max(max, activity(row).count), 0),
    values(row: PriceRow) {
      const { count, recent } = activity(row)
      return [count - recent, recent] as const
    },
  }
}

// The bars, legend and readout must all use the same statistic, including at one-day zoom.
export function profileBars(bands: PriceBands, mode: Mode, windows?: Windows) {
  const days = bands.history.days.length
  if (mode === 'activity') return activityBars(bands)
  if (mode === 'comparison' && days > 1) {
    return compareWindows(bands, windows ?? defaultWindows(days))
  }
  return {
    mode: bands.history.metric,
    bands,
    max: bands.peak.total,
    values: volumeParts,
  }
}

export type ProfileBars = ReturnType<typeof profileBars>
