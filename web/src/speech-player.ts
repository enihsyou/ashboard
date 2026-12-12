import { fetchApi, recordAnnouncement, recordCacheLookup, setCacheBytes } from './diagnostics.ts'

const mp3 = 'audio/mpeg'

function waitFor(target: EventTarget, event: string, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    signal.throwIfAborted()
    function finish(result: Event) {
      target.removeEventListener(event, finish)
      target.removeEventListener('error', finish)
      signal.removeEventListener('abort', finish)
      if (result.type === event) resolve()
      else reject(new Error())
    }
    target.addEventListener(event, finish)
    target.addEventListener('error', finish)
    signal.addEventListener('abort', finish)
  })
}

async function streamAudio(source: MediaSource, body: ReadableStream<Uint8Array<ArrayBuffer>>, signal: AbortSignal) {
  await waitFor(source, 'sourceopen', signal)
  const buffer = source.addSourceBuffer(mp3)
  const reader = body.getReader()
  const chunks: BlobPart[] = []
  const cancel = () => { void reader.cancel().catch(() => {}) }
  signal.addEventListener('abort', cancel)
  try {
    while (true) {
      const { value, done } = await reader.read()
      signal.throwIfAborted()
      if (done) break
      // MSE accepts arbitrary MP3 boundaries, but only one append can be in flight.
      buffer.appendBuffer(value)
      await waitFor(buffer, 'updateend', signal)
      chunks.push(value)
    }
    if (!chunks.length) throw new Error()
    source.endOfStream()
    return new Blob(chunks, { type: mp3 })
  } finally {
    signal.removeEventListener('abort', cancel)
    reader.releaseLock()
  }
}

export class SpeechPlayer {
  private cache = new Map<string, Blob>()
  private cacheBytes = 0
  private audio?: HTMLAudioElement
  private request?: AbortController
  current?: number

  setSpeed(value: number) {
    if (this.audio) this.audio.playbackRate = this.audio.defaultPlaybackRate = value
  }

  stop() {
    this.request?.abort()
    this.audio?.pause()
    this.current = undefined
  }

  dispose() {
    this.stop()
    this.cache.clear()
    this.cacheBytes = 0
    setCacheBytes('speech', 0)
  }

  private remember(text: string, blob: Blob) {
    this.forget(text)
    if (this.cache.size >= 1024) this.forget(this.cache.keys().next().value!)
    this.cache.set(text, blob)
    this.cacheBytes += blob.size
    setCacheBytes('speech', this.cacheBytes)
  }

  private forget(text: string) {
    const entry = this.cache.get(text)
    if (!entry) return
    this.cache.delete(text)
    this.cacheBytes -= entry.size
  }

  async play(id: number, text: string, speed: number) {
    this.stop()
    this.current = id
    const request = this.request = new AbortController()
    const { signal } = request
    const audio = this.audio ??= new Audio()
    this.setSpeed(speed)
    let url: string | undefined
    try {
      let source: Blob | MediaSource | undefined = this.cache.get(text)
      recordCacheLookup('speech', !!source)
      let streaming: Promise<void> | undefined
      if (!source) {
        const response = await fetchApi('/api/speech', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text }), signal,
        })
        signal.throwIfAborted()
        if (!response.ok) throw new Error()
        if (response.headers.get('X-Speech-Stream') === '1' && response.body &&
            globalThis.MediaSource?.isTypeSupported(mp3)) {
          source = new MediaSource()
          streaming = streamAudio(source, response.body, signal).then(blob => this.remember(text, blob))
        } else {
          source = await response.blob()
          signal.throwIfAborted()
          if (!source.size) throw new Error()
        }
      }
      if (source instanceof Blob) this.remember(text, source)
      url = URL.createObjectURL(source)
      audio.src = url
      const playing = new Promise<void>((resolve, reject) => {
        audio.onended = () => resolve()
        audio.onerror = () => reject(new Error())
        signal.addEventListener('abort', () => resolve(), { once: true })
        audio.play().then(recordAnnouncement, reject)
      })
      await Promise.all([playing, streaming])
    } catch (error) {
      if (signal.aborted) return
      this.stop()
      this.forget(text)
      setCacheBytes('speech', this.cacheBytes)
      return error instanceof DOMException && error.name === 'NotAllowedError'
        ? '请允许此网站自动播放声音' : '语音播报失败'
    } finally {
      if (url) URL.revokeObjectURL(url)
      if (this.request === request) {
        audio.onended = audio.onerror = null
        this.current = this.request = undefined
      }
    }
  }
}
