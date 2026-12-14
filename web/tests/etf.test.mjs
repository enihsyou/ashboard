import assert from 'node:assert/strict'
import test from 'node:test'
import { parseConfig, serializeConfig } from '../src/config-transfer.ts'
import { addPresets, etfRule, etfSuggestions, etfTime, formatEtfLots, EtfAnnouncements, signal, overlay } from '../src/etf.ts'

const first = etfRule('sh510300', '沪深300ETF华泰柏瑞')
const second = etfRule('sz159915', '创业板ETF易方达')
const day = (amounts, start = 0) => ({
  points: amounts.map((amount, i) => ({ index: i + start, amount: amount * 1e8, price: 1, volume_lots: 1 })),
  means: Array(240).fill(1e7),
})

test('ETF tooltip abbreviates large lot counts without trailing zeros', () => {
  assert.equal(formatEtfLots(9999), '9999 手')
  assert.equal(formatEtfLots(10000), '1 万手')
  assert.equal(formatEtfLots(12500), '1.25 万手')
  assert.equal(formatEtfLots(2270321), '227 万手')
  assert.equal(formatEtfLots(120000000), '1.2 亿手')
})

test('ETF suggestions require a query and skip configured symbols for partial matches', () => {
  const rows = [first, second]
  for (const term of ['', '   ', '无匹配']) assert.deepEqual(etfSuggestions(rows, [], term).choices, [])
  for (const term of ['沪深', ' 510300 ', 'SH5103', '300etf']) {
    assert.deepEqual(etfSuggestions(rows, [], term).choices, [first])
  }
  assert.deepEqual(etfSuggestions(rows, [first], 'ETF').choices, [second])
})

test('exact ETF codes select the saved rule even before the catalog loads', () => {
  const saved = { ...etfRule('sh588080', '科创50ETF易方达'), minutes: 9 }
  for (const term of ['588080', 'sh588080', '  SH588080  ', ' Sh588080 ']) {
    const { existing, choices } = etfSuggestions([], [first, saved], term)
    assert.equal(existing, saved)
    assert.deepEqual(choices, [saved])
  }
  for (const term of ['', '58808', '科创50', 'sz588080']) {
    assert.deepEqual(etfSuggestions([saved], [saved], term), { existing: undefined, choices: [] })
  }
  assert.deepEqual(etfSuggestions([saved], [first], '588080'), { existing: undefined, choices: [saved] })
})

test('ETF backups ignore old per-symbol speech settings', () => {
  assert.equal('enabled' in first, false)
  const rules = [{ ...first, enabled: false }, { ...second, enabled: true }]
  assert.deepEqual(parseConfig(serializeConfig({ rules })).rules, [first, second])
})

test('preset preserves overrides and custom ETFs through backup and restore', () => {
  const custom = { ...first, minutes: 6, multiplier: 1.5, threshold: .7 }
  const rules = addPresets([custom, etfRule('sh588590', '双创华泰')])
  assert.equal(rules.length, 12)
  assert.equal(rules[0], custom)
  assert.deepEqual(addPresets(rules), rules)
  assert.deepEqual(parseConfig(serializeConfig({ rules })), { rules })
  assert.throws(() => parseConfig(serializeConfig({ rules: [custom, { ...first, id: 'other' }] })))
})

test('same-window average, absolute floor, gaps and separate sessions', () => {
  const data = day([2, 2, 2, 2, 2, 2, 2, 2], 116)
  data.means[116] = 2e8
  const { windows, episodes } = signal(first, data)
  assert.deepEqual(windows.map(p => p.time), ['11:29', '11:30', '13:03', '13:04'])
  assert.deepEqual(windows.map(p => p.threshold), [11e8, 5e8, 5e8, 5e8])
  assert.deepEqual(episodes.map(e => e.start.time), ['13:03'])
  data.points.splice(5, 1)
  assert.equal(signal(first, data).episodes.length, 0)
  assert.equal(signal(first, { ...data, means: [] }).windows.length, 0)
})

test('confirmation spans a single dip, ends at the last hit and counts overlaps', () => {
  const a = { ...first, minutes: 1 }, b = { ...second, minutes: 1 }
  const data = { [a.symbol]: day([5, 5, 0, 6, 0, 0, 5, 5]), [b.symbol]: day([0, 6, 7, 7]) }
  assert.deepEqual(signal(a, data[a.symbol]).episodes.map(e => [e.start.index, e.end.index]), [[0, 3], [6, 7]])
  const { hits, bands } = overlay([a, b], data)
  assert.deepEqual(bands.map(item => item.count), [1, 2, 1])
  assert.equal(hits.get('09:33').length, 2)
  assert.equal(hits.has('09:35'), false)
  const lunch = overlay([a], { [a.symbol]: day([5, 5, 5, 5], 118) })
  assert.equal(lunch.bands.length, 2)
  assert.equal(lunch.bands[0].end, 120)
})

test('simultaneous entry and reentry speak once each, stale, reconnect and backfill stay silent', () => {
  const date = '2026-12-14'
  const rules = [first, second].map(rule => ({ ...rule, minutes: 1 }))
  const amounts = [6, 6, 7, 0, 0, 8, 8]
  const tracker = new EtfAnnouncements()
  function step(n, engine = tracker, delay = 0) {
    const data = day(amounts.slice(0, n))
    return engine.update(rules, { [first.symbol]: data, [second.symbol]: data }, date,
      Date.parse(date + 'T' + etfTime(n - 1) + ':03+08:00') + delay)
  }
  assert.equal(step(1).length, 0)
  const entered = step(2)
  assert.equal(entered.length, 2)
  assert.equal(step(2).length, 0)
  for (let n = 3; n <= 6; n++) assert.equal(step(n).length, 0)
  const again = step(7)
  assert.equal(again.length, 2)
  assert.notEqual(again[0].episode, entered[0].episode)
  const legacy = new EtfAnnouncements()
  step(1, legacy)
  rules[1].enabled = false
  assert.deepEqual(step(2, legacy), entered)
  assert.ok(entered.every(item => !('muted' in item)))
  const reconnect = new EtfAnnouncements()
  assert.equal(step(2, reconnect).length, 0)
  assert.equal(step(7, reconnect).length, 0)
  const stale = new EtfAnnouncements()
  step(1, stale)
  assert.equal(step(2, stale, 60_000).length, 0)
})
