import { recentDays, type PriceBands, type PriceHistory, type PriceRow } from './price-profile.ts'

export type Zone = { low: number; high: number; kind: '密集' | '稀疏' }
export type DayRange = { first: number; last: number }
export type Windows = { a: DayRange; b: DayRange }
export type Mode = '成交量' | '两段对比' | '活跃时段'
export type Trace = '日均价' | '日峰值'

// Relative to the strongest smoothed band. Leave a neutral gap between the two thresholds.
const dense = .5
const sparse = .3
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
    } else if (!upperDense || ratio > sparse) continue
    const kind = ratio >= dense ? '密集' : '稀疏'
    const target = kind === '密集' ? zones : pending
    const previous = target.at(-1)
    if (previous?.kind === kind && previous.low === row.low + step) previous.low = row.low
    else target.push({ kind, low: row.low, high: row.low + step - 1 })
  }
  return zones
}

// Both daily traces use the original prices, even when the view crops or merges bands.
export function dailyTrace(history: PriceHistory, trace: Trace) {
  return history.days.map((_, day) => {
    let lots = 0, turnover = 0, max = 0, peak = 0
    for (const row of history.rows) {
      const volume = row.volumes[day]!
      lots += volume
      turnover += volume * row.low
      if (volume > max) {
        max = volume
        peak = row.low
      }
    }
    if (!lots) return
    return trace === '日均价' ? turnover / lots : peak
  })
}

export function concentration(row: PriceRow, history: PriceHistory) {
  if (!row.total || !history.recent || history.recent === history.total) return
  return (row.recent / row.total) / (history.recent / history.total)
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
  const total = history.rows.reduce((sum, row) => sum + volume(row), 0)
  return (row: PriceRow) => total ? volume(row) / total : undefined
}

export function compareWindows(history: PriceHistory, bands: PriceBands, windows: Windows) {
  const a = shares(history, windows.a)
  const b = shares(history, windows.b)
  const max = bands.populated.reduce((max, row) => Math.max(max, a(row) ?? 0, b(row) ?? 0), 0)
  return { windows, a, b, max }
}

export type Comparison = ReturnType<typeof compareWindows>
export type Activity = { count: number; lots: number; recent: number }
export type Activities = Map<number, Activity>

export function barScale(bands: PriceBands, comparison?: Comparison, activity?: Activities) {
  if (comparison) return {
    max: comparison.max, unit: '%',
    values: (row: PriceRow) => [comparison.a(row) ?? 0, comparison.b(row) ?? 0],
  }
  if (activity) return {
    max: bands.populated.reduce((max, row) => Math.max(max, activity.get(row.low)?.count ?? 0), 0),
    unit: '段',
    values(row: PriceRow) {
      const { count, recent } = activity.get(row.low) ?? { count: 0, recent: 0 }
      return [count - recent, recent]
    },
  }
  return { max: bands.peak.total, unit: bands.peak.total >= 10000 ? '万手' : '手',
    values: (row: PriceRow) => [row.total - row.recent, row.recent] }
}

export type BarScale = ReturnType<typeof barScale>
