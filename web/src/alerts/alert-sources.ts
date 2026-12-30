import { ruleSpecs, type Rule } from './alert-book.ts'
import { dailyRetryDelay } from './alert-constants.ts'
import { dailyRanges, type DailyRanges } from './breakout.ts'
import type { MinutePricePoint, Quote } from '../contract'
import { securitySeries, subscribeAlertPlan } from '../securities/security-series.ts'
import { needsDaily, type SubscriptionPlan } from '../market/subscription-plan.ts'

/** 为同一交易日的报警准备分时和日线。午休时解除监听并保留已读数据，换日时重建实例。 */
export class AlertSources {
  private daily = new Map<string, DailyRanges | undefined>()
  private loaded = new Set<Rule>()

  observe(day: string, plan: SubscriptionPlan, evaluate: () => void) {
    const stop = subscribeAlertPlan(day, plan, evaluate)
    const retries = new Map<string, number>()
    let active = true
    this.loaded = new Set(plan.book.active.filter(rule => this.loaded.has(rule)))
    for (const symbol of plan.daily) {
      if (this.daily.get(symbol)) continue
      const series = securitySeries(day, symbol)
      const load = async () => {
        const rows = await series.closedCandles().catch(() => undefined)
        if (!active) return
        // The first attempt releases intraday alerts even if the daily history needs a retry.
        this.daily.set(symbol, rows && dailyRanges(rows))
        if (!rows) retries.set(symbol, window.setTimeout(load, dailyRetryDelay))
        evaluate()
      }
      void load()
    }
    for (const [symbol, group] of plan.history) {
      const added = group.filter(rule => !this.loaded.has(rule))
      if (!added.length) continue
      void securitySeries(day, symbol)
        .read()
        .then(() => {
          if (!active) return
          for (const rule of added) this.loaded.add(rule)
          evaluate()
        })
    }
    return () => {
      active = false
      stop()
      for (const retry of retries.values()) clearTimeout(retry)
    }
  }

  /** 只提供已满足加载条件的规则。日线首读失败后仍放行日内判断，多日判断等重试成功。 */
  inputs(day: string | null | undefined, plan: SubscriptionPlan) {
    const rules = plan.book.active.filter(rule => {
      const { symbol } = rule.target
      if (ruleSpecs[rule.kind].history && plan.history.has(symbol) && !this.loaded.has(rule)) return false
      return !needsDaily(rule) || this.daily.has(symbol)
    })
    const quotes: Quote[] = []
    const history = new Map<string, MinutePricePoint[]>()
    if (day)
      for (const symbol of plan.symbols) {
        const entry = securitySeries(day, symbol)
        if (entry.liveQuote) quotes.push(entry.liveQuote)
        if (plan.history.has(symbol)) history.set(symbol, entry.officialPoints)
      }
    return { rules, quotes, history, daily: this.daily }
  }
}
