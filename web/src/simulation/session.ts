import { flushSync } from 'react-dom'
import type { Quote, SecurityQuote, SecurityRef } from '../contract'
import { dayMs, minute } from '../alerts/alert-constants.ts'
import { morningOpen } from '../market/trading-time.ts'
import { syncMarketTime } from '../market/market-time.ts'
import { exitSimulation } from './mode.ts'
import { SimulatedMarket } from './simulated-market.ts'
import { MarketTransport } from './transport.ts'
import type { Trend } from './prices'

const countdown = 10_000
const refreshInterval = 100 // 倍速下时钟每 100 毫秒刷新一次，另在整分钟推送行情。

/** 管理只向前推进的模拟交易日。重置时才重建市场和订阅。 */
export class SimulationController {
  private market: SimulatedMarket
  private readonly start: number
  private readonly end: number
  private readonly remount: () => void
  private readonly listeners = new Set<() => void>()
  private timer?: ReturnType<typeof setTimeout>
  private destination?: number
  private editing = false
  readonly catalog: SecurityRef[]
  readonly speeds = [1, 3, 10, 30, 60, 300]
  speed = 1
  transport: MarketTransport
  symbol?: string
  trend: Trend = 'random'
  version = 0
  running = false
  exit = exitSimulation

  constructor(day: string, catalog: SecurityRef[], remount: () => void) {
    this.catalog = catalog
    this.remount = remount
    this.market = new SimulatedMarket(day, catalog)
    this.start = this.market.now + morningOpen * minute - countdown
    this.end = this.market.now + dayMs - 1
    this.market.advanceTo(this.start, undefined, 'random')
    this.transport = new MarketTransport(this.market)
  }

  get now() {
    return this.market.now
  }

  get seeking() {
    return this.destination !== undefined
  }

  get displayTime() {
    return this.destination ?? this.now
  }

  private get nextMinute() {
    return this.now + minute - (this.now % minute)
  }

  get accelerated() {
    return this.seeking || this.speed > 1
  }

  quote(symbol: string): Quote | SecurityQuote | undefined {
    return this.market.quote(symbol)
  }

  subscribe = (notify: () => void) => {
    this.listeners.add(notify)
    return () => {
      this.listeners.delete(notify)
    }
  }

  private notify() {
    this.version++
    for (const listener of this.listeners) listener()
  }

  private advance(at: number) {
    this.market.advanceTo(at, this.symbol, this.trend)
  }

  select(symbol?: string) {
    if (this.symbol === symbol) return
    this.symbol = symbol
    this.setTrend('random')
  }

  setTrend(trend: Trend) {
    this.trend = trend
    this.notify()
  }

  setPrice(price: number) {
    if (!this.symbol || this.now >= this.end || !Number.isFinite(price) || price <= 0) return
    // 同一秒连续改价也要有递增的报价时间，才能通过行情和报警的去重检查。
    this.advance(this.now + 1)
    this.market.setPrice(this.symbol, price)
    this.transport.publish()
    this.notify()
  }

  toggle() {
    this.running = !this.running && this.now < this.end
    this.restartTimer()
  }

  setSpeed(speed: number) {
    if (!this.speeds.includes(speed) || this.speed === speed) return
    this.speed = speed
    this.restartTimer()
  }

  /** 输入或连续滚动时暂挂播放，避免高倍速越过尚未提交的时间。 */
  editTime(editing: boolean) {
    if (this.editing === editing) return
    this.editing = editing
    this.restartTimer()
  }

  private restartTimer() {
    clearTimeout(this.timer)
    if (this.running && !this.seeking && !this.editing) {
      syncMarketTime(this.now)
      this.schedule(this.now, performance.now())
    }
    this.notify()
  }

  private schedule(marketStart: number, realStart: number) {
    const step = Math.max(1000, refreshInterval * this.speed)
    const refresh = this.now + step - ((this.now - marketStart) % step)
    const next = Math.min(this.end, this.nextMinute, refresh)
    // 始终从本次播放或换档起点算期限，避免行情生成和渲染耗时逐次累积。
    const due = realStart + (next - marketStart) / this.speed
    this.timer = setTimeout(
      () => {
        this.advance(next)
        if (next % minute === 0) this.transport.publish()
        if (next === this.end) this.running = false
        else this.schedule(marketStart, realStart)
        this.notify()
      },
      Math.ceil(due - performance.now()),
    )
  }

  /** 快进时只让时钟显示目标。行情和报警仍逐分钟提交，再次滚动可更新目标。 */
  async seek(target: number) {
    if (!Number.isFinite(target) || target <= this.now || target > this.end) return
    if (this.seeking) {
      this.destination = target
      this.notify()
      return
    }
    clearTimeout(this.timer)
    this.destination = target
    const channel = new MessageChannel()
    try {
      while (this.now < this.destination) {
        const next = Math.min(this.destination, this.nextMinute)
        this.advance(next)
        flushSync(() => {
          this.transport.publish()
          this.notify()
        })
        await yieldToDashboard(channel)
      }
    } finally {
      channel.port1.close()
      channel.port2.close()
      this.destination = undefined
      if (this.now === this.end) this.running = false
      this.restartTimer()
    }
  }

  reset() {
    clearTimeout(this.timer)
    this.running = false
    this.editing = false
    this.market = new SimulatedMarket(this.market.day, this.catalog)
    this.symbol = undefined
    this.trend = 'random'
    this.advance(this.start)
    this.transport = new MarketTransport(this.market)
    this.remount()
    this.notify()
  }
}

/** 给订阅和绘制留出一次事件循环，避免连续的零延迟定时器被浏览器限速。 */
function yieldToDashboard({ port1, port2 }: MessageChannel) {
  return new Promise<void>(resolve => {
    port1.onmessage = () => resolve()
    port2.postMessage(null)
  })
}
