import assert from 'node:assert/strict'
import test from 'node:test'
import { seriesPath, zoomCandles } from '../src/charts/geometry.ts'

test('gaps restart the line and the marker keeps the last valid unrounded coordinates', () => {
  const x = (i) => i * 10
  const y = (value) => 10 - value
  assert.deepEqual(seriesPath([0, 1, null, 2.25, null], x, y), {
    path: 'M0.0 10.0L10.0 9.0M30.0 7.8', marker: { cx: 30, cy: 7.75 },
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
