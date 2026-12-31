import assert from 'node:assert/strict'
import test from 'node:test'
import { advanceSimulation, createSimulation } from '../src/simulation/simulated-market.ts'
import { mainlandIndexes } from '../src/market/index-catalog.ts'
import { forecastTurnover, turnoverByTime } from '../src/market/turnover.ts'

const date = '2026-12-15'

test('simulation starts from quoted closes with offline defaults and no live history', () => {
  const source = {
    quotes: { sz399001: { symbol: 'sz399001', price: 11000, previous_close: 10999.12, points: [{ time: '10:00' }] } },
    anomalies: { items: [{ id: 'live' }] },
  }
  const start = createSimulation(date, source)
  assert.deepEqual(
    Object.values(start.quotes).map(q => q.symbol),
    mainlandIndexes.map(q => q.symbol),
  )
  assert.equal(start.quotes.sz399001.price, 10999.12)
  assert.ok(Object.values(start.quotes).every(q => q.price === q.previous_close && q.price > 0 && !q.points.length))
  assert.deepEqual(start.anomalies.items, [])
  assert.equal(start.phase, 'preopen')
})

test('direction moves all four quotes from the last tick and leaves the previous snapshot intact', () => {
  const start = createSimulation(date)
  const up = advanceSimulation(start, 'up')
  const down = advanceSimulation(up, 'down')
  assert.equal(start.turnover.points.length, 0)
  assert.equal(up.turnover.points.length, 1)
  assert.equal(down.turnover.points.length, 2)
  for (const [i, quote] of Object.entries(down.quotes)) {
    const opening = up.quotes[i].points[0]
    assert.deepEqual(opening, { time: '09:30', price: opening.price, high: opening.price, low: opening.price })
    assert.ok(quote.points[1].amount > 0)
    assert.ok(up.quotes[i].price > start.quotes[i].price)
    assert.ok(quote.price < up.quotes[i].price)
    assert.equal(quote.points.at(-1).price, quote.price)
    assert.equal(quote.change_pct, (quote.change / quote.previous_close) * 100)
    assert.ok(Number.isFinite(quote.points.at(-1).leading_value))
    assert.ok(Number.isFinite(quote.points.at(-1).momentum))
    assert.ok(Number.isFinite(down.index_funding[quote.symbol].main_net))
    assert.ok(Number.isFinite(down.index_funding[quote.symbol].main_buy_net))
    assert.ok(down.funding.points.at(-1).index_orders[quote.symbol].amount > 0)
  }
  const reset = createSimulation(date, down)
  assert.deepEqual(reset, start)
})

test('simulated turnover uses the same complete previous session from the first comparable minute through lunch', () => {
  let snapshot = createSimulation(date)
  const forecast = () => {
    const { turnover, comparisonPoints, phase } = snapshot
    const points = turnoverByTime(turnover.points, comparisonPoints, turnover.feed.as_of)
    return forecastTurnover(phase, points.get(turnover.points.at(-1)?.time), points)?.total
  }
  snapshot = advanceSimulation(snapshot, 'up')
  assert.equal(forecast(), undefined)
  snapshot = advanceSimulation(snapshot, 'down')
  assert.ok(forecast() > snapshot.turnover.points.at(-1).total)
  const previous = snapshot.comparisonPoints
  assert.equal(previous.at(-1).time, '15:00')
  while (snapshot.phase === 'open') snapshot = advanceSimulation(snapshot, 'random')
  assert.equal(snapshot.phase, 'break')
  assert.equal(snapshot.comparisonPoints, previous)
  assert.ok(forecast() > snapshot.turnover.points.at(-1).total)
  assert.deepEqual(createSimulation(date, snapshot).comparisonPoints, [])
})

test('a random trading day advances in sync across lunch and stops at close', () => {
  let snapshot = createSimulation(date)
  for (let i = 0; i <= 240; i++) {
    const before = snapshot.turnover.points.at(-1)?.total ?? 0
    snapshot = advanceSimulation(snapshot, 'random')
    const bar = snapshot.turnover.points.at(-1)
    assert.equal(bar.total, before + bar.minute)
    assert.ok(bar.total > before)
    assert.equal(snapshot.breadth.points.at(-1).time, bar.time)
    assert.equal(snapshot.funding.points.at(-1).time, bar.time)
    assert.equal(snapshot.breadth.movers.up + snapshot.breadth.movers.down + snapshot.breadth.flat, 5200)
    assert.ok(Object.values(snapshot.quotes).every(q => q.points.at(-1).time === bar.time))
    if (i === 120) assert.equal(snapshot.phase, 'break')
  }
  const times = snapshot.turnover.points.map(p => p.time)
  assert.equal(times[0], '09:30')
  assert.deepEqual(times.slice(120, 122), ['11:30', '13:01'])
  assert.equal(times.at(-1), '15:00')
  assert.equal(snapshot.phase, 'closed')
  assert.equal(advanceSimulation(snapshot, 'up'), snapshot)
})
