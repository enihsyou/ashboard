import type { IndexMeta } from '../contract'
import { marketMeta } from './market-meta.ts'
import { beijingTime, clockSeconds, type MarketTime } from './market-time.ts'

export type TradingSession = IndexMeta['session_key']
export type TradingHours = readonly (readonly [start: number, end: number])[]

// 常规时段决定全天坐标。半日市也保留午后留白，当天是否交易另查 marketMeta.changes。
export const mainlandHours = marketMeta.sessions.CN!
export const [morningOpen, morningClose] = mainlandHours[0]!
export const [afternoonOpen, afternoonClose] = mainlandHours[1]!

/** 将行情时刻或日内分钟数投影到有序交易时段。只累计时段内的分钟，休市时停在上一段末尾。 */
export function tradingMinute(timeOrMinute: MarketTime | number, hours: TradingHours = mainlandHours) {
  const minute = typeof timeOrMinute === 'number' ? timeOrMinute : clockSeconds(timeOrMinute) / 60
  let elapsed = 0
  for (const [open, close] of hours) {
    if (minute <= open) break
    elapsed += Math.min(minute, close) - open
  }
  return elapsed
}

/** 从开盘起算的交易秒数，四舍五入到整秒。数字输入为日内秒数，如大单采样的 sampled_at。 */
export function tradingSeconds(timeOrSeconds: MarketTime | number, hours?: TradingHours) {
  const time = typeof timeOrSeconds === 'number' ? timeOrSeconds / 60 : timeOrSeconds
  return Math.round(tradingMinute(time, hours) * 60)
}

/** 报警窗口用的交易毫秒数。输入行情时刻或日内分钟数，数字可以带小数。 */
export function tradingMs(timeOrMinute: MarketTime | number, hours?: TradingHours) {
  return Math.round(tradingMinute(timeOrMinute, hours) * 60_000)
}

/** 非空交易时段的全天范围与休市分隔线。跨午夜的次日时刻延续前一天的分钟数。 */
export function tradingAxis(hours: TradingHours) {
  const start = hours[0]![0]
  const end = hours.at(-1)![1]
  const dividers = hours.slice(1).map(([open]) => tradingMinute(open, hours))
  return { start, end, dividers, duration: tradingMinute(end, hours) }
}

export const mainlandSession = {
  morningMinutes: morningClose - morningOpen,
  duration: tradingMinute(afternoonClose),
  close: beijingTime(afternoonClose),
}

/** 按北京时间判断已有的内地日 K 是否已收盘。 */
export function mainlandClosed(day: string, now: number) {
  return now >= Date.parse(`${day}T${mainlandSession.close}+08:00`)
}

/** 交易分钟序号转北京时间。休市两端共用一个坐标，取前一段收盘时刻。 */
export function barTime(index: number, hours: TradingHours = mainlandHours) {
  for (const [open, close] of hours) {
    const duration = close - open
    if (index <= duration) return beijingTime(open + index)
    index -= duration
  }
  throw new RangeError('分钟序号超出交易时段')
}
