import type {
  BreadthCounts,
  BreadthPoint,
  Feed,
  FlowPoint,
  FundingState,
  LoadState,
  MarketPatch,
  MarketState,
  IndexPriceSeries,
  OverseasPriceSeries,
  Quote,
  Series,
  TurnoverPoint,
} from '../contract'
import { fetchSeries } from './intraday.ts'
import { marketMeta } from './market-meta.ts'
import { marketFrame } from './market-time.ts'
import type { MarketAlert } from './market-stream'

type IndexChart = Pick<IndexPriceSeries, 'kind' | 'points'> | Pick<OverseasPriceSeries, 'kind' | 'points'>
export type PlottedQuote = Quote & { chart_state: LoadState; chart_feed?: Feed } & IndexChart
export type MainlandQuote = Extract<PlottedQuote, { kind: 'index' }>

/** 仅内地指数有分钟极值、领先值和动量，供主图与报警读取。 */
export function mainlandQuote(snapshot: MarketView | undefined, symbol: string) {
  const quote = snapshot?.quotes[symbol]
  return quote?.kind === 'overseas' ? undefined : quote
}

export type Breadth = BreadthCounts & { points: BreadthPoint[]; points_state: LoadState }
export type Funding = FundingState & { points: FlowPoint[]; snapshotHs300?: number | null }
export type Turnover = { feed: Feed; points: TurnoverPoint[] }

export type MarketView = Omit<MarketState, 'quotes' | 'breadth' | 'funding'> & {
  quotes: Record<string, PlottedQuote>
  breadth: Breadth
  funding: Funding
  turnover: Turnover
}

/** 模拟盘的报警直接读取最新行情，显示端可以合并相邻报价和分时回包。 */
export class MarketUpdates {
  latest?: MarketView
  private readonly frame
  private listener?: (items?: MarketAlert) => void

  constructor(display: (view: MarketView) => void) {
    this.frame = marketFrame(display)
  }

  /** 订阅独立推送的异动，以及不等待看板重绘的模拟行情。 */
  subscribe(listener: (items?: MarketAlert) => void) {
    this.listener = listener
    return () => {
      this.listener = undefined
    }
  }

  alert = (items: MarketAlert) => this.listener?.(items)

  receive(view: MarketView) {
    if (view.source === 'simulation') {
      this.latest = view
      this.listener?.()
    }
    this.frame.push(view)
  }

  cancel() {
    this.frame.cancel()
    this.latest = undefined
  }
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

/** 合入行情补丁。报价、图表、证券和指数资金按键更新，值为 null 的条目会被删除。 */
export function applyMarketPatch(state: MarketState, patch: MarketPatch): MarketState {
  return {
    ...state,
    ...patch,
    quotes: mergeEntries(state.quotes, patch.quotes),
    charts: mergeEntries(state.charts, patch.charts),
    stocks: mergeEntries(state.stocks, patch.stocks),
    index_funding: mergeEntries(state.index_funding, patch.index_funding),
  }
}

const loading: Feed = { state: 'loading', as_of: null }
const indicators = ['breadth', 'turnover', 'funding']
const symbols = [...marketMeta.indexes.map(index => index.symbol), ...indicators]

/** 将快照与交易日匹配的分时组装成视图。复用旧视图时，changed 要包含报价和图表两边的变化。 */
export function projectMarket(state: MarketState, lines: Record<string, Series> = {}, old?: MarketView, changed?: Set<string>): MarketView {
  const { charts } = state
  const current = (key: string) => (lines[key]?.trade_date === charts[key]?.trade_date ? lines[key] : undefined)
  let quotes = old?.quotes ?? {}
  for (const index of marketMeta.indexes) {
    const key = index.symbol
    if (old && changed && !changed.has(key)) continue
    if (quotes === old?.quotes) quotes = { ...quotes }
    const quote = state.quotes[key]
    const chart = charts[key]
    if (!quote && !chart) continue
    const line = current(key)
    const price = line?.kind === 'index' || line?.kind === 'overseas' ? line : undefined
    const series: IndexChart =
      price?.kind === 'overseas' || (!price && index.session_key !== 'CN')
        ? { kind: 'overseas', points: price?.points ?? [] }
        : { kind: 'index', points: price?.points ?? [] }
    quotes[key] = {
      ...index,
      price: null,
      change: null,
      change_pct: null,
      feed: loading,
      ...quote,
      previous_close: quote?.previous_close ?? price?.previous_close ?? null,
      ...series,
      chart_state: chart?.state ?? 'loading',
      chart_feed: chart?.feed,
    }
  }
  const breadth = current('breadth')
  const turnover = current('turnover')
  const funding = current('funding')
  return {
    ...state,
    quotes,
    breadth:
      old && changed && !changed.has('breadth')
        ? old.breadth
        : {
            ...state.breadth,
            points_state: charts.breadth?.state ?? 'loading',
            points: breadth?.kind === 'breadth' ? breadth.points : [],
          },
    turnover:
      old && changed && !changed.has('turnover')
        ? old.turnover
        : {
            feed: charts.turnover?.feed ?? loading,
            points: turnover?.kind === 'turnover' ? turnover.points : [],
          },
    funding:
      old && changed && !changed.has('funding')
        ? old.funding
        : {
            ...state.funding,
            // 只有模拟盘的指数资金和大盘净额取自同一个分时点，实盘两者来自不同数据源。
            snapshotHs300: state.source === 'simulation' ? state.index_funding.sh000300?.main_net : undefined,
            points: funding?.kind === 'funding' ? funding.points : [],
          },
  }
}

/** 接收实时快照和补丁，先发布行情，再按需补齐分时。 */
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
    this.publish(state)
    this.refresh(symbols)
  }

  update(patch: MarketPatch) {
    if (!this.state) return
    const before = this.state
    const state = applyMarketPatch(before, patch)
    this.state = state
    const charts = Object.entries(patch.charts ?? {})
    const changed = new Set(Object.keys(patch.quotes ?? {}))
    if (patch.breadth) changed.add('breadth')
    if (patch.funding) changed.add('funding')
    const refresh: string[] = []
    for (const [key, current] of charts) {
      changed.add(key)
      const prior = before.charts[key]
      if (current.rev !== prior?.rev || current.trade_date !== prior.trade_date || current.state !== prior.state) {
        refresh.push(key)
      }
    }
    this.publish(state, changed)
    this.refresh(refresh)
  }

  private publish(state: MarketState, changed?: Set<string>) {
    this.view = projectMarket(state, this.lines, changed ? this.view : undefined, changed)
    this.display(this.view)
  }

  /** 限制分时拉取范围，空集合暂停全部，省略则恢复全部。新增的图表会立即尝试补拉。 */
  select(allowed?: Set<string>) {
    const old = this.allowed
    this.allowed = allowed
    if (allowed) {
      for (const [key, request] of this.requests)
        if (!allowed.has(key)) {
          this.requests.delete(key)
          if (![...this.requests.values()].includes(request)) request.abort()
        }
    }
    if (old) this.refresh(symbols.filter(key => !old.has(key)))
  }

  /** 取消在途分时请求，保留快照和已有曲线，不关闭行情流。 */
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
    for (const [day, group] of days) void this.loadSeries(day, group)
  }

  private async loadSeries(day: string, group: string[]) {
    const controller = new AbortController()
    const { signal } = controller
    for (const key of group) this.requests.set(key, controller)
    try {
      const rows = await fetchSeries(day, group, { signal, previous: { ...this.lines } })
      if (!this.state) return
      const changed = new Set<string>()
      for (const [key, line] of Object.entries(rows)) {
        if (this.requests.get(key) !== controller || this.state.charts[key]?.trade_date !== day) continue
        this.lines[key] = line
        changed.add(key)
      }
      if (changed.size) this.publish(this.state, changed)
    } catch (error) {
      if (!signal.aborted) console.warn('分时拉取失败', group, error)
    } finally {
      for (const key of group) if (this.requests.get(key) === controller) this.requests.delete(key)
    }
  }
}
