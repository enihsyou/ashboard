import { dayMs, minute, shanghaiOffset } from '../alerts/alert-constants.ts'
import { marketMeta } from '../market/market-meta.ts'
import type { MarketView } from '../market/market-sync'
import { beijingTime } from '../market/market-time.ts'
import { afternoonClose, type TradingSession } from '../market/trading-time.ts'

/** 模拟日内只有末点可修订。沿用看板的分时增量协议，游标即上次返回的总点数。 */
export function seriesWindow(length: number, cursor?: string) {
  const size = Number(cursor)
  const replace_from = Number.isInteger(size) && size > 0 && size <= length ? size - 1 : null
  return { cursor: String(length), replace_from }
}

/** 14:57 仍须结算连续交易的最后一分钟，下一笔成交在 15:00。 */
export function closingAuction(clock: number) {
  return clock > marketMeta.closing_auction && clock < afternoonClose
}

/** 按北京时间日内分钟判断是否生成成交，分钟内的报价保留小数。 */
export function tickAt(clock: number, key: TradingSession) {
  if (key === 'CN' && closingAuction(clock)) return false
  const hours = marketMeta.sessions[key]!
  return clock === hours[0]![0] || hours.some(([open, close]) => clock > open && clock <= close)
}

/** 实时报价和已结算分时共用的指数价格、领先值和动量。 */
export function indexPoint(time: string, price: number, previous: number, close: number | null) {
  return {
    time,
    price,
    high: Math.max(previous, price),
    low: Math.min(previous, price),
    leading_value: close == null ? null : (price + close) / 2,
    momentum: price - previous,
  }
}

/** 只给画面追加尚未结束的这一分钟。报警和分时缓存继续使用已结算的序列。 */
export function previewIntraday(view: MarketView) {
  const clock = ((Date.parse(view.generated_at) + shanghaiOffset) % dayMs) / minute
  const time = beijingTime(Math.ceil(clock))
  const quotes = { ...view.quotes }
  for (const { symbol, session_key } of marketMeta.indexes) {
    const quote = quotes[symbol]
    const last = quote?.points.at(-1)
    if (quote?.price == null || !last || last.time >= time || !tickAt(clock, session_key)) continue
    const { price, previous_close } = quote
    quotes[symbol] =
      quote.kind === 'index'
        ? { ...quote, points: [...quote.points, indexPoint(time, price, last.price, previous_close)] }
        : { ...quote, points: [...quote.points, { time, price }] }
  }
  let breadth = view.breadth
  const { points, movers, limits } = breadth
  const last = points.at(-1)
  if (movers && last && last.time < time && tickAt(clock, 'CN')) {
    breadth = { ...breadth, points: [...points, { time, movers, limits }] }
  }
  return { ...view, quotes, breadth }
}
