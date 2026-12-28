import assert from 'node:assert/strict'
import test from 'node:test'
import {
  createMarketNumberPlugin,
  createNumberRoll,
  enterOpacityRatio,
  evaluateSpring,
  exitOpacityRatio,
  marketDigitChanges,
  marketRollDuration,
  parseMarketNumber,
  rollDirection,
  sampleDigitRoll,
  springDuration,
} from '../src/ui/number-roll.ts'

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

test('marketDigitChanges aligns from the right with 18 ms stagger capped at 5 ranks', () => {
  assert.deepEqual(marketDigitChanges('9.99', '10.00'), [
    { index: 3, before: '9', delay: 0 },
    { index: 2, before: '9', delay: 18 },
    { index: 1, before: '9', delay: 36 },
    { index: 0, before: '', delay: 54 },
  ])
  assert.deepEqual(marketDigitChanges('123456.78', '234567.89').map(change => change.delay),
    [0, 18, 36, 54, 72, 90, 90, 90])
})

test('the market spring overshoots slightly then settles, stronger damping converges without overshoot', () => {
  assert.equal(evaluateSpring(-10), 0)
  assert.equal(evaluateSpring(0), 0)
  // Underdamped marketSpring rises quickly, slightly overshoots 1, and settles at marketRollDuration.
  const mid = evaluateSpring(100)
  const peak = evaluateSpring(280)
  const settled = evaluateSpring(marketRollDuration)
  assert.ok(mid > 0.5 && mid < 0.75)
  assert.ok(peak > 1.01 && peak < 1.03)
  assert.ok(Math.abs(settled - 1) <= 0.001)
  assert.ok(marketRollDuration > 280 && marketRollDuration < 1000)

  for (const damping of [20, 30]) {
    const params = { stiffness: 100, damping, mass: 1 }
    const duration = springDuration(params)
    let previous = 0
    for (let at = 50; at < duration; at += 50) {
      const current = evaluateSpring(at, params)
      assert.ok(previous < current && current <= 1)
      previous = current
    }
    assert.ok(Math.abs(evaluateSpring(duration, params) - 1) <= 0.001)
  }
})

test('the old digit stays visible until its turn, fades during the overlap and disappears before settlement', () => {
  const delay = 18
  assert.deepEqual(sampleDigitRoll(delay, delay), { progress: 0, enterAlpha: 0, exitAlpha: 1 })
  const overlap = sampleDigitRoll(delay + 60, delay)
  assert.ok(0 < overlap.enterAlpha && overlap.enterAlpha < 1)
  assert.ok(0 < overlap.exitAlpha && overlap.exitAlpha < 1)
  const overshoot = sampleDigitRoll(delay + 280, delay)
  assert.equal(overshoot.enterAlpha, 1)
  assert.equal(overshoot.exitAlpha, 0)
  assert.deepEqual(sampleDigitRoll(delay + marketRollDuration, delay), { progress: 1, enterAlpha: 1, exitAlpha: 0 })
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
  assert.equal(enterMover.animations[0].options.delay, 36)
  assert.equal(enterMover.animations[1].keyframes[0].opacity, 0)
  assert.equal(enterMover.animations[1].options.duration, 400 * enterOpacityRatio)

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
  assert.equal(exitMover.animations[1].options.duration, 400 * exitOpacityRatio)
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
