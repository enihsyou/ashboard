import assert from 'node:assert/strict'
import test from 'node:test'
import { placeExtrema, seriesPath, candlesWithIndicators, timePositions, zoomCandles } from '../src/charts/geometry.ts'

test('gaps restart the line and the marker keeps the last valid unrounded coordinates', () => {
  const x = i => i * 10
  const y = value => 10 - value
  assert.deepEqual(seriesPath([0, 1, null, 2.25, null], x, y), {
    path: 'M0.0 10.0L10.0 9.0M30.0 7.8',
    marker: { cx: 30, cy: 7.75 },
  })
  assert.deepEqual(seriesPath([null], x, y), { path: '', marker: undefined })
})

test('candle zoom preserves the pointed date and limits the view to 5–25 sessions', () => {
  const zoomed = zoomCandles(1, 0, 120, -100)
  assert.ok(zoomed.scale > 1)
  assert.ok(Math.abs((zoomed.left + 120) / zoomed.scale - 120) < 1e-9)
  assert.deepEqual(zoomCandles(1, 0, 120, -5000), { scale: 5, left: 480 })
  assert.deepEqual(zoomCandles(5, 480, 120, 5000), { scale: 1, left: 0 })
})

test('stock candles zoom out beyond 25 sessions while retaining the pointer anchor', () => {
  const view = zoomCandles(1, 1800, 200, 5000, 25 / 120)
  assert.equal(view.scale, 25 / 120)
  assert.ok(Math.abs((view.left + 200) / view.scale - 2000) < 1e-9)
})

test('daily overlays use the complete price history and omit incomplete windows', () => {
  const { indicators: lines } = candlesWithIndicators(Array.from({ length: 50 }, (_, i) => ({ close: i + 1 })))
  assert.equal(lines.MA5[3], null)
  assert.equal(lines.MA5[4], 3)
  assert.equal(lines.MA10[9], 5.5)
  assert.equal(lines.MA20[19], 10.5)
  assert.equal(lines.BBI[22], null)
  assert.equal(lines.BBI[23], 18.875)
  assert.equal(lines.BBI[25], 20.875)
  assert.equal(lines.BBI.at(-1), 44.875)
})

test('the oldest browsable candle has all overlays without exposing the 23 earlier sessions', () => {
  const history = Array.from({ length: 143 }, (_, i) => ({ close: i + 1 }))
  const { candles, indicators } = candlesWithIndicators(history)
  assert.equal(candles.length, 120)
  assert.equal(candles[0].close, 24)
  assert.equal(candles.at(-1).close, 143)
  assert.deepEqual(
    Object.values(indicators).map(line => line[0]),
    [22, 19.5, 14.5, 18.875],
  )
  for (const line of Object.values(indicators)) {
    assert.equal(line.length, 120)
    assert.ok(
      seriesPath(
        line,
        i => i + 0.5,
        value => value,
      ).path.startsWith('M0.5 '),
    )
  }
})

test('a stock with partial history uses every available prior close', () => {
  const history = Array.from({ length: 130 }, () => ({ close: 8 }))
  const { indicators } = candlesWithIndicators(history)
  assert.equal(indicators.MA10[0], 8)
  assert.equal(indicators.MA20[0], null)
  assert.equal(indicators.BBI[12], null)
  assert.equal(indicators.BBI[13], 8)
})

test('mainland lunch shares one x coordinate and connects the two sessions', () => {
  const times = ['11:29', '11:30', '13:00', '13:01']
  const minutes = timePositions(
    times.map(time => ({ time })),
    'mainland',
  )
  assert.deepEqual(minutes, [119, 120, 120, 121])
  const { path } = seriesPath(
    [1, 2, 5, 6],
    i => minutes[i],
    v => v,
  )
  assert.equal(path, 'M119.0 1.0L120.0 2.0L120.0 5.0L121.0 6.0')
})

function labelFrame(x, left = 0, right = 300, plotEnd = 120) {
  return { x, y: value => value, left, right, plotEnd }
}

test('nearby opening extrema share the empty right edge without masking the first minutes', () => {
  for (const level of [10, 50, 86]) {
    const labels = placeExtrema(
      [
        { value: 3632, text: '3632.00', start: 55, level },
        { value: 3631, text: '3631.00', start: 59, level: level + 4 },
      ],
      [{ values: [level, level + 4] }],
      labelFrame(i => 55 + i * 4, 55, 350, 100),
    )
    assert.deepEqual(
      labels.map(label => label.end),
      [350, 350],
    )
    assert.ok(labels[1].labelY - labels[0].labelY >= 18)
    assert.deepEqual(
      labels.map(label => label.level),
      [level, level + 4],
    )
  }
})

test('extrema avoid crossing segments on other series and respect gaps', () => {
  const place = values =>
    placeExtrema(
      [{ value: 1, text: '1.00%', start: 100, level: 50 }],
      [{ values: [null, 50] }, { values }],
      labelFrame(i => i * 100),
    )
  assert.equal(place([null, null, 20, 80])[0].end, 0)
  assert.equal(place([null, null, null, 80])[0].end, 300)
})

// The price peaks at x 50 (y 50), and both lines run within 20px of that row at the left and right edges.
const crowded = {
  high: { value: 3647.89, text: '3647.89', start: 50, level: 50 },
  price: Array.from({ length: 31 }, (_, i) => (i <= 2 ? 70 : i <= 7 ? 50 + Math.abs(i - 5) * 5 : 70)),
  leading: Array.from({ length: 31 }, (_, i) => (i <= 2 || i >= 24 ? 40 : 30)),
}

test('a crowded high steps to a free row instead of disappearing', () => {
  const [label] = placeExtrema(
    [crowded.high],
    [{ values: crowded.price }, { values: crowded.leading }],
    labelFrame(i => i * 10),
  )
  assert.equal(label.labelY, 14)
  assert.equal(label.end, 300)
  assert.equal(label.inner, 234)
  assert.equal(label.level, 50)
})

test('an extremum sits on its line when every row is crowded', () => {
  // A leading line sweeping the full height at both edges leaves no row free.
  const leading = Array.from({ length: 31 }, (_, i) => (i <= 6 ? 120 - i * 20 : i >= 24 ? (i - 24) * 20 : 30))
  const [label] = placeExtrema(
    [crowded.high],
    [{ values: crowded.price }, { values: leading }],
    labelFrame(i => i * 10),
  )
  assert.equal(label.labelY, 50)
  assert.equal(label.end, 300)
})

test('crowded extrema keep their labels separate even when both prefer the same edge', () => {
  const labels = placeExtrema(
    [crowded.high, { value: 3647, text: '3647.00', start: 55, level: 54 }],
    [{ values: [0, 120, 120, 0] }],
    labelFrame(i => i * 40, 0, 120),
  )
  assert.deepEqual(
    labels.map(label => label.level),
    [50, 54],
  )
  assert.ok(labels[1].labelY - labels[0].labelY >= 18)
})

test('nearby extrema can share a row on opposite edges without a bend', () => {
  const labels = placeExtrema(
    [
      { value: 2, text: '2', start: 130, level: 86 },
      { value: 1, text: '1', start: 140, level: 90 },
    ],
    [{ values: [86, 90] }],
    labelFrame(i => 130 + i * 10, 0, 300, 100),
  )
  assert.deepEqual(
    labels.map(label => label.labelY),
    [86, 90],
  )
  assert.deepEqual(
    labels.map(label => label.end),
    [300, 0],
  )
})

test('partial trading series leave holes but join the two sessions across lunch', () => {
  const points = ['10:01', '10:02', '11:30', '13:01'].map(time => ({ time }))
  const positions = timePositions(points, 'mainland')
  assert.deepEqual(positions, [31, 32, 120, 121])
  const line = seriesPath(
    [1, 2, 3, 4],
    i => positions[i],
    value => value,
    positions,
  )
  assert.equal(line.path, 'M31.0 1.0L32.0 2.0M120.0 3.0L121.0 4.0')
})

test('高低点标签只避让实际画出的线段，缺失分钟留白，午休前后仍相连', () => {
  const high = { value: 1, text: '1.00%', start: 100, level: 50 }
  const lines = [{ values: [null, 50, null, null] }, { values: [null, null, 20, 80] }]
  function place(last) {
    const times = ['11:28', '11:29', '11:30', last]
    const positions = timePositions(
      times.map(time => ({ time })),
      'mainland',
    )
    return placeExtrema([high], lines, { ...labelFrame(i => i * 100), positions })[0]
  }
  assert.equal(place('13:01').end, 0)
  assert.equal(place('13:02').end, 300)
})
