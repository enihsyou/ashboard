import type { Anomaly, PricePoint } from '../contract'

let sample: { server: number; received: number; deviceOffset: number } | undefined

/** 用 SSE 时钟事件的 Unix 毫秒时间戳校时。快照可能已过时，不能用来校时。 */
export function syncMarketTime(server: number) {
  sample = { server, received: performance.now(), deviceOffset: Date.now() - server }
}

/** 取当前 Unix 毫秒时间戳。首次校时前用设备时间，之后按单调时钟推算。 */
export function marketNow() {
  return sample ? sample.server + Math.floor(performance.now() - sample.received) : Date.now()
}

export function clockSample() {
  return sample
}

export const minutesPerDay = 24 * 60

const midnight = new Temporal.PlainTime()

/** 对应后端 TimedPoint.time 的分钟键和 Anomaly.time 的异动时刻，格式由 models.py 校验。 */
export type MarketTime = PricePoint['time'] | Anomaly['time']

/** 解析北京时间，返回从零点起的秒数，保留异动的小数秒。 */
export function clockSeconds(time: MarketTime) {
  return midnight.until(Temporal.PlainTime.from(time)).total('seconds')
}

/** 时段判断和跨夜排列用的自然整分钟。计算盘中间隔请用 trading-time.ts。 */
export function clockMinute(time: MarketTime) {
  return Math.floor(clockSeconds(time) / 60)
}

/** 把北京时间零点起的整分钟写成分时键 HH:mm，跨日时循环到当天。 */
export function beijingTime(minute: number): PricePoint['time'] {
  return midnight.add({ minutes: minute }).toString({ smallestUnit: 'minute' })
}
