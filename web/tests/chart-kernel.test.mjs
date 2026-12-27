import assert from 'node:assert/strict'
import test from 'node:test'
import { diffSeriesPoints, linearScale, relaxPositions } from '../src/charts/kernel.ts'

test('linear scales project both directions and center flat ranges', () => {
  const y = linearScale(12, 8, 4, 204)
  const price = linearScale(4, 204, 12, 8)
  assert.deepEqual([12, 11, 10, 8].map(y), [4, 54, 104, 204])
  assert.deepEqual([4, 104, 154, 204].map(price), [12, 10, 9, 8])
  assert.equal(linearScale(9, 9, 0, 100)(9), 50)
})

test('labels separate equally about their midpoint, retain identity and fit at both edges', () => {
  assert.deepEqual(relaxPositions([80, 10, 70], 0, 100, 26), [88, 10, 62])
  assert.deepEqual(relaxPositions([50, 50], 0, 100, 26), [37, 63])
  assert.deepEqual(relaxPositions([0, 1, 1, 75, 99, 100], 7, 93, 17), [7, 24, 41, 59, 76, 93])
  assert.deepEqual(relaxPositions([20, 12, 20], 10, 20, 17), [15, 10, 20])
  assert.deepEqual(relaxPositions([], 0, 1, 17), [])
})

test('a corrected prefix or a new minute invalidates the path, while a changing endpoint does not', () => {
  assert.equal(diffSeriesPoints([1, null, 3], [1, null, 3]), 'same')
  assert.equal(diffSeriesPoints([1, null, 3], [1, null, 4]), 'tail')
  assert.equal(diffSeriesPoints([1, null, 3], [1, 2, 3]), 'rebuild')
  assert.equal(diffSeriesPoints([1, 2], [1, 2, 3]), 'rebuild')
})
