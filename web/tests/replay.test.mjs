import assert from 'node:assert/strict'
import test from 'node:test'
import { etfOverlay } from '../src/etf/etf.ts'
import { matchingHs300 } from '../src/market/funding.ts'
import { canReplay, replayNotices, replaySnapshot, replayTimes } from '../src/playback/replay.ts'

const points = [
  { time: '09:31', price: 102 },
  { time: '11:30', price: 99 },
  { time: '13:01', price: 104 },
]
const source = {
  trade_date: '2026-12-14',
  quotes: { sh000001: { symbol: 'sh000001', previous_close: 100, price: 104, points } },
  breadth: { points: [{ time: '11:30', movers: { up: 25, down: 50 } }], movers: { up: 100, down: 0 } },
  funding: { points: [{ time: '09:32', market: { main_net: 20 } }], current: { main_net: 99 } },
  turnover: { points: [{ time: '11:30', total: 30 }] },
  stocks: { stock: { previous_close: 100, price: 104, points, amount: 2e8, turnover_pct: 4 } },
  anomalies: { items: [{ time: '11:30:00', symbol: 'stock' }, { time: '13:00:10' }], history_cursor: 'next' },
}

test('replay joins available minutes, skips lunch and clips the daily turnover series', () => {
  assert.deepEqual(replayTimes(source), ['09:31', '09:32', '11:30', '13:01'])
  const noon = replaySnapshot(source, '11:30')
  assert.equal(noon.quotes.sh000001.price, 99)
  assert.equal(noon.quotes.sh000001.change_pct, -1)
  assert.equal(noon.breadth.movers.up, 25)
  assert.equal(noon.funding.current.main_net, 20)
  assert.equal(noon.turnover.points.length, 1)
  assert.equal(noon.anomalies.items.length, 1)
  assert.equal(noon.stocks.stock.change_pct, -1)
  assert.equal(noon.stocks.stock.amount, null)
  assert.equal(noon.stocks.stock.turnover_pct, null)
  assert.equal(noon.anomalies.history_cursor, null)
  assert.equal(replaySnapshot(source, '13:01').anomalies.items.length, 2)
  const opening = replaySnapshot(source, '09:31')
  assert.equal(opening.quotes.sh000001.change, 2)
  assert.equal(opening.breadth.movers, null)
  assert.equal(opening.funding.current, null)
  assert.deepEqual(opening.turnover.points, [])
  assert.equal(source.quotes.sh000001.points.length, 3)
})

test('资金回放只在收盘时采用复盘汇总，缺口不补点，也不混用沪深 300 净额', () => {
  const morning = { time: '11:30', market: { main_net: 20 }, hs300_net: 8 }
  const funding = { ...source.funding, points: [morning], feed: { as_of: '2026-12-14T15:00:00+08:00' } }
  const day = { ...source, funding }
  const noon = replaySnapshot(day, '11:30').funding
  assert.equal(noon.current.main_net, 20)
  assert.equal(matchingHs300(noon, source.trade_date), 8)
  const close = replaySnapshot(day, '15:00').funding
  assert.equal(close.current.main_net, 99)
  assert.equal(matchingHs300(close, source.trade_date), undefined)
  assert.deepEqual(close.points, [morning])
  assert.equal(replaySnapshot({ ...day, funding: { ...funding, current: null } }, '15:00').funding.current, null)
})

const rows = [
  ['sh510300', '沪深300'],
  ['sh588080', '科创50'],
].map(([symbol, name]) => ({
  target: { symbol, name, kind: 'etf' },
  latest: 7,
  hits: [0, 1, 2, 3, 7].map(index => ({ index, minutes: Math.min(index + 1, 3), amount: 3e8, ratio: 6 })),
}))

test('replay clips ongoing ETF bands and detail cutoff to the current minute', () => {
  const confirmed = etfOverlay(source.trade_date, rows, true, '09:33')
  assert.equal(confirmed.bands.length, 1)
  assert.equal(confirmed.hits.get('09:33')[0].until, '09:33')
  assert.equal(confirmed.hits.has('09:34'), false)
  assert.equal(confirmed.hits.get('09:31')[0].episode.end.time, '09:33')
  assert.equal(etfOverlay(source.trade_date, rows).hits.get('09:31')[0].episode.end.time, '09:34')
})

test('playback shows each ETF once per episode, including simultaneous starts and replays', () => {
  const notices = time => replayNotices(etfOverlay(source.trade_date, rows, true, time), time)
  assert.deepEqual(notices('09:32'), [])
  const first = notices('09:31')
  assert.deepEqual(
    first.map(item => item.name),
    ['09:31 · 沪深300', '09:31 · 科创50'],
  )
  assert.deepEqual(
    first.map(item => item.tag),
    ['回放', '回放'],
  )
  assert.equal(first[0].speech, '回放，沪深300，明显放量')
  assert.match(first[0].event, /近1分钟成交3.00亿元/)
  assert.deepEqual(notices('09:34'), [])
  assert.equal(notices('09:38').length, 2)
  assert.deepEqual(notices('09:31'), first)
})

test('replay availability requires distinct trading minutes and stops after the second', () => {
  const one = { ...source, quotes: {}, funding: { points: [] } }
  assert.equal(canReplay(one), false)
  assert.equal(
    canReplay({
      ...source,
      get funding() {
        return {
          get points() {
            throw Error('unneeded')
          },
        }
      },
    }),
    true,
  )
})

test('replay derives unchanged counts from the same session and clips archived overseas quotes', () => {
  const day = {
    ...source,
    breadth: { ...source.breadth, movers: { up: 40, down: 40 }, flat: 3 },
    quotes: { ...source.quotes, N225: { symbol: 'N225', previous_close: 100, points } },
  }
  const mid = replaySnapshot(day, '11:30')
  assert.equal(mid.breadth.flat, 8)
  assert.equal(mid.quotes.N225.price, 99)
  assert.equal(replaySnapshot(day, '09:31').breadth.flat, null)
  assert.equal(replaySnapshot(source, '11:30').breadth.flat, null)
})

test('breadth at the morning close includes its last normalized bar', () => {
  const day = { ...source, breadth: { movers: { up: 45, down: 50 }, flat: 5, points: [{ time: '11:30', movers: { up: 40, down: 45 } }] } }
  assert.equal(replaySnapshot(day, '11:30').breadth.flat, 15)
  assert.equal(replaySnapshot(day, '11:29').breadth.flat, null)
})

test('ETF replay keeps the summary within the speech limit and retains individual history details', () => {
  const funds = Array.from({ length: 11 }, (_, i) => ({
    ...rows[0],
    target: { name: '宽基' + i, symbol: 'sh' + (510300 + i), kind: 'etf' },
  }))
  const starts = Object.fromEntries(funds.map(fund => [fund.target.symbol, 0]))
  const surge = { index: 0, end: 2, starts, benchmarks: ['沪深300', '上证50', '中证500', '中证1000'] }
  const overlay = etfOverlay(source.trade_date, funds, true, '09:31', [surge])
  const items = replayNotices(overlay, '09:31')
  assert.equal(items.length, 12)
  assert.ok(items.slice(0, -1).every(item => item.quiet === 'merged'))
  assert.equal(items.at(-1).speech, '回放，11只宽基ETF同步放量！')
  assert.match(items.at(-1).event, /中证1000/)
  assert.deepEqual(replayNotices(overlay, '09:32'), [])
})
