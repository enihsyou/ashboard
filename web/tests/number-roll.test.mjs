import assert from 'node:assert/strict'
import test from 'node:test'
import {
  createMarketNumberPlugin,
  createNumberRoll,
  digitChanges,
  marketStagger,
  parseMarketNumber,
  rollDirection,
} from '../src/number-roll.ts'

function fakeElement() {
  const animations = []
  return {
    animations,
    getAnimations: () => [],
    animate(keyframes, options) {
      const record = { keyframes, options, cancel() {} }
      animations.push(record)
      return record
    },
  }
}

test('digitChanges aligns from the right for canvas rolling', () => {
  assert.deepEqual(digitChanges('9.99', '10.00'), [
    { index: 3, before: '9', delay: 0 },
    { index: 2, before: '9', delay: 32 },
    { index: 1, before: '9', delay: 64 },
    { index: 0, before: '', delay: 96 },
  ])
  assert.deepEqual(digitChanges('1199', '1200').map(change => change.delay), [0, 32, 64])
})

test('parseMarketNumber and rollDirection handle Chinese turnover units', () => {
  assert.equal(parseMarketNumber('9992.40亿'), 9992.4e8)
  assert.equal(parseMarketNumber('1.00万亿'), 1e12)
  assert.equal(parseMarketNumber('8500万'), 8.5e7)
  assert.equal(parseMarketNumber('-622.88亿'), -622.88e8)
  assert.equal(parseMarketNumber('+216.92亿'), 216.92e8)
  assert.equal(rollDirection(null, null, '9992.40亿', '1.00万亿'), 'up')
  assert.equal(rollDirection(null, null, '1.00万亿', '9992.40亿'), 'down')
  assert.equal(rollDirection(null, null, '-622.88亿', '+216.92亿'), 'up')
  assert.equal(rollDirection(null, null, '+216.92亿', '-622.88亿'), 'down')
  assert.equal(rollDirection(10, 9.9, '10.00', '9.90'), 'down')
  assert.equal(rollDirection(1e12, 1.01e12, '1.00万亿', '1.01万亿'), 'up')
})

test('market plugin claims unit suffixes, disables group shrink, and staggers right to left', () => {
  const plugin = createMarketNumberPlugin()
  assert.equal(plugin.runs, undefined)
  assert.equal(plugin.claim('9992.40亿', { locale: 'zh-CN' }), true)
  assert.equal(plugin.claim('1.00万亿', { locale: 'zh-CN' }), true)
  assert.equal(plugin.claim('—', { locale: 'zh-CN' }), false)

  const enterBox = fakeElement()
  const enterMover = fakeElement()
  plugin.kinds.digit.enter(enterBox, {
    kind: 'digit',
    mover: enterMover,
    delta: { x: 12, y: 0 },
    line: { height: 24, clear: 28 },
    state: 'up',
    duration: 400,
    ease: 'linear(0, 1)',
    index: 0,
    arriving: 3,
    leaving: 0,
  })
  assert.equal(enterBox.animations[0].keyframes[0].transform, 'translate(12px, 0px)')
  assert.equal(enterMover.animations[0].keyframes[0].transform, 'translate(0px, 28px)')
  assert.equal(enterMover.animations[0].options.delay, 2 * marketStagger)
  assert.equal(enterMover.animations[1].keyframes[0].opacity, 0)

  const exitBox = fakeElement()
  const exitMover = fakeElement()
  plugin.kinds.digit.exit(exitBox, {
    kind: 'digit',
    mover: exitMover,
    delta: { x: -8, y: 0 },
    line: { height: 24, clear: 28 },
    state: 'down',
    duration: 400,
    ease: 'linear(0, 1)',
    index: 2,
    arriving: 0,
    leaving: 3,
  })
  assert.equal(exitMover.animations[0].keyframes.transform, 'translate(0px, 28px)')
  assert.equal(exitMover.animations[0].options.delay, 0)
  assert.equal(exitMover.animations[1].keyframes.opacity, 0)
})

test('createNumberRoll tracks direction, skips unchanged text, and resets across gaps', () => {
  const events = []
  let activePlugin = null
  const roller = createNumberRoll((_element, plugin) => {
    activePlugin = plugin
    events.push('create')
    return {
      update(text) {
        events.push(['update', text, activePlugin.read(null, null, { from: '', to: text })])
      },
      destroy() {
        events.push('destroy')
      },
    }
  })
  const host = {}

  roller.update(host, 1e12, '1.00万亿')
  roller.update(host, 1.001e12, '1.00万亿')
  roller.update(host, 1.01e12, '1.01万亿')
  roller.update(host, 9992.4e8, '9992.40亿')
  roller.update(host, null, '—')
  roller.update(host, 1.02e12, '1.02万亿')
  roller.destroy()

  assert.deepEqual(events, [
    'create',
    ['update', '1.00万亿', null],
    ['update', '1.01万亿', 'up'],
    ['update', '9992.40亿', 'down'],
    'destroy',
    'create',
    ['update', '—', null],
    'destroy',
    'create',
    ['update', '1.02万亿', null],
    'destroy',
  ])
})
