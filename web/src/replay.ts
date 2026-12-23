import type { MarketView } from './market-sync'
import type { Quote, PricePoint } from './contract'
import { mainlandHours, minuteOfDay, beijingTime, morningClose, afternoonClose } from './charts/geometry.ts'
import { etfNotice, etfTime, overlay, type EtfData, type EtfOverlay } from './etf.ts'
import type { Rule } from './alert-book'
import { mainlandIndexes } from './index-catalog.ts'

function* replayMinutes(source: MarketView) {
  const mainland = Object.values(source.quotes).filter(q => mainlandIndexes.some(index => index.symbol === q.symbol))
  for (const series of [...mainland, source.breadth, source.funding, source.turnover]) {
    for (const point of series.points) {
      const minute = minuteOfDay(point.time)
      if (mainlandHours.some(([start, end]) => minute >= start && minute <= end)) yield point.time
    }
  }
}

export function canReplay(source: MarketView) {
  let first: string | undefined
  for (const minute of replayMinutes(source)) {
    first ??= minute
    if (minute !== first) return true
  }
  return false
}

export function replayTimes(source: MarketView) {
  return [...new Set(replayMinutes(source))].sort()
}

export function replaySnapshot(source: MarketView, time: string): MarketView {
  const visible = (point: { time: string }) => point.time <= time
  function quoteAt<T extends Quote & { points?: PricePoint[] }>(quote: T) {
    const points = (quote.points ?? []).filter(visible)
    const price = points.at(-1)?.price ?? null
    const close = quote.previous_close
    const change = price != null && close != null ? price - close : null
    return { ...quote, points, price, change, change_pct: close && change != null ? change / close * 100 : null }
  }
  const breadth = source.breadth.points.filter(visible)
  // Daily breadth includes only stocks participating in this session.
  const last = breadth.at(-1)
  const { up, down, flat } = source.breadth
  const unchanged = last && up != null && down != null && flat != null
    ? up + down + flat - last.up - last.down : null
  const funding = source.funding.points.filter(visible)
  const anomalies = source.anomalies
  return {
    ...source,
    generated_at: source.trade_date + 'T' + time + ':00+08:00',
    phase: time === beijingTime(afternoonClose) ? 'closed' : time === beijingTime(morningClose) ? 'break' : 'open',
    quotes: Object.fromEntries(Object.entries(source.quotes).map(([key, quote]) => [key, quoteAt(quote)])), index_funding: {},
    breadth: { ...source.breadth, limit_up: null, limit_down: null, points: breadth, up: last?.up ?? null,
      down: last?.down ?? null, flat: unchanged != null && unchanged >= 0 ? unchanged : null },
    funding: { ...source.funding, points: funding, current: funding.at(-1) ?? null },
    turnover: { ...source.turnover, points: source.turnover.points.filter(visible) },
    stocks: Object.fromEntries(Object.entries(source.stocks).map(([symbol, quote]) =>
      [symbol, { ...quoteAt(quote), amount: null, turnover_pct: null }])),
    anomalies: { ...anomalies, history_cursor: null, items: anomalies.items.filter(item => item.time <= time + ':00') },
  }
}

export function replayEtfs(data: EtfData, rules: Rule[], time: string) {
  // Truncate the source too so the detail chart cannot show bars beyond the replay cursor.
  const days = Object.fromEntries(Object.entries(data).map(([symbol, day]) =>
    [symbol, { ...day, points: day.points.filter(point => etfTime(point.index) <= time) }]))
  return overlay(rules.filter(rule => rule.kind === 'etf'), days)
}

export function replayNotices(etfs: EtfOverlay, time: string) {
  return (etfs.hits.get(time) ?? [])
    .filter(hit => hit.episode.start.time === time)
    .map(({ rule, point }) => ({
      ...etfNotice(rule, point, '回放，'),
      tag: '回放' as const,
      name: `${time} · ${rule.target.name}`,
    }))
}
