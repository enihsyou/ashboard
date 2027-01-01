import { flushSync } from 'react-dom'
import type { Quote, SecurityQuote, SecurityRef } from '../contract'
import { dayMs, minute } from '../alerts/alert-constants.ts'
import { morningOpen } from '../market/trading-time.ts'
import { syncMarketTime } from '../market/market-time.ts'
import { exitSimulation } from './mode.ts'
import { activityEtf, SimulatedMarket } from './simulated-market.ts'
import { MarketTransport } from './transport.ts'
import type { Trend } from './prices'

const countdown = 10_000
const clockFrames = 60 // 60 倍速下每个模拟秒都能显示，300 倍速下每次走 5 秒。
const quoteInterval = 3000 // 常速每 3 秒报价一次。
const quoteFrames = 3 // 高倍速每个真实秒约三次，整分钟行情始终推送。
const frameInterval = 300 // 真实毫秒。60× 每轮报价都能显示，300× 通常合并两个交易分钟。

function nextBoundary(now: number, step: number) {
  return now + step - (now % step)
}

/** 高倍速按绘制帧取时间。页面切到后台停帧后，定时器仍会在下一笔报价时唤醒。 */
function waitForTick(due: number, quoteDue: number, speed: number, tick: (time: number) => void) {
  let frame: number | undefined
  const byFrame = speed >= clockFrames && typeof requestAnimationFrame === 'function'
  if (byFrame) frame = requestAnimationFrame(draw)
  const wake = byFrame ? quoteDue : due
  const timer = setTimeout(
    () => {
      cancel()
      tick(performance.now())
    },
    Math.ceil(wake - performance.now()),
  )

  function draw(time: number) {
    if (time < due) {
      frame = requestAnimationFrame(draw)
      return
    }
    clearTimeout(timer)
    tick(time)
  }

  function cancel() {
    if (frame !== undefined) cancelAnimationFrame(frame)
    clearTimeout(timer)
  }
  return cancel
}

/** 管理只向前推进的模拟交易日。重置时才重建市场和订阅。 */
export class SimulationController {
  private market: SimulatedMarket
  private readonly start: number
  private readonly end: number
  private readonly remount: () => void
  private readonly listeners = new Set<() => void>()
  private cancelTick?: () => void
  private destination?: number
  private editing = false
  private readonly frames = new Set<() => void>()
  private nextFrame = 0
  private drawPending = false
  readonly catalog: SecurityRef[]
  private readonly preferred: Set<string>
  readonly speeds = [1, 3, 10, 30, 60, 300]
  speed = 1
  transport: MarketTransport
  symbol?: string
  trend: Trend = 'random'
  version = 0
  running = false
  exit = exitSimulation

  constructor(day: string, catalog: SecurityRef[], remount: () => void, preferred = new Set<string>()) {
    this.catalog = [...catalog]
    if (!catalog.some(item => item.symbol === activityEtf.symbol)) this.catalog.push(activityEtf)
    this.preferred = preferred
    this.remount = remount
    this.market = new SimulatedMarket(day, this.catalog, preferred)
    this.start = this.market.now + morningOpen * minute - countdown
    this.end = this.market.now + dayMs - 1
    this.market.advanceTo(this.start, undefined, 'random')
    this.transport = new MarketTransport(this.market)
  }

  /** 补齐搜索名录，已经订阅的自选和规则沿用原有报价。 */
  addEtfs(rows: SecurityRef[]) {
    const known = new Set(this.catalog.filter(item => item.kind === 'etf').map(item => item.symbol))
    // SimulatedMarket 按需从同一份目录创建标的，迟到的 ETF 要原地追加。
    this.catalog.push(...rows.filter(item => !known.has(item.symbol)))
    this.notify()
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

  get accelerated() {
    return this.seeking || this.speed > 1
  }

  private get batchFrames() {
    return this.running && this.speed >= clockFrames && !this.seeking && !this.editing
  }

  /** 同一轮内每个展示订阅只画最后一个值。停播或手动操作时立即交付。 */
  frame<T>(display: (value: T) => void) {
    let latest: T
    const draw = () => display(latest)
    return {
      push: (value: T) => {
        if (!this.batchFrames) return display(value)
        latest = value
        this.frames.add(draw)
      },
      cancel: () => this.frames.delete(draw),
    }
  }

  private drawFrame() {
    this.drawPending = false
    for (const draw of this.frames) draw()
    this.frames.clear()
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

  private notify(controlsChanged = true) {
    if (controlsChanged) this.version++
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
    this.market.setPrice(this.symbol, price)
    this.transport.publish()
    this.drawFrame()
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
    this.cancelTick?.()
    this.drawFrame()
    this.nextFrame = 0
    if (this.running && !this.seeking && !this.editing) {
      syncMarketTime(this.now)
      this.schedule(this.now, performance.now())
    }
    this.notify()
  }

  private schedule(marketStart: number, realStart: number) {
    const clockStep = 1000 * Math.ceil(this.speed / clockFrames)
    const quoteStep = Math.max(quoteInterval, 1000 * Math.floor(this.speed / quoteFrames))
    const refresh = marketStart + nextBoundary(this.now - marketStart, clockStep)
    const quote = Math.min(this.end, nextBoundary(this.now, Math.min(minute, quoteStep)))
    const next = Math.min(refresh, quote)
    // 始终从本次播放或换档起点算期限，避免行情生成和渲染耗时逐次累积。
    const due = (at: number) => realStart + (at - marketStart) / this.speed
    this.cancelTick = waitForTick(due(next), due(quote), this.speed, time => {
      // 上一笔报价的分时和 ETF 已在两次唤醒之间补齐，交给同一次绘制。
      if (this.drawPending) this.drawFrame()
      // 主线程忙过了几个刻度时，直接显示当前秒。整分钟仍逐个提交给报警。
      const elapsed = (time - realStart) * this.speed
      const current = marketStart + Math.floor(elapsed / clockStep) * clockStep
      const at = Math.min(this.end, nextBoundary(this.now, minute), Math.max(next, current))
      if (at >= quote) this.quoteAt(at, time)
      else this.advance(at)
      if (this.now === this.end) {
        this.running = false
        this.drawFrame()
      } else if (this.speed >= clockFrames && current >= at + minute) {
        // 后台限流可能积压数百分钟。从刚结算的分钟重新计时，避免零延迟连续唤醒。
        this.schedule(at, time)
      } else this.schedule(marketStart, realStart)
      this.notify(!this.running || (at >= quote && !!this.symbol))
    })
  }

  private quoteAt(at: number, time: number) {
    const phase = this.market.phase
    this.advance(at)
    this.publish()
    if (!this.batchFrames) return
    if (time < this.nextFrame && phase === this.market.phase && !this.market.lastContinuousTick) return
    this.drawPending = true
    this.nextFrame = time + frameInterval
  }

  private publish() {
    this.market.sampleQuotes(this.symbol, this.trend)
    if (this.seeking) this.transport.publish(this.now === this.destination ? 'destination' : 'seek')
    else this.transport.publish(this.now % minute ? 'quote' : 'minute')
  }

  /** 快进时只让时钟显示目标。行情和报警仍逐分钟提交，再次滚动可更新目标。 */
  async seek(target: number) {
    if (!Number.isFinite(target) || target <= this.now || target > this.end) return
    if (this.seeking) {
      this.destination = target
      this.notify()
      return
    }
    this.cancelTick?.()
    this.drawFrame()
    this.destination = target
    const channel = new MessageChannel()
    try {
      while (this.now < this.destination) {
        const next = Math.min(this.destination, nextBoundary(this.now, minute))
        this.advance(next)
        flushSync(() => {
          this.publish()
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
    this.cancelTick?.()
    this.frames.clear()
    this.drawPending = false
    this.running = false
    this.editing = false
    this.market = new SimulatedMarket(this.market.day, this.catalog, this.preferred)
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
