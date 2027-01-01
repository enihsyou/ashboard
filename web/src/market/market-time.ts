import type { Anomaly, PricePoint } from '../contract'

interface MarketClock {
  readonly now: number
  readonly displayTime: number
  readonly running: boolean
  readonly seeking: boolean
  readonly speed: number
  readonly accelerated: boolean
  frame<T>(display: (value: T) => void): { push(value: T): void; cancel(): void }
  subscribe(notify: () => void): () => void
}

export let marketClock: MarketClock | undefined

/** 只合并展示用的更新。每个订阅保留最后一个值，报警和行情缓存直接消费原始数据。 */
export function marketFrame<T>(display: (value: T) => void) {
  return marketClock?.frame(display) ?? { push: display, cancel() {} }
}

/** 注入可暂停、可跳时的市场时钟。未指定时跟随 SSE 校时。 */
export function setMarketClock(clock?: MarketClock) {
  marketClock = clock
  sample = undefined
}

let sample: { server: number; received: number; deviceOffset: number } | undefined

/** 用 SSE 时钟事件的 Unix 毫秒时间戳校时。快照可能已过时，不能用来校时。 */
export function syncMarketTime(server: number) {
  sample = { server, received: performance.now(), deviceOffset: Date.now() - server }
}

/** 取当前 Unix 毫秒时间戳。首次校时前用设备时间，之后按单调时钟推算。 */
export function marketNow() {
  if (marketClock) return marketClock.now
  return sample ? sample.server + Math.floor(performance.now() - sample.received) : Date.now()
}

/** 市场任务的间隔计时，实盘沿用单调时钟，模拟跟随时间推进。 */
export function marketElapsed() {
  return marketClock?.now ?? performance.now()
}

/** 按市场时间延迟执行，返回取消函数。已到期的任务即使暂停也异步执行。 */
export function afterMarketDelay(delay: number, run: () => void) {
  const clock = marketClock
  if (!clock || delay <= 0) {
    const timer = setTimeout(run, Math.max(0, Math.ceil(delay)))
    return () => clearTimeout(timer)
  }
  const due = clock.now + delay
  const stop = clock.subscribe(() => {
    if (clock.now < due) return
    stop()
    run()
  })
  return stop
}

export function clockSample() {
  return sample
}

export const minutesPerDay = 24 * 60

const midnight = new Temporal.PlainTime()
const minuteSeconds = new Map<string, number>()

/** 对应后端 TimedPoint.time 的分钟键和 Anomaly.time 的异动时刻，格式由 models.py 校验。 */
export type MarketTime = PricePoint['time'] | Anomaly['time']

/** 解析北京时间，返回从零点起的秒数，保留异动的小数秒。 */
export function clockSeconds(time: MarketTime) {
  // 分时重绘时所有标的重复使用同一批 HH:mm，最多 1440 个键。带秒的异动不缓存。
  const cached = minuteSeconds.get(time)
  if (cached !== undefined) return cached
  const seconds = midnight.until(Temporal.PlainTime.from(time)).total('seconds')
  if (time.length === 5) minuteSeconds.set(time, seconds)
  return seconds
}

/** 时段判断和跨夜排列用的自然整分钟。计算盘中间隔请用 trading-time.ts。 */
export function clockMinute(time: MarketTime) {
  return Math.floor(clockSeconds(time) / 60)
}

/** 把北京时间零点起的整分钟写成分时键 HH:mm，跨日时循环到当天。 */
export function beijingTime(minute: number): PricePoint['time'] {
  return midnight.add({ minutes: minute }).toString({ smallestUnit: 'minute' })
}
