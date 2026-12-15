import assert from 'node:assert/strict'
import test from 'node:test'
import { plotStyle } from '../src/charts/plot-presets.ts'
import { baselineScale, plotDomain, plotFrame, plotTimeAxis, volumeLayout } from '../src/charts/plot-layout.ts'

test('an explicit overseas axis takes priority and aligns overnight quotes after midnight', () => {
  const axis = plotTimeAxis([], 200, 'mainland', {
    sessions: [[1380, 1440], [1470, 1530]], minutes: [30, 90],
  })
  assert.deepEqual(axis.positions, [60, 120])
  assert.deepEqual(axis.dividers, [60])
  assert.deepEqual(axis.ticks, [{ minute: 0, time: '23:00' }, { minute: 120, time: '01:30' }])
})

test('narrow Hong Kong charts keep the lunch gap collapsed even without a lunch label', () => {
  const points = [{ time: '12:00' }, { time: '13:00' }]
  const axis = plotTimeAxis(points, 100, 'hongKong')
  assert.deepEqual(axis.positions, [150, 150])
  assert.deepEqual(axis.dividers, [150])
  assert.deepEqual(axis.ticks.map(tick => tick.time), ['09:30', '16:00'])
})

test('free time axes use the first and last observation across midnight', () => {
  const axis = plotTimeAxis([{ time: '23:59' }, { time: '00:01' }], 200)
  assert.deepEqual([axis.from, axis.to], [1439, 1441])
})

test('centered prices and asymmetric baseline bars reserve different space', () => {
  assert.deepEqual(plotDomain([100, 102], 100, 5, true), [95, 105])
  const [low, high] = plotDomain([100, 110], 100, undefined, true)
  assert.ok(Math.abs((100 - low) / (high - low) - 0.25) < 1e-9)
  assert.equal(baselineScale([10, -5], 80, 20, 1), 4)
  assert.equal(baselineScale([0], 80, 20), 0)
})

test('volume overlays preserve price height while a separate strip reserves space only for data', () => {
  assert.deepEqual(volumeLayout([null, 0], 100), { stripHeight: 0, scale: 0 })
  assert.deepEqual(volumeLayout([10], 100, 0.4), { stripHeight: 0, scale: 4 })
  assert.deepEqual(volumeLayout([10], 100), { stripHeight: 22, scale: 1.8 })
})

test('sparklines share zero vertical insets and only compact rows omit the lunch divider', () => {
  const spark = plotStyle('spark', 200, false)
  const compact = plotStyle('compact', 100, false)
  for (const style of [spark, compact]) {
    assert.deepEqual([style.top, style.bottom, style.timeLabels], [0, 0, false])
    assert.deepEqual(style.grid([-1, 1], 0), [0])
    assert.deepEqual(style.grid([-1, 1]), [])
  }
  assert.equal(spark.dividers, true)
  assert.equal(compact.dividers, false)
})

test('overseas time labels reserve space only with a valid session', () => {
  const timed = plotStyle('overseas', 200, true)
  assert.equal(timed.timeLabels, true)
  assert.equal(timed.bottom, 14)
  assert.deepEqual(plotStyle('overseas', 200, false), plotStyle('spark', 200, false))
})

test('index price and percentage axes appear together at 210px with a previous close', () => {
  const wide = plotStyle('index', 210, false, String)
  assert.deepEqual([wide.left, wide.right, wide.top, wide.formatChange], [55, 49, 10, String])
  assert.equal(plotStyle('index', 209, false, String).formatChange, undefined)
  assert.equal(plotStyle('index', 210, false).formatChange, undefined)
})

test('narrow index charts keep prices centered while ETF detail overlays volume', () => {
  const input = {
    axis: plotTimeAxis([{ time: '09:30' }], 200, 'mainland'),
    width: 200, height: 100, samples: [100, 110], reference: 100,
    barValues: [], bottomValues: [10],
  }
  const index = plotFrame({ ...input, style: plotStyle('index', 200, false, String) })
  assert.equal(index.y(100), (6 + index.bottom) / 2)
  assert.ok(index.stripHeight > 0)
  const etf = plotFrame({ ...input, style: plotStyle('etfDetail', 200, false) })
  assert.equal(etf.bottom, 100)
  assert.equal(etf.volumeScale, 6)
  assert.deepEqual(etf.ticks, [])
})

test('turnover units select the scale without changing time labels or the plot area', () => {
  const input = {
    axis: plotTimeAxis([], 300, 'mainland'),
    width: 300, height: 100, samples: [0, 0.1], reference: 0,
    barValues: [1], bottomValues: [],
  }
  const amount = plotFrame({ ...input, style: plotStyle('turnover', 300, false) })
  const percent = plotFrame({ ...input, style: plotStyle('turnoverPercent', 300, false) })
  assert.equal(amount.bottom, 98)
  assert.equal(percent.bottom, amount.bottom)
  assert.deepEqual(amount.ticks, [])
  assert.deepEqual(percent.ticks, [])
  assert.deepEqual(percent.gridValues, [1, 0, -1])
  assert.notDeepEqual(amount.gridValues, percent.gridValues)
})
