import { breakoutLabel, flipLabel, isBreadthTarget, isMarketIndicator, winningPeriod, type DailyRanges, type Period } from './breakout.ts'
import { anomalyType, intradayAnomalyPrefix } from './anomaly-types.ts'
import type { Anomaly, Direction, MarketSnapshot, Quote } from './contract'
import { minuteOfDay, tradingMinute } from './charts/geometry.ts'
import { formatMarketTime } from './presentation.ts'
import { isEtfSymbol, type WatchStock } from './stock-catalog.ts'

type BaseRule = {
  id: string
  symbol: string
  threshold: number
  minutes: number
  periods?: Period[]
  excludedTypes?: string[]
  stockName?: string
  etfName?: string
}
export type EtfRule = BaseRule & { kind: 'etf'; enabled?: never; name: string; multiplier: number }
export type Rule = EtfRule | BaseRule & {
  enabled: boolean
  kind: 'newHigh' | 'newLow' | 'flip' | 'anomaly' | 'move' | 'rise' | 'fall' | 'flow' | 'gain' | 'loss' | 'above' | 'below'
}
export const breakoutMinutes = 1
// Intraday extremes pile up right after the open. Keep them on screen without speaking.
export const quietMinutesAfterOpen = 10
// Merge waiting stock/ETF intraday breakouts with the same label when backlog hits this count.
export const intradayMergeThreshold = 5

export function normalizeRules(rules: Rule[]) {
  for (const rule of rules) {
    if (rule.kind === 'etf') delete rule.enabled
    if (breakout(rule) || rule.kind === 'flip') {
      rule.minutes = breakoutMinutes
      if (rule.kind === 'flip' || isMarketIndicator(rule.symbol)) delete rule.periods
    }
  }
  return rules
}

export type QuietReason = '开盘静默' | '幅度过小' | '合并播报'

export type Notice = {
  tag?: '回放' | '测试'
  episode?: string
  speechKey?: string
  name: string
  stockSymbol?: string
  event: string
  speech: string
  anomaly?: boolean
  quiet?: QuietReason
  direction: Direction
}

export function noticeText(notice: Notice) {
  return notice.name + '，' + notice.event
}

export function noticeSpeechKey(notice: Notice) {
  return notice.speechKey ?? notice.episode ?? notice.stockSymbol ?? notice.name
}

const minute = 60_000
const intradayInterval = 2 * minute
const open = minuteOfDay('09:30')
const morningClose = minuteOfDay('11:30')
const reopen = minuteOfDay('13:00')
const onBreak = (clock: number) => clock > morningClose && clock < reopen
// A twenty-cent move from ten yuan can arrive as 1.99999999999999%.
const reached = (value: number, threshold: number) => value >= threshold - 1e-9
const change = (value: number) => `${value >= 0 ? '上涨' : '下跌'}${Math.abs(value).toFixed(2)}%`

export const speechLimit = 20

function shortSpeech(name: string, symbol: string, event: string) {
  // Keep the event intact. Long stock names can be read as six-digit codes.
  const text = name + event
  if ([...text].length < speechLimit) return text + '！'
  if ([...text].length === speechLimit) return text
  const code = symbol.slice(2)
  return [...(code + event)].length <= speechLimit ? code + event : code + '，出现异动'
}

function mergedBreakoutSpeech(leadName: string, count: number, label: string) {
  const tail = `等${count}只${label}`
  const full = leadName + tail
  if ([...full].length < speechLimit) return full + '！'
  if ([...full].length === speechLimit) return full
  return `${count}只标的${label}！`
}

export function anomalyNotice(item: Anomaly, pct?: number | null): Notice {
  const name = item.name || item.symbol.slice(2)
  return {
    anomaly: true, name, stockSymbol: item.symbol === 'test' ? undefined : item.symbol,
    event: item.label + (pct == null ? '' : '，今日' + change(pct)),
    speech: shortSpeech(name, item.symbol, '，' + item.label), direction: item.direction,
  }
}

type RangePrices = { high?: number | null; low?: number | null }
type Sample = RangePrices & { at: number; value: number }
type ReadyBreakout = {
  rule: Rule
  observation: Observation
  at: number
  elapsed: number
  current: number
  dueAt: number
}
type State = {
  at?: number
  lastBar?: number
  extreme?: { value: number; anchor: number; reported: number; pending?: { base: number; value: number } }
  flip?: { side: Direction; reported: boolean; oppositeSince?: number }
  ready?: ReadyBreakout
  quote?: Quote
  samples: Sample[]
  active?: Direction
  last: Partial<Record<Direction, number>>
}

export function priceSpeed(rule: Rule) {
  return rule.kind === 'rise' || rule.kind === 'fall' || rule.kind === 'move'
}

export function breakout(rule: Rule) {
  return rule.kind === 'newHigh' || rule.kind === 'newLow'
}

export function needsHistory(rule: Rule) {
  return priceSpeed(rule) || breakout(rule)
}

function rolling(rule: Rule) {
  return priceSpeed(rule) || rule.kind === 'flow'
}

type BreadthPoint = MarketSnapshot['breadth']['points'][number]
type History = Quote['points'] | MarketSnapshot['funding']['points'] | BreadthPoint[]

function measure(rule: Rule, state: State, elapsed: number, value: number, pct?: number | null, history?: History, bar?: RangePrices) {
  if (rule.kind === 'above' || rule.kind === 'below') return value
  if (rule.kind === 'gain' || rule.kind === 'loss') return pct
  const { samples } = state
  samples.push({ at: elapsed, value, high: bar?.high, low: bar?.low })
  const start = Math.max(0, elapsed - rule.minutes * minute)
  while (samples[1] && samples[1].at <= start) samples.shift()
  const base = samples[0]!
  if (rule.kind === 'flow') {
    // Cumulative inflow starts at zero. Prefer corrected history over a live sample.
    if (!start) return elapsed ? value / 1e8 / (elapsed / minute) : 0
    const before = historicalValue(history, start) ?? (base.at === start ? base.value : undefined)
    if (before != null) return (value - before) / 1e8 / rule.minutes
    return
  }
  let high = value
  let low = value
  // Bars end at their label. At the left boundary only the closing trade is in range.
  function include(at: number, price: number, range: RangePrices) {
    if (at < start) return
    high = Math.max(high, at === start ? price : range.high ?? price)
    low = Math.min(low, at === start ? price : range.low ?? price)
  }
  for (const sample of samples) include(sample.at, sample.value, sample)
  for (let i = (history?.length ?? 0) - 1; i >= 0; i--) {
    const point = history![i]!
    const clock = minuteOfDay(point.time)
    if (!('price' in point) || onBreak(clock)) continue
    const at = tradingMinute(clock) * minute
    if (at < start) break
    if (at <= elapsed) include(at, point.price, point)
    if (!start && point.opening_price != null) include(0, point.opening_price, point)
  }
  const rise = (value - low) / low * 100
  const fall = (value - high) / high * 100
  if (rule.kind === 'rise') return rise
  if (rule.kind === 'fall') return fall
  return rise >= -fall ? rise : fall
}

function historicalValue(history: History | undefined, start: number) {
  const target = Math.floor(start / minute)
  const point = history?.findLast(p => {
    const clock = minuteOfDay(p.time)
    return !onBreak(clock) && tradingMinute(clock) === target
  })
  if (point && 'price' in point) return point.price
  if (point && 'main_net' in point) return point.main_net
}

function thresholdDirection({ kind, threshold }: Rule, value: number): Direction | undefined {
  switch (kind) {
    case 'above': return value >= threshold ? 'up' : undefined
    case 'below': return value <= threshold ? 'down' : undefined
    case 'gain':
    case 'rise': return reached(value, threshold) ? 'up' : undefined
    case 'loss':
    case 'fall': return reached(-value, threshold) ? 'down' : undefined
    case 'flow':
    case 'move': return reached(Math.abs(value), threshold) ? value > 0 ? 'up' : 'down' : undefined
  }
}

function trigger(rule: Rule, state: State, at: number, value: number | null | undefined) {
  const direction = value == null ? undefined : thresholdDirection(rule, value)
  const hasBaseline = state.at != null || (priceSpeed(rule) && state.samples.length > 1 && state.samples[0]!.at < state.samples.at(-1)!.at)
  const hit = direction && hasBaseline && direction !== state.active &&
    at - (state.last[direction] ?? 0) >= minute
  state.active = direction
  state.at = at
  if (hit) {
    state.last[direction] = at
    return direction
  }
}

function spokenAlert(rule: Rule, name: string, direction: Direction, isStock: boolean) {
  const up = direction === 'up'
  const speak = (event: string) => shortSpeech(name, rule.symbol, isStock ? '，' + event : event)
  switch (rule.kind) {
    case 'flow': return up ? '主力资金快速流入！' : '主力资金快速流出！'
    case 'above': return speak('突破目标位')
    case 'below': return speak('跌破目标位')
    case 'gain': return speak('涨幅达标')
    case 'loss': return speak('跌幅达标')
    default: return speak(up ? '快速拉升' : '快速下跌')
  }
}

function noticeEvent(rule: Rule, value: number, stock: boolean) {
  const { kind, minutes, threshold } = rule
  if (kind === 'flow') {
    return `近${minutes}分钟平均每分钟${value > 0 ? '增加' : '减少'}${Math.abs(value).toFixed(2)}亿元`
  }
  if (kind === 'above' || kind === 'below') {
    const crossing = kind === 'above' ? '上穿' : '下穿'
    if (rule.etfName) return `价格${crossing}${threshold}元，现价${value.toFixed(3)}元`
    return stock
      ? `股价${crossing}${threshold}元，现价${value.toFixed(2)}元`
      : `点位${crossing}${threshold}点，当前${value.toFixed(2)}点`
  }
  const period = kind === 'gain' || kind === 'loss' ? '今日' : `近${minutes}分钟`
  return `${period}${change(value)}`
}

export function previewRule(rule: Rule, points: (RangePrices & { time: string; value: number; opening_price?: number | null })[], previousClose?: number | null) {
  if (rule.kind === 'anomaly') return []
  const result: { time: string; value: number; hit: boolean }[] = []
  let state: State = { samples: [], last: {} }
  const first = points[0]
  const opening = rule.kind === 'flow' ? 0 : first?.opening_price
  if (rolling(rule) && first && first.time > '09:30' && opening != null) {
    state.samples.push({ at: 0, value: opening })
    state.at = open * minute
    result.push({ time: '09:30', value: 0, hit: false })
  }
  for (const point of points) {
    const clock = minuteOfDay(point.time)
    if (clock < open || onBreak(clock)) continue
    const at = clock * minute
    if (!rolling(rule) && clock >= reopen && state.at != null && state.at < reopen * minute) {
      state = { samples: [], last: {} }
    }
    const pct = previousClose ? (point.value - previousClose) / previousClose * 100 : undefined
    const value = measure(rule, state, tradingMinute(clock) * minute, point.value, pct, undefined, point)
    const hit = trigger(rule, state, at, value) != null
    if (value != null) result.push({ time: point.time, value, hit })
  }
  return result
}

type TimedNotice = { at: number; notice: Notice }

type Observation = {
  feed: Quote['feed']
  current: number
  points: History
  quote?: Quote
  name: string
  stockSymbol?: string
  total?: number
  breadth?: { up: number; down: number }
  ranges?: DailyRanges
}

function fundingObservation({ current, feed, points }: MarketSnapshot['funding']): Observation | undefined {
  if (current?.main_net == null) return
  return { feed, current: current.main_net, points, name: '主力净流入' }
}

function priceObservation(rule: Rule, quote?: Quote, stock?: string, history?: Quote['points']): Observation | undefined {
  if (quote?.price == null || (stock != null && !quote.feed.as_of)) return
  if ((rule.kind === 'gain' || rule.kind === 'loss') && quote.change_pct == null) return
  if (rule.kind === 'flip' && quote.previous_close == null && quote.change_pct == null) return
  return {
    feed: quote.feed, current: quote.price, points: history ?? quote.points, quote,
    name: stock ?? quote.name ?? rule.symbol, stockSymbol: stock == null ? undefined : rule.symbol,
  }
}

function breadthObservation(symbol: 'up' | 'down', breadth: MarketSnapshot['breadth']): Observation | undefined {
  const { feed, points } = breadth
  const current = breadth[symbol]
  if (current == null) return
  const total = (breadth.up ?? 0) + (breadth.down ?? 0) + (breadth.flat ?? 0)
  return { feed, points, current, total, name: symbol === 'up' ? '上涨家数' : '下跌家数' }
}

function breadthFlipObservation(breadth: MarketSnapshot['breadth']): Observation | undefined {
  const { feed, points, up, down } = breadth
  if (up == null || down == null) return
  return { feed, points, current: up - down, total: up + down + (breadth.flat ?? 0), breadth: { up, down }, name: '涨跌家数' }
}

function minAlertStep(rule: Rule, observation: Observation, base: number) {
  if (rule.symbol === 'funding') return 3e8
  if (isBreadthTarget(rule.symbol)) return (observation.total || Math.abs(base)) * 0.005
  const ratio = rule.etfName || isEtfSymbol(rule.symbol) ? 0.002
    : observation.stockSymbol ? 0.003
    : 0.001
  return Math.abs(base) * ratio
}

function buildBreakoutNotice(rule: Rule, observation: Observation, period: Period, current: number,
  deferred?: { base: number; value: number }, quiet?: QuietReason, speechOverride?: string, speechKey?: string) {
  const high = rule.kind === 'newHigh'
  const retraced = deferred ? (deferred.value - current) / (deferred.value - deferred.base) : 0
  const reversal = reached(retraced, 0.5)
  const label = reached(retraced, 2) ? (high ? '触顶反转' : '触底反弹')
    : reached(retraced, 1) ? (high ? '冲高回落' : '探低回升')
    : reversal ? (high ? '新高未稳' : '新低未稳')
    : breakoutLabel(period, high)
  const format = (value: number) => rule.symbol === 'funding' ? (value / 1e8).toFixed(2) + ' 亿'
    : rule.symbol === 'up' || rule.symbol === 'down' ? value + ' 家' : String(value)
  const latest = isMarketIndicator(rule.symbol) ? '现值' : '现价'
  const value = deferred && deferred.value !== current
    ? `${format(deferred.value)}，${latest} ${format(current)}`
    : format(current)
  // More declining stocks means weaker breadth.
  const up = high !== (rule.symbol === 'down')
  const direction = up !== reversal ? 'up' : 'down'
  const { name, stockSymbol } = observation
  const notice: Notice = {
    name, stockSymbol, direction, event: label + '，' + value,
    speech: speechOverride ?? shortSpeech(name, rule.symbol, '，' + label),
    ...(speechKey && { speechKey }),
    ...(quiet && { quiet }),
  }
  return { label, notice }
}

// Seed both directions at the fixed 10:00 baseline without generating a notice.
export function previewBreakouts(prices: number[], kind: 'newHigh' | 'newLow', stepSeconds: number) {
  const rule: Rule = { id: 'preview', symbol: 'sz000001', kind, enabled: true, minutes: 1, threshold: 0 }
  const start = 30 * minute
  const state: State = { samples: [], last: {}, at: 0, extreme: { value: prices[0]!, reported: prices[0]!, anchor: start } }
  return prices.map((current, i) => {
    const previous = state.extreme!.value
    const elapsed = start + i * stepSeconds * 1000
    const result = evaluateBreakout(rule, state, {
      name: '示例', stockSymbol: rule.symbol, current, points: [], feed: { status: 'live', scope: null, as_of: null },
    }, elapsed, elapsed)
    if (result) return { label: result.notice.quiet ?? result.label, spoken: !result.notice.quiet }
    if (state.extreme!.value !== previous) return { label: '等待', spoken: false }
  })
}

function evaluateBreakout(rule: Rule, state: State, observation: Observation, at: number, elapsed: number,
  anomalies?: Anomaly[], pace = false) {
  const { points, current, name, stockSymbol } = observation
  const high = rule.kind === 'newHigh'
  const sign = high ? 1 : -1
  const initial = state.at == null
  const selected = observation.quote && rule.periods ? rule.periods : [1] as const
  const stockAnomalies = stockSymbol && selected.includes(1) && !rule.etfName && !isEtfSymbol(stockSymbol) ? anomalies : undefined
  function record(value: number, time: number, live = false, barTime?: string) {
    const extreme = state.extreme
    if (extreme && sign * value <= sign * extreme.value) return
    if (!extreme || initial) {
      state.extreme = { value, anchor: time, reported: value }
      return
    }

    const previous = extreme.value
    extreme.value = value
    if (stockAnomalies && stockSymbol) {
      const timeLabel = barTime ?? formatMarketTime(new Date(at).toISOString())
      stockAnomalies.push({
        id: `${intradayAnomalyPrefix}${stockSymbol}-${rule.kind}-${timeLabel}-${value}`,
        symbol: stockSymbol, name, time: timeLabel, kind: 'stock', value: String(value),
        direction: high ? 'up' : 'down', label: high ? '当日新高' : '当日新低',
      })
    }
    const inInterval = time >= extreme.anchor && time - extreme.anchor < intradayInterval
    if (!live && !inInterval) return
    const period = winningPeriod(selected, high, value, previous, observation.ranges)
    if (period === 1 && inInterval) extreme.pending = { base: extreme.pending?.base ?? previous, value }
    return period
  }

  if (initial && !points.length && elapsed >= minute) return
  // A forming bar can already contain this tick. Let the live value trigger first.
  const boundary = Math.floor(elapsed / minute) * minute
  const since = state.lastBar ?? -1
  const start = initial ? 0 : points.findLastIndex(point =>
    tradingMinute(minuteOfDay(point.time)) * minute <= since) + 1
  for (let i = start; i < points.length; i++) {
    const point = points[i]!
    const time = tradingMinute(minuteOfDay(point.time)) * minute
    if (time < 0 || time > elapsed || (!initial && time >= boundary)) continue
    state.lastBar = time
    if ('price' in point) {
      const barTime = point.time.slice(0, 5) + ':00'
      if (time === 0 && point.opening_price != null) record(point.opening_price, time, false, barTime)
      record((high ? point.high : point.low) ?? point.price, time, false, barTime)
      record(point.price, time, false, barTime)
    } else if ('main_net' in point) record(point.main_net, time)
    else record(rule.symbol === 'up' ? point.up : point.down, time)
  }
  state.at = at
  const previous = state.extreme?.value
  const livePeriod = record(current, elapsed, true)
  const extreme = state.extreme
  const pending = extreme?.pending
  const period = livePeriod ?? (pending && 1)
  if (!extreme || !period) return
  // A first crossing of a longer window can supersede a recent shorter alert.
  const range = period !== 1 && observation.ranges?.[period]
  const promoted = range && previous != null && (high ? previous <= range.high : previous >= range.low)
  const interval = period === 1 ? intradayInterval : rule.minutes * minute
  if (!promoted && elapsed - extreme.anchor < interval) return

  const openQuiet = period === 1 && elapsed < quietMinutesAfterOpen * minute
  // Only a fresh breakout can bypass the step, never a late settlement of an earlier move.
  const freshAfterGap = livePeriod === 1 && elapsed - extreme.anchor >= 2 * intradayInterval
  const smallStep = period === 1 && !state.ready && !freshAfterGap
    && !reached(sign * (extreme.value - extreme.reported), minAlertStep(rule, observation, extreme.reported))
  const quiet: QuietReason | undefined = openQuiet ? '开盘静默' : smallStep ? '幅度过小' : undefined
  if (pace && period === 1 && !quiet) {
    // Hold audible intraday alerts in the waiting pool so each settles with fresh prices right before prefetch.
    extreme.pending = { base: extreme.pending?.base ?? extreme.reported, value: extreme.value }
    state.ready = { rule, observation, at, elapsed, current, dueAt: state.ready?.dueAt ?? at }
    return
  }

  if (quiet !== '幅度过小') {
    extreme.anchor = elapsed
    extreme.reported = extreme.value
  }
  delete extreme.pending
  delete state.ready
  const deferred = livePeriod ? undefined : pending
  return { at, ...buildBreakoutNotice(rule, observation, period, current, deferred, quiet) }
}

function evaluateFlip(rule: Rule, state: State, observation: Observation, at: number, elapsed: number): TimedNotice | undefined {
  const signed = rule.symbol === 'funding' || rule.symbol === 'breadth' ? observation.current
    : observation.quote?.previous_close != null ? observation.current - observation.quote.previous_close
    : observation.quote?.change_pct
  if (signed == null) return
  state.at = at
  const flip = state.flip
  const side = signed > 0 ? 'up' : 'down'
  if (Math.abs(signed) < 1e-9 || flip?.side === side) {
    if (flip) delete flip.oppositeSince
    return
  }
  if (!flip) {
    state.flip = { side, reported: false }
    return
  }
  if (flip.reported) {
    flip.oppositeSince ??= elapsed
    // Without a previous close, signed is already in percentage points.
    const step = minAlertStep(rule, observation, observation.quote?.previous_close ?? 100)
    if (elapsed - flip.oppositeSince < minute && !reached(Math.abs(signed), step)) return
  }
  state.flip = { side, reported: true }
  const label = flipLabel(rule.symbol, side)
  const { name, stockSymbol } = observation
  if (rule.symbol === 'funding') {
    return { at, notice: {
      name, direction: side, event: `${label}，${(observation.current / 1e8).toFixed(2)} 亿`,
      speech: `主力净流入${label}！`,
    } }
  }
  if (rule.symbol === 'breadth') {
    return { at, notice: {
      name, direction: side, event: `${label}，涨 ${observation.breadth!.up} 跌 ${observation.breadth!.down}`,
      speech: `${label}！`,
    } }
  }
  return { at, notice: {
    name, stockSymbol, direction: side, event: `${label}，${observation.current}`,
    speech: shortSpeech(name, rule.symbol, '，' + label),
  } }
}

function evaluateObservation(rule: Rule, state: State, observation: Observation, now: number,
  anomalies?: Anomaly[], pace = false): TimedNotice | undefined {
  const { feed, quote, current, points, stockSymbol, name } = observation
  if (feed.status !== 'live' && feed.status !== 'partial') return
  // Domestic index quotes lack exchange timestamps. Ignore unrelated SSE updates.
  if (quote && quote === state.quote) return
  const at = feed.as_of ? Date.parse(feed.as_of) : now
  if (at > now + minute || now - at > 2 * minute || (state.at != null && at <= state.at)) return
  const clock = ((at + 8 * 3600_000) % 86_400_000) / minute
  const elapsed = Math.round(tradingMinute(clock) * minute)
  if (elapsed < 0 || onBreak(clock)) return

  if (breakout(rule)) {
    const event = evaluateBreakout(rule, state, observation, at, elapsed, anomalies, pace)
    if (state.at != null) state.quote = quote
    return event
  }
  state.quote = quote
  if (rule.kind === 'flip') return evaluateFlip(rule, state, observation, at, elapsed)
  const value = measure(rule, state, elapsed, current, quote?.change_pct, points)
  // An index chart can arrive after the quote with the same timestamp.
  const stock = stockSymbol != null
  if (priceSpeed(rule) && !stock && !points?.length && state.at == null && state.samples.length === 1) return
  const direction = trigger(rule, state, at, value)
  if (!direction || value == null) return
  return { at, notice: {
    name, stockSymbol, direction, event: noticeEvent(rule, value, stock),
    speech: spokenAlert(rule, name, direction, stock),
  } }
}

export class AlertEngine {
  private date?: string
  private states = new Map<string, State>()
  private seen = new Set<string>()
  private previous?: MarketSnapshot['anomalies']

  evaluate(rules: Rule[], watchlist: WatchStock[], snapshot: MarketSnapshot, quotes: Quote[],
    history?: ReadonlyMap<string, Quote['points']>, hidden: readonly string[] = [],
    daily?: ReadonlyMap<string, DailyRanges | undefined>, intradayAnomalies?: Anomaly[],
    intradayLimit = Infinity): Notice[] {
    const { trade_date: date } = snapshot
    if (!date || snapshot.phase !== 'open' || date !== this.date) {
      this.resetSession(snapshot, rules)
    }
    if (!date || snapshot.phase !== 'open') return []

    const now = Date.parse(snapshot.generated_at)
    const names = new Map(watchlist.map(stock => [stock.symbol, stock.name]))
    const notices: TimedNotice[] = []
    for (const rule of rules) {
      if (rule.kind === 'anomaly' && rule.stockName && !names.has(rule.symbol)) names.set(rule.symbol, rule.stockName)
    }
    this.collectAnomalies(snapshot, date, now, rules, names, hidden, notices)

    for (const rule of rules) {
      const name = rule.etfName ?? rule.stockName
      if (name && !names.has(rule.symbol)) names.set(rule.symbol, name)
    }
    const prices = new Map(snapshot.indexes.map(quote => [quote.symbol, quote]))
    for (const quote of quotes) if (names.has(quote.symbol)) prices.set(quote.symbol, quote)
    const pace = Number.isFinite(intradayLimit)
    const next = new Map<string, State>()
    for (const rule of rules) {
      if (rule.kind === 'etf' || !rule.enabled || rule.kind === 'anomaly') continue
      // Editing a threshold or re-enabling a rule starts a new baseline.
      const key = JSON.stringify(rule)
      const state: State = this.states.get(key) ?? { samples: [], last: {} }
      next.set(key, state)
      const observation = rule.kind === 'flow' || rule.symbol === 'funding'
        ? fundingObservation(snapshot.funding)
        : rule.symbol === 'breadth'
        ? breadthFlipObservation(snapshot.breadth)
        : rule.symbol === 'up' || rule.symbol === 'down'
        ? breadthObservation(rule.symbol, snapshot.breadth)
        : priceObservation(rule, prices.get(rule.symbol), names.get(rule.symbol), history?.get(rule.symbol))
      if (!observation) continue
      observation.ranges = daily?.get(rule.symbol)
      const event = evaluateObservation(rule, state, observation, now, intradayAnomalies, pace)
      if (event) notices.push(event)
    }
    this.states = next
    // Higher-priority audible alerts emitted in this batch take the speaker first.
    const available = pace && notices.some(item => !item.notice.quiet) ? 0 : intradayLimit
    if (available > 0) notices.push(...this.releaseReady(available))
    return notices.sort((a, b) => a.at - b.at).map(event => event.notice)
  }

  drainIntraday(limit = 1): Notice[] {
    return this.releaseReady(limit).map(event => event.notice)
  }

  private releaseReady(limit: number): TimedNotice[] {
    if (limit <= 0) return []
    const pool: State[] = []
    for (const state of this.states.values()) {
      if (state.ready && state.extreme?.pending) pool.push(state)
    }
    if (!pool.length) return []
    const out: TimedNotice[] = []
    const commit = (state: State, speechOverride?: string, quiet?: QuietReason, atOverride?: number, speechKey?: string) => {
      const ready = state.ready!
      const extreme = state.extreme!
      const pending = extreme.pending!
      extreme.anchor = ready.elapsed
      extreme.reported = extreme.value
      delete extreme.pending
      delete state.ready
      const { notice } = buildBreakoutNotice(
        ready.rule, ready.observation, 1, ready.current, pending, quiet, speechOverride, speechKey,
      )
      out.push({ at: atOverride ?? ready.at, notice })
    }
    if (!Number.isFinite(limit)) {
      pool.sort((a, b) => a.ready!.dueAt - b.ready!.dueAt)
      for (const state of pool) commit(state)
      return out
    }
    let remaining = limit
    while (remaining > 0 && pool.length) {
      // Macro targets (indexes, funding, breadth) take precedence and are never merged into stock counts.
      const macro = pool.filter(state => !state.ready!.observation.stockSymbol)
        .sort((a, b) => a.ready!.dueAt - b.ready!.dueAt)[0]
      if (macro) {
        commit(macro)
        pool.splice(pool.indexOf(macro), 1)
        remaining--
        continue
      }
      const groups = new Map<string, { state: State; ratio: number }[]>()
      for (const state of pool) {
        const ready = state.ready!
        const extreme = state.extreme!
        const { label } = buildBreakoutNotice(ready.rule, ready.observation, 1, ready.current, extreme.pending)
        const ratio = Math.abs(extreme.value - extreme.reported) / Math.abs(extreme.reported || 1)
        const group = groups.get(label) ?? []
        group.push({ state, ratio })
        groups.set(label, group)
      }
      let surge: [string, { state: State; ratio: number }[]] | undefined
      for (const entry of groups) {
        if (entry[1].length < intradayMergeThreshold) continue
        if (!surge || entry[1].length > surge[1].length ||
            (entry[1].length === surge[1].length &&
              Math.min(...entry[1].map(item => item.state.ready!.dueAt)) <
              Math.min(...surge[1].map(item => item.state.ready!.dueAt)))) {
          surge = entry
        }
      }
      if (surge) {
        const [label, members] = surge
        members.sort((a, b) => b.ratio - a.ratio || a.state.ready!.dueAt - b.state.ready!.dueAt)
        const lead = members[0]!.state
        const batchAt = Math.max(...members.map(item => item.state.ready!.at))
        for (const item of members.slice(1)) commit(item.state, undefined, '合并播报', batchAt)
        commit(
          lead,
          mergedBreakoutSpeech(lead.ready!.observation.name, members.length, label),
          undefined,
          batchAt,
          `merged:${label}:${batchAt}`,
        )
        const settled = new Set(members.map(item => item.state))
        for (let i = pool.length - 1; i >= 0; i--) if (settled.has(pool[i]!)) pool.splice(i, 1)
        remaining--
        continue
      }
      pool.sort((a, b) => a.ready!.dueAt - b.ready!.dueAt)
      commit(pool.shift()!)
      remaining--
    }
    return out
  }

  private resetSession({ trade_date: date, phase }: MarketSnapshot, rules: Rule[]) {
    // Rolling windows and daily extremes span the lunch break.
    if (date && date === this.date && phase === 'break') {
      const keep = new Set(rules.filter(rule => rolling(rule) || breakout(rule) || rule.kind === 'flip').map(rule => JSON.stringify(rule)))
      for (const [key, state] of this.states) {
        if (!keep.has(key)) this.states.delete(key)
        else delete state.ready
      }
    } else {
      this.states.clear()
    }
    this.date = date ?? undefined
    this.seen.clear()
    this.previous = undefined
  }

  private collectAnomalies({ anomalies, stock_quotes }: MarketSnapshot, date: string, now: number,
    rules: Rule[], names: Map<string, string>, hidden: readonly string[], notices: TimedNotice[]) {
    if (anomalies === this.previous || anomalies.trade_date !== date ||
        (anomalies.feed.status !== 'live' && anomalies.feed.status !== 'partial')) return
    if (!names.size) {
      this.previous = anomalies
      return
    }
    const byStock = new Map(rules.filter(rule => rule.kind === 'anomaly').map(rule => [rule.symbol, rule]))
    const events = anomalies.alert_overflow?.length ? anomalies.items.concat(anomalies.alert_overflow) : anomalies.items
    for (let i = events.length - 1; i >= 0; i--) {
      const item = events[i]!
      if (item.kind !== 'stock' || this.seen.has(item.id)) continue
      const name = names.get(item.symbol)
      if (!name) continue
      const type = anomalyType(item.label)
      const rule = byStock.get(item.symbol)
      this.seen.add(item.id)
      if (!this.previous || this.previous.items.some(old => old.id === item.id) ||
          rule?.enabled === false || hidden.includes(type) || rule?.excludedTypes?.includes(type)) continue
      const at = Date.parse(`${date}T${item.time}+08:00`)
      if (now - at > minute) continue
      notices.push({ at, notice: anomalyNotice({ ...item, name }, stock_quotes[item.symbol]?.change_pct) })
    }
    this.previous = anomalies
  }
}
