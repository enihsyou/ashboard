import assert from 'node:assert/strict'
import test from 'node:test'
import { prepareSeries } from '../src/charts/series-layout.ts'
import { createSeriesHistory } from '../src/charts/series-history.ts'
import { intradayPriceRange, seriesPath } from '../src/charts/geometry.ts'
import { plotFrame, plotTimeAxis } from '../src/charts/plot-layout.ts'
import { plotPresets } from '../src/charts/plot-presets.ts'

test('a stable minute only projects its endpoint, including after a peak retreats', () => {
  const prepare = createSeriesHistory()
  const axis = plotTimeAxis(
    ['09:30', '09:31', '09:32', '09:33'].map(time => ({ time })),
    300,
    'mainland',
  )
  function draw(values, width = 300) {
    const { samples, path } = prepare(values)
    const options = { axis, style: plotPresets.compact, width, height: 90, barValues: [], bottomValues: [] }
    const frame = plotFrame({ ...options, samples })
    const full = plotFrame({ ...options, samples: values })
    assert.deepEqual([frame.low, frame.high], [full.low, full.high])
    const projected = []
    const result = path(
      i => {
        projected.push(i)
        return frame.x(i)
      },
      frame.y,
      axis.positions,
      [width, frame.low, frame.high],
    )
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
  const history = [
    { time: '09:31', price: 10.1, low: 10 },
    { time: '09:32', price: 10.3 },
  ]
  function draw(points) {
    const axis = plotTimeAxis(points, 300, 'mainland')
    const { samples, path } = prepare(points.map(point => point.price))
    const frame = plotFrame({
      axis,
      style: plotPresets.compact,
      width: 300,
      height: 42,
      samples,
      priceRange: intradayPriceRange(points),
      reference: 9,
      barValues: [],
      bottomValues: [],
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

test('叠加曲线独立缩放，主轴和极值位置不变，成交柱与末点共用分钟坐标', () => {
  const series = { label: '指数', color: 'accent', value: p => p.price, showExtrema: true }
  const overlay = { label: '叠加', color: 'up', value: p => p.count, overlayScale: true, behind: true }
  const points = [
    { time: '09:31', price: 10, count: 1000, change: null, amount: 12 },
    { time: '09:32', price: 12, count: 3000, change: 2, amount: 16 },
    { time: '09:33', price: 11, count: 2000, change: -1, amount: 14 },
  ]
  const props = {
    preset: 'full',
    session: 'mainland',
    format: String,
    formatChange: String,
    reference: 10,
    baselineBars: p => p.change,
    bottomBars: { label: '成交额', value: p => p.amount, color: p => (p.change < 0 ? 'down' : 'up') },
  }
  const histories = []
  const draw = (points, series) => prepareSeries({ ...props, points, series }, 400, 200, histories)
  const plain = draw(points, [series])
  const plot = draw(points, [series, overlay])
  assert.deepEqual(plot.frame.gridValues, plain.frame.gridValues)
  assert.deepEqual(
    plot.paths.map(line => line.item.label),
    ['叠加', '指数'],
  )
  assert.equal(plot.paths[0].marker.cy, (plot.frame.top + plot.frame.bottom) / 2)
  assert.deepEqual(
    plot.labels.map(({ value, level }) => [value, level]),
    [
      [12, plot.frame.y(12)],
      [10, plot.frame.y(10)],
    ],
  )
  assert.deepEqual(plot.baseline.values, [0, 2, -1])
  assert.deepEqual(plot.volume.colors, ['up', 'up', 'down'])
  assert.equal(plot.volume.label, '成交额')
  assert.equal(plot.volume.origin + plot.volume.positions[2] * plot.volume.pixels, plot.paths[1].marker.cx)
  const update = draw(points.with(2, { ...points[2], price: 10.5 }), [series, overlay])
  assert.equal(plot.paths[1].path, update.paths[1].path)
  assert.notEqual(plot.paths[1].tail, update.paths[1].tail)
})

test('挂载前不生成路径，空的海外小图仍显示当地交易时段对应的北京时间', () => {
  const plot = { preset: 'spark', points: [], series: [], format: String }
  assert.equal(prepareSeries(plot, 200, 80, []).visible, false)
  const market = { ...plot, timeAxis: { sessions: [[1380, 1530]], minutes: [] } }
  assert.equal(prepareSeries(market, 0, 0, []).visible, false)
  const empty = prepareSeries(market, 200, 80, [])
  assert.equal(empty.visible, true)
  assert.deepEqual(
    empty.frame.ticks.map(t => t.time),
    ['23:00', '01:30'],
  )
  assert.deepEqual(empty.paths, [])
  assert.equal(empty.volume, undefined)
  assert.equal(empty.baseline, undefined)
})
