import { barTime, mainlandSession } from '../market/trading-time.ts'
import { clockSeconds } from '../market/market-time.ts'
import type { MarketView, MainlandQuote } from '../market/market-sync'
import type { Feed, IndexFunding, IndexOrders, TurnoverPoint } from '../contract'
import { mainlandIndexes } from '../market/index-catalog.ts'

const baseline: Record<string, number> = {
  sh000001: 4000,
  sz399001: 13000,
  sz399006: 3000,
  sh000688: 1400,
}

export type SimulatedMarket = Omit<MarketView, 'quotes'> & { quotes: Record<string, MainlandQuote>; comparisonPoints: TurnoverPoint[] }

export function createSimulation(date: string, source?: MarketView): SimulatedMarket {
  const feed: Feed = { state: 'live', as_of: null }
  return {
    previous_trade_date: null,
    comparisonPoints: [],
    source: 'simulation',
    trade_date: date,
    generated_at: date + 'T' + barTime(0) + ':00+08:00',
    phase: 'preopen',
    quotes: Object.fromEntries(
      mainlandIndexes.map(({ symbol, name }) => {
        const close = source?.quotes[symbol]?.previous_close ?? baseline[symbol]!
        return [
          symbol,
          {
            symbol,
            kind: 'index' as const,
            name,
            previous_close: close,
            price: close,
            change: 0,
            change_pct: 0,
            feed,
            chart_feed: feed,
            chart_state: 'ready',
            points: [],
          },
        ]
      }),
    ),
    charts: {},
    index_funding: {},
    breadth: {
      feed,
      points: [],
      points_state: 'ready',
    },
    turnover: { feed, points: [] },
    funding: { feed, current: null, points: [] },
    stocks: {},
    rankings: { feed, rising: [], falling: [], rising_state: 'ready', falling_state: 'ready' },
    anomalies: { feed, trade_date: date, items: [], history_cursor: null },
  }
}

const random = (min: number, max: number) => min + (max - min) * Math.random()
const roundPrice = (value: number) => Math.round(value * 100) / 100
const flow = (previous?: number | null) => (previous ?? 0) + Math.round(random(-5e8, 5e8))

function nextTurnover(points: TurnoverPoint[]): TurnoverPoint {
  const last = points.at(-1)
  const minute = Math.round(random(3e9, 14e9))
  return {
    time: barTime(points.length),
    minute,
    total: (last?.total ?? 0) + minute,
    minute_change: !last || points.length === mainlandSession.morningMinutes + 1 ? null : minute - last.minute,
  }
}

function previousSessionTurnover() {
  const points: TurnoverPoint[] = []
  while (points.length <= mainlandSession.duration) points.push(nextTurnover(points))
  return points
}

/** 将模拟行情推进一个交易分钟，跳过午休。到收盘后继续调用会返回原快照。 */
export function advanceSimulation(current: SimulatedMarket, direction: 'up' | 'down' | 'random'): SimulatedMarket {
  if (current.phase === 'closed') return current

  const index = current.turnover.points.length
  const turnover = nextTurnover(current.turnover.points)
  const { time, minute } = turnover
  const generated_at = current.trade_date + 'T' + time + ':00+08:00'
  const phase = time === mainlandSession.close ? 'closed' : index === mainlandSession.morningMinutes ? 'break' : 'open'
  const feed: Feed = { state: phase === 'closed' ? 'closed' : 'live', as_of: generated_at }

  const shanghai = Math.round(minute * random(0.32, 0.48))
  const amounts: Record<string, number> = {
    sh000001: shanghai,
    sz399001: minute - shanghai,
    sh000688: Math.round(shanghai * random(0.08, 0.25)),
    sz399006: Math.round((minute - shanghai) * random(0.2, 0.45)),
  }
  const indexFunding: Record<string, IndexFunding> = {}
  const index_orders: Record<string, IndexOrders> = {}
  const lastFlow = current.funding.points.at(-1)
  const sampled_at = clockSeconds(time)
  for (const [symbol, amount] of Object.entries({ ...amounts, sh000300: minute * 0.35 })) {
    const prior = lastFlow?.index_orders?.[symbol]
    index_orders[symbol] = {
      sampled_at,
      amount: (prior?.amount ?? 0) + amount,
      inflow: (prior?.inflow ?? 0) + amount * random(0.2, 0.45),
      outflow: (prior?.outflow ?? 0) + amount * random(0.2, 0.45),
    }
  }
  const quotes = Object.fromEntries(
    Object.values(current.quotes).map(quote => {
      const close = quote.previous_close!
      const rising = direction === 'random' ? Math.random() < 0.5 : direction === 'up'
      const step = (rising ? 1 : -1) * close * random(0.0001, 0.0012)
      const price = roundPrice(quote.price! + step)
      const change = roundPrice(price - close)
      const lastPoint = quote.points.at(-1)
      const leading = (lastPoint?.leading_value ?? close) + step * 0.75 + close * random(-0.0006, 0.0006)
      const point = {
        time,
        price,
        high: Math.max(price, lastPoint?.price ?? price),
        low: Math.min(price, lastPoint?.price ?? price),
        ...(index > 0 && {
          leading_value: roundPrice(leading),
          amount: amounts[quote.symbol]!,
          momentum: roundPrice((lastPoint?.momentum ?? 0) * 0.7 + step),
        }),
      }
      const prior = current.index_funding?.[quote.symbol]
      indexFunding[quote.symbol] = { main_net: flow(prior?.main_net), main_buy_net: flow(prior?.main_buy_net) }
      return [
        quote.symbol,
        { ...quote, feed, chart_feed: feed, price, change, change_pct: (change / close) * 100, points: [...quote.points, point] },
      ]
    }),
  )

  const up = Math.min(4900, Math.max(100, (current.breadth.movers?.up ?? 2500) + Math.round(random(-200, 200))))
  const flat = Math.round(random(50, 180))
  const down = 5200 - up - flat
  const movers = { up, down }
  const previous = current.funding.current
  const super_large_net = flow(previous?.super_large_net)
  const large_net = flow(previous?.large_net)
  const main_net = super_large_net + large_net
  const medium_net = flow(previous?.medium_net)
  const hs300_net = index_orders.sh000300!.inflow - index_orders.sh000300!.outflow
  const funding = { super_large_net, large_net, main_net, medium_net, small_net: -main_net - medium_net }

  return {
    ...current,
    generated_at,
    phase,
    quotes,
    index_funding: indexFunding,
    turnover: { feed, points: [...current.turnover.points, turnover] },
    comparisonPoints: index === 0 ? previousSessionTurnover() : current.comparisonPoints,
    breadth: {
      ...current.breadth,
      feed,
      movers,
      flat,
      points: [...current.breadth.points, { time, movers }],
    },
    funding: {
      ...current.funding,
      feed,
      current: funding,
      points: [...current.funding.points, { time, market: funding, hs300_net, index_orders }],
    },
  }
}
