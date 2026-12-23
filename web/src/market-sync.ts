import type {
  BreadthCounts, BreadthPoint, Feed, FlowPoint, FundingState, LoadState, MarketPatch, MarketState,
  PricePoint, Quote, Series, StockQuote, TurnoverPoint,
} from './contract'
import { fetchSeries } from './intraday.ts'
import { marketMeta } from './market-meta.ts'

export type PlottedQuote = Quote & { points: PricePoint[]; chart_state: LoadState; chart_feed?: Feed }
export type Breadth = BreadthCounts & { points: BreadthPoint[]; points_state: LoadState }
export type Funding = FundingState & { points: FlowPoint[] }
export type Turnover = { feed: Feed; points: TurnoverPoint[] }

export type MarketView = Omit<MarketState, 'quotes' | 'breadth' | 'funding' | 'stocks'> & {
  quotes: Record<string, PlottedQuote>
  stocks: Record<string, StockQuote & { points?: PricePoint[] }>
  breadth: Breadth
  funding: Funding
  turnover: Turnover
}

function mergeEntries<T>(base: Record<string, T>, changes?: Record<string, T | null>) {
  if (!changes) return base
  const next = { ...base }
  for (const [key, value] of Object.entries(changes)) {
    if (value === null) delete next[key]
    else next[key] = value
  }
  return next
}

export function applyMarketPatch(state: MarketState, patch: MarketPatch): MarketState {
  return {
    ...state, ...patch,
    quotes: mergeEntries(state.quotes, patch.quotes),
    charts: mergeEntries(state.charts, patch.charts),
    stocks: mergeEntries(state.stocks, patch.stocks),
    index_funding: mergeEntries(state.index_funding, patch.index_funding),
  }
}

const loading: Feed = { state: 'loading', as_of: null, scope: null }
const indicators = ['breadth', 'turnover', 'funding']
const symbols = [...marketMeta.indexes.map(index => index.symbol), ...indicators]

export function projectMarket(state: MarketState, lines: Record<string, Series> = {}, old?: MarketView, changed?: Set<string>): MarketView {
  const { charts } = state
  const current = (key: string) => lines[key]?.trade_date === charts[key]?.trade_date ? lines[key] : undefined
  const quotes = old && changed && !marketMeta.indexes.some(index => changed.has(index.symbol)) ? old.quotes : { ...old?.quotes }
  if (quotes !== old?.quotes) for (const index of marketMeta.indexes) {
    const key = index.symbol
    if (old && changed && !changed.has(key)) continue
    const quote = state.quotes[key]
    const chart = charts[key]
    if (!quote && !chart) continue
    const line = current(key)
    const price = line?.kind === 'price' ? line : undefined
    quotes[key] = {
      ...index, price: null, change: null, change_pct: null, feed: loading, ...quote,
      previous_close: quote?.previous_close ?? price?.previous_close ?? null,
      points: price?.points ?? [], chart_state: chart?.state ?? 'loading', chart_feed: chart?.feed,
    }
  }
  const breadth = current('breadth')
  const turnover = current('turnover')
  const funding = current('funding')
  return {
    ...state, quotes,
    breadth: old && changed && !changed.has('breadth') ? old.breadth : {
      ...state.breadth, points_state: charts.breadth?.state ?? 'loading', points: breadth?.kind === 'breadth' ? breadth.points : [],
    },
    turnover: old && changed && !changed.has('turnover') ? old.turnover : {
      feed: charts.turnover?.feed ?? loading, points: turnover?.kind === 'turnover' ? turnover.points : [],
    },
    funding: old && changed && !changed.has('funding') ? old.funding : {
      ...state.funding, points: funding?.kind === 'funding' ? funding.points : [],
    },
  }
}

export class MarketSyncEngine {
  state?: MarketState
  private view?: MarketView
  private lines: Record<string, Series> = {}
  private allowed?: Set<string>
  private requests = new Map<string, AbortController>()
  private display: (view: MarketView) => void

  constructor(display: (view: MarketView) => void) {
    this.display = display
  }

  snapshot(state: MarketState) {
    this.stop()
    if (this.state?.trade_date !== state.trade_date) this.lines = {}
    this.state = state
    this.display(this.view = projectMarket(state, this.lines))
    this.refresh(symbols)
  }

  update(patch: MarketPatch) {
    if (!this.state) return
    const before = this.state
    this.state = applyMarketPatch(before, patch)
    const keys = Object.keys(patch.charts ?? {})
    const changed = new Set([...keys, ...Object.keys(patch.quotes ?? {})])
    if (patch.breadth) changed.add('breadth')
    if (patch.funding) changed.add('funding')
    this.display(this.view = projectMarket(this.state, this.lines, this.view, changed))
    this.refresh(keys.filter(key => {
      const current = this.state!.charts[key]!
      const prior = before.charts[key]
      return current.rev !== prior?.rev || current.trade_date !== prior.trade_date || current.state !== prior.state
    }))
  }

  select(allowed?: Set<string>) {
    const old = this.allowed
    this.allowed = allowed
    if (allowed) {
      for (const [key, request] of this.requests) if (!allowed.has(key)) {
        this.requests.delete(key)
        if (![...this.requests.values()].includes(request)) request.abort()
      }
    }
    if (old) this.refresh(symbols.filter(key => !old.has(key)))
  }

  stop() {
    for (const request of this.requests.values()) request.abort()
    this.requests.clear()
  }

  private refresh(keys: string[]) {
    const days = new Map<string, string[]>()
    for (const key of keys) {
      if (!symbols.includes(key) || (this.allowed && !this.allowed.has(key))) continue
      const meta = this.state?.charts[key]
      if (!meta?.trade_date || meta.state !== 'ready') continue
      const group = days.get(meta.trade_date) ?? []
      group.push(key)
      days.set(meta.trade_date, group)
    }
    for (const [day, group] of days) {
      const controller = new AbortController()
      for (const key of group) this.requests.set(key, controller)
      void fetchSeries(day, group, { signal: controller.signal, previous: { ...this.lines } }).then(rows => {
        if (!this.state) return
        const changed = new Set<string>()
        for (const [key, line] of Object.entries(rows)) {
          if (this.requests.get(key) !== controller || this.state.charts[key]?.trade_date !== day) continue
          this.lines[key] = line
          changed.add(key)
        }
        if (changed.size) this.display(this.view = projectMarket(this.state, this.lines, this.view, changed))
      }).catch(error => {
        if (!controller.signal.aborted) console.warn('分时拉取失败', group, error)
      }).finally(() => {
        for (const key of group) if (this.requests.get(key) === controller) this.requests.delete(key)
      })
    }
  }
}

export async function reviewCharts(state: MarketState, signal: AbortSignal) {
  const keys = symbols.filter(key => state.charts[key]?.state === 'ready')
  const rows = keys.length && state.trade_date ? await fetchSeries(state.trade_date, keys, { review: true, signal }) : {}
  return projectMarket(state, rows)
}
