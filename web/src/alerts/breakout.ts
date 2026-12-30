import { flipEvent, ruleEvents } from './rule-events.ts'
import { linearScale } from '../charts/kernel.ts'
import { epsilon, minimumStep, retracement } from './alert-constants.ts'
import type { Target } from './target-catalog'
import type { VolumeCandle } from '../contract'

const multiDayPeriods = [5, 10, 20] as const
export const periods = [1, ...multiDayPeriods] as const
export type Period = (typeof periods)[number]
export type BreakoutKind = 'newHigh' | 'newLow'
type Range = Pick<VolumeCandle, 'high' | 'low'>
export type DailyRanges = Partial<Record<(typeof multiDayPeriods)[number], Range>>

/** 判断是否达到报警阈值，容忍浮点换算误差。新高新低要求严格越过极值，用 winningPeriod。 */
export const reached = (value: number, threshold: number) => value >= threshold - epsilon

export function minAlertStep(kind: Target['kind'], base: number, total?: number) {
  if (kind === 'funding') return minimumStep.funding
  if (kind === 'breadth') return (total || Math.abs(base)) * minimumStep.breadth
  return Math.abs(base) * minimumStep[kind]
}

type FlipSide = 'up' | 'down'

const flipLabels: Record<string, Record<FlipSide, string>> = {
  funding: { up: '转正', down: '转负' },
  breadth: { up: '上涨家数反超', down: '下跌家数反超' },
}

export function flipLabel(symbol: string, side: FlipSide) {
  return flipLabels[symbol]?.[side] ?? ruleEvents[flipEvent(side)].label
}

export function flipPreview(symbol: string, current: number, preview: number, level: number) {
  if (preview === level || (current - level) * (preview - level) > 0) return
  const side = preview > level ? 'up' : 'down'
  return { label: flipLabel(symbol, side), color: `var(--${side})` }
}

export function periodLabel(period: Period) {
  return period === 1 ? '日内' : period + '日'
}

export function breakoutPeriodsLabel(kind: BreakoutKind, days: readonly Period[] = [1]) {
  return days.map(periodLabel).join('/') + (kind === 'newHigh' ? '高' : '低')
}

// Breadth records track the rising count, even when that count makes a new low.
export function targetBreakoutLabel(target: Target, label: string) {
  return target.kind === 'breadth' ? '上涨' + label : label
}

function breakoutKey(period: Period, high: boolean) {
  return `${high ? 'newHigh' : 'newLow'}${period}` as const
}

export function breakoutLabel(period: Period, high: boolean) {
  return ruleEvents[breakoutKey(period, high)].label
}

const reversals = [
  { ratio: retracement.reversed, high: 'topReversal', low: 'bottomReversal' },
  { ratio: retracement.returned, high: 'pullback', low: 'rebound' },
  { ratio: retracement.unstable, high: 'highPoint', low: 'lowPoint' },
] as const

export function breakoutMovement(period: Period, high: boolean, retraced: number) {
  const reversal = reversals.find(step => reached(retraced, step.ratio))
  const eventKey = reversal?.[high ? 'high' : 'low'] ?? breakoutKey(period, high)
  const { label, direction } = ruleEvents[eventKey]
  return { eventKey, label, direction, reversed: !!reversal }
}

/** 按时间从早到晚传入已收盘日线。N 日突破只取最近 N−1 日，今日极值由实时行情补齐。 */
export function dailyRanges(closed: Range[]): DailyRanges {
  const result: DailyRanges = {}
  for (const days of multiDayPeriods) {
    if (closed.length < days - 1) continue
    const rows = closed.slice(1 - days)
    result[days] = { high: Math.max(...rows.map(row => row.high)), low: Math.min(...rows.map(row => row.low)) }
  }
  return result
}

export function breakoutLevel(high: boolean, period: Period, today: number, ranges?: DailyRanges) {
  if (period === 1) return today
  const range = ranges?.[period]
  if (range) return high ? Math.max(today, range.high) : Math.min(today, range.low)
}

/** 在已选周期中取严格突破的最长周期。触及极值或历史不足都不算突破。 */
export function winningPeriod(selected: readonly Period[], high: boolean, price: number, today: number, ranges?: DailyRanges) {
  return periods.findLast(period => {
    if (!selected.includes(period)) return false
    const level = breakoutLevel(high, period, today, ranges)
    return level != null && (high ? price > level : price < level)
  })
}

/** 在含今日的周期内查找首次达到极值的日线，返回原数组下标，未找到时返回 -1。 */
export function breakoutOrigin(rows: Range[], period: Period, high: boolean, level: number) {
  const first = rows.length - period
  return rows.findIndex((row, i) => i >= first && (high ? row.high : row.low) === level)
}

/** 建立突破图的价格与纵坐标映射。反查时限制在图内并按标的精度返回价格文本。 */
export function priceScale(low: number, high: number, decimals: number, height: number, floor = 10 ** -decimals) {
  const tick = 10 ** -decimals
  const padding = Math.max((high - low) * 0.08, tick * 3)
  const min = Math.max(floor, low - padding)
  const max = high + padding
  const valueAt = linearScale(0, height, max, min)
  return {
    y: linearScale(max, min, 0, height),
    price: (y: number) => valueAt(Math.max(0, Math.min(height, y))).toFixed(decimals),
  }
}
