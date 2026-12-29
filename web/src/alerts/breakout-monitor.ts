import { minuteOfDay, tradingMinute } from '../charts/geometry.ts'
import type { SecurityRef } from '../contract'
import { ruleSpecs, type Rule } from './alert-book.ts'
import { breakoutMinutes, intradayInterval, minute, waiveMinimumAfter } from './alert-constants.ts'
import type { IntradayCandidate, Tick } from './alert-engine'
import { breakoutNotice } from './alert-notice.ts'
import { speechStatusView } from './speech-status.ts'
import { silenceReason } from './announcement-policy.ts'
import { minAlertStep, reached, winningPeriod, type BreakoutKind, type DailyRanges, type Period } from './breakout.ts'

type Extreme = {
  value: number
  baseline: number
  anchor: number
  pending?: { base: number; value: number; elapsed: number }
}

const barElapsed = (point: { time: string }) => tradingMinute(minuteOfDay(point.time)) * minute

// One direction of one rule. The record changes on every break, the baseline only on settlement.
export class BreakoutMonitor {
  private readonly rule: Rule
  private readonly high: boolean
  private lastBar = -1
  private extreme?: Extreme
  candidate?: IntradayCandidate

  constructor(rule: Rule) {
    this.rule = rule
    this.high = rule.kind === 'newHigh'
  }

  get record() {
    return this.extreme?.value
  }

  observe(tick: Tick) {
    const initial = !this.extreme
    this.readBars(tick, initial)
    const previous = this.record
    const live = this.recordValue(tick.current, tick.elapsed, tick.ranges, initial ? 'seed' : 'live')
    const extreme = this.extreme
    if (!extreme || previous == null) return
    if (live && live !== 1) {
      if (!this.multiDayDue(tick, live, previous, extreme)) return
      const event = breakoutNotice(this.rule, tick, live)
      this.settle(extreme, tick.elapsed)
      return { ...event, stockValue: extreme.value }
    }
    if (!live && !extreme.pending) return
    if (tick.elapsed - extreme.anchor < intradayInterval) return
    return this.intraday(tick, extreme, live === 1)
  }

  private readBars({ points, elapsed, ranges }: Tick, initial: boolean) {
    // A forming bar can already contain this tick. Let the live value trigger first.
    const boundary = Math.floor(elapsed / minute) * minute
    const start = initial ? 0 : points.findLastIndex(point => barElapsed(point) <= this.lastBar) + 1
    for (let i = start; i < points.length; i++) {
      const point = points[i]!
      const time = barElapsed(point)
      if (time < 0 || time > elapsed || (!initial && time >= boundary)) continue
      this.lastBar = time
      const record = (value: number) => this.recordValue(value, time, ranges, initial ? 'seed' : 'bar')
      if ('price' in point) {
        if (time === 0 && point.opening_price != null) record(point.opening_price)
        record((this.high ? point.high : point.low) ?? point.price)
        record(point.price)
      } else if ('main_net' in point) record(point.main_net)
      else record(point.up)
    }
  }

  private recordValue(value: number, time: number, ranges: DailyRanges | undefined, source: 'seed' | 'bar' | 'live') {
    const extreme = this.extreme
    if (extreme && (this.high ? value <= extreme.value : value >= extreme.value)) return
    if (!extreme || source === 'seed') {
      this.extreme = { value, anchor: time, baseline: value }
      return
    }
    const previous = extreme.value
    extreme.value = value
    const inInterval = time >= extreme.anchor && time - extreme.anchor < intradayInterval
    if (source === 'bar' && !inInterval) return
    const period = winningPeriod(this.rule.periods ?? [1], this.high, value, previous, ranges)
    if (period === 1 && inInterval) extreme.pending = { base: extreme.pending?.base ?? previous, value, elapsed: time }
    return period
  }

  private multiDayDue({ elapsed, ranges }: Tick, period: Exclude<Period, 1>, previous: number, extreme: Extreme) {
    if (elapsed - extreme.anchor >= this.rule.minutes * minute) return true
    // The first crossing of a longer period supersedes the shorter period immediately.
    const range = ranges![period]!
    return this.high ? previous <= range.high : previous >= range.low
  }

  private intraday(tick: Tick, extreme: Extreme, fresh: boolean) {
    const { at, elapsed } = tick
    const { baseline, value, pending } = extreme
    const occurred = fresh ? elapsed : pending!.elapsed
    const silence = silenceReason(ruleSpecs[this.rule.kind].silence, occurred, 1)
    const step = minAlertStep(this.rule.target.kind, baseline, tick.total)
    const waived = fresh && elapsed - extreme.anchor >= waiveMinimumAfter
    const small = !this.candidate && !waived && !reached(Math.abs(value - baseline), step)
    const quiet = silence ?? (small ? 'small' : undefined)
    if (!quiet) extreme.pending = { base: pending?.base ?? baseline, value, elapsed: occurred }
    const deferred = fresh && quiet ? undefined : extreme.pending
    const event = breakoutNotice(this.rule, tick, 1, deferred, quiet)
    const stockValue = event.reversed ? tick.current : value

    if (quiet) {
      this.settle(extreme, elapsed, !!silence || !small)
      return { ...event, stockValue: small ? undefined : stockValue }
    }

    // Revisions keep the first due time and do not create another stock event.
    const previous = this.candidate
    const candidate: IntradayCandidate = {
      eventKey: event.eventKey,
      notice: event.notice,
      at,
      dueAt: previous?.dueAt ?? at,
      ratio: Math.abs(value - baseline) / Math.abs(baseline || 1),
      settle: () => {
        if (this.candidate === candidate) this.settle(extreme, elapsed)
      },
    }
    this.candidate = candidate
    return { ...event, stockValue: previous ? undefined : stockValue }
  }

  private settle(extreme: Extreme, elapsed: number, advance = true) {
    if (advance) {
      extreme.anchor = elapsed
      extreme.baseline = extreme.value
    }
    delete extreme.pending
    delete this.candidate
  }
}

// The drawing starts at 10:00, after the opening silence.
export function previewBreakouts(prices: number[], kind: BreakoutKind, stepSeconds: number) {
  const target: SecurityRef = { symbol: 'sz000001', name: '示例', kind: 'stock' }
  const monitor = new BreakoutMonitor({ id: 'preview', target, kind, enabled: true, minutes: breakoutMinutes, threshold: 0 })
  return prices.map((current, i) => {
    const previous = monitor.record
    const elapsed = 30 * minute + i * stepSeconds * 1000
    const event = monitor.observe({ name: target.name, security: target, current, points: [], at: elapsed, elapsed })
    if (event) {
      monitor.candidate?.settle()
      const { quiet } = event.notice
      if (quiet) return { label: speechStatusView(quiet).text, state: 'quiet' } as const
      return { label: event.label, state: 'speech' } as const
    }
    if (previous != null && monitor.record !== previous) return { label: '等待', state: 'wait' } as const
  })
}
