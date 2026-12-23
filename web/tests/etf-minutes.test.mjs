import assert from 'node:assert/strict'
import test from 'node:test'
import { watchEtfMinutes } from '../src/etf-minutes.ts'

const date = '2026-12-14'
const symbol = 'sh510300'
const flush = () => new Promise(resolve => setImmediate(resolve))

function setup(t, indexes) {
  globalThis.window = globalThis
  t.after(() => { delete globalThis.window })
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.parse(date + 'T09:31:45+08:00') })
  const urls = []
  t.mock.method(globalThis, 'fetch', async url => {
    urls.push(url)
    const index = indexes.shift()
    if (index === undefined) return new Response(null, { status: 503 })
    return Response.json({ [symbol]: { kind: 'etf', symbol, trade_date: date, points: [{ index }], cursor: index + '.tail' } })
  })
  return urls
}

test('the market clock drives closed ETF minutes without a quote tick, retries once and releases timers', async t => {
  const urls = setup(t, [0, 0, 0, 2])
  const received = []
  const stop = watchEtfMinutes(date, symbol, 'live', true, {}, data => received.push(data?.[symbol].points[0].index))
  await flush()
  assert.deepEqual(received, [0])
  t.mock.timers.tick(17999)
  await flush()
  assert.equal(urls.length, 1)
  t.mock.timers.tick(1)
  await flush()
  assert.match(urls[1], /cursors=0.tail$/)
  t.mock.timers.tick(8000)
  await flush()
  assert.deepEqual(received, [0, 0, 0])
  t.mock.timers.tick(51999)
  await flush()
  assert.equal(urls.length, 3)
  t.mock.timers.tick(1)
  await flush()
  assert.deepEqual(received, [0, 0, 0, 2])
  t.mock.timers.tick(60000)
  await flush()
  assert.equal(received.at(-1), undefined)
  stop()
  t.mock.timers.tick(60000)
  await flush()
  assert.equal(urls.length, 5)
})

test('offline, closed and review readers take one snapshot, only review requests history', async t => {
  const urls = setup(t, [0, 1, 2])
  for (const [mode, open] of [['offline', true], ['live', false], ['review', true]]) {
    const stop = watchEtfMinutes(date, symbol, mode, open, {}, () => {})
    await flush()
    t.mock.timers.tick(60000)
    await flush()
    stop()
  }
  const url = '/api/series?date=' + date + '&symbols=' + symbol
  assert.deepEqual(urls, [url, url, url + '&review=true'])
})
