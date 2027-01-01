import type { BreadthBin, BreadthDistribution, BreadthPoint, Feed, FlowPoint, IndexOrders, Rank, TurnoverPoint } from '../contract'
import { mainlandIndexes } from '../market/index-catalog.ts'
import { barTime, mainlandSession } from '../market/trading-time.ts'
import type { Instrument } from './prices.ts'

const edge = 10
const rankLimit = 5

/** 涨跌家数与分布均按股票昨收计算，ETF 不参与。 */
export function breadth(stocks: Instrument[], time: string): BreadthPoint {
  const movers = { up: 0, down: 0 }
  const limits = { up: 0, down: 0 }
  for (const stock of stocks) {
    if (stock.price === stock.close) continue
    const side = stock.price > stock.close ? 'up' : 'down'
    movers[side]++
    if (Math.abs(stock.changePct) >= edge) limits[side]++
  }
  return { time, movers, limits }
}

function bin(level: number, count: number): BreadthBin {
  if (level > edge) return { label: '>+10%', range: '(+10%, +∞)', direction: 'up', count }
  if (level < -edge) return { label: '<-10%', range: '(-∞, -10%)', direction: 'down', count }
  if (level > 0) return { label: `+${level}%`, range: `(+${level - 1}%, +${level}%]`, direction: 'up', count }
  if (level < 0) return { label: `${level}%`, range: `[${level}%, ${level + 1}%)`, direction: 'down', count }
  return { label: '0%', range: '0%', direction: 'neutral', count }
}

export function distribution(stocks: Instrument[], feed: Feed): BreadthDistribution {
  const limit = edge + 1
  const changes = stocks.map(stock => stock.changePct).sort((a, b) => a - b)
  const counts = new Map<number, number>()
  for (const change of changes) {
    const level = Math.sign(change) * Math.min(limit, Math.ceil(Math.abs(change)))
    counts.set(level, (counts.get(level) ?? 0) + 1)
  }
  const bins = Array.from({ length: limit * 2 + 1 }, (_, i) => bin(limit - i, counts.get(limit - i) ?? 0))
  if (!changes.length) return { bins, feed, stats: null }
  const mean_pct = changes.reduce((a, b) => a + b, 0) / changes.length
  const middle = changes.length / 2
  const median_pct = (changes[Math.floor(middle)]! + changes[Math.ceil(middle) - 1]!) / 2
  return { bins, feed, stats: { mean_pct, median_pct } }
}

/** 只维护涨跌速两端各五只，避免每个交易分钟对全市场排序。 */
export function rankings(stocks: Instrument[]) {
  const rising: Rank[] = [],
    falling: Rank[] = []
  for (const { ref, speed } of stocks) {
    if (!speed) continue
    const rows = speed > 0 ? rising : falling
    if (rows.length === rankLimit && Math.abs(speed) <= Math.abs(rows.at(-1)!.speed_pct)) continue
    rows.push({ symbol: ref.symbol, name: ref.name, speed_pct: speed })
    rows.sort((a, b) => Math.abs(b.speed_pct) - Math.abs(a.speed_pct))
    if (rows.length > rankLimit) rows.pop()
  }
  return { rising, falling }
}

/** 与正式成交额一样从 09:31 开始，午后首根没有上一分钟差额。 */
export function appendTurnover(points: TurnoverPoint[], random: () => number) {
  const last = points.at(-1)
  const minute = Math.round(6e9 + random() * 5e9)
  points.push({
    time: barTime(points.length + 1),
    minute,
    total: (last?.total ?? 0) + minute,
    minute_change: !last || points.length === mainlandSession.morningMinutes ? null : minute - last.minute,
  })
}

const orderSymbols = [...mainlandIndexes.map(index => index.symbol), 'sh000300']

// 买卖各占成交额的 11%～39%，避免常态下大单均额频繁翻倍。
function orderShare(random: () => number) {
  return 0.11 + random() * 0.28
}

export function nextFlow(last: FlowPoint | undefined, bar: TurnoverPoint, sampled_at: number, random: () => number): FlowPoint {
  const index_orders: Record<string, IndexOrders> = {}
  for (const symbol of orderSymbols) {
    const prior = last?.index_orders?.[symbol]
    const amount = bar.minute * (0.25 + random() * 0.1)
    index_orders[symbol] = {
      sampled_at,
      amount: (prior?.amount ?? 0) + amount,
      inflow: (prior?.inflow ?? 0) + amount * orderShare(random),
      outflow: (prior?.outflow ?? 0) + amount * orderShare(random),
    }
  }
  const flow = (value = 0) => value + Math.round((random() - 0.5) * 1e9)
  const super_large_net = flow(last?.market.super_large_net)
  const large_net = flow(last?.market.large_net)
  const main_net = super_large_net + large_net
  const medium_net = flow(last?.market.medium_net)
  const market = { super_large_net, large_net, main_net, medium_net, small_net: -main_net - medium_net }
  const hs300 = index_orders.sh000300!
  return { time: bar.time, market, index_orders, hs300_net: hs300.inflow - hs300.outflow }
}
