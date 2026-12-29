import assert from 'node:assert/strict'
import test from 'node:test'
import { AlertBook, isRule, ruleKinds } from '../src/alerts/alert-book.ts'
import { priceDecimals } from '../src/securities/security-catalog.ts'
import { marketTargets, capabilities } from '../src/alerts/target-catalog.ts'
import { subscriptionPlan } from '../src/market/subscription-plan.ts'

const stock = { symbol: 'sh600000', name: '浦发银行', kind: 'stock' }
const etf = { symbol: 'sh510300', name: '沪深300ETF', kind: 'etf' }

test('catalog keeps detached securities available without opting them into watchlist alerts', () => {
  const book = new AlertBook([{ id: 'flip', target: etf, kind: 'flip', enabled: true, minutes: 1, threshold: 0 }], [stock])
  assert.deepEqual([...book.catalog.securities.values()], [stock, etf])
  assert.deepEqual([...book.catalog.watched.values()], [stock])
  assert.equal(book.catalog.index.length, 4)
  assert.deepEqual(
    [...book.catalog.market, ...book.catalog.index, stock, etf].map(t => priceDecimals(t.kind)),
    [2, 0, 2, 2, 2, 2, 2, 3],
  )
  assert.equal(capabilities(stock).supportsAnomaly, true)
  assert.equal(capabilities(etf).supportsAnomaly, false)
  assert.equal(capabilities(marketTargets[1]).supportsDailyBreakout, false)
})

test('every registered kind validates its fields and selects only its required feeds', () => {
  const cases = [
    ['above', 10, 'quote'],
    ['below', 10, 'quote'],
    ['gain', 3, 'quote'],
    ['loss', 3, 'quote'],
    ['rise', 2, 'history'],
    ['fall', 2, 'history'],
    ['flow', 1, 'funding'],
    ['newHigh', 0, 'daily'],
    ['newLow', 0, 'daily'],
    ['flip', 0, 'quote'],
    ['anomaly', 0, 'anomalies'],
  ]
  assert.deepEqual(new Set(ruleKinds), new Set(cases.map(([kind]) => kind)))
  for (const [kind, threshold, feed] of cases) {
    const target = kind === 'flow' ? marketTargets[0] : stock
    const rule = {
      kind,
      target,
      id: kind,
      minutes: 1,
      enabled: true,
      threshold,
      ...(feed === 'daily' && { periods: [1, 5] }),
    }
    assert.ok(isRule(rule), kind)
    assert.equal(isRule({ ...rule, threshold: threshold ? 0 : 1 }), false, kind)
    assert.equal(isRule({ ...rule, unexpected: 0 }), false, kind)
    const plan = subscriptionPlan(new AlertBook([rule], []))
    const history = feed === 'history' || feed === 'daily'
    assert.deepEqual(plan.symbols, history || feed === 'quote' ? ['sh600000'] : [], kind)
    assert.deepEqual([...plan.series], history ? ['sh600000'] : [], kind)
    assert.deepEqual([...plan.daily], feed === 'daily' ? ['sh600000'] : [], kind)
    assert.deepEqual([...plan.charts], feed === 'funding' ? ['funding'] : [], kind)
    assert.equal(plan.book.anomalies.has(stock.symbol), feed === 'anomalies', kind)
  }
})
