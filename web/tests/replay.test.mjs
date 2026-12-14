import assert from 'node:assert/strict'
import test from 'node:test'
import { etfRule } from '../src/etf.ts'
import { replayEtfs, replaySnapshot, replayTimes } from '../src/replay.ts'

const points = [{ time: '09:31', price: 102 }, { time: '11:30', price: 99 }, { time: '13:01', price: 104 }]
const source = {
  trade_date: '2026-12-14',
  indexes: [{ symbol: 'sh000001', previous_close: 100, price: 104, points }],
  apac: [],
  breadth: { points: [{ time: '11:30', up: 25, down: 50 }], up: 100, bins: [{}] },
  funding: { points: [{ time: '09:32', main_net: 20 }], current: { main_net: 99 } },
  turnover: { points: [{ time: '13:00', today: 30 }, { time: '15:00', today: null, previous: 50 }] },
  anomalies: { items: [{ time: '11:30:00' }, { time: '13:00:10' }], history_cursor: 'next' },
}

test('replay joins available minutes, skips lunch and excludes previous-only turnover', () => {
  assert.deepEqual(replayTimes(source), ['09:31', '09:32', '11:30', '13:01'])
  const noon = replaySnapshot(source, '11:30')
  assert.equal(noon.indexes[0].price, 99)
  assert.equal(noon.indexes[0].change_pct, -1)
  assert.equal(noon.breadth.up, 25)
  assert.deepEqual(noon.breadth.bins, [])
  assert.equal(noon.funding.current.main_net, 20)
  assert.equal(noon.turnover.points.length, 1)
  assert.equal(noon.anomalies.items.length, 1)
  assert.equal(noon.anomalies.history_cursor, null)
  assert.equal(replaySnapshot(source, '13:01').anomalies.items.length, 2)
  const opening = replaySnapshot(source, '09:31')
  assert.equal(opening.indexes[0].change, 2)
  assert.equal(opening.breadth.up, null)
  assert.equal(opening.funding.current, null)
  assert.deepEqual(opening.turnover.points, [])
  assert.equal(source.indexes[0].points.length, 3)
})

test('replay triggers on the first qualifying ETF window and hides future bars from the tooltip', () => {
  const rule = etfRule('sh510300', '沪深300')
  const data = { sh510300: { means: Array(5).fill(1e6),
    points: Array.from({ length: 5 }, (_, index) => ({ index, amount: 3e8 })) } }
  assert.equal(replayEtfs(data, [rule], '09:32').bands.length, 0)
  const confirmed = replayEtfs(data, [rule], '09:33')
  assert.equal(confirmed.bands.length, 1)
  assert.equal(confirmed.hits.get('09:33')[0].data.points.length, 3)
  assert.equal(confirmed.hits.has('09:34'), false)
})
