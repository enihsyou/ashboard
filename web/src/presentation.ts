import type { Availability, Feed } from './contract'
import { copy } from './copy'

const integer = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 0 })
const price = new Intl.NumberFormat('zh-CN', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
})
const delta = new Intl.NumberFormat('zh-CN', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
  signDisplay: 'exceptZero',
})
const marketTime = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
})

const availabilityLabels: Record<Availability, string> = {
  live: copy.status.live,
  partial: copy.status.partial,
  unavailable: '暂无数据源',
  delayed: copy.status.delayed,
  closed: copy.status.rest,
}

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

export function feedLabel(feed: Feed | undefined) {
  if (!feed) return copy.status.waiting
  if (feed.status === 'live') return feed.scope ?? ''
  return [feed.scope, availabilityLabels[feed.status]].filter(Boolean).join(' · ')
}

export function quoteFeedLabel(feed: Feed) {
  if (feed.status === 'live') return ''
  return availabilityLabels[feed.status]
}
