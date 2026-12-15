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

export function oldestQuoteTimestamp(quote: Quote | undefined) {
  const quoteTime = quote?.feed.as_of
  const chartTime = quote?.chart_feed?.as_of
  if (!quoteTime || !chartTime) return quoteTime ?? chartTime
  return Date.parse(chartTime) < Date.parse(quoteTime) ? chartTime : quoteTime
}

export function feedLabel(feed: Feed | undefined) {
  return feed?.scope === copy.controls.scopes.hs ? '' : feed?.scope ?? ''
}
