import { AlertBook } from '../alerts/alert-book.ts'
import { periods } from '../alerts/breakout.ts'
import { maxClockLead } from '../alerts/alert-constants.ts'
import { subscriptionPlan, type SubscriptionPlan, type ViewDemand } from '../market/subscription-plan.ts'
import { beijingTime, clockMinute, clockSample, marketNow } from '../market/market-time.ts'
import { barTime, mainlandHours, morningOpen } from '../market/trading-time.ts'
import type { MarketView } from '../market/market-sync'
import type { AnomalyPage, PriceSeries, EtfSeries, PricePoint, VolumeCandle, SecurityQuote } from '../contract'
import { openApiStream, recordCacheLookup } from '../telemetry.ts'
import { fetchJson } from '../fetch-json.ts'
import { marketMeta } from '../market/market-meta.ts'
import { fetchSeries } from '../market/intraday.ts'

const interval = 30_000
const minimum = 5_000
const batchSize = 10
const pool = new Map<string, SecuritySeries>()
let session = ''

const emptyBook = new AlertBook([], [])
const views = new Set<ViewDemand>()
const liveSeries = new Map<string, () => void>()
let alerts: { plan: SubscriptionPlan; symbols: Set<string>; notify: () => void } | undefined
let syncPending = false
let stream: EventSource | undefined
let streamVersion = 0
let codes = ''

function selectDay(day: string) {
  if (day === session) return
  for (const entry of pool.values()) entry.stop()
  pool.clear()
  views.clear()
  alerts = undefined
  liveSeries.clear()
  stream?.close()
  stream = undefined
  codes = ''
  session = day
}

/** 取实时行情池里的共享序列。切换日期会清空整个池并断开订阅，复盘请用 subscribeChart 的 history 来源。 */
export function securitySeries(day: string, symbol: string) {
  selectDay(day)
  return currentSecuritySeries(symbol)
}

// Opening a daily chart must not switch the live quote session to a replay date.
function currentSecuritySeries(symbol: string) {
  let entry = pool.get(symbol)
  if (!entry) {
    entry = new SecuritySeries(session, symbol)
    pool.set(symbol, entry)
  }
  return entry
}

/** 读取完整日线图，复用当前行情池，不因查看复盘而切换实盘日期。 */
export function readCandles(symbol: string) {
  return currentSecuritySeries(symbol).readCandles()
}

/** 把公共报价写入指定交易日的共享视图，不触发实时报警。传入不同日期会切换行情池。 */
export function receiveSecurityQuotes(day: string, quotes: Record<string, SecurityQuote | null>) {
  selectDay(day)
  for (const quote of Object.values(quotes)) if (quote) currentSecuritySeries(quote.symbol).receive(quote)
}

/** 时段结束时为当前活跃分时安排最后一次校正，需在解除实时订阅前调用。 */
export function finishSecuritySession(day: string) {
  if (day === session) for (const entry of pool.values()) entry.finish()
}

/** 向前翻页并将随页报价写入共享行情池。返回时交易日已切换会抛错。 */
export async function fetchAnomalyPage(day: string, cursor: string) {
  const page = await fetchJson<AnomalyPage>(`/api/anomalies/${day}/history?before=${encodeURIComponent(cursor)}`)
  if (page.trade_date !== day || day !== session) throw new Error('Unexpected anomaly session')
  receiveSecurityQuotes(day, page.stock_quotes)
  return page
}

/** 给快照补入同日正式分时，排除实时报价生成的临时点。 */
export function replayStockQuotes(snapshot: MarketView) {
  return Object.fromEntries(
    Object.entries(snapshot.stocks).map(([symbol, quote]) => [
      symbol,
      { ...quote, points: session === snapshot.trade_date ? (pool.get(symbol)?.officialPoints ?? []) : [] },
    ]),
  )
}

// Reconcile once after all same-turn mounts and unmounts, including PiP page turns.
function scheduleSync() {
  if (syncPending) return
  syncPending = true
  queueMicrotask(syncSubscriptions)
}

function syncSubscriptions() {
  syncPending = false
  const { symbols, series } = subscriptionPlan(alerts?.plan.book ?? emptyBook, views)
  syncLiveSeries(series)
  syncQuoteStream(symbols.join(','))
}

function syncLiveSeries(series: Set<string>) {
  for (const [symbol, stop] of liveSeries) {
    if (series.has(symbol)) continue
    stop()
    liveSeries.delete(symbol)
  }
  for (const symbol of series) {
    if (!liveSeries.has(symbol))
      liveSeries.set(
        symbol,
        currentSecuritySeries(symbol).subscribe('live', () => {}),
      )
  }
}

function syncQuoteStream(next: string) {
  if (next === codes) return
  codes = next
  streamVersion++
  stream?.close()
  stream = undefined
  if (!codes) return
  const source = openApiStream('/api/stock-quotes/events?symbols=' + codes, 'message')
  stream = source
  source.onmessage = event => {
    if (stream !== source) return
    receiveTicks(JSON.parse(event.data))
  }
}

function receiveTicks(quotes: SecurityQuote[]) {
  const changed: string[] = []
  for (const quote of quotes) {
    if (currentSecuritySeries(quote.symbol).receive(quote, true)) changed.push(quote.symbol)
  }
  // Evaluate alerts once per batch, including ticks with an unchanged price.
  const request = alerts
  if (request && changed.some(symbol => request.symbols.has(symbol))) request.notify()
}

/** 替换当前报警订阅计划。同批报价涉及订阅标的时只通知一次，调用返回的函数解除订阅。 */
export function subscribeAlertPlan(day: string, plan: SubscriptionPlan, notify: () => void) {
  selectDay(day)
  const request = { plan, symbols: new Set(plan.symbols), notify }
  alerts = request
  scheduleSync()
  return () => {
    if (alerts === request) alerts = undefined
    scheduleSync()
  }
}

/** 登记视图需求，在微任务中统一调整共享订阅。视图退出时调用返回的函数撤销需求。 */
export function subscribeView(day: string, view: ViewDemand) {
  selectDay(day)
  views.add(view)
  scheduleSync()
  return () => {
    views.delete(view)
    scheduleSync()
  }
}

export interface SecurityView {
  symbol: string
  points: PricePoint[]
  quote?: SecurityQuote
  previousClose?: number | null
  state: 'loading' | 'ready' | 'failed'
}

type Listener = (view: SecurityView) => void

/** 订阅单个图表并立即回传当前视图。history 使用独立序列，其他来源共用行情池，卸载时需退订。 */
export function subscribeChart(
  day: string,
  source: 'rankings' | 'anomalies' | 'watchlist' | 'history',
  symbol: string,
  live: boolean,
  listener: Listener,
) {
  if (source === 'history') return new SecuritySeries(day, symbol).subscribe('review', listener)
  const stop = securitySeries(day, symbol).subscribe(live ? 'passive' : 'once', listener)
  if (!live) return stop
  const leave = subscribeView(day, { source, symbol })
  return () => {
    stop()
    leave()
  }
}

// TDX labels a minute by its end. Synthetic points never enter the cursor baseline.
function tradingMinuteEnd(stamp: string, day: string) {
  if (!stamp.startsWith(day)) return
  const clock = stamp.slice(11, 16)
  const minute = clockMinute(clock)
  if (mainlandHours.some(([start, end]) => start <= minute && minute < end)) {
    return { clock, time: beijingTime(minute + 1) }
  }
}

// One timer drains all due charts. Browsers run microtasks between individual timer callbacks.
const scheduled = new Map<SecuritySeries, number>()
let wakeup: number | undefined

function scheduleReads() {
  clearTimeout(wakeup)
  if (!scheduled.size) return
  const due = Math.min(...scheduled.values())
  wakeup = window.setTimeout(readDueCharts, Math.max(0, Math.ceil(due - performance.now())))
}

function readDueCharts() {
  const now = performance.now()
  for (const [entry, due] of scheduled) {
    if (due > now) continue
    scheduled.delete(entry)
    void entry.read()
  }
  scheduleReads()
}

type Chart = PriceSeries | EtfSeries
type Batch = {
  symbols: string[]
  previous: Record<string, Chart>
  rows: ReturnType<typeof fetchSeries>
}
const batches = new Map<string, Batch>()

function requestChart(day: string, symbol: string, review: boolean, previous?: Chart) {
  const key = review ? day + '-review' : day
  let batch = batches.get(key)
  if (!batch) {
    const symbols: string[] = []
    const baselines: Record<string, Chart> = {}
    const rows = Promise.resolve().then(() => {
      if (batches.get(key)?.symbols === symbols) batches.delete(key)
      return fetchSeries(day, symbols, { previous: baselines, review })
    })
    batch = { symbols, previous: baselines, rows }
    batches.set(key, batch)
  }
  batch.symbols.push(symbol)
  if (previous) batch.previous[symbol] = previous
  if (batch.symbols.length === batchSize) batches.delete(key)
  return batch.rows.then(rows => rows[symbol])
}

function auctionDelay(day: string) {
  const now = marketNow()
  const start = Date.parse(day + 'T' + beijingTime(marketMeta.auction[0]) + '+08:00')
  if (now < start) return 0
  return Math.max(0, Date.parse(day + 'T' + beijingTime(morningOpen) + '+08:00') - now)
}

class SecuritySeries {
  readonly day: string
  readonly symbol: string
  private daily?: { bucket: number; rows: VolumeCandle[] }
  private closedRequest?: Promise<VolumeCandle[]>
  private dailyRequest?: Promise<VolumeCandle[]>
  private chart?: PriceSeries | EtfSeries
  private points: PricePoint[] = []
  private metricsAt?: string | null
  private tick?: { version: number; quote: SecurityQuote }
  view: SecurityView
  loadingQuote = false
  private tail: PricePoint[] = []
  private listeners = new Map<Listener, boolean>()
  private pending?: Promise<void>
  private lastAttempt = -Infinity
  private next = -Infinity
  private queued?: 'refresh' | 'finish' | 'retry'

  constructor(day: string, symbol: string) {
    this.day = day
    this.symbol = symbol
    this.view = { symbol, points: [], state: 'loading' }
  }

  readCandles() {
    // Use the same 30-second boundary as the server so cache lifetimes don't stack.
    const bucket = Math.floor(marketNow() / interval)
    if (this.daily?.bucket === bucket) return Promise.resolve(this.daily.rows)
    const url = `/api/candles/${this.symbol}`
    return (this.dailyRequest ??= fetchJson<VolumeCandle[]>(url)
      .then(rows => {
        this.daily = { bucket, rows }
        return rows
      })
      .finally(() => {
        this.dailyRequest = undefined
      }))
  }

  /** 只取突破计算用的已收盘日线，可能只覆盖最长报警周期。完整日线图用 readCandles。 */
  async closedCandles() {
    // One session covers every selectable period, even after editing a rule.
    // A short response must never satisfy a full chart request.
    const rows = this.daily?.rows ?? this.dailyRequest
    if (rows) return (await rows).filter(row => row.date < this.day)
    const url = `/api/candles/${this.symbol}?limit=${Math.max(...periods)}`
    return (this.closedRequest ??= fetchJson<VolumeCandle[]>(url)
      .then(candles => candles.filter(row => row.date < this.day))
      .catch(error => {
        this.closedRequest = undefined
        throw error
      }))
  }

  get officialPoints() {
    return this.points
  }

  // Snapshot prices are display-only. Only stream ticks may advance an alert baseline.
  get liveQuote() {
    return this.tick?.version === streamVersion ? this.tick.quote : undefined
  }

  /** 先同步通知当前视图。passive 只监听，once 触发首读后仍保留监听，live 还会调度刷新。 */
  subscribe(mode: 'live' | 'once' | 'passive' | 'review', listener: Listener) {
    const active = this.active
    this.listeners.set(listener, mode === 'live')
    listener(this.view)
    if (mode !== 'passive' && !active) void this.read(mode === 'review')
    if (mode === 'live') this.schedule()
    return () => {
      this.listeners.delete(listener)
      if (mode === 'live') this.schedule()
    }
  }

  stop() {
    this.listeners.clear()
    if (scheduled.delete(this)) scheduleReads()
  }

  private get active() {
    return [...this.listeners.values()].includes(true)
  }

  finish() {
    if (!this.active) return
    // The open-session listeners detach as soon as the phase changes.
    this.refresh('finish')
  }

  private refresh(reason: 'refresh' | 'finish' = 'refresh') {
    if (this.queued !== 'finish') this.queued = reason
    this.next = performance.now()
    this.schedule()
  }

  private schedule() {
    if (this.pending || !this.queued || (this.queued !== 'finish' && !this.active)) {
      if (scheduled.delete(this)) scheduleReads()
      return
    }
    scheduled.set(this, Math.max(this.next, this.lastAttempt + minimum))
    scheduleReads()
  }

  async read(review = false) {
    const now = performance.now()
    const delay = review ? 0 : auctionDelay(this.day)
    if (delay > 0) {
      this.next = now + delay
      this.queued = 'retry'
      this.schedule()
      return this.officialPoints
    }
    const reuse = !!this.pending || now < this.next || now < this.lastAttempt + minimum
    recordCacheLookup('pendingCharts', reuse)
    if (!reuse) {
      this.queued = undefined
      this.lastAttempt = now
      this.next = Infinity
      this.pending = this.loadChart(review)
    }
    await this.pending
    return this.officialPoints
  }

  private async loadChart(review: boolean) {
    try {
      const chart = await requestChart(this.day, this.symbol, review, this.chart)
      if (chart?.kind === 'price' || chart?.kind === 'etf') this.setChart(chart)
    } catch {
      // Keep the last successful chart until the next refresh.
    } finally {
      this.pending = undefined
      // Expiry only matters on re-entry. A loaded chart waits for the next quote minute.
      if (!this.queued) {
        this.next = performance.now() + interval
        if (!this.chart) this.queued = 'retry'
      }
      this.publish(this.view.quote, this.chart ? 'ready' : 'failed')
      this.schedule()
    }
  }

  private setChart(chart: PriceSeries | EtfSeries) {
    const points =
      chart.kind === 'price'
        ? chart.points
        : chart.points.map(bar => ({
            time: barTime(bar.index + 1),
            price: bar.price,
            amount: bar.amount,
            leading_value: null,
            momentum: null,
          }))
    const last = points.at(-1)?.time ?? ''
    // A lagging mirror must not roll back the displayed session or its cursor.
    if (last < (this.points.at(-1)?.time ?? '')) return
    this.chart = chart
    this.points = points
    this.tail = this.tail.filter(point => point.time > last)
  }

  receive(quote: SecurityQuote, live = false) {
    const previous = this.view.quote
    if (quote === previous) return false
    const state = this.chart ? 'ready' : this.view.state
    const stamp = quote.feed?.as_of
    if (stamp && clockSample() && Date.parse(stamp) > marketNow() + maxClockLead) return false
    const updated = !live && (!this.metricsAt || (!!stamp && stamp >= this.metricsAt))
    if (updated) this.metricsAt = stamp
    // Display snapshots and personalized alert ticks have independent clocks.
    const previousTick = this.liveQuote?.feed?.as_of
    if (live) {
      if (previousTick && (!stamp || stamp <= previousTick)) return false
      this.tick = { version: streamVersion, quote }
    }
    const prior = previous?.feed?.as_of
    if (prior && (!stamp || stamp <= prior)) {
      if (updated && previous) this.publish({ ...previous, amount: quote.amount, turnover_pct: quote.turnover_pct }, state)
      return live
    }
    if (!updated && previous) quote = { ...quote, amount: previous.amount, turnover_pct: previous.turnover_pct }
    const minute = stamp && tradingMinuteEnd(stamp, this.day)
    if (minute && quote.price != null) {
      const { clock, time } = minute
      // Official bars can already include this minute. Compare the quote timestamps.
      const rollover = prior ? prior.slice(0, 16) !== stamp.slice(0, 16) : this.chart && clock > (this.points.at(-1)?.time ?? '')
      if (rollover && this.active) this.refresh()
      const current = this.tail.at(-1)
      if (!updated && current?.time === time && current.price === quote.price && quote.previous_close === this.view.previousClose) {
        this.view = { ...this.view, quote }
        return true
      }
      this.updateMinute(time, quote.price)
    }
    this.publish(quote, state)
    return true
  }

  private updateMinute(time: string, price: number) {
    const official = this.points.at(-1)
    if (official && time < official.time) return
    let bar = official?.time === time ? official : undefined
    if (this.tail.at(-1)?.time === time) bar = this.tail.pop()
    this.tail.push({
      time,
      price,
      leading_value: null,
      momentum: null,
      amount: null,
      opening_price: bar?.opening_price,
      high: Math.max(price, bar?.high ?? bar?.price ?? price),
      low: Math.min(price, bar?.low ?? bar?.price ?? price),
    })
  }

  private publish(quote: SecurityQuote | undefined, state: SecurityView['state']) {
    const points = this.points
    // A quote can update the price immediately, but a lone provisional point would rescale the first frame.
    const tail = points.length ? this.tail : []
    const replace = tail.length && points.at(-1)?.time === tail[0]?.time
    this.view = {
      symbol: this.symbol,
      quote,
      state,
      previousClose: quote?.previous_close ?? (this.chart?.kind === 'price' ? this.chart.previous_close : null),
      points: tail.length ? (replace ? points.slice(0, -1) : points).concat(tail) : points,
    }
    for (const listener of this.listeners.keys()) listener(this.view)
  }
}

/** 批量补齐缺失或过期的报价，结果写回共享视图。持续更新用订阅接口。 */
export async function loadQuotes(day: string, symbols: string[]) {
  const missing = symbols
    .map(symbol => securitySeries(day, symbol))
    .filter(entry => {
      const quote = entry.view.quote
      return !entry.loadingQuote && (!quote?.previous_close || !quote.feed?.as_of || marketNow() - Date.parse(quote.feed.as_of) > interval)
    })
  if (!missing.length) return
  for (const entry of missing) entry.loadingQuote = true
  try {
    const symbolsQuery = missing.map(entry => entry.symbol).join(',')
    const quotes = await fetchJson<SecurityQuote[]>('/api/stock-quotes?symbols=' + symbolsQuery)
    if (session === day) for (const quote of quotes) securitySeries(day, quote.symbol).receive(quote)
  } finally {
    for (const entry of missing) entry.loadingQuote = false
  }
}
