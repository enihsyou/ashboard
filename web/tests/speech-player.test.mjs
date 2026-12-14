import assert from 'node:assert/strict'
import test from 'node:test'
import { getDiagnostics } from '../src/diagnostics.ts'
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
  assert.equal(getDiagnostics().page.announcements, 3)
  assert.deepEqual(getDiagnostics().page.caches.speech, { lookups: 4, hits: 1 })
  assert.equal(getDiagnostics().bytes.speech, 6)
  player.dispose()
  assert.equal(getDiagnostics().bytes.speech, 0)
})

const tick = () => new Promise(resolve => setImmediate(resolve))

function streamingBrowser(t) {
  const { Audio, MediaSource } = globalThis
  t.after(() => { Object.assign(globalThis, { Audio, MediaSource }) })
  const audio = {
    plays: 0,
    async play() { this.plays++ },
    pause() {},
  }
  globalThis.Audio = class { constructor() { return audio } }
  const sources = []
  globalThis.MediaSource = class extends EventTarget {
    static isTypeSupported(type) { return type === 'audio/mpeg' }
    chunks = []
    ended = false
    addSourceBuffer(type) {
      assert.equal(type, 'audio/mpeg')
      const buffer = new EventTarget()
      buffer.appendBuffer = chunk => {
        this.chunks.push(...chunk)
        queueMicrotask(() => buffer.dispatchEvent(new Event('updateend')))
      }
      return buffer
    }
    endOfStream() { this.ended = true }
  }
  t.mock.method(URL, 'createObjectURL', source => {
    sources.push(source)
    if (source instanceof globalThis.MediaSource) queueMicrotask(() => source.dispatchEvent(new Event('sourceopen')))
    return 'blob:test'
  })
  const requests = []
  t.mock.method(globalThis, 'fetch', async () => new Response(
    new ReadableStream({ start(controller) { requests.push(controller) } }),
    { headers: { 'X-Speech-Stream': '1', 'Content-Type': 'audio/mpeg' } },
  ))
  return { requests, audio, sources }
}

test('MP3 starts before the last chunk and the complete recording replays at a new speed', async t => {
  const { requests, audio, sources } = streamingBrowser(t)
  const player = new SpeechPlayer()
  const playing = player.play(1, '行情', 1.25)
  requests[0].enqueue(Uint8Array.of(1, 2))
  await tick()
  assert.equal(audio.plays, 1)
  assert.deepEqual(sources[0].chunks, [1, 2])
  assert.equal(sources[0].ended, false)
  requests[0].enqueue(Uint8Array.of(3))
  requests[0].close()
  await tick()
  assert.equal(sources[0].ended, true)
  audio.onended()
  await playing

  const replay = player.play(2, '行情', 2)
  assert.equal(requests.length, 1)
  assert.equal(audio.playbackRate, 2)
  assert.deepEqual(await sources[1].bytes(), Uint8Array.of(1, 2, 3))
  audio.onended()
  await replay
})

test('an interrupted or broken MP3 stream never caches partial audio', async t => {
  const { requests, sources } = streamingBrowser(t)
  const player = new SpeechPlayer()
  const first = player.play(1, '行情', 1)
  requests[0].enqueue(Uint8Array.of(1))
  await tick()
  const second = player.play(2, '行情', 1)
  assert.equal(await first, undefined)
  assert.equal(sources[0].ended, false)
  requests[1].enqueue(Uint8Array.of(2))
  await tick()
  requests[1].error(new Error('stream closed early'))
  assert.equal(await second, '语音播报失败')
  const third = player.play(3, '行情', 1)
  assert.equal(requests.length, 3)
  player.stop()
  await third
})

test('browsers without MP3 media source support wait for the full stream', async t => {
  const { requests, audio, sources } = streamingBrowser(t)
  globalThis.MediaSource.isTypeSupported = () => false
  const player = new SpeechPlayer()
  const playing = player.play(1, '行情', 1.25)
  requests[0].enqueue(Uint8Array.of(1))
  await tick()
  assert.equal(audio.plays, 0)
  requests[0].close()
  await tick()
  assert.equal(audio.plays, 1)
  assert.ok(sources[0] instanceof Blob)
  audio.onended()
  await playing
})
