import { marketMeta } from './market/market-meta.ts'
import type { MarketTimeAxis } from './charts/geometry'
import type { PlottedQuote as Quote } from './market/market-sync'

export const decimalNumber = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2, useGrouping: false })
const integer = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 0, useGrouping: false })
const price = new Intl.NumberFormat('zh-CN', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
  useGrouping: false,
})
const delta = new Intl.NumberFormat('zh-CN', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
  signDisplay: 'exceptZero',
  useGrouping: false,
})
const marketTime = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
})

export function formatInteger(value: number | null | undefined) {
  return value == null ? '—' : integer.format(value)
}

/** 固定显示两位小数，ETF 三位小数报价用 formatEtfPrice。 */
export function formatPrice(value: number | null | undefined) {
  return value == null ? '—' : price.format(value)
}

export function formatDelta(value: number | null | undefined, suffix = '') {
  return value == null ? '—' : delta.format(value) + suffix
}

/** 输入已按百分数计，1 表示 1%。需要显式正号时用 formatDelta 并传入百分号。 */
export function formatPercent(value: number | null | undefined) {
  return value == null ? '—' : price.format(value) + '%'
}

export function tone(value: number | null | undefined) {
  if (value == null || value === 0) return 'neutral'
  return value > 0 ? 'positive' : 'negative'
}

export function formatMarketTime(value: string) {
  return marketTime.format(new Date(value))
}

const minute = 60_000
const day = 24 * 60 * minute
const beijingOffset = 8 * 60 * minute

/** 用毫秒时间戳判断行情延迟，只累计工作日交易时段内的间隔。休市时不报延迟。 */
export function isMarketDelayed(
  now: number,
  asOf: number,
  sessions: MarketTimeAxis['sessions'] = marketMeta.sessions.CN!,
  regular = sessions,
) {
  const threshold = marketMeta.quote_delay_ms
  if (now - asOf <= threshold) return false
  const today = Math.floor((now + beijingOffset) / day) * day - beijingOffset
  const current = (now - today) / minute
  if (!sessions.some(([start, end]) => start <= current && current < end)) return false

  // Only the overlap with trading hours counts, including any lag before a break.
  let elapsed = 0
  for (let date = today; date + day > asOf; date -= day) {
    const weekday = new Date(date + beijingOffset).getUTCDay()
    if (weekday === 0 || weekday === 6) {
      if (date === today) return false
      continue
    }
    for (const [start, end] of date === today ? sessions : regular) {
      const from = Math.max(asOf, date + start * minute)
      const to = Math.min(now, date + end * minute)
      elapsed += Math.max(0, to - from)
      if (elapsed > threshold) return true
    }
  }
  return false
}

/** 按市场日历生成休市提示或延迟标记，正常时返回空串。两个时间戳均为毫秒。 */
export function marketIndicator(now: number, asOf: number | undefined, key: string) {
  const regular = marketMeta.sessions[key]!
  const change = marketMeta.changes[key]
  let sessions = regular
  if (change) {
    const local = new Date(now + beijingOffset)
    if (local.toISOString().slice(0, 10) === change.day) {
      sessions = change.sessions
      if (!sessions.length) return change.holiday ? `${change.holiday}，全天休市` : '全天休市'
      const end = sessions.at(-1)![1]
      if (end < regular.at(-1)![1] && local.getUTCHours() * 60 + local.getUTCMinutes() >= end) {
        const close = `${String(Math.floor(end / 60)).padStart(2, '0')}:${String(end % 60).padStart(2, '0')}`
        return `${change.holiday ?? '提前收市'}，${close} 起休市（北京时间）`
      }
    }
  }
  return asOf !== undefined && isMarketDelayed(now, asOf, sessions, regular) ? 'delayed' : ''
}

/** 取报价与图表中较早的更新时间，用于检查整张卡片是否延迟。 */
export function oldestQuoteTimestamp(quote: Quote | undefined) {
  const quoteTime = quote?.feed.as_of
  const chartTime = quote?.chart_feed?.as_of
  if (!quoteTime || !chartTime) return quoteTime ?? chartTime
  return Date.parse(chartTime) < Date.parse(quoteTime) ? chartTime : quoteTime
}
