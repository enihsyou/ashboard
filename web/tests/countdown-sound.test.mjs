import assert from 'node:assert/strict'
import test from 'node:test'
import { countdownTones } from '../src/panels/use-countdown-sound.ts'

const assertClose = (actual, expected, message) => {
  assert.ok(Math.abs(actual - expected) < 1e-9, `${message ?? ''}: expected ${expected}, got ${actual}`)
}

test('开盘和收盘倒计时三声等间隔且尾音对齐整点', () => {
  for (const [color, lastDuration, frequencies] of [
    ['open', 0.3, [660, 660, 880]],
    ['close', 0.45, [523, 523, 659]],
  ]) {
    const deadline = 10
    const tones = countdownTones(deadline, color)
    assert.equal(tones.length, 3, color)
    assert.deepEqual(
      tones.map(tone => tone.frequency),
      frequencies,
      color,
    )
    assertClose(tones[2].end, deadline, `${color} last tone end`)
    assertClose(tones[0].end - tones[0].start, 0.12, `${color} first duration`)
    assertClose(tones[1].end - tones[1].start, 0.12, `${color} second duration`)
    assertClose(tones[2].end - tones[2].start, lastDuration, `${color} last duration`)
    assertClose(tones[1].start - tones[0].start, 1, `${color} onset gap 1-2`)
    assertClose(tones[2].start - tones[1].start, 1, `${color} onset gap 2-3`)
    assertClose(tones[1].start - tones[0].end, 0.88, `${color} silence gap 1-2`)
    assertClose(tones[2].start - tones[1].end, 0.88, `${color} silence gap 2-3`)
  }
})
