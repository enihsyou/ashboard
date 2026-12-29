import assert from 'node:assert/strict'
import test from 'node:test'
import {
  RuleBatch,
  batchScopes,
  formatRecipeSummary,
  hasBatchRecipe,
  isBatchRecipe,
  removeRuleChip,
  toggleRuleChip,
} from '../src/alerts/alert-batch.ts'
import { anomalyLabels } from '../src/alerts/anomaly-types.ts'
import { AlertBook, flipRuleLabel, validRules } from '../src/alerts/alert-book.ts'
import { indexTargets, marketTargets } from '../src/alerts/target-catalog.ts'
import { subscriptionPlan } from '../src/market/subscription-plan.ts'
import { parseConfig, serializeConfig } from '../src/config/config-transfer.ts'

const stock = { symbol: 'sh600000', name: '浦发银行', kind: 'stock' }
const stock2 = { symbol: 'sz000001', name: '平安银行', kind: 'stock' }
const fund = { symbol: 'sh510300', name: '沪深300ETF', kind: 'etf' }
const watch = [stock, fund]
const batch = (rules, targets) => RuleBatch.selected(new AlertBook(rules, watch), targets)
const stockRows = (book, hidden = []) => batchScopes(book, hidden).find(scope => scope.key === 'stock').rows

test('batchScopes groups stocks, ETFs, indexes and market with chips and detached markers', () => {
  const detachedRule = { id: 'gain-detached', target: stock2, kind: 'gain', enabled: true, threshold: 5, minutes: 1 }
  const priceRule = { id: 'above-1', target: stock, kind: 'above', enabled: false, threshold: 12.5, minutes: 1 }
  const flowRule = {
    id: 'flow-1',
    target: { symbol: 'funding', name: '主力净流入', kind: 'funding' },
    kind: 'flow',
    enabled: true,
    threshold: 5,
    minutes: 5,
  }
  const fundPrice = { ...priceRule, id: 'above-etf', target: fund, threshold: 4.071 }
  const scopes = batchScopes(new AlertBook([detachedRule, priceRule, flowRule, fundPrice], watch), [])
  assert.deepEqual(
    scopes.map(scope => scope.key),
    ['market', 'index', 'stock', 'etf'],
  )
  assert.deepEqual(
    scopes.map(scope => [scope.supportsDailyBreakout, scope.supportsAnomaly]),
    [
      [false, false],
      [true, false],
      [true, true],
      [true, false],
    ],
  )
  assert.equal(batchScopes(new AlertBook([], watch), anomalyLabels)[2].supportsAnomaly, false)

  const marketRows = scopes[0].rows
  assert.deepEqual(
    marketRows.map(row => row.target.symbol),
    marketTargets.map(target => target.symbol),
  )
  assert.deepEqual(
    marketRows[0].chips.map(chip => [chip.label, chip.value]),
    [['5分流速', '5亿/分']],
  )

  const stockRows = scopes[2].rows
  assert.equal(stockRows.length, 2)
  assert.equal(stockRows[0].watched, true)
  assert.equal(stockRows[0].configured, true)
  assert.deepEqual(
    stockRows[0].chips.map(chip => [chip.label, chip.value, chip.enabled, chip.removable]),
    [
      ['上穿', '12.50', false, true],
      ['异动', undefined, true, false],
    ],
  )
  assert.equal(stockRows[1].watched, false)
  assert.equal(stockRows[1].configured, true)
  assert.deepEqual(
    stockRows[1].chips.map(chip => [chip.label, chip.value, chip.removable]),
    [['日涨', '5%', true]],
  )

  const etfRow = scopes[3].rows[0]
  assert.equal(etfRow.chips.length, 1)
  assert.equal(etfRow.chips[0].label, '上穿')
  assert.equal(etfRow.chips[0].value, '4.071')
  assert.equal(etfRow.chips[0].removable, true)
})

test('toggleRuleChip pauses and resumes rules and preserves anomaly filters; removeRuleChip deletes cleanly', () => {
  const filteredAnomaly = {
    id: 'anomaly-sh600000',
    target: stock,
    kind: 'anomaly',
    enabled: true,
    excludedTypes: ['高位回落'],
    threshold: 0,
    minutes: 1,
  }
  const gain = { id: 'gain-1', target: stock, kind: 'gain', enabled: true, threshold: 4, minutes: 1 }
  const rules = [gain, filteredAnomaly]
  const book = new AlertBook(rules, watch)
  const chips = stockRows(book)[0].chips

  const pausedGain = toggleRuleChip(book, chips[0])
  assert.equal(pausedGain[0].enabled, false)

  const pausedAnomaly = toggleRuleChip(book, chips[1])
  assert.equal(pausedAnomaly[1].enabled, false)
  assert.deepEqual(pausedAnomaly[1].excludedTypes, ['高位回落'])

  // Toggling default watched anomaly creates a disabled row; toggling back drops the redundant row.
  const implicit = new AlertBook([], watch)
  const defaultChip = stockRows(implicit)[0].chips[0]
  const muted = toggleRuleChip(implicit, defaultChip)
  assert.equal(muted.length, 1)
  assert.equal(muted[0].enabled, false)
  const paused = new AlertBook(muted, watch)
  const resumedChip = stockRows(paused)[0].chips[0]
  assert.deepEqual(toggleRuleChip(paused, resumedChip), [])

  // Removing a regular chip removes only that rule.
  assert.deepEqual(removeRuleChip(book, chips[0]), [filteredAnomaly])
})

test('RuleBatch supports append deduplication, replace without touching price alerts, and remove', () => {
  const priceRule = { id: 'above-1', target: stock, kind: 'above', enabled: true, threshold: 12, minutes: 1 }
  const oldGain = { id: 'gain-old', target: stock, kind: 'gain', enabled: true, threshold: 3, minutes: 1 }
  const fundPrice = { ...priceRule, id: 'above-etf', target: fund, threshold: 4.071 }
  const recipe = { newHigh: [1, 5], gain: 4, loss: 4, rise: { minutes: 5, threshold: 2 }, flip: true }

  const appended = batch([priceRule, oldGain, fundPrice], [stock, fund]).apply(recipe, 'append')
  assert.ok(validRules(appended))
  // Repeated append is idempotent.
  assert.deepEqual(batch(appended, [stock, fund]).apply(recipe, 'append'), appended)
  // Both oldGain (3%) and new gain (4%) coexist in append mode; priceRule and fundPrice survive.
  assert.deepEqual(
    appended.filter(rule => rule.target.symbol === stock.symbol && rule.kind === 'gain').map(rule => rule.threshold),
    [3, 4],
  )
  assert.ok(appended.some(rule => rule.id === priceRule.id))
  assert.ok(appended.some(rule => rule.id === fundPrice.id))

  // Replace overwrites same-kind rules but keeps absolute price & ETF price untouched.
  const replaced = batch(appended, [stock, fund]).apply({ gain: 6, newHigh: [20] }, 'replace')
  assert.ok(validRules(replaced))
  assert.deepEqual(
    replaced.filter(rule => rule.target.symbol === stock.symbol && rule.kind === 'gain').map(rule => rule.threshold),
    [6],
  )
  assert.deepEqual(replaced.find(rule => rule.target.symbol === stock.symbol && rule.kind === 'newHigh').periods, [20])
  assert.ok(replaced.some(rule => rule.id === priceRule.id))
  assert.ok(replaced.some(rule => rule.id === fundPrice.id))

  // Transfer round-trip and subscriptions remain clean.
  const restored = parseConfig(serializeConfig({ rules: replaced }))
  assert.deepEqual(restored.rules, replaced)
  assert.deepEqual(subscriptionPlan(new AlertBook(restored.rules, watch)).symbols, [fund.symbol, stock.symbol])

  // Remove drops selected periods/kinds without touching unrelated rules.
  const mergedHigh = batch(replaced, [stock]).apply({ newHigh: [1] }, 'append')
  assert.deepEqual(mergedHigh.find(rule => rule.target.symbol === stock.symbol && rule.kind === 'newHigh').periods, [1, 20])
  const removed20 = batch(mergedHigh, [stock]).apply({ newHigh: [20], gain: 1, flip: true }, 'remove')
  assert.ok(validRules(removed20))
  const remainingHigh = removed20.find(rule => rule.target.symbol === stock.symbol && rule.kind === 'newHigh')
  assert.equal('periods' in remainingHigh, false)
  assert.equal(
    removed20.some(rule => rule.target.symbol === stock.symbol && rule.kind === 'gain'),
    false,
  )
  assert.equal(
    removed20.some(rule => rule.target.symbol === stock.symbol && rule.kind === 'flip'),
    false,
  )
  assert.ok(removed20.some(rule => rule.id === priceRule.id))
})

test('RuleBatch respects target capabilities for market targets', () => {
  const scopes = batchScopes(new AlertBook([], []), [])
  const marketRows = scopes.find(scope => scope.key === 'market').rows.map(row => row.target)
  const rules = batch([], marketRows).apply(
    {
      newHigh: [1, 5],
      newLow: [1, 20],
      flip: true,
      gain: 4,
      anomaly: true,
    },
    'append',
  )
  assert.ok(validRules(rules))
  // Market targets stay intraday (no periods key), skip unsupported gain/anomaly, and support all three switches.
  assert.ok(rules.every(rule => !('periods' in rule)))
  assert.equal(
    rules.some(rule => rule.kind === 'gain' || rule.kind === 'anomaly'),
    false,
  )
  assert.deepEqual(
    batchScopes(new AlertBook(rules, []), [])[0].rows[0].chips.map(chip => chip.label),
    ['日内高', '日内低', '正负反转'],
  )
  assert.deepEqual(
    batchScopes(new AlertBook(rules, []), [])[0].rows[1].chips.map(chip => chip.label),
    ['上涨新高', '上涨新低', '涨跌反超'],
  )
  assert.equal(flipRuleLabel(marketTargets[0]), '正负反转')
  assert.equal(flipRuleLabel(marketTargets[1]), '涨跌反超')
  assert.equal(flipRuleLabel(indexTargets[0]), '涨跌反转')
  assert.equal(flipRuleLabel(stock), '涨跌反转')
  assert.equal(flipRuleLabel(fund), '涨跌反转')
  assert.deepEqual(parseConfig(serializeConfig({ rules })).rules, rules)
})

test('RuleBatch pauses, resumes and wipes selected targets', () => {
  const gain = { id: 'gain', kind: 'gain', target: stock, enabled: true, minutes: 1, threshold: 4 }
  const high = { id: 'high', kind: 'newHigh', target: stock, enabled: true, minutes: 1, threshold: 0, periods: [1, 20] }
  const fundGain = { ...gain, target: fund, id: 'fund-gain' }
  const rules = [gain, high, fundGain]
  const paused = batch(structuredClone(rules), [stock]).setEnabled(false)
  assert.ok(validRules(paused))
  assert.deepEqual(
    paused.filter(r => r.kind !== 'anomaly'),
    [{ ...gain, enabled: false }, { ...high, enabled: false }, fundGain],
  )
  assert.deepEqual(
    paused.filter(r => r.kind === 'anomaly').map(r => [r.target.symbol, r.enabled]),
    [['sh600000', false]],
  )

  const resumed = batch(paused, [stock]).setEnabled(true)
  assert.deepEqual(resumed, rules)

  const cleared = batch(resumed, [stock, fund]).clear()
  assert.ok(validRules(cleared))
  assert.equal(cleared.length, 1)
  assert.equal(cleared[0].kind, 'anomaly')
  assert.equal(cleared[0].target.symbol, stock.symbol)
  assert.equal(cleared[0].enabled, false)
})

test('watchTemplate validation and summary formatting accept valid recipes and reject bad inputs', () => {
  assert.equal(isBatchRecipe({}), true)
  assert.equal(hasBatchRecipe({}), false)
  const recipe = { newHigh: [1, 5], flip: true, gain: 4, rise: { minutes: 5, threshold: 2 }, anomaly: false }
  assert.equal(isBatchRecipe(recipe), true)
  assert.equal(hasBatchRecipe(recipe), true)
  assert.deepEqual(formatRecipeSummary(recipe), ['日内/5日高', '涨跌反转', '日涨 4%', '5分涨 2%', '关异动'])

  for (const bad of [
    null,
    [],
    { above: 10 },
    { gain: 0 },
    { gain: -1 },
    { newHigh: [] },
    { newHigh: [1, 1] },
    { rise: { minutes: 99, threshold: 2 } },
  ]) {
    assert.equal(isBatchRecipe(bad), false)
  }
})

test('pausing the last detached anomaly rule keeps its row and ID until explicitly deleted', () => {
  const rule = { id: 'saved', target: stock2, kind: 'anomaly', enabled: true, minutes: 1, threshold: 0 }
  const book = new AlertBook([rule], [])
  const chip = stockRows(book)[0].chips[0]
  const paused = toggleRuleChip(book, chip)
  assert.deepEqual(paused, [{ ...rule, enabled: false }])
  const next = new AlertBook(paused, [])
  const pausedChip = stockRows(next)[0].chips[0]
  assert.deepEqual(toggleRuleChip(next, pausedChip), [rule])
  assert.deepEqual(removeRuleChip(next, pausedChip), [])
  assert.deepEqual(batch(paused, [stock2]).apply({ anomaly: false }, 'remove'), [])
})

test('anomaly chips only count stock filters that are still visible globally', () => {
  const [first, second, third] = anomalyLabels
  const filtered = { id: 'a', target: stock, kind: 'anomaly', enabled: true, minutes: 1, threshold: 0, excludedTypes: [first, second] }
  const book = new AlertBook([filtered], watch)
  const visible = anomalyLabels.length - 2
  const chip = stockRows(book, [first, third])[0].chips[0]
  assert.equal(chip.value, `${visible - 1}/${visible}`)
  assert.equal(stockRows(book, [first, second])[0].chips[0].value, undefined)
  assert.deepEqual(stockRows(book, anomalyLabels)[0].chips, [])
  const paused = batch([filtered], [stock]).setEnabled(false)
  assert.deepEqual(batch(paused, [stock]).setEnabled(true), [filtered])
})

test('selected targets share anomaly defaults, filtering and IDs across pause, append and removal', () => {
  const other = { id: 'anomaly-' + stock.symbol, target: stock2, kind: 'gain', enabled: true, minutes: 1, threshold: 2 }
  const scope = [stock, stock2, fund]
  const paused = batch([other], scope).setEnabled(false)
  assert.ok(validRules(paused))
  assert.deepEqual(
    paused.map(rule => [rule.target.symbol, rule.kind, rule.enabled]),
    [
      [stock2.symbol, 'gain', false],
      [stock.symbol, 'anomaly', false],
    ],
  )
  assert.deepEqual(batch(paused, scope).setEnabled(true), [other])
  const all = batch(paused, scope).apply({ anomaly: true }, 'append')
  assert.deepEqual(
    all.map(rule => [rule.target.symbol, rule.kind]),
    [
      [stock2.symbol, 'gain'],
      [stock2.symbol, 'anomaly'],
    ],
  )
  assert.deepEqual(batch(all, scope).apply({ anomaly: false }, 'remove'), paused)
})

test('a batch recipe and its saved threshold chips use the same captions and values', () => {
  const recipe = { gain: 2, loss: 3.5, rise: { minutes: 3, threshold: 4 }, fall: { minutes: 9, threshold: 1 } }
  const rules = batch([], [stock]).apply(recipe, 'append')
  const { chips } = stockRows(new AlertBook(rules, []))[0]
  assert.deepEqual(
    chips.map(chip => `${chip.label} ${chip.value}`),
    formatRecipeSummary(recipe),
  )
})

test('a default template only applies to newly watched stocks and ETFs, including anomaly opt-out', () => {
  const saved = { id: 'keep', target: stock, kind: 'loss', enabled: true, minutes: 1, threshold: 2 }
  const rules = RuleBatch.addWatches([saved], [stock2, fund], { gain: 4, anomaly: false })
  assert.ok(validRules(rules))
  assert.equal(rules[0], saved)
  assert.deepEqual(
    rules.slice(1).map(rule => [rule.target.symbol, rule.kind, rule.enabled]),
    [
      [stock2.symbol, 'anomaly', false],
      [stock2.symbol, 'gain', true],
      [fund.symbol, 'gain', true],
    ],
  )
  assert.deepEqual(RuleBatch.addWatches([], [stock2], { anomaly: true }), [])
  assert.equal(RuleBatch.addWatches(rules, [], { gain: 2 }), rules)
  assert.equal(RuleBatch.addWatches(rules, [stock2], {}), rules)
})

test('the stock editor and batch manager share paused overrides across config transfers', () => {
  const saved = { id: 'saved', target: stock2, kind: 'anomaly', enabled: true, minutes: 1, threshold: 0 }
  const paused = batch([saved], [stock2]).setAnomaly({ enabled: false, excludedTypes: [] })
  assert.deepEqual(paused, [{ ...saved, enabled: false }])
  const { rules } = parseConfig(serializeConfig({ rules: paused }))
  const book = new AlertBook(rules, watch)
  const chip = stockRows(book).find(row => row.target.symbol === stock2.symbol).chips[0]
  assert.deepEqual(toggleRuleChip(book, chip), [saved])
  assert.deepEqual(subscriptionPlan(book).symbols, [])

  const excludedTypes = [anomalyLabels[0]]
  const filtered = batch(rules, [stock2]).setAnomaly({ enabled: true, excludedTypes })
  assert.deepEqual(batch(filtered, [stock2]).setEnabled(false), [{ ...saved, enabled: false, excludedTypes }])
  const occupied = { ...saved, id: 'anomaly-' + stock.symbol, kind: 'gain', threshold: 2 }
  const muted = batch([occupied], [stock]).setAnomaly({ enabled: false, excludedTypes: [] })
  assert.ok(validRules(muted))
  assert.deepEqual(batch(muted, [stock]).setAnomaly({ enabled: true, excludedTypes: [] }), [occupied])
})
