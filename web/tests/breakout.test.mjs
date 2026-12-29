import assert from 'node:assert/strict'
import test from 'node:test'
import { breakoutOrigin, dailyRanges, breakoutLevel, flipLabel, flipPreview, winningPeriod, priceScale } from '../src/alerts/breakout.ts'
import { AlertBook } from '../src/alerts/alert-book.ts'
import { RuleBatch, toggleBreakout } from '../src/alerts/alert-batch.ts'
import { parseConfig, serializeConfig } from '../src/config/config-transfer.ts'

const rows = [
  { high: 12, low: 6 },
  { high: 8.43, low: 8.14 },
  { high: 8.3, low: 7.94 },
  { high: 8.53, low: 8.16 },
  { high: 8.48, low: 8.29 },
  { high: 8.33, low: 8.08 },
  { high: 8.42, low: 8.04 },
  { high: 8.19, low: 7.98 },
  { high: 8.18, low: 7.95 },
  { high: 8.47, low: 8.06 },
]

test('window includes today, strict breaks use only the longest enabled period with enough history', () => {
  const ranges = dailyRanges(rows)
  assert.deepEqual(ranges, { 5: { high: 8.47, low: 7.95 }, 10: { high: 8.53, low: 7.94 } })
  assert.equal(breakoutLevel(true, 5, 8.51, ranges), 8.51)
  assert.equal(winningPeriod([1, 5, 10], false, 7.95, 7.95, ranges), undefined)
  assert.equal(winningPeriod([1, 5, 10], false, 7.94, 7.95, ranges), 5)
  assert.equal(winningPeriod([10, 1, 5], false, 7.93, 7.95, ranges), 10)
  assert.equal(winningPeriod([1, 5], false, 7.93, 7.95, ranges), 5)
  assert.equal(winningPeriod([10], true, 8.54, 8.27, dailyRanges(rows.slice(-8))), undefined)
  assert.equal(winningPeriod([5, 10], true, 8.54, 8.27, dailyRanges(rows.slice(-4))), 5)
})

test('20-day records use exactly 19 completed sessions and today', () => {
  const history = [{ high: 15, low: 4 }, { high: 13, low: 5 }, ...rows.slice(1), ...rows.slice(1)]
  const ranges = dailyRanges(history)
  assert.deepEqual(ranges[20], { high: 13, low: 5 })
  assert.equal(dailyRanges(history.slice(-18))[20], undefined)
  assert.equal(winningPeriod([1, 5, 10, 20], false, 5, 7.95, ranges), 10)
  assert.equal(winningPeriod([1, 5, 10, 20], false, 4.99, 7.95, ranges), 20)
})

test('chart pointer prices round-trip at stock and ETF precision', () => {
  for (const [decimals, value] of [
    [2, '7.94'],
    [3, '7.941'],
  ]) {
    const scale = priceScale(7.8, 8.3, decimals, 182)
    assert.equal(scale.price(scale.y(Number(value))), value)
    assert.ok(Number(scale.price(0)) > 8.3)
    assert.ok(Number(scale.price(182)) < 7.8)
    assert.equal(priceScale(8, 8, decimals, 182).price(91), (8).toFixed(decimals))
  }
})

test('period buttons preserve the opposite side, batch suspension and config transfer preserve selections', () => {
  const target = { symbol: 'sh510300', kind: 'etf', name: '沪深300ETF' }
  const toggle = (rules, kind, period) => toggleBreakout(rules, target, { kind, period })
  let rules = toggle([], 'newLow', 20)
  rules = toggle(rules, 'newLow', 5)
  rules = toggle(rules, 'newHigh', 1)
  assert.equal(rules.length, 2)
  assert.deepEqual(rules[0].periods, [5, 20])
  const batch = rules => RuleBatch.selected(new AlertBook(rules, [target]), [target])
  const paused = batch(rules).setEnabled(false)
  assert.equal(paused[0].enabled, false)
  assert.deepEqual(batch(paused).setEnabled(true), rules)
  const withFlip = toggle(rules, 'flip')
  assert.deepEqual(toggle(withFlip, 'flip'), rules)
  assert.deepEqual(parseConfig(serializeConfig({ rules: withFlip })).rules, withFlip)
  assert.deepEqual(parseConfig(serializeConfig({ rules })).rules[0].periods, [5, 20])
  rules = toggle(toggle(rules, 'newLow', 20), 'newLow', 5)
  assert.deepEqual(
    rules.map(r => r.kind),
    ['newHigh'],
  )
  const text = serializeConfig({ rules })
  for (const periods of [[2], [], [5, 5]]) {
    const config = JSON.parse(text)
    config.rules[0].periods = periods
    assert.throws(() => parseConfig(JSON.stringify(config)))
  }
})

test('high and low lines start on their own record candles within the selected window', () => {
  const chart = Array.from({ length: 20 }, () => ({ high: 10, low: 8 }))
  chart[2].low = 6
  chart[15].high = 12
  chart[19].high = 12
  assert.equal(breakoutOrigin(chart, 20, false, 6), 2)
  assert.equal(breakoutOrigin(chart, 20, true, 12), 15)
  assert.equal(breakoutOrigin(chart, 1, true, 12), 19)
  assert.equal(breakoutOrigin(chart, 5, false, 8), 15)
})

test('market indicators allow negative net flows and whole nonnegative counts', () => {
  const flow = priceScale(-130, -25, 2, 212, -Infinity)
  assert.equal(flow.price(flow.y(-100.25)), '-100.25')
  assert.equal(priceScale(0, 4000, 0, 212, 0).price(212), '0')
})

test('flip previews share labels with alerts across funding, breadth and quotes', () => {
  assert.equal(flipLabel('funding', 'up'), '转正')
  assert.equal(flipLabel('breadth', 'down'), '下跌家数反超')
  assert.deepEqual(flipPreview('funding', -1e8, 1e8, 0), { label: '转正', color: 'var(--up)' })
  assert.deepEqual(flipPreview('funding', 0, -1e8, 0), { label: '转负', color: 'var(--down)' })
  assert.equal(flipPreview('funding', 1e8, 2e8, 0), undefined)
  assert.equal(flipPreview('funding', -1e8, 0, 0), undefined)
  assert.deepEqual(flipPreview('breadth', 2000, 2600, 2500), { label: '上涨家数反超', color: 'var(--up)' })
  assert.deepEqual(flipPreview('breadth', 2600, 2400, 2500), { label: '下跌家数反超', color: 'var(--down)' })
  assert.equal(flipPreview('breadth', 2600, 2500, 2500), undefined)
  assert.deepEqual(flipPreview('sh600000', 10, 10.1, 10), { label: '由跌转涨', color: 'var(--up)' })
  assert.deepEqual(flipPreview('sh600000', 10.1, 9.9, 10), { label: '由涨转跌', color: 'var(--down)' })
})
