import { useSyncExternalStore } from 'react'

const emptyCache = { lookups: 0, hits: 0, bytes: 0 }
const encoder = new TextEncoder()

function createStore() {
  return {
    listeners: new Set<() => void>(),
    notificationQueued: false,
    snapshot: {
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
    },
  }
}

// A player preserved by Fast Refresh can still call writers from the previous module.
const hotData = import.meta.hot?.data
const store = (hotData?.diagnostics as ReturnType<typeof createStore> | undefined) ?? createStore()
store.snapshot.streamEvents ??= {}
if (hotData) hotData.diagnostics = store

type Snapshot = typeof store.snapshot
type CacheKind = keyof Snapshot['caches']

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

function publish(next: Snapshot) {
  store.snapshot = next
  if (store.notificationQueued || !store.listeners.size) return
  // Cache reads may happen during state initialization. Notify after rendering.
  store.notificationQueued = true
  queueMicrotask(() => {
    store.notificationQueued = false
    for (const listener of store.listeners) listener()
  })
}

export function resetDiagnostics() {
  const { snapshot } = store
  const requests = Object.fromEntries(Object.keys(snapshot.requests).map(route => [route, 0]))
  const caches = { ...snapshot.caches }
  for (const kind of Object.keys(caches) as CacheKind[]) {
    caches[kind] = { ...emptyCache, bytes: caches[kind].bytes }
  }
  publish({ requests, streamEvents: {}, caches, announcements: 0 })
}

export function recordCacheLookup(kind: CacheKind, hit: boolean) {
  const { snapshot } = store
  const cache = snapshot.caches[kind]
  publish({
    ...snapshot,
    caches: { ...snapshot.caches, [kind]: { ...cache, lookups: cache.lookups + 1, hits: cache.hits + Number(hit) } },
  })
}

export function setCacheBytes(kind: CacheKind, bytes: number) {
  const { snapshot } = store
  const cache = snapshot.caches[kind]
  if (cache.bytes === bytes) return
  publish({ ...snapshot, caches: { ...snapshot.caches, [kind]: { ...cache, bytes } } })
}

export function payloadBytes(value: string) {
  return encoder.encode(value).byteLength
}

export function recordAnnouncement() {
  const { snapshot } = store
  publish({ ...snapshot, announcements: snapshot.announcements + 1 })
}

function recordRequest(method: string, url: string) {
  const { snapshot } = store
  const path = url.split('?')[0]!
    .replace(/\/\d{4}-\d{2}-\d{2}(?=\/|$)/, '/{trade_date}')
    .replace(/\/[^/]+(?=\/candles$)/, '/{symbol}')
    .replace(/^\/api\/intraday\/[^/]+$/, '/api/intraday/{symbol}')
    .replace(/^(\/api\/alert-preview\/\{trade_date\}\/)[^/]+$/, '$1{symbol}')
  const route = method + ' ' + path
  const count = snapshot.requests[route] ?? 0
  publish({ ...snapshot, requests: { ...snapshot.requests, [route]: count + 1 } })
  return route
}

export function fetchApi(url: string, options?: RequestInit) {
  recordRequest(options?.method ?? 'GET', url)
  return fetch(url, options)
}

export function openApiStream(url: string, ...eventTypes: string[]) {
  const route = recordRequest('GET', url)
  const stream = new EventSource(url)
  for (const type of eventTypes) {
    const event = `${route} · ${type}`
    stream.addEventListener(type, () => {
      const { snapshot } = store
      const count = snapshot.streamEvents[event] ?? 0
      publish({ ...snapshot, streamEvents: { ...snapshot.streamEvents, [event]: count + 1 } })
    })
  }
  let reconnecting = false
  stream.addEventListener('error', () => { reconnecting = true })
  stream.addEventListener('open', () => {
    // Native EventSource only exposes the reconnect once it opens successfully.
    if (reconnecting) recordRequest('GET', url)
    reconnecting = false
  })
  return stream
}
