import { AlertEngine } from '../src/alert-engine.ts'
import { fetchSeries } from '../src/intraday.ts'
import assert from 'node:assert/strict'
import test from 'node:test'
import { parseConfig, serializeConfig } from '../src/config-transfer.ts'
import { addPresets, etfRule, etfSuggestions, etfTime, formatEtfLots, analyzeEtf, analyzeEtfs } from '../src/etf.ts'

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
  const rows = [first.target, second.target]
  for (const term of ['', '   ', '无匹配']) assert.deepEqual(etfSuggestions(rows, [], term).choices, [])
  for (const term of ['沪深', ' 510300 ', 'SH5103', '300etf']) {
    assert.deepEqual(etfSuggestions(rows, [], term).choices, [first.target])
  }
  assert.deepEqual(etfSuggestions(rows, [first], 'ETF').choices, [second.target])
})

test('exact ETF codes select the saved rule even before the catalog loads', () => {
  const saved = { ...etfRule('sh588080', '科创50ETF易方达'), minutes: 9 }
  for (const term of ['588080', 'sh588080', '  SH588080  ', ' Sh588080 ']) {
    const { existing, choices } = etfSuggestions([], [first, saved], term)
    assert.equal(existing, saved)
    assert.deepEqual(choices, [saved.target])
  }
  for (const term of ['', '58808', '科创50', 'sz588080']) {
    assert.deepEqual(etfSuggestions([saved.target], [saved], term), { existing: undefined, choices: [] })
  }
  assert.deepEqual(etfSuggestions([saved.target], [first], '588080'), { existing: undefined, choices: [saved.target] })
})

test('ETF volume rules round-trip without per-symbol speech flags', () => {
  const rules = [first, second]
  assert.deepEqual(parseConfig(serializeConfig({ rules })).rules, rules)
  assert.throws(() => serializeConfig({ rules: [{ ...first, enabled: false }] }), /报警规则/)
})

test('bulk and individual ETF rules use the same symbol defaults', () => {
  const rules = addPresets([])
  assert.equal(rules.length, 11)
  for (const rule of rules) assert.deepEqual(rule, etfRule(rule.target.symbol, rule.target.name))
  assert.equal(first.threshold, 1.5)
  assert.equal(second.minutes, 4)
  assert.equal(second.multiplier, 6)
  assert.equal(etfRule('sh563360', 'A500').threshold, .5)
  const other = etfRule('sh588590', '双创')
  assert.deepEqual([other.minutes, other.multiplier, other.threshold], [3, 5, 1])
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

test('same-window average, absolute floor, gaps and continuous trading across lunch', () => {
  const data = day([2, 2, 2, 2, 2, 2, 2, 2], 116)
  data.means[116] = 2e8
  const { windows, episodes } = analyzeEtf(first, data)
  assert.deepEqual(windows.map(p => p.time), ['11:27', '11:28', '11:29', '11:30', '13:01', '13:02', '13:03', '13:04'])
  assert.deepEqual(windows.map(p => p.threshold), [10e8, 10.5e8, 11e8, 1.5e8, 1.5e8, 1.5e8, 1.5e8, 1.5e8])
  assert.deepEqual(episodes.map(e => e.start.time), ['11:30'])
  data.points.splice(3, 3)
  assert.deepEqual(analyzeEtf(first, data).windows.slice(-2).map(p => p.amount), [2e8, 4e8])
  assert.equal(analyzeEtf(first, { ...data, means: [] }).windows.length, 0)
})

test('each minute must exceed the floor, including when the rolling sum remains high', () => {
  const rule = { ...first, threshold: 5 }
  const data = day([6, 6, 6, 5, 9, 9, 9, 4, 8, 8])
  const { windows, episodes } = analyzeEtf(rule, data)
  assert.equal(windows[3].amount, 17e8)
  assert.equal(windows[3].minimum, 5e8)
  assert.deepEqual(windows.map(point => point.hit), [true, true, true, false, false, false, true, false, false, false])
  assert.deepEqual(episodes.map(e => [e.start.index, e.end.index]), [[0, 2], [6, 6]])
  assert.deepEqual([...analyzeEtfs([rule], { [rule.target.symbol]: data }).hits.keys()], ['09:31', '09:32', '09:33', '09:37'])
})

test('a single miss splits episodes and overlapping ETF counts immediately', () => {
  const a = { ...first, minutes: 1 }, b = { ...second, minutes: 1 }
  const data = { [a.target.symbol]: day([5, 5, 0, 6, 0, 0, 5, 5]), [b.target.symbol]: day([0, 6, 7, 7]) }
  assert.deepEqual(analyzeEtf(a, data[a.target.symbol]).episodes.map(e => [e.start.index, e.end.index]), [[0, 1], [3, 3], [6, 7]])
  const { hits, bands } = analyzeEtfs([a, b], data)
  assert.deepEqual(bands.map(item => item.count), [1, 2, 1, 2, 1])
  assert.equal(hits.get('09:33').length, 1)
  assert.equal(hits.has('09:35'), false)
  const lunch = analyzeEtfs([a], { [a.target.symbol]: day([5, 5, 5, 5], 118) })
  assert.equal(lunch.bands.length, 2)
  assert.equal(lunch.bands[0].end, 120)
})

test('simultaneous entry and reentry speak once each, stale, reconnect and backfill stay silent', () => {
  const date = '2026-12-14'
  const rules = [first, second].map(rule => ({ ...rule, minutes: 1 }))
  const amounts = [0, 6, 7, 0, 0, 0, 8]
  const tracker = new AlertEngine()
  function step(n, engine = tracker, delay = 0) {
    const data = day(amounts.slice(0, n))
    return engine.evaluateEtfs(analyzeEtfs(rules, { [first.target.symbol]: data, [second.target.symbol]: data }), date,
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
  assert.ok(entered.every(item => !('muted' in item)))
  const reconnect = new AlertEngine()
  assert.equal(step(2, reconnect).length, 0)
  assert.equal(step(7, reconnect).length, 0)
  const stale = new AlertEngine()
  step(1, stale)
  assert.equal(step(2, stale, 60_000).length, 0)
})

test('a slow device still announces the first fresh ETF hit after synchronization', async t => {
  const { marketNow, syncMarketTime } = await import('../src/market-time.ts')
  const date = '2026-12-14'
  const now = Date.parse(date + 'T09:34:03+08:00')
  t.mock.method(Date, 'now', () => now - 5000)
  syncMarketTime(now)
  const tracker = new AlertEngine()
  const update = amounts => tracker.evaluateEtfs(analyzeEtfs([first], { [first.target.symbol]: day(amounts) }), date, marketNow())
  assert.deepEqual(update([0, 6, 6]), [])
  assert.equal(update([0, 6, 6, 6]).length, 1)
  assert.deepEqual(update([0, 6, 6, 6]), [])
})

test('a connected ETF can alert on the first close while an initial snapshot stays silent', () => {
  const date = '2026-12-14'
  const now = Date.parse(date + 'T09:31:03+08:00')
  const rule = { ...first, minutes: 15 }
  const tracker = new AlertEngine()
  const update = amounts => tracker.evaluateEtfs(analyzeEtfs([rule], { [rule.target.symbol]: day(amounts) }), date, now)
  assert.deepEqual(update([]), [])
  assert.match(update([2])[0].event, /近1分钟成交2.00亿元/)
  assert.deepEqual(update([2, 2]), [])
  assert.deepEqual(new AlertEngine().evaluateEtfs(analyzeEtfs([rule], { [rule.target.symbol]: day([2]) }), date, now), [])
})

test('ETF batches preserve cursor positions and merge a revised tail alongside a new symbol', async t => {
  const trade_date = '2026-12-14'
  const prior = { kind: 'etf', trade_date, symbol: second.target.symbol, ...day([1, 2]), cursor: '1.abc' }
  const previous = { [second.target.symbol]: prior }
  const codes = [first.target.symbol, second.target.symbol]
  const fresh = { kind: 'etf', trade_date, symbol: first.target.symbol, ...day([4]) }
  t.mock.method(globalThis, 'fetch', async url => {
    assert.equal(url, '/api/series?date=2026-12-14&symbols=' + codes.join(',') + '&cursors=,1.abc')
    return Response.json({
      [first.target.symbol]: fresh,
      [second.target.symbol]: { ...prior, ...day([3, 4], 1), replace_from: 1, cursor: '2.def', means: [] },
    })
  })
  const merged = await fetchSeries(trade_date, codes, { previous })
  assert.deepEqual(merged[first.target.symbol], fresh)
  assert.equal(merged[second.target.symbol].means, prior.means)
  assert.deepEqual(merged[second.target.symbol].points, day([1, 3, 4]).points)
  assert.equal(merged[second.target.symbol].cursor, '2.def')
  assert.deepEqual(prior.points, day([1, 2]).points)
})

test('one analysis shares the preview, overlapping hits and episode used for live detection', () => {
  const date = '2026-12-14'
  const rule = { ...first, minutes: 1 }
  const engine = new AlertEngine()
  const now = Date.parse(date + 'T09:32:03+08:00')
  engine.evaluateEtfs(analyzeEtfs([rule], { sh510300: day([0]) }), date, now)
  const data = day([0, 3])
  const analysis = analyzeEtfs([rule, second], { sh510300: data, sz159915: day([4, 4]) })
  const preview = analysis.bySymbol.get('sh510300')
  const [hit, other] = analysis.hits.get('09:32')
  assert.equal(hit.point, preview.windows[1])
  assert.equal(hit.episode, preview.episodes[0])
  assert.equal(other.episode, analysis.hits.get('09:31')[0].episode)
  assert.equal(other.episode.end, other.point)
  assert.deepEqual(preview.bands, [{ start: 1.5, end: 2.5, count: 1 }])
  assert.deepEqual(analysis.bands.map(band => band.count), [1, 2])
  Object.defineProperty(data, 'points', { get: () => assert.fail('detection rescanned the source bars') })
  const [notice] = engine.evaluateEtfs(analysis, date, now)
  assert.equal(notice.security, rule.target)
  assert.match(notice.event, /3.00亿元/)
  assert.deepEqual(engine.evaluateEtfs(analysis, date, now), [])
})

test('rolling minima match the full window after expiry, gaps and lunch for every supported window size', () => {
  const data = day(Array.from({ length: 240 }, (_, i) => (i * 17 % 31) / 5))
  data.points.splice(146, 4)
  data.points.splice(31, 2)
  for (let minutes = 1; minutes <= 60; minutes++) {
    const { windows } = analyzeEtf({ ...first, minutes }, data)
    let start = 0
    for (const [i, point] of windows.entries()) {
      if (data.points[i - 1]?.index !== point.index - 1) start = i
      const bars = data.points.slice(Math.max(start, i + 1 - minutes), i + 1)
      assert.equal(point.minimum, Math.min(...bars.map(bar => bar.amount)))
      assert.equal(point.minutes, bars.length)
      assert.ok(Math.abs(point.amount - bars.reduce((sum, bar) => sum + bar.amount, 0)) < 1e-4)
    }
  }
})

test('lost ETF data, parameter edits and a new date all reset the live baseline', () => {
  const date = '2026-12-14'
  const engine = new AlertEngine()
  const rule = { ...first, minutes: 1 }
  const at = Date.parse(date + 'T09:32:03+08:00')
  const analyze = (amounts, target = rule) => analyzeEtfs([target], { sh510300: day(amounts) })
  const base = analyze([0])
  const hit = analyze([0, 3])
  engine.evaluateEtfs(base, date, at)
  engine.evaluateEtfs(undefined, date, at)
  assert.deepEqual(engine.evaluateEtfs(hit, date, at), [])
  engine.evaluateEtfs(base, date, at)
  assert.deepEqual(engine.evaluateEtfs(analyze([0, 3], { ...rule, threshold: 1 }), date, at), [])
  engine.evaluateEtfs(base, date, at)
  assert.deepEqual(engine.evaluateEtfs(hit, '2026-12-15', at + 86400000), [])
})
