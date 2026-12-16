import { useSyncExternalStore } from 'react'
import { measureWork, recordSampleCache, recordStreamTraffic, startTiming } from './performance-sample.ts'

const storageKey = 'ashboard:diagnostics:v1'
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

function readLifetime(): Counts | undefined {
  try {
    const saved = localStorage.getItem(storageKey)
    if (!saved) return
    const value = JSON.parse(saved)
    if (value?.requests && value.streamEvents && typeof value.announcements === 'number'
      && Object.keys(emptyCounts().caches).every(key => value.caches?.[key])) return value
  } catch {
    // Storage may be unavailable or contain an incomplete entry.
  }
}

function createStore() {
  return {
    listeners: new Set<() => void>(),
    notificationQueued: false,
    snapshot: {
      page: emptyCounts(),
      lifetime: readLifetime() ?? emptyCounts(),
      bytes: {} as Partial<Record<CacheKind, number>>,
    },
  }
}

// A player preserved by Fast Refresh can still call writers from the previous module.
const hotData = import.meta.hot?.data
const store = (hotData?.diagnostics as ReturnType<typeof createStore> | undefined) ?? createStore()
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

function saveCounts(page: Counts, lifetime: Counts) {
  try {
    measureWork('运行统计写入', () => localStorage.setItem(storageKey, JSON.stringify(lifetime)))
  } catch {
    // Keep counting in memory when storage is disabled or full.
  }
  publish({ ...store.snapshot, page, lifetime })
}

function record(update: (counts: Counts) => Counts) {
  const { page, lifetime } = store.snapshot
  // Another tab may have reset the counters before its storage event reaches us.
  saveCounts(update(page), update(readLifetime() ?? lifetime))
}

function syncLifetime(event: StorageEvent) {
  if (event.key === storageKey || event.key === null) {
    publish({ ...store.snapshot, lifetime: readLifetime() ?? emptyCounts() })
  }
}

if (typeof window !== 'undefined') {
  window.addEventListener('storage', syncLifetime)
  import.meta.hot?.dispose(() => window.removeEventListener('storage', syncLifetime))
}

export function resetLifetime() {
  saveCounts(store.snapshot.page, emptyCounts())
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
    .replace(/\/[^/]+(?=\/candles$)/, '/{symbol}')
    .replace(/^\/api\/intraday\/[^/]+$/, '/api/intraday/{symbol}')
    .replace(/^(\/api\/alert-preview\/\{trade_date\}\/)[^/]+$/, '$1{symbol}')
  const route = screenRoute(method + ' ' + path)
  increment('requests', route)
  return route
}

export function fetchApi(url: string, options?: RequestInit) {
  const route = recordRequest(options?.method ?? 'GET', url)
  const finish = startTiming('requests', route)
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
