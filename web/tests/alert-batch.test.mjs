import assert from 'node:assert/strict'
import test from 'node:test'
import {
  applyBatchRecipe, batchScopes, clearTargetsRules, formatRecipeSummary, hasBatchRecipe,
  isBatchRecipe, removeRuleChip, setAlerts, setTargetsEnabled, toggleRuleChip,
} from '../src/alert-batch.ts'
import { AlertBook, flipRuleLabel, validRules } from '../src/alert-book.ts'
import { indexTargets, marketTargets } from '../src/target-catalog.ts'
import { subscriptionPlan } from '../src/subscription-plan.ts'
import { parseConfig, serializeConfig } from '../src/config-transfer.ts'

const stock = { symbol: 'sh600000', name: '浦发银行', kind: 'stock' }
const stock2 = { symbol: 'sz000001', name: '平安银行', kind: 'stock' }
const fund = { symbol: 'sh510300', name: '沪深300ETF', kind: 'etf' }
const watch = [stock, fund]
const watchedSet = new Set(watch.map(item => item.symbol))

test('batchScopes groups stocks, ETFs, indexes and market with chips and detached markers', () => {
  const detachedRule = { id: 'gain-detached', target: stock2, kind: 'gain', enabled: true, threshold: 5, minutes: 1 }
  const priceRule = { id: 'above-1', target: stock, kind: 'above', enabled: false, threshold: 12.5, minutes: 1 }
  const flowRule = {
    id: 'flow-1', target: { symbol: 'funding', name: '主力净流入', kind: 'funding' },
    kind: 'flow', enabled: true, threshold: 5, minutes: 5,
  }
  const fundPrice = { ...priceRule, id: 'above-etf', target: fund, threshold: 4.071 }
  const scopes = batchScopes(new AlertBook([detachedRule, priceRule, flowRule, fundPrice], watch), 8)
  assert.deepEqual(scopes.map(scope => scope.key), ['market', 'index', 'stock', 'etf'])

  const marketRows = scopes[0].rows
  assert.deepEqual(marketRows.map(row => row.target.symbol), marketTargets.map(target => target.symbol))
  assert.deepEqual(marketRows[0].chips.map(chip => [chip.label, chip.value]), [['5分流速', '5亿/分']])

  const stockRows = scopes[2].rows
  assert.equal(stockRows.length, 2)
  assert.equal(stockRows[0].watched, true)
  assert.equal(stockRows[0].configured, true)
  assert.deepEqual(stockRows[0].chips.map(chip => [chip.label, chip.value, chip.enabled, chip.removable]), [
    ['上穿', '12.50', false, true],
    ['异动', undefined, true, false],
  ])
  assert.equal(stockRows[1].watched, false)
  assert.equal(stockRows[1].configured, true)
  assert.deepEqual(stockRows[1].chips.map(chip => [chip.label, chip.value, chip.removable]), [
    ['日涨', '5%', true],
  ])

  const etfRow = scopes[3].rows[0]
  assert.equal(etfRow.chips.length, 1)
  assert.equal(etfRow.chips[0].label, '上穿')
  assert.equal(etfRow.chips[0].value, '4.071')
  assert.equal(etfRow.chips[0].removable, true)
})

test('toggleRuleChip pauses and resumes rules and preserves anomaly filters; removeRuleChip deletes cleanly', () => {
  const filteredAnomaly = {
    id: 'anomaly-sh600000', target: stock, kind: 'anomaly', enabled: true,
    excludedTypes: ['高位回落'], threshold: 0, minutes: 1,
  }
  const gain = { id: 'gain-1', target: stock, kind: 'gain', enabled: true, threshold: 4, minutes: 1 }
  const rules = [gain, filteredAnomaly]
  const stockChips = list => batchScopes(new AlertBook(list, watch), 10).find(scope => scope.key === 'stock').rows[0].chips
  const chips = stockChips(rules)

  const pausedGain = toggleRuleChip(rules, chips[0], true)
  assert.equal(pausedGain[0].enabled, false)

  const pausedAnomaly = toggleRuleChip(rules, chips[1], true)
  assert.equal(pausedAnomaly[1].enabled, false)
  assert.deepEqual(pausedAnomaly[1].excludedTypes, ['高位回落'])

  // Toggling default watched anomaly creates a disabled row; toggling back drops the redundant row.
  const defaultChip = stockChips([])[0]
  const muted = toggleRuleChip([], defaultChip, true)
  assert.equal(muted.length, 1)
  assert.equal(muted[0].enabled, false)
  const resumedChip = stockChips(muted)[0]
  assert.deepEqual(toggleRuleChip(muted, resumedChip, true), [])

  // Removing a regular chip removes only that rule.
  assert.deepEqual(removeRuleChip(rules, chips[0], true), [filteredAnomaly])
})

test('applyBatchRecipe supports append deduplication, replace without touching price alerts, and remove', () => {
  const priceRule = { id: 'above-1', target: stock, kind: 'above', enabled: true, threshold: 12, minutes: 1 }
  const oldGain = { id: 'gain-old', target: stock, kind: 'gain', enabled: true, threshold: 3, minutes: 1 }
  const fundPrice = { ...priceRule, id: 'above-etf', target: fund, threshold: 4.071 }
  const recipe = { newHigh: [1, 5], gain: 4, loss: 4, rise: { minutes: 5, threshold: 2 }, flip: true }

  const appended = applyBatchRecipe([priceRule, oldGain, fundPrice], [stock, fund], recipe, 'append', watchedSet)
  assert.ok(validRules(appended))
  // Repeated append is idempotent.
  assert.deepEqual(applyBatchRecipe(appended, [stock, fund], recipe, 'append', watchedSet), appended)
  // Both oldGain (3%) and new gain (4%) coexist in append mode; priceRule and fundPrice survive.
  assert.deepEqual(
    appended.filter(rule => rule.target.symbol === stock.symbol && rule.kind === 'gain').map(rule => rule.threshold),
    [3, 4],
  )
  assert.ok(appended.some(rule => rule.id === priceRule.id))
  assert.ok(appended.some(rule => rule.id === fundPrice.id))

  // Replace overwrites same-kind rules but keeps absolute price & ETF price untouched.
  const replaced = applyBatchRecipe(appended, [stock, fund], { gain: 6, newHigh: [20] }, 'replace', watchedSet)
  assert.ok(validRules(replaced))
  assert.deepEqual(
    replaced.filter(rule => rule.target.symbol === stock.symbol && rule.kind === 'gain').map(rule => rule.threshold),
    [6],
  )
  assert.deepEqual(
    replaced.find(rule => rule.target.symbol === stock.symbol && rule.kind === 'newHigh').periods,
    [20],
  )
  assert.ok(replaced.some(rule => rule.id === priceRule.id))
  assert.ok(replaced.some(rule => rule.id === fundPrice.id))

  // Transfer round-trip and subscriptions remain clean.
  const restored = parseConfig(serializeConfig({ rules: replaced }))
  assert.equal(serializeConfig(restored), serializeConfig({ rules: replaced }))
  assert.deepEqual(subscriptionPlan(new AlertBook(restored.rules, watch)).symbols, [fund.symbol, stock.symbol])

  // Remove drops selected periods/kinds without touching unrelated rules.
  const mergedHigh = applyBatchRecipe(replaced, [stock], { newHigh: [1] }, 'append', watchedSet)
  assert.deepEqual(
    mergedHigh.find(rule => rule.target.symbol === stock.symbol && rule.kind === 'newHigh').periods,
    [1, 20],
  )
  const removed20 = applyBatchRecipe(mergedHigh, [stock], { newHigh: [20], gain: 1, flip: true }, 'remove', watchedSet)
  assert.ok(validRules(removed20))
  const remainingHigh = removed20.find(rule => rule.target.symbol === stock.symbol && rule.kind === 'newHigh')
  assert.equal('periods' in remainingHigh, false)
  assert.equal(removed20.some(rule => rule.target.symbol === stock.symbol && rule.kind === 'gain'), false)
  assert.equal(removed20.some(rule => rule.target.symbol === stock.symbol && rule.kind === 'flip'), false)
  assert.ok(removed20.some(rule => rule.id === priceRule.id))
})

test('applyBatchRecipe respects target capabilities for market targets', () => {
  const scopes = batchScopes(new AlertBook([], []), 8)
  const marketRows = scopes.find(scope => scope.key === 'market').rows.map(row => row.target)
  const rules = applyBatchRecipe([], marketRows, {
    newHigh: [1, 5], newLow: [1, 20], flip: true, gain: 4, anomaly: true,
  }, 'append')
  assert.ok(validRules(rules))
  // Market targets stay intraday (no periods key), skip unsupported gain/anomaly, and support all three switches.
  assert.ok(rules.every(rule => !('periods' in rule)))
  assert.equal(rules.some(rule => rule.kind === 'gain' || rule.kind === 'anomaly'), false)
  assert.deepEqual(
    batchScopes(new AlertBook(rules, []), 8)[0].rows[0].chips.map(chip => chip.label),
    ['日内高', '日内低', '正负反转'],
  )
  assert.deepEqual(
    batchScopes(new AlertBook(rules, []), 8)[0].rows[1].chips.map(chip => chip.label),
    ['上涨新高', '上涨新低', '涨跌反超'],
  )
  assert.equal(flipRuleLabel(marketTargets[0]), '正负反转')
  assert.equal(flipRuleLabel(marketTargets[1]), '涨跌反超')
  assert.equal(flipRuleLabel(indexTargets[0]), '涨跌反转')
  assert.equal(flipRuleLabel(stock), '涨跌反转')
  assert.equal(flipRuleLabel(fund), '涨跌反转')
  assert.equal(parseConfig(serializeConfig({ rules })).rules.length, rules.length)
})

test('setTargetsEnabled and clearTargetsRules pause, resume and wipe selected targets', () => {
  const rules = applyBatchRecipe([], [stock, fund], { gain: 4, newHigh: [1] }, 'append', watchedSet)
  const paused = setTargetsEnabled(rules, [stock], false, watchedSet)
  assert.ok(validRules(paused))
  assert.ok(paused.filter(rule => rule.target.symbol === stock.symbol).every(rule => !rule.enabled))
  assert.ok(paused.some(rule => rule.target.symbol === stock.symbol && rule.kind === 'anomaly' && !rule.enabled))
  assert.ok(paused.filter(rule => rule.target.symbol === fund.symbol).every(rule => rule.enabled))

  const resumed = setTargetsEnabled(paused, [stock], true, watchedSet)
  assert.ok(validRules(resumed))
  assert.equal(resumed.some(rule => rule.target.symbol === stock.symbol && rule.kind === 'anomaly'), false)
  assert.ok(resumed.filter(rule => rule.target.symbol === stock.symbol).every(rule => rule.enabled))

  const cleared = clearTargetsRules(resumed, [stock, fund], watchedSet)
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

  for (const bad of [null, [], { above: 10 }, { gain: 0 }, { gain: -1 }, { newHigh: [] }, { newHigh: [1, 1] }, { rise: { minutes: 99, threshold: 2 } }]) {
    assert.equal(isBatchRecipe(bad), false)
  }
})

test('setAlerts remains compatible with BreakoutEditor toggles and preserves periods', () => {
  const high = { target: stock, kind: 'newHigh' }
  const rules = setAlerts([], [high], true).map(rule => ({ ...rule, periods: [1, 20] }))
  const paused = setAlerts(rules, [high], false)
  assert.equal(paused.length, 1)
  assert.equal(paused[0].enabled, false)
  assert.deepEqual(paused[0].periods, [1, 20])
  const resumed = setAlerts(paused, [high], true)
  assert.equal(resumed[0].enabled, true)
  assert.deepEqual(resumed[0].periods, [1, 20])
})
