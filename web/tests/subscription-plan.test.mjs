import assert from 'node:assert/strict'
import test from 'node:test'
import { AlertBook } from '../src/alert-book.ts'
import { subscriptionPlan } from '../src/subscription-plan.ts'
import { indexTargets, marketTargets } from '../src/target-catalog.ts'
import { etfRule } from '../src/etf.ts'

const watched = { symbol: 'sz000001', kind: 'stock', name: '平安银行' }
const detached = { symbol: 'sh600000', kind: 'stock', name: '浦发银行' }
const fund = etfRule('sh510300', '沪深300ETF')
const rule = (target, kind, periods) => ({ target, kind, id: target.symbol + kind, enabled: true, minutes: 1, threshold: 0, periods })

test('rankings, anomalies, watchlist, PiP and active alerts share only the feeds they consume', () => {
  const high = rule(detached, 'newHigh', [1, 5])
  const speed = { ...rule(detached, 'rise'), threshold: 1 }
  const book = new AlertBook([
    high, speed, fund, rule(fund.target, 'flip'), rule(indexTargets[0], 'newLow', [10]),
    rule(marketTargets[1], 'newLow'), { ...rule(marketTargets[0], 'flow'), threshold: 2 },
    { ...rule(watched, 'newLow', [5]), enabled: false },
    { ...rule(watched, 'anomaly'), enabled: false },
  ], [watched])
  const views = [
    { source: 'rankings', symbol: 'sh600519' }, { source: 'anomalies', symbol: 'sh600519' },
    { source: 'anomalies', symbol: detached.symbol }, { source: 'watchlist', symbol: watched.symbol },
    { source: 'pip', symbols: [watched.symbol, 'sz300750', fund.target.symbol], visible: [watched.symbol, fund.target.symbol] },
  ]
  const plan = subscriptionPlan(book, views)
  assert.deepEqual(plan.symbols, ['sh510300', 'sh600000', 'sz000001', 'sz300750'])
  assert.deepEqual(plan.series, new Set([detached.symbol, 'sh600519', watched.symbol, fund.target.symbol]))
  assert.deepEqual(plan.daily, new Set([detached.symbol, indexTargets[0].symbol]))
  assert.deepEqual(plan.history, new Map([[detached.symbol, [high, speed]]]))
  assert.deepEqual(plan.charts, new Set([indexTargets[0].symbol, 'breadth', 'funding']))
  assert.equal(plan.etfSymbols, fund.target.symbol)
  assert.ok(plan.indexes && plan.breadth && plan.funding)
  const background = subscriptionPlan(book)
  assert.deepEqual(background.symbols, [fund.target.symbol, detached.symbol])
  assert.deepEqual(background.series, new Set([detached.symbol]))
  assert.equal(background.book.anomalies.get(watched.symbol).enabled, false)
})

test('a watchlist alone needs no personalized stream and a volume rule needs only closed minutes', () => {
  const plan = subscriptionPlan(new AlertBook([fund], [watched, fund.target]))
  assert.deepEqual(plan.symbols, [])
  assert.equal(plan.series.size + plan.daily.size + plan.charts.size, 0)
  assert.equal(plan.etfSymbols, fund.target.symbol)
})
