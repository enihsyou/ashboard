import assert from 'node:assert/strict'
import test from 'node:test'
import { AlertBook, validRules } from '../src/alerts/alert-book.ts'
import { indexTargets, marketTargets } from '../src/alerts/target-catalog.ts'
import { subscriptionPlan } from '../src/market/subscription-plan.ts'
import { anomalyNotice, noticeText } from '../src/alerts/alert-notice.ts'
import { previewBreakouts } from '../src/alerts/breakout-monitor.ts'
import { AlertEngine, previewRule } from '../src/alerts/alert-engine.ts'

const date = '2026-12-11'
const stock = { symbol: 'sz000001', name: '平安银行', kind: 'stock' }
const targets = new Map([stock, ...indexTargets, ...marketTargets].map(target => [target.symbol, target]))
const fundTarget = { symbol: 'sh510300', kind: 'etf', name: '沪深300ETF' }
function bookFor(rules, watchlist) {
  assert.ok(validRules(rules))
  return new AlertBook(rules, watchlist)
}
const planFor = (rules, watch) => subscriptionPlan(bookFor(rules, watch))

function createEngine() {
  const engine = new AlertEngine()
  return {
    evaluate(rules, watchlist, snapshot, quotes, history, hidden, daily, anomalies, alerts) {
      const result = engine.evaluate(bookFor(rules, watchlist), snapshot, {
        now: Date.parse(snapshot.generated_at),
        quotes,
        history,
        hidden,
        daily,
        alerts,
      })
      anomalies?.push(...result.anomalies)
      for (const item of result.candidates) item.settle()
      return [...result.immediate, ...result.candidates].sort((a, b) => a.at - b.at).map(item => item.notice)
    },
  }
}

const rule = { id: 'test', kind: 'anomaly', target: stock, enabled: true, minutes: 1, threshold: 0 }
const iso = seconds => new Date(Date.parse(date + 'T10:00:00+08:00') + seconds * 1000).toISOString()
const time = seconds => new Date(Date.parse(iso(seconds)) + 8 * 3600_000).toISOString().slice(11, 19)
const event = (seconds, fields) => ({
  ...stock,
  kind: 'stock',
  id: String(seconds),
  time: time(seconds),
  label: '急速拉升',
  direction: 'up',
  ...fields,
})
const snapshot = (seconds, items = []) => ({
  generated_at: iso(seconds),
  trade_date: date,
  phase: 'open',
  quotes: {},
  stocks: {},
  anomalies: { trade_date: date, items, feed: { state: 'live' } },
})

test('only fresh watched stock events speak, once per event ID even within a minute', () => {
  const engine = createEngine()
  const evaluate = (at, items) => engine.evaluate([], [stock], snapshot(at, items), [])
  assert.deepEqual(evaluate(0, [event(0)]), [])
  assert.deepEqual(evaluate(1, [event(1, { symbol: 'other' }), event(0)]), [])
  assert.deepEqual(
    evaluate(2, [event(2)]).map(n => n.speech),
    ['平安银行，急速拉升！'],
  )
  const buy = event(3, { id: 'buy', label: '大笔买入' })
  assert.deepEqual(
    evaluate(3, [buy, event(3), event(2)]).map(n => n.event),
    ['急速拉升', '大笔买入'],
  )
  assert.deepEqual(evaluate(3, [buy, event(3)]), [])
  const down = event(4, { direction: 'down', label: '急速下跌' })
  const current = snapshot(4, [down])
  current.stocks[stock.symbol] = { change_pct: -1.2 }
  assert.deepEqual(engine.evaluate([], [stock], current, []), [
    {
      anomaly: true,
      priority: 2,
      direction: 'down',
      speech: '平安银行，急速下跌！',
      name: stock.name,
      security: stock,
      event: '急速下跌，今日下跌1.20%',
    },
  ])
  assert.deepEqual(
    evaluate(62, [event(62), event(2), event(-30)]).map(n => n.event),
    ['急速拉升'],
  )
})

test('adding a stock, disabling alerts, and loading an initial page do not replay existing events', () => {
  const engine = createEngine()
  const disabled = { ...rule, id: 'stock', enabled: false }
  const loading = snapshot(0)
  loading.anomalies.feed.state = 'loading'
  assert.deepEqual(engine.evaluate([rule], [stock], loading, []), [])
  assert.deepEqual(engine.evaluate([rule], [], snapshot(1, [event(1)]), []), [])
  assert.deepEqual(engine.evaluate([rule], [stock], snapshot(2, [event(1)]), []), [])
  const other = { symbol: 'sh600000', name: '浦发银行', kind: 'stock' }
  const otherEvent = event(3, { ...other, id: 'other-3' })
  assert.deepEqual(engine.evaluate([disabled], [stock, other], snapshot(3, [event(3), otherEvent]), []).map(noticeText), [
    '浦发银行，急速拉升',
  ])
  assert.deepEqual(engine.evaluate([], [stock], snapshot(4, [event(3)]), []), [])
  const up = event(5)
  const down = event(6, { label: '大笔卖出', direction: 'down' })
  assert.deepEqual(
    engine.evaluate([{ ...disabled, enabled: true }], [stock], snapshot(6, [down, up]), []).map(n => n.event),
    ['急速拉升', '大笔卖出'],
  )
})

test('集合竞价不触发阈值报警，开盘后迟到的竞价报价也不建立基线', () => {
  const engine = createEngine()
  const rules = [{ ...rule, kind: 'above', threshold: 10 }]
  const evaluate = (now, quoteAt, price, phase = 'open') =>
    engine.evaluate(rules, [stock], { ...snapshot(now), phase }, [
      { symbol: stock.symbol, price, feed: { state: 'live', as_of: iso(quoteAt) } },
    ])
  const open = -30 * 60 // 测试时钟以 10:00 为原点
  assert.deepEqual(evaluate(open - 2, open - 2, 9, 'preopen'), [])
  assert.deepEqual(evaluate(open - 1, open - 1, 11, 'preopen'), [])
  assert.deepEqual(evaluate(open, open - 1, 9), [])
  assert.deepEqual(evaluate(open, open, 11), [])
  assert.deepEqual(evaluate(open + 1, open + 1, 9), [])
  assert.equal(evaluate(open + 2, open + 2, 11).length, 1)
})

test('price and day thresholds trigger on entry, rearm after cooldown and reset across a break', () => {
  const engine = createEngine()
  const rules = ['above', 'below', 'gain', 'loss'].map(kind => ({
    ...rule,
    id: kind,
    kind,
    threshold: kind === 'above' || kind === 'below' ? 10 : 3,
  }))
  const evaluate = (at, price, pct, phase = 'open') =>
    engine
      .evaluate(rules, [stock], { ...snapshot(at), phase }, [
        { symbol: stock.symbol, name: stock.symbol, price, change_pct: pct, feed: { state: 'live', as_of: iso(at) } },
      ])
      .map(noticeText)
  assert.deepEqual(evaluate(0, 9, -4), [])
  assert.deepEqual(evaluate(15, 11, 3), ['平安银行，股价上穿10元，现价11.00元', '平安银行，今日上涨3.00%'])
  assert.deepEqual(evaluate(30, 9, -3), ['平安银行，股价下穿10元，现价9.00元', '平安银行，今日下跌3.00%'])
  assert.deepEqual(evaluate(45, 11, 3), [])
  assert.deepEqual(evaluate(90, 11, 4), [])
  assert.deepEqual(evaluate(105, 9, -4), ['平安银行，股价下穿10元，现价9.00元', '平安银行，今日下跌4.00%'])
  assert.deepEqual(evaluate(120, 9, -4, 'break'), [])
  assert.deepEqual(evaluate(135, 11, 4), [])
})

test('index and stock rolling windows use distinct samples and reject stale and missing data', () => {
  const engine = createEngine()
  const index = { symbol: 'sh000001', name: '上证指数', feed: { state: 'partial', as_of: null } }
  const rules = [stock, index].flatMap(({ symbol }) =>
    ['rise', 'fall'].map(kind => ({ ...rule, id: symbol + kind, kind, threshold: 1, target: targets.get(symbol) })),
  )
  const evaluate = (at, price, stamp = at) =>
    engine.evaluate(rules, [stock], { ...snapshot(at), quotes: { [index.symbol]: { ...index, price } } }, [
      { ...stock, price, feed: { state: 'live', as_of: iso(stamp) } },
    ])
  assert.deepEqual(evaluate(0, 100), [])
  const notices = evaluate(45, 102)
  assert.deepEqual(
    notices.map(n => n.security?.symbol),
    [stock.symbol, undefined],
  )
  assert.deepEqual(notices.map(noticeText), ['平安银行，近1分钟上涨2.00%', '上证指数，近1分钟上涨2.00%'])
  assert.deepEqual(evaluate(61, 103), [])
  assert.deepEqual(
    evaluate(120, 99, -20).map(n => n.direction),
    ['down'],
  )
  assert.deepEqual(evaluate(360, 108), [])
})

test('flow rate uses actual yuan amounts, elapsed minutes and the feed timestamp', () => {
  const engine = createEngine()
  const flow = { ...rule, kind: 'flow', target: marketTargets[0], minutes: 2, threshold: 2 }
  const evaluate = (at, amount, status = 'live') =>
    engine.evaluate(
      [flow],
      [],
      {
        ...snapshot(at),
        funding: {
          feed: { state: status, as_of: iso(at) },
          current: { main_net: amount * 1e8 },
          points: [{ time: time(at - 120).slice(0, 5), market: { main_net: 1e8 } }],
        },
      },
      [],
    )
  assert.deepEqual(evaluate(0, 0), [])
  assert.deepEqual(evaluate(60, 6), [
    {
      priority: 2,
      speech: '主力资金快速流入！',
      name: '主力净流入',
      security: undefined,
      event: '近2分钟平均每分钟增加2.50亿元',
      direction: 'up',
    },
  ])
  assert.deepEqual(evaluate(120, 8), [])
  assert.deepEqual(evaluate(180, -8, 'delayed'), [])
  assert.deepEqual(evaluate(240, -3), [
    {
      priority: 2,
      speech: '主力资金快速流出！',
      name: '主力净流入',
      security: undefined,
      event: '近2分钟平均每分钟减少2.00亿元',
      direction: 'down',
    },
  ])
})

test('a new trading day or a modified rule takes a fresh baseline', () => {
  const engine = createEngine()
  const gain = { ...rule, kind: 'gain', threshold: 2 }
  const evaluate = (at, pct, active, day = date) => {
    const stamp = iso(at).replace(date, day)
    return engine.evaluate([active], [stock], { ...snapshot(at), generated_at: stamp, trade_date: day }, [
      { ...stock, price: 10.2, change_pct: pct, feed: { state: 'live', as_of: stamp } },
    ])
  }
  assert.deepEqual(evaluate(0, 0, gain), [])
  assert.deepEqual(
    evaluate(15, ((10.2 - 10) / 10) * 100, gain).map(n => n.event),
    ['今日上涨2.00%'],
  )
  assert.deepEqual(evaluate(30, 4, { ...gain, threshold: 3 }), [])
  assert.deepEqual(evaluate(45, 0, gain), [])
  assert.deepEqual(evaluate(60, 3, gain, '2026-12-14'), [])
})

test('index alerts use points for crossings and independent daily percentage thresholds', () => {
  const engine = createEngine()
  const index = { symbol: 'sh000001', name: '上证指数', feed: { state: 'live' } }
  const rules = Object.entries({ above: 3500, below: 3450, gain: 1, loss: 2 }).map(([kind, threshold]) => ({
    ...rule,
    id: kind,
    kind,
    target: targets.get(index.symbol),
    threshold,
  }))
  const evaluate = (at, price, pct) =>
    engine
      .evaluate(
        rules,
        [],
        {
          ...snapshot(at),
          quotes: { [index.symbol]: { ...index, price, change_pct: pct } },
        },
        [],
      )
      .map(noticeText)
  assert.deepEqual(evaluate(0, 3470, 0), [])
  assert.deepEqual(evaluate(10, 3505, 1.01), ['上证指数，点位上穿3500点，当前3505.00点', '上证指数，今日上涨1.01%'])
  assert.deepEqual(evaluate(20, 3440, -1.1), ['上证指数，点位下穿3450点，当前3440.00点'])
  assert.deepEqual(evaluate(25, 3400, -2), ['上证指数，今日下跌2.00%'])
})

test('stock and index minute rises and falls use separate limits and switches', () => {
  const engine = createEngine()
  const index = { symbol: 'sh000001', name: '上证指数', feed: { state: 'live' } }
  const rules = [stock, index].flatMap(({ symbol }) => [
    { ...rule, id: symbol + 'rise', kind: 'rise', target: targets.get(symbol), threshold: 2, enabled: symbol === stock.symbol },
    { ...rule, id: symbol + 'fall', kind: 'fall', target: targets.get(symbol), threshold: 3 },
  ])
  const evaluate = (at, price) =>
    engine
      .evaluate(
        rules,
        [stock],
        {
          ...snapshot(at),
          quotes: { [index.symbol]: { ...index, price } },
        },
        [{ ...stock, price, feed: { state: 'live', as_of: iso(at) } }],
      )
      .map(noticeText)
  assert.deepEqual(evaluate(0, 100), [])
  assert.deepEqual(evaluate(60, 102), ['平安银行，近1分钟上涨2.00%'])
  assert.deepEqual(evaluate(120, 99.96), [])
  assert.deepEqual(evaluate(180, 95), ['平安银行，近1分钟下跌4.96%', '上证指数，近1分钟下跌4.96%'])
})

test('preview skips lunch prints and resets price crossings at the afternoon open', () => {
  const points = ['11:28', '11:29', '11:30', '13:00', '13:01'].map((time, i) => ({ time, value: [100, 101, 102, 105, 102][i] }))
  points.splice(3, 0, { time: '12:00', value: 110 })
  const preview = (kind, threshold, previousClose) => previewRule({ ...rule, kind, threshold }, points, previousClose)
  assert.deepEqual(
    preview('above', 101).map(p => p.hit),
    [false, true, false, false, false],
  )
  assert.deepEqual(
    preview('above', 104).filter(p => p.hit),
    [],
  )
  assert.deepEqual(
    preview('gain', 1, 100).map(p => p.value),
    [0, 1, 2, 5, 2],
  )
  assert.deepEqual(preview('loss', 1), [])
})

test('speed preview uses the selected lookback for both the line and the alert', () => {
  const points = [100, 101, 102, 102, 102, 104].map((value, i) => ({ time: '10:0' + i, value }))
  const latest = minutes => previewRule({ ...rule, kind: 'rise', minutes, threshold: 3 }, points).at(-1)
  assert.deepEqual(latest(1), { time: '10:05', value: (2 / 102) * 100, hit: false })
  assert.deepEqual(latest(5), { time: '10:05', value: 4, hit: true })
})

const rise = { ...rule, kind: 'rise', minutes: 30, threshold: 1 }
const flow = { ...rule, kind: 'flow', target: targets.get('funding'), minutes: 30, threshold: 2 }
const index = { symbol: 'sz399006', name: '创业板指', feed: { state: 'live' } }
const atTime = (time, day = date) => ({
  ...snapshot(0),
  trade_date: day,
  generated_at: day + 'T' + time + ':00+08:00',
})

test('a 30-minute rise starts at zero, follows the open, then rolls forward', () => {
  const points = [
    { time: '09:30', value: 3000 },
    { time: '09:31', value: 3000 },
    { time: '09:32', value: 3030 },
    { time: '09:45', value: 3060 },
    { time: '10:00', value: 3090 },
    { time: '10:02', value: 3030 },
  ]
  const series = previewRule(rise, points, 2900)
  assert.deepEqual(
    series.map(p => p.value),
    [0, 0, 1, 2, 3, 0],
  )
  assert.deepEqual(
    series.filter(p => p.hit).map(p => p.time),
    ['09:32'],
  )
})

test('the window counts trading minutes across lunch, including the first afternoon quote', () => {
  const points = [
    { time: '11:00', value: 100 },
    { time: '11:01', value: 100 },
    { time: '11:15', value: 200 },
    { time: '11:30', value: 100 },
    { time: '12:00', value: 999 },
    { time: '13:00', value: 102 },
    { time: '13:01', value: 103 },
    { time: '13:15', value: 198 },
    { time: '13:30', value: 102 },
  ]
  const series = previewRule({ ...rise, kind: 'fall' }, points)
  assert.deepEqual(series.slice(-5), [
    { time: '11:30', value: -50, hit: true },
    { time: '13:00', value: -49, hit: false },
    { time: '13:01', value: -48.5, hit: false },
    { time: '13:15', value: -1, hit: false },
    { time: '13:30', value: (-96 / 198) * 100, hit: false },
  ])
  assert.deepEqual(
    previewRule(rise, points)
      .filter(p => p.hit)
      .map(p => p.time),
    ['11:15', '13:00'],
  )
})

test('live speed alerts can fire before the window fills and restart each morning', () => {
  const engine = createEngine()
  const evaluate = (time, price, day) =>
    engine
      .evaluate(
        [{ ...rise, target: targets.get(index.symbol) }],
        [],
        {
          ...atTime(time, day),
          quotes: { [index.symbol]: { ...index, price } },
        },
        [],
      )
      .map(n => n.direction)
  assert.deepEqual(evaluate('09:30', 3000), [])
  assert.deepEqual(evaluate('09:32', 3030), ['up'])
  assert.deepEqual(evaluate('09:30', 3100, '2026-12-14'), [])
  assert.deepEqual(evaluate('09:31', 3101, '2026-12-14'), [])
  assert.deepEqual(evaluate('09:32', 3131, '2026-12-14'), ['up'])
})

test('live windows survive the break without waiting for another 30 minutes', () => {
  const engine = createEngine()
  const rules = [{ ...rise, target: targets.get(index.symbol) }]
  const evaluate = (time, price) =>
    engine
      .evaluate(
        rules,
        [],
        {
          ...atTime(time),
          quotes: { [index.symbol]: { ...index, price } },
        },
        [],
      )
      .map(n => n.direction)
  assert.deepEqual(evaluate('11:00', 100), [])
  assert.deepEqual(evaluate('11:30', 100), [])
  assert.deepEqual(engine.evaluate(rules, [], { ...atTime('12:00'), phase: 'break' }, []), [])
  assert.deepEqual(evaluate('13:00', 101), ['up'])
})

test('intraday history seeds stock and index windows without replaying past crossings', () => {
  const engine = createEngine()
  const rules = [rise, { ...rise, id: 'index', target: targets.get(index.symbol) }]
  const history = new Map([
    [
      stock.symbol,
      [
        { time: '10:00', price: 100 },
        { time: '10:01', price: 100 },
      ],
    ],
  ])
  const points = ['10:00', '10:01', '10:02', '10:03'].map(time => ({ time, price: 200 }))
  const evaluate = (time, stockPrice, indexPrice) => {
    const snap = atTime(time)
    return engine
      .evaluate(
        rules,
        [stock],
        {
          ...snap,
          quotes: { [index.symbol]: { ...index, price: indexPrice, points } },
        },
        [{ ...stock, price: stockPrice, feed: { state: 'live', as_of: snap.generated_at } }],
        history,
      )
      .map(n => n.speech)
  }
  assert.deepEqual(evaluate('10:30', 100, 204), [])
  assert.deepEqual(evaluate('10:31', 101, 205), ['平安银行，快速拉升！'])
  assert.deepEqual(evaluate('10:32', 100, 200), [])
  assert.deepEqual(evaluate('10:33', 100, 202), ['创业板指快速拉升！'])
})

test('flow uses elapsed minutes from zero at the open and a full trading window across lunch', () => {
  const points = [
    { time: '09:30', value: 0 },
    { time: '09:35', value: 10e8 },
    { time: '11:15', value: 70e8 },
    { time: '13:15', value: 10e8 },
  ]
  const series = previewRule(flow, points)
  assert.deepEqual(
    series.filter(p => p.hit),
    [
      { time: '09:35', value: 2, hit: true },
      { time: '13:15', value: -2, hit: true },
    ],
  )
  const engine = createEngine()
  const history = []
  const evaluate = ({ time, value }) => {
    const snap = atTime(time)
    history.push({ time, market: { main_net: value } })
    return engine
      .evaluate(
        [flow],
        [],
        {
          ...snap,
          funding: {
            feed: { state: 'live', as_of: snap.generated_at },
            current: { main_net: value },
            points: history,
          },
        },
        [],
      )
      .map(n => n.direction)
  }
  assert.deepEqual(points.map(evaluate), [[], ['up'], [], ['down']])
})

test('the first one-minute candle supplies the opening trade for preview and live prices', () => {
  const points = [
    { time: '09:30', value: 100 },
    { time: '09:31', value: 101 },
    { time: '09:32', value: 102 },
  ]
  assert.deepEqual(previewRule(rise, points, 95), [
    { time: '09:30', value: 0, hit: false },
    { time: '09:31', value: 1, hit: true },
    { time: '09:32', value: 2, hit: false },
  ])
  const engine = createEngine()
  const evaluate = (time, price) =>
    engine.evaluate(
      [{ ...rise, target: targets.get(index.symbol) }],
      [],
      {
        ...atTime(time),
        quotes: {
          [index.symbol]: {
            ...index,
            price,
            points: [
              { time: '09:30', price: 100, high: 100, low: 100 },
              { time: '09:31', price: 100.8, high: 100.8, low: 100 },
            ],
          },
        },
      },
      [],
    )
  assert.deepEqual(evaluate('09:31', 100.8), [])
  assert.equal(evaluate('09:32', 101).length, 1)
})

test('late intraday data establishes the initial direction without replaying a crossing', () => {
  const engine = createEngine()
  const points = ['10:00', '10:01', '10:02', '10:03'].map(time => ({ time, price: 100 }))
  const evaluate = (time, price, history = points) =>
    engine.evaluate(
      [{ ...rise, target: targets.get(index.symbol) }],
      [],
      {
        ...atTime(time),
        quotes: { [index.symbol]: { ...index, price, points: history } },
      },
      [],
    )
  assert.deepEqual(evaluate('10:30', 102, []), [])
  assert.deepEqual(evaluate('10:30', 102), [])
  assert.deepEqual(evaluate('10:31', 103), [])
  assert.deepEqual(evaluate('10:32', 100), [])
  assert.equal(evaluate('10:33', 101).length, 1)
})

test('hidden anomalies are consumed silently without suppressing fresh events after reselecting', () => {
  const engine = createEngine()
  const evaluate = (at, items, hidden) => engine.evaluate([], [stock], snapshot(at, items), [], undefined, hidden)
  evaluate(0, [], [])
  const hidden = event(1)
  const visible = event(2, { label: '主力买入' })
  assert.deepEqual(
    evaluate(2, [visible, hidden], ['急速拉升']).map(n => n.event),
    ['主力买入'],
  )
  assert.deepEqual(evaluate(3, [hidden], []), [])
  assert.deepEqual(
    evaluate(4, [event(4)], []).map(n => n.event),
    ['急速拉升'],
  )
})

test('only watched stocks alert and a stock exclusion does not silence another stock', () => {
  const engine = createEngine()
  const other = { symbol: 'sh600000', name: '浦发银行', kind: 'stock' }
  const filtered = { ...rule, excludedTypes: ['主力买入'] }
  const evaluate = (at, items, rules = [filtered], hidden = []) =>
    engine.evaluate(rules, [stock, other], snapshot(at, items), [], undefined, hidden)
  evaluate(0, [])
  const buy = event(1, { label: '主力买入' })
  const otherBuy = { ...buy, ...other, id: 'other-buy' }
  const unwatched = { ...buy, symbol: 'sz300750', id: 'unwatched' }
  assert.deepEqual(evaluate(1, [unwatched, buy, otherBuy]).map(noticeText), ['浦发银行，主力买入'])
  assert.deepEqual(evaluate(2, [buy], []), [])
  assert.deepEqual(evaluate(3, [event(3)], [filtered], ['急速拉升']), [])
  assert.deepEqual(evaluate(4, [event(4)], [{ ...filtered, enabled: false }]), [])
  assert.deepEqual(
    evaluate(5, [event(5)]).map(n => n.event),
    ['急速拉升'],
  )
})

test('speech preserves the event within twenty characters without shortening the displayed name', () => {
  const name = '股'.repeat(15)
  assert.equal(anomalyNotice(event(1, { name })).speech, name + '，急速拉升')
  const long = anomalyNotice(event(2, { name: name + '份' }))
  assert.equal(long.speech, '000001，急速拉升')
  assert.equal(long.name, name + '份')
  assert.equal(anomalyNotice(event(3, { label: '异动'.repeat(10) })).speech, '000001，出现异动')
})

test('an alert outside the visible page is delivered once without replaying the initial batch', () => {
  const engine = createEngine()
  const evaluate = at => {
    const snap = snapshot(at, [event(at, { symbol: 'unwatched' })])
    return engine.evaluate([], [stock], snap, [], undefined, [], undefined, undefined, [event(at)])
  }
  assert.deepEqual(evaluate(0), [])
  assert.deepEqual(evaluate(1).map(noticeText), ['平安银行，急速拉升'])
  assert.deepEqual(evaluate(1), [])
})

test('a visible and an overflow anomaly arriving before the same render each produce one notice', () => {
  const engine = createEngine()
  engine.evaluate([], [stock], snapshot(0), [])
  const snap = snapshot(2, [event(2, { label: '主力买入' })])
  const evaluate = () => engine.evaluate([], [stock], snap, [], undefined, [], undefined, undefined, [event(1)])
  assert.deepEqual(
    evaluate().map(n => n.event),
    ['急速拉升', '主力买入'],
  )
  assert.deepEqual(evaluate(), [])
})

test('only enabled stock price rules subscribe and each stock shares one history request', () => {
  const rise = { ...rule, id: 'rise', kind: 'rise', threshold: 1 }
  const fall = { ...rule, id: 'fall', kind: 'fall', threshold: 1 }
  const other = { symbol: 'sh600000', name: '浦发银行', kind: 'stock' }
  const above = { ...rule, id: 'above', target: other, kind: 'above', threshold: 10 }
  const muted = { ...rule, enabled: false }
  const disabled = { ...rise, id: 'other-rise', enabled: false, target: other }
  const plan = planFor([muted, rise, above, fall, disabled], [stock, other])
  assert.deepEqual(plan.symbols, ['sh600000', 'sz000001'])
  assert.deepEqual(plan.history, new Map([[stock.symbol, [rise, fall]]]))
  assert.deepEqual(plan.book.active, [rise, above, fall])
  assert.equal(plan.indexes, false)
  assert.equal(plan.funding, false)

  const market = planFor([flow, { ...rise, target: targets.get(index.symbol) }], [stock])
  assert.deepEqual(market.symbols, [])
  assert.equal(market.history.size, 0)
  assert.equal(market.indexes, true)
  assert.equal(market.funding, true)
})

test('a future tick cannot advance the price alert baseline', () => {
  const engine = createEngine()
  const above = { ...rule, kind: 'above', threshold: 10 }
  const evaluate = (now, stamp, price) =>
    engine.evaluate([above], [stock], snapshot(now), [{ ...stock, price, feed: { state: 'live', as_of: iso(stamp) } }])
  assert.deepEqual(evaluate(0, 0, 9), [])
  assert.deepEqual(evaluate(1, 480, 11), [])
  assert.equal(evaluate(2, 2, 11).length, 1)
})

test('a pullback from a minute high triggers both four and five minute alerts', () => {
  const points = [8.43, 8.43, 8.44, 8.43, 8.41, 8.4, 8.37].map((value, i) => ({
    time: '10:' + (29 + i),
    value,
    high: i === 3 ? 8.47 : value,
  }))
  for (const minutes of [4, 5]) {
    const fall = { ...rule, kind: 'fall', minutes, threshold: 1 }
    const hits = previewRule(fall, points).filter(p => p.hit)
    assert.deepEqual(
      hits.map(p => p.time),
      ['10:35'],
    )
    assert.equal(hits[0].value.toFixed(2), '-1.18')
    const engine = createEngine()
    const history = new Map([[stock.symbol, points.map(({ time, value, high }) => ({ time, price: value, high }))]])
    const evaluate = (time, price) => {
      const snap = atTime(time)
      return engine.evaluate([fall], [stock], snap, [{ ...stock, price, feed: { state: 'live', as_of: snap.generated_at } }], history)
    }
    assert.deepEqual(evaluate('10:34', 8.4), [])
    assert.equal(evaluate('10:35', 8.37)[0].event, '近' + minutes + '分钟下跌1.18%')
  }
})

test('a candle low expires at the left boundary while its close remains', () => {
  const points = [
    { time: '10:00', value: 100 },
    { time: '10:01', value: 100, low: 98 },
    { time: '10:02', value: 100 },
  ]
  const series = previewRule({ ...rule, kind: 'rise', threshold: 1 }, points)
  assert.equal(series[1].hit, true)
  assert.equal(series[2].value, 0)
})

test('ETF quote rules subscribe independently of stocks and ignore anomalies', () => {
  const symbol = 'sh510300'
  const fund = { ...rule, target: fundTarget, kind: 'above', threshold: 4.071 }
  const daily = { ...fund, id: 'daily', kind: 'gain', threshold: 1 }
  const speed = { ...fund, id: 'speed', kind: 'rise' }
  const plan = planFor([fund, daily, speed], [])
  assert.deepEqual(plan.symbols, [symbol])
  assert.deepEqual(plan.history.get(symbol), [speed])
  assert.equal(plan.indexes, false)
  const engine = createEngine()
  const evaluate = (at, price, change_pct) =>
    engine.evaluate([fund, daily], [], snapshot(at, [event(at, { symbol })]), [
      { symbol, price, change_pct, feed: { state: 'live', as_of: iso(at) } },
    ])
  assert.deepEqual(evaluate(0, 4.07, 0.99), [])
  assert.deepEqual(
    evaluate(2, 4.072, 1.01).map(n => n.event),
    ['价格上穿4.071元，现价4.072元', '今日上涨1.01%'],
  )
})

test('removing a watch can keep live alerts or delete only that symbol’s rules', () => {
  const above = { ...rule, id: 'above', kind: 'above', threshold: 10 }
  const fund = { symbol: 'sh510300', name: '沪深300ETF', kind: 'etf' }
  const price = { ...above, id: 'fund', target: fund }
  const rules = [above, rule, price]
  const book = new AlertBook(rules, [])
  assert.deepEqual(book.bySymbol.get(fund.symbol), [price])
  const saved = book.bySymbol.get(stock.symbol)
  assert.deepEqual(saved, [above, rule])
  const plan = planFor(saved, [])
  assert.deepEqual(plan.symbols, [stock.symbol])
  assert.equal(plan.indexes, false)
  const engine = createEngine()
  const evaluate = (at, value) =>
    engine.evaluate(saved, [], snapshot(at, [event(at)]), [{ ...stock, price: value, feed: { state: 'live', as_of: iso(at) } }])
  assert.deepEqual(evaluate(0, 9), [])
  assert.deepEqual(evaluate(1, 11).map(noticeText), ['平安银行，急速拉升', '平安银行，股价上穿10元，现价11.00元'])
  assert.deepEqual(engine.evaluate([saved[0]], [], snapshot(2, [event(2)]), []), [])
})

test('replacing watchlist without replacing rules preserves stock attribution so rules are not treated as indexes', () => {
  const other = { symbol: 'sh600000', name: '浦发银行', kind: 'stock' }
  const fund = { symbol: 'sh510300', name: '沪深300ETF', kind: 'etf' }
  const stockRule = { id: 'stock-above', kind: 'above', target: stock, enabled: true, minutes: 1, threshold: 10 }
  const keptRule = { id: 'other-above', kind: 'above', target: other, enabled: true, minutes: 1, threshold: 8 }
  const fundRule = { id: 'fund-above', kind: 'above', target: fund, enabled: true, minutes: 1, threshold: 4 }
  const indexRule = { id: 'idx-above', kind: 'above', target: targets.get('sh000001'), enabled: true, minutes: 1, threshold: 3500 }

  const nextRules = [stockRule, keptRule, fundRule]
  const plan = planFor(nextRules, [other])
  assert.deepEqual([...plan.book.catalog.securities.values()], [other, stock, fund])
  assert.equal(plan.indexes, false)
  assert.deepEqual(plan.symbols, [fund.symbol, other.symbol, stock.symbol])

  const withIndex = [stockRule, indexRule]
  assert.equal(planFor(withIndex, []).indexes, true)
})

const highRule = { ...rule, kind: 'newHigh', minutes: 1, threshold: 0 }

test('continuous funding highs update the record without postponing the next alert', () => {
  const engine = createEngine()
  const evaluate = (at, value) =>
    engine.evaluate(
      [{ ...highRule, target: targets.get('funding') }],
      [],
      {
        ...snapshot(at),
        funding: {
          feed: { state: 'live', as_of: iso(at) },
          current: { main_net: value * 1e8 },
          points: [{ time: '09:59', market: { main_net: -5e8 } }],
        },
      },
      [],
    )
  assert.deepEqual(evaluate(0, -4), [])
  assert.deepEqual(evaluate(30, -3.5), [])
  assert.deepEqual(evaluate(60, -3.1), [])
  assert.deepEqual(evaluate(119, -3), [])
  assert.equal(evaluate(120, -2.5)[0].quiet, 'small')
  assert.equal(evaluate(180, -2)[0].quiet, 'small')
  assert.deepEqual(
    evaluate(239, -1).map(n => [n.speech, n.quiet]),
    [['主力净流入，日内新高！', undefined]],
  )
  assert.deepEqual(evaluate(240, 0), [])
  assert.deepEqual(evaluate(241, -1.5), [])
  assert.deepEqual(
    evaluate(359, 0).map(n => [n.event, n.quiet]),
    [['日内新高，0.00 亿', 'small']],
  )
  assert.deepEqual(evaluate(360, 0), [])
})

test('intraday extremes are held until two trading minutes and reversals retrace at least half the move', () => {
  for (const [kind, sign, label, direction, reversalLabel, reversalDirection] of [
    ['newHigh', 1, '日内新高', 'up', '日内高点', 'down'],
    ['newLow', -1, '日内新低', 'down', '日内低点', 'up'],
  ]) {
    for (const [swing, remaining, reversal] of [
      [0.4, 0.2, true],
      [0.4, 0.21, false],
      [2, 0.9, true],
      [2, 1.01, false],
    ]) {
      const engine = createEngine()
      const rules = [{ ...highRule, kind }]
      const price = move => 100 + sign * move
      const evaluate = (at, move) =>
        engine.evaluate(
          rules,
          [stock],
          snapshot(at),
          [{ ...stock, price: price(move), feed: { state: 'live', as_of: iso(at) } }],
          new Map([[stock.symbol, [{ time: '10:00', price: price(-1) }]]]),
        )
      assert.deepEqual(evaluate(0, -1), [])
      assert.equal(evaluate(120, 0)[0].speech, `平安银行，${label}！`)
      assert.deepEqual(evaluate(150, 0.2), []) // keep 100 as the base when the extreme moves again
      assert.deepEqual(evaluate(180, swing), [])
      assert.deepEqual(evaluate(239, remaining), [])
      const event = reversal ? reversalLabel : label
      assert.deepEqual(evaluate(240, remaining), [
        {
          priority: 5,
          name: stock.name,
          security: stock,
          event: `${event}，${price(swing)}，现价 ${price(remaining)}`,
          speech: `平安银行，${event}！`,
          direction: reversal ? reversalDirection : direction,
        },
      ])
      assert.deepEqual(evaluate(241, swing + 0.1), []) // the deferred alert restarted the interval
      assert.deepEqual(evaluate(359, swing + 0.1), [])
      assert.equal(evaluate(360, swing + 0.1)[0].speech, `平安银行，${label}！`)
      assert.deepEqual(evaluate(480, swing + 0.1), [])
    }
  }
})

test('a completed bar inside the interval can report a high missed by live quotes', () => {
  const engine = createEngine()
  const anomalies = []
  const evaluate = (at, price, points) =>
    engine.evaluate(
      [highRule],
      [stock],
      snapshot(at),
      [{ ...stock, price, feed: { state: 'live', as_of: iso(at) } }],
      new Map([[stock.symbol, points]]),
      [],
      undefined,
      anomalies,
    )
  const history = [{ time: '10:00', price: 99 }]
  assert.deepEqual(evaluate(0, 99, history), [])
  assert.equal(evaluate(120, 100, history)[0].speech, '平安银行，日内新高！')
  assert.equal(evaluate(240, 100.1, [...history, { time: '10:03', price: 100.2, high: 101.2 }])[0].speech, '平安银行，日内高点！')
  assert.deepEqual(
    anomalies.map(({ time, label, direction, value }) => [time, label, direction, value]),
    [
      ['10:02:00', '日内新高', 'up', '100'],
      ['10:04:00', '日内高点', 'down', '100.1'],
    ],
  )
})

test('stock intraday anomalies share cooldown and minimum step without per-tick flooding', () => {
  const engine = createEngine()
  const rules = [
    { ...highRule, periods: [1, 5] },
    { ...highRule, id: 'low', kind: 'newLow', periods: [1] },
  ]
  const anomalies = []
  const evaluate = (at, price, extraPoints = []) =>
    engine.evaluate(
      rules,
      [stock],
      snapshot(at),
      [{ ...stock, price, feed: { state: 'live', as_of: iso(at) } }],
      new Map([[stock.symbol, [{ time: '09:59', price: 100, high: 101, low: 99 }, ...extraPoints]]]),
      [],
      new Map([[stock.symbol, { 5: { high: 102, low: 98 } }]]),
      anomalies,
    )

  assert.deepEqual(evaluate(0, 100), [])
  assert.deepEqual(anomalies, [])
  // Within the 2-minute window since 09:59, ordinary ticks do not flood the list.
  assert.deepEqual(evaluate(10, 101.5), [])
  assert.deepEqual(evaluate(20, 102), [])
  // Crossing the 5-day high promotes immediately and emits one list entry.
  assert.equal(evaluate(40, 103)[0].speech, '平安银行，5日新高！')
  // Repeated lows inside the window emit once when the window matures, not on every tick or bar close.
  assert.deepEqual(evaluate(50, 98), [])
  assert.deepEqual(evaluate(55, 97), [])
  assert.equal(evaluate(60, 96.9, [{ time: '10:00', price: 97, low: 96.9 }])[0].speech, '平安银行，日内新低！')
  assert.deepEqual(evaluate(65, 96.85), [])
  // Reaching 2 minutes with a tiny 0.1% step is suppressed; a 0.3%+ break emits the next entry.
  assert.equal(evaluate(180, 96.8)[0].quiet, 'small')
  assert.equal(evaluate(190, 96.5)[0].speech, '平安银行，日内新低！')
  assert.deepEqual(
    anomalies.map(({ symbol, time, label, direction, value }) => [symbol, time, label, direction, value]),
    [
      [stock.symbol, '10:00:40', '5日新高', 'up', '103'],
      [stock.symbol, '10:01:00', '日内新低', 'down', '96.9'],
      [stock.symbol, '10:03:10', '日内新低', 'down', '96.5'],
    ],
  )
})

test('deferred intraday candidate emits only one stock anomaly while waiting to settle', () => {
  const engine = new AlertEngine()
  const book = new AlertBook([{ ...highRule, kind: 'newLow' }], [stock])
  const history = new Map([[stock.symbol, [{ time: '09:55', price: 100, low: 100 }]]])
  const detect = (at, price) =>
    engine.evaluate(book, snapshot(at), {
      now: Date.parse(iso(at)),
      history,
      quotes: [{ ...stock, price, feed: { state: 'live', as_of: iso(at) } }],
    })
  assert.deepEqual(detect(0, 100).anomalies, [])
  const first = detect(10, 99.9)
  assert.equal(first.candidates.length, 1)
  assert.equal(first.anomalies.length, 1)
  const second = detect(12, 99.8)
  const third = detect(15, 99.7)
  assert.equal(second.candidates.length, 1)
  assert.deepEqual(second.anomalies, [])
  assert.deepEqual(third.anomalies, [])
  third.candidates[0].settle()
  assert.deepEqual(detect(20, 99.5).anomalies, [])
})

test('continuous index lows can alert every two trading minutes without a rebound', () => {
  const engine = createEngine()
  const rules = [{ ...highRule, kind: 'newLow', target: targets.get('sh000001') }]
  const evaluate = at =>
    engine.evaluate(
      rules,
      [],
      {
        ...snapshot(at),
        quotes: {
          sh000001: {
            symbol: 'sh000001',
            name: '上证指数',
            price: 4000 - at,
            points: [{ time: '10:00', price: 4000 }],
            feed: { state: 'live' },
          },
        },
      },
      [],
    )
  for (const [at, expected] of [
    [0, 0],
    [60, 0],
    [119, 0],
    [120, 1],
    [239, 0],
    [240, 1],
    [360, 1],
  ]) {
    assert.equal(evaluate(at).length, expected)
  }
})

test('breadth tracks intraday highs and lows on advancing counts without replaying earlier breaks', () => {
  const engine = createEngine()
  const rules = [
    { ...highRule, id: 'breadth-high', target: targets.get('breadth') },
    { ...highRule, id: 'breadth-low', kind: 'newLow', target: targets.get('breadth') },
  ]
  const evaluate = (at, up, down) =>
    engine.evaluate(
      rules,
      [],
      {
        ...snapshot(at),
        breadth: {
          movers: { up, down },
          feed: { state: 'live', as_of: iso(at) },
          points: [
            { time: '09:45', movers: { up: 3000, down: 2000 } },
            { time: '09:50', movers: { up: 2800, down: 2200 } },
          ],
        },
      },
      [],
    )
  assert.deepEqual(evaluate(0, 2900, 2100), [])
  const alerts = (at, up, down) => evaluate(at, up, down).map(({ name, event, speech, direction }) => [name, event, speech, direction])
  assert.deepEqual(alerts(1, 3001, 1999), [['涨跌家数', '上涨日内新高，3001 家', '上涨家数，日内新高！', 'up']])
  assert.deepEqual(evaluate(2, 3002, 1998), [])
  assert.deepEqual(alerts(3, 2799, 2201), [['涨跌家数', '上涨日内新低，2799 家', '上涨家数，日内新低！', 'down']])
})

test('stock and ETF highs use minute highs, survive lunch and exclude the recess', () => {
  for (const target of [stock, { symbol: 'sh510300', name: '沪深300ETF', kind: 'etf' }]) {
    const engine = createEngine()
    const rules = [{ ...highRule, target }]
    const watch = target === stock ? [stock] : []
    assert.deepEqual(planFor(rules, watch).history.get(target.symbol), rules)
    const history = new Map([[target.symbol, [{ time: '11:29', price: 10, high: 11 }]]])
    const evaluate = (at, price) =>
      engine.evaluate(rules, watch, snapshot(at), [{ ...target, price, feed: { state: 'live', as_of: iso(at) } }], history)
    assert.deepEqual(evaluate(5400, 10.5), [])
    engine.evaluate(rules, watch, { ...snapshot(5500), phase: 'break' }, [])
    assert.deepEqual(evaluate(10800, 11.05), [])
    assert.equal(evaluate(10860, 11.1)[0].security?.symbol, target.symbol)
  }
})

test('index waits for the chart and uses the earlier intraday low', () => {
  const engine = createEngine()
  const rules = [{ ...highRule, kind: 'newLow', target: targets.get('sh000001') }]
  const evaluate = (at, price, points) =>
    engine.evaluate(
      rules,
      [],
      {
        ...snapshot(at),
        quotes: { sh000001: { symbol: 'sh000001', name: '上证指数', price, points, feed: { state: 'live' } } },
      },
      [],
    )
  const history = [
    { time: '09:35', price: 3900 },
    { time: '09:40', price: 3950 },
  ]
  assert.deepEqual(evaluate(0, 3950, []), [])
  assert.deepEqual(evaluate(1, 3940, history), [])
  assert.deepEqual(evaluate(2, 3920, history), [])
  assert.equal(evaluate(3, 3899, history)[0].direction, 'down')
})

test('a live funding point already on the chart still announces once, and the next day starts fresh', () => {
  const engine = createEngine()
  const rules = [{ ...highRule, target: targets.get('funding') }]
  const evaluate = (at, value, day = date) => {
    const stamp = iso(at).replace(date, day)
    return engine.evaluate(
      rules,
      [],
      {
        ...snapshot(at),
        generated_at: stamp,
        trade_date: day,
        funding: {
          feed: { state: 'live', as_of: stamp },
          current: { main_net: value },
          points: [{ time: time(at).slice(0, 5), market: { main_net: value } }],
        },
      },
      [],
    )
  }
  assert.deepEqual(evaluate(0, 100), [])
  assert.deepEqual(evaluate(60, 90), [])
  assert.equal(evaluate(185, 101).length, 1)
  assert.deepEqual(evaluate(186, 101), [])
  assert.deepEqual(evaluate(240, 95), [])
  assert.deepEqual(evaluate(400, 110, '2026-12-14'), [])
})

test('a multi-day low supersedes shorter alerts immediately, then respects the same-period interval', () => {
  const engine = createEngine()
  const rules = [{ ...highRule, kind: 'newLow', periods: [1, 5, 10] }]
  const daily = new Map([[stock.symbol, { 5: { low: 7.94 }, 10: { low: 7.93 } }]])
  const evaluate = (at, price) =>
    engine
      .evaluate(
        rules,
        [stock],
        snapshot(at),
        [{ ...stock, price, feed: { state: 'live', as_of: iso(at) } }],
        new Map([[stock.symbol, [{ time: '09:59', price: 8 }]]]),
        [],
        daily,
      )
      .map(n => n.speech)
  assert.deepEqual(evaluate(0, 8), [])
  assert.deepEqual(evaluate(120, 7.95), ['平安银行，日内新低！'])
  assert.deepEqual(evaluate(121, 7.945), []) // a pending intraday low is superseded by the longer alerts
  assert.deepEqual(evaluate(122, 7.935), ['平安银行，5日新低！'])
  assert.deepEqual(evaluate(123, 7.925), ['平安银行，10日新低！'])
  assert.deepEqual(evaluate(182, 7.92), [])
  assert.deepEqual(evaluate(183, 7.92), [])
  assert.deepEqual(evaluate(184, 7.91), ['平安银行，10日新低！'])
  assert.deepEqual(evaluate(304, 7.91), [])
})

test('one ETF tick clearing every high emits only the longest enabled notice', () => {
  const engine = createEngine()
  const symbol = 'sh510300'
  const rules = [{ ...highRule, target: fundTarget, periods: [1, 5, 10, 20] }]
  const daily = new Map([[symbol, { 5: { high: 4.025 }, 10: { high: 4.031 }, 20: { high: 4.031 } }]])
  const evaluate = (at, price) =>
    engine.evaluate(
      rules,
      [],
      snapshot(at),
      [{ symbol, price, feed: { state: 'live', as_of: iso(at) } }],
      new Map([[symbol, [{ time: '09:59', price: 4 }]]]),
      [],
      daily,
    )
  assert.deepEqual(evaluate(0, 4), [])
  assert.deepEqual(
    evaluate(1, 4.032).map(n => n.event),
    ['20日新高，4.032'],
  )
})

test('only the index uses daily records while funding and breadth stay intraday', () => {
  const engine = createEngine()
  const rules = [
    { ...highRule, id: 'index', target: targets.get('sh000001'), periods: [1, 5, 20] },
    { ...highRule, id: 'funding', target: targets.get('funding') },
    { ...highRule, id: 'breadth', target: targets.get('breadth') },
  ]
  const plan = planFor(rules, [])
  assert.deepEqual(plan.symbols, [])
  assert.equal(plan.history.size, 0)
  assert.deepEqual([...plan.daily], ['sh000001'])
  const daily = new Map([['sh000001', { 5: { high: 4000 }, 20: { high: 4000 } }]])
  function evaluate(at) {
    const feed = { state: 'live', as_of: iso(at) }
    const time = '09:59'
    return engine.evaluate(
      rules,
      [],
      {
        ...snapshot(at),
        quotes: { sh000001: { symbol: 'sh000001', name: '上证指数', price: 4000 + at, points: [{ time, price: 4000 }], feed } },
        funding: { current: { main_net: (-2 + at) * 1e8 }, points: [{ time, market: { main_net: -2e8 } }], feed },
        breadth: { movers: { up: 3200 + at, down: 2200 - at }, points: [{ time, movers: { up: 3200, down: 2200 } }], feed },
      },
      [],
      undefined,
      [],
      daily,
    )
  }
  assert.deepEqual(evaluate(0), [])
  assert.deepEqual(
    evaluate(1).map(n => [n.event, n.direction]),
    [['20日新高，4001', 'up']],
  )
  assert.deepEqual(
    evaluate(60).map(n => [n.event, n.direction]),
    [
      ['日内新高，58.00 亿', 'up'],
      ['上涨日内新高，3260 家', 'up'],
    ],
  )
})

test('intraday extremes stay quiet for ten minutes after the open while the list keeps recording', () => {
  const engine = createEngine()
  const anomalies = []
  const evaluate = (time, price) =>
    engine.evaluate(
      [highRule],
      [stock],
      atTime(time),
      [{ ...stock, price, feed: { state: 'live', as_of: `${date}T${time}:00+08:00` } }],
      new Map([[stock.symbol, [{ time: '09:31', price: 100 }]]]),
      [],
      undefined,
      anomalies,
    )
  assert.deepEqual(evaluate('09:31', 100), [])
  assert.deepEqual(
    evaluate('09:33', 101).map(n => [n.speech, !!n.quiet]),
    [['平安银行，日内新高！', true]],
  )
  assert.deepEqual(
    evaluate('09:39', 102).map(n => [n.speech, !!n.quiet]),
    [['平安银行，日内新高！', true]],
  )
  assert.deepEqual(
    evaluate('09:41', 103).map(n => [n.speech, !!n.quiet]),
    [['平安银行，日内新高！', false]],
  )
  assert.deepEqual(
    anomalies.map(({ time, label, value }) => [time, label, value]),
    [
      ['09:33:00', '日内新高', '101'],
      ['09:39:00', '日内新高', '102'],
      ['09:41:00', '日内新高', '103'],
    ],
  )
})

test('opening extremes stay silent across settlement unless a fresh breakout replaces them', () => {
  for (const [kind, sign] of [
    ['newHigh', 1],
    ['newLow', -1],
  ]) {
    const book = bookFor([{ ...highRule, kind }], [stock])
    const history = new Map([[stock.symbol, [{ time: '09:31', price: 100 }]]])
    const engine = new AlertEngine()
    const run = (time, move) => {
      const snap = atTime(time)
      return engine.evaluate(book, snap, {
        now: Date.parse(snap.generated_at),
        history,
        quotes: [{ ...stock, price: 100 + sign * move, feed: { state: 'live', as_of: snap.generated_at } }],
      })
    }
    run('09:31', 0)
    assert.equal(run('09:38', 1).immediate[0].notice.quiet, 'opening')
    assert.deepEqual(run('09:39', 2).candidates, [])
    const settled = run('09:40', 1.5)
    assert.deepEqual(settled.candidates, [])
    assert.deepEqual(
      settled.immediate.map(item => item.notice.quiet),
      ['opening'],
    )
    assert.equal(settled.anomalies.length, 1)
    assert.deepEqual(run('09:41', 2).candidates, [])
    assert.equal(run('09:42', 3).candidates.length, 1)
  }
})

test('a new breakout at 09:40 supersedes a pending opening high', () => {
  const engine = createEngine()
  const run = (time, price) =>
    engine.evaluate(
      [highRule],
      [stock],
      atTime(time),
      [{ ...stock, price, feed: { state: 'live', as_of: atTime(time).generated_at } }],
      new Map([[stock.symbol, [{ time: '09:31', price: 100 }]]]),
    )
  run('09:31', 100)
  run('09:38', 101)
  run('09:39', 102)
  assert.deepEqual(
    run('09:40', 103).map(n => [n.event, n.quiet]),
    [['日内新高，103', undefined]],
  )
})

test('a multi-day extreme still speaks inside the quiet window', () => {
  const engine = createEngine()
  const rules = [{ ...highRule, periods: [1, 5] }]
  const evaluate = (time, price) =>
    engine.evaluate(
      rules,
      [stock],
      atTime(time),
      [{ ...stock, price, feed: { state: 'live', as_of: `${date}T${time}:00+08:00` } }],
      new Map([[stock.symbol, [{ time: '09:31', price: 100 }]]]),
      [],
      new Map([[stock.symbol, { 5: { high: 102, low: 98 } }]]),
    )
  assert.deepEqual(evaluate('09:31', 100), [])
  assert.deepEqual(
    evaluate('09:33', 103).map(n => [n.speech, !!n.quiet]),
    [['平安银行，5日新高！', false]],
  )
})

test('intraday retracements distinguish a full return from twice the breakout on both sides', () => {
  for (const [kind, sign, full, twice, direction] of [
    ['newHigh', 1, '冲高回落', '触顶反转', 'down'],
    ['newLow', -1, '探低回升', '触底反弹', 'up'],
  ]) {
    for (const [remaining, label] of [
      [0, full],
      [-1.99, full],
      [-2, twice],
      [-2.01, twice],
    ]) {
      const engine = createEngine()
      const rules = [{ ...highRule, kind }]
      const price = move => 100 + sign * move
      const evaluate = (at, move) =>
        engine.evaluate(
          rules,
          [stock],
          snapshot(at),
          [{ ...stock, price: price(move), feed: { state: 'live', as_of: iso(at) } }],
          new Map([[stock.symbol, [{ time: '10:00', price: price(-1) }]]]),
        )
      assert.deepEqual(evaluate(0, -1), [])
      assert.equal(evaluate(120, 0)[0].speech, `平安银行，日内${sign > 0 ? '新高' : '新低'}！`)
      assert.deepEqual(evaluate(150, 0.2), [])
      assert.deepEqual(evaluate(180, 2), [])
      assert.deepEqual(evaluate(239, remaining), [])
      assert.deepEqual(evaluate(240, remaining), [
        {
          priority: 5,
          name: stock.name,
          security: stock,
          event: `${label}，${price(2)}，现价 ${price(remaining)}`,
          speech: `平安银行，${label}！`,
          direction,
        },
      ])
      assert.deepEqual(evaluate(241, 1), [])
    }
  }
})

test('drawing above and below the baseline previews independent settlements at the same tick', () => {
  const line = [10, 10.05, 9.95, 10, 10]
  const highs = previewBreakouts(line, 'newHigh', 30)
  const lows = previewBreakouts(line, 'newLow', 30)
  assert.equal(highs[0], undefined)
  assert.deepEqual(highs[1], { label: '等待', state: 'wait' })
  assert.deepEqual(lows[2], { label: '等待', state: 'wait' })
  assert.deepEqual(highs[4], { label: '冲高回落', state: 'speech' })
  assert.deepEqual(lows[4], { label: '探低回升', state: 'speech' })
  assert.deepEqual(previewBreakouts([10, 10, 10], 'newHigh', 60), [undefined, undefined, undefined])
})

test('a one-cent high is quiet at two minutes and eligible after four', () => {
  const events = previewBreakouts([10, 10.01, 10, 10.02], 'newHigh', 120)
  assert.deepEqual(events[1], { label: '幅度过小', state: 'quiet' })
  assert.deepEqual(events[3], { label: '日内新高', state: 'speech' })
})

test('help chart shows a retraced breakout, a muted cent and a fresh high after four minutes', () => {
  const engine = createEngine()
  const evaluate = (at, price) =>
    engine.evaluate(
      [highRule],
      [stock],
      snapshot(at),
      [{ ...stock, price, feed: { state: 'live', as_of: iso(at) } }],
      new Map([[stock.symbol, [{ time: '10:00', price: 9.9 }]]]),
    )
  assert.deepEqual(evaluate(0, 9.9), [])
  assert.equal(evaluate(120, 10)[0].quiet, undefined)
  assert.deepEqual(evaluate(150, 10.01), [])
  assert.deepEqual(evaluate(180, 10.05), [])
  assert.deepEqual(evaluate(210, 10.03), [])
  assert.deepEqual(
    evaluate(240, 10.01).map(n => [n.event, n.quiet]),
    [['日内高点，10.05，现价 10.01', undefined]],
  )
  assert.deepEqual(evaluate(270, 10.02), [])
  assert.deepEqual(evaluate(300, 10.05), [])
  assert.deepEqual(evaluate(330, 10.04), [])
  assert.equal(evaluate(360, 10.06)[0].quiet, 'small')
  assert.deepEqual(evaluate(390, 10.03), [])
  assert.deepEqual(evaluate(420, 10.02), [])
  assert.deepEqual(evaluate(450, 10.05), [])
  assert.deepEqual(
    evaluate(480, 10.07).map(n => [n.event, n.quiet]),
    [['日内新高，10.07', undefined]],
  )
})

test('small moves preserve the last report time and price until a new extreme qualifies', () => {
  for (const [kind, sign, label] of [
    ['newHigh', 1, '日内新高'],
    ['newLow', -1, '日内新低'],
  ]) {
    const engine = createEngine()
    const price = cents => (1000 + sign * cents) / 100
    const evaluate = (at, cents) =>
      engine
        .evaluate(
          [{ ...highRule, kind }],
          [stock],
          snapshot(at),
          [{ ...stock, price: price(cents), feed: { state: 'live', as_of: iso(at) } }],
          new Map([[stock.symbol, [{ time: '10:00', price: price(-10) }]]]),
        )
        .map(n => [n.speech, n.quiet])
    const spoken = [[`平安银行，${label}！`, undefined]]
    assert.deepEqual(evaluate(0, -10), [])
    assert.deepEqual(evaluate(120, 0), spoken)
    assert.deepEqual(evaluate(150, 1), [])
    assert.equal(evaluate(240, 1)[0][1], 'small')
    assert.equal(evaluate(299, 2)[0][1], 'small')
    assert.deepEqual(evaluate(300, 3), spoken)
    assert.equal(evaluate(539, 4)[0][1], 'small')
    assert.deepEqual(evaluate(540, 5), spoken)
    assert.deepEqual(evaluate(570, -50), [])
    assert.deepEqual(evaluate(780, 5), [])
    assert.deepEqual(evaluate(781, 6), spoken)
  }
})

test('a late quote cannot revive a small breakout from the first two minutes', () => {
  const engine = createEngine()
  const evaluate = (at, price) =>
    engine.evaluate(
      [highRule],
      [stock],
      snapshot(at),
      [{ ...stock, price, feed: { state: 'live', as_of: iso(at) } }],
      new Map([[stock.symbol, [{ time: '10:00', price: 10 }]]]),
    )
  assert.deepEqual(evaluate(0, 10), [])
  assert.deepEqual(evaluate(30, 10.01), [])
  assert.deepEqual(
    evaluate(240, 10).map(n => [n.event, n.quiet]),
    [['冲高回落，10.01，现价 10', 'small']],
  )
  assert.deepEqual(evaluate(241, 10.01), [])
  assert.equal(evaluate(242, 10.02)[0].quiet, undefined)
})

test('minimum intraday steps scale by target type and leave multi-day breakouts audible', () => {
  const cases = [
    // Stock: 0.3% of 100 = 0.30
    [
      'stock',
      [highRule],
      [stock],
      (at, v) => [
        snapshot(at),
        [{ ...stock, price: v, feed: { state: 'live', as_of: iso(at) } }],
        new Map([[stock.symbol, [{ time: '10:00', price: 100 }]]]),
      ],
      100,
      100.29,
      100.3,
    ],
    // ETF: 0.2% of 4 = 0.008
    [
      'etf',
      [{ ...highRule, target: fundTarget }],
      [],
      (at, v) => [
        snapshot(at),
        [{ symbol: 'sh510300', price: v, feed: { state: 'live', as_of: iso(at) } }],
        new Map([['sh510300', [{ time: '10:00', price: 4 }]]]),
      ],
      4,
      4.007,
      4.008,
    ],
    // Index: 0.1% of 3000 = 3
    [
      'index',
      [{ ...highRule, target: targets.get('sh000001') }],
      [],
      (at, v) => [
        {
          ...snapshot(at),
          quotes: {
            sh000001: {
              target: targets.get('sh000001'),
              name: '上证指数',
              price: v,
              points: [{ time: '10:00', price: 3000 }],
              feed: { state: 'live' },
            },
          },
        },
        [],
      ],
      3000,
      3002.9,
      3003,
    ],
    // Funding: 3e8 (3 亿)
    [
      'funding',
      [{ ...highRule, target: targets.get('funding') }],
      [],
      (at, v) => [
        {
          ...snapshot(at),
          funding: {
            feed: { state: 'live', as_of: iso(at) },
            current: { main_net: v },
            points: [{ time: '10:00', market: { main_net: -4e8 } }],
          },
        },
        [],
      ],
      -4e8,
      -1.1e8,
      -1e8,
    ],
    // Breadth: 0.5% of total (3000 + 2000 + 200 = 5200 -> 26 家)
    [
      'breadth',
      [{ ...highRule, target: targets.get('breadth') }],
      [],
      (at, v) => [
        {
          ...snapshot(at),
          breadth: {
            movers: { up: v, down: 5000 - v },
            flat: 200,
            feed: { state: 'live', as_of: iso(at) },
            points: [{ time: '10:00', movers: { up: 3000, down: 2000 } }],
          },
        },
        [],
      ],
      3000,
      3025,
      3026,
    ],
  ]
  for (const [label, rules, watch, build, base, small, exact] of cases) {
    const first = createEngine()
    first.evaluate(rules, watch, ...build(0, base))
    assert.equal(first.evaluate(rules, watch, ...build(120, small))[0].quiet, 'small', `${label} below step`)
    const second = createEngine()
    second.evaluate(rules, watch, ...build(0, base))
    assert.equal(second.evaluate(rules, watch, ...build(120, exact))[0].quiet, undefined, `${label} at step`)
  }
  // Opening silence establishes the baseline for the following four trading minutes.
  const openEngine = createEngine()
  const evalOpen = (clock, price) =>
    openEngine.evaluate(
      [highRule],
      [stock],
      atTime(clock),
      [{ ...stock, price, feed: { state: 'live', as_of: `${date}T${clock}:00+08:00` } }],
      new Map([[stock.symbol, [{ time: '09:31', price: 100 }]]]),
    )
  assert.deepEqual(evalOpen('09:31', 100), [])
  assert.equal(evalOpen('09:39', 100.05)[0].quiet, 'opening')
  assert.equal(evalOpen('09:41', 100.1)[0].quiet, 'small')
  assert.equal(evalOpen('09:43', 100.15)[0].quiet, undefined)
  // A multi-day breakout is never muted for small step.
  const multi = createEngine()
  const multiRules = [{ ...highRule, periods: [1, 5] }]
  const daily = new Map([[stock.symbol, { 5: { high: 100.05 } }]])
  const evalMulti = (at, price) =>
    multi.evaluate(
      multiRules,
      [stock],
      snapshot(at),
      [{ ...stock, price, feed: { state: 'live', as_of: iso(at) } }],
      new Map([[stock.symbol, [{ time: '10:00', price: 100 }]]]),
      [],
      daily,
    )
  assert.deepEqual(evalMulti(0, 100), [])
  assert.deepEqual(
    evalMulti(120, 100.06).map(n => [n.speech, n.quiet]),
    [['平安银行，5日新高！', undefined]],
  )
})

test('detection emits unsettled candidates and uses an explicit clock independently of snapshot age', () => {
  const engine = new AlertEngine()
  const book = new AlertBook([highRule], [])
  const staleSnapshot = snapshot(-600)
  const history = new Map([[stock.symbol, [{ time: '10:00', price: 100 }]]])
  const detect = (at, price) =>
    engine.evaluate(book, staleSnapshot, {
      now: Date.parse(iso(at)),
      history,
      quotes: [{ ...stock, price, feed: { state: 'live', as_of: iso(at) } }],
    })
  assert.deepEqual(detect(0, 100), { immediate: [], marketAnomalies: [], candidates: [], anomalies: [] })
  const first = detect(120, 101)
  assert.equal(first.immediate.length, 0)
  assert.equal(first.candidates[0].eventKey, 'newHigh1')
  assert.equal(first.anomalies[0].eventKey, 'newHigh1')
  assert.ok(!first.anomalies[0].id.includes('日内新高'))
  assert.equal(first.anomalies[0].label, '日内新高')
  const revised = detect(122, 100.4).candidates[0]
  assert.equal(revised.eventKey, 'highPoint')
  assert.equal(revised.notice.event, '日内高点，101，现价 100.4')
  assert.equal(revised.dueAt, first.candidates[0].dueAt)
  first.candidates[0].settle()
  revised.settle()
  assert.equal(detect(240, 102).candidates.length, 0)
  assert.equal(detect(242, 102).candidates.length, 1)
})

test('flip alerts record silent opening crosses, ignore flat ticks, debounce bounces and survive lunch', () => {
  const engine = createEngine()
  const rules = [
    { ...highRule, id: 'stock-flip', kind: 'flip', target: stock },
    { ...highRule, id: 'index-flip', kind: 'flip', target: targets.get('sh000001') },
  ]
  const atTime = clock => Date.parse(`${date}T${clock}+08:00`)
  const snap = (clock, indexPrice, phase = 'open') => ({
    generated_at: new Date(atTime(clock)).toISOString(),
    trade_date: date,
    phase,
    quotes: {
      sh000001: { symbol: 'sh000001', name: '上证指数', price: indexPrice, previous_close: 3000, points: [], feed: { state: 'live' } },
    },
    stocks: {},
    anomalies: { trade_date: date, items: [], feed: { state: 'live' } },
  })
  const quote = (clock, price) => [
    {
      symbol: stock.symbol,
      name: stock.name,
      price,
      previous_close: 10,
      points: [],
      feed: { state: 'live', as_of: new Date(atTime(clock)).toISOString() },
    },
  ]
  // Flat open does not establish a side; first non-zero tick sets the baseline without firing.
  assert.deepEqual(engine.evaluate(rules, [stock], snap('09:30:05', 3000), quote('09:30:05', 10)), [])
  assert.deepEqual(engine.evaluate(rules, [stock], snap('09:30:10', 3005), quote('09:30:10', 10.05)), [])
  assert.deepEqual(engine.evaluate(rules, [stock], snap('09:31:00', 2999), quote('09:31:00', 9.99)), [
    {
      quiet: 'opening',
      priority: 0,
      name: '平安银行',
      security: stock,
      direction: 'down',
      event: '由涨转跌，9.99',
      speech: '平安银行，由涨转跌！',
    },
    {
      quiet: 'opening',
      priority: 0,
      name: '上证指数',
      security: undefined,
      direction: 'down',
      event: '由涨转跌，2999',
      speech: '上证指数，由涨转跌！',
    },
  ])
  // Flat tick and brief bounce across zero within 1 minute stay silent when returning below.
  assert.deepEqual(engine.evaluate(rules, [stock], snap('09:31:15', 3000), quote('09:31:15', 10)), [])
  assert.deepEqual(engine.evaluate(rules, [stock], snap('09:31:20', 3001), quote('09:31:20', 10.01)), [])
  assert.deepEqual(engine.evaluate(rules, [stock], snap('09:31:30', 2998), quote('09:31:30', 9.98)), [])
  // Reaching the minimum step triggers a flip after only 10 seconds across zero.
  assert.deepEqual(engine.evaluate(rules, [stock], snap('09:31:50', 3002), quote('09:31:50', 10.02)), [])
  assert.deepEqual(engine.evaluate(rules, [stock], snap('09:32:00', 3003), quote('09:32:00', 10.03)), [
    {
      quiet: 'opening',
      priority: 0,
      name: '平安银行',
      security: stock,
      direction: 'up',
      event: '由跌转涨，10.03',
      speech: '平安银行，由跌转涨！',
    },
    {
      quiet: 'opening',
      priority: 0,
      name: '上证指数',
      security: undefined,
      direction: 'up',
      event: '由跌转涨，3003',
      speech: '上证指数，由跌转涨！',
    },
  ])
  // State survives lunch break so an afternoon gap below previous close flips immediately.
  assert.deepEqual(engine.evaluate(rules, [stock], snap('11:35:00', 3003, 'break'), quote('11:35:00', 10.03)), [])
  assert.deepEqual(engine.evaluate(rules, [stock], snap('13:00:05', 2995), quote('13:00:05', 9.95)), [
    { priority: 0, name: '平安银行', security: stock, direction: 'down', event: '由涨转跌，9.95', speech: '平安银行，由涨转跌！' },
    { priority: 0, name: '上证指数', security: undefined, direction: 'down', event: '由涨转跌，2995', speech: '上证指数，由涨转跌！' },
  ])
})

test('opening flow and market flips stay silent until 09:40 without replaying earlier hits', () => {
  const engine = createEngine()
  const rules = [flow, ...marketTargets.map(target => ({ ...rule, id: target.symbol, kind: 'flip', target }))]
  const run = (time, main_net, up) => {
    const snap = atTime(time)
    const feed = { state: 'live', as_of: snap.generated_at }
    return engine
      .evaluate(
        rules,
        [],
        {
          ...snap,
          funding: { current: { main_net }, points: [], feed },
          breadth: { movers: { up, down: 5000 - up }, flat: 0, points: [], feed },
        },
        [],
      )
      .map(n => [n.name, n.quiet])
  }
  assert.deepEqual(run('09:31', -1e8, 2400), [])
  assert.deepEqual(run('09:39', 20e8, 2600), [
    ['主力净流入', 'opening'],
    ['主力净流入', 'opening'],
    ['涨跌家数', 'opening'],
  ])
  assert.deepEqual(run('09:40', 20e8, 2400), [['涨跌家数', undefined]])
})

test('opening trend events use exchange time and leave the first audible market alert available', () => {
  const engine = new AlertEngine()
  const book = new AlertBook([], [stock])
  const types = ['低位反弹', '高位回落', '盘中强势', '盘中弱势']
  const run = (seconds, items) =>
    engine.evaluate(book, snapshot(seconds, items), {
      now: Date.parse(iso(seconds)),
      marketAnomalies: { enabled: true, types, cooldownMinutes: null },
    })
  const end = (Date.parse(atTime('09:40').generated_at) - Date.parse(iso(0))) / 1000
  run(end - 2, [])
  const trends = types.map((label, i) => event(end - 1, { id: label, label, symbol: i ? stock.symbol : 'sh600519' }))
  const result = run(end, [...trends, event(end - 1, { label: '封涨停板' })])
  assert.deepEqual(
    result.immediate.map(x => x.notice.quiet),
    [undefined, ...types.map(() => 'opening')],
  )
  assert.deepEqual(result.marketAnomalies, [])
  const next = event(end, { label: types[0], symbol: 'sh600519' })
  assert.equal(run(end, [next]).marketAnomalies.length, 1)
})

test('market funding and breadth flip alerts announce net inflow sign changes and breadth crossovers', () => {
  const engine = createEngine()
  const rules = [
    { ...highRule, id: 'funding-flip', kind: 'flip', target: targets.get('funding') },
    { ...highRule, id: 'breadth-flip', kind: 'flip', target: targets.get('breadth') },
  ]
  const evaluate = (seconds, mainNet, up, down) =>
    engine.evaluate(
      rules,
      [],
      {
        ...snapshot(seconds),
        funding: { current: { main_net: mainNet }, points: [], feed: { state: 'live', as_of: iso(seconds) } },
        breadth: { movers: { up, down }, flat: 100, points: [], feed: { state: 'live', as_of: iso(seconds) } },
      },
      [],
    )
  // Seed negative funding and down-leading breadth.
  assert.deepEqual(evaluate(0, -5e8, 2200, 2800), [])
  // Tie in breadth and zero funding keep prior state.
  assert.deepEqual(evaluate(10, 0, 2500, 2500), [])
  // Funding turns positive and advancing stocks overtake declining stocks.
  assert.deepEqual(evaluate(20, 1.25e8, 2620, 2480), [
    { priority: 0, name: '主力净流入', direction: 'up', event: '转正，1.25 亿', speech: '主力净流入转正！' },
    { priority: 0, name: '涨跌家数', direction: 'up', event: '上涨家数反超，涨 2620 跌 2480', speech: '上涨家数反超！' },
  ])
  // Small reversals need a full minute on the opposite side.
  assert.deepEqual(evaluate(21, -0.8e8, 2490, 2510), [])
  assert.deepEqual(evaluate(79, -0.8e8, 2490, 2510), [])
  // Large moves trigger immediately, even before the minute is up.
  assert.deepEqual(
    evaluate(80, -3e8, 2487, 2513).map(n => n.direction),
    ['down', 'down'],
  )
  assert.deepEqual(evaluate(81, 1e8, 2510, 2490), [])
  assert.deepEqual(evaluate(140, 1e8, 2510, 2490), [])
  assert.deepEqual(
    evaluate(141, 1e8, 2510, 2490).map(n => n.direction),
    ['up', 'up'],
  )
  assert.deepEqual(evaluate(142, -3e8, 2400, 2700), [
    { priority: 0, name: '主力净流入', direction: 'down', event: '转负，-3.00 亿', speech: '主力净流入转负！' },
    { priority: 0, name: '涨跌家数', direction: 'down', event: '下跌家数反超，涨 2400 跌 2700', speech: '下跌家数反超！' },
  ])
})

test('alert notices carry priorities across thresholds, breakouts, flips and unknown anomalies', () => {
  const engine = createEngine()
  const rules = [
    { ...rule, id: 'above', kind: 'above', threshold: 11 },
    { ...rule, id: 'gain', kind: 'gain', threshold: 5 },
    { ...rule, id: 'rise', kind: 'rise', threshold: 2, minutes: 1 },
    { ...rule, id: 'flip', kind: 'flip', threshold: 0 },
    { ...rule, id: 'multi', kind: 'newHigh', threshold: 0, minutes: 1, periods: [5] },
  ]
  const quote = (at, price, pct) => ({ ...stock, price, previous_close: 10, change_pct: pct, feed: { state: 'live', as_of: iso(at) } })
  const history = new Map([[stock.symbol, [{ time: '10:00', price: 9.8 }]]])
  const daily = new Map([[stock.symbol, { 5: { high: 10.5, low: 9.5 } }]])
  assert.deepEqual(engine.evaluate(rules, [stock], snapshot(0, []), [quote(0, 9.8, -2)], history, [], daily), [])
  const unknown = event(10, { label: '异动类型0xff', direction: 'neutral' })
  const notices = engine.evaluate(rules, [stock], snapshot(10, [unknown]), [quote(10, 11.2, 12)], history, [], daily)
  const bySpeech = new Map(notices.map(notice => [notice.speech, notice.priority]))
  assert.equal(bySpeech.get('平安银行，突破目标位！'), 0)
  assert.equal(bySpeech.get('平安银行，涨幅达标！'), 0)
  assert.equal(bySpeech.get('平安银行，由跌转涨！'), 0)
  assert.equal(bySpeech.get('平安银行，5日新高！'), 1)
  assert.equal(bySpeech.get('平安银行，快速拉升！'), 2)
  assert.equal(bySpeech.get('平安银行，异动类型0xff！'), 6)
})

test('flip timing restarts at flat or on return, and a full step bypasses the wait', () => {
  const engine = createEngine()
  const evaluate = (seconds, price) =>
    engine
      .evaluate([{ ...rule, kind: 'flip' }], [stock], snapshot(seconds), [
        { ...stock, price, previous_close: 10, points: [], feed: { state: 'live', as_of: iso(seconds) } },
      ])
      .map(n => n.direction)
  const alerts = []
  for (let seconds = 0; seconds <= 300; seconds += 15) {
    for (const direction of evaluate(seconds, seconds % 30 ? 9.99 : 10.01)) alerts.push([seconds, direction])
  }
  assert.deepEqual(alerts, [[15, 'down']])
  assert.deepEqual(evaluate(359, 10), [])
  assert.deepEqual(evaluate(360, 10.01), [])
  assert.deepEqual(evaluate(419, 10.02), [])
  assert.deepEqual(evaluate(420, 10.01), ['up'])
  assert.deepEqual(evaluate(421, 9.98), [])
  assert.deepEqual(evaluate(422, 9.97), ['down'])
})

test('ETF flips use a 0.2% step even with only percentage changes', () => {
  const engine = createEngine()
  const etf = { ...rule, kind: 'flip', target: fundTarget }
  const anomalies = []
  const evaluate = (seconds, pct) =>
    engine
      .evaluate(
        [etf],
        [],
        snapshot(seconds),
        [{ symbol: etf.target.symbol, price: 5, change_pct: pct, points: [], feed: { state: 'live', as_of: iso(seconds) } }],
        undefined,
        [],
        undefined,
        anomalies,
      )
      .map(n => n.direction)
  assert.deepEqual(evaluate(0, -0.01), [])
  assert.deepEqual(evaluate(1, 0.01), ['up'])
  assert.deepEqual(evaluate(2, -0.19), [])
  assert.deepEqual(evaluate(3, -0.2), ['down'])
  assert.deepEqual(anomalies, [])
})

test('stock alerts across flips, multi-day breakouts and thresholds emit stock anomalies while non-stocks stay out', () => {
  const engine = createEngine()
  const rules = [
    { ...rule, id: 'flip', kind: 'flip', threshold: 0 },
    { ...rule, id: 'multi', kind: 'newHigh', threshold: 0, periods: [5, 10] },
    { ...rule, id: 'above', kind: 'above', threshold: 10.5 },
    { ...rule, id: 'below', kind: 'below', threshold: 9.8 },
    { ...rule, id: 'gain', kind: 'gain', threshold: 4 },
    { ...rule, id: 'loss', kind: 'loss', threshold: 2 },
    { ...rule, id: 'rise', kind: 'rise', threshold: 3, minutes: 1 },
    { ...rule, id: 'fall', kind: 'fall', threshold: 3, minutes: 1 },
    { ...rule, id: 'idx-flip', kind: 'flip', target: targets.get('sh000001'), threshold: 0 },
    { ...rule, id: 'etf-above', kind: 'above', target: fundTarget, threshold: 4.5 },
  ]
  const anomalies = []
  const history = new Map([[stock.symbol, [{ time: '10:00', price: 9.9 }]]])
  const daily = new Map([[stock.symbol, { 5: { high: 10.4, low: 9.5 }, 10: { high: 10.8, low: 9.4 } }]])
  const run = (at, price, indexPrice, etfPrice) =>
    engine.evaluate(
      rules,
      [stock],
      {
        ...snapshot(at),
        quotes: {
          sh000001: { symbol: 'sh000001', name: '上证指数', price: indexPrice, previous_close: 3000, points: [], feed: { state: 'live' } },
        },
      },
      [
        { ...stock, price, previous_close: 10, change_pct: (price - 10) * 10, feed: { state: 'live', as_of: iso(at) } },
        { ...fundTarget, price: etfPrice, previous_close: 4.4, change_pct: 2, feed: { state: 'live', as_of: iso(at) } },
      ],
      history,
      [],
      daily,
      anomalies,
    )

  assert.deepEqual(run(0, 9.9, 2999, 4.4), [])
  assert.deepEqual(anomalies, [])
  run(10, 10.6, 3005, 4.6)
  run(20, 9.7, 2990, 4.3)
  assert.deepEqual(
    anomalies.map(({ symbol, time, label, direction }) => [symbol, time, label, direction]),
    [
      [stock.symbol, '10:00:10', '由跌转涨', 'up'],
      [stock.symbol, '10:00:10', '5日新高', 'up'],
      [stock.symbol, '10:00:10', '突破目标位', 'up'],
      [stock.symbol, '10:00:10', '涨幅达标', 'up'],
      [stock.symbol, '10:00:10', '快速拉升', 'up'],
      [stock.symbol, '10:00:20', '由涨转跌', 'down'],
      [stock.symbol, '10:00:20', '跌破目标位', 'down'],
      [stock.symbol, '10:00:20', '跌幅达标', 'down'],
      [stock.symbol, '10:00:20', '快速下跌', 'down'],
    ],
  )
})

test('market-wide anomaly alerts scan with empty watchlist, enforce trading-time cooldown across lunch and reset next day', () => {
  const engine = new AlertEngine()
  const book = new AlertBook([], [])
  const marketConfig = { enabled: true, types: ['封涨停板', '打开涨停'], cooldownMinutes: 15 }
  const atTime = (day, hms) => Date.parse(`${day}T${hms}+08:00`)
  const makeSnap = (day, hms, items, phase = 'open') => ({
    generated_at: new Date(atTime(day, hms)).toISOString(),
    trade_date: day,
    phase,
    quotes: {},
    stocks: {},
    anomalies: { trade_date: day, items, feed: { state: 'live' } },
  })
  const makeItem = (id, symbol, name, time, label = '封涨停板') => ({
    id,
    symbol,
    name,
    kind: 'stock',
    time,
    label,
    direction: 'up',
    value: null,
  })
  const run = (day, hms, items, { phase = 'open', hidden = [], marketAnomalies = marketConfig, alerts = [] } = {}) =>
    engine.evaluate(book, makeSnap(day, hms, items, phase), {
      now: atTime(day, hms),
      hidden,
      marketAnomalies,
      alerts,
    })

  // Initial snapshot establishes baseline without replaying existing items or setting cooldown.
  const baseline = makeItem('b0', 'sh600519', '贵州茅台', '10:00:00')
  assert.deepEqual(run(date, '10:00:00', [baseline]).marketAnomalies, [])

  // First fresh hit triggers immediately; stale (>1m) and unselected types are skipped.
  const first = makeItem('m1', 'sh600519', '贵州茅台', '10:01:00')
  const stale = makeItem('m-stale', 'sz000002', '万科A', '09:59:00')
  const unselected = makeItem('m-other', 'sz000002', '万科A', '10:01:00', '主力买入')
  const r1 = run(date, '10:01:00', [unselected, stale, first, baseline])
  assert.deepEqual(r1.immediate, [])
  assert.deepEqual(
    r1.marketAnomalies.map(x => [x.symbol, x.label, x.priority]),
    [['sh600519', '封涨停板', 1]],
  )

  // Within 15-min cooldown: same (symbol, label) suppressed; different label or different symbol still triggers.
  const withinCooldown = makeItem('m2', 'sh600519', '贵州茅台', '10:15:59')
  const diffLabel = makeItem('m3', 'sh600519', '贵州茅台', '10:15:59', '打开涨停')
  const diffStock = makeItem('m4', 'sz300750', '宁德时代', '10:15:59')
  const r2 = run(date, '10:15:59', [diffStock, diffLabel, withinCooldown, first])
  assert.deepEqual(
    r2.marketAnomalies.map(x => [x.symbol, x.label]),
    [
      ['sh600519', '打开涨停'],
      ['sz300750', '封涨停板'],
    ],
  )

  // At exactly 15 trading minutes (10:16:00), cooldown expires and refreshes timer.
  const expired = makeItem('m5', 'sh600519', '贵州茅台', '10:16:00')
  const r3 = run(date, '10:16:00', [expired, withinCooldown])
  assert.deepEqual(
    r3.marketAnomalies.map(x => x.symbol),
    ['sh600519'],
  )

  // Overflow alerts also go through market anomaly detection and respect hidden types.
  const overflow = makeItem('ov1', 'sz002594', '比亚迪', '10:17:00')
  assert.deepEqual(run(date, '10:17:00', [expired], { hidden: ['封涨停板'], alerts: [overflow] }).marketAnomalies, [])
  const overflow2 = makeItem('ov2', 'sz002594', '比亚迪', '10:17:10')
  assert.deepEqual(
    run(date, '10:17:10', [expired], { alerts: [overflow2] }).marketAnomalies.map(x => x.symbol),
    ['sz002594'],
  )

  // Trigger at 11:25:00, survive lunch break, suppress at 13:05:00 (10 trading min), trigger at 13:10:00 (15 trading min).
  const preLunch = makeItem('m-lunch', 'sh600519', '贵州茅台', '11:25:00')
  assert.equal(run(date, '11:25:00', [preLunch]).marketAnomalies.length, 1)
  assert.deepEqual(run(date, '11:35:00', [preLunch], { phase: 'break' }).marketAnomalies, [])
  assert.deepEqual(run(date, '13:00:00', [preLunch]).marketAnomalies, []) // afternoon baseline
  const after5 = makeItem('m-pm1', 'sh600519', '贵州茅台', '13:05:00')
  assert.deepEqual(run(date, '13:05:00', [after5, preLunch]).marketAnomalies, [])
  const after15 = makeItem('m-pm2', 'sh600519', '贵州茅台', '13:10:00')
  assert.equal(run(date, '13:10:00', [after15, after5]).marketAnomalies.length, 1)

  // Next trading day clears cooldowns so the same stock can alert immediately after baseline.
  const nextDay = '2026-12-14'
  assert.deepEqual(run(nextDay, '09:30:00', []).marketAnomalies, [])
  const nextHit = makeItem('next1', 'sh600519', '贵州茅台', '09:31:00')
  assert.equal(run(nextDay, '09:31:00', [nextHit]).marketAnomalies.length, 1)
})

test('watched stock anomaly takes immediate priority without cooldown or duplicate market trigger', () => {
  const engine = new AlertEngine()
  const other = { symbol: 'sh600000', name: '浦发银行', kind: 'stock' }
  const mutedRule = { id: 'muted-other', kind: 'anomaly', target: other, enabled: false, minutes: 1, threshold: 0 }
  const book = new AlertBook([mutedRule], [stock, other])
  const marketAnomalies = { enabled: true, types: ['封涨停板'], cooldownMinutes: 15 }
  const evalAt = (at, items) => engine.evaluate(book, snapshot(at, items), { now: Date.parse(iso(at)), marketAnomalies })

  evalAt(0, [])
  const w1 = event(1, { id: 'w1', label: '封涨停板' })
  const w2 = event(2, { id: 'w2', label: '封涨停板' })
  const mutedHit = event(2, { ...other, id: 'o1', label: '封涨停板' })
  const r1 = evalAt(2, [mutedHit, w2, w1])
  // Watched stock fires twice in immediate (no cooldown), never in marketAnomalies.
  assert.deepEqual(
    r1.immediate.map(x => x.notice.security?.symbol),
    [stock.symbol, stock.symbol],
  )
  // Watched stock with disabled single-stock anomaly rule falls through to marketAnomalies.
  assert.deepEqual(
    r1.marketAnomalies.map(x => x.symbol),
    [other.symbol],
  )
  // Disabled master switch emits nothing to marketAnomalies.
  const unwatched = event(3, { symbol: 'sz300750', name: '宁德时代', id: 'u1', label: '封涨停板' })
  const r2 = engine.evaluate(book, snapshot(3, [unwatched, w2]), {
    now: Date.parse(iso(3)),
    marketAnomalies: { ...marketAnomalies, enabled: false },
  })
  assert.deepEqual(r2.marketAnomalies, [])
})

test('满 60 个交易分钟时按小时冷却的提醒恢复，「每日首次」仍静默直到次日', () => {
  const book = new AlertBook([], [])
  for (const cooldownMinutes of [60, null]) {
    const engine = new AlertEngine()
    const marketAnomalies = { enabled: true, types: ['封涨停板'], cooldownMinutes }
    const run = (day, seconds) => {
      const items = seconds ? [event(seconds, { id: day + ':' + seconds, label: '封涨停板' })] : []
      const current = snapshot(seconds, items)
      current.trade_date = current.anomalies.trade_date = day
      current.generated_at = iso(seconds).replace(date, day)
      return engine
        .evaluate(book, current, { now: Date.parse(current.generated_at), marketAnomalies })
        .marketAnomalies.map(item => item.symbol)
    }
    assert.deepEqual(run(date, 0), [])
    assert.deepEqual(run(date, 1), ['sz000001'])
    assert.deepEqual(run(date, 3600), [])
    assert.deepEqual(run(date, 3601), cooldownMinutes === 60 ? ['sz000001'] : [])
    assert.deepEqual(run('2026-12-14', 0), [])
    assert.deepEqual(run('2026-12-14', 1), ['sz000001'])
  }
})

test('a single stock can use market cooldown for limits and immediate alerts for volume and large buys', () => {
  const engine = new AlertEngine()
  const book = new AlertBook([{ ...rule, excludedTypes: ['封涨停板', '封跌停板', '主力卖出'] }], [stock])
  const marketAnomalies = { enabled: true, types: ['封涨停板', '封跌停板'], cooldownMinutes: 15 }
  const run = (at, items) =>
    engine.evaluate(book, snapshot(at, items), {
      now: Date.parse(iso(at)),
      hidden: ['封跌停板'],
      marketAnomalies,
    })
  run(0, [])
  const items = ['封涨停板', '封跌停板', '区间放量涨', '主力买入', '主力卖出', '封涨停板'].map((label, index) =>
    event(index + 1, { label }),
  )
  const result = run(6, items.reverse())
  assert.deepEqual(
    result.marketAnomalies.map(item => item.label),
    ['封涨停板'],
  )
  assert.deepEqual(
    result.immediate.map(item => item.at),
    [3, 4].map(at => Date.parse(iso(at))),
  )
})

test('limit waves are independent, short-lived and deduplicated by direction and timestamp', () => {
  const engine = new AlertEngine()
  const wave = { at: date + 'T10:00:00+08:00', count: 10, label: '炸板潮' }
  const now = Date.parse(wave.at)
  assert.equal(engine.evaluateWave(wave, date, now).speech, '炸板潮，近1分钟10只股票打开涨停！')
  assert.equal(engine.evaluateWave(wave, date, now + 1000), undefined)
  assert.equal(engine.evaluateWave({ ...wave, label: '翘板潮' }, date, now).direction, 'up')
  const boundary = new AlertEngine()
  assert.equal(boundary.evaluateWave(wave, date, now + 60000), undefined)
  assert.equal(boundary.evaluateWave(wave, date, now + 59999).direction, 'down')
  assert.equal(new AlertEngine().evaluateWave(wave, '2026-12-14', now), undefined)
})

test('future events cannot consume a watched alert or the only market broadcast of the day', () => {
  const engine = new AlertEngine()
  const book = new AlertBook([], [stock])
  const marketAnomalies = { enabled: true, types: ['封涨停板'], cooldownMinutes: null }
  const run = (at, items) => engine.evaluate(book, snapshot(at, items), { now: Date.parse(iso(at)), marketAnomalies })
  const pair = seconds => [event(seconds), event(seconds, { id: 'market-' + seconds, label: '封涨停板', symbol: 'sh600000' })]
  run(0, [])
  const future = run(1, pair(62))
  assert.deepEqual(future.immediate, [])
  assert.deepEqual(future.marketAnomalies, [])
  const current = run(2, pair(2))
  assert.deepEqual(
    current.immediate.map(item => item.notice.security.symbol),
    [stock.symbol],
  )
  assert.deepEqual(
    current.marketAnomalies.map(item => item.symbol),
    ['sh600000'],
  )
})
