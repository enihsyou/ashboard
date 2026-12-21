import assert from 'node:assert/strict'
import test from 'node:test'
import { pipPages, pipStocks, movePip, restorePip } from '../src/pip-pages.ts'
import { createPipSession } from '../src/pip-session.ts'
import { drawPip, slideDuration } from '../src/pip-canvas.ts'

import { startPerformanceSample, stopPerformanceSample, getPerformanceSample } from '../src/performance-sample.ts'

globalThis.Path2D = class {
  constructor(path) { this.points = path ? [...path.points] : [] }
  moveTo(...point) { this.points.push(point) }
  lineTo(...point) { this.points.push(point) }
  arc(...point) { this.points.push(point) }
}

const stocks = Array.from('ABCDEFG', symbol => ({ symbol, name: symbol }))

test('pins stay separate from automatic pages and explicit groups split only at capacity', () => {
  const { pinned, pages } = pipPages(stocks, { limit: 3, slots: { B: 'pin', C: 1, E: 1, F: 1, G: 'hide' } })
  assert.deepEqual(pinned, [stocks[1]])
  assert.deepEqual(pages, [[stocks[0], stocks[3]], [stocks[2], stocks[4]], [stocks[5]]])
})

test('one pinned row fills a one-row window and hidden stocks never create a blank page', () => {
  assert.deepEqual(pipPages(stocks, { limit: 1, slots: { C: 'pin' } }), { pinned: [stocks[2]], pages: [[]] })
  assert.deepEqual(pipPages(stocks.slice(0, 1), { limit: 7, slots: { A: 'hide' } }).pages, [])
})

function recordingCanvas() {
  const labels = []
  const strokes = []
  const paths = []
  const backgrounds = []
  const baselines = []
  const flashes = []
  const stack = []
  const context = {
    x: 0, y: 0, scaleX: 1, globalAlpha: 1,
    setTransform() {}, beginPath() {}, rect() {}, clip() {},
    save() { stack.push({ x: this.x, y: this.y, scaleX: this.scaleX, globalAlpha: this.globalAlpha }) },
    restore() { Object.assign(this, stack.pop()) },
    scale(x) { this.scaleX *= x },
    createLinearGradient(...axis) {
      return { axis, stops: [], addColorStop(...stop) { this.stops.push(stop) } }
    },
    fillRect(x, y, width, height) {
      if (typeof this.fillStyle === 'object') {
        const { axis, stops } = this.fillStyle
        flashes.push({ axis, stops, rect: [x, y, width, height], alpha: this.globalAlpha })
      }
      else if (!x) backgrounds.push(this.fillStyle)
    },
    setLineDash(dash) { this.dash = dash },
    moveTo(x) { baselines.push([x]) },
    lineTo(x) { if (this.dash.length) baselines.at(-1).push(x) },
    stroke(path) { if (path) paths.push(path); strokes.push([this.dash, this.lineWidth, this.strokeStyle]) },
    translate(x, y) { this.x += x; this.y += y },
    measureText(text) { return { width: text.length * 10 } },
    fillText(text, x, y) { labels.push([text, this.x + x * this.scaleX, this.y + y]) },
  }
  const canvas = { getContext: () => context }
  return { canvas, labels, strokes, paths, baselines, backgrounds, flashes }
}

test('rows leave in order, pins stay live and a short page settles without a second draw', () => {
  const layout = pipPages(stocks.slice(0, 5), { limit: 4, slots: { B: 'pin' } })
  const { canvas, labels, flashes } = recordingCanvas()
  const quotes = new Map([['B', { price: 11, points: [] }]])
  const rolls = new Map()
  const draw = progress => drawPip(canvas, layout, quotes, 0, 'dark', progress, rolls)
  draw(0)
  labels.length = 0
  draw(.1)
  assert.equal(labels.length, 4)
  assert.equal(labels[0][0], 'A')
  assert.ok(labels[0][2] < 56)
  labels.length = 0
  quotes.set('B', { price: 12, points: [] })
  quotes.set('E', { price: 13, points: [] })
  draw(.6)
  assert.deepEqual(labels[1], ['12.00', 248, 20])
  assert.equal(labels[5][0], '13.00')
  assert.ok(labels[5][2] > 56)
  quotes.set('E', { price: 14, points: [] })
  draw(.9)
  assert.deepEqual(labels.at(-3), ['14.00', 248, 56])
  draw(1)
  assert.equal(flashes.length, 0)
  assert.equal(canvas.height / canvas.width, 148 / 390)
  labels.length = 0
  drawPip(canvas, layout, quotes, 1, 'dark', 0, rolls)
  assert.equal(labels.length, 0)
  drawPip(canvas, layout, quotes, 1, 'dark', 1, rolls)
  assert.deepEqual(labels.filter((_, i) => i % 4 === 0).map(([name]) => name), ['A', 'C', 'D'])
})

test('stock and ETF prices keep their right edges during entry, rolling and settlement', () => {
  const pair = ['sh600999', 'sz159241'].map(symbol => ({ symbol, name: symbol }))
  const layout = pipPages(pair, { limit: 1, slots: {} })
  const { canvas, labels } = recordingCanvas()
  const quotes = new Map(pair.map(({ symbol }) => [symbol, { price: 123.456, change: 1.234, points: [] }]))
  const rolls = new Map()
  drawPip(canvas, layout, quotes, 0, 'dark', 0, rolls)
  for (const index of [0, 1]) {
    const symbol = pair[1 - index].symbol
    const price = index ? '123.46' : '123.456'
    for (const progress of [.8, 1]) {
      drawPip(canvas, layout, quotes, index, 'dark', progress, rolls)
      assert.deepEqual(labels.slice(-3).map(([text, x]) => [text, x]),
        [[price, 248], ['—', 318], [index ? '+1.23' : '+1.234', 380]])
    }
    rolls.set(symbol, { before: { price: 123.44, points: [] }, start: 0 })
    for (const now of [95, 300]) {
      labels.length = 0
      drawPip(canvas, layout, quotes, 1 - index, 'dark', 0, rolls, now)
      const prices = labels.filter(([text]) => text === price)
      assert.ok(prices.length && prices.every(([, x]) => x === 248))
    }
    rolls.clear()
  }
})

test('video grows once per added row up to the limit and never resizes on page turns', () => {
  const { canvas } = recordingCanvas()
  const heights = []
  Object.defineProperty(canvas, 'height', {
    get() { return heights.at(-1) },
    set(value) { heights.push(value) },
  })
  for (const count of [2, 3, 4, 5]) {
    const layout = pipPages(stocks.slice(0, count), { limit: 4, slots: {} })
    for (const index of layout.pages.keys()) {
      drawPip(canvas, layout, new Map(), index, 'dark')
    }
  }
  assert.deepEqual(heights.map(height => height / canvas.width), [76 / 390, 112 / 390, 148 / 390])
})

test('long names and four-digit prices leave the chart and numeric columns aligned', () => {
  const { canvas, labels, baselines } = recordingCanvas()
  const layout = pipPages([{ symbol: 'A', name: '平安银行' }, { symbol: 'B', name: '中证新能源产业ETF' }],
    { limit: 4, slots: {} })
  const quote = { previous_close: 10, feed: {}, points: [{ time: '09:30', price: 10 }, { time: '10:00', price: 10 }] }
  drawPip(canvas, layout, new Map([
    ['A', { ...quote, price: 9.99 }],
    ['B', { ...quote, price: 1234.56 }],
  ]), 0, 'dark')
  assert.deepEqual(baselines, [[94, 180], [94, 180]])
  assert.deepEqual(labels.slice(1, 4).map(label => label[1]), labels.slice(5).map(label => label[1]))
})

test('each mini chart has a fine dashed close and a heavier red or green price line', () => {
  const { canvas, strokes } = recordingCanvas()
  const layout = pipPages(stocks.slice(0, 2), { limit: 4, slots: {} })
  const quote = { previous_close: 10, feed: {}, points: [{ time: '09:30', price: 10 }, { time: '10:00', price: 10 }] }
  drawPip(canvas, layout, new Map([
    ['A', { ...quote, price: 11, change: 1 }],
    ['B', { ...quote, price: 9, change: -1 }],
  ]), 0, 'dark')
  assert.deepEqual(strokes, [
    [[2, 2], 1, '#626975'], [[], 1.5, '#ff777e'],
    [[2, 2], 1, '#626975'], [[], 1.5, '#56cd98'],
  ])
})

test('a late intraday response preserves the live price and closing cancels queued redraws and refreshes', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'] })
  t.mock.method(performance, 'now', () => Date.now())
  let stream
  const original = globalThis.EventSource
  const originalMedia = globalThis.matchMedia
  globalThis.matchMedia = () => ({ matches: false })
  globalThis.window = globalThis
  globalThis.EventSource = class extends EventTarget {
    constructor() { super(); stream = this }
    close() { this.closed = true }
  }
  t.after(() => {
    delete globalThis.window
    globalThis.EventSource = original
    globalThis.matchMedia = originalMedia
  })
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({ kind: 'price', symbol: 'A', trade_date: '2026-12-15', points: [] }))
  const { canvas, labels, backgrounds } = recordingCanvas()
  const layout = pipPages(stocks.slice(0, 1), { limit: 4, slots: {} })
  const session = createPipSession(canvas, '2026-12-15', true)
  session.update(layout, 'dark')
  await Promise.resolve()
  stream.onmessage({ data: JSON.stringify([{ symbol: 'A', price: 11 }]) })
  await new Promise(resolve => setImmediate(resolve))
  t.mock.timers.tick(200)
  assert.equal(labels.at(-3)[0], '11.00')
  const firstStream = stream
  session.update(layout, 'light')
  assert.equal(backgrounds.at(-1), '#fff')
  assert.equal(labels.at(-3)[0], '11.00')
  assert.equal(stream, firstStream)
  session.update(layout, 'dark')
  assert.equal(backgrounds.at(-1), '#191b1f')
  session.update(pipPages(stocks.slice(0, 1), { limit: 1, slots: { A: 'pin' } }), 'dark')
  assert.equal(stream, firstStream)
  assert.equal(labels.at(-3)[0], '11.00')
  stream.onmessage({ data: JSON.stringify([{ symbol: 'A', price: 12 }]) })
  startPerformanceSample()
  const previous = backgrounds.length
  t.mock.timers.tick(30)
  assert.equal(backgrounds.length, previous)
  t.mock.timers.tick(5)
  assert.equal(backgrounds.length, previous + 1)
  t.mock.timers.tick(35)
  assert.equal(getPerformanceSample().pipFrames.priceAnimation.count, 2)
  t.mock.timers.tick(170)
  stopPerformanceSample()
  const { pipFrames, pipDrawing } = getPerformanceSample()
  assert.equal(pipFrames.priceAnimation.count, 2)
  assert.equal(pipFrames.priceAnimation.activeMs, 205)
  assert.equal(pipFrames.priceAnimation.pixels + pipFrames.other.pixels, pipDrawing.pixels)
  assert.equal(labels.at(-3)[0], '12.00')
  const heldFrames = backgrounds.length
  t.mock.timers.tick(400)
  assert.equal(backgrounds.length, heldFrames)
  stream.onmessage({ data: JSON.stringify([{ symbol: 'A', price: 13 }]) })
  t.mock.timers.tick(40)
  assert.equal(backgrounds.length, heldFrames + 1)
  const finalLabels = labels.length
  session.stop()
  await Promise.resolve()
  t.mock.timers.tick(120000)
  assert.equal(stream.closed, true)
  assert.equal(fetch.mock.callCount(), 1)
  assert.equal(labels.length, finalLabels)
})

test('price changes roll only changed digits and briefly tint the full row in the tick direction', () => {
  const layout = pipPages(stocks.slice(0, 1), { limit: 1, slots: {} })
  for (const direction of [-1, 1]) {
    const { canvas, labels, flashes } = recordingCanvas()
    const before = { price: 10.12, points: [] }
    const quotes = new Map([['A', { price: 10.12 + direction * .01, change: -1, points: [] }]])
    const rolls = new Map([['A', { before, start: 0 }]])
    assert.equal(drawPip(canvas, layout, quotes, 0, 'dark', 0, rolls, 0), 0)
    assert.deepEqual(labels[1], ['2', 248, 20])
    assert.equal(labels[2][2], 20 + direction * 26)
    assert.equal(labels[3][2], 20)
    assert.deepEqual(flashes[0], {
      axis: [0, 0, 390, 0], rect: [0, 3, 390, 35], alpha: .16,
      stops: [[0, 'transparent'], [1, direction > 0 ? '#ff777e' : '#56cd98']],
    })
    assert.equal(drawPip(canvas, layout, quotes, 0, 'dark', 0, rolls, 190), 810)
    assert.deepEqual(labels.slice(-3).map(([text, , y]) => [text, y]), [[(10.12 + direction * .01).toFixed(2), 20], ['—', 20], ['-1.00', 20]])
    assert.equal(flashes[1].alpha, .16)
    assert.equal(drawPip(canvas, layout, quotes, 0, 'dark', 0, rolls, 1000), 0)
    assert.equal(flashes[2].alpha, .16)
    assert.equal(drawPip(canvas, layout, quotes, 0, 'dark', 0, rolls, 1136), 0)
    assert.equal(flashes[3].alpha, .08)
    assert.equal(drawPip(canvas, layout, quotes, 0, 'dark', 0, rolls, 1272), undefined)
    assert.equal(flashes.length, 4)
    assert.equal(rolls.size, 0)
  }
})

test('changing rows after close keeps loaded prices on the very next frame', async t => {
  globalThis.window = globalThis
  t.after(() => { delete globalThis.window })
  const fetch = t.mock.method(globalThis, 'fetch', async url => {
    if (url === '/api/stock-quotes?symbols=A,B') {
      return Response.json(['A', 'B'].map(symbol => ({ symbol, price: 9.12, previous_close: 9, feed: { as_of: new Date().toISOString() }, points: [] })))
    }
    return Response.json({ kind: 'price', symbol: url.split('/')[3].split('?')[0], trade_date: '2026-12-16', points: [] })
  })
  const { canvas, labels } = recordingCanvas()
  const session = createPipSession(canvas, '2026-12-16', false)
  t.after(session.stop)
  const pair = stocks.slice(0, 2)
  session.update(pipPages(pair, { limit: 2, slots: {} }), 'dark')
  await new Promise(resolve => setImmediate(resolve))
  labels.length = 0
  session.update(pipPages(pair, { limit: 1, slots: { B: 'pin' } }), 'dark')
  session.update(pipPages(pair, { limit: 2, slots: { A: 1, B: 1 } }), 'dark')
  assert.deepEqual(labels.filter((_, i) => i % 4 === 1).map(([price]) => price), ['9.12', '9.12', '9.12'])
  assert.equal(fetch.mock.callCount(), 3)
})

test('a tick repaints one row, then just its digits until the background fades', () => {
  const { canvas, labels, flashes } = recordingCanvas()
  const layout = pipPages(stocks, { limit: 7, slots: {} })
  const before = { price: 10, points: [] }
  const quotes = new Map([['A', before]])
  const rolls = new Map()
  const draw = now => drawPip(canvas, layout, quotes, 0, 'dark', 0, rolls, now)
  startPerformanceSample()
  draw(0)
  labels.length = 0
  quotes.set('A', { price: 10.01, points: [] })
  rolls.set('A', { before, start: 10 })
  draw(10)
  draw(26)
  assert.deepEqual(labels.filter(([text]) => /^[A-G]$/.test(text)).map(([text]) => text), ['A'])
  assert.deepEqual(flashes.map(f => f.rect[0]), [0, 184])
  assert.equal(draw(210), 800)
  assert.equal(draw(610), 400)
  draw(1100)
  assert.equal(flashes.at(-1).rect[0], 0)
  stopPerformanceSample()
  const stats = getPerformanceSample().pipDrawing
  assert.equal(stats.fullFrames, 1)
  assert.equal(stats.rows, 2)
  assert.equal(stats.numberStrips, 2)
  assert.ok(stats.pixels > canvas.width * canvas.height)
})

test('sparkline keeps intraminute extremes in the scale and reuses the fixed prefix on retreat', () => {
  const { canvas, paths } = recordingCanvas()
  const layout = pipPages(stocks.slice(0, 1), { limit: 1, slots: {} })
  const rolls = new Map()
  function draw(bars, base = 9) {
    const points = bars.map(([price, high, low], i) => ({ price, high, low, time: '09:3' + i }))
    drawPip(canvas, layout, new Map([['A', { previous_close: base, points }]]), 0, 'dark', 0, rolls)
    return paths.at(-1).points.map(point => point[1])
  }
  startPerformanceSample()
  const history = [[10.5, 11, 10], [11]]
  assert.deepEqual(draw([...history, [10.25]]), [0, -15, 7.5])
  assert.deepEqual(draw([...history, [12]]), [7.5, 0, -15])
  assert.deepEqual(draw([...history, [11, 12]]), [7.5, 0, 0])
  const next = [...history, [11, 12], [10.5]]
  assert.deepEqual(draw(next), [7.5, 0, 0, 7.5])
  assert.deepEqual(draw(next, 11), [7.5, 0, 0, 7.5])
  assert.deepEqual(draw([[10.5, 11, 9], ...next.slice(1)]), [0, -5, -5, 0])
  stopPerformanceSample()
  assert.equal(getPerformanceSample().pipDrawing.tailUpdates, 2)
  assert.equal(getPerformanceSample().pipDrawing.pathBuilds, 4)
})

test('desktop uses display density while iPhone keeps its 3x canvas', t => {
  const { canvas } = recordingCanvas()
  const layout = pipPages(stocks.slice(0, 4), { limit: 4, slots: {} })
  const draw = () => drawPip(canvas, layout, new Map(), 0, 'dark')
  globalThis.devicePixelRatio = 1.5
  t.after(() => { delete globalThis.devicePixelRatio })
  draw()
  assert.deepEqual([canvas.width, canvas.height], [585, 222])
  t.mock.getter(navigator, 'userAgent', () => 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7)')
  draw()
  assert.deepEqual([canvas.width, canvas.height], [1170, 444])
})

test('PiP-only funds can rotate alone, swap onto full pages, reorder and move to a new page', () => {
  const fund = { symbol: 'sh510300', name: '沪深300ETF' }
  let settings = { limit: 2, slots: {}, extras: [fund] }
  assert.deepEqual(pipPages(pipStocks([], settings), settings).pages, [[fund]])
  const shares = stocks.slice(0, 3)
  const current = () => pipStocks(shares, settings)
  const pages = () => pipPages(current(), settings).pages.map(page => page.map(s => s.symbol))
  settings = movePip(current(), settings, fund.symbol, 1, 'B')
  assert.deepEqual(pages(), [['A', fund.symbol], ['C', 'B']])
  settings = movePip(current(), settings, 'A', 1, fund.symbol)
  assert.deepEqual(pages(), [[fund.symbol, 'A'], ['C', 'B']])
  settings = movePip(current(), settings, 'C', 3)
  assert.deepEqual(pages(), [[fund.symbol, 'A'], ['B'], ['C']])
  settings = movePip(current(), settings, fund.symbol, 'hide')
  assert.deepEqual(pages(), [['A'], ['B'], ['C']])
  assert.deepEqual(shares, stocks.slice(0, 3))
})

test('restoring fills the last available page before creating another', () => {
  let settings = { limit: 3, slots: { A: 'pin', B: 1, C: 2, D: 3, E: 3, F: 'hide', G: 'hide' } }
  const restore = symbol => {
    settings = restorePip(pipStocks(stocks, settings), settings, symbol)
    return pipPages(pipStocks(stocks, settings), settings).pages.map(page => page.map(s => s.symbol))
  }
  assert.deepEqual(restore('F'), [['B'], ['C', 'F'], ['D', 'E']])
  assert.deepEqual(restore('G'), [['B', 'G'], ['C', 'F'], ['D', 'E']])
  settings = { limit: 2, slots: { A: 'hide' } }
  assert.deepEqual(restore('A'), [['B', 'C'], ['D', 'E'], ['F', 'G'], ['A']])
  settings = { limit: 1, slots: { A: 'pin', B: 'hide' } }
  assert.deepEqual(restore('B'), [[]])
  assert.equal(settings.slots.B, 0)
})

test('a slide keeps its 16 ms cadence and excludes the idle interval between pages', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'] })
  t.mock.method(performance, 'now', () => Date.now())
  globalThis.window = globalThis
  t.after(() => { delete globalThis.window })
  t.mock.method(globalThis, 'fetch', async url => url.startsWith('/api/stock-quotes')
    ? Response.json([])
    : Response.json({ kind: 'price', symbol: url.split('/')[3].split('?')[0], trade_date: '2026-12-18', points: [] }))
  const { canvas } = recordingCanvas()
  const session = createPipSession(canvas, '2026-12-18', false)
  t.after(session.stop)
  const layout = pipPages([...stocks, { symbol: 'H', name: 'H' }], { limit: 7, slots: {} })
  assert.equal(slideDuration(layout, 0), 576)
  session.update(layout, 'dark')
  await new Promise(resolve => setImmediate(resolve))
  startPerformanceSample()
  t.mock.timers.tick(8000)
  for (let i = 0; i < 36; i++) t.mock.timers.tick(16)
  t.mock.timers.tick(1000)
  stopPerformanceSample()
  const { slide } = getPerformanceSample().pipFrames
  assert.equal(slide.count, 36)
  assert.equal(slide.activeMs, 576)
  assert.ok(slide.pixels > 0 && slide.pixels < 20 * canvas.width * canvas.height)
})
