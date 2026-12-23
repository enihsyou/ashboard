import assert from 'node:assert/strict'
import test from 'node:test'
import { batchGroups, setAlerts } from '../src/alert-batch.ts'
import { normalizeRules } from '../src/alert-engine.ts'
import { alertSubscriptions } from '../src/alert-subscriptions.ts'
import { parseConfig, resolveConfig, serializeConfig } from '../src/config-transfer.ts'

const stock = { symbol: 'sh600000', name: '浦发银行', kind: 'stock' }
const fund = { symbol: 'sh510300', name: '沪深300ETF', kind: 'etf' }
const watch = [stock, fund]
const threshold = { id: 'a', symbol: stock.symbol, kind: 'above', enabled: true, threshold: 12, minutes: 1 }
const cells = rules => batchGroups(watch, rules, true).flatMap(group => group.rows.flatMap(row => row.cells))

test('bulk high column adds one rule per target, with live ETF and stock subscriptions', async t => {
  const high = cells([]).filter(cell => cell.kind === 'newHigh')
  const rules = setAlerts([], high, true)
  assert.equal(rules.length, 9)
  assert.equal(rules.find(rule => rule.symbol === fund.symbol).etfName, fund.name)
  assert.deepEqual(alertSubscriptions(rules, watch).symbols, [fund.symbol, stock.symbol])
  assert.deepEqual(setAlerts(rules, high, true), rules)
  t.mock.method(globalThis, 'fetch', async url => Response.json(url === '/api/catalog?kind=etf' ? [fund] : [stock]))
  const restored = await resolveConfig(parseConfig(serializeConfig({ rules })))
  assert.deepEqual(alertSubscriptions(restored.rules, []).symbols, [fund.symbol, stock.symbol])
  assert.equal(restored.rules.find(rule => rule.symbol === fund.symbol).etfName, fund.name)
  assert.equal(serializeConfig(restored), serializeConfig({ rules }))
  assert.deepEqual(setAlerts(rules, high, false), [])
})

test('batch and single toggles share the same saved state and respect group boundaries', () => {
  const groups = batchGroups(watch, [], true)
  assert.deepEqual(groups.map(group => group.title), ['大盘', '指数', '个股', 'ETF'])
  const fundCells = groups.at(-1).rows[0].cells
  const rules = setAlerts([], fundCells, true)
  assert.deepEqual(rules.map(rule => rule.kind), ['newHigh', 'newLow', 'flip'])
  const changed = setAlerts(rules, [{ symbol: fund.symbol, kind: 'newLow' }, { symbol: fund.symbol, kind: 'flip' }], false)
  assert.deepEqual(cells(changed).filter(cell => cell.checked && cell.kind !== 'anomaly').map(cell => cell.symbol), [fund.symbol])
  assert.deepEqual(batchGroups([], [], true).map(group => group.title), ['大盘', '指数'])
})

test('flip column merges market breadth across up and down rows and round-trips cleanly', async t => {
  const groups = batchGroups(watch, [], true)
  const market = groups[0].rows
  const upFlip = market[1].cells.find(cell => cell.kind === 'flip')
  assert.deepEqual(upFlip, { symbol: 'breadth', kind: 'flip', checked: false, partial: false, rowSpan: 2, label: '涨跌家数' })
  assert.equal(market[2].cells.find(cell => cell.kind === 'flip'), undefined)
  const flips = cells([]).filter(cell => cell.kind === 'flip')
  // Market (funding + breadth) + 4 indexes + 1 stock + 1 ETF = 8 flip targets.
  assert.equal(flips.length, 8)
  const rules = setAlerts([], flips, true)
  assert.equal(rules.length, 8)
  assert.equal(rules.find(rule => rule.symbol === 'breadth').kind, 'flip')
  const plan = alertSubscriptions(rules, watch)
  assert.equal(plan.funding, true)
  assert.equal(plan.indexes, true)
  assert.deepEqual(plan.symbols, [fund.symbol, stock.symbol])
  assert.equal(plan.history.size, 0)
  t.mock.method(globalThis, 'fetch', async url => Response.json(url === '/api/catalog?kind=etf' ? [fund] : [stock]))
  const restored = await resolveConfig(parseConfig(serializeConfig({ rules })))
  assert.equal(serializeConfig(restored), serializeConfig({ rules }))
  assert.deepEqual(setAlerts(rules, flips, false), [])
})

test('custom toggles preserve thresholds, detached rules and ETF volume settings', () => {
  const other = { ...threshold, symbol: 'sz000001', id: 'other' }
  const volume = { kind: 'etf', symbol: fund.symbol, id: 'volume' }
  const paused = { ...threshold, kind: 'below', id: 'b', threshold: 10, enabled: false }
  const rules = [threshold, paused, other, volume]
  const custom = cells(rules).filter(cell => cell.kind === 'custom')
  assert.equal(custom.length, 1)
  assert.equal(custom[0].partial, true)
  assert.deepEqual(setAlerts(rules, custom, true), [threshold, { ...paused, enabled: true }, other, volume])
  assert.deepEqual(setAlerts(rules, custom, false), [{ ...threshold, enabled: false }, paused, other, volume])
})

test('anomalies retain type filters and respect the watchlist default and global settings', () => {
  const anomaly = cells([]).filter(cell => cell.kind === 'anomaly')
  assert.equal(anomaly.length, 1)
  assert.equal(anomaly[0].checked, true)
  const muted = setAlerts([], anomaly, false)
  assert.deepEqual(setAlerts(muted, anomaly, true), [])
  const filtered = { ...muted[0], excludedTypes: ['高位回落'] }
  assert.deepEqual(setAlerts([filtered], anomaly, true), [{ ...filtered, enabled: true }])
  assert.equal(batchGroups(watch, [], false).flatMap(group => group.rows).some(row =>
    row.cells.some(cell => cell.kind === 'anomaly')), false)
})

test('market rules return to intraday and index periods survive batch toggles and transfer', async () => {
  const rules = ['funding', 'up', 'down', 'sh000001'].flatMap(symbol => [
    { ...threshold, symbol, kind: 'newHigh', periods: [1, 20] },
    { ...threshold, symbol, kind: 'newLow', periods: [5, 10] },
  ])
  const imported = parseConfig(serializeConfig({ rules })).rules
  normalizeRules(rules)
  assert.deepEqual(rules.map(rule => rule.periods), imported.map(rule => rule.periods))
  const high = cells(rules).filter(cell => cell.kind === 'newHigh' && cell.checked)
  assert.equal(high.length, 4)
  const paused = setAlerts(rules, high, false)
  const restored = await resolveConfig(parseConfig(serializeConfig({ rules: paused })))
  const saved = cells(restored.rules).filter(cell => cell.periods)
  assert.equal(saved.length, 2)
  for (const cell of saved) {
    assert.equal(cell.symbol, 'sh000001')
    assert.equal(cell.checked, cell.kind === 'newLow')
    assert.deepEqual(cell.periods, cell.checked ? [5, 10] : [1, 20])
  }
  const resumed = setAlerts(restored.rules, high, true)
  assert.equal(resumed.length, 8)
  assert.ok(resumed.every(rule => rule.enabled))
  assert.ok(resumed.filter(rule => rule.symbol !== 'sh000001').every(rule => !rule.periods))
})
