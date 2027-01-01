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
import { closingAuction, seriesWindow, tickAt } from './intraday.ts'
import { etfMean, Instrument, previousWeekday, randomSequence, type Trend } from './prices.ts'

function phaseAt(clock: number) {
  if (clock < morningOpen) return 'preopen'
  if (clock >= afternoonClose) return 'closed'
  if (clock >= morningClose && clock < afternoonOpen) return 'break'
  return 'open'
}

const stockDrift = 0.25
const bias = { up: 0.35, down: -0.35, random: 0 }
// 全市场沿用单股强度会很快变成全涨或全跌。
const breadthBias = { up: 0.05, down: -0.05, random: 0 }
const sampleSize = 500
export const activityEtf: SecurityRef = { symbol: 'sh510300', name: '沪深300ETF', kind: 'etf' }
const anomalyChance = 0.4
const volumeChance = 0.005
const hitAmount = etfMean * 5
const waveChance = 0.015

function timestamp(at: number) {
  return new Date(at + shanghaiOffset).toISOString().replace('Z', '+08:00')
}

/** 先留出自选和规则标的的位置，再从整份目录等距取样，避免只取到一个板块。 */
function stockSample(catalog: SecurityRef[], preferred: Set<string>) {
  const stocks = catalog.filter(item => item.kind === 'stock')
  if (stocks.length <= sampleSize) return stocks
  const selected = stocks.filter(item => preferred.has(item.symbol)).slice(0, sampleSize)
  const rest = stocks.filter(item => !preferred.has(item.symbol))
  const count = sampleSize - selected.length
  for (let i = 0; i < count; i++) selected.push(rest[Math.floor((i * rest.length) / count)]!)
  return selected
}

/** 一个北京时间交易日。推进和人工改价才会修改市场，任意顺序查询都不消耗行情随机数。 */
export class SimulatedMarket {
  readonly day: string
  private readonly midnight: number
  private readonly previous: string
  private readonly instruments = new Map<string, Instrument>()
  private readonly catalog: SecurityRef[]
  private readonly biases: { stock: number; etf: number; fraction: number }[] = []
  private readonly indexes: Instrument[]
  private readonly securities: Instrument[]
  private readonly stocks: Instrument[]
  private readonly volumes = new Map<number, number>()
  private readonly anomalies: Anomaly[] = []
  private readonly turnover: TurnoverPoint[] = []
  private readonly comparison: TurnoverPoint[] = []
  private readonly flows: FlowPoint[] = []
  private readonly counts: BreadthPoint[] = []
  private readonly random = randomSequence(2027)
  private readonly sentiment = randomSequence(42)
  private readonly volumeRandom = randomSequence(510300)
  private drift = 0
  private currentCounts?: BreadthPoint
  private breadthRev = 0
  private latestWave?: LimitWave
  private readonly revisions = new Map<string, number>()
  now: number

  constructor(day: string, catalog: SecurityRef[], preferred = new Set<string>()) {
    this.day = day
    this.now = this.midnight = Date.parse(day + 'T00:00:00+08:00')
    this.previous = previousWeekday(Temporal.PlainDate.from(day)).toString()
    this.indexes = marketMeta.indexes.map(ref => new Instrument(ref))
    this.catalog = catalog
    this.stocks = stockSample(catalog, preferred).map(ref => new Instrument(ref))
    this.securities = [...this.stocks, new Instrument(activityEtf)]
    for (const item of [...this.indexes, ...this.securities]) this.instruments.set(item.ref.symbol, item)
    const random = randomSequence(2026)
    while (this.comparison.length < mainlandSession.duration) appendTurnover(this.comparison, random)
  }

  /** 样本外的证券第一次被查看或订阅时才补分时，不改变已公布的涨跌家数。 */
  private instrument(symbol: string) {
    const existing = this.instruments.get(symbol)
    if (existing) return existing
    const ref = this.catalog.find(item => item.symbol === symbol)
    if (!ref) return
    const item = new Instrument(ref)
    for (const step of this.biases) item.advance(step.fraction, step[ref.kind])
    this.instruments.set(symbol, item)
    this.securities.push(item)
    return item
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
    if (Math.floor(now / 1000) !== Math.floor(this.now / 1000)) this.revisions.clear()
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
    const direction = symbol ? 0 : bias[trend]
    const selected = symbol ? this.instrument(symbol) : undefined
    for (const index of this.indexes) {
      if (tickAt(clock, index.session)) index.advance(fraction, index === selected ? bias[trend] : direction)
    }
    if (!tickAt(clock, 'CN')) return
    const stock = this.drift + (symbol ? 0 : breadthBias[trend])
    for (const security of this.securities) {
      const base = security.kind === 'stock' ? stock : direction
      security.advance(fraction, base + (security === selected ? bias[trend] : 0))
    }
    if (this.biases.at(-1)?.fraction !== 1) this.biases.pop()
    this.biases.push({ stock, etf: direction, fraction })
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
    if (this.volumeRandom() < volumeChance) this.volumes.set(this.turnover.length - 1, hitAmount)
    if (!this.stocks.length || this.random() >= anomalyChance) return
    const { symbol, name } = this.stocks[Math.floor(this.random() * this.stocks.length)]!.ref
    const preset = simulationPresets[Math.floor(this.random() * simulationPresets.length)]!
    this.anomalies.unshift({ id: `sim-${time}-${symbol}`, symbol, name, kind: 'stock', time: time + ':00', ...preset, value: null })
  }

  /** 开板潮只在发生的这一分钟有效，同一分钟重复推送由正式报警引擎去重。 */
  wave() {
    if (this.latestWave && this.now - Date.parse(this.latestWave.at) < minute) return this.latestWave
  }

  /** 改价不推进时钟。只有当前时刻恰好结算时，才同步修订价格和家数的末点。 */
  setPrice(symbol: string, price: number) {
    const item = this.instrument(symbol)
    if (!item || !Number.isFinite(price) || price <= 0) throw new RangeError('无效的模拟报价')
    const clock = (this.now - this.midnight) / minute
    const fraction = tickAt(clock, item.session) ? clock % 1 || 1 : 0
    this.revise(symbol)
    item.setPrice(price, fraction)
    if (!this.currentCounts || !this.stocks.includes(item)) return
    this.revise('breadth')
    this.updateCounts(beijingTime(Math.ceil(clock)), fraction === 1)
  }

  private revise(symbol: string) {
    this.revisions.set(symbol, (this.revisions.get(symbol) ?? 0) + 1)
  }

  private feed(symbol: string, session: IndexMeta['session_key'] = 'CN'): Feed {
    const close = marketMeta.sessions[session]!.at(-1)![1]
    const state = this.now >= this.midnight + close * minute ? 'closed' : 'live'
    // 播放和调时精确到秒，秒内毫秒留给同一标的连续改价的报价去重。
    const stamp = this.now - (this.now % 1000) + (this.revisions.get(symbol) ?? 0)
    return { state, as_of: timestamp(stamp) }
  }

  quote(symbol: string): Quote | SecurityQuote | undefined {
    const item = this.instrument(symbol)
    const extra = symbol === activityEtf.symbol ? this.volumes.size * (hitAmount - etfMean) : 0
    return item?.quote(this.feed(symbol, item.session), extra)
  }

  /** 分钟内只组装指数和涨跌统计，避免重复遍历当日异动和资金。 */
  quotePatch() {
    const feed = this.feed('breadth')
    const { movers, limits } = this.currentCounts ?? {}
    const flat = movers ? this.stocks.length - movers.up - movers.down : this.stocks.length
    const quotes: MarketState['quotes'] = {}
    for (const item of this.indexes) quotes[item.ref.symbol] = item.quote(this.feed(item.ref.symbol, item.session))
    return {
      generated_at: timestamp(this.now),
      phase: this.phase,
      quotes,
      breadth: { feed, movers, limits, flat },
    }
  }

  /** 公共快照只携带榜单和异动股票。其余报价由独立证券订阅按需提取。 */
  snapshot(held?: MarketState['rankings']): MarketState {
    const patch = this.quotePatch()
    const feed = { state: patch.breadth.feed.state, as_of: patch.generated_at }
    const charts: MarketState['charts'] = {}
    const chart = { trade_date: this.day, state: 'ready' as const, feed }
    for (const item of this.indexes) {
      const { symbol } = item.ref
      charts[symbol] = { ...chart, feed: patch.quotes[symbol]!.feed, rev: item.rev }
    }
    charts.breadth = { ...chart, feed: patch.breadth.feed, rev: this.breadthRev }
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

  /** 首次返回完整分时，续取时只组装末点和新分钟。上一交易日只提供成交额对照。 */
  series(symbol: string, day: string, cursor?: string): Series | undefined {
    function tail<T>(rows: T[]) {
      const range = seriesWindow(rows.length, cursor)
      return { symbol, trade_date: day, ...range, points: rows.slice(range.replace_from ?? 0) }
    }
    if (day === this.previous && symbol === 'turnover') return { ...tail(this.comparison), kind: 'turnover' }
    if (day !== this.day) return
    if (symbol === 'turnover') return { ...tail(this.turnover), kind: 'turnover' }
    if (symbol === 'breadth') return { ...tail(this.counts), kind: 'breadth' }
    if (symbol === 'funding') return { ...tail(this.flows), kind: 'funding' }
    return this.instrument(symbol)?.series(
      day,
      index => {
        if (symbol === activityEtf.symbol) return this.volumes.get(index)
        const current = this.flows[index]?.index_orders?.[symbol]
        if (current) return current.amount - (this.flows[index - 1]?.index_orders?.[symbol]?.amount ?? 0)
      },
      cursor,
    )
  }

  distribution() {
    return distribution(this.stocks, this.feed('breadth'))
  }

  /** 只让一只固定宽基 ETF 随机放量，分钟序号从 09:31 的 0 开始。 */
  etfs(): EtfFrame {
    const hits = Array.from(this.volumes, ([index, amount]) => ({ index, amount, minutes: 1, minimum: amount, ratio: amount / etfMean }))
    return { rows: [{ target: activityEtf, latest: this.turnover.length - 1, hits }], surges: [] }
  }

  candles(symbol: string, limit: number) {
    return this.instrument(symbol)?.candles(this.day, limit) ?? []
  }
}
