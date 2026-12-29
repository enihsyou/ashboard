import assert from 'node:assert/strict'
import test from 'node:test'
import { overseasIndexes, mainlandIndexes, swapMainIndex } from '../src/market/index-catalog.ts'

test('each mainland tile swaps with the current main index and can swap back', () => {
  const [sh, sz, cyb, star] = mainlandIndexes
  assert.deepEqual(
    mainlandIndexes.map(index => index.symbol),
    ['sh000001', 'sz399001', 'sz399006', 'sh000688'],
  )
  const first = swapMainIndex(mainlandIndexes, 1)
  assert.deepEqual(first, [sz, sh, cyb, star])
  assert.deepEqual(swapMainIndex(first, 1), [sh, sz, cyb, star])
  const second = swapMainIndex(first, 2)
  assert.deepEqual(second, [cyb, sh, sz, star])
  const third = swapMainIndex(second, 3)
  assert.deepEqual(third, [star, sh, sz, cyb])
  assert.deepEqual(swapMainIndex(third, 1), [sh, star, sz, cyb])
  assert.deepEqual(mainlandIndexes, [sh, sz, cyb, star])
})

test('Hang Seng Tech sessions align with 09:30-12:00 and 13:00-16:00', () => {
  assert.deepEqual(overseasIndexes.find(index => index.session_key === 'HK').sessions, [
    [570, 720],
    [780, 960],
  ])
})
