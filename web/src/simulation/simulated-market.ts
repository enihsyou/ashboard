import type {
  Anomaly,
  BreadthPoint,
  EtfFrame,
  Feed,
  FlowPoint,
  IndexMeta,
  LimitWave,
  MarketState,
  Quote,
  SecurityQuote,
  SecurityRef,
  Series,
  TurnoverPoint,
} from '../contract'
import { minute, shanghaiOffset } from '../alerts/alert-constants.ts'
import { simulationPresets } from '../alerts/anomaly-types.ts'
import { marketMeta } from '../market/market-meta.ts'
import { beijingTime } from '../market/market-time.ts'
import { afternoonClose, afternoonOpen, mainlandSession, morningClose, morningOpen } from '../market/trading-time.ts'
import { appendTurnover, breadth, distribution, nextFlow, rankings } from './indicators.ts'
import { closingAuction, tickAt } from './intraday.ts'
import { etfMean, Instrument, previousWeekday, randomSequence, type Trend } from './prices.ts'

function phaseAt(clock: number) {
  if (clock < morningOpen) return 'preopen'
  if (clock >= afternoonClose) return 'closed'
  if (clock >= morningClose && clock < afternoonOpen) return 'break'
  return 'open'
}

const stockDrift = 0.25
const bias = { up: 0.35, down: -0.35, random: 0 }
// 全市场方向作用于几千只股票，沿用单股强度会很快变成全涨或全跌。
const breadthBias = { up: 0.05, down: -0.05, random: 0 }
const anomalyChance = 0.4
const volumeChance = 0.02
const hitAmount = etfMean * 5
const waveChance = 0.015

/** 一个北京时间交易日。推进和人工改价才会修改市场，任意顺序查询都不消耗行情随机数。 */
export class SimulatedMarket {
  readonly day: string
  private readonly midnight: number
  private readonly previous: string
  private readonly instruments = new Map<string, Instrument>()
  private readonly indexes: Instrument[]
  private readonly securities: Instrument[]
  private readonly stocks: Instrument[]
  private readonly etf?: SecurityRef
  private readonly volumes = new Map<number, number>()
  private readonly anomalies: Anomaly[] = []
  private readonly turnover: TurnoverPoint[] = []
  private readonly comparison: TurnoverPoint[] = []
  private readonly flows: FlowPoint[] = []
  private readonly counts: BreadthPoint[] = []
  private readonly random = randomSequence(2027)
  private readonly sentiment = randomSequence(42)
  private drift = 0
  private currentCounts?: BreadthPoint
  private breadthRev = 0
  private latestWave?: LimitWave
  now: number

  constructor(day: string, catalog: SecurityRef[]) {
    this.day = day
    this.now = this.midnight = Date.parse(day + 'T00:00:00+08:00')
    this.previous = previousWeekday(Temporal.PlainDate.from(day)).toString()
    this.indexes = marketMeta.indexes.map(ref => new Instrument(ref))
    this.securities = catalog.map(ref => new Instrument(ref))
    this.stocks = this.securities.filter(item => item.kind === 'stock')
    this.etf = catalog.find(item => item.symbol === 'sh510300') ?? catalog.find(item => item.kind === 'etf')
    for (const item of [...this.indexes, ...this.securities]) this.instruments.set(item.ref.symbol, item)
    const random = randomSequence(2026)
    while (this.comparison.length < mainlandSession.duration) appendTurnover(this.comparison, random)
  }

  /** 逐分钟推进到 Unix 毫秒时间戳；未指定标的时对全市场施加趋势。 */
  advanceTo(now: number, symbol: string | undefined, trend: Trend) {
    if (now < this.now) throw new RangeError('模拟行情只能向前推进')
    const until = (now - this.midnight) / minute
    for (let clock = Math.floor((this.now - this.midnight) / minute) + 1; clock <= until; clock++) {
      if (clock === afternoonClose) this.fillAuction()
      this.updatePrices(clock, symbol, trend)
      if (clock === morningOpen || !tickAt(clock, 'CN')) continue
      appendTurnover(this.turnover, this.random)
      this.flows.push(nextFlow(this.flows.at(-1), this.turnover.at(-1)!, clock * 60, this.random))
      this.events(beijingTime(clock))
    }
    this.now = now
  }

  get inClosingAuction() {
    return closingAuction((this.now - this.midnight) / minute)
  }

  get lastContinuousTick() {
    return this.now === this.midnight + marketMeta.closing_auction * minute
  }

  get phase(): MarketState['phase'] {
    return phaseAt((this.now - this.midnight) / minute)
  }

  private fillAuction() {
    for (let clock = marketMeta.closing_auction + 1; clock < afternoonClose; clock++) {
      const time = beijingTime(clock)
      const last = this.turnover.at(-1)!
      this.turnover.push({ time, total: last.total, minute: 0, minute_change: -last.minute })
      this.flows.push({ ...this.flows.at(-1)!, time })
      this.counts.push({ ...this.currentCounts!, time })
    }
  }

  /** 报价在两个整分钟之间变化，不改写开盘点和已经完成的分钟线。 */
  sampleQuotes(symbol: string | undefined, trend: Trend) {
    if (this.now % minute) this.updatePrices((this.now - this.midnight) / minute, symbol, trend)
  }

  private updatePrices(clock: number, symbol: string | undefined, trend: Trend) {
    const fraction = clock % 1 || 1
    const advance = (item: Instrument) => {
      const direction = !symbol || item.ref.symbol === symbol ? bias[trend] : 0
      if (item.kind !== 'stock') return item.advance(fraction, direction)
      item.advance(fraction, this.drift + (symbol ? direction : breadthBias[trend]))
    }
    for (const index of this.indexes) if (tickAt(clock, index.session)) advance(index)
    if (!tickAt(clock, 'CN')) return
    for (const security of this.securities) advance(security)
    // 数千只股票各自独立涨跌会互相抵消。下一分钟共用一个小偏向，家数仍逐只统计。
    if (fraction === 1) this.drift = (this.sentiment() * 2 - 1) * stockDrift
    this.updateCounts(beijingTime(Math.ceil(clock)), Number.isInteger(clock))
  }

  private updateCounts(time: string, record = true) {
    this.currentCounts = breadth(this.stocks, time)
    if (!record) return
    if (this.counts.at(-1)?.time === time) this.counts.pop()
    this.counts.push(this.currentCounts)
    this.breadthRev++
  }

  private events(time: string) {
    if (this.random() < waveChance)
      this.latestWave = {
        at: this.day + 'T' + time + ':00+08:00',
        label: this.random() < 0.5 ? '炸板潮' : '翘板潮',
        count: 5 + Math.floor(this.random() * 10),
      }
    if (this.etf && this.random() < volumeChance) this.volumes.set(this.turnover.length - 1, hitAmount)
    if (!this.stocks.length || this.random() >= anomalyChance) return
    const { symbol, name } = this.stocks[Math.floor(this.random() * this.stocks.length)]!.ref
    const preset = simulationPresets[Math.floor(this.random() * simulationPresets.length)]!
    this.anomalies.unshift({ id: `sim-${time}-${symbol}`, symbol, name, kind: 'stock', time: time + ':00', ...preset, value: null })
  }

  /** 开板潮只在发生的这一分钟有效，同一分钟重复推送由正式报警引擎去重。 */
  wave() {
    if (this.latestWave && this.now - Date.parse(this.latestWave.at) < minute) return this.latestWave
  }

  /** 修订当前报价和末点，不额外增加交易分钟。 */
  setPrice(symbol: string, price: number) {
    const item = this.instruments.get(symbol)
    if (!item || !Number.isFinite(price) || price <= 0) throw new RangeError('无效的模拟报价')
    item.setPrice(price)
    const latest = this.counts.at(-1)
    if (item.kind === 'stock' && latest) this.updateCounts(latest.time)
  }

  private feed(session: IndexMeta['session_key'] = 'CN'): Feed {
    const close = marketMeta.sessions[session]!.at(-1)![1]
    const state = this.now >= this.midnight + close * minute ? 'closed' : 'live'
    const as_of = new Date(this.now + shanghaiOffset).toISOString().replace('Z', '+08:00')
    return { state, as_of }
  }

  quote(symbol: string): Quote | SecurityQuote | undefined {
    const item = this.instruments.get(symbol)
    const extra = symbol === this.etf?.symbol ? this.volumes.size * (hitAmount - etfMean) : 0
    return item?.quote(this.feed(item.session), extra)
  }

  /** 分钟内只组装指数和涨跌统计，避免重复遍历当日异动和资金。 */
  quotePatch() {
    const feed = this.feed()
    const { movers, limits } = this.currentCounts ?? {}
    const flat = movers ? this.stocks.length - movers.up - movers.down : this.stocks.length
    const quotes: MarketState['quotes'] = {}
    for (const item of this.indexes) quotes[item.ref.symbol] = item.quote(this.feed(item.session))
    return {
      generated_at: feed.as_of!,
      phase: this.phase,
      quotes,
      breadth: { feed, movers, limits, flat },
    }
  }

  /** 公共快照只携带榜单和异动股票。其余报价由独立证券订阅按需提取。 */
  snapshot(held?: MarketState['rankings']): MarketState {
    const patch = this.quotePatch()
    const feed = patch.breadth.feed
    const charts: MarketState['charts'] = {}
    const chart = { trade_date: this.day, state: 'ready' as const, feed }
    for (const item of this.indexes) {
      const { symbol } = item.ref
      charts[symbol] = { ...chart, feed: patch.quotes[symbol]!.feed, rev: item.rev }
    }
    charts.breadth = { ...chart, rev: this.breadthRev }
    charts.turnover = { ...chart, rev: this.turnover.length }
    charts.funding = { ...chart, rev: this.flows.length }
    const stocks: Record<string, SecurityQuote> = {}
    const { rising, falling } = held ?? rankings(this.stocks)
    for (const { symbol } of [...rising, ...falling, ...this.anomalies]) {
      const quote = this.quote(symbol)
      if (quote && 'kind' in quote) stocks[symbol] = quote
    }
    const current = this.flows.at(-1)
    const index_funding: MarketState['index_funding'] = {}
    for (const [symbol, orders] of Object.entries(current?.index_orders ?? {})) {
      const net = orders.inflow - orders.outflow
      index_funding[symbol] = { main_net: net, main_buy_net: net * 0.7 }
    }
    return {
      ...patch,
      source: 'simulation',
      trade_date: this.day,
      previous_trade_date: this.previous,
      charts,
      stocks,
      index_funding,
      funding: { feed, current: current?.market ?? null },
      rankings: { feed, rising, falling, rising_state: 'ready', falling_state: 'ready' },
      anomalies: { feed, trade_date: this.day, items: [...this.anomalies], history_cursor: null },
    }
  }

  /** 返回本交易日的完整分时，上一交易日只提供成交额对照。 */
  series(symbol: string, day: string): Series | undefined {
    const base = { symbol, trade_date: day, cursor: null, replace_from: null }
    if (day === this.previous && symbol === 'turnover') return { ...base, kind: 'turnover', points: [...this.comparison] }
    if (day !== this.day) return
    if (symbol === 'turnover') return { ...base, kind: 'turnover', points: [...this.turnover] }
    if (symbol === 'breadth') return { ...base, kind: 'breadth', points: [...this.counts] }
    if (symbol === 'funding') return { ...base, kind: 'funding', points: [...this.flows] }
    return this.instruments.get(symbol)?.series(day, index => {
      if (symbol === this.etf?.symbol) return this.volumes.get(index)
      const current = this.flows[index]?.index_orders?.[symbol]
      if (current) return current.amount - (this.flows[index - 1]?.index_orders?.[symbol]?.amount ?? 0)
    })
  }

  distribution() {
    return distribution(this.stocks, this.feed())
  }

  /** 只让一只固定宽基 ETF 随机放量，分钟序号从 09:31 的 0 开始。 */
  etfs(): EtfFrame {
    if (!this.etf) return { rows: [], surges: [] }
    const hits = Array.from(this.volumes, ([index, amount]) => ({ index, amount, minutes: 1, minimum: amount, ratio: amount / etfMean }))
    return { rows: [{ target: this.etf, latest: this.turnover.length - 1, hits }], surges: [] }
  }

  candles(symbol: string, limit: number) {
    return this.instruments.get(symbol)?.candles(this.day, limit) ?? []
  }
}
