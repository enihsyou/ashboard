import type { MarketTimeAxis } from './charts/geometry'
import type { Feed, Quote } from './contract'
import { copy } from './copy.ts'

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

export function formatPrice(value: number | null | undefined) {
  return value == null ? '—' : price.format(value)
}

export function formatDelta(value: number | null | undefined, suffix = '') {
  return value == null ? '—' : delta.format(value) + suffix
}

export function formatPercent(value: number | null | undefined) {
  return value == null ? '—' : price.format(value) + '%'
}

export function tone(value: number | null | undefined) {
  if (value == null || value === 0) return 'neutral'
  return value > 0 ? 'positive' : 'negative'
}

export function formatAmount(value: number | null | undefined, signed = false) {
  if (value == null) return '—'
  const format = signed ? formatDelta : formatPrice
  const absolute = Math.abs(value)
  if (absolute >= 1e12) return format(value / 1e12) + copy.common.wanYi
  if (absolute >= 1e8) return format(value / 1e8) + copy.common.yi
  if (absolute >= 1e4) return format(value / 1e4) + '万'
  return format(value)
}

export function formatMarketTime(value: string) {
  return marketTime.format(new Date(value))
}

const mainlandSessions = [[570, 690], [780, 900]] as const

export function isMarketDelayed(now: number, asOf: number, sessions: MarketTimeAxis['sessions'] = mainlandSessions) {
  const minute = 60_000
  const day = 1440 * minute
  if (now - asOf <= minute) return false

  // 按北京时间回溯，只累计行情时间到现在与交易时段重叠的部分。
  const today = now - (now + 8 * 60 * minute) % day
  const current = (now - today) / minute
  if (!sessions.some(([start, end]) => current >= start && current < end)) return false

  let elapsed = 0
  for (let date = today; date + day > asOf; date -= day) {
    const weekday = new Date(date + 8 * 60 * minute).getUTCDay()
    if (weekday === 0 || weekday === 6) {
      if (date === today) return false
      continue
    }
    for (const [start, end] of sessions) {
      const from = Math.max(asOf, date + start * minute)
      const to = Math.min(now, date + end * minute)
      elapsed += Math.max(0, to - from)
      if (elapsed > minute) return true
    }
  }
  return false
}

export function oldestQuoteTimestamp(quote: Quote | undefined) {
  const quoteTime = quote?.feed.as_of
  const chartTime = quote?.chart_feed?.as_of
  if (!quoteTime || !chartTime) return quoteTime ?? chartTime
  return Date.parse(chartTime) < Date.parse(quoteTime) ? chartTime : quoteTime
}

export function feedLabel(feed: Feed | undefined) {
  return feed?.scope === copy.controls.scopes.hs ? '' : feed?.scope ?? ''
}
