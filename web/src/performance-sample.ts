import type { PageActivity } from './page-activity.ts'

type Timing = { count: number; totalMs: number; maxMs: number }
type RequestTiming = Timing & { failed: number; aborted: number }
type StreamTraffic = { messages: number; bytes: number; errors: number }

function emptyPipDrawing() {
  return {
    fullFrames: 0, rows: 0, numberStrips: 0, pixels: 0,
    pathBuilds: 0, pathReuses: 0, tailUpdates: 0,
  }
}

export function pipDrawingSummary(stats: ReturnType<typeof emptyPipDrawing>) {
  if (!stats.pixels) return
  return `整帧 ${stats.fullFrames} 次 · 单行 ${stats.rows} 次 · 数字区 ${stats.numberStrips} 次`
}

export function pipDrawingStats() {
  return sample?.end == null ? sample?.pipDrawing : undefined
}

type Sample = {
  start: number
  end?: number
  activity: (PageActivity & { event: string; atMs: number })[]
  pipMs: number
  unfocusedMs: number
  suspendedMs: number
  suspendedRequests: Record<string, number>
  suspendedMessages: Record<string, number>
  hiddenMs: number
  requests: Map<string, RequestTiming>
  intradayRequests: Map<string, RequestTiming>
  streams: Map<string, StreamTraffic>
  work: Map<string, Timing>
  caches: Map<string, { reads: number; hits: number }>
  pipDrawing: ReturnType<typeof emptyPipDrawing>
  pipFrames: Record<'slide' | 'priceAnimation' | 'other', Timing & { pixels: number; activeMs: number }>
  canvas?: { width: number; height: number }
  resources: { count: number; transferBytes: number; bodyBytes: number }
  slowEntry?: string
  slow: Timing
  observer?: PerformanceObserver
}

export function performanceSummary(sample: Sample, end = sample.end ?? performance.now()) {
  const seconds = (end - sample.start) / 1000
  if (seconds <= 0 || !sample.work.size) return []
  const total = [...sample.work.values()].reduce((sum, row) => sum + row.totalMs, 0)
  const lines = [`已测处理耗时 ${(total / seconds).toFixed(2)} ms/秒 · 越低越好`]
  const pip = sample.work.get('画中画 Canvas')
  if (pip && sample.pipMs > 0) lines.push(`画中画绘制 ${(pip.totalMs / pip.count).toFixed(3)} ms/帧 · ${(pip.count * 1000 / sample.pipMs).toFixed(1)} 次重绘/秒`)
  for (const [label, row] of [['翻页', sample.pipFrames.slide], ['价格动画', sample.pipFrames.priceAnimation]] as const) {
    if (!row.activeMs) continue
    lines.push(`${label} ${(row.activeMs / 1000).toFixed(2)} 秒 · ${(row.count * 1000 / row.activeMs).toFixed(1)} 次/秒 · ${row.totalMs.toFixed(1)} ms · ${(row.pixels / 10000).toFixed(1)} 万像素`)
  }
  return lines
}

const emptyTiming = (): Timing => ({ count: 0, totalMs: 0, maxMs: 0 })
const encoder = new TextEncoder()
let sample: Sample | undefined

function addTiming(timing: Timing, ms: number) {
  timing.count++
  timing.totalMs += ms
  timing.maxMs = Math.max(timing.maxMs, ms)
}

// Only consecutive animation frames count. Exclude the static flash hold and idle time.
let animation: { key: 'slide' | 'priceAnimation'; start: number } | undefined

function finishAnimation(target: Sample, now: number) {
  if (animation) target.pipFrames[animation.key].activeMs += now - animation.start
  animation = undefined
}

export function beginPipSlide(now: number) {
  if (!sample || sample.end != null) return
  finishAnimation(sample, now)
  animation = { key: 'slide', start: now }
}

let page: PageActivity | undefined

function accountActivity(target: Sample, now: number) {
  const last = target.activity.at(-1)
  if (!last) return
  const elapsed = now - target.start - last.atMs
  if (last.hidden) target.hiddenMs += elapsed
  if (!last.focused) target.unfocusedMs += elapsed
  if (last.pip) target.pipMs += elapsed
  if (last.suspended) target.suspendedMs += elapsed
}

export function recordPageActivity(state: PageActivity, event: string) {
  page = state
  if (!sample || sample.end != null) return
  const now = performance.now()
  accountActivity(sample, now)
  if (!state.pip) finishAnimation(sample, now)
  sample.activity.push({ ...state, event, atMs: now - sample.start })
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
  animation = undefined
  const frame = () => ({ ...emptyTiming(), pixels: 0, activeMs: 0 })
  const target: Sample = {
    start, hiddenMs: 0, pipMs: 0, unfocusedMs: 0, suspendedMs: 0,
    activity: page ? [{ ...page, event: 'start', atMs: 0 }] : [],
    suspendedRequests: {}, suspendedMessages: {},
    requests: new Map(), intradayRequests: new Map(), streams: new Map(), work: new Map(), caches: new Map(),
    pipDrawing: emptyPipDrawing(),
    pipFrames: { slide: frame(), priceAnimation: frame(), other: frame() },
    resources: { count: 0, transferBytes: 0, bodyBytes: 0 }, slow: emptyTiming(),
  }
  sample = target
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
  accountActivity(target, target.end)
  finishAnimation(target, target.end)
  if (target.observer) {
    collectBrowserEntries(target, target.observer.takeRecords())
    target.observer.disconnect()
    target.observer = undefined
  }
}

export function getPerformanceSample() {
  if (!sample) return
  const result = { ...sample }
  if (result.end == null) {
    const now = performance.now()
    accountActivity(result, now)
    if (animation) {
      const row = result.pipFrames[animation.key]
      result.pipFrames = { ...result.pipFrames, [animation.key]: { ...row, activeMs: row.activeMs + now - animation.start } }
    }
  }
  return result
}

export function startTiming(group: 'requests' | 'work', key: string, detail?: string) {
  const target = sample
  if (!target || target.end != null) return
  const start = performance.now()
  const pixels = target.pipDrawing.pixels
  if (group === 'requests' && page?.suspended) {
    target.suspendedRequests[key] = (target.suspendedRequests[key] ?? 0) + 1
  }
  return (outcome: 'ok' | 'failed' | 'aborted' = 'ok', canvas?: HTMLCanvasElement,
    frame: keyof Sample['pipFrames'] = 'other', ended = false) => {
    const elapsed = performance.now() - start
    // An in-flight request can finish after the sample stops or a new one starts.
    if (target.end != null) return
    if (group === 'requests') {
      function record(rows: Map<string, RequestTiming>, name: string) {
        const timing = rows.get(name) ?? { ...emptyTiming(), failed: 0, aborted: 0 }
        addTiming(timing, elapsed)
        if (outcome !== 'ok') timing[outcome]++
        rows.set(name, timing)
      }
      record(target.requests, key)
      if (detail) record(target.intradayRequests, detail)
    } else {
      const timing = target.work.get(key) ?? emptyTiming()
      addTiming(timing, elapsed)
      target.work.set(key, timing)
      if (canvas) {
        target.canvas = { width: canvas.width, height: canvas.height }
        finishAnimation(target, start)
        const row = target.pipFrames[frame]
        addTiming(row, elapsed)
        row.pixels += target.pipDrawing.pixels - pixels
        if (frame !== 'other' && !ended) animation = { key: frame, start }
      }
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
    if (page?.suspended) sample.suspendedMessages[route] = (sample.suspendedMessages[route] ?? 0) + 1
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
