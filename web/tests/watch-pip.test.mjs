import assert from 'node:assert/strict'
import test from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { openPipWindow, pipMode, pipModes } from '../src/pip/pip-window.ts'
import { pipSettings } from '../src/pip/pip-settings.ts'
import { pipPages, pipSecurities, movePip, restorePip } from '../src/pip/pip-pages.ts'
import { createPipSession } from '../src/pip/pip-session.ts'
import { slideDuration } from '../src/pip/pip-frame.ts'
import { drawPip } from '../src/pip/pip-canvas.ts'
import { marketRollDuration, marketStagger, sampleDigitRoll } from '../src/ui/number-roll.ts'

globalThis.Path2D = class {
  constructor(path) {
    this.prefix = path
    this.points = path ? [...path.points] : []
  }
  moveTo(...point) {
    this.points.push(point)
  }
  lineTo(...point) {
    this.points.push(point)
  }
  arc(...point) {
    this.points.push(point)
  }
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
  const frames = []
  const fills = []
  const labels = []
  const draws = []
  const strokes = []
  const paths = []
  const backgrounds = []
  const baselines = []
  const flashes = []
  const stack = []
  const context = {
    x: 0,
    y: 0,
    scaleX: 1,
    globalAlpha: 1,
    setTransform() {
      frames.push(performance.now())
    },
    beginPath() {},
    rect() {},
    clip() {},
    save() {
      stack.push({ x: this.x, y: this.y, scaleX: this.scaleX, globalAlpha: this.globalAlpha })
    },
    restore() {
      Object.assign(this, stack.pop())
    },
    scale(x) {
      this.scaleX *= x
    },
    createLinearGradient(...axis) {
      return {
        axis,
        stops: [],
        addColorStop(...stop) {
          this.stops.push(stop)
        },
      }
    },
    fillRect(x, y, width, height) {
      fills.push(width * height)
      if (typeof this.fillStyle === 'object') {
        const { axis, stops } = this.fillStyle
        flashes.push({ axis, stops, rect: [x, y, width, height], alpha: this.globalAlpha })
      } else if (!x) backgrounds.push(this.fillStyle)
    },
    setLineDash(dash) {
      this.dash = dash
    },
    moveTo(x) {
      baselines.push([x])
    },
    lineTo(x) {
      if (this.dash.length) baselines.at(-1).push(x)
    },
    stroke(path) {
      if (path) paths.push(path)
      strokes.push([this.dash, this.lineWidth, this.strokeStyle])
    },
    translate(x, y) {
      this.x += x
      this.y += y
    },
    measureText(text) {
      return { width: text.length * 10 }
    },
    fillText(text, x, y) {
      const entry = [text, this.x + x * this.scaleX, this.y + y]
      labels.push(entry)
      draws.push({ text, x: entry[1], y: entry[2], alpha: this.globalAlpha })
    },
  }
  const canvas = { getContext: () => context }
  return { canvas, context, labels, draws, strokes, paths, baselines, backgrounds, flashes, frames, fills }
}

test('rows leave in order, pins stay live and a short page settles without a second draw', () => {
  const layout = pipPages(stocks.slice(0, 5), { limit: 4, slots: { B: 'pin' } })
  const { canvas, labels, flashes } = recordingCanvas()
  const quotes = new Map([['B', { price: 11, points: [] }]])
  const rolls = new Map()
  const draw = progress => drawPip(canvas, layout, quotes, 0, 'dark', progress, rolls)
  draw(0)
  labels.length = 0
  draw(0.1)
  assert.equal(labels.length, 4)
  assert.equal(labels[0][0], 'A')
  assert.ok(labels[0][2] < 56)
  labels.length = 0
  quotes.set('B', { price: 12, points: [] })
  quotes.set('E', { price: 13, points: [] })
  draw(0.6)
  assert.deepEqual(labels[1], ['12.00', 248, 20])
  assert.equal(labels[5][0], '13.00')
  assert.ok(labels[5][2] > 56)
  quotes.set('E', { price: 14, points: [] })
  draw(0.9)
  assert.deepEqual(labels.at(-3), ['14.00', 248, 56])
  draw(1)
  assert.equal(flashes.length, 0)
  assert.equal(canvas.height / canvas.width, 148 / 390)
  labels.length = 0
  drawPip(canvas, layout, quotes, 1, 'dark', 0, rolls)
  assert.equal(labels.length, 0)
  drawPip(canvas, layout, quotes, 1, 'dark', 1, rolls)
  assert.deepEqual(
    labels.filter((_, i) => i % 4 === 0).map(([name]) => name),
    ['A', 'C', 'D'],
  )
})

test('stock and ETF prices keep their right edges during entry, rolling and settlement', () => {
  const pair = ['sh600999', 'sz159241'].map((symbol, i) => ({ symbol, name: symbol, kind: i ? 'etf' : 'stock' }))
  const layout = pipPages(pair, { limit: 1, slots: {} })
  const { canvas, labels } = recordingCanvas()
  const quotes = new Map(pair.map(({ symbol }) => [symbol, { price: 123.456, change: 1.234, points: [] }]))
  const rolls = new Map()
  drawPip(canvas, layout, quotes, 0, 'dark', 0, rolls)
  for (const index of [0, 1]) {
    const symbol = pair[1 - index].symbol
    const price = index ? '123.46' : '123.456'
    for (const progress of [0.8, 1]) {
      drawPip(canvas, layout, quotes, index, 'dark', progress, rolls)
      assert.deepEqual(
        labels.slice(-3).map(([text, x]) => [text, x]),
        [
          [price, 230],
          ['—', 312],
          [index ? '+1.23' : '+1.234', 380],
        ],
      )
    }
    rolls.set(symbol, { before: { price: 123.44, points: [] }, start: 0 })
    for (const now of [95, marketRollDuration + 100]) {
      labels.length = 0
      drawPip(canvas, layout, quotes, 1 - index, 'dark', 0, rolls, now)
      const prices = labels.filter(([text]) => text === price)
      assert.ok(prices.length && prices.every(([, x]) => x === 230))
    }
    rolls.clear()
  }
})

test('video sizes to the fullest page and never resizes on page turns', () => {
  const { canvas } = recordingCanvas()
  const heights = []
  Object.defineProperty(canvas, 'height', {
    get() {
      return heights.at(-1)
    },
    set(value) {
      heights.push(value)
    },
  })
  for (const count of [1, 2, 3, 4, 5]) {
    const layout = pipPages(stocks.slice(0, count), { limit: 4, slots: {} })
    for (const index of layout.pages.keys()) {
      drawPip(canvas, layout, new Map(), index, 'dark')
    }
  }
  assert.deepEqual(
    heights.map(height => height / canvas.width),
    [132 / 390, 112 / 390, 148 / 390],
  )
})

test('long names and four-digit prices leave the chart and numeric columns aligned', () => {
  const { canvas, labels, baselines } = recordingCanvas()
  const layout = pipPages(
    [
      { symbol: 'A', name: '平安银行' },
      { symbol: 'B', name: '中证新能源产业ETF' },
    ],
    { limit: 4, slots: {} },
  )
  const quote = {
    previous_close: 10,
    feed: {},
    points: [
      { time: '09:30', price: 10 },
      { time: '10:00', price: 10 },
    ],
  }
  drawPip(
    canvas,
    layout,
    new Map([
      ['A', { ...quote, price: 9.99 }],
      ['B', { ...quote, price: 1234.56 }],
    ]),
    0,
    'dark',
  )
  assert.deepEqual(baselines, [
    [94, 180],
    [94, 180],
  ])
  assert.deepEqual(
    labels.slice(1, 4).map(label => label[1]),
    labels.slice(5).map(label => label[1]),
  )
})

test('each mini chart has a fine dashed close and a heavier red or green price line', () => {
  const { canvas, strokes } = recordingCanvas()
  const layout = pipPages(stocks.slice(0, 2), { limit: 4, slots: {} })
  const quote = {
    previous_close: 10,
    feed: {},
    points: [
      { time: '09:30', price: 10 },
      { time: '10:00', price: 10 },
    ],
  }
  drawPip(
    canvas,
    layout,
    new Map([
      ['A', { ...quote, price: 11, change: 1 }],
      ['B', { ...quote, price: 9, change: -1 }],
    ]),
    0,
    'dark',
  )
  assert.deepEqual(strokes, [
    [[2, 2], 1, '#626975'],
    [[], 1.5, '#ff777e'],
    [[2, 2], 1, '#626975'],
    [[], 1.5, '#56cd98'],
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
    constructor() {
      super()
      stream = this
    }
    close() {
      this.closed = true
    }
  }
  t.after(() => {
    delete globalThis.window
    globalThis.EventSource = original
    globalThis.matchMedia = originalMedia
  })
  const fetch = t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ kind: 'price', symbol: 'A', trade_date: '2026-12-15', points: [] }),
  )
  const { canvas, labels, backgrounds, frames } = recordingCanvas()
  const layout = pipPages(stocks.slice(0, 1), { limit: 4, slots: {} })
  const session = createPipSession(drawPip.bind(null, canvas), '2026-12-15', true)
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
  const first = frames.length
  const previous = backgrounds.length
  t.mock.timers.tick(30)
  assert.equal(backgrounds.length, previous)
  t.mock.timers.tick(5)
  assert.equal(backgrounds.length, previous + 1)
  t.mock.timers.tick(35)
  assert.deepEqual(frames.slice(first), [235, 270])
  t.mock.timers.tick(450)
  assert.deepEqual(frames.slice(first), [235, 270, 720])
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

test('price changes roll only changed digits with spring motion, fade and row direction tint', () => {
  const layout = pipPages(stocks.slice(0, 1), { limit: 1, slots: {} })
  for (const direction of [-1, 1]) {
    const { canvas, context, labels, draws, flashes } = recordingCanvas()
    const before = { price: 10.12, points: [] }
    const nextPrice = (10.12 + direction * 0.01).toFixed(2)
    const quotes = new Map([['A', { price: 10.12 + direction * 0.01, change: -1, points: [] }]])
    const rolls = new Map([['A', { before, start: 0 }]])
    // At t=0: old digit sits at rest with full opacity; entering digit starts hidden; fixed prefix stays at y=20.
    assert.equal(drawPip(canvas, layout, quotes, 0, 'dark', 0, rolls, 0), 0)
    assert.equal(context.globalAlpha, 1)
    assert.deepEqual(draws[1], { text: '2', x: 230, y: 20, alpha: 1 })
    assert.deepEqual(draws[2], { text: nextPrice, x: 230, y: 20, alpha: 1 })
    assert.deepEqual(flashes[0], {
      axis: [0, 0, 390, 0],
      rect: [0, 2, 390, 36],
      alpha: 0.16,
      stops: [
        [0, 'transparent'],
        [1, direction > 0 ? '#ff777e' : '#56cd98'],
      ],
    })

    // Mid-roll: spring displacement and linear enter/exit opacity fade apply only to the changed digit.
    draws.length = 0
    const midTime = 60
    const mid = sampleDigitRoll(midTime, 0)
    assert.equal(drawPip(canvas, layout, quotes, 0, 'dark', 0, rolls, midTime), 0)
    assert.equal(context.globalAlpha, 1)
    const oldDigit = draws.find(item => item.text === '2')
    const newDigit = draws.find(item => item.text === nextPrice && item.y !== 20)
    const fixedPrefix = draws.find(item => item.text === nextPrice && item.y === 20)
    assert.ok(oldDigit && newDigit && fixedPrefix)
    const expectedOffset = direction * 26 * (1 - mid.progress)
    assert.ok(Math.abs(oldDigit.y - (20 + expectedOffset - direction * 26)) < 1e-6)
    assert.ok(Math.abs(oldDigit.alpha - mid.exitAlpha) < 1e-6)
    assert.ok(Math.abs(newDigit.y - (20 + expectedOffset)) < 1e-6)
    assert.ok(Math.abs(newDigit.alpha - mid.enterAlpha) < 1e-6)
    assert.equal(fixedPrefix.alpha, 1)

    // Near overshoot (~280 ms): old digit has already faded out; new digit slightly overshoots target y.
    draws.length = 0
    const overshootTime = 280
    assert.equal(drawPip(canvas, layout, quotes, 0, 'dark', 0, rolls, overshootTime), 0)
    assert.equal(
      draws.some(item => item.text === '2'),
      false,
    )
    const overshooting = draws.find(item => item.text === nextPrice && item.y !== 20)
    assert.ok(overshooting)
    assert.equal(overshooting.alpha, 1)
    assert.ok(direction > 0 ? overshooting.y < 20 : overshooting.y > 20)

    // At marketRollDuration, motion settles and flash holds until 1000 ms.
    assert.equal(drawPip(canvas, layout, quotes, 0, 'dark', 0, rolls, marketRollDuration), 1000 - marketRollDuration)
    assert.deepEqual(
      labels.slice(-3).map(([text, , y]) => [text, y]),
      [
        [nextPrice, 20],
        ['—', 20],
        ['-1.00', 20],
      ],
    )
    assert.equal(flashes.at(-1).alpha, 0.16)
    assert.equal(drawPip(canvas, layout, quotes, 0, 'dark', 0, rolls, 1000), 0)
    assert.equal(flashes.at(-1).alpha, 0.16)
    assert.equal(drawPip(canvas, layout, quotes, 0, 'dark', 0, rolls, 1136), 0)
    assert.equal(flashes.at(-1).alpha, 0.08)
    assert.equal(drawPip(canvas, layout, quotes, 0, 'dark', 0, rolls, 1272), undefined)
    assert.equal(rolls.size, 0)
  }
})

test('multi-digit PiP rolls stagger right to left by 18 ms and stay active until the leftmost digit settles', () => {
  const layout = pipPages(stocks.slice(0, 1), { limit: 1, slots: {} })
  const { canvas, context, draws } = recordingCanvas()
  const before = { price: 9.99, points: [] }
  const quotes = new Map([['A', { price: 10.0, points: [] }]])
  const rolls = new Map([['A', { before, start: 0 }]])
  // 9.99 -> 10.00 changes 4 digits with delays 0, 18, 36, 54 ms.
  const totalDuration = marketRollDuration + 3 * marketStagger
  // At 10 ms, only the rightmost changed digit has started moving; the other 2 previous '9's sit at y=20.
  assert.equal(drawPip(canvas, layout, quotes, 0, 'dark', 0, rolls, 10), 0)
  assert.equal(context.globalAlpha, 1)
  const oldNines = draws.filter(item => item.text === '9')
  assert.equal(oldNines.length, 3)
  assert.equal(oldNines[0].y, 20)
  assert.equal(oldNines[1].y, 20)
  assert.ok(oldNines[2].y < 20)
  // Still moving 1 ms before the leftmost digit finishes, then settles at totalDuration.
  assert.equal(drawPip(canvas, layout, quotes, 0, 'dark', 0, rolls, totalDuration - 1), 0)
  assert.equal(drawPip(canvas, layout, quotes, 0, 'dark', 0, rolls, totalDuration), 1000 - totalDuration)
})

test('changing rows after close keeps loaded prices on the very next frame', async t => {
  globalThis.window = globalThis
  t.after(() => {
    delete globalThis.window
  })
  const fetch = t.mock.method(globalThis, 'fetch', async url => {
    if (url === '/api/stock-quotes?symbols=A,B') {
      return Response.json(
        ['A', 'B'].map(symbol => ({ symbol, price: 9.12, previous_close: 9, feed: { as_of: new Date().toISOString() }, points: [] })),
      )
    }
    return Response.json(
      Object.fromEntries(['A', 'B'].map(symbol => [symbol, { kind: 'price', symbol, trade_date: '2026-12-16', points: [] }])),
    )
  })
  const { canvas, labels } = recordingCanvas()
  const session = createPipSession(drawPip.bind(null, canvas), '2026-12-16', false)
  t.after(session.stop)
  const pair = stocks.slice(0, 2)
  session.update(pipPages(pair, { limit: 2, slots: {} }), 'dark')
  await new Promise(resolve => setImmediate(resolve))
  labels.length = 0
  session.update(pipPages(pair, { limit: 1, slots: { B: 'pin' } }), 'dark')
  session.update(pipPages(pair, { limit: 2, slots: { A: 1, B: 1 } }), 'dark')
  assert.deepEqual(
    labels.filter((_, i) => i % 4 === 1).map(([price]) => price),
    ['9.12', '9.12', '9.12'],
  )
  assert.deepEqual(fetch.mock.calls.map(call => call.arguments[0]).sort(), [
    '/api/series?date=2026-12-16&symbols=A,B',
    '/api/stock-quotes?symbols=A,B',
  ])
})

test('a tick repaints one row, then just its digits until the background fades', () => {
  const { canvas, labels, flashes } = recordingCanvas()
  const layout = pipPages(stocks, { limit: 7, slots: {} })
  const before = { price: 10, points: [] }
  const quotes = new Map([['A', before]])
  const rolls = new Map()
  const draw = now => drawPip(canvas, layout, quotes, 0, 'dark', 0, rolls, now)
  draw(0)
  labels.length = 0
  quotes.set('A', { price: 10.01, points: [] })
  rolls.set('A', { before, start: 10 })
  draw(10)
  draw(26)
  assert.deepEqual(
    labels.filter(([text]) => /^[A-G]$/.test(text)).map(([text]) => text),
    ['A'],
  )
  assert.deepEqual(
    flashes.map(f => f.rect[0]),
    [0, 184],
  )
  assert.equal(draw(10 + marketRollDuration), 1000 - marketRollDuration)
  assert.equal(draw(610), 400)
  draw(1100)
  assert.deepEqual(
    flashes.map(f => f.rect[0]),
    [0, 184, 184, 0],
  )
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
  const history = [[10.5, 11, 10], [11]]
  assert.deepEqual(draw([...history, [10.25]]), [0, -42, 21])
  assert.deepEqual(draw([...history, [12]]), [21, 0, -42])
  assert.deepEqual(draw([...history, [11, 12]]), [21, 0, 0])
  const next = [...history, [11, 12], [10.5]]
  assert.deepEqual(draw(next), [21, 0, 0, 21])
  assert.deepEqual(draw(next, 11), [21, 0, 0, 21])
  assert.deepEqual(draw([[10.5, 11, 9], ...next.slice(1)]), [0, -14, -14, 0])
  assert.equal(paths.length, 6)
  assert.equal(new Set(paths.map(path => path.prefix)).size, 4)
  assert.equal(paths[2].prefix, paths[1].prefix)
  assert.equal(paths[4].prefix, paths[3].prefix)
  assert.deepEqual(draw([[10.5, 11, 9], [10.75], ...next.slice(2)]), [0, -7, -14, 0])
  assert.notEqual(paths[6].prefix, paths[5].prefix)
})

test('video stays at 3x while the horizontal editor preview follows display density up to 3x', t => {
  const { canvas, baselines } = recordingCanvas()
  const layout = pipPages(stocks.slice(0, 1), { limit: 4, slots: { A: 'pin' } })
  const points = [
    { time: '09:30', price: 10 },
    { time: '15:00', price: 11 },
  ]
  const quotes = new Map([['A', { previous_close: 10, points }]])
  t.after(() => {
    delete globalThis.devicePixelRatio
  })
  for (const [density, w, h] of [
    [1, 390, 40],
    [1.25, 488, 50],
    [4, 1170, 120],
  ]) {
    globalThis.devicePixelRatio = density
    drawPip(canvas, layout, quotes, 0, 'dark')
    assert.deepEqual([canvas.width, canvas.height], [1170, 396])
    assert.deepEqual(baselines.at(-1), [10, 380])
    drawPip(canvas, layout, quotes, 'preview', 'dark')
    assert.deepEqual([canvas.width, canvas.height], [w, h])
    assert.deepEqual(baselines.at(-1), [94, 180])
    drawPip(canvas, pipPages(stocks, { limit: 4, slots: {} }), quotes, 0, 'dark')
    assert.deepEqual([canvas.width, canvas.height], [1170, 444])
  }
})

test('card rolls leave the full-width chart intact and slides carry it to the next page', () => {
  const { canvas, paths, flashes, labels, fills } = recordingCanvas()
  const layout = pipPages(stocks.slice(0, 2), { limit: 1, slots: {} })
  const points = [
    { time: '09:30', price: 10 },
    { time: '15:00', price: 11 },
  ]
  const quotes = new Map([
    ['A', { price: 11, points }],
    ['B', { price: 10, points: points.toReversed() }],
  ])
  const rolls = new Map([['A', { before: { price: 10, points }, start: 0 }]])
  const draw = (progress, now) => drawPip(canvas, layout, quotes, 0, 'dark', progress, rolls, now)
  draw(0, 0)
  assert.deepEqual(paths[0].points, [
    [10, 42],
    [380, -42],
  ])
  draw(0, 60)
  assert.deepEqual(flashes.at(-1).rect, [148, 2, 242, 36])
  assert.equal(paths.length, 1)
  draw(0, 1136)
  assert.deepEqual(flashes.at(-1).rect, [0, 2, 390, 36])
  assert.equal(fills.at(-2), 390 * 36)
  draw(0, 1300)
  assert.equal(fills.at(-1), 390 * 36)
  assert.equal(paths.length, 1)
  draw(0.2, 1360)
  assert.equal(paths.at(-1), paths[0])
  draw(1, 1600)
  assert.equal(fills.at(-1), 390 * 128)
  assert.deepEqual(labels.at(-4), ['B', 10, 20])
  assert.deepEqual(paths.at(-1).points, [
    [380, -42],
    [10, 42],
  ])
  const count = paths.length
  drawPip(canvas, layout, quotes, 1, 'dark', 0, rolls, 1616)
  assert.equal(paths.length, count)
})

test('PiP-only funds can rotate alone, swap onto full pages, reorder and move to a new page', () => {
  const fund = { symbol: 'sh510300', name: '沪深300ETF' }
  let settings = { limit: 2, slots: {}, extras: [fund] }
  assert.deepEqual(pipPages(pipSecurities([], settings), settings).pages, [[fund]])
  const shares = stocks.slice(0, 3)
  const current = () => pipSecurities(shares, settings)
  const pages = () => pipPages(current(), settings).pages.map(page => page.map(s => s.symbol))
  settings = movePip(current(), settings, fund.symbol, 1, 'B')
  assert.deepEqual(pages(), [
    ['A', fund.symbol],
    ['C', 'B'],
  ])
  settings = movePip(current(), settings, 'A', 1, fund.symbol)
  assert.deepEqual(pages(), [
    [fund.symbol, 'A'],
    ['C', 'B'],
  ])
  settings = movePip(current(), settings, 'C', 3)
  assert.deepEqual(pages(), [[fund.symbol, 'A'], ['B'], ['C']])
  settings = movePip(current(), settings, fund.symbol, 'hide')
  assert.deepEqual(pages(), [['A'], ['B'], ['C']])
  assert.deepEqual(shares, stocks.slice(0, 3))
})

test('restoring fills the last available page before creating another', () => {
  let settings = { limit: 3, slots: { A: 'pin', B: 1, C: 2, D: 3, E: 3, F: 'hide', G: 'hide' } }
  const restore = symbol => {
    settings = restorePip(pipSecurities(stocks, settings), settings, symbol)
    return pipPages(pipSecurities(stocks, settings), settings).pages.map(page => page.map(s => s.symbol))
  }
  assert.deepEqual(restore('F'), [['B'], ['C', 'F'], ['D', 'E']])
  assert.deepEqual(restore('G'), [
    ['B', 'G'],
    ['C', 'F'],
    ['D', 'E'],
  ])
  settings = { limit: 2, slots: { A: 'hide' } }
  assert.deepEqual(restore('A'), [['B', 'C'], ['D', 'E'], ['F', 'G'], ['A']])
  settings = { limit: 1, slots: { A: 'pin', B: 'hide' } }
  assert.deepEqual(restore('B'), [[]])
  assert.equal(settings.slots.B, 0)
})

test('a slide keeps its 16 ms cadence and excludes the idle interval between pages', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'] })
  t.mock.method(performance, 'now', () => Date.now())
  const motion = { matches: false }
  globalThis.window = { setTimeout, setInterval, clearTimeout, clearInterval, matchMedia: () => motion }
  t.after(() => {
    delete globalThis.window
  })
  t.mock.method(globalThis, 'fetch', async url =>
    url.startsWith('/api/stock-quotes')
      ? Response.json([])
      : Response.json({ kind: 'price', symbol: url.split('/')[3].split('?')[0], trade_date: '2026-12-18', points: [] }),
  )
  const { canvas, frames, fills, labels } = recordingCanvas()
  const session = createPipSession(drawPip.bind(null, canvas), '2026-12-18', false)
  t.after(session.stop)
  const layout = pipPages([...stocks, { symbol: 'H', name: 'H' }], { limit: 7, slots: {} })
  assert.equal(slideDuration(layout, 0), 576)
  session.update(layout, 'dark')
  await new Promise(resolve => setImmediate(resolve))
  frames.length = 0
  fills.length = 0
  t.mock.timers.tick(8000)
  for (let i = 0; i < 36; i++) t.mock.timers.tick(16)
  t.mock.timers.tick(1000)
  assert.deepEqual(
    frames,
    Array.from({ length: 36 }, (_, i) => 8000 + (i + 1) * 16),
  )
  const pixels = fills.reduce((total, area) => total + area, 0)
  assert.ok(pixels > 0 && pixels < 20 * canvas.width * canvas.height)

  motion.matches = true
  frames.length = 0
  labels.length = 0
  t.mock.timers.tick(16000 - Date.now())
  t.mock.timers.tick(16)
  t.mock.timers.tick(1000)
  assert.deepEqual(frames, [16016])
  assert.deepEqual(
    labels.filter((_, i) => i % 4 === 0).map(([name]) => name),
    stocks.map(stock => stock.name),
  )
})

test('PiP keeps existing v1 layouts when saving and changing the window preference', t => {
  const layout = { limit: 2, slots: { A: 'pin', B: 1 }, order: ['B', 'A'] }
  const data = new Map([['ashboard:watch-pip:v1', JSON.stringify({ version: 1, data: layout })]])
  globalThis.localStorage = { getItem: key => data.get(key), setItem: (key, raw) => data.set(key, raw) }
  t.after(() => delete globalThis.localStorage)
  const both = { document: true, video: true }
  assert.deepEqual(pipSettings.read(), layout)
  assert.equal(pipMode(both, pipSettings.read().mode), 'document')
  for (const mode of ['video', 'document']) {
    pipSettings.write({ ...pipSettings.read(), mode })
    assert.deepEqual(pipSettings.read(), { ...layout, mode })
    assert.equal(pipMode(both, pipSettings.read().mode), mode)
  }
})

test('Document PiP takes priority without requiring video support and leaves video as the fallback', t => {
  globalThis.document = { pictureInPictureEnabled: false }
  globalThis.window = {}
  globalThis.HTMLCanvasElement = class {
    captureStream() {}
  }
  t.after(() => {
    delete globalThis.window
    delete globalThis.document
    delete globalThis.HTMLCanvasElement
  })
  assert.equal(pipMode(pipModes()), undefined)
  globalThis.document.pictureInPictureEnabled = true
  assert.equal(pipMode(pipModes(), 'document'), 'video')
  globalThis.window.documentPictureInPicture = {}
  assert.deepEqual(pipModes(), { document: true, video: true })
  assert.equal(pipMode(pipModes()), 'document')
  assert.equal(pipMode(pipModes(), 'video'), 'video')
  delete globalThis.HTMLCanvasElement.prototype.captureStream
  assert.deepEqual(pipModes(), { document: true, video: false })
  assert.equal(pipMode(pipModes(), 'video'), 'document')
})

test('Document PiP clones styles, updates theme and releases the view once for either close path', async t => {
  const sizes = []
  const copies = []
  const sheets = ['theme', 'MiSans'].map(name => ({ cloneNode: deep => ({ name, deep }) }))
  globalThis.document = { documentElement: { lang: 'zh-CN' }, title: '看板', querySelectorAll: () => sheets }
  globalThis.window = {
    documentPictureInPicture: {
      requestWindow: async size => {
        sizes.push(size)
        return Object.assign(new EventTarget(), {
          document: { documentElement: { dataset: {} }, head: { append: node => copies.push(node) } },
          close() {
            this.closed = true
            this.dispatchEvent(new Event('pagehide'))
          },
        })
      },
    },
  }
  t.after(() => {
    delete globalThis.window
    delete globalThis.document
  })
  for (const limit of [1, 2, 4]) {
    const layout = pipPages(stocks, { limit, slots: {} })
    const leave = t.mock.fn()
    const dispose = t.mock.fn()
    const render = t.mock.fn()
    const view = await openPipWindow(layout, 'light', () => ({ render, dispose }), leave)
    const doc = view.host.document
    assert.equal(doc.documentElement.lang, 'zh-CN')
    assert.equal(doc.title, '看板')
    assert.equal(doc.documentElement.dataset.theme, 'light')
    assert.deepEqual(copies.splice(0), [
      { name: 'theme', deep: true },
      { name: 'MiSans', deep: true },
    ])
    view.render(layout, new Map(), 0, 'dark', 0, new Map(), 0)
    assert.equal(doc.documentElement.dataset.theme, 'dark')
    assert.equal(render.mock.callCount(), 1)
    if (limit === 1) view.close()
    else view.host.dispatchEvent(new Event('pagehide'))
    view.host.dispatchEvent(new Event('pagehide'))
    assert.equal(leave.mock.callCount(), 1)
    assert.equal(leave.mock.calls[0].arguments[0], view.host)
    assert.equal(dispose.mock.callCount(), 1)
  }
  assert.deepEqual(sizes, [
    { width: 390, height: 132 },
    { width: 390, height: 112 },
    { width: 390, height: 148 },
  ])
})

test('Document PiP renders native prices and SVG charts, keeps pins and reserves a short last page', async () => {
  const { runnerImport } = await import('vite')
  const {
    module: { DocumentPip, DashboardCapabilities },
  } = await runnerImport('./tests/pip-view.mjs', { configFile: false })
  const quotes = new Map([
    [
      'A',
      {
        price: 10.125,
        change: 0.125,
        change_pct: 1.25,
        previous_close: 10,
        points: [
          { time: '09:30', price: 10 },
          { time: '15:00', price: 10.125 },
        ],
      },
    ],
  ])
  const rolls = new Map([['A', { before: { price: 10 }, start: 5 }]])
  function draw(layout, progress = 0) {
    const view = createElement(DocumentPip, { layout, quotes, index: 0, progress, rolls })
    return renderToStaticMarkup(createElement(DashboardCapabilities, { value: { animateNumbers: false } }, view))
  }
  const securities = [{ ...stocks[0], kind: 'etf' }, ...stocks.slice(1, 4)]
  const card = draw(pipPages(securities, { limit: 1, slots: {} }))
  assert.match(card, /data-card="true"/)
  assert.match(card, /10\.125<.*\+1\.25%<.*\+0\.125</)
  assert.match(card, /stroke-dasharray="2 2"/)
  assert.match(card, /points="10,42 380,-42"/)
  assert.match(card, /<i style="color:var\(--up\)"/)
  const layout = pipPages(securities, { limit: 3, slots: { A: 'pin' } })
  const list = draw(layout)
  assert.match(list, /data-card="false"/)
  assert.match(list, /points="94,15 180,-15"/)
  assert.match(list, /title="A".*title="B".*title="C"/)
  const last = draw(layout, 1)
  assert.match(last, /--rows:3/)
  assert.match(last, /title="A".*title="D"/)
  assert.doesNotMatch(last, /title="[BC]"/)
})

test('a document window drives shared live quotes, reduced-motion rotation and cleanup on pagehide', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'] })
  t.mock.method(performance, 'now', () => Date.now())
  const streams = []
  const original = globalThis.EventSource
  globalThis.EventSource = class extends EventTarget {
    constructor() {
      super()
      streams.push(this)
    }
    close() {
      this.closed = true
    }
  }
  const host = Object.assign(new EventTarget(), {
    document: { documentElement: { dataset: {} } },
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    matchMedia: () => ({ matches: true }),
  })
  globalThis.window = Object.assign(globalThis, { documentPictureInPicture: { requestWindow: async () => host } })
  globalThis.document = { documentElement: { lang: 'zh-CN' }, querySelectorAll: () => [] }
  t.after(() => {
    delete globalThis.window
    delete globalThis.document
    delete globalThis.documentPictureInPicture
    globalThis.EventSource = original
  })
  t.mock.method(globalThis, 'fetch', async url =>
    url.startsWith('/api/stock-quotes')
      ? Response.json([])
      : Response.json({ kind: 'price', symbol: url.split('/')[3], trade_date: '2026-12-21', points: [] }),
  )
  const frames = []
  const render = (_layout, quotes, index, scheme, progress, rolls) => {
    frames.push([quotes.get('A')?.price, index, scheme, progress, rolls.size])
  }
  const layout = pipPages(stocks.slice(0, 2), { limit: 1, slots: {} })
  const view = await openPipWindow(
    layout,
    'light',
    () => ({ render, dispose: () => {} }),
    () => session.stop(),
  )
  const session = createPipSession(view.render, '2026-12-21', true, view.host)
  session.update(layout, 'light')
  await new Promise(resolve => setImmediate(resolve))
  const stream = streams.at(-1)
  for (const price of [11, 12]) {
    stream.onmessage({ data: JSON.stringify([{ symbol: 'A', price }]) })
    t.mock.timers.tick(40)
    assert.deepEqual(frames.at(-1), [price, 0, 'light', 0, 0])
  }
  session.update(layout, 'dark')
  assert.equal(host.document.documentElement.dataset.theme, 'dark')
  t.mock.timers.tick(8000 - Date.now())
  t.mock.timers.tick(16)
  assert.deepEqual(frames.at(-1), [12, 0, 'dark', 1, 0])
  host.dispatchEvent(new Event('pagehide'))
  const count = frames.length
  await new Promise(resolve => setImmediate(resolve))
  t.mock.timers.tick(16000)
  assert.equal(frames.length, count)
  assert.ok(streams.every(s => s.closed))
})
