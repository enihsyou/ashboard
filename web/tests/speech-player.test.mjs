import assert from 'node:assert/strict'
import test from 'node:test'
import { SpeechPlayer } from '../src/speech-player.ts'

test('only the latest speech plays, replacing pending and playing alerts', async t => {
  const original = globalThis.Audio
  t.after(() => { globalThis.Audio = original })
  let audio
  globalThis.Audio = class {
    constructor() { audio = this }
    plays = 0
    async play() { this.plays++; this.paused = false }
    pause() { this.paused = true }
  }
  const requests = []
  t.mock.method(globalThis, 'fetch', (_, options) => new Promise(resolve => {
    requests.push({ signal: options.signal, finish: () => resolve(new Response('mp3')) })
  }))
  const player = new SpeechPlayer()
  const first = player.play(1, '第一条', 1.25)
  const second = player.play(2, '第二条', 1.25)
  assert.ok(requests[0].signal.aborted)
  requests[0].finish()
  await first
  assert.equal(audio.plays, 0)
  requests[1].finish()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(audio.playbackRate, 1.25)
  assert.equal(audio.plays, 1)
  const third = player.play(3, '第三条', 2)
  await second
  assert.ok(audio.paused)
  assert.equal(player.current, 3)
  requests[2].finish()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(audio.plays, 2)
  player.setSpeed(2.5)
  assert.equal(audio.playbackRate, 2.5)
  audio.onended()
  await third
  assert.equal(player.current, undefined)

  const replay = player.play(4, '第二条', 0.75)
  assert.equal(requests.length, 3)
  assert.equal(audio.plays, 3)
  assert.equal(audio.playbackRate, 0.75)
  audio.onended()
  await replay
})
