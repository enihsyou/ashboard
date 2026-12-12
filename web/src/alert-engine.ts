import type { Anomaly, Direction, MarketSnapshot, Quote } from './contract'
import type { WatchStock } from './stock-catalog'

export type Rule = {
  id: string
  kind: 'anomaly' | 'move' | 'rise' | 'fall' | 'flow' | 'gain' | 'loss' | 'above' | 'below'
  symbol: string
  threshold: number
  minutes: number
  enabled: boolean
}
export type Notice = { text: string; speech: string; direction: Direction }

const minute = 60_000
// A twenty-cent move from ten yuan can arrive as 1.99999999999999%.
const reached = (value: number, threshold: number) => value >= threshold - 1e-9
const change = (value: number) => `${value >= 0 ? '上涨' : '下跌'}${Math.abs(value).toFixed(2)}%`

export function anomalyNotice(item: Anomaly): Notice {
  const pct = item.quote?.change_pct
  const name = item.name || item.symbol.slice(2)
  return { speech: `注意，${name}${item.label}！`, text: `${name}，${item.label}${pct == null ? '' : '，今日' + change(pct)}`, direction: item.direction }
}

type Sample = { at: number; value: number }
type State = {
  at?: number
  quote?: Quote
  samples: Sample[]
  active?: Direction
  last: Partial<Record<Direction, number>>
}

function windowChange(rule: Rule, current: number, before: number) {
  return rule.kind === 'flow'
    ? (current - before) / 1e8 / rule.minutes
    : (current - before) / before * 100
}

function measure(rule: Rule, state: State, at: number, value: number, pct?: number | null) {
  if (rule.kind === 'above' || rule.kind === 'below') return value
  if (rule.kind === 'gain' || rule.kind === 'loss') return pct
  const { samples } = state
  samples.push({ at, value })
  const start = at - rule.minutes * minute
  while (samples[1] && samples[1].at <= start) samples.shift()
  const base = samples[0]
  // Allow for the stock quote interval, without bridging a missing minute.
  if (!base || base.at > start || start - base.at >= minute) return
  return windowChange(rule, value, base.value)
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
  const hit = direction && state.at != null && direction !== state.active &&
    at - (state.last[direction] ?? 0) >= minute
  state.active = direction
  state.at = at
  if (hit) {
    state.last[direction] = at
    return direction
  }
}

function spokenAlert(rule: Rule, name: string, direction: Direction) {
  const up = direction === 'up'
  switch (rule.kind) {
    case 'flow': return up ? '注意，大盘主力资金快速流入！' : '注意，大盘主力资金快速流出！'
    case 'above': return `注意，${name}突破目标位！`
    case 'below': return `注意，${name}跌破目标位！`
    case 'gain': return `注意，${name}涨幅达标！`
    case 'loss': return `注意，${name}跌幅达标！`
    default: return `注意，${name}${up ? '快速拉升' : '快速下跌'}！`
  }
}

function noticeText(rule: Rule, value: number, name: string, stock: boolean) {
  const { kind, minutes, threshold } = rule
  if (kind === 'flow') {
    return `大盘主力净流入，近${minutes}分钟平均每分钟${value > 0 ? '增加' : '减少'}${Math.abs(value).toFixed(2)}亿元`
  }
  if (kind === 'above' || kind === 'below') {
    const crossing = kind === 'above' ? '上穿' : '下穿'
    return stock
      ? `${name}，股价${crossing}${threshold}元，现价${value.toFixed(2)}元`
      : `${name}，点位${crossing}${threshold}点，当前${value.toFixed(2)}点`
  }
  const period = kind === 'gain' || kind === 'loss' ? '今日' : `近${minutes}分钟`
  return `${name}，${period}${change(value)}`
}

export function previewRule(rule: Rule, points: { time: string; value: number }[], previousClose?: number | null) {
  if (rule.kind === 'anomaly') return []
  const result: { time: string; value: number; hit: boolean }[] = []
  let state: State = { samples: [], last: {} }
  for (const point of points) {
    const at = (Number(point.time.slice(0, 2)) * 60 + Number(point.time.slice(3, 5))) * minute
    // Like the live engine, establish a fresh baseline after the lunch break.
    if (at >= 13 * 60 * minute && state.at != null && state.at < 13 * 60 * minute) {
      state = { samples: [], last: {} }
    }
    const pct = previousClose ? (point.value - previousClose) / previousClose * 100 : undefined
    const value = measure(rule, state, at, point.value, pct)
    const hit = trigger(rule, state, at, value) != null
    if (value != null) result.push({ time: point.time, value, hit })
  }
  return result
}

export class AlertEngine {
  private date?: string
  private states = new Map<string, State>()
  private seen = new Set<string>()
  private anomalyTimes = new Map<string, number>()
  private previous?: MarketSnapshot['anomalies']

  evaluate(rules: Rule[], watchlist: WatchStock[], snapshot: MarketSnapshot, quotes: Quote[]): Notice[] {
    const { trade_date: date, anomalies } = snapshot
    if (!date || snapshot.phase !== 'open' || date !== this.date) {
      this.date = date ?? undefined
      this.states.clear()
      this.seen.clear()
      this.anomalyTimes.clear()
      this.previous = undefined
      if (!date || snapshot.phase !== 'open') return []
    }

    const now = Date.parse(snapshot.generated_at)
    const names = new Map(watchlist.map(stock => [stock.symbol, stock.name]))
    const notices: { at: number; notice: Notice }[] = []
    if (anomalies !== this.previous && anomalies.trade_date === date &&
        (anomalies.feed.status === 'live' || anomalies.feed.status === 'partial')) {
      const enabled = new Map(rules.filter(rule => rule.kind === 'anomaly').map(rule => [rule.symbol, rule.enabled]))
      for (const item of anomalies.items.slice().reverse()) {
        const name = names.get(item.symbol)
        if (item.kind !== 'stock' || !name || this.seen.has(item.id)) continue
        this.seen.add(item.id)
        if (!this.previous || this.previous.items.some(old => old.id === item.id) ||
            !(enabled.get(item.symbol) ?? enabled.get('*'))) continue
        const at = Date.parse(`${date}T${item.time}+08:00`)
        const key = item.symbol + ':' + item.label
        if (now - at > minute || at - (this.anomalyTimes.get(key) ?? 0) < minute) continue
        this.anomalyTimes.set(key, at)
        notices.push({ at, notice: anomalyNotice({ ...item, name }) })
      }
      this.previous = anomalies
    }

    const prices = new Map(snapshot.indexes.map(quote => [quote.symbol, quote]))
    for (const quote of quotes) if (names.has(quote.symbol)) prices.set(quote.symbol, quote)
    const next = new Map<string, State>()
    for (const rule of rules) {
      if (!rule.enabled || rule.kind === 'anomaly') continue
      // Editing a threshold or re-enabling a rule starts a new baseline.
      const key = JSON.stringify(rule)
      const state: State = this.states.get(key) ?? { samples: [], last: {} }
      next.set(key, state)
      const flow = rule.kind === 'flow'
      const quote = prices.get(rule.symbol)
      const feed = flow ? snapshot.funding.feed : quote?.feed
      if (!feed || (feed.status !== 'live' && feed.status !== 'partial')) continue
      // Domestic index quotes lack exchange timestamps. Ignore unrelated SSE updates.
      if (!flow && quote === state.quote) continue
      const at = feed.as_of ? Date.parse(feed.as_of) : now
      if (now - at > 2 * minute || (state.at != null && at <= state.at)) continue
      let value: number | undefined | null
      const stock = names.get(rule.symbol)
      if (flow) {
        const start = new Date(at - rule.minutes * minute + 8 * 3600_000).toISOString().slice(11, 16)
        const before = snapshot.funding.points.find(point => point.time === start)?.main_net
        const current = snapshot.funding.current?.main_net
        if (before != null && current != null) value = windowChange(rule, current, before)
      } else {
        if (!quote || quote.price == null || (stock != null && !feed.as_of)) continue
        if ((rule.kind === 'gain' || rule.kind === 'loss') && quote.change_pct == null) continue
        state.quote = quote
        value = measure(rule, state, at, quote.price, quote.change_pct)
      }
      const direction = trigger(rule, state, at, value)
      if (direction && value != null) {
        const name = stock ?? quote?.name ?? rule.symbol
        const text = noticeText(rule, value, name, stock != null)
        notices.push({ at, notice: { text, direction, speech: spokenAlert(rule, name, direction) } })
      }
    }
    this.states = next
    return notices.sort((a, b) => a.at - b.at).map(event => event.notice)
  }
}
