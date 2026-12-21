import assert from 'node:assert/strict'
import test from 'node:test'
import { createSeriesHistory } from '../src/charts/series-history.ts'
import { intradayPriceRange, seriesPath } from '../src/charts/geometry.ts'
import { plotFrame, plotTimeAxis } from '../src/charts/plot-layout.ts'
import { plotPresets } from '../src/charts/plot-presets.ts'

test('a stable minute only projects its endpoint, including after a peak retreats', () => {
  const prepare = createSeriesHistory()
  const axis = plotTimeAxis(['09:30','09:31','09:32','09:33'].map(time => ({ time })), 300, 'mainland')
  function draw(values, width = 300) {
    const { samples, path } = prepare(values)
    const options = { axis, style: plotPresets.compact, width, height: 90, barValues: [], bottomValues: [] }
    const frame = plotFrame({ ...options, samples })
    const full = plotFrame({ ...options, samples: values })
    assert.deepEqual([frame.low, frame.high], [full.low, full.high])
    const projected = []
    const result = path(i => { projected.push(i); return frame.x(i) }, frame.y, axis.positions,
      [width, frame.low, frame.high])
    assert.deepEqual(result.marker, seriesPath(values, frame.x, frame.y, axis.positions).marker)
    return { ...result, projected }
  }
  const initial = draw([10, 12, 9, 11])
  const update = draw([10, 12, 9, 10])
  assert.equal(update.path, initial.path)
  assert.notEqual(update.tail, initial.tail)
  assert.deepEqual(update.projected, [3])
  assert.deepEqual(draw([10, 12, 9, 14]).projected, [0, 1, 2, 3])
  assert.equal(draw([10, 12, 9, 10]).path, initial.path)
  assert.notEqual(draw([11, 12, 9, 10]).path, initial.path)
  assert.deepEqual(draw([11, 12, 9, 10], 400).projected, [0, 1, 2, 3])
})

test('gaps, missing prices, new minutes and dashed strokes preserve series geometry', () => {
  const prepare = createSeriesHistory()
  const id = v => v
  const draw = (values, positions, dashed) => prepare(values).path(id, id, positions, [], dashed)
  assert.equal(draw([1, 2], [0, 1]).tail, 'M0.0 1.0L1.0 2.0')
  assert.equal(draw([1, 2], [0, 3]).tail, undefined)
  assert.equal(draw([1, null, 2], [0, 1, 2]).path, 'M0.0 1.0h0')
  assert.deepEqual(draw([1, null], [0, 1]).marker, { cx: 0, cy: 1 })
  assert.equal(draw([null], [0]).marker, undefined)
  assert.deepEqual(draw([3], [0]).marker, { cx: 0, cy: 3 })
  assert.equal(draw([1, 2, 3], [0, 1, 2]).path, 'M0.0 1.0L1.0 2.0')
  assert.equal(draw([1, 2, 3], [0, 1, 2], true).path, 'M0.0 1.0L1.0 2.0L2.0 3.0')
})

test('minute highs and lows scale the price line while the endpoint follows the latest price', () => {
  const prepare = createSeriesHistory()
  const history = [{ time: '09:31', price: 10.1, low: 10 }, { time: '09:32', price: 10.3 }]
  function draw(points) {
    const axis = plotTimeAxis(points, 300, 'mainland')
    const { samples, path } = prepare(points.map(point => point.price))
    const frame = plotFrame({
      axis, style: plotPresets.compact, width: 300, height: 42, samples,
      priceRange: intradayPriceRange(points), reference: 9, barValues: [], bottomValues: [],
    })
    const range = [frame.low, frame.high]
    return { ...path(frame.x, frame.y, axis.positions, range), range, frame }
  }
  const peak = { time: '09:33', price: 10.5, high: 10.5 }
  const spike = draw([...history, peak])
  const closed = { ...peak, price: 10.3 }
  const retreat = draw([...history, closed])
  assert.ok(spike.frame.low < 10 && spike.frame.high > 10.5)
  assert.deepEqual(spike.frame.gridValues, [])
  assert.deepEqual(retreat.range, spike.range)
  assert.equal(retreat.path, spike.path)
  assert.ok(retreat.marker.cy > spike.marker.cy)
  assert.equal(retreat.marker.cy, retreat.frame.y(closed.price))
  const next = draw([...history, closed, { time: '09:34', price: 10.2 }])
  assert.deepEqual(next.range, spike.range)
})
