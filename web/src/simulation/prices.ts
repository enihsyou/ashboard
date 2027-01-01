import type { Feed, IndexMeta, IndexPricePoint, Quote, SecurityQuote, SecurityRef, Series, VolumeCandle } from '../contract'
import { marketMeta } from '../market/market-meta.ts'
import { barTime, mainlandSession, tradingAxis, tradingMinute } from '../market/trading-time.ts'
import { priceDecimals } from '../securities/security-catalog.ts'
import { indexPoint, seriesWindow } from './intraday.ts'

export type Trend = 'up' | 'down' | 'random'

/** Park–Miller，独立序列保证打开图表、增减订阅不会改变后续行情。 */
export function randomSequence(seed: number) {
  return () => (seed = (seed * 48271) % 2147483647) / 2147483647
}

/** 模拟交易日只跳过周末。 */
export function previousWeekday(day: Temporal.PlainDate) {
  do day = day.subtract({ days: 1 })
  while (day.dayOfWeek > 5)
  return day
}

const labels = Object.fromEntries(
  Object.entries(marketMeta.sessions).map(([key, hours]) => [
    key,
    Array.from({ length: tradingAxis(hours).duration + 1 }, (_, i) => barTime(i, hours)),
  ]),
)

const priceRange = { index: 12000, stock: 80, etf: 6 }
const volatility = { index: 0.001, stock: 0.004, etf: 0.002 }
const auctionStart = tradingMinute(marketMeta.closing_auction)
const emptyMinutes = mainlandSession.duration - auctionStart - 1
export const etfMean = 10_000_000

/** 全市场只保存逐分钟的价格。收到分时请求后才按标的类型组装契约。 */
export class Instrument {
  readonly ref: SecurityRef | IndexMeta
  readonly kind: 'index' | SecurityRef['kind']
  readonly session: IndexMeta['session_key']
  readonly close: number
  private readonly random: () => number
  private readonly minuteAmount: number
  private readonly scale: number
  private readonly prices: number[] = []
  private manual?: { price: number; fraction: number }
  private movement: number
  price: number
  speed = 0
  rev = 0

  constructor(ref: SecurityRef | IndexMeta) {
    this.ref = ref
    this.kind = 'kind' in ref ? ref.kind : 'index'
    this.session = 'session_key' in ref ? ref.session_key : 'CN'
    this.scale = 10 ** priceDecimals(this.kind)
    let seed = 1
    for (const digit of ref.symbol) seed = (seed * 31 + digit.charCodeAt(0)) % 2147483647
    this.random = randomSequence(seed)
    this.price = this.close = this.round((0.1 + this.random()) * priceRange[this.kind])
    this.movement = this.random() * 2 - 1
    this.minuteAmount = this.kind === 'etf' ? etfMean : Math.round(100_000 * this.close)
  }

  private round(value: number) {
    return Math.max(1, Math.round(value * this.scale)) / this.scale
  }

  private get change() {
    return Math.round((this.price - this.close) * this.scale) / this.scale
  }

  get changePct() {
    return (this.change / this.close) * 100
  }

  /** 分钟内沿本分钟的随机涨跌更新现价。只在整分钟消耗随机数，换档不改变后续走势。 */
  advance(fraction: number, bias: number) {
    const start = this.prices.at(-1) ?? this.price
    const step = (this.movement + bias) * volatility[this.kind]
    const base = this.manual?.price ?? start
    const elapsed = fraction - (this.manual?.fraction ?? 0)
    this.price = this.round(base * (1 + step * elapsed))
    this.speed = (this.price / start - 1) * 100
    if (fraction < 1) return
    this.manual = undefined
    this.movement = this.random() * 2 - 1
    // 收盘撮合才补齐竞价期间的空分钟，保持 ETF 和资金的分钟序号一致。
    if (this.session === 'CN' && this.prices.length === auctionStart + 1) {
      for (let i = 0; i < emptyMinutes; i++) this.prices.push(start)
    }
    this.prices.push(this.price)
    this.rev++
  }

  /** 整分钟可修订刚结算的末点，其余时间从新价格走完本分钟剩余的部分。 */
  setPrice(value: number, fraction: number) {
    this.price = this.round(value)
    const prior = this.prices.at(fraction === 1 ? -2 : -1) ?? this.close
    this.speed = (this.price / prior - 1) * 100
    if (fraction < 1) {
      this.manual = { price: this.price, fraction }
      return
    }
    this.prices[this.prices.length - 1] = this.price
    this.rev++
  }

  quote(feed: Feed, extraAmount = 0): Quote | SecurityQuote {
    const { name, symbol } = this.ref
    const quote = { name, symbol, price: this.price, previous_close: this.close, change: this.change, change_pct: this.changePct, feed }
    if (this.kind === 'index') return quote
    const bars = Math.max(0, this.prices.length - 1)
    return {
      ...quote,
      kind: this.kind,
      amount: (bars > auctionStart ? bars - emptyMinutes : bars) * this.minuteAmount + extraAmount,
      turnover_pct: (bars / mainlandSession.duration) * 5,
    }
  }

  series(trade_date: string, amountAt: (index: number) => number | undefined, cursor?: string): Series {
    const length = this.kind === 'etf' ? Math.max(0, this.prices.length - 1) : this.prices.length
    const base = { symbol: this.ref.symbol, trade_date, ...seriesWindow(length, cursor) }
    const offset = base.replace_from ?? 0
    const times = labels[this.session]!
    const point = (i: number): IndexPricePoint => {
      const price = this.prices[i]!
      const previous = this.prices[i - 1] ?? price
      const time = times[i]!
      const bar =
        i && this.kind === 'index' && this.session === 'CN'
          ? indexPoint(time, price, previous, this.close)
          : { time, price, high: Math.max(price, previous), low: Math.min(price, previous) }
      if (!i) return bar
      const empty = this.session === 'CN' && i > auctionStart && i < mainlandSession.duration
      const amount = empty ? 0 : (amountAt(i - 1) ?? this.minuteAmount)
      return { ...bar, amount }
    }
    if (this.kind === 'etf') {
      const minutes = Array.from({ length: length - offset }, (_, i) => {
        const index = offset + i
        const { price, high, low, amount } = point(index + 1)
        return { index, price, high, low, amount: amount!, volume_lots: Math.round(amount! / (price * 100)) }
      })
      return {
        ...base,
        kind: 'etf',
        points: minutes,
        opening: this.prices.length ? point(0) : undefined,
        means: base.replace_from === null ? Array(mainlandSession.duration).fill(etfMean) : [],
        floor: etfMean,
      }
    }
    const points = Array.from({ length: length - offset }, (_, i) => point(offset + i))
    const previous_close = this.close
    if (this.session !== 'CN')
      return { ...base, kind: 'overseas', previous_close, points: points.map(({ time, price }) => ({ time, price })) }
    return { ...base, kind: this.kind === 'index' ? 'index' : 'price', previous_close, points }
  }

  /** 从昨收反向生成已收盘日 K，短查询始终是完整查询的后缀。 */
  candles(day: string, limit: number): VolumeCandle[] {
    const rows: VolumeCandle[] = []
    const random = randomSequence(Math.round(this.close * this.scale))
    let date = Temporal.PlainDate.from(day)
    let close = this.close
    while (rows.length < limit) {
      date = previousWeekday(date)
      const open = this.round(close * (0.97 + random() * 0.06))
      const high = this.round(Math.max(open, close) * (1 + random() * 0.02))
      const low = this.round(Math.min(open, close) * (1 - random() * 0.02))
      const volume_lots = Math.round(100_000 + random() * 900_000)
      rows.push({ date: date.toString(), open, high, low, close, volume_lots, amount: volume_lots * 100 * close })
      close = open
    }
    return rows.reverse()
  }
}
