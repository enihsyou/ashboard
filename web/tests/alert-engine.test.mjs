import assert from 'node:assert/strict'
import test from 'node:test'
import { AlertEngine, anomalyNotice, previewRule } from '../src/alert-engine.ts'

const date = '2026-12-11'
const stock = { symbol: 'sz000001', name: '平安银行' }
const rule = { id: 'test', kind: 'anomaly', symbol: stock.symbol, enabled: true, minutes: 1, threshold: 1 }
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
  const evaluate = (at, items) => engine.evaluate([], [stock], snapshot(at, items), [])
  assert.deepEqual(evaluate(0, [event(0)]), [])
  assert.deepEqual(evaluate(1, [event(1, { symbol: 'other' }), event(0)]), [])
  assert.deepEqual(evaluate(2, [event(2)]), [anomalyNotice(event(2))])
  assert.deepEqual(evaluate(3, [event(3)]), [])
  const down = event(4, { direction: 'down', label: '急速下跌', quote: { change_pct: -1.2 } })
  assert.deepEqual(evaluate(4, [down]), [{ direction: 'down', speech: '平安银行急速下跌！', text: '平安银行，急速下跌，今日下跌1.20%' }])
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
  const other = { symbol: 'sh600000', name: '浦发银行' }
  const otherEvent = event(3, { ...other, id: 'other-3' })
  assert.deepEqual(engine.evaluate([disabled], [stock, other], snapshot(3, [event(3), otherEvent]), []),
    [anomalyNotice(otherEvent)])
  assert.deepEqual(engine.evaluate([], [stock], snapshot(4, [event(3)]), []), [])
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
  assert.deepEqual(evaluate(60, 6), [{ speech: '大盘主力资金快速流入！', text: '大盘主力净流入，近2分钟平均每分钟增加2.50亿元', direction: 'up' }])
  assert.deepEqual(evaluate(120, 8), [])
  assert.deepEqual(evaluate(180, -8, 'delayed'), [])
  assert.deepEqual(evaluate(240, -3), [{ speech: '大盘主力资金快速流出！', text: '大盘主力净流入，近2分钟平均每分钟减少2.00亿元', direction: 'down' }])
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

test('index alerts use points for crossings and independent daily percentage thresholds', () => {
  const engine = new AlertEngine()
  const index = { symbol: 'sh000001', name: '上证指数', feed: { status: 'live' } }
  const rules = Object.entries({ above: 3500, below: 3450, gain: 1, loss: 2 }).map(([kind, threshold]) =>
    ({ ...rule, id: kind, kind, symbol: index.symbol, threshold }))
  const evaluate = (at, price, pct) => engine.evaluate(rules, [], {
    ...snapshot(at), indexes: [{ ...index, price, change_pct: pct }],
  }, []).map(item => item.text)
  assert.deepEqual(evaluate(0, 3470, 0), [])
  assert.deepEqual(evaluate(10, 3505, 1.01), ['上证指数，点位上穿3500点，当前3505.00点', '上证指数，今日上涨1.01%'])
  assert.deepEqual(evaluate(20, 3440, -1.1), ['上证指数，点位下穿3450点，当前3440.00点'])
  assert.deepEqual(evaluate(25, 3400, -2), ['上证指数，今日下跌2.00%'])
})

test('stock and index minute rises and falls use separate limits and switches', () => {
  const engine = new AlertEngine()
  const index = { symbol: 'sh000001', name: '上证指数', feed: { status: 'live' } }
  const rules = [stock, index].flatMap(({ symbol }) => [
    { ...rule, id: symbol + 'rise', kind: 'rise', symbol, threshold: 2, enabled: symbol === stock.symbol },
    { ...rule, id: symbol + 'fall', kind: 'fall', symbol, threshold: 3 },
  ])
  const evaluate = (at, price) => engine.evaluate(rules, [stock], {
    ...snapshot(at), indexes: [{ ...index, price }],
  }, [{ ...stock, price, feed: { status: 'live', as_of: iso(at) } }]).map(item => item.text)
  assert.deepEqual(evaluate(0, 100), [])
  assert.deepEqual(evaluate(60, 102), ['平安银行，近1分钟上涨2.00%'])
  assert.deepEqual(evaluate(120, 99.96), [])
  assert.deepEqual(evaluate(180, 95), ['平安银行，近1分钟下跌4.96%', '上证指数，近1分钟下跌4.96%'])
})

test('preview uses signed data and resets both price and minute baselines after lunch', () => {
  const points = ['11:28', '11:29', '11:30', '13:00', '13:01'].map((time, i) =>
    ({ time, value: [100, 101, 102, 105, 102][i] }))
  const preview = (kind, threshold, previousClose) => previewRule({ ...rule, kind, threshold }, points, previousClose)
  assert.deepEqual(preview('above', 101).map(p => p.hit), [false, true, false, false, false])
  assert.deepEqual(preview('above', 104).filter(p => p.hit), [])
  assert.deepEqual(preview('gain', 1, 100).map(p => p.value), [0, 1, 2, 5, 2])
  assert.deepEqual(preview('loss', 1), [])
  const falls = preview('fall', 2)
  assert.deepEqual(falls.map(p => p.time), ['11:29', '11:30', '13:01'])
  assert.deepEqual(falls.map(p => p.hit), [false, false, true])
  assert.ok(falls[2].value < 0)
  assert.deepEqual(preview('rise', 1).map(p => p.hit), [true, false, false])
  const flow = previewRule({ ...rule, kind: 'flow', minutes: 2 }, points.map(p => ({ ...p, value: p.value * 1e8 })))
  assert.deepEqual(flow, [{ time: '11:30', value: 1, hit: true }])
})

test('speed preview uses the selected lookback for both the line and the alert', () => {
  const points = [100, 101, 102, 103, 104, 104].map((value, i) => ({ time: '10:0' + i, value }))
  const latest = minutes => previewRule({ ...rule, kind: 'rise', minutes, threshold: 3 }, points).at(-1)
  assert.deepEqual(latest(1), { time: '10:05', value: 0, hit: false })
  assert.deepEqual(latest(5), { time: '10:05', value: 4, hit: true })
})
