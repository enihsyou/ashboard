import { fetchSeries } from '../src/intraday.ts'
import assert from 'node:assert/strict'
import test from 'node:test'
import { parseConfig, resolveConfig, serializeConfig } from '../src/config-transfer.ts'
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

function restoreRules(t, rules) {
  const catalog = rules.map(({ symbol, name }) => ({ symbol, name, kind: 'etf' }))
  t.mock.method(globalThis, 'fetch', async () => Response.json(catalog))
  return resolveConfig(parseConfig(serializeConfig({ rules })))
}

test('ETF backups ignore old per-symbol speech settings', async t => {
  assert.equal('enabled' in first, false)
  const rules = [{ ...first, enabled: false }, { ...second, enabled: true }]
  assert.deepEqual((await restoreRules(t, rules)).rules, [first, second])
})

test('bulk and individual ETF rules use the same symbol defaults', () => {
  const rules = addPresets([])
  assert.equal(rules.length, 11)
  for (const rule of rules) assert.deepEqual(rule, etfRule(rule.symbol, rule.name))
  assert.equal(first.threshold, 1.5)
  assert.equal(second.minutes, 4)
  assert.equal(second.multiplier, 6)
  assert.equal(etfRule('sh563360', 'A500').threshold, .5)
  const other = etfRule('sh588590', '双创')
  assert.deepEqual([other.minutes, other.multiplier, other.threshold], [3, 5, 1])
})

test('preset preserves overrides and custom ETFs through backup and restore', async t => {
  const custom = { ...first, minutes: 6, multiplier: 1.5, threshold: .7 }
  const rules = addPresets([custom, etfRule('sh588590', '双创华泰')])
  assert.equal(rules.length, 12)
  assert.equal(rules[0], custom)
  assert.deepEqual(addPresets(rules), rules)
  assert.deepEqual(await restoreRules(t, rules), { rules })
  assert.throws(() => parseConfig(serializeConfig({ rules: [custom, { ...first, id: 'other' }] })))
})

test('same-window average, absolute floor, gaps and continuous trading across lunch', () => {
  const data = day([2, 2, 2, 2, 2, 2, 2, 2], 116)
  data.means[116] = 2e8
  const { windows, episodes } = signal(first, data)
  assert.deepEqual(windows.map(p => p.time), ['11:27', '11:28', '11:29', '11:30', '13:01', '13:02', '13:03', '13:04'])
  assert.deepEqual(windows.map(p => p.threshold), [10e8, 10.5e8, 11e8, 1.5e8, 1.5e8, 1.5e8, 1.5e8, 1.5e8])
  assert.deepEqual(episodes.map(e => e.start.time), ['11:30'])
  data.points.splice(3, 3)
  assert.deepEqual(signal(first, data).windows.slice(-2).map(p => p.amount), [2e8, 4e8])
  assert.equal(signal(first, { ...data, means: [] }).windows.length, 0)
})

test('each minute must exceed the floor, including when the rolling sum remains high', () => {
  const rule = { ...first, threshold: 5 }
  const data = day([6, 6, 6, 5, 9, 9, 9, 4, 8, 8])
  const { windows, episodes } = signal(rule, data)
  assert.equal(windows[3].amount, 17e8)
  assert.equal(windows[3].minimum, 5e8)
  assert.deepEqual(windows.map(point => point.hit), [true, true, true, false, false, false, true, false, false, false])
  assert.deepEqual(episodes.map(e => [e.start.index, e.end.index]), [[0, 2], [6, 6]])
  assert.deepEqual([...overlay([rule], { [rule.symbol]: data }).hits.keys()], ['09:31', '09:32', '09:33', '09:37'])
})

test('a single miss splits episodes and overlapping ETF counts immediately', () => {
  const a = { ...first, minutes: 1 }, b = { ...second, minutes: 1 }
  const data = { [a.symbol]: day([5, 5, 0, 6, 0, 0, 5, 5]), [b.symbol]: day([0, 6, 7, 7]) }
  assert.deepEqual(signal(a, data[a.symbol]).episodes.map(e => [e.start.index, e.end.index]), [[0, 1], [3, 3], [6, 7]])
  const { hits, bands } = overlay([a, b], data)
  assert.deepEqual(bands.map(item => item.count), [1, 2, 1, 2, 1])
  assert.equal(hits.get('09:33').length, 1)
  assert.equal(hits.has('09:35'), false)
  const lunch = overlay([a], { [a.symbol]: day([5, 5, 5, 5], 118) })
  assert.equal(lunch.bands.length, 2)
  assert.equal(lunch.bands[0].end, 120)
})

test('simultaneous entry and reentry speak once each, stale, reconnect and backfill stay silent', () => {
  const date = '2026-12-14'
  const rules = [first, second].map(rule => ({ ...rule, minutes: 1 }))
  const amounts = [0, 6, 7, 0, 0, 0, 8]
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

test('a slow device still announces the first fresh ETF hit after synchronization', async t => {
  const { marketNow, syncMarketTime } = await import('../src/market-time.ts')
  const date = '2026-12-14'
  const now = Date.parse(date + 'T09:34:03+08:00')
  t.mock.method(Date, 'now', () => now - 5000)
  syncMarketTime(now)
  const tracker = new EtfAnnouncements()
  const update = amounts => tracker.update([first], { [first.symbol]: day(amounts) }, date, marketNow())
  assert.deepEqual(update([0, 6, 6]), [])
  assert.equal(update([0, 6, 6, 6]).length, 1)
  assert.deepEqual(update([0, 6, 6, 6]), [])
})

test('a connected ETF can alert on the first close while an initial snapshot stays silent', () => {
  const date = '2026-12-14'
  const now = Date.parse(date + 'T09:31:03+08:00')
  const rule = { ...first, minutes: 15 }
  const tracker = new EtfAnnouncements()
  const update = amounts => tracker.update([rule], { [rule.symbol]: day(amounts) }, date, now)
  assert.deepEqual(update([]), [])
  assert.match(update([2])[0].event, /近1分钟成交2.00亿元/)
  assert.deepEqual(update([2, 2]), [])
  assert.deepEqual(new EtfAnnouncements().update([rule], { [rule.symbol]: day([2]) }, date, now), [])
})

test('ETF batches preserve cursor positions and merge a revised tail alongside a new symbol', async t => {
  const trade_date = '2026-12-14'
  const prior = { kind: 'etf', trade_date, symbol: second.symbol, ...day([1, 2]), cursor: '1.abc' }
  const previous = { [second.symbol]: prior }
  const codes = [first.symbol, second.symbol]
  const fresh = { kind: 'etf', trade_date, symbol: first.symbol, ...day([4]) }
  t.mock.method(globalThis, 'fetch', async url => {
    assert.equal(url, '/api/series?date=2026-12-14&symbols=' + codes.join(',') + '&cursors=,1.abc')
    return Response.json({
      [first.symbol]: fresh,
      [second.symbol]: { ...prior, ...day([3, 4], 1), replace_from: 1, cursor: '2.def', means: [] },
    })
  })
  const merged = await fetchSeries(trade_date, codes, { previous })
  assert.deepEqual(merged[first.symbol], fresh)
  assert.equal(merged[second.symbol].means, prior.means)
  assert.deepEqual(merged[second.symbol].points, day([1, 3, 4]).points)
  assert.equal(merged[second.symbol].cursor, '2.def')
  assert.deepEqual(prior.points, day([1, 2]).points)
})
