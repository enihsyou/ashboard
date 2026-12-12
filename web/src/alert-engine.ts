import type { Anomaly, Direction, MarketSnapshot, Quote } from './contract'
import type { WatchStock } from './stock-catalog'

export type Rule = {
  id: string
  kind: 'anomaly' | 'move' | 'flow' | 'gain' | 'loss' | 'above' | 'below'
  symbol: string
  threshold: number
  minutes: number
  enabled: boolean
}
export type Notice = { text: string; direction: Direction }

const minute = 60_000
// A twenty-cent move from ten yuan can arrive as 1.99999999999999%.
const reached = (value: number, threshold: number) => value >= threshold - 1e-9
const change = (value: number) => `${value >= 0 ? '上涨' : '下跌'}${Math.abs(value).toFixed(2)}%`

export function anomalyNotice(item: Anomaly): Notice {
  const pct = item.quote?.change_pct
  const name = item.name || item.symbol.slice(2)
  return { text: `${name}，${item.label}${pct == null ? '' : '，今日' + change(pct)}`, direction: item.direction }
}

type Sample = { at: number; value: number }
type State = {
  at?: number
  quote?: Quote
  samples: Sample[]
  active?: Direction
  last: Partial<Record<Direction, number>>
}

function priceNotice(rule: Rule, state: State, quote: Quote, name: string, at: number): Notice | undefined {
  const { price, change_pct: pct } = quote
  if (price == null) return
  const { kind, threshold, minutes } = rule
  if (kind === 'move') {
    const samples = state.samples
    samples.push({ at, value: price })
    const start = at - minutes * minute
    while (samples[1] && samples[1].at <= start) samples.shift()
    const base = samples[0]
    // Allow for the stock quote interval, without bridging a missing minute.
    if (!base || base.at > start || start - base.at >= minute) return
    const delta = (price - base.value) / base.value * 100
    if (reached(Math.abs(delta), threshold)) {
      return { text: `${name}，近${minutes}分钟${change(delta)}`, direction: delta > 0 ? 'up' : 'down' }
    }
  }
  if (pct != null && ((kind === 'gain' && reached(pct, threshold)) || (kind === 'loss' && reached(-pct, threshold)))) {
    return { text: `${name}，今日${change(pct)}`, direction: pct > 0 ? 'up' : 'down' }
  }
  if ((kind === 'above' && price >= threshold) || (kind === 'below' && price <= threshold)) {
    const up = kind === 'above'
    return { text: `${name}，股价${up ? '上穿' : '下穿'}${threshold}元，现价${price.toFixed(2)}元`, direction: up ? 'up' : 'down' }
  }
}

function flowNotice(rule: Rule, snapshot: MarketSnapshot, at: number): Notice | undefined {
  const { minutes, threshold } = rule
  const { current, points } = snapshot.funding
  const start = new Date(at - minutes * minute + 8 * 3600_000).toISOString().slice(11, 16)
  const before = points.find(point => point.time === start)?.main_net
  if (before == null || current?.main_net == null) return
  const rate = (current.main_net - before) / 1e8 / minutes
  if (reached(Math.abs(rate), threshold)) {
    const text = `大盘主力净流入，近${minutes}分钟平均每分钟${rate > 0 ? '增加' : '减少'}${Math.abs(rate).toFixed(2)}亿元`
    return { text, direction: rate > 0 ? 'up' : 'down' }
  }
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
      let notice: Notice | undefined
      if (flow) {
        notice = flowNotice(rule, snapshot, at)
      } else {
        if (!quote || quote.price == null || (names.has(rule.symbol) && !feed.as_of)) continue
        if ((rule.kind === 'gain' || rule.kind === 'loss') && quote.change_pct == null) continue
        state.quote = quote
        notice = priceNotice(rule, state, quote, names.get(rule.symbol) ?? quote.name, at)
      }
      if (state.at != null && notice && notice.direction !== state.active &&
          at - (state.last[notice.direction] ?? 0) >= minute) {
        state.last[notice.direction] = at
        notices.push({ at, notice })
      }
      state.active = notice?.direction
      state.at = at
    }
    this.states = next
    return notices.sort((a, b) => a.at - b.at).map(event => event.notice)
  }
}
