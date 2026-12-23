import { AlertBook } from '../src/alert-book.ts'
import assert from 'node:assert/strict'
import test from 'node:test'
import { AlertEngine, noticeSpeechKey } from '../src/alert-engine.ts'
import { getDiagnostics } from '../src/diagnostics.ts'
import { SpeechPlayer } from '../src/speech-player.ts'

test('repeated threshold alerts for one stock are dropped throughout synthesis and playback', async t => {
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
  const first = player.play(1, '第一条', 1.25, 'sh600519')
  const statuses = []
  await player.play(2, '第二条', 1.25, 'sh600519', { onStatus: status => statuses.push(status) })
  assert.deepEqual(statuses, ['同标的已排队'])
  assert.equal(requests.length, 1)
  assert.equal(requests[0].signal.aborted, false)
  assert.equal(player.current, 1)
  requests[0].finish()
  await tick()
  assert.equal(audio.playbackRate, 1.25)
  assert.equal(audio.plays, 1)
  await player.play(3, '第三条', 2, 'sh600519')
  assert.equal(requests.length, 1)
  assert.equal(audio.paused, false)
  assert.equal(player.current, 1)
  player.setSpeed(2.5)
  assert.equal(audio.playbackRate, 2.5)
  audio.onended()
  await first
  assert.equal(player.current, undefined)
  assert.equal(audio.plays, 1)

  const replay = player.play(4, '第一条', 0.75, 'sh600519')
  assert.equal(requests.length, 1)
  assert.equal(audio.plays, 2)
  assert.equal(audio.playbackRate, 0.75)
  audio.onended()
  await replay
  assert.equal(getDiagnostics().page.announcements, 2)
  assert.deepEqual(getDiagnostics().page.caches.speech, { lookups: 2, hits: 1 })
  assert.equal(getDiagnostics().bytes.speech, 3)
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
  const playing = player.play(1, '行情', 1.25, 'sh600519')
  requests[0].enqueue(Uint8Array.of(1, 2))
  await tick()
  assert.equal(audio.plays, 1)
  assert.deepEqual(sources[0].chunks, [1, 2])
  assert.equal(sources[0].ended, false)
  await player.play(2, '跳过', 1, 'sh600519')
  assert.equal(requests.length, 1)
  requests[0].enqueue(Uint8Array.of(3))
  requests[0].close()
  await tick()
  assert.equal(sources[0].ended, true)
  audio.onended()
  await playing

  const replay = player.play(2, '行情', 2, 'sh600519')
  assert.equal(requests.length, 1)
  assert.equal(audio.playbackRate, 2)
  assert.deepEqual(await sources[1].bytes(), Uint8Array.of(1, 2, 3))
  audio.onended()
  await replay
})

test('an interrupted or broken MP3 stream never caches partial audio', async t => {
  const { requests, sources } = streamingBrowser(t)
  const player = new SpeechPlayer()
  const first = player.play(1, '行情', 1, 'sh600519')
  requests[0].enqueue(Uint8Array.of(1))
  await tick()
  player.stop()
  const second = player.play(2, '行情', 1, 'sh600519')
  assert.equal(await first, undefined)
  assert.equal(sources[0].ended, false)
  requests[1].enqueue(Uint8Array.of(2))
  await tick()
  requests[1].error(new Error('stream closed early'))
  assert.equal(await second, '语音播报失败')
  const third = player.play(3, '行情', 1, 'sh600519')
  assert.equal(requests.length, 3)
  player.stop()
  await third
})

test('browsers without MP3 media source support wait for the full stream', async t => {
  const { requests, audio, sources } = streamingBrowser(t)
  globalThis.MediaSource.isTypeSupported = () => false
  const player = new SpeechPlayer()
  const playing = player.play(1, '行情', 1.25, 'sh600519')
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

test('different stocks request speech immediately but play in arrival order even if responses finish out of order', async t => {
  const { requests, audio, sources } = streamingBrowser(t)
  const player = new SpeechPlayer()
  const first = player.play(1, '贵州茅台拉升', 2, 'sh600519')
  const second = player.play(2, '平安银行主力买入', 2, 'sz000001')
  assert.equal(requests.length, 2)
  await player.play(3, '平安银行拉升', 2, 'sz000001')
  requests[1].enqueue(Uint8Array.of(2))
  requests[1].close()
  await tick()
  assert.equal(audio.plays, 1)
  requests[0].enqueue(Uint8Array.of(1))
  requests[0].close()
  await tick()
  const third = player.play(4, '宁德时代涨停', 2, 'sz300750')
  assert.equal(requests.length, 3)
  requests[2].enqueue(Uint8Array.of(3))
  requests[2].close()
  await tick()
  assert.equal(audio.plays, 1)
  assert.deepEqual(sources[0].chunks, [1])
  audio.onended()
  await first
  await tick()
  assert.equal(player.current, 2)
  assert.deepEqual(sources[1].chunks, [2])
  audio.onended()
  await second
  await tick()
  assert.equal(player.current, 4)
  assert.deepEqual(sources[2].chunks, [3])
  audio.onended()
  await third
  assert.equal(audio.plays, 3)
  assert.equal(player.current, undefined)
})

test('dismiss skips one item, stop aborts pending audio and clears waiting stocks', async t => {
  const { audio } = streamingBrowser(t)
  const signals = []
  t.mock.method(globalThis, 'fetch', async (_, options) => {
    signals.push(options.signal)
    return new Response('mp3')
  })
  const player = new SpeechPlayer()
  const first = player.play(1, '甲', 1, 'a')
  await tick()
  const second = player.play(2, '乙', 1, 'b')
  const third = player.play(3, '丙', 1, 'c')
  assert.equal(signals.length, 3)
  player.dismiss(2)
  await second
  assert.equal(signals[1].aborted, true)
  assert.equal(player.current, 1)
  assert.equal(signals.length, 3)
  player.dismiss(1)
  await first
  await tick()
  assert.equal(player.current, 3)
  assert.equal(audio.plays, 2)
  const fourth = player.play(4, '丁', 1, 'd')
  const fifth = player.play(5, '戊', 1, 'e')
  assert.equal(signals.length, 5)
  player.stop()
  await Promise.all([third, fourth, fifth])
  assert.ok(signals.every(signal => signal.aborted))
  assert.equal(player.current, undefined)
})

test('a failed queued request does not block the following stock', async t => {
  const { audio } = streamingBrowser(t)
  let count = 0
  t.mock.method(globalThis, 'fetch', async () => {
    if (++count === 2) throw new Error('request failed')
    return new Response('mp3')
  })
  const player = new SpeechPlayer()
  const first = player.play(1, '甲', 1, 'a')
  await tick()
  const second = player.play(2, '乙', 1, 'b')
  const third = player.play(3, '丙', 1, 'c')
  await tick()
  audio.onended()
  await first
  assert.equal(await second, '语音播报失败')
  await tick()
  assert.equal(player.current, 3)
  audio.onended()
  await third
})

for (const stock of ['sz000001', 'sh600000']) {
  test(`new anomalies from ${stock} clear the backlog without interrupting the current sentence`, async t => {
    const { requests, audio } = streamingBrowser(t)
    const player = new SpeechPlayer()
    const started = []
    const enqueue = (id, key) => {
      const result = player.play(id, '异动' + id, 1, key, {
        anomaly: true, onStatus: status => { if (status === '已播报') started.push(id) },
      })
      requests.at(-1).enqueue(Uint8Array.of(id))
      requests.at(-1).close()
      return result
    }
    player.beginAnomalyBatch()
    const initial = [1, 2, 3, 4].map(id => enqueue(id, 'sz000001'))
    await tick()
    audio.onended()
    await tick()
    assert.deepEqual(started, [1, 2])
    player.beginAnomalyBatch()
    const next = [enqueue(5, stock), enqueue(6, stock)]
    for (const id of [2, 5, 6]) {
      assert.equal(player.current, id)
      audio.onended()
      await tick()
    }
    await Promise.all([...initial, ...next])
    assert.deepEqual(started, [1, 2, 5, 6])
    assert.equal(player.current, undefined)
  })
}

test('blocked playback and cancelled waiting items do not report a start', async t => {
  const { audio, requests } = streamingBrowser(t)
  audio.play = async () => { throw new DOMException('blocked', 'NotAllowedError') }
  const player = new SpeechPlayer()
  const statuses = []
  const options = { anomaly: true, onStatus: status => statuses.push(status) }
  const first = player.play(1, '甲', 1, 'a', options)
  const second = player.play(2, '乙', 1, 'a', options)
  player.dismiss(2)
  requests[0].enqueue(Uint8Array.of(1))
  requests[0].close()
  assert.equal(await second, undefined)
  assert.equal(await first, '请轻点看板，启用后续语音播报')
  assert.deepEqual(statuses, ['手动取消', '浏览器拦截'])
})

test('separate updates form a same-stock queue before the next anomaly clears it', async t => {
  const { requests, audio } = streamingBrowser(t)
  const player = new SpeechPlayer()
  const play = (id, key) => {
    player.beginAnomalyBatch()
    const result = player.play(id, '异动' + id, 1, key, { anomaly: true })
    requests.at(-1).enqueue(Uint8Array.of(id))
    requests.at(-1).close()
    return result
  }
  const first = play(1, 'a')
  await tick()
  const waiting = play(2, 'a')
  const fresh = play(3, 'b')
  await waiting
  audio.onended()
  await tick()
  assert.equal(player.current, 3)
  audio.onended()
  await Promise.all([first, fresh])
})

test('ETF episodes survive a new anomaly batch and queue independently', async t => {
  const { requests, audio } = streamingBrowser(t)
  const player = new SpeechPlayer()
  const pending = [1, 2, 3, 4, 5].map(id => {
    const play = player.play(id, '通知' + id, 1, id < 3 ? 'stock' : 'episode-' + id,
      id < 3 ? { anomaly: true } : { retain: true })
    requests.at(-1).enqueue(Uint8Array.of(id))
    requests.at(-1).close()
    return play
  })
  player.beginAnomalyBatch()
  for (const id of [1, 3, 4, 5]) {
    await tick()
    assert.equal(player.current, id)
    audio.onended()
  }
  await Promise.all(pending)
})

test('a tap after autoplay rejection primes the same audio element for subsequent speech', async t => {
  const original = globalThis.Audio
  t.after(() => { globalThis.Audio = original })
  const instances = []
  globalThis.Audio = class {
    constructor() { instances.push(this) }
    sources = []
    async play() {
      this.sources.push(this.src)
      if (this.sources.length === 1) throw new DOMException('', 'NotAllowedError')
    }
    pause() {}
  }
  t.mock.method(globalThis, 'fetch', async () => new Response('mp3'))
  const player = new SpeechPlayer()
  assert.match(await player.play(1, '第一条', 1, 'a'), /轻点看板/)
  player.unlock()
  player.unlock()
  const audio = instances[0]
  assert.match(audio.sources[1], /^data:audio\/wav/)
  const next = player.play(2, '第二条', 1, 'b')
  await tick()
  assert.equal(instances.length, 1)
  assert.equal(audio.sources.length, 3)
  assert.match(audio.sources[2], /^blob:/)
  audio.onended()
  assert.equal(await next, undefined)
  player.dispose()
})

test('request, service and empty audio failures have distinct history labels', async t => {
  streamingBrowser(t)
  const player = new SpeechPlayer()
  const statuses = []
  let count = 0
  t.mock.method(globalThis, 'fetch', async () => {
    if (++count === 1) throw new Error('offline')
    return new Response(null, { status: count === 2 ? 503 : 200 })
  })
  for (const id of [1, 2, 3]) {
    await player.play(id, '报警', 1, 'a', { onStatus: status => statuses.push(status) })
  }
  assert.deepEqual(statuses, ['语音请求失败', '语音服务异常', '音频为空'])
})

test('closing a playing toast preserves its start while muting cancels queued speech', async t => {
  streamingBrowser(t)
  t.mock.method(globalThis, 'fetch', async () => new Response('mp3'))
  const player = new SpeechPlayer()
  const statuses = []
  const options = { onStatus: status => statuses.push(status) }
  const first = player.play(1, '甲', 1, 'a', options)
  const second = player.play(2, '乙', 1, 'b', options)
  await tick()
  player.dismiss(1)
  player.stop()
  await Promise.all([first, second])
  assert.deepEqual(statuses, ['已播报', '语音已关闭'])
})

test('prefetches the next intraday alert when current playback starts and pauses on autoplay block', async t => {
  const original = globalThis.Audio
  t.after(() => { globalThis.Audio = original })
  let audio
  let blockNext = false
  globalThis.Audio = class {
    constructor() { audio = this }
    plays = 0
    async play() {
      if (blockNext) {
        blockNext = false
        throw new DOMException('blocked', 'NotAllowedError')
      }
      this.plays++
    }
    pause() {}
  }
  const requests = []
  t.mock.method(globalThis, 'fetch', (_, options) => new Promise(resolve => {
    requests.push({ body: options.body, finish: () => resolve(new Response('mp3')) })
  }))
  const player = new SpeechPlayer()
  let slots = 0
  let second
  player.setOnSlot(() => {
    slots++
    if (slots === 1) second = player.play(2, '第二条', 1.2, 'sz000002')
  })
  assert.equal(player.intradayReady, true)
  const first = player.play(1, '第一条', 1.2, 'sz000001')
  // While first item is still synthesizing, no prefetch slot is open.
  assert.equal(player.intradayReady, false)
  assert.equal(slots, 0)
  assert.equal(requests.length, 1)
  // As soon as first starts playing, onSlot fires to prefetch the second item.
  requests[0].finish()
  await tick()
  assert.equal(audio.plays, 1)
  assert.equal(slots, 1)
  assert.equal(requests.length, 2)
  assert.equal(player.intradayReady, false)
  // Finish synthesis for second while first is still playing, then end first -> second starts immediately.
  requests[1].finish()
  await tick()
  audio.onended()
  await first
  await tick()
  assert.equal(audio.plays, 2)
  assert.equal(slots, 2)
  audio.onended()
  await second
  await tick()
  assert.equal(player.intradayReady, true)

  // Autoplay block pauses slot notifications until unlock().
  const beforeBlock = slots
  blockNext = true
  const blocked = player.play(3, '第三条', 1.2, 'sz000003')
  requests[2].finish()
  assert.match(await blocked, /轻点看板/)
  assert.equal(player.intradayReady, false)
  assert.equal(slots, beforeBlock)
  player.unlock()
  await tick()
  assert.equal(player.intradayReady, true)
  assert.equal(slots, beforeBlock + 1)
  player.dispose()
})

test('merged 5-stock intraday breakout speech is not dropped when the lead stock already has active speech queued', async t => {
  const original = globalThis.Audio
  t.after(() => { globalThis.Audio = original })
  let audio
  globalThis.Audio = class {
    constructor() { audio = this }
    plays = 0
    async play() { this.plays++ }
    pause() {}
  }
  const requests = []
  t.mock.method(globalThis, 'fetch', (_, options) => new Promise(resolve => {
    requests.push({ body: JSON.parse(options.body), finish: () => resolve(new Response('mp3')) })
  }))

  const date = '2026-12-15'
  const baseTime = Date.parse(`${date}T10:00:00+08:00`)
  const iso = seconds => new Date(baseTime + seconds * 1000).toISOString()
  const stocks = [
    { symbol: 'sz000001', name: '平安银行', kind: 'stock' },
    { symbol: 'sh600000', name: '浦发银行', kind: 'stock' },
    { symbol: 'sz300750', name: '宁德时代', kind: 'stock' },
    { symbol: 'sh600519', name: '贵州茅台', kind: 'stock' },
    { symbol: 'sz002594', name: '比亚迪', kind: 'stock' },
  ]
  const rules = [
    ...stocks.map(item => ({ id: item.symbol, kind: 'newHigh', target: item, enabled: true, minutes: 1, threshold: 0 })),
    { id: 'lead-above', kind: 'above', target: stocks[2], enabled: true, minutes: 1, threshold: 102 },
  ]
  const snap = seconds => ({
    generated_at: iso(seconds), trade_date: date, phase: 'open',
    quotes: {}, stocks: {}, anomalies: { trade_date: date, items: [], feed: { state: 'live' } },
  })
  const history = new Map(stocks.map(s => [s.symbol, [{ time: '10:00', price: 100 }]]))
  const quote = (item, seconds, price) => ({
    ...item, price, feed: { state: 'live', as_of: iso(seconds) },
  })

  const engine = new AlertEngine()
  const player = new SpeechPlayer()
  // Seed baseline at 10:00.
  assert.deepEqual(engine.evaluate(new AlertBook(rules, stocks), snap(0), stocks.map(s => quote(s, 0, 100)),
    history, [], undefined, undefined, 1), [])

  // At 10:02, lead stock (宁德时代) hits its price crossing while all 5 stocks hit intraday highs.
  const firstBatch = engine.evaluate(new AlertBook(rules, stocks), snap(120), [
    quote(stocks[0], 120, 101), quote(stocks[1], 120, 101), quote(stocks[2], 120, 103),
    quote(stocks[3], 120, 102), quote(stocks[4], 120, 101),
  ], history, [], undefined, undefined, 1)
  assert.equal(firstBatch.length, 1)
  const leadNotice = firstBatch[0]
  assert.equal(noticeSpeechKey(leadNotice), 'sz300750')

  const leadStatuses = []
  const leadPlay = player.play(1, leadNotice.speech, 1, noticeSpeechKey(leadNotice), {
    onStatus: status => leadStatuses.push(status),
  })
  // Start playing lead stock's alert (still playing when intraday slot opens).
  requests[0].finish()
  await tick()
  assert.equal(audio.plays, 1)
  assert.deepEqual(leadStatuses, ['已播报'])
  assert.equal(player.intradayReady, true)

  // Single-stock duplicate on the same lead stock is still deduplicated.
  const duplicateStatuses = []
  await player.play(2, '宁德时代，涨幅达标！', 1, noticeSpeechKey(leadNotice), {
    onStatus: status => duplicateStatuses.push(status),
  })
  assert.deepEqual(duplicateStatuses, ['同标的已排队'])
  assert.equal(requests.length, 1)

  // Draining the waiting pool merges the 5 breakouts under lead stock 宁德时代 with an independent speechKey.
  const mergedBatch = engine.drainIntraday(1)
  assert.equal(mergedBatch.length, 5)
  const audible = mergedBatch.filter(notice => !notice.quiet)
  assert.equal(audible.length, 1)
  assert.equal(audible[0].security.symbol, 'sz300750')
  assert.equal(audible[0].speech, '宁德时代等5只日内新高！')

  const mergedStatuses = []
  const mergedPlay = player.play(3, audible[0].speech, 1, noticeSpeechKey(audible[0]), {
    onStatus: status => mergedStatuses.push(status),
  })
  // Merged summary prefetches immediately instead of being swallowed as '同标的已排队'.
  assert.deepEqual(mergedStatuses, [])
  assert.equal(requests.length, 2)
  assert.deepEqual(requests[1].body, { text: '宁德时代等5只日内新高！' })

  requests[1].finish()
  audio.onended()
  await leadPlay
  await tick()
  assert.equal(audio.plays, 2)
  assert.deepEqual(mergedStatuses, ['已播报'])
  audio.onended()
  await mergedPlay
  player.dispose()
})
