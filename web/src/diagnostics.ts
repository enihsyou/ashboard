import { useSyncExternalStore } from 'react'
import { createStore, isObject } from './storage.ts'
import { measureWork, recordSampleCache, recordStreamTraffic, startTiming } from './performance-sample.ts'

const storageKey = 'ashboard:diagnostics'
export const lifetimeFlushMs = 2000
const encoder = new TextEncoder()
const emptyCache = { lookups: 0, hits: 0 }

function emptyCounts() {
  return {
    requests: {} as Record<string, number>,
    streamEvents: {} as Record<string, number>,
    caches: {
      snapshot: emptyCache,
      previousTurnover: emptyCache,
      stockCatalog: emptyCache,
      reviewDays: emptyCache,
      speech: emptyCache,
      pendingCharts: emptyCache,
    },
    announcements: 0,
  }
}

type Counts = ReturnType<typeof emptyCounts>
type CacheKind = keyof Counts['caches']

function counters(value: unknown) {
  return isObject(value) && Object.values(value).every(Number.isSafeInteger)
}

const cacheKeys = Object.keys(emptyCounts().caches)
const lifetimeStore = createStore<Counts>({
  key: storageKey, version: 1, fallback: emptyCounts(),
  validate(value): value is Counts {
    if (!isObject(value) || !counters(value.requests) || !counters(value.streamEvents) ||
        !Number.isSafeInteger(value.announcements)) return false
    const caches = value.caches
    return isObject(caches) && Object.keys(caches).length === cacheKeys.length && cacheKeys.every(key => {
      const cache = caches[key]
      return isObject(cache) && Number.isSafeInteger(cache.lookups) && Number.isSafeInteger(cache.hits)
    })
  },
})

function mergeRecord(base: Record<string, number>, delta: Record<string, number>) {
  const keys = Object.keys(delta)
  if (!keys.length) return base
  const next = { ...base }
  for (const key of keys) next[key] = (next[key] ?? 0) + delta[key]!
  return next
}

function mergeCounts(base: Counts, delta: Counts): Counts {
  const caches = { ...base.caches }
  for (const kind of Object.keys(caches) as CacheKind[]) {
    const add = delta.caches[kind]
    if (add.lookups || add.hits) {
      caches[kind] = {
        lookups: caches[kind].lookups + add.lookups,
        hits: caches[kind].hits + add.hits,
      }
    }
  }
  return {
    requests: mergeRecord(base.requests, delta.requests),
    streamEvents: mergeRecord(base.streamEvents, delta.streamEvents),
    caches,
    announcements: base.announcements + delta.announcements,
  }
}

function initialDiagnostics() {
  return {
    listeners: new Set<() => void>(),
    notificationQueued: false,
    pending: emptyCounts(),
    dirty: false,
    flushTimer: undefined as ReturnType<typeof setTimeout> | undefined,
    snapshot: {
      page: emptyCounts(),
      lifetime: lifetimeStore.read(),
      bytes: {} as Partial<Record<CacheKind, number>>,
    },
  }
}

// A player preserved by Fast Refresh can still call writers from the previous module.
const hotData = import.meta.hot?.data
const store = (hotData?.diagnostics as ReturnType<typeof initialDiagnostics> | undefined) ?? initialDiagnostics()
if (hotData) hotData.diagnostics = store

export function getDiagnostics() {
  return store.snapshot
}

function subscribe(listener: () => void) {
  store.listeners.add(listener)
  return () => { store.listeners.delete(listener) }
}

export function useDiagnostics() {
  return useSyncExternalStore(subscribe, getDiagnostics)
}

function publish(next: typeof store.snapshot) {
  store.snapshot = next
  if (store.notificationQueued || !store.listeners.size) return
  // Cache reads may happen during state initialization. Notify after rendering.
  store.notificationQueued = true
  queueMicrotask(() => {
    store.notificationQueued = false
    for (const listener of store.listeners) listener()
  })
}

function unrefTimer(timer: unknown) {
  if (typeof timer === 'object' && timer !== null && 'unref' in timer && typeof timer.unref === 'function') {
    timer.unref()
  }
}

function clearFlushTimer() {
  if (store.flushTimer === undefined) return
  clearTimeout(store.flushTimer)
  store.flushTimer = undefined
}

function writeLifetime(lifetime: Counts) {
  return measureWork('运行统计写入', () => lifetimeStore.write(lifetime))
}

export function flushLifetime() {
  clearFlushTimer()
  if (!store.dirty) return
  const saved = lifetimeStore.load()
  if (!saved) return
  const lifetime = mergeCounts(saved.data, store.pending)
  if (!writeLifetime(lifetime)) return
  store.pending = emptyCounts()
  store.dirty = false
  publish({ ...store.snapshot, lifetime })
}

function scheduleFlush() {
  if (store.flushTimer !== undefined) return
  const timer = setTimeout(flushLifetime, lifetimeFlushMs)
  unrefTimer(timer)
  store.flushTimer = timer
}

function record(update: (counts: Counts) => Counts) {
  const { page, lifetime } = store.snapshot
  store.pending = update(store.pending)
  store.dirty = true
  publish({ ...store.snapshot, page: update(page), lifetime: update(lifetime) })
  scheduleFlush()
}

function syncLifetime(event: StorageEvent) {
  if (event.key !== storageKey && event.key !== null) return
  const saved = lifetimeStore.load()
  if (!saved) return
  const lifetime = store.dirty ? mergeCounts(saved.data, store.pending) : saved.data
  publish({ ...store.snapshot, lifetime })
}

function flushOnHide() {
  if (document.visibilityState === 'hidden' || document.hidden) flushLifetime()
}

if (typeof window !== 'undefined') {
  window.addEventListener('storage', syncLifetime)
  window.addEventListener('pagehide', flushLifetime)
}
if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', flushOnHide)
}
import.meta.hot?.dispose(() => {
  flushLifetime()
  if (typeof window !== 'undefined') {
    window.removeEventListener('storage', syncLifetime)
    window.removeEventListener('pagehide', flushLifetime)
  }
  if (typeof document !== 'undefined') {
    document.removeEventListener('visibilitychange', flushOnHide)
  }
})

export function resetLifetime() {
  clearFlushTimer()
  store.pending = emptyCounts()
  store.dirty = false
  const empty = emptyCounts()
  writeLifetime(empty)
  publish({ ...store.snapshot, lifetime: empty })
}

export function recordCacheLookup(kind: CacheKind, hit: boolean) {
  recordSampleCache(kind, hit)
  record(counts => {
    const cache = counts.caches[kind]
    const next = { lookups: cache.lookups + 1, hits: cache.hits + Number(hit) }
    return { ...counts, caches: { ...counts.caches, [kind]: next } }
  })
}

export function setCacheBytes(kind: CacheKind, bytes: number) {
  const { snapshot } = store
  if (snapshot.bytes[kind] === bytes) return
  publish({ ...snapshot, bytes: { ...snapshot.bytes, [kind]: bytes } })
}

export function payloadBytes(value: string) {
  return encoder.encode(value).byteLength
}

export function recordAnnouncement() {
  record(counts => ({ ...counts, announcements: counts.announcements + 1 }))
}

function increment(group: 'requests' | 'streamEvents', key: string) {
  record(counts => ({
    ...counts,
    [group]: { ...counts[group], [key]: (counts[group][key] ?? 0) + 1 },
  }))
}

export function screenRoute(route: string) {
  return route.replace(/^(POST \/api\/config\/screens\/)[^/]+\/(request|pair|send)$/, '$1{key}/$2')
}

function recordRequest(method: string, url: string) {
  const path = url.split('?')[0]!
    .replace(/\/\d{4}-\d{2}-\d{2}(?=\/|$)/, '/{trade_date}')
    .replace(/^\/api\/candles\/[^/]+$/, '/api/candles/{symbol}')
  const route = screenRoute(method + ' ' + path)
  increment('requests', route)
  return route
}

export function fetchApi(url: string, options?: RequestInit, detail?: string) {
  const route = recordRequest(options?.method ?? 'GET', url)
  const finish = startTiming('requests', route, detail)
  const response = fetch(url, options)
  if (!finish) return response
  return response.then(value => {
    finish(value.ok ? 'ok' : 'failed')
    return value
  }, error => {
    finish(options?.signal?.aborted || error?.name === 'AbortError' ? 'aborted' : 'failed')
    throw error
  })
}

export function openApiStream(url: string, ...eventTypes: string[]) {
  const route = recordRequest('GET', url)
  const stream = new EventSource(url)
  for (const type of eventTypes) {
    const event = `${route} · ${type}`
    stream.addEventListener(type, message => {
      increment('streamEvents', event)
      recordStreamTraffic(event, (message as MessageEvent<string>).data ?? '')
    })
  }
  let reconnecting = false
  stream.addEventListener('error', () => {
    reconnecting = true
    recordStreamTraffic(route)
  })
  stream.addEventListener('open', () => {
    // Native EventSource only exposes the reconnect once it opens successfully.
    if (reconnecting) recordRequest('GET', url)
    reconnecting = false
  })
  return stream
}
