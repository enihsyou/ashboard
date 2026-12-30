import { fetchApi, recordAnnouncement, recordCacheLookup, setCacheBytes } from '../telemetry.ts'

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
  const cancel = () => {
    void reader.cancel().catch(() => {})
  }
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

const cacheLimit = 1024
type AudioFailure = 'blocked' | 'request' | 'service' | 'empty' | 'playback'
export type AudioStatus = AudioFailure | 'started' | 'duplicate' | 'cancelled' | 'replaced' | 'merged' | 'stopped' | 'disposed'

type Announcement = {
  id: number
  text: string
  key?: string
  started?: boolean
  onStatus?: (status: AudioStatus) => void
  controller: AbortController
  source: Blob | Promise<Response | undefined>
  resolve: (error?: AudioFailure) => void
}

export class AudioPlayer {
  private cache = new Map<string, Blob>()
  private cacheBytes = 0
  private audio?: HTMLAudioElement
  private queue: Announcement[] = []

  private unlocked = false
  private blocked = false
  private onSlot?: () => void

  setOnSlot(handler?: () => void) {
    this.onSlot = handler
  }

  // Keep at most one prefetched item behind the currently speaking sentence.
  get canPrefetch() {
    return !this.blocked && (this.queue.length === 0 || (this.queue.length === 1 && !!this.queue[0]!.started))
  }

  private notifySlot() {
    if (this.canPrefetch) this.onSlot?.()
  }

  /** 在用户手势回调内解锁播放，供后续异步合成的语音复用同一音频元素。 */
  unlock() {
    const wasBlocked = this.blocked
    this.blocked = false
    if (this.unlocked || this.audio?.onended) {
      if (wasBlocked) this.notifySlot()
      return
    }
    // Safari needs play() inside the gesture, before synthesis. Reuse this element for speech.
    const audio = (this.audio ??= new Audio())
    // 10 ms of silence, 8 kHz unsigned PCM.
    audio.src =
      'data:audio/wav;base64,UklGRnQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YVAAAACAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgA=='
    this.unlocked = true
    void audio.play().then(
      () => {
        if (wasBlocked) this.notifySlot()
      },
      () => {
        this.unlocked = false
      },
    )
  }

  get current() {
    return this.queue[0]?.id
  }

  setSpeed(value: number) {
    if (this.audio) this.audio.playbackRate = this.audio.defaultPlaybackRate = value
  }

  /** 停止当前语音并取消所有排队请求，保留语音缓存。销毁播放器用 dispose。 */
  stop(reason: 'stopped' | 'disposed' = 'stopped') {
    this.blocked = false
    this.pause()
    for (const item of this.queue.splice(0)) {
      item.onStatus?.(reason)
      item.controller.abort()
      item.resolve()
    }
  }

  private pause() {
    const audio = this.audio
    if (!audio) return
    audio.onended = audio.onerror = null
    audio.pause()
  }

  /** 撤下已并入合并播报的排队项，保留已经开始播放的语音。 */
  mergePending(keys: string[]) {
    for (const item of this.queue.toReversed()) {
      if (!item.started && item.key && keys.includes(item.key)) this.dismiss(item.id, 'merged')
    }
  }

  dismiss(id: number, reason: 'cancelled' | 'replaced' | 'merged' = 'cancelled') {
    const index = this.queue.findIndex(item => item.id === id)
    if (index < 0) return
    if (index === 0) this.pause()
    const item = this.queue.splice(index, 1)[0]!
    item.onStatus?.(reason)
    item.controller.abort()
    item.resolve()
    if (index === 0) this.startNext()
    else if (reason === 'cancelled') this.notifySlot()
  }

  dispose() {
    this.onSlot = undefined
    this.stop('disposed')
    this.cache.clear()
    this.cacheBytes = 0
    setCacheBytes('speech', 0)
  }

  private remember(text: string, blob: Blob) {
    this.forget(text)
    if (this.cache.size >= cacheLimit) this.forget(this.cache.keys().next().value!)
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

  /** 入队时开始合成，按队列顺序播放。队中已有相同 key 时会跳过，实际播报结果看 onStatus。 */
  play(
    id: number,
    text: string,
    speed: number,
    key?: string,
    options: Pick<Announcement, 'onStatus'> = {},
  ): Promise<AudioFailure | undefined> {
    if (key !== undefined && this.queue.some(item => item.key === key)) {
      options.onStatus?.('duplicate')
      return Promise.resolve(undefined)
    }
    const controller = new AbortController()
    const cached = this.cache.get(text)
    recordCacheLookup('speech', !!cached)
    // Start synthesis on arrival. Only the head of the queue can use the audio element.
    const source =
      cached ??
      fetchApi('/api/speech', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text }),
        signal: controller.signal,
      }).catch(() => undefined)
    return new Promise(resolve => {
      this.queue.push({ id, text, key, ...options, controller, source, resolve })
      if (this.queue.length === 1) {
        this.audio ??= new Audio()
        this.setSpeed(speed)
        this.startNext()
      }
    })
  }

  private startNext() {
    const item = this.queue[0]
    if (!item) {
      this.notifySlot()
      return
    }
    void this.perform(item).then(error => {
      if (this.queue[0] !== item) return
      this.queue.shift()
      item.resolve(error)
      this.startNext()
    })
  }

  private async perform(item: Announcement) {
    const { text, controller } = item
    const { signal } = controller
    const audio = this.audio!
    let failure: AudioFailure = 'playback'
    let url: string | undefined
    try {
      let source: Blob | MediaSource
      let streaming: Promise<void> | undefined
      if (item.source instanceof Blob) {
        source = item.source
      } else {
        const response = await item.source
        signal.throwIfAborted()
        if (!response?.ok) {
          failure = response ? 'service' : 'request'
          throw new Error()
        }
        if (response.headers.get('X-Speech-Stream') === '1' && response.body && globalThis.MediaSource?.isTypeSupported(mp3)) {
          source = new MediaSource()
          streaming = streamAudio(source, response.body, signal).then(blob => this.remember(text, blob))
        } else {
          source = await response.blob()
          signal.throwIfAborted()
          if (!source.size) {
            failure = 'empty'
            throw new Error()
          }
        }
      }
      if (source instanceof Blob) this.remember(text, source)
      url = URL.createObjectURL(source)
      audio.src = url
      const playing = new Promise<void>((resolve, reject) => {
        audio.onended = () => resolve()
        audio.onerror = () => reject(new Error())
        signal.addEventListener('abort', () => resolve(), { once: true })
        audio.play().then(() => {
          if (signal.aborted) return
          this.unlocked = true
          this.blocked = false
          item.started = true
          recordAnnouncement()
          item.onStatus?.('started')
          item.onStatus = undefined
          this.notifySlot()
        }, reject)
      })
      await Promise.all([playing, streaming])
    } catch (error) {
      if (signal.aborted) return
      controller.abort()
      audio.pause()
      this.forget(text)
      setCacheBytes('speech', this.cacheBytes)
      if (error instanceof DOMException && error.name === 'NotAllowedError') {
        failure = 'blocked'
        this.unlocked = false
        this.blocked = true
      }
      item.onStatus?.(failure)
      return failure
    } finally {
      if (url) URL.revokeObjectURL(url)
      if (this.queue[0] === item) {
        audio.onended = audio.onerror = null
      }
    }
  }
}
