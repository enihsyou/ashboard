import { beijingTime, tradingSessions } from './charts/geometry.ts'
import type { Feed, IndexFunding, MarketSnapshot, TurnoverPoint } from './contract'
import { mainlandIndexes } from './index-catalog.ts'

const baseline: Record<string, number> = {
  sh000001: 4000, sz399001: 13000, sz399006: 3000, sh000688: 1400,
}

export type SimulatedMarket = MarketSnapshot & { comparisonPoints: TurnoverPoint[] }

export function createSimulation(date: string, source?: MarketSnapshot): SimulatedMarket {
  const feed: Feed = { status: 'live', scope: null, as_of: null }
  return {
    previous_trade_date: null, comparisonPoints: [],
    source: 'simulation', trade_date: date, generated_at: date + 'T09:30:00+08:00', phase: 'preopen',
    indexes: mainlandIndexes.map(({ symbol, name }) => {
      const close = source?.indexes.find(quote => quote.symbol === symbol)?.previous_close ?? baseline[symbol]!
      return {
        symbol, name, market: symbol.startsWith('sh') ? '沪' : '深', currency: 'CNY',
        previous_close: close, price: close, change: 0, change_pct: 0,
        feed, chart_feed: feed, chart_state: 'ready', points: [], sessions: [[570, 690], [780, 900]],
      }
    }),
    apac: [], index_funding: null,
    breadth: {
      feed, up: null, down: null, flat: null, limit_up: null, limit_down: null,
      points: [], points_state: 'ready',
    },
    turnover: { feed, points: [] },
    funding: { feed, current: null, points: [], source: null },
    stock_quotes: {},
    rankings: { feed, rising: [], falling: [], rising_state: 'ready', falling_state: 'ready' },
    anomalies: { feed, trade_date: date, items: [], history_cursor: null },
  }
}

const random = (min: number, max: number) => min + (max - min) * Math.random()
const roundPrice = (value: number) => Math.round(value * 100) / 100
const flow = (previous?: number | null) => (previous ?? 0) + Math.round(random(-5e8, 5e8))

export function advanceSimulation(current: SimulatedMarket, direction: 'up' | 'down' | 'random'): SimulatedMarket {
  if (current.phase === 'closed') return current

  const index = current.turnover.points.length
  // 11:30 与 13:00 共用横坐标，午后第一个新点为 13:01。
  const time = beijingTime(570 + index + (index > tradingSessions.mainland.morningMinutes ? 90 : 0))
  const generated_at = current.trade_date + 'T' + time + ':00+08:00'
  const phase = time === tradingSessions.mainland.close ? 'closed' : time === '11:30' ? 'break' : 'open'
  const feed: Feed = { status: phase === 'closed' ? 'closed' : 'live', scope: null, as_of: generated_at }

  const last = current.turnover.points.at(-1)
  const minute = Math.round(random(3e9, 14e9))
  const turnover = {
    time, minute, total: (last?.total ?? 0) + minute,
    minute_change: last?.minute == null || time === '13:01' ? null : minute - last.minute,
  }
  const comparisonMinute = Math.round(random(3e9, 14e9))
  const comparison = { time, minute: comparisonMinute, minute_change: null,
    total: (current.comparisonPoints.at(-1)?.total ?? 0) + comparisonMinute }
  const shanghai = Math.round(minute * random(.32, .48))
  const amounts: Record<string, number> = {
    sh000001: shanghai, sz399001: minute - shanghai,
    sh000688: Math.round(shanghai * random(.08, .25)), sz399006: Math.round((minute - shanghai) * random(.2, .45)),
  }
  const indexFunding: Record<string, IndexFunding> = {}
  const indexes = current.indexes.map(quote => {
    const close = quote.previous_close!
    const rising = direction === 'random' ? Math.random() < .5 : direction === 'up'
    const step = (rising ? 1 : -1) * close * random(.0001, .0012)
    const price = roundPrice(quote.price! + step)
    const change = roundPrice(price - close)
    const lastPoint = quote.points.at(-1)
    const leading = (lastPoint?.leading_value ?? close) + step * .75 + close * random(-.0006, .0006)
    const point = {
      time, price, leading_value: roundPrice(leading), amount: amounts[quote.symbol]!,
      momentum: roundPrice((lastPoint?.momentum ?? 0) * .7 + step),
    }
    const prior = current.index_funding?.[quote.symbol]
    indexFunding[quote.symbol] = { main_net: flow(prior?.main_net), main_buy_net: flow(prior?.main_buy_net) }
    return { ...quote, feed, chart_feed: feed, price, change, change_pct: change / close * 100, points: [...quote.points, point] }
  })

  const up = Math.min(4900, Math.max(100, (current.breadth.up ?? 2500) + Math.round(random(-200, 200))))
  const flat = Math.round(random(50, 180))
  const down = 5200 - up - flat
  const previous = current.funding.current
  const super_large_net = flow(previous?.super_large_net)
  const large_net = flow(previous?.large_net)
  const main_net = super_large_net + large_net
  const medium_net = flow(previous?.medium_net)
  const funding = { super_large_net, large_net, main_net, medium_net, small_net: -main_net - medium_net }

  return {
    ...current, generated_at, phase, indexes, index_funding: indexFunding,
    turnover: { feed, points: [...current.turnover.points, turnover] },
    comparisonPoints: [...current.comparisonPoints, comparison],
    breadth: { ...current.breadth, feed, up, down, flat, points: [...current.breadth.points, { time, up, down, limit_up: null, limit_down: null }] },
    funding: { ...current.funding, feed, current: funding, points: [...current.funding.points, { time, ...funding }] },
  }
}
