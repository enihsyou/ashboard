import assert from 'node:assert/strict'
import test from 'node:test'
import { applyMarketPatch, MarketSyncEngine, MarketUpdates } from '../src/market/market-sync.ts'

const day = '2026-12-11'
const meta = { trade_date: day, state: 'ready', feed: { state: 'live' }, rev: 1 }
const index = { symbol: 'sh000001', price: 3002 }
const state = {
  trade_date: day,
  previous_trade_date: '2026-12-10',
  quotes: { sh000001: index, N225: { price: 100 } },
  charts: { sh000001: meta, breadth: meta },
  stocks: { a: { price: 10 }, b: { price: 20 } },
  index_funding: { sh000001: { main_net: 123 } },
  breadth: { movers: { up: 2010, down: 0 } },
  funding: {},
}
const line = { symbol: index.symbol, trade_date: day, kind: 'index', cursor: '0.abc', points: [{ price: 3001 }] }
const flush = () => new Promise(resolve => setImmediate(resolve))

test('实盘快照立即交给看板，独立事件只推送一次，退订后不再接收', () => {
  const shown = []
  const events = []
  const updates = new MarketUpdates(view => shown.push(view))
  const stop = updates.subscribe(items => events.push(items))
  const wave = { label: '炸板潮', count: 6 }
  updates.receive(state)
  const next = applyMarketPatch(state, { phase: 'open' })
  updates.receive(next)
  updates.alert(wave)
  stop()
  updates.alert(wave)
  assert.deepEqual(shown, [state, next])
  assert.equal(updates.latest, undefined)
  assert.deepEqual(events, [wave])
})

test('one price update preserves other markets, unrelated references and the original state', () => {
  const next = applyMarketPatch(state, { quotes: { sh000001: { ...index, price: 3004 } } })
  assert.equal(next.quotes.sh000001.price, 3004)
  assert.equal(index.price, 3002)
  assert.equal(next.quotes.N225, state.quotes.N225)
  for (const field of ['stocks', 'charts', 'breadth', 'index_funding']) assert.equal(next[field], state[field])
})

test('a coalesced patch clears only explicit tombstones and can reset the previous trading day', () => {
  const next = applyMarketPatch(state, {
    previous_trade_date: null,
    stocks: { b: null, c: { price: 12 } },
    index_funding: { sh000001: null },
    charts: { breadth: { ...meta, rev: 3 } },
    phase: 'break',
  })
  assert.deepEqual(next.stocks, { a: { price: 10 }, c: { price: 12 } })
  assert.equal(state.stocks.b.price, 20)
  assert.deepEqual(next.index_funding, {})
  assert.equal(next.charts.sh000001, meta)
  assert.equal(next.charts.breadth.rev, 3)
  assert.equal(next.previous_trade_date, null)
  assert.equal(next.phase, 'break')
})

test('load lines once per revision, independent of live prices, counts and feed metadata', async t => {
  const requests = []
  t.mock.method(globalThis, 'fetch', async url => {
    requests.push(url)
    if (requests.length === 1)
      return Response.json({
        sh000001: line,
        breadth: { symbol: 'breadth', kind: 'breadth', trade_date: day, points: [{ movers: { up: 1999, down: 0 } }] },
      })
    return Response.json({ sh000001: { ...line, replace_from: 0, points: [{ price: 3003 }] } })
  })
  let view
  const sync = new MarketSyncEngine(next => {
    view = next
  })
  sync.snapshot(state)
  sync.update({ quotes: { sh000001: { ...index, price: 3005 } }, breadth: { movers: { up: 2011, down: 0 } } })
  await flush()
  assert.equal(view.quotes.sh000001.price, 3005)
  assert.equal(view.quotes.sh000001.points[0].price, 3001)
  assert.equal(view.breadth.movers.up, 2011)
  assert.equal(view.breadth.points[0].movers.up, 1999)
  const breadth = view.breadth
  sync.update({ charts: { sh000001: { ...meta, feed: { state: 'delayed' } } } })
  sync.update({ charts: { sh000001: { ...meta, rev: 2 } } })
  await flush()
  assert.deepEqual(requests, [
    '/api/series?date=' + day + '&symbols=sh000001,breadth',
    '/api/series?date=' + day + '&symbols=sh000001&cursors=0.abc',
  ])
  assert.equal(view.quotes.sh000001.points[0].price, 3003)
  assert.equal(view.breadth, breadth)
  assert.equal('points' in sync.state.quotes.sh000001, false)
})

test('late responses cannot replace newer revisions or cross a session reset', async t => {
  const requests = []
  t.mock.method(globalThis, 'fetch', (url, { signal }) => new Promise(resolve => requests.push({ resolve, signal })))
  let view
  const sync = new MarketSyncEngine(next => {
    view = next
  })
  sync.snapshot(state)
  sync.update({ charts: { sh000001: { ...meta, rev: 2 } } })
  requests[1].resolve(Response.json({ sh000001: line }))
  requests[0].resolve(Response.json({ sh000001: { ...line, points: [{ price: 0 }] } }))
  await flush()
  assert.equal(view.quotes.sh000001.points[0].price, 3001)
  sync.update({ charts: { sh000001: { ...meta, rev: 3 } } })
  sync.snapshot({ ...state, trade_date: '2026-12-14', charts: {} })
  assert.equal(requests[2].signal.aborted, true)
  requests[2].resolve(Response.json({ sh000001: line }))
  await flush()
  assert.deepEqual(view.quotes.sh000001.points, [])
})

test('background keeps enabled alert history and resumes only the paused charts', async t => {
  const requests = []
  t.mock.method(globalThis, 'fetch', async url => {
    requests.push(url)
    return Response.json({})
  })
  const sync = new MarketSyncEngine(() => {})
  sync.select(new Set([index.symbol]))
  sync.snapshot(state)
  sync.update({ charts: { breadth: { ...meta, rev: 2 } } })
  sync.select()
  await flush()
  assert.deepEqual(requests, ['/api/series?date=' + day + '&symbols=sh000001', '/api/series?date=' + day + '&symbols=breadth'])
})
