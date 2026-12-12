import assert from 'node:assert/strict'
import test from 'node:test'
import { seriesPath } from '../src/charts/geometry.ts'

test('gaps restart the line and the marker keeps the last valid unrounded coordinates', () => {
  const x = (i) => i * 10
  const y = (value) => 10 - value
  assert.deepEqual(seriesPath([0, 1, null, 2.25, null], x, y), {
    path: 'M0.0 10.0L10.0 9.0M30.0 7.8', marker: { cx: 30, cy: 7.75 },
  })
  assert.deepEqual(seriesPath([null], x, y), { path: '', marker: undefined })
})
