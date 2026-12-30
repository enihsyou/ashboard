import assert from 'node:assert/strict'
import test from 'node:test'
import { observePageActivity } from '../src/page-activity.ts'

function setup(t, documentPictureInPicture) {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let frame
  const page = Object.assign(new EventTarget(), { hidden: false, hasFocus: () => false })
  const globals = {
    document: page,
    window: Object.assign(new EventTarget(), { setTimeout, documentPictureInPicture }),
    requestAnimationFrame: callback => {
      frame = callback
    },
    cancelAnimationFrame: () => {
      frame = undefined
    },
  }
  t.after(() => stop())
  for (const [key, value] of Object.entries(globals)) {
    const previous = globalThis[key]
    globalThis[key] = value
    t.after(() => {
      globalThis[key] = previous
    })
  }
  const states = []
  const stop = observePageActivity(state => states.push(state))
  return { page, states, draw: () => frame() }
}

test('PiP detects stalled page frames even when visibility stays visible, and resumes on a frame', t => {
  const { page, states, draw } = setup(t)
  page.pictureInPictureElement = {}
  page.dispatchEvent(new Event('enterpictureinpicture'))
  globalThis.window.dispatchEvent(new Event('blur'))
  assert.deepEqual(states.at(-1), { pip: true, hidden: false, focused: false, suspended: false })
  t.mock.timers.tick(1500)
  assert.equal(states.at(-1).suspended, true)
  draw()
  assert.equal(states.at(-1).suspended, false)
  page.pictureInPictureElement = null
  page.dispatchEvent(new Event('leavepictureinpicture'))
  t.mock.timers.tick(5000)
  assert.deepEqual(states.at(-1), { pip: false, hidden: false, focused: false, suspended: false })
})

test('iPhone PiP suspends on prolonged blur while visible and resumes immediately on focus', t => {
  t.mock.getter(navigator, 'userAgent', () => 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X)')
  const { page, states, draw } = setup(t)
  let focused = true
  page.hasFocus = () => focused
  t.mock.timers.tick(6092)
  page.pictureInPictureElement = {}
  page.dispatchEvent(new Event('enterpictureinpicture'))
  for (let i = 0; i < 8; i++) {
    draw()
    t.mock.timers.tick(2000)
  }
  t.mock.timers.tick(603)
  focused = false
  globalThis.window.dispatchEvent(new Event('blur'))
  t.mock.timers.tick(1000)
  focused = true
  globalThis.window.dispatchEvent(new Event('focus'))
  focused = false
  globalThis.window.dispatchEvent(new Event('blur'))
  t.mock.timers.tick(1499)
  assert.ok(states.every(state => !state.suspended))
  t.mock.timers.tick(1)
  assert.deepEqual(states.at(-1), { pip: true, hidden: false, focused: false, suspended: true })
  t.mock.timers.tick(358761 - 1500)
  focused = true
  globalThis.window.dispatchEvent(new Event('focus'))
  assert.deepEqual(states.at(-1), { pip: true, hidden: false, focused: true, suspended: false })
})

test('Document PiP probes the opener and stops on pagehide even while the API still exposes the window', t => {
  const api = new EventTarget()
  const { states } = setup(t, api)
  api.window = new EventTarget()
  api.dispatchEvent(new Event('enter'))
  assert.equal(states.at(-1).pip, true)
  t.mock.timers.tick(1500)
  assert.equal(states.at(-1).suspended, true)
  api.window.dispatchEvent(new Event('pagehide'))
  assert.equal(states.at(-1).pip, false)
  assert.equal(states.at(-1).suspended, false)
  api.window = null
  t.mock.timers.tick(5000)
  assert.equal(states.at(-1).suspended, false)
})
