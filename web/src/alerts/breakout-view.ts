import { breadthLabels, chartTitles } from '../copy.ts'
import { barTime } from '../market/trading-time.ts'
import type { TextSizes } from '../charts/svg-text'
import type { PricePoint, VolumeCandle } from '../contract'
import type { Breadth } from '../market/market-sync'
import { formatMarketTime } from '../presentation.ts'
import { priceDecimals } from '../securities/security-catalog.ts'
import { breakoutColumns, flipRuleLabel, type Rule } from './alert-book.ts'
import { hundredMillion } from '../market/amount.ts'
import {
  breakoutLabel,
  breakoutLevel,
  breakoutOrigin,
  breakoutPeriodsLabel,
  dailyRanges,
  flipPreview,
  periods,
  targetBreakoutLabel,
  winningPeriod,
  type Period,
} from './breakout.ts'
import type { Target } from './target-catalog'

type Point = { time: string; value: number }
type Sample = Pick<PricePoint, 'high' | 'low' | 'opening_price'> & (Point | PricePoint)
export type BreakoutSource = {
  target: Target
  date?: string | null
  price?: number
  previousClose?: number | null
  points?: Sample[]
  fundingTime?: string | null
  breadth?: Breadth
}

type Series = {
  current?: number
  today?: { date?: string | null; high: number; low: number }
  candles: VolumeCandle[]
  minutes?: Point[]
  falling?: Point[]
  flat?: number | null
  activeTotal?: number
  reference?: number
}

type Line = { price: number; label: string; color: string; origin: number }
const priceOf = (point: Sample) => ('price' in point ? point.price : point.value)
const maxDays = periods.at(-1)!

// Reserve both columns even when no breakout line is selected.
export const breakoutSamples = {
  value: { texts: ['00000.00', '-0000.00'] },
  label: { texts: [breakoutPeriodsLabel('newHigh', [maxDays]), breakoutPeriodsLabel('newHigh')] },
}

export function breakoutAxes(width: number, text: TextSizes<keyof typeof breakoutSamples>) {
  const valueWidth = text.value?.width ?? 56
  const left = valueWidth + 9
  // Leave 12px for the leader and 8px between the title and value.
  const right = width - valueWidth - (text.label?.width ?? 39) - 20
  const labelHeight = Math.max(14, text.value?.height ?? 0, text.label?.height ?? 0)
  const labelInset = labelHeight / 2
  const cursorHeight = labelHeight + 2
  return { left, right, labelInset, labelSpacing: labelHeight + 3, cursorHeight }
}

function dailySeries({ date, price, points = [], previousClose }: BreakoutSource, data?: VolumeCandle[] | null): Series {
  const candles = data?.slice(-maxDays) ?? []
  const last = candles.at(-1)
  const current = price ?? last?.close
  // Quotes and minute extremes can advance between reads of today's forming candle.
  if (date && (!last || date > last.date) && price != null) {
    const first = points[0]
    const open = first ? (first.opening_price ?? priceOf(first)) : price
    candles.push({ date, open, high: open, low: open, close: price, volume_lots: 0, amount: 0 })
    if (candles.length > maxDays) candles.shift()
  }
  const today = candles.at(-1)
  if (today && today.date === date && current != null) {
    candles[candles.length - 1] = updateCandle(today, current, points)
  }
  return { current, candles, today: candles.at(-1), reference: previousClose ?? candles.at(-2)?.close }
}

function updateCandle(candle: VolumeCandle, close: number, points: Sample[]) {
  let high = Math.max(candle.high, close)
  let low = Math.min(candle.low, close)
  for (const point of points) {
    const value = priceOf(point)
    const open = point.opening_price ?? value
    high = Math.max(high, open, value, point.high ?? value)
    low = Math.min(low, open, value, point.low ?? value)
  }
  return { ...candle, high, low, close }
}

function intradaySeries(date: BreakoutSource['date'], minutes: Point[], current: number | undefined, asOf?: string | null): Series {
  const last = minutes.at(-1)
  current ??= last?.value
  if (current == null) return { candles: [], minutes }
  const time = asOf ? formatMarketTime(asOf) : (last?.time ?? barTime(0))
  const values = [...minutes.map(point => point.value), current]
  const today = { date, high: Math.max(...values), low: Math.min(...values) }
  return { current, today, minutes: [...minutes, { time, value: current }], candles: [] }
}

function breadthSeries({ date, breadth }: BreakoutSource): Series {
  const points = breadth?.points ?? []
  const rising = points.map(({ time, movers }) => ({ time, value: movers.up }))
  const series = intradaySeries(date, rising, breadth?.movers?.up, breadth?.feed.as_of)
  const down = breadth?.movers?.down ?? points.at(-1)?.movers.down
  const latest = series.minutes?.at(-1)
  if (!latest || down == null) return series
  const falling = points.map(({ time, movers }) => ({ time, value: movers.down }))
  falling.push({ time: latest.time, value: down })
  const activeTotal = latest.value + down
  // With an odd number of movers, the first one-stock lead is already a crossover.
  return { ...series, falling, activeTotal, reference: activeTotal / 2, flat: breadth?.flat }
}

function seriesFor(source: BreakoutSource, data?: VolumeCandle[] | null): Series {
  if (source.target.kind === 'breadth') return breadthSeries(source)
  if (source.target.kind !== 'funding') return dailySeries(source, data)
  const minutes = source.points?.map(point => ({ time: point.time, value: priceOf(point) })) ?? []
  return { ...intradaySeries(source.date, minutes, source.price, source.fundingTime), reference: 0 }
}

const daily = { chartLabel: `${chartTitles.candles} 与突破价`, referenceLabel: '昨收', factor: 1, floor: undefined, unit: '元' }
const formats = {
  stock: daily,
  etf: daily,
  index: { ...daily, unit: '点' },
  funding: { chartLabel: '今日分时与日内高低点', referenceLabel: '零轴', factor: hundredMillion, floor: -Infinity, unit: '亿' },
  breadth: { chartLabel: `今日${breadthLabels.intraday}与日内高低点`, referenceLabel: '反超', factor: 1, floor: 0, unit: '家' },
}

export function breakoutView(source: BreakoutSource, rules: Rule[], data?: VolumeCandle[] | null) {
  const { target } = source
  const series = seriesFor(source, data)
  const { candles, minutes, reference } = series
  const style = formats[target.kind]
  const decimals = priceDecimals(target.kind)
  function format(value: number) {
    if (target.kind === 'breadth' && !Number.isInteger(value)) return String(value)
    return (value / style.factor).toFixed(decimals)
  }
  const market = !!minutes
  const saved = rules.filter(rule => rule.target.symbol === target.symbol && rule.enabled)
  const ranges = dailyRanges(candles.slice(0, -1))
  const tracks = breakoutTracks(target, series, saved, ranges)
  const flip = { checked: saved.some(rule => rule.kind === 'flip'), label: flipRuleLabel(target) }
  const lines = breakoutLines(series, tracks)
  if (flip.checked && reference != null) {
    const origin = market ? 0 : Math.max(0, candles.length - 2)
    lines.push({ price: reference, label: style.referenceLabel, color: 'var(--accent)', origin })
  }
  return { ...series, ...style, target, market, format, decimals, tracks, ranges, flip, lines }
}

function breakoutTracks(target: Target, { today, minutes }: Series, saved: Rule[], ranges: ReturnType<typeof dailyRanges>) {
  const choices = minutes ? ([1] as const) : periods
  return breakoutColumns.map(({ kind, label }) => {
    const rule = saved.find(item => item.kind === kind)
    const selected: Period[] = rule ? (rule.periods ?? [1]) : []
    const high = kind === 'newHigh'
    const record = today?.[high ? 'high' : 'low']
    const options = choices.map(period => ({
      period,
      checked: selected.includes(period),
      level: record == null ? undefined : breakoutLevel(high, period, record, ranges),
    }))
    return {
      kind,
      label: targetBreakoutLabel(target, label),
      selected,
      high,
      record,
      options,
      color: high ? 'var(--up)' : 'var(--down)',
    }
  })
}

function breakoutLines({ minutes, candles }: Series, tracks: ReturnType<typeof breakoutTracks>) {
  // A longer period replaces coincident lines, just as it replaces shorter alerts.
  const levels = new Map<number, Line>()
  for (const { kind, options, high, color } of tracks) {
    for (const { period, level, checked } of options) {
      if (!checked || level == null) continue
      const origin = minutes ? minutes.findIndex(point => point.value === level) : breakoutOrigin(candles, period, high, level)
      levels.set(level, { price: level, color, label: breakoutPeriodsLabel(kind, [period]), origin })
    }
  }
  return [...levels.values()]
}

export type BreakoutView = ReturnType<typeof breakoutView>

/** 预览指针所在数值会触发的提醒。资金传元，涨跌家数传上涨家数，均使用换算前的数值。 */
export function previewAt(view: BreakoutView, cursor: number) {
  const { target, tracks, ranges, flip, current, reference, activeTotal } = view
  const price = activeTotal == null ? cursor : Math.min(cursor, activeTotal)
  const reversal = flip.checked && current != null && reference != null ? flipPreview(target.symbol, current, price, reference) : undefined
  const down = activeTotal == null ? undefined : activeTotal - price
  for (const { selected, record, high, color } of tracks) {
    if (record == null) continue
    const hit = winningPeriod(selected, high, price, record, ranges)
    if (!hit) continue
    const event = targetBreakoutLabel(target, breakoutLabel(hit, high))
    return { price, event: reversal ? `${event} · ${reversal.label}` : event, color, down }
  }
  return { price, event: reversal?.label ?? '暂无提醒', color: reversal?.color ?? 'var(--muted)', down }
}
