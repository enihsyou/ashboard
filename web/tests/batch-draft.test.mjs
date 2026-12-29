import assert from 'node:assert/strict'
import test from 'node:test'
import { toggleDay } from '../src/alerts/alert-batch.ts'
import { buildRecipe, draftFromRecipe } from '../src/alerts/batch-draft.ts'
import { capabilities } from '../src/alerts/target-catalog.ts'

const stock = capabilities('stock')
const index = capabilities('index')
const market = capabilities('market')

test('batch and template use different defaults for watched anomalies', () => {
  const draft = draftFromRecipe({})
  assert.deepEqual(buildRecipe(draft, 'append', stock).recipe, {})
  assert.deepEqual(buildRecipe(draft, 'template', stock).recipe, { anomaly: false })
  const enabled = draftFromRecipe({}, true)
  assert.deepEqual(buildRecipe(enabled, 'template', stock).recipe, {})
  assert.deepEqual(buildRecipe(enabled, 'append', stock).recipe, { anomaly: true })
  assert.deepEqual(buildRecipe(enabled, 'remove', stock).recipe, { anomaly: false })
})

test('threshold fields round trip, validate in display order and ignore incomplete values when removing', () => {
  const recipe = {
    gain: 4,
    loss: 3,
    rise: { minutes: 6, threshold: 1.5 },
    fall: { minutes: 3, threshold: 2 },
    newHigh: [1, 5],
    newLow: [10],
    flip: true,
    anomaly: true,
  }
  const draft = draftFromRecipe(recipe)
  assert.deepEqual(buildRecipe(draft, 'replace', stock).recipe, recipe)
  draft.loss.text = ''
  draft.rise.minutes = '2.5'
  assert.equal(buildRecipe(draft, 'append', stock).error, '请输入有效日跌幅')
  draft.loss.enabled = false
  assert.equal(buildRecipe(draft, 'append', stock).error, '请输入有效涨速条件')
  assert.deepEqual(buildRecipe(draft, 'remove', index).recipe.rise, { minutes: 5, threshold: 1 })
  assert.deepEqual(buildRecipe(draft, 'append', market).recipe, { newHigh: [1], flip: true })
  assert.deepEqual(toggleDay(draft.newHigh, 1), [5])
  assert.deepEqual(toggleDay(draft.newLow, 5), [5, 10])
  assert.deepEqual(recipe.newLow, [10])
})
