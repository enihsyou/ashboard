import { minAlertStep, reached, type DailyRanges } from './breakout.ts'
import { flipEvent, isRuleEventKey, ruleEvents, type StockAnomaly, type RuleEventKey } from './rule-events.ts'
import { BreakoutMonitor } from './breakout-monitor.ts'
import { anomalySpec, availableTypes, followsAnomaly, intradayAnomalyPrefix, type AlertPriority } from './anomaly-types.ts'
import type { MarketAnomalyAlertConfig } from '../config/config-transfer'
import type { MarketView } from '../market/market-sync'
import type { Anomaly, Direction, LimitWave, PricePoint, Quote, SecurityRef } from '../contract'
import { barTime, minuteOfDay, tradingMinute, morningOpen as open, morningClose, afternoonOpen as reopen } from '../charts/geometry.ts'
import { hundredMillion } from '../market/amount.ts'
import { formatMarketTime } from '../presentation.ts'
import { anomalyNotice, flipNotice, thresholdNotice, waveNotice, type Notice } from './alert-notice.ts'
import { silenceReason } from './announcement-policy.ts'
import { marketTargets } from './target-catalog.ts'
import { ruleSpecs, type AlertBook, type Rule } from './alert-book.ts'
import {
  anomalyLifetime,
  dayMs,
  epsilon,
  flipConfirmation,
  maxClockLead,
  minute,
  shanghaiOffset,
  thresholdCooldown,
  volumeLifetime,
} from './alert-constants.ts'
import { etfNotice, etfTime, surgeNotice, type EtfOverlay } from '../etf/etf.ts'
import { marketMeta } from '../market/market-meta.ts'

const clockAt = (at: number) => ((at + shanghaiOffset) % dayMs) / minute
const elapsedAt = (clock: number) => Math.round(tradingMinute(clock) * minute)
const isFresh = (at: number, now: number, lifetime: number) => Number.isFinite(at) && at - now <= maxClockLead && now - at <= lifetime
const liveFeed = ({ state }: Quote['feed']) => state === 'live' || state === 'partial'
const onBreak = (clock: number) => clock > morningClose && clock < reopen

type RangePrices = { high?: number | null; low?: number | null }
type Sample = RangePrices & { at: number; value: number }
type TimedNotice = { at: number; notice: Notice }
export type MarketAnomalyNotice = TimedNotice & {
  label: string
  symbol: string
  priority: AlertPriority
}
export type IntradayCandidate = TimedNotice & {
  eventKey: RuleEventKey
  dueAt: number
  ratio: number
  settle: () => void
}

export type Detection = {
  immediate: TimedNotice[]
  marketAnomalies: MarketAnomalyNotice[]
  candidates: IntradayCandidate[]
  anomalies: StockAnomaly[]
}

type Inputs = {
  now: number
  quotes?: Quote[]
  history?: ReadonlyMap<string, PricePoint[]>
  hidden?: readonly string[]
  daily?: ReadonlyMap<string, DailyRanges | undefined>
  alerts?: Anomaly[]
  rules?: Rule[]
  marketAnomalies?: MarketAnomalyAlertConfig
}

type State = {
  at?: number
  breakout?: BreakoutMonitor
  flip?: { side: Direction; hasFlipped: boolean; oppositeSince?: number }
  quote?: Quote
  samples: Sample[]
  active?: Direction
  last: Partial<Record<Direction, number>>
}

function pushStockAnomaly(
  anomalies: StockAnomaly[],
  { name, security }: Notice,
  at: number,
  eventKey: RuleEventKey,
  value: number,
  key: string = eventKey,
) {
  if (security?.kind !== 'stock') return
  const time = formatMarketTime(new Date(at).toISOString())
  const { label, direction } = ruleEvents[eventKey]
  anomalies.push({
    id: `${intradayAnomalyPrefix}${security.symbol}-${key}-${time}-${value}`,
    symbol: security.symbol,
    name,
    time,
    kind: 'stock',
    value: String(value),
    eventKey,
    label,
    direction,
  })
}

function priceSpeed(rule: Rule) {
  return ruleSpecs[rule.kind].editor === 'speed'
}

function rolling(rule: Rule) {
  return priceSpeed(rule) || rule.kind === 'flow'
}

type BreadthPoint = MarketView['breadth']['points'][number]
type History = PricePoint[] | MarketView['funding']['points'] | BreadthPoint[]

function measure(rule: Rule, state: State, elapsed: number, value: number, pct?: number | null, history?: History, bar?: RangePrices) {
  if (ruleSpecs[rule.kind].editor === 'price') return value
  if (ruleSpecs[rule.kind].editor === 'daily') return pct
  const { samples } = state
  samples.push({ at: elapsed, value, high: bar?.high, low: bar?.low })
  const start = Math.max(0, elapsed - rule.minutes * minute)
  while (samples[1] && samples[1].at <= start) samples.shift()
  const base = samples[0]!
  if (rule.kind === 'flow') return flowRate(rule.minutes, value, elapsed, start, base, history)
  return priceChange(rule.kind, value, elapsed, start, samples, history)
}

function flowRate(minutes: number, value: number, elapsed: number, start: number, base: Sample, history?: History) {
  // Cumulative inflow starts at zero. Prefer corrected history over a live sample.
  if (!start) return elapsed ? value / hundredMillion / (elapsed / minute) : 0
  const before = historicalValue(history, start) ?? (base.at === start ? base.value : undefined)
  if (before != null) return (value - before) / hundredMillion / minutes
}

function priceChange(kind: Rule['kind'], value: number, elapsed: number, start: number, samples: Sample[], history?: History) {
  let high = value
  let low = value
  // Bars end at their label. At the left boundary only the closing trade is in range.
  function include(at: number, price: number, range: RangePrices) {
    if (at < start) return
    high = Math.max(high, at === start ? price : (range.high ?? price))
    low = Math.min(low, at === start ? price : (range.low ?? price))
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
  return kind === 'rise' ? ((value - low) / low) * 100 : ((value - high) / high) * 100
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
  const spec = ruleSpecs[kind]
  if (spec.batch !== 'custom') return
  if (spec.editor === 'price') {
    if (spec.limits[0]!.down) return value <= threshold ? 'down' : undefined
    return value >= threshold ? 'up' : undefined
  }
  for (const { down, sign } of spec.limits) {
    if (reached(value * sign, threshold)) return down ? 'down' : 'up'
  }
}

function trigger(rule: Rule, state: State, at: number, value: number | null | undefined) {
  const direction = value == null ? undefined : thresholdDirection(rule, value)
  const hasBaseline = state.at != null || (priceSpeed(rule) && state.samples.length > 1 && state.samples[0]!.at < state.samples.at(-1)!.at)
  const hit = direction && hasBaseline && direction !== state.active && at - (state.last[direction] ?? 0) >= thresholdCooldown
  state.active = direction
  state.at = at
  if (hit) {
    state.last[direction] = at
    return direction
  }
}

/** 按时间顺序回放单条规则，生成预览曲线与命中点，不改变实时报警状态。 */
export function previewRule(
  rule: Rule,
  points: (RangePrices & { time: string; value: number; opening_price?: number | null })[],
  previousClose?: number | null,
) {
  if (rule.kind === 'anomaly') return []
  const result: { time: string; value: number; hit: boolean }[] = []
  let state: State = { samples: [], last: {} }
  const first = points[0]
  const opening = rule.kind === 'flow' ? 0 : first?.opening_price
  if (rolling(rule) && first && first.time > barTime(0) && opening != null) {
    state.samples.push({ at: 0, value: opening })
    state.at = open * minute
    result.push({ time: barTime(0), value: 0, hit: false })
  }
  for (const point of points) {
    const clock = minuteOfDay(point.time)
    if (clock < open || onBreak(clock)) continue
    const at = clock * minute
    if (!rolling(rule) && clock >= reopen && state.at != null && state.at < reopen * minute) {
      state = { samples: [], last: {} }
    }
    const pct = previousClose ? ((point.value - previousClose) / previousClose) * 100 : undefined
    const value = measure(rule, state, tradingMinute(clock) * minute, point.value, pct, undefined, point)
    const hit = trigger(rule, state, at, value) != null
    if (value != null) result.push({ time: point.time, value, hit })
  }
  return result
}

type Observation = {
  feed: Quote['feed']
  current: number
  points: History
  quote?: Quote
  name: string
  security?: SecurityRef
  total?: number
  breadth?: { up: number; down: number }
  ranges?: DailyRanges
}

function fundingObservation({ current, feed, points }: MarketView['funding']): Observation | undefined {
  if (current?.main_net == null) return
  return { feed, current: current.main_net, points, name: marketTargets[0].name }
}

function priceObservation(rule: Rule, quote?: Quote, security?: SecurityRef, history?: PricePoint[]): Observation | undefined {
  if (quote?.price == null || (security && !quote.feed.as_of)) return
  if (ruleSpecs[rule.kind].editor === 'daily' && quote.change_pct == null) return
  if (rule.kind === 'flip' && quote.previous_close == null && quote.change_pct == null) return
  return {
    feed: quote.feed,
    current: quote.price,
    points: history ?? [],
    quote,
    name: security?.name ?? rule.target.name,
    security,
  }
}

function breadthObservation(breadth: MarketView['breadth']): Observation | undefined {
  const { feed, points, up, down } = breadth
  if (up == null) return
  const total = up + (down ?? 0) + (breadth.flat ?? 0)
  return {
    feed,
    points,
    current: up,
    total,
    ...(down != null && { breadth: { up, down } }),
    name: marketTargets[1].name,
  }
}

export type Tick = Omit<Observation, 'feed'> & { at: number; elapsed: number }

function evaluateBreakout(rule: Rule, state: State, tick: Tick, anomalies: StockAnomaly[]) {
  if (!state.breakout && !tick.points.length && tick.elapsed >= minute) return
  const monitor = (state.breakout ??= new BreakoutMonitor(rule))
  state.at = tick.at
  const event = monitor.observe(tick)
  if (!event) return
  const { notice, eventKey, stockValue } = event
  if (stockValue != null) pushStockAnomaly(anomalies, notice, tick.at, eventKey, stockValue)
  if (!monitor.candidate) return { at: tick.at, notice }
}

function flipDistance({ kind }: Rule['target'], { current, breadth, quote }: Tick) {
  if (kind === 'funding') return current
  if (kind === 'breadth') return breadth && breadth.up - breadth.down
  if (quote?.previous_close != null) return current - quote.previous_close
  return quote?.change_pct
}

function evaluateFlip(rule: Rule, state: State, tick: Tick, anomalies: StockAnomaly[]): Notice | undefined {
  const { at, elapsed } = tick
  const signed = flipDistance(rule.target, tick)
  if (signed == null) return
  state.at = at
  const flip = state.flip
  const side = signed > 0 ? 'up' : 'down'
  if (Math.abs(signed) < epsilon || flip?.side === side) {
    if (flip) delete flip.oppositeSince
    return
  }
  if (!flip) {
    state.flip = { side, hasFlipped: false }
    return
  }
  if (flip.hasFlipped) {
    flip.oppositeSince ??= elapsed
    // Without a previous close, signed is already in percentage points.
    const step = minAlertStep(rule.target.kind, tick.quote?.previous_close ?? 100, tick.total)
    if (elapsed - flip.oppositeSince < flipConfirmation && !reached(Math.abs(signed), step)) return
  }
  state.flip = { side, hasFlipped: true }
  const notice = flipNotice(rule, tick, side)
  pushStockAnomaly(anomalies, notice, at, flipEvent(side), tick.current, `flip-${side}`)
  return notice
}

function evaluateThreshold(rule: Rule, state: State, tick: Tick, anomalies: StockAnomaly[]): Notice | undefined {
  const { quote, current, points, security, at, elapsed } = tick
  const spec = ruleSpecs[rule.kind]
  const value = measure(rule, state, elapsed, current, quote?.change_pct, points)
  // An index chart can arrive after the quote with the same timestamp.
  if (priceSpeed(rule) && !security && !points?.length && state.at == null && state.samples.length === 1) return
  const direction = trigger(rule, state, at, value)
  if (!direction || value == null) return
  const notice = thresholdNotice(rule, spec, value, direction, tick)
  if (isRuleEventKey(rule.kind)) {
    const reading = spec.editor === 'price' ? current : Number(value.toFixed(2))
    pushStockAnomaly(anomalies, notice, at, rule.kind, reading, `${rule.kind}-${rule.id}`)
  }
  return notice
}

function evaluateObservation(
  rule: Rule,
  state: State,
  observation: Observation,
  now: number,
  anomalies: StockAnomaly[],
): TimedNotice | undefined {
  const { feed, quote } = observation
  if (!liveFeed(feed)) return
  // Domestic index quotes lack exchange timestamps. Ignore unrelated SSE updates.
  if (quote && quote === state.quote) return
  const at = feed.as_of ? Date.parse(feed.as_of) : now
  if (!isFresh(at, now, marketMeta.quote_delay_ms) || (state.at != null && at <= state.at)) return
  const clock = clockAt(at)
  const elapsed = elapsedAt(clock)
  if (elapsed < 0 || onBreak(clock)) return

  const tick = { ...observation, at, elapsed }
  const spec = ruleSpecs[rule.kind]
  if (spec.daily) {
    const event = evaluateBreakout(rule, state, tick, anomalies)
    if (state.at != null) state.quote = quote
    return event
  }
  state.quote = quote
  const notice = rule.kind === 'flip' ? evaluateFlip(rule, state, tick, anomalies) : evaluateThreshold(rule, state, tick, anomalies)
  if (!notice) return
  const quiet = silenceReason(spec.silence, elapsed)
  if (quiet) notice.quiet = quiet
  return { at, notice }
}

function observations(book: AlertBook, snapshot: MarketView, { quotes = [], history }: Inputs) {
  const prices = new Map(quotes.map(quote => [quote.symbol, quote]))
  return function observationFor(rule: Rule) {
    const { symbol, kind } = rule.target
    switch (kind) {
      case 'stock':
      case 'etf':
        return priceObservation(rule, prices.get(symbol), book.catalog.securities.get(symbol), history?.get(symbol))
      case 'index': {
        const quote = snapshot.quotes[symbol]
        return priceObservation(rule, quote, undefined, quote?.points)
      }
      case 'funding':
        return fundingObservation(snapshot.funding)
      case 'breadth':
        return breadthObservation(snapshot.breadth)
    }
  }
}

function anomalyRoute(
  book: AlertBook,
  { hidden = [], marketAnomalies }: Inputs,
  previous: MarketView['anomalies'] | undefined,
  seen: Set<string>,
) {
  const marketTypes = marketAnomalies?.enabled && marketAnomalies.types.length ? new Set(marketAnomalies.types) : undefined
  if (!book.catalog.watched.size && !book.anomalies.size && !marketTypes) return

  return ({ symbol, label, kind, id }: Anomaly) => {
    if (kind !== 'stock' || seen.has(id)) return
    const rule = book.anomalies.get(symbol)
    const target = book.catalog.watched.get(symbol) ?? rule?.target
    const stock = target?.kind === 'stock'
    if (!stock && !marketTypes) return

    // Consume hidden and paused events as well, so a later change never replays them.
    seen.add(id)
    if (!previous || previous.items.some(old => old.id === id)) return
    if (!followsAnomaly(label, hidden)) return
    if (stock && rule?.enabled !== false && acceptsType(label, hidden, rule?.excludedTypes)) {
      return { immediate: true, target }
    }
    if (marketTypes?.has(label)) return { immediate: false, target }
  }
}

function acceptsType(label: string, hidden: readonly string[], excluded?: string[]) {
  if (!excluded?.length) return true
  // Unknown event types follow a stock only while it has at least one visible type.
  return followsAnomaly(label, excluded) && availableTypes(hidden, excluded).count > 0
}

/** 跨快照保留报警基准和去重状态。同一行情流复用实例，编辑或重新启用规则后重新建立基准。 */
export class AlertEngine {
  private date?: string
  private states = new Map<string, State>()
  private seen = new Set<string>()
  private previous?: MarketView['anomalies']
  private lastWave = new Map<LimitWave['label'], number>()
  private volumeSurges = new Set<string>()
  private volumeBars = new Map<string, number>()
  private marketCooldowns = new Map<string, number>()

  evaluateWave(wave: LimitWave, day: string, now: number): Notice | undefined {
    const { label } = wave
    const at = Date.parse(wave.at)
    if (!wave.at.startsWith(day) || at - now > maxClockLead || now - at >= anomalyLifetime) return
    if (at <= (this.lastWave.get(label) ?? 0)) return
    this.lastWave.set(label, at)
    return waveNotice(wave, at)
  }

  evaluateEtfs(analysis: EtfOverlay | undefined, date: string, now: number) {
    if (!analysis) {
      this.volumeSurges.clear()
      this.volumeBars.clear()
      return []
    }
    const notices: Notice[] = []
    const next = new Map<string, number>()
    const fresh = new Set<number>()
    for (const { target, latest } of analysis.rows) {
      const key = date + target.symbol
      const previous = this.volumeBars.get(key)
      next.set(key, Math.max(previous ?? -1, latest))
      if (latest < 0 || previous !== latest - 1) continue
      const time = etfTime(latest)
      const hit = analysis.hits.get(time)?.find(item => item.target.symbol === target.symbol)
      if (!hit || hit.episode.start !== hit.point) continue
      const age = now - Date.parse(date + 'T' + time + ':00+08:00')
      if (age < 0 || age >= volumeLifetime) continue
      fresh.add(latest)
      const grouped = analysis.surges.some(surge => surge.index <= latest && latest <= surge.end)
      notices.push({ ...etfNotice(target, hit.point), episode: key + time, quiet: grouped ? 'merged' : undefined })
    }
    for (const surge of analysis.surges) {
      const key = date + ':' + surge.index
      if (fresh.has(surge.index) && !this.volumeSurges.has(key)) notices.push(surgeNotice(date, surge))
      this.volumeSurges.add(key)
    }
    this.volumeBars = next
    return notices
  }

  evaluate(book: AlertBook, snapshot: MarketView, inputs: Inputs): Detection {
    const { now, daily, rules = book.active } = inputs
    const result: Detection = { immediate: [], marketAnomalies: [], candidates: [], anomalies: [] }
    const { trade_date: date, phase } = snapshot
    if (!date || phase !== 'open' || date !== this.date) this.resetSession(snapshot, rules)
    if (!date || phase !== 'open') return result

    this.collectAnomalies(book, snapshot, date, inputs, result)
    const observationFor = observations(book, snapshot, inputs)
    const next = new Map<string, State>()
    for (const rule of rules) {
      // Editing a threshold or re-enabling a rule starts a new baseline.
      const key = JSON.stringify(rule)
      const state: State = this.states.get(key) ?? { samples: [], last: {} }
      next.set(key, state)
      const observation = observationFor(rule)
      if (observation) {
        observation.ranges = daily?.get(rule.target.symbol)
        const event = evaluateObservation(rule, state, observation, now, result.anomalies)
        if (event) result.immediate.push(event)
      }
      if (state.breakout?.candidate) result.candidates.push(state.breakout.candidate)
    }
    this.states = next
    return result
  }

  private resetSession({ trade_date: date, phase }: MarketView, rules: Rule[]) {
    // Rolling windows, daily extremes and market anomaly cooldowns span the lunch break.
    if (date && date === this.date && phase === 'break') {
      const keep = new Set(
        rules.filter(rule => rolling(rule) || ruleSpecs[rule.kind].daily || rule.kind === 'flip').map(rule => JSON.stringify(rule)),
      )
      for (const [key, state] of this.states) {
        if (!keep.has(key)) this.states.delete(key)
        else if (state.breakout) delete state.breakout.candidate
      }
    } else {
      this.states.clear()
      this.marketCooldowns.clear()
    }
    this.date = date ?? undefined
    this.seen.clear()
    this.previous = undefined
  }

  private collectAnomalies(book: AlertBook, { anomalies, stocks }: MarketView, date: string, inputs: Inputs, result: Detection) {
    const { alerts = [], now, marketAnomalies } = inputs
    if (anomalies === this.previous && !alerts.length) return
    if (anomalies.trade_date !== date || !liveFeed(anomalies.feed)) return

    const previous = this.previous
    this.previous = anomalies
    const route = anomalyRoute(book, inputs, previous, this.seen)
    if (!route) return
    const events = previous === anomalies ? alerts : anomalies.items.concat(alerts)
    const cooldown = marketAnomalies?.cooldownMinutes
    const cooldownMs = cooldown == null ? null : cooldown * minute
    for (let i = events.length - 1; i >= 0; i--) {
      const item = events[i]!
      const match = route(item)
      if (!match) continue
      const at = Date.parse(`${date}T${item.time}+08:00`)
      if (!isFresh(at, now, anomalyLifetime)) continue
      const { symbol, label } = item
      const elapsed = elapsedAt(clockAt(at))
      const { silence, priority } = anomalySpec(label)
      const quiet = silenceReason(silence, elapsed)
      const named = match.target ? { ...item, name: match.target.name } : item
      const notice = anomalyNotice(named, stocks[symbol]?.change_pct)
      if (quiet) notice.quiet = quiet
      if (match.immediate || quiet) result.immediate.push({ at, notice })
      else if (this.acceptMarketAnomaly(item, elapsed, cooldownMs)) {
        result.marketAnomalies.push({ at, notice, label, symbol, priority })
      }
    }
  }

  private acceptMarketAnomaly({ symbol, label }: Anomaly, elapsed: number, cooldownMs: number | null) {
    const key = `${symbol}\0${label}`
    const last = this.marketCooldowns.get(key)
    if (last != null && (cooldownMs === null || elapsed - last < cooldownMs)) return false
    this.marketCooldowns.set(key, elapsed)
    return true
  }
}
