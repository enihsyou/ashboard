export class SpeechPlayer {
  private cache = new Map<string, Blob>()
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

  async play(id: number, text: string, speed: number) {
    this.stop()
    this.current = id
    const request = this.request = new AbortController()
    const { signal } = request
    const audio = this.audio ??= new Audio()
    this.setSpeed(speed)
    let url: string | undefined
    try {
      let blob = this.cache.get(text)
      if (blob) {
        this.cache.delete(text)
      } else {
        const response = await fetch('/api/speech', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text }), signal,
        })
        if (!response.ok) throw new Error()
        blob = await response.blob()
        if (signal.aborted) return
        if (!blob.size) throw new Error()
        if (this.cache.size >= 32) this.cache.delete(this.cache.keys().next().value!)
      }
      this.cache.set(text, blob)
      url = URL.createObjectURL(blob)
      audio.src = url
      await new Promise<void>((resolve, reject) => {
        audio.onended = () => resolve()
        audio.onerror = () => reject(new Error())
        signal.addEventListener('abort', () => resolve(), { once: true })
        audio.play().catch(reject)
      })
    } catch (error) {
      if (signal.aborted) return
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
