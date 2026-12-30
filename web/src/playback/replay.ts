import type { MarketView } from '../market/market-sync'
import type { Quote, PricePoint } from '../contract'
import { mainlandHours, morningClose, afternoonClose } from '../market/trading-time.ts'
import { clockMinute, beijingTime } from '../market/market-time.ts'
import { etfNotice, etfTime, surgeNotice, type EtfOverlay } from '../etf/etf.ts'
import { mainlandIndexes } from '../market/index-catalog.ts'

function* replayMinutes(source: MarketView) {
  const mainland = Object.values(source.quotes).filter(q => mainlandIndexes.some(index => index.symbol === q.symbol))
  for (const series of [...mainland, source.breadth, source.funding, source.turnover]) {
    for (const point of series.points) {
      const minute = clockMinute(point.time)
      if (mainlandHours.some(([start, end]) => minute >= start && minute <= end)) yield point.time
    }
  }
}

/** 至少有两个不同的可回放时刻才可播放。需要完整时间轴时用 replayTimes。 */
export function canReplay(source: MarketView) {
  let first: string | undefined
  for (const minute of replayMinutes(source)) {
    first ??= minute
    if (minute !== first) return true
  }
  return false
}

/** 合并境内指数、涨跌家数、资金和成交额的实际采样时刻，去重排序，不补缺失分钟。 */
export function replayTimes(source: MarketView) {
  return [...new Set(replayMinutes(source))].sort()
}

/** 生成截至指定分钟的回放视图，包含该分钟。传入完整快照，便于向前拖动时恢复历史。 */
export function replaySnapshot(source: MarketView, time: string): MarketView {
  const visible = (point: { time: string }) => point.time <= time
  function quoteAt<T extends Quote & { points?: PricePoint[] }>(quote: T) {
    const points = (quote.points ?? []).filter(visible)
    const price = points.at(-1)?.price ?? null
    const close = quote.previous_close
    const change = price != null && close != null ? price - close : null
    return { ...quote, points, price, change, change_pct: close && change != null ? (change / close) * 100 : null }
  }
  const breadth = source.breadth.points.filter(visible)
  // Daily breadth includes only stocks participating in this session.
  const last = breadth.at(-1)
  const { up, down, flat } = source.breadth
  const unchanged = last && up != null && down != null && flat != null ? up + down + flat - last.up - last.down : null
  const closed = time === beijingTime(afternoonClose)
  const points = source.funding.points.filter(visible)
  const lastFlow = points.at(-1)
  const funding = { ...source.funding, points }
  if (!closed) {
    funding.current = lastFlow?.market ?? null
    funding.feed = { ...funding.feed, as_of: lastFlow ? source.trade_date + 'T' + lastFlow.time + ':00+08:00' : null }
  }
  const anomalies = source.anomalies
  return {
    ...source,
    generated_at: source.trade_date + 'T' + time + ':00+08:00',
    phase: closed ? 'closed' : time === beijingTime(morningClose) ? 'break' : 'open',
    quotes: Object.fromEntries(Object.entries(source.quotes).map(([key, quote]) => [key, quoteAt(quote)])),
    index_funding: {},
    breadth: {
      ...source.breadth,
      limit_up: null,
      limit_down: null,
      points: breadth,
      up: last?.up ?? null,
      down: last?.down ?? null,
      flat: unchanged != null && unchanged >= 0 ? unchanged : null,
    },
    funding,
    turnover: { ...source.turnover, points: source.turnover.points.filter(visible) },
    stocks: Object.fromEntries(
      Object.entries(source.stocks).map(([symbol, quote]) => [symbol, { ...quoteAt(quote), amount: null, turnover_pct: null }]),
    ),
    anomalies: { ...anomalies, history_cursor: null, items: anomalies.items.filter(item => item.time <= time + ':00') },
  }
}

export function replayNotices(etfs: EtfOverlay, time: string) {
  const surge = etfs.surges.find(item => etfTime(item.index) <= time && time <= etfTime(item.end))
  const notices = (etfs.hits.get(time) ?? [])
    .filter(hit => hit.episode.start.time === time)
    .map(({ target, point }) => ({
      ...etfNotice(target, point, '回放，'),
      quiet: surge ? ('merged' as const) : undefined,
      tag: '回放' as const,
      name: `${time} · ${target.name}`,
    }))
  if (!surge || etfTime(surge.index) !== time) return notices
  const summary = surgeNotice(etfs.date, surge, '回放，')
  return [...notices, { ...summary, tag: '回放' as const, name: time + ' · ' + summary.name }]
}
