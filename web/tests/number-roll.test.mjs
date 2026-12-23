import assert from 'node:assert/strict'
import test from 'node:test'
import {
  createMarketNumberPlugin,
  createNumberRoll,
  enterOpacityRatio,
  evaluateSpring,
  exitOpacityRatio,
  marketDigitChanges,
  marketMaxStaggerRank,
  marketRollDuration,
  marketSpring,
  marketStagger,
  parseMarketNumber,
  rollDirection,
  sampleDigitRoll,
  springDuration,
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

test('marketDigitChanges aligns from the right with 18 ms stagger capped at 5 ranks', () => {
  assert.deepEqual(marketDigitChanges('9.99', '10.00'), [
    { index: 3, before: '9', delay: 0 },
    { index: 2, before: '9', delay: marketStagger },
    { index: 1, before: '9', delay: 2 * marketStagger },
    { index: 0, before: '', delay: 3 * marketStagger },
  ])
  assert.deepEqual(marketDigitChanges('1199', '1200').map(change => change.delay), [
    0,
    marketStagger,
    2 * marketStagger,
  ])
  assert.deepEqual(marketDigitChanges('123456.78', '234567.89').map(change => change.delay), [
    0,
    marketStagger,
    2 * marketStagger,
    3 * marketStagger,
    4 * marketStagger,
    marketMaxStaggerRank * marketStagger,
    marketMaxStaggerRank * marketStagger,
    marketMaxStaggerRank * marketStagger,
  ])
})

test('closed-form spring evaluation and sampling match marketSpring physics and fade ratios', () => {
  assert.equal(evaluateSpring(-10), 0)
  assert.equal(evaluateSpring(0), 0)
  // Underdamped marketSpring rises quickly, slightly overshoots 1, and settles at marketRollDuration.
  const mid = evaluateSpring(100)
  const peak = evaluateSpring(280)
  const settled = evaluateSpring(marketRollDuration)
  assert.ok(mid > 0.5 && mid < 0.75)
  assert.ok(peak > 1.01 && peak < 1.03)
  assert.ok(Math.abs(settled - 1) <= 0.001)
  assert.equal(marketRollDuration, springDuration(marketSpring))
  assert.equal(marketRollDuration, 467)

  // Critically damped and overdamped regimes converge monotonically without overshoot.
  const critical = { stiffness: 100, damping: 20, mass: 1 }
  const overdamped = { stiffness: 100, damping: 30, mass: 1 }
  assert.ok(evaluateSpring(200, critical) > 0 && evaluateSpring(200, critical) < 1)
  assert.ok(Math.abs(evaluateSpring(springDuration(critical), critical) - 1) <= 0.001)
  assert.ok(evaluateSpring(200, overdamped) > 0 && evaluateSpring(200, overdamped) < 1)
  assert.ok(Math.abs(evaluateSpring(springDuration(overdamped), overdamped) - 1) <= 0.001)

  // Before delay, old digit holds at full opacity and new digit waits invisible.
  assert.deepEqual(sampleDigitRoll(10, marketStagger), { progress: 0, enterAlpha: 0, exitAlpha: 1 })
  // Halfway through enter fade and exit fade.
  const entering = sampleDigitRoll(marketStagger + marketRollDuration * enterOpacityRatio * 0.5, marketStagger)
  assert.ok(Math.abs(entering.enterAlpha - 0.5) < 1e-6)
  assert.ok(entering.exitAlpha > 0.5 && entering.exitAlpha < 1)
  const afterEnterFade = sampleDigitRoll(marketStagger + marketRollDuration * enterOpacityRatio, marketStagger)
  assert.equal(afterEnterFade.enterAlpha, 1)
  assert.ok(afterEnterFade.exitAlpha > 0)
  const afterExitFade = sampleDigitRoll(marketStagger + marketRollDuration * exitOpacityRatio, marketStagger)
  assert.equal(afterExitFade.enterAlpha, 1)
  assert.equal(afterExitFade.exitAlpha, 0)
  // After settlement, values clamp cleanly.
  assert.deepEqual(sampleDigitRoll(marketStagger + marketRollDuration, marketStagger), {
    progress: 1,
    enterAlpha: 1,
    exitAlpha: 0,
  })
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
