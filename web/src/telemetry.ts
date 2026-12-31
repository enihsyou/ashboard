import { endpointLabels, streamEventLabels } from './diagnostic-labels.js'
import { profilePeriods } from './charts/profile-data.ts'
import { transport } from './api-transport.ts'
import { clockSample, marketClock } from './market/market-time.ts'
import { createStore, isObject } from './storage.ts'

const cacheLabels = {
  snapshot: '行情快照',
  previousTurnover: '上日成交额',
  securityCatalog: '证券名录',
  speech: '语音音频',
  pendingCharts: '个股分时复用',
}
type Cache = keyof typeof cacheLabels
type Counters = Record<string, number>
const key = 'ashboard:diagnostics'
const flushInterval = 2000
const inBrowser = typeof window !== 'undefined' && typeof document !== 'undefined'
const storage = createStore<Counters>({
  key,
  scope: 'runtime',
  version: 2,
  fallback: {},
  validate: (data): data is Counters =>
    isObject(data) && Object.values(data).every(value => typeof value === 'number' && Number.isFinite(value) && value >= 0),
})
const encoder = new TextEncoder()
const bytes: Partial<Record<Cache, number>> = {}
let saved: Counters | undefined
let pending: Counters = {}
let timer: ReturnType<typeof setTimeout> | undefined

// The hot path only mutates the local delta. Read other tabs' totals just before committing it.
function add(name: string, amount = 1) {
  pending[name] = (pending[name] ?? 0) + amount
  if (timer === undefined && inBrowser) timer = setTimeout(flushTelemetry, flushInterval)
}

function totals(base: Counters) {
  const result = { ...base }
  for (const [name, value] of Object.entries(pending)) {
    const previous = result[name] ?? 0
    result[name] = name === 'maxFrameMs' ? Math.max(previous, value) : previous + value
  }
  return result
}

/** 将本页增量与存储中的最新统计合并，写入失败时保留增量供下次重试。 */
export function flushTelemetry() {
  clearTimeout(timer)
  timer = undefined
  if (!Object.keys(pending).length) return
  const current = storage.load()
  if (!current) return
  const merged = totals(current.data)
  if (!storage.write(merged)) return
  saved = merged
  pending = {}
}

export function resetTelemetry() {
  clearTimeout(timer)
  timer = undefined
  pending = {}
  saved = {}
  storage.write(saved)
}

if (inBrowser) {
  saved = storage.read()
  const events = new AbortController()
  const { signal } = events
  window.addEventListener('pagehide', flushTelemetry, { signal })
  window.addEventListener(
    'storage',
    event => {
      if (event.key === storage.key || event.key === null) saved = storage.read()
    },
    { signal },
  )
  document.addEventListener(
    'visibilitychange',
    () => {
      if (document.hidden || document.visibilityState === 'hidden') flushTelemetry()
    },
    { signal },
  )
  import.meta.hot?.dispose(() => {
    events.abort()
    flushTelemetry()
  })
}

export function recordCacheLookup(kind: Cache, hit: boolean) {
  add(kind)
  if (hit) add(kind + '.hits')
}

export function setCacheBytes(kind: Cache, size: number) {
  bytes[kind] = size
}
export function payloadBytes(text: string) {
  return encoder.encode(text).byteLength
}
export function recordAnnouncement() {
  add('announcements')
}
export function recordAlertCount(count: number) {
  add('alerts', count)
}

export function recordPipFrame(ms: number) {
  add('frames')
  add('frameMs', ms)
  pending.maxFrameMs = Math.max(pending.maxFrameMs ?? 0, ms)
}

function routeOf(method: string, url: string) {
  const path = url
    .split('?')[0]!
    .replace(/\/\d{4}-\d{2}-\d{2}(?=\/|$)/, '/{trade_date}')
    .replace(/^(\/api\/(?:candles|price-profile))\/[^/]+$/, '$1/{symbol}')
    .replace(/^(\/api\/config\/screens\/)[^/]+\//, '$1{key}/')
    .replace(/^(\/api\/analysis\/tasks\/)[^/]+/, '$1{task_id}')
    .replace(/^(\/api\/analysis\/analysts\/)[^/]+/, '$1{analyst_id}')
  return method + ' ' + path
}

/** 记录接口请求并返回原始响应，调用方检查 HTTP 状态。常规 JSON 请求用 fetchJson。 */
export async function fetchApi(url: string, options?: RequestInit) {
  const route = routeOf(options?.method ?? 'GET', url)
  const start = performance.now()
  try {
    const response = await transport.fetch(url, options)
    if (!response.ok) add(route + '.failed')
    return response
  } catch (error) {
    if (!options?.signal?.aborted && !(error instanceof DOMException && error.name === 'AbortError')) add(route + '.failed')
    throw error
  } finally {
    add(route)
    add(route + '.ms', performance.now() - start)
  }
}

export function recordResponseBody(url: string, size: number, readMs: number, processMs: number) {
  const route = routeOf('GET', url)
  add(route + '.bodies')
  add(route + '.bytes', size)
  add(route + '.readMs', readMs)
  add(route + '.processMs', processMs)
}

export function recordProfileDraw(period: number, drawMs: number, totalMs: number) {
  const name = 'profile.' + period
  add(name)
  add(name + '.drawMs', drawMs)
  add(name + '.totalMs', totalMs)
}

/** 创建带重连统计的事件流，按传入的事件名计数。调用方负责关闭连接。 */
export function openApiStream(url: string, ...eventTypes: string[]) {
  const route = routeOf('GET', url)
  add(route)
  const stream = transport.stream(url)
  for (const type of eventTypes) {
    const name = route + ' · ' + type
    stream.addEventListener(type, () => add(name))
  }
  let reconnecting = false
  stream.addEventListener('error', () => {
    reconnecting = true
  })
  stream.addEventListener('open', () => {
    if (reconnecting) add(route)
    reconnecting = false
  })
  return stream
}

function sizeLabel(size?: number) {
  if (size == null) return '—'
  if (size < 1024) return size + ' B'
  if (size < 1024 ** 2) return (size / 1024).toFixed(1) + ' KiB'
  return (size / 1024 ** 2).toFixed(1) + ' MiB'
}

export type Telemetry = ReturnType<typeof getTelemetry>

export function getTelemetry() {
  const data = totals((saved ??= storage.read()))
  const requests = Object.entries(endpointLabels).flatMap(([route, label]) => {
    const count = data[route]
    if (!count) return []
    const ms = data[route + '.ms']
    return [[label, count, data[route + '.failed'] ?? 0, ms == null ? '—' : (ms / count).toFixed(1)]]
  })
  const bodies = Object.entries(endpointLabels).flatMap(([route, label]) => {
    const count = data[route + '.bodies']
    if (!count) return []
    const read = (data[route + '.readMs']! / count).toFixed(1)
    const process = (data[route + '.processMs']! / count).toFixed(1)
    const size = sizeLabel(Math.round(data[route + '.bytes']! / count))
    return [[label, count, read, process, size]]
  })
  const profiles = profilePeriods.flatMap(period => {
    const name = 'profile.' + period
    const count = data[name]
    if (!count) return []
    const draw = (data[name + '.drawMs']! / count).toFixed(1)
    const total = (data[name + '.totalMs']! / count).toFixed(1)
    return [[period + ' 日', count, draw, total]]
  })
  const streams = Object.entries(streamEventLabels).flatMap(([name, label]) => (data[name] ? [[label, data[name]]] : []))
  const caches = (Object.keys(cacheLabels) as Cache[]).flatMap(kind => {
    const lookups = data[kind] ?? 0
    if (!lookups && !bytes[kind]) return []
    return [[cacheLabels[kind], data[kind + '.hits'] ?? 0, lookups, sizeLabel(bytes[kind])]]
  })
  const clock = clockSample()
  const summary = [`报警 ${data.alerts ?? 0} 条 · 播报 ${data.announcements ?? 0} 次`]
  if (data.frames)
    summary.push(
      `画中画 ${data.frames} 帧 · 平均 ${((data.frameMs ?? 0) / data.frames).toFixed(2)} ms · 最长 ${(data.maxFrameMs ?? 0).toFixed(2)} ms`,
    )
  if (marketClock) {
    let status = marketClock.running ? '运行中' : '已暂停'
    if (marketClock.seeking) status = '快进中'
    const time = new Date(marketClock.now).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false })
    summary.push(`模拟市场 · ${time} · ${status} · ${marketClock.speed}×`)
  } else if (clock) summary.push(`设备时钟偏差 ${clock.deviceOffset} ms`)
  return {
    summary,
    tables: [
      { columns: ['接口', '次数', '失败', '请求均值 ms'], rows: requests, detail: '从发起请求到收到响应头或请求中止、失败' },
      {
        columns: ['响应体均值', '样本', '读取 ms', '处理 ms', '解压后'],
        rows: bodies,
        detail: '仅统计处理成功的 JSON。读取包括解压，处理包括解码、解析和分价数据整理。',
      },
      {
        columns: ['分价图均值', '次数', '绘图 ms', '全程 ms'],
        rows: profiles,
        detail: '按请求天数统计。绘图从数据就绪开始，全程从发起请求开始，均计到热力图首次挂载。',
      },
      { columns: ['推送', '条数'], rows: streams },
      { columns: ['缓存', '命中', '读取', '当前占用'], rows: caches },
    ].filter(table => table.rows.length),
  }
}

export function diagnosticReport() {
  const { summary, tables } = getTelemetry()
  return [
    'ashboard 诊断报告 · ' + new Date().toISOString(),
    ...summary,
    ...tables.flatMap(({ columns, rows }) => ['', columns.join(' · '), ...rows.map(row => row.join(' · '))]),
  ].join('\n')
}
