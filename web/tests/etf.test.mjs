import { AlertEngine } from '../src/alerts/alert-engine.ts'
import { fetchSeries } from '../src/market/intraday.ts'
import assert from 'node:assert/strict'
import test from 'node:test'
import { etfOverlay, formatEtfLots } from '../src/etf/etf.ts'

const first = { target: { symbol: 'sh510300', name: '沪深300ETF华泰柏瑞', kind: 'etf' } }
const second = { target: { symbol: 'sz159915', name: '创业板ETF易方达', kind: 'etf' } }
const date = '2026-12-14'
function row(fund, latest, indexes) {
  return { ...fund, latest, hits: indexes.map(index => ({ index, amount: 3e8, minimum: 1e8, minutes: 3, ratio: 6 })) }
}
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

test('a miss splits episodes and overlapping ETF counts immediately', () => {
  const { hits, bands } = etfOverlay(date, [row(first, 7, [0, 1, 3, 6, 7]), row(second, 7, [1, 2, 3])])
  assert.deepEqual(
    bands.map(item => item.count),
    [1, 2, 1, 2, 1],
  )
  assert.equal(hits.get('09:33').length, 1)
  assert.equal(hits.has('09:35'), false)
  const lunch = etfOverlay(date, [row(first, 121, [118, 119, 120, 121])])
  assert.equal(lunch.bands.length, 2)
  assert.equal(lunch.bands[0].end, 120)
  assert.equal(lunch.hits.get('13:01')[0].episode.start.time, '11:29')
})

test('simultaneous entry and reentry speak once each, stale, reconnect and backfill stay silent', () => {
  const tracker = new AlertEngine()
  function step(n, engine = tracker, delay = 0) {
    const rows = [first, second].map(fund =>
      row(
        fund,
        n - 1,
        [1, 2, 6].filter(i => i < n),
      ),
    )
    return engine.evaluateEtfs(etfOverlay(date, rows), date, Date.parse('2026-12-14T09:30:00+08:00') + n * 60_000 + delay)
  }
  assert.equal(step(1).length, 0)
  const entered = step(2)
  assert.deepEqual(entered.map(n => n.security.symbol).sort(), ['sh510300', 'sz159915'])
  assert.equal(step(2).length, 0)
  for (let n = 3; n <= 6; n++) assert.equal(step(n).length, 0)
  const again = step(7)
  assert.deepEqual(again.map(n => n.security.symbol).sort(), ['sh510300', 'sz159915'])
  assert.ok(again.every(n => !entered.some(previous => previous.episode === n.episode)))
  assert.deepEqual(
    entered.map(n => n.quiet),
    [undefined, undefined],
  )
  const reconnect = new AlertEngine()
  assert.equal(step(2, reconnect).length, 0)
  assert.equal(step(7, reconnect).length, 0)
  const stale = new AlertEngine()
  step(1, stale)
  assert.deepEqual(step(2, stale, 60_000), [])
  const fresh = new AlertEngine()
  step(1, fresh)
  assert.equal(step(2, fresh, 59_999).length, 2)
})

test('opening minute can alert, but an initial snapshot or restored connection stays silent', () => {
  const engine = new AlertEngine()
  const now = Date.parse(date + 'T09:31:03+08:00')
  const hit = etfOverlay(date, [row(first, 0, [0])])
  engine.evaluateEtfs(etfOverlay(date, [row(first, -1, [])]), date, now)
  assert.equal(engine.evaluateEtfs(hit, date, now).length, 1)
  engine.evaluateEtfs(undefined, date, now)
  assert.deepEqual(engine.evaluateEtfs(hit, date, now), [])
  assert.deepEqual(new AlertEngine().evaluateEtfs(hit, date, now), [])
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

test('server ETF surges speak once and preserve each product, ignoring reconnect and stale events', () => {
  const third = { target: { symbol: 'sh510330', name: '沪深300ETF华夏', kind: 'etf' } }
  const surge = { index: 2, end: 3, starts: { sh510300: 0, sz159915: 1, sh510330: 2 }, benchmarks: ['沪深300', '创业板指'] }
  const at = Date.parse(date + 'T09:33:03+08:00')
  const before = etfOverlay(date, [row(first, 1, [0]), row(second, 1, [1]), row(third, 1, [])])
  const after = etfOverlay(date, [row(first, 2, [0]), row(second, 2, [1]), row(third, 2, [2])], false, undefined, [surge])
  const engine = new AlertEngine()
  const opening = etfOverlay(
    date,
    [first, second, third].map(fund => row(fund, -1, [])),
  )
  const initial = etfOverlay(date, [row(first, 0, [0]), row(second, 0, []), row(third, 0, [])])
  engine.evaluateEtfs(opening, date, at - 180_000)
  const earlier = engine.evaluateEtfs(initial, date, at - 120_000)
  const next = engine.evaluateEtfs(before, date, at - 60_000)
  const current = engine.evaluateEtfs(after, date, at)
  assert.equal(current.length, 2)
  const [single, summary] = current
  const notices = [...earlier, ...next, single]
  assert.deepEqual(
    notices.map(n => n.security.symbol),
    ['sh510300', 'sz159915', 'sh510330'],
  )
  assert.equal(single.quiet, 'merged')
  assert.equal(summary.speech, '2个指数，3只宽基ETF同步放量！')
  assert.equal(new Set(summary.mergedEpisodes).size, 3)
  assert.deepEqual(summary.mergedEpisodes.toSorted(), notices.map(n => n.episode).sort())
  assert.deepEqual(engine.evaluateEtfs(after, date, at), [])
  engine.evaluateEtfs(undefined, date, at)
  assert.deepEqual(engine.evaluateEtfs(after, date, at), [])
  const stale = new AlertEngine()
  stale.evaluateEtfs(before, date, at)
  assert.deepEqual(stale.evaluateEtfs(after, date, at + 60000), [])
})
