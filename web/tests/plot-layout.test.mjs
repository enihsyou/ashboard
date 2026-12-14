import assert from 'node:assert/strict'
import test from 'node:test'
import { baselineScale, plotDomain, plotTimeAxis, volumeLayout } from '../src/charts/plot-layout.ts'

test('an explicit overseas axis takes priority and aligns overnight quotes after midnight', () => {
  const axis = plotTimeAxis([], 200, false, 'mainland', {
    sessions: [[1380, 1440], [1470, 1530]], minutes: [30, 90],
  })
  assert.deepEqual(axis.positions, [60, 120])
  assert.deepEqual(axis.dividers, [60])
  assert.deepEqual(axis.ticks, [{ minute: 0, time: '23:00' }, { minute: 120, time: '01:30' }])
})

test('narrow Hong Kong charts keep the lunch gap collapsed even without a lunch label', () => {
  const points = [{ time: '12:00' }, { time: '13:00' }]
  const axis = plotTimeAxis(points, 100, false, 'hongKong')
  assert.deepEqual(axis.positions, [150, 150])
  assert.deepEqual(axis.dividers, [150])
  assert.deepEqual(axis.ticks.map(tick => tick.time), ['09:30', '16:00'])
  assert.deepEqual(plotTimeAxis(points, 200, true, 'hongKong').dividers, [])
})

test('free time axes use the first and last observation across midnight', () => {
  const axis = plotTimeAxis([{ time: '23:59' }, { time: '00:01' }], 200, false)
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
