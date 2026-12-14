import assert from 'node:assert/strict'
import test from 'node:test'
import { createNumberFlash, priceHighlight } from '../src/number-flash.ts'

test('flashes only visible changes and restarts the background on reversal', () => {
  globalThis.matchMedia = () => ({ matches: false })
  const events = []
  const layer = {
    dataset: {},
    animate(frames, timing) {
      events.push({ direction: this.dataset.direction, frames, timing })
      return { cancel: () => events.push('cancel') }
    },
  }
  const update = createNumberFlash()
  update(layer, null, '--')
  update(layer, 10, '10.00')
  update(layer, 10.001, '10.00')
  assert.deepEqual(events, [])

  update(layer, 10.01, '10.01')
  update(layer, 10.01, '10.01')
  assert.deepEqual(events, [{
    direction: 'up',
    frames: [{ opacity: .14 }, { opacity: 0 }],
    timing: { duration: 280, easing: 'ease-out' },
  }])
  update(layer, 10, '10.00')
  assert.equal(events[1], 'cancel')
  assert.equal(events[2].direction, 'down')
  update(layer, null, '--')
  update(layer, 11, '11.00')
  assert.deepEqual(events.slice(3), ['cancel'])
})

test('passes the resolved background color to HDR and honors reduced motion', () => {
  const update = createNumberFlash()
  let reduced = true
  globalThis.matchMedia = query => ({ matches: reduced && query === '(prefers-reduced-motion: reduce)' })
  globalThis.getComputedStyle = () => ({ backgroundColor: 'rgb(86, 205, 152)' })
  const attributes = {}
  const layer = {
    dataset: {},
    firstElementChild: { setAttribute(name, value) { attributes[name] = value } },
    animate() { assert.equal(reduced, false) },
  }
  update(layer, 1, '1')
  update(layer, 3, '3')
  assert.deepEqual(attributes, {})
  reduced = false
  update(layer, 2, '2')
  assert.equal(layer.dataset.direction, 'down')
  assert.equal(attributes.color, 'rgb(86, 205, 152)')
})

test('cumulative turnover and breadth use the original short, neutral flash', () => {
  globalThis.matchMedia = () => ({ matches: false })
  const events = []
  const layer = { animate: (frames, timing) => { events.push({ frames, timing }) } }
  const update = createNumberFlash()
  update(layer, 100, '100', false)
  update(layer, 101, '101', false)
  assert.deepEqual(events, [{
    frames: [{ opacity: .14 }, { opacity: 0 }],
    timing: { duration: 280, easing: 'ease-out' },
  }])
})

test('every HDR slider step increases the highlight within the renderer limits', () => {
  assert.deepEqual(priceHighlight(1), { intensity: 4, opacity: .32 })
  let previous = 0
  for (let gain = 1; gain <= 8; gain++) {
    const { intensity, opacity } = priceHighlight(gain)
    assert.ok(intensity <= 16 && opacity <= 1)
    assert.ok(intensity * opacity > previous)
    previous = intensity * opacity
  }
})
