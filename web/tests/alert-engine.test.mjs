import assert from 'node:assert/strict'
import test from 'node:test'
import { AlertEngine, anomalyNotice } from '../src/alert-engine.ts'

const date = '2026-12-11'
const stock = { symbol: 'sz000001', name: '平安银行' }
const rule = { id: 'test', kind: 'anomaly', symbol: '*', enabled: true, minutes: 1, threshold: 1 }
const iso = seconds => new Date(Date.parse(date + 'T10:00:00+08:00') + seconds * 1000).toISOString()
const time = seconds => new Date(Date.parse(iso(seconds)) + 8 * 3600_000).toISOString().slice(11, 19)
const event = (seconds, fields) => ({
  ...stock, kind: 'stock', id: String(seconds), time: time(seconds), label: '急速拉升', direction: 'up', ...fields,
})
const snapshot = (seconds, items = []) => ({
  generated_at: iso(seconds), trade_date: date, phase: 'open', indexes: [],
  anomalies: { trade_date: date, items, feed: { status: 'live' } },
})

test('only fresh watched stock events speak, with per-label cooldown and no replay', () => {
  const engine = new AlertEngine()
  const evaluate = (at, items) => engine.evaluate([rule], [stock], snapshot(at, items), [])
  assert.deepEqual(evaluate(0, [event(0)]), [])
  assert.deepEqual(evaluate(1, [event(1, { symbol: 'other' }), event(0)]), [])
  assert.deepEqual(evaluate(2, [event(2)]), [anomalyNotice(event(2))])
  assert.deepEqual(evaluate(3, [event(3)]), [])
  const down = event(4, { direction: 'down', label: '急速下跌', quote: { change_pct: -1.2 } })
  assert.deepEqual(evaluate(4, [down]), [{ direction: 'down', text: '平安银行，急速下跌，今日下跌1.20%' }])
  assert.deepEqual(evaluate(62, [event(62), event(2), event(-30)]), [anomalyNotice(event(62))])
})

test('adding a stock, disabling alerts, and loading an initial page do not replay existing events', () => {
  const engine = new AlertEngine()
  const disabled = { ...rule, id: 'stock', symbol: stock.symbol, enabled: false }
  const loading = snapshot(0)
  loading.anomalies.feed.status = 'loading'
  assert.deepEqual(engine.evaluate([rule], [stock], loading, []), [])
  assert.deepEqual(engine.evaluate([rule], [], snapshot(1, [event(1)]), []), [])
  assert.deepEqual(engine.evaluate([rule], [stock], snapshot(2, [event(1)]), []), [])
  assert.deepEqual(engine.evaluate([rule, disabled], [stock], snapshot(3, [event(3)]), []), [])
  assert.deepEqual(engine.evaluate([rule], [stock], snapshot(4, [event(3)]), []), [])
  const up = event(5)
  const down = event(6, { label: '大笔卖出', direction: 'down' })
  assert.deepEqual(engine.evaluate([{ ...disabled, enabled: true }], [stock], snapshot(6, [down, up]), []),
    [anomalyNotice(up), anomalyNotice(down)])
})

test('price and day thresholds trigger on entry, rearm after cooldown and reset across a break', () => {
  const engine = new AlertEngine()
  const rules = ['above', 'below', 'gain', 'loss'].map(kind => ({
    ...rule, id: kind, kind, symbol: stock.symbol, threshold: kind === 'above' || kind === 'below' ? 10 : 3,
  }))
  const evaluate = (at, price, pct, phase = 'open') => engine.evaluate(rules, [stock], { ...snapshot(at), phase }, [
    { symbol: stock.symbol, name: stock.symbol, price, change_pct: pct, feed: { status: 'live', as_of: iso(at) } },
  ]).map(notice => notice.text)
  assert.deepEqual(evaluate(0, 9, -4), [])
  assert.deepEqual(evaluate(15, 11, 3), ['平安银行，股价上穿10元，现价11.00元', '平安银行，今日上涨3.00%'])
  assert.deepEqual(evaluate(30, 9, -3), ['平安银行，股价下穿10元，现价9.00元', '平安银行，今日下跌3.00%'])
  assert.deepEqual(evaluate(45, 11, 3), [])
  assert.deepEqual(evaluate(90, 11, 4), [])
  assert.equal(evaluate(105, 9, -4).length, 2)
  assert.deepEqual(evaluate(120, 9, -4, 'break'), [])
  assert.deepEqual(evaluate(135, 11, 4), [])
})

test('index and stock rolling windows use distinct samples and reject stale and missing data', () => {
  const engine = new AlertEngine()
  const index = { symbol: 'sh000001', name: '上证指数', feed: { status: 'partial', as_of: null } }
  const rules = [stock, index].map(({ symbol }) => ({ ...rule, id: symbol, kind: 'move', symbol }))
  const evaluate = (at, price, stamp = at) => engine.evaluate(rules, [stock],
    { ...snapshot(at), indexes: [{ ...index, price }] },
    [{ ...stock, price, feed: { status: 'live', as_of: iso(stamp) } }])
  assert.deepEqual(evaluate(0, 100), [])
  assert.deepEqual(evaluate(45, 102), [])
  assert.deepEqual(evaluate(60, 102).map(n => n.text), ['平安银行，近1分钟上涨2.00%', '上证指数，近1分钟上涨2.00%'])
  assert.deepEqual(evaluate(61, 103), [])
  assert.deepEqual(evaluate(120, 99, -20).map(n => n.direction), ['down'])
  assert.deepEqual(evaluate(360, 108), [])
})

test('flow rate uses actual yuan amounts, elapsed minutes and the feed timestamp', () => {
  const engine = new AlertEngine()
  const flow = { ...rule, kind: 'flow', minutes: 2, threshold: 2 }
  const evaluate = (at, amount, status = 'live') => engine.evaluate([flow], [], {
    ...snapshot(at), funding: {
      feed: { status, as_of: iso(at) }, current: { main_net: amount * 1e8 },
      points: [{ time: time(at - 120).slice(0, 5), main_net: 1e8 }],
    },
  }, [])
  assert.deepEqual(evaluate(0, 0), [])
  assert.deepEqual(evaluate(60, 6), [{ text: '大盘主力净流入，近2分钟平均每分钟增加2.50亿元', direction: 'up' }])
  assert.deepEqual(evaluate(120, 8), [])
  assert.deepEqual(evaluate(180, -8, 'delayed'), [])
  assert.deepEqual(evaluate(240, -3), [{ text: '大盘主力净流入，近2分钟平均每分钟减少2.00亿元', direction: 'down' }])
})

test('a new trading day or a modified rule takes a fresh baseline', () => {
  const engine = new AlertEngine()
  const gain = { ...rule, kind: 'gain', symbol: stock.symbol, threshold: 2 }
  const evaluate = (at, pct, active, day = date) => {
    const stamp = iso(at).replace(date, day)
    return engine.evaluate([active], [stock], { ...snapshot(at), generated_at: stamp, trade_date: day }, [
      { ...stock, price: 10.2, change_pct: pct, feed: { status: 'live', as_of: stamp } },
    ])
  }
  assert.deepEqual(evaluate(0, 0, gain), [])
  assert.equal(evaluate(15, (10.2 - 10) / 10 * 100, gain).length, 1)
  assert.deepEqual(evaluate(30, 4, { ...gain, threshold: 3 }), [])
  assert.deepEqual(evaluate(45, 0, gain), [])
  assert.deepEqual(evaluate(60, 3, gain, '2026-12-14'), [])
})
