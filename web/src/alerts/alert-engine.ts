import { breakoutLabel, flipLabel, winningPeriod, type DailyRanges, type Period } from './breakout.ts'
import { anomalySpec, availableTypes, followsAnomaly, intradayAnomalyPrefix, type AlertPriority } from './anomaly-types.ts'
import type { MarketAnomalyAlertConfig } from '../config/config-transfer'
import type { MarketView } from '../market/market-sync'
import type { Anomaly, Direction, LimitWave, PricePoint, Quote, SecurityRef } from '../contract'
import { barTime, minuteOfDay, tradingMinute, morningOpen as open, morningClose, afternoonOpen as reopen } from '../charts/geometry.ts'
import { formatMarketTime } from '../presentation.ts'
import { anomalyNotice, shortSpeech, thresholdNotice, type Notice } from './alert-notice.ts'
import { silenceReason } from './announcement-policy.ts'
import { marketTargets } from './target-catalog.ts'
import { ruleSpecs, type AlertBook, type Rule } from './alert-book.ts'
import {
  anomalyLifetime, breakoutMinutes, dayMs, epsilon, flipConfirmation, hundredMillion, intradayInterval,
  maxClockLead, minimumStep, minute, retracement, shanghaiOffset,
  thresholdCooldown, volumeLifetime, waiveMinimumAfter,
} from './alert-constants.ts'
import { etfNotice, etfTime, surgeNotice, type EtfOverlay } from '../etf/etf.ts'
import { marketMeta } from '../market/market-meta.ts'

const clockAt = (at: number) => ((at + shanghaiOffset) % dayMs) / minute
const elapsedAt = (clock: number) => Math.round(tradingMinute(clock) * minute)
const onBreak = (clock: number) => clock > morningClose && clock < reopen
// A twenty-cent move from ten yuan can arrive as 1.99999999999999%.
const reached = (value: number, threshold: number) => value >= threshold - epsilon

type RangePrices = { high?: number | null; low?: number | null }
type Sample = RangePrices & { at: number; value: number }
type TimedNotice = { at: number; notice: Notice }
export type MarketAnomalyNotice = TimedNotice & {
  label: string
  symbol: string
  priority: AlertPriority
}
export type IntradayCandidate = TimedNotice & {
  label: string
  dueAt: number
  ratio: number
  settle: () => void
}

export type Detection = {
  immediate: TimedNotice[]
  marketAnomalies: MarketAnomalyNotice[]
  candidates: IntradayCandidate[]
  anomalies: Anomaly[]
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
  lastBar?: number
  extreme?: { value: number; anchor: number; baseline: number; pending?: { base: number; value: number; elapsed: number } }
  flip?: { side: Direction; hasFlipped: boolean; oppositeSince?: number }
  candidate?: IntradayCandidate
  quote?: Quote
  samples: Sample[]
  active?: Direction
  last: Partial<Record<Direction, number>>
}

function pushStockAnomaly(anomalies: Anomaly[] | undefined, security: SecurityRef | undefined, name: string,
  key: string, at: number, direction: Direction, label: string, value: number) {
  if (!anomalies || security?.kind !== 'stock') return
  const time = formatMarketTime(new Date(at).toISOString())
  anomalies.push({
    id: `${intradayAnomalyPrefix}${security.symbol}-${key}-${time}-${value}`,
    symbol: security.symbol, name, time, kind: 'stock', value: String(value), direction, label,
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
  if (rule.kind === 'flow') {
    // Cumulative inflow starts at zero. Prefer corrected history over a live sample.
    if (!start) return elapsed ? value / hundredMillion / (elapsed / minute) : 0
    const before = historicalValue(history, start) ?? (base.at === start ? base.value : undefined)
    if (before != null) return (value - before) / hundredMillion / rule.minutes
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
  return rule.kind === 'rise' ? (value - low) / low * 100 : (value - high) / high * 100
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
  for (const { down, sign } of spec.limits) {
    const hit = spec.editor === 'price' ? (down ? value <= threshold : value >= threshold)
      : reached(value * sign, threshold)
    if (hit) return down ? 'down' : 'up'
  }
}

function trigger(rule: Rule, state: State, at: number, value: number | null | undefined) {
  const direction = value == null ? undefined : thresholdDirection(rule, value)
  const hasBaseline = state.at != null || (priceSpeed(rule) && state.samples.length > 1 && state.samples[0]!.at < state.samples.at(-1)!.at)
  const hit = direction && hasBaseline && direction !== state.active &&
    at - (state.last[direction] ?? 0) >= thresholdCooldown
  state.active = direction
  state.at = at
  if (hit) {
    state.last[direction] = at
    return direction
  }
}

export function previewRule(rule: Rule, points: (RangePrices & { time: string; value: number; opening_price?: number | null })[], previousClose?: number | null) {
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
    const pct = previousClose ? (point.value - previousClose) / previousClose * 100 : undefined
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
    feed: quote.feed, current: quote.price, points: history ?? [], quote,
    name: security?.name ?? rule.target.name, security,
  }
}

function breadthObservation(breadth: MarketView['breadth']): Observation | undefined {
  const { feed, points, up, down } = breadth
  if (up == null) return
  const total = up + (down ?? 0) + (breadth.flat ?? 0)
  return {
    feed, points, current: up, total,
    ...(down != null && { breadth: { up, down } }),
    name: marketTargets[1].name,
  }
}

function minAlertStep(rule: Rule, observation: Observation, base: number) {
  const { kind } = rule.target
  if (kind === 'funding') return minimumStep.funding
  if (kind === 'breadth') return (observation.total || Math.abs(base)) * minimumStep.breadth
  return Math.abs(base) * minimumStep[kind]
}

function buildBreakoutNotice(rule: Rule, observation: Observation, period: Period, current: number,
  deferred?: { base: number; value: number }, quiet?: Notice['quiet']) {
  const high = rule.kind === 'newHigh'
  const retraced = deferred ? (deferred.value - current) / (deferred.value - deferred.base) : 0
  const reversal = reached(retraced, retracement.unstable)
  const label = reached(retraced, retracement.reversed) ? (high ? '触顶反转' : '触底反弹')
    : reached(retraced, retracement.returned) ? (high ? '冲高回落' : '探低回升')
    : reversal ? (high ? '日内高点' : '日内低点')
    : breakoutLabel(period, high)
  const breadth = rule.target.symbol === 'breadth'
  const format = (value: number) => rule.target.symbol === 'funding' ? (value / hundredMillion).toFixed(2) + ' 亿'
    : breadth ? value + ' 家' : String(value)
  const latest = observation.quote || observation.security ? '现价' : '现值'
  const value = deferred && deferred.value !== current
    ? `${format(deferred.value)}，${latest} ${format(current)}`
    : format(current)
  const direction = high !== reversal ? 'up' : 'down'
  const { name, security } = observation
  const eventLabel = breadth ? '上涨' + label : label
  const notice: Notice = {
    priority: period === 1 ? 5 : 1,
    name, security, direction, event: eventLabel + '，' + value,
    speech: shortSpeech(breadth ? '上涨家数' : name, rule.target.symbol, '，' + label),
    ...(quiet && { quiet }),
  }
  return { label, notice }
}

// Seed both directions at the fixed 10:00 baseline without generating a notice.
export function previewBreakouts(prices: number[], kind: 'newHigh' | 'newLow', stepSeconds: number) {
  const target: SecurityRef = { symbol: 'sz000001', name: '示例', kind: 'stock' }
  const rule: Rule = { id: 'preview', target, kind, enabled: true, minutes: breakoutMinutes, threshold: 0 }
  const start = 30 * minute
  const state: State = { samples: [], last: {}, at: 0, extreme: { value: prices[0]!, baseline: prices[0]!, anchor: start } }
  return prices.map((current, i) => {
    const previous = state.extreme!.value
    const elapsed = start + i * stepSeconds * 1000
    const result = evaluateBreakout(rule, state, {
      name: target.name, security: target, current, points: [], feed: { state: 'live', scope: null, as_of: null },
    }, elapsed, elapsed)
    if (state.candidate) {
      const { label, settle } = state.candidate
      settle()
      return { label, spoken: true }
    }
    if (result) return { label: result.notice.quiet ?? result.label, spoken: !result.notice.quiet }
    if (state.extreme!.value !== previous) return { label: '等待', spoken: false }
  })
}

function detectBreakout(rule: Rule, state: State, observation: Observation, at: number, elapsed: number) {
  const { points, current } = observation
  const high = rule.kind === 'newHigh'
  const sign = high ? 1 : -1
  const initial = state.at == null
  const selected = observation.quote && rule.periods ? rule.periods : [1] as const
  function record(value: number, time: number, live = false) {
    const extreme = state.extreme
    if (extreme && sign * value <= sign * extreme.value) return
    if (!extreme || initial) {
      state.extreme = { value, anchor: time, baseline: value }
      return
    }

    const previous = extreme.value
    extreme.value = value
    const inInterval = time >= extreme.anchor && time - extreme.anchor < intradayInterval
    if (!live && !inInterval) return
    const period = winningPeriod(selected, high, value, previous, observation.ranges)
    if (period === 1 && inInterval) extreme.pending = { base: extreme.pending?.base ?? previous, value, elapsed: time }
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
      if (time === 0 && point.opening_price != null) record(point.opening_price, time)
      record((high ? point.high : point.low) ?? point.price, time)
      record(point.price, time)
    } else if ('main_net' in point) record(point.main_net, time)
    else record(point.up, time)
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

  // Settlement can fall outside the silence window of the original breakout.
  const occurred = livePeriod ? elapsed : pending!.elapsed
  const freshAfterGap = livePeriod === 1 && elapsed - extreme.anchor >= waiveMinimumAfter
  const smallStep = period === 1 && !state.candidate && !freshAfterGap
    && !reached(sign * (extreme.value - extreme.baseline), minAlertStep(rule, observation, extreme.baseline))
  return { period, extreme, occurred, smallStep, fresh: !!livePeriod }
}

function evaluateBreakout(rule: Rule, state: State, observation: Observation, at: number, elapsed: number,
  anomalies?: Anomaly[]) {
  const hit = detectBreakout(rule, state, observation, at, elapsed)
  if (!hit) return

  const { period, extreme, occurred, smallStep, fresh } = hit
  const silence = silenceReason(ruleSpecs[rule.kind].silence, occurred, period)
  const quiet = silence ?? (smallStep ? '幅度过小' : undefined)
  const queue = period === 1 && !quiet
  const revising = queue && state.candidate
  if (queue) {
    extreme.pending = { base: extreme.pending?.base ?? extreme.baseline, value: extreme.value, elapsed: occurred }
  }
  const deferred = queue || !fresh ? extreme.pending : undefined
  const built = buildBreakoutNotice(rule, observation, period, observation.current, deferred, quiet)
  if (!smallStep && !revising) {
    const reversal = built.notice.direction !== (rule.kind === 'newHigh' ? 'up' : 'down')
    pushStockAnomaly(anomalies, observation.security, observation.name, `${rule.kind}-${built.label}`, at,
      built.notice.direction, built.label, reversal ? observation.current : extreme.value)
  }

  function settleBreakout() {
    if (silence || !smallStep) {
      extreme.anchor = elapsed
      extreme.baseline = extreme.value
    }
    delete extreme.pending
    delete state.candidate
  }

  if (!queue) {
    settleBreakout()
    return { at, ...built }
  }
  const candidate: IntradayCandidate = {
    ...built,
    at, dueAt: state.candidate?.dueAt ?? at,
    ratio: Math.abs(extreme.value - extreme.baseline) / Math.abs(extreme.baseline || 1),
    settle() {
      if (state.candidate === candidate) settleBreakout()
    },
  }
  state.candidate = candidate
}

function evaluateFlip(rule: Rule, state: State, observation: Observation, at: number, elapsed: number,
  anomalies?: Anomaly[]): Notice | undefined {
  const signed = rule.target.symbol === 'funding' ? observation.current
    : rule.target.symbol === 'breadth'
      ? (observation.breadth ? observation.breadth.up - observation.breadth.down : undefined)
    : observation.quote?.previous_close != null ? observation.current - observation.quote.previous_close
    : observation.quote?.change_pct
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
    const step = minAlertStep(rule, observation, observation.quote?.previous_close ?? 100)
    if (elapsed - flip.oppositeSince < flipConfirmation && !reached(Math.abs(signed), step)) return
  }
  state.flip = { side, hasFlipped: true }
  const label = flipLabel(rule.target.symbol, side)
  const { name, security } = observation
  if (rule.target.symbol === 'funding') {
    return {
      priority: 0, name, direction: side, event: `${label}，${(observation.current / hundredMillion).toFixed(2)} 亿`,
      speech: `主力净流入${label}！`,
    }
  }
  if (rule.target.symbol === 'breadth') {
    return {
      priority: 0, name, direction: side, event: `${label}，涨 ${observation.breadth!.up} 跌 ${observation.breadth!.down}`,
      speech: `${label}！`,
    }
  }
  pushStockAnomaly(anomalies, security, name, `${rule.kind}-${side}`, at, side, label, observation.current)
  return {
    priority: 0, name, security, direction: side, event: `${label}，${observation.current}`,
    speech: shortSpeech(name, rule.target.symbol, '，' + label),
  }
}

function evaluateThreshold(rule: Rule, state: State, observation: Observation, at: number, elapsed: number,
  anomalies?: Anomaly[]): Notice | undefined {
  const { quote, current, points, security } = observation
  const spec = ruleSpecs[rule.kind]
  const value = measure(rule, state, elapsed, current, quote?.change_pct, points)
  // An index chart can arrive after the quote with the same timestamp.
  if (priceSpeed(rule) && !security && !points?.length && state.at == null && state.samples.length === 1) return
  const direction = trigger(rule, state, at, value)
  if (!direction || value == null) return
  const notice = thresholdNotice(rule, spec, value, direction, observation)
  if ('speech' in spec) {
    pushStockAnomaly(anomalies, security, observation.name, `${rule.kind}-${rule.id}`, at, direction,
      spec.speech, spec.editor === 'price' ? current : Number(value.toFixed(2)))
  }
  return notice
}

function evaluateObservation(rule: Rule, state: State, observation: Observation, now: number,
  anomalies?: Anomaly[]): TimedNotice | undefined {
  const { feed, quote } = observation
  if (feed.state !== 'live' && feed.state !== 'partial') return
  // Domestic index quotes lack exchange timestamps. Ignore unrelated SSE updates.
  if (quote && quote === state.quote) return
  const at = feed.as_of ? Date.parse(feed.as_of) : now
  if (at > now + maxClockLead || now - at > marketMeta.quote_delay_ms || (state.at != null && at <= state.at)) return
  const clock = clockAt(at)
  const elapsed = elapsedAt(clock)
  if (elapsed < 0 || onBreak(clock)) return

  const spec = ruleSpecs[rule.kind]
  if (spec.daily) {
    const event = evaluateBreakout(rule, state, observation, at, elapsed, anomalies)
    if (state.at != null) state.quote = quote
    return event
  }
  state.quote = quote
  const notice = rule.kind === 'flip'
    ? evaluateFlip(rule, state, observation, at, elapsed, anomalies)
    : evaluateThreshold(rule, state, observation, at, elapsed, anomalies)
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
      case 'funding': return fundingObservation(snapshot.funding)
      case 'breadth': return breadthObservation(snapshot.breadth)
    }
  }
}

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
    const { label, count } = wave
    const at = Date.parse(wave.at)
    if (!wave.at.startsWith(day) || at - now > maxClockLead || now - at >= anomalyLifetime) return
    if (at <= (this.lastWave.get(label) ?? 0)) return
    this.lastWave.set(label, at)
    const upper = label === '炸板潮'
    const event = `近1分钟${count}只股票打开${upper ? '涨停' : '跌停'}`
    return {
      name: label, event, speech: label + '，' + event + '！', direction: upper ? 'down' : 'up',
      priority: 0, speechKey: label + ':' + at,
    }
  }

  evaluateEtfs(analysis: EtfOverlay | undefined, date: string, now: number) {
    const notices: Notice[] = []
    const next = new Map<string, number>()
    const fresh = new Set<number>()
    for (const { target, latest } of analysis?.rows ?? []) {
      const key = date + target.symbol
      const previous = this.volumeBars.get(key)
      next.set(key, Math.max(previous ?? -1, latest))
      if (latest < 0 || previous !== latest - 1) continue
      const time = etfTime(latest)
      const hit = analysis?.hits.get(time)?.find(item => item.target.symbol === target.symbol)
      if (!hit || hit.episode.start !== hit.point) continue
      const age = now - Date.parse(date + 'T' + time + ':00+08:00')
      if (age < 0 || age >= volumeLifetime) continue
      fresh.add(latest)
      const grouped = analysis?.surges.some(surge => surge.index <= latest && latest <= surge.end)
      notices.push({ ...etfNotice(target, hit.point), episode: key + time,
        quiet: grouped ? '合并播报' : undefined })
    }
    const surges = analysis?.surges ?? []
    for (const surge of surges) {
      const key = date + ':' + surge.index
      if (fresh.has(surge.index) && !this.volumeSurges.has(key)) notices.push(surgeNotice(date, surge))
      this.volumeSurges.add(key)
    }
    if (!analysis) this.volumeSurges.clear()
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
      if (state.candidate) result.candidates.push(state.candidate)
    }
    this.states = next
    return result
  }

  private resetSession({ trade_date: date, phase }: MarketView, rules: Rule[]) {
    // Rolling windows, daily extremes and market anomaly cooldowns span the lunch break.
    if (date && date === this.date && phase === 'break') {
      const keep = new Set(rules.filter(rule => rolling(rule) || ruleSpecs[rule.kind].daily || rule.kind === 'flip').map(rule => JSON.stringify(rule)))
      for (const [key, state] of this.states) {
        if (!keep.has(key)) this.states.delete(key)
        else delete state.candidate
      }
    } else {
      this.states.clear()
      this.marketCooldowns.clear()
    }
    this.date = date ?? undefined
    this.seen.clear()
    this.previous = undefined
  }

  private collectAnomalies(book: AlertBook, { anomalies, stocks }: MarketView, date: string,
    { now, hidden = [], alerts = [], marketAnomalies }: Inputs, result: Detection) {
    if ((!alerts.length && anomalies === this.previous) || anomalies.trade_date !== date ||
        (anomalies.feed.state !== 'live' && anomalies.feed.state !== 'partial')) return
    const marketTypes = marketAnomalies?.enabled && marketAnomalies.types.length ? new Set(marketAnomalies.types) : undefined
    if (!book.catalog.watched.size && !book.anomalies.size && !marketTypes) {
      this.previous = anomalies
      return
    }
    const events = anomalies === this.previous ? alerts : anomalies.items.concat(alerts)
    const cooldownMinutes = marketAnomalies?.cooldownMinutes
    const cooldownMs = cooldownMinutes == null ? null : cooldownMinutes * minute
    for (let i = events.length - 1; i >= 0; i--) {
      const item = events[i]!
      if (item.kind !== 'stock' || this.seen.has(item.id)) continue
      const rule = book.anomalies.get(item.symbol)
      const target = book.catalog.watched.get(item.symbol) ?? rule?.target
      const isStockTarget = target?.kind === 'stock'
      if (!isStockTarget && !marketTypes) continue
      this.seen.add(item.id)
      if (!this.previous || this.previous.items.some(old => old.id === item.id)) continue
      if (!followsAnomaly(item.label, hidden)) continue
      const excluded = rule?.excludedTypes
      const immediate = isStockTarget && rule?.enabled !== false &&
        (!excluded || (followsAnomaly(item.label, excluded) && availableTypes(hidden, excluded).count > 0))
      if (!immediate && !marketTypes?.has(item.label)) continue
      const at = Date.parse(`${date}T${item.time}+08:00`)
      if (!Number.isFinite(at) || now - at > anomalyLifetime) continue
      const elapsed = elapsedAt(clockAt(at))
      const { silence, priority } = anomalySpec(item.label)
      const quiet = silenceReason(silence, elapsed)
      const notice = anomalyNotice(target ? { ...item, name: target.name } : item, stocks[item.symbol]?.change_pct)
      if (quiet) notice.quiet = quiet
      if (immediate || quiet) {
        result.immediate.push({ at, notice })
        continue
      }
      if (!this.acceptMarketAnomaly(item, elapsed, cooldownMs)) continue
      result.marketAnomalies.push({ at, notice, label: item.label, symbol: item.symbol, priority })
    }
    this.previous = anomalies
  }

  private acceptMarketAnomaly({ symbol, label }: Anomaly, elapsed: number, cooldownMs: number | null) {
    const key = `${symbol}\0${label}`
    const last = this.marketCooldowns.get(key)
    if (last != null && (cooldownMs === null || elapsed - last < cooldownMs)) return false
    this.marketCooldowns.set(key, elapsed)
    return true
  }
}
