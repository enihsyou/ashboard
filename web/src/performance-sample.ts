type Timing = { count: number; totalMs: number; maxMs: number }
type RequestTiming = Timing & { failed: number; aborted: number }
type StreamTraffic = { messages: number; bytes: number; errors: number }

type Sample = {
  start: number
  end?: number
  hiddenSince?: number
  hiddenMs: number
  requests: Map<string, RequestTiming>
  streams: Map<string, StreamTraffic>
  work: Map<string, Timing>
  caches: Map<string, { reads: number; hits: number }>
  canvas?: { width: number; height: number }
  resources: { count: number; transferBytes: number; bodyBytes: number }
  slowEntry?: string
  slow: Timing
  observer?: PerformanceObserver
}

const emptyTiming = (): Timing => ({ count: 0, totalMs: 0, maxMs: 0 })
const encoder = new TextEncoder()
let sample: Sample | undefined

function addTiming(timing: Timing, ms: number) {
  timing.count++
  timing.totalMs += ms
  timing.maxMs = Math.max(timing.maxMs, ms)
}

function visibilityChanged() {
  if (!sample || sample.end != null) return
  const now = performance.now()
  if (sample.hiddenSince != null) sample.hiddenMs += now - sample.hiddenSince
  sample.hiddenSince = document.hidden ? now : undefined
}

function collectBrowserEntries(target: Sample, entries: PerformanceEntry[]) {
  for (const entry of entries) {
    if (entry.startTime < target.start) continue
    if (entry.entryType === 'resource') {
      const resource = entry as PerformanceResourceTiming
      target.resources.count++
      target.resources.transferBytes += resource.transferSize
      target.resources.bodyBytes += resource.decodedBodySize
    } else {
      addTiming(target.slow, entry.duration)
    }
  }
}

export function startPerformanceSample() {
  if (sample && sample.end == null) return
  const start = performance.now()
  const target: Sample = {
    start, hiddenMs: 0, requests: new Map(), streams: new Map(), work: new Map(), caches: new Map(),
    resources: { count: 0, transferBytes: 0, bodyBytes: 0 }, slow: emptyTiming(),
  }
  sample = target
  if (typeof document !== 'undefined') {
    if (document.hidden) target.hiddenSince = start
    document.addEventListener('visibilitychange', visibilityChanged)
  }
  if (typeof PerformanceObserver !== 'undefined') {
    const types = PerformanceObserver.supportedEntryTypes
    target.slowEntry = ['long-animation-frame', 'longtask'].find(type => types.includes(type))
    target.observer = new PerformanceObserver(list => collectBrowserEntries(target, list.getEntries()))
    target.observer.observe({ entryTypes: target.slowEntry ? ['resource', target.slowEntry] : ['resource'] })
  }
}

export function stopPerformanceSample() {
  const target = sample
  if (!target || target.end != null) return
  target.end = performance.now()
  if (target.hiddenSince != null) target.hiddenMs += target.end - target.hiddenSince
  if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', visibilityChanged)
  if (target.observer) {
    collectBrowserEntries(target, target.observer.takeRecords())
    target.observer.disconnect()
    target.observer = undefined
  }
}

export function getPerformanceSample() {
  return sample && { ...sample }
}

export function startTiming(group: 'requests' | 'work', key: string) {
  const target = sample
  if (!target || target.end != null) return
  const start = performance.now()
  return (outcome: 'ok' | 'failed' | 'aborted' = 'ok', canvas?: HTMLCanvasElement) => {
    const elapsed = performance.now() - start
    // An in-flight request can finish after the sample stops or a new one starts.
    if (target.end != null) return
    if (group === 'requests') {
      const timing = target.requests.get(key) ?? { ...emptyTiming(), failed: 0, aborted: 0 }
      addTiming(timing, elapsed)
      if (outcome !== 'ok') timing[outcome]++
      target.requests.set(key, timing)
    } else {
      const timing = target.work.get(key) ?? emptyTiming()
      addTiming(timing, elapsed)
      target.work.set(key, timing)
      if (canvas) target.canvas = { width: canvas.width, height: canvas.height }
    }
  }
}

export function measureWork<T>(label: string, work: () => T): T {
  const finish = startTiming('work', label)
  try {
    return work()
  } finally {
    finish?.()
  }
}

export function recordStreamTraffic(route: string, data?: string) {
  if (!sample || sample.end != null) return
  const traffic = sample.streams.get(route) ?? { messages: 0, bytes: 0, errors: 0 }
  if (data == null) traffic.errors++
  else {
    traffic.messages++
    traffic.bytes += encoder.encode(data).byteLength
  }
  sample.streams.set(route, traffic)
}

export function recordSampleCache(kind: string, hit: boolean) {
  if (!sample || sample.end != null) return
  const cache = sample.caches.get(kind) ?? { reads: 0, hits: 0 }
  cache.reads++
  if (hit) cache.hits++
  sample.caches.set(kind, cache)
}
