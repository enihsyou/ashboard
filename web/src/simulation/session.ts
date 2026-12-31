import { flushSync } from 'react-dom'
import type { Quote, SecurityQuote, SecurityRef } from '../contract'
import { dayMs, minute } from '../alerts/alert-constants.ts'
import { morningOpen } from '../market/trading-time.ts'
import { syncMarketTime } from '../market/market-time.ts'
import { exitSimulation } from './mode.ts'
import { SimulatedMarket } from './simulated-market.ts'
import { MarketTransport } from './transport.ts'
import type { Trend } from './prices'

type Action = { at: number; symbol?: string; trend: Trend } | { at: number; symbol: string; price: number }
const countdown = 10_000

/** 管理单个模拟交易日。回退时只重放控制操作，随机序列由市场自身复现。 */
export class SimulationController {
  private market: SimulatedMarket
  private readonly start: number
  private readonly end: number
  private readonly remount: () => void
  private readonly listeners = new Set<() => void>()
  private readonly actions: Action[] = []
  private timer?: ReturnType<typeof setTimeout>
  readonly catalog: SecurityRef[]
  transport: MarketTransport
  symbol?: string
  trend: Trend = 'random'
  version = 0
  running = false
  seeking = false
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

  private apply(action: Action) {
    if ('price' in action) return this.market.setPrice(action.symbol, action.price)
    this.symbol = action.symbol
    this.trend = action.trend
  }

  private record(action: Action) {
    this.actions.push(action)
    this.apply(action)
    this.notify()
  }

  select(symbol?: string) {
    if (this.symbol !== symbol) this.record({ at: this.now, symbol, trend: 'random' })
  }

  setTrend(trend: Trend) {
    this.record({ at: this.now, symbol: this.symbol, trend })
  }

  setPrice(price: number) {
    if (!this.symbol || this.now >= this.end || !Number.isFinite(price) || price <= 0) return
    // 同一秒连续改价也要有递增的报价时间，才能通过行情和报警的去重检查。
    this.advance(this.now + 1)
    this.record({ at: this.now, symbol: this.symbol, price })
    this.transport.publish()
  }

  toggle() {
    if (this.running) this.stop()
    else if (!this.seeking && this.now < this.end) {
      this.running = true
      syncMarketTime(this.now)
      this.schedule()
    }
    this.notify()
  }

  private stop() {
    clearTimeout(this.timer)
    this.running = false
  }

  private schedule() {
    const next = Math.min(this.end, this.now + 1000 - (this.now % 1000))
    this.timer = setTimeout(() => {
      this.advance(next)
      if (next % minute === 0) this.transport.publish()
      if (next === this.end) this.stop()
      else this.schedule()
      this.notify()
    }, next - this.now)
  }

  /** 连续快进逐分钟发送行情，让 React 提交本轮订阅和报警基线后再走下一步。 */
  async seek(target: number) {
    if (this.seeking || target === this.now || !Number.isFinite(target) || target > this.end || target <= this.end - dayMs) return
    const resume = this.running
    this.stop()
    if (target < this.now) return this.rebuild(target)
    this.seeking = target - this.now > minute
    try {
      while (this.now < target) {
        const next = Math.min(target, this.now + minute - (this.now % minute))
        this.advance(next)
        flushSync(() => {
          this.transport.publish()
          this.notify()
        })
        if (next < target) await new Promise(resolve => setTimeout(resolve, 0))
      }
    } finally {
      this.seeking = false
      if (resume) this.toggle()
      else this.notify()
    }
  }

  reset() {
    this.stop()
    this.actions.length = 0
    this.rebuild(this.start)
  }

  private rebuild(target: number) {
    this.market = new SimulatedMarket(this.market.day, this.catalog)
    this.symbol = undefined
    this.trend = 'random'
    while (this.actions.length && this.actions.at(-1)!.at > target) this.actions.pop()
    for (const action of this.actions) {
      this.advance(action.at)
      this.apply(action)
    }
    this.advance(target)
    this.transport = new MarketTransport(this.market)
    this.remount()
    this.notify()
  }
}
