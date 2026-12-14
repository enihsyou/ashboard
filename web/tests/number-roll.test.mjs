import assert from 'node:assert/strict'
import test from 'node:test'
import { createNumberRoll } from '../src/number-roll.ts'

function counter() {
  const update = createNumberRoll()
  const rolls = []
  const container = { dataset: {} }
  function show(value, displayed) {
    container.querySelectorAll = () => Array.from(displayed.replace(/\D/g, ''), textContent => ({
      textContent, dataset: {},
      animate(frames, timing) {
        rolls.push([this.dataset.before, textContent, timing.delay, frames[0].transform])
        return { cancel: () => rolls.push('cancel') }
      },
    }))
    update(container, value, displayed)
  }
  return { show, rolls }
}

test('index digits carry from right to left and reverse on a decrease', () => {
  globalThis.matchMedia = () => ({ matches: false })
  const { show, rolls } = counter()
  show(9.99, '9.99')
  show(10, '10.00')
  assert.deepEqual(rolls, [
    ['9', '0', 0, 'translateY(100%)'],
    ['9', '0', 32, 'translateY(100%)'],
    ['9', '0', 64, 'translateY(100%)'],
    ['', '1', 96, 'translateY(100%)'],
  ])
  rolls.length = 0
  show(9.9, '9.90')
  assert.deepEqual(rolls, [
    'cancel', 'cancel', 'cancel', 'cancel',
    ['0', '9', 0, 'translateY(-100%)'],
    ['0', '9', 32, 'translateY(-100%)'],
  ])
})

test('breadth rolls only the digits that changed', () => {
  globalThis.matchMedia = () => ({ matches: false })
  const { show, rolls } = counter()
  show(1199, '1199')
  show(1200, '1200')
  assert.deepEqual(rolls.map(roll => roll[2]), [0, 32, 64])
})

test('turnover rolls on visible changes and ignores the unit', () => {
  globalThis.matchMedia = () => ({ matches: false })
  const { show, rolls } = counter()
  show(1e12, '1.00万亿')
  show(1.001e12, '1.00万亿')
  assert.deepEqual(rolls, [])
  show(1.01e12, '1.01万亿')
  assert.deepEqual(rolls, [['0', '1', 0, 'translateY(100%)']])
})

test('reduced motion and initial data after a gap skip the animation', () => {
  const { show, rolls } = counter()
  globalThis.matchMedia = () => ({ matches: true })
  show(1, '1')
  show(2, '2')
  globalThis.matchMedia = () => ({ matches: false })
  show(null, '—')
  show(3, '3')
  assert.deepEqual(rolls, [])
})
