import assert from 'node:assert/strict'
import test from 'node:test'
import { AlertBook, isRule, ruleKinds, ruleSpecs } from '../src/alert-book.ts'
import { priceDecimals } from '../src/stock-catalog.ts'
import { marketTargets, breadthFlip, capabilities } from '../src/target-catalog.ts'
import { subscriptionPlan } from '../src/subscription-plan.ts'
import { etfRule } from '../src/etf.ts'

const stock = { symbol: 'sh600000', name: '浦发银行', kind: 'stock' }
const etf = { symbol: 'sh510300', name: '沪深300ETF', kind: 'etf' }

test('catalog keeps detached securities available without opting them into watchlist alerts', () => {
  const book = new AlertBook([etfRule(etf.symbol, etf.name)], [stock])
  assert.deepEqual([...book.catalog.securities.values()], [stock, etf])
  assert.deepEqual([...book.catalog.watched.values()], [stock])
  assert.equal(book.catalog.indexes.length, 4)
  assert.deepEqual([...book.catalog.market, ...book.catalog.indexes, stock, etf].map(t => priceDecimals(t.kind)),
    [2, 0, 0, 2, 2, 2, 2, 2, 3])
  assert.equal(capabilities(stock).supportsAnomaly, true)
  assert.equal(capabilities(etf).supportsAnomaly, false)
  assert.equal(capabilities(etf).supportsEtfVolume, true)
  assert.equal(capabilities(breadthFlip).supportsDailyBreakout, false)
})

test('every registered kind validates its fields and selects only its required feeds', () => {
  const expected = {
    above: 'quote', below: 'quote', gain: 'quote', loss: 'quote', rise: 'history', fall: 'history',
    flow: 'funding', newHigh: 'daily', newLow: 'daily', flip: 'quote', anomaly: 'anomalies', etf: 'etfMinutes',
  }
  assert.deepEqual(ruleKinds, Object.keys(expected))
  for (const [kind, feed] of Object.entries(expected)) {
    const target = kind === 'flow' ? marketTargets[0] : stock
    const rule = kind === 'etf' ? etfRule(etf.symbol, etf.name) : {
      kind, target, id: kind, minutes: 1, enabled: true,
      threshold: ruleSpecs[kind].batch === 'custom' ? 1 : 0,
      ...(feed === 'daily' && { periods: [1, 5] }),
    }
    assert.ok(isRule(rule), kind)
    assert.equal(isRule({ ...rule, minutes: 61 }), false)
    assert.equal(isRule({ ...rule, unexpected: 0 }), false)
    const plan = subscriptionPlan(new AlertBook([rule], []))
    assert.equal(plan.symbols.includes(stock.symbol), ['quote', 'history', 'daily'].includes(feed), kind)
    assert.equal(plan.history.has(stock.symbol), ['history', 'daily'].includes(feed), kind)
    assert.equal(plan.daily.has(stock.symbol), feed === 'daily', kind)
    assert.equal(plan.charts.has('funding'), feed === 'funding', kind)
    assert.equal(plan.book.anomalies.has(stock.symbol), feed === 'anomalies', kind)
    assert.equal(plan.etfSymbols, feed === 'etfMinutes' ? etf.symbol : '', kind)
  }
})
