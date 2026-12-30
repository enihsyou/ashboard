import type { SecurityRef, Quote, PricePoint } from '../contract'
import { linearScale } from '../charts/kernel.ts'
import { priceDecimals } from '../securities/security-catalog.ts'
import { formatDelta, formatPrice } from '../presentation.ts'
import type { pipPages } from './pip-pages'
import { chartDomain, intradayPriceRange, minuteOfDay, tradingMinute, tradingSessions } from '../charts/geometry.ts'

export const width = 390
const listRow = {
  rowHeight: 36,
  textHeight: 36,
  fontSize: 15,
  spark: { left: 94, right: 180, center: 18, halfHeight: 15 },
  nameWidth: 78,
  numberLeft: 184,
  priceRight: 248,
  priceWidth: 60,
  pctRight: 318,
  pctWidth: 62,
  deltaWidth: 54,
}
const pairRow = {
  ...listRow,
  rowHeight: 54,
  textHeight: 54,
  spark: { ...listRow.spark, center: 27, halfHeight: 21 },
}
const card = {
  rowHeight: 128,
  textHeight: 36,
  fontSize: 18,
  spark: { left: 10, right: 380, center: 80, halfHeight: 42 },
  nameWidth: 134,
  numberLeft: 148,
  priceRight: 230,
  priceWidth: 78,
  pctRight: 312,
  pctWidth: 74,
  deltaWidth: 60,
}
export type PipQuote = Pick<Quote, 'price' | 'previous_close' | 'change' | 'change_pct'> & { points: PricePoint[] }
export type PipRoll = { before: PipQuote; start: number }

export type Reading = number | null | undefined

export type PipScheme = 'light' | 'dark'
export type PipLayout = ReturnType<typeof pipPages>
export type PipRenderer = (
  layout: PipLayout,
  quotes: Map<string, PipQuote>,
  index: number,
  scheme: PipScheme,
  progress: number,
  rolls: Map<string, PipRoll>,
  now: number,
) => number | undefined

export function pipFormats(kind: SecurityRef['kind']) {
  if (kind !== 'etf') return { price: formatPrice, change: formatDelta }
  const decimals = priceDecimals(kind)
  return {
    price: (value: Reading) => (value == null ? formatPrice(value) : value.toFixed(decimals)),
    change: (value: Reading) => (value == null ? formatDelta(value) : (value > 0 ? '+' : '') + value.toFixed(decimals)),
  }
}

/** 为非空分时序列建立画中画坐标，纵坐标以行中线为零点。 */
export function sparkScale(points: PricePoint[], spark: typeof listRow.spark) {
  const [low, high] = chartDomain(intradayPriceRange(points)!, undefined, 0)
  const { duration } = tradingSessions.mainland
  const priceY = linearScale(low, high, spark.halfHeight, -spark.halfHeight)
  const timeX = linearScale(0, duration, spark.left, spark.right)
  function position({ time, price }: PricePoint) {
    const minute = Math.max(0, Math.min(duration, tradingMinute(minuteOfDay(time))))
    return [timeX(minute), priceY(price)] as const
  }
  return { low, high, priceY, position }
}

export const exitDuration = 115
export const rowDuration = 300
export const stagger = 46

export function slideDuration(layout: ReturnType<typeof pipPages>, index: number) {
  const { pages } = layout
  const count = Math.max(pages[index]!.length, pages[(index + 1) % pages.length]!.length)
  return rowDuration + (count - 1) * stagger
}

function pipRow(rows: number) {
  // Video PiP windows preserve the aspect ratio even at their minimum height.
  if (rows === 1) return card
  if (rows === 2) return pairRow
  return listRow
}

/** 按固定行和最长轮播页计算统一尺寸，末页不足时保持窗口高度。 */
export function pipSize({ pinned, pages }: PipLayout, target: 'video' | 'preview' = 'video') {
  // Keep a single height across all pages, including a partial final page.
  const rows = pinned.length + Math.max(0, ...pages.map(items => items.length))
  const row = target === 'preview' ? listRow : pipRow(rows)
  return { width, height: rows * row.rowHeight + 4, row, rows }
}

export function slideRow(local: number) {
  const arriving = local >= exitDuration
  const t = arriving ? Math.min(1, (local - exitDuration) / (rowDuration - exitDuration)) : Math.max(0, local / exitDuration)
  const ease = t * t * (3 - 2 * t)
  return { arriving, alpha: arriving ? ease : 1 - ease, offset: arriving ? 8 * (1 - ease) : -7 * ease }
}
