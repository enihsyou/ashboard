import { endpointLabels as endpointsByRoute, streamEventLabels as eventsByRoute } from '../diagnostic-labels.js'
import { diagnosticReport } from '../diagnostic-report'
import { clockSample } from '../market-time'
import { formatMarketTime } from '../presentation'
import { useEffect, useRef, useState } from 'react'
import { ConfirmButton } from '../ConfirmButton'
import { resetLifetime, screenRoute, useDiagnostics } from '../diagnostics'
import { getPerformanceSample, performanceSummary, pipDrawingSummary, startPerformanceSample, stopPerformanceSample } from '../performance-sample'

const endpointLabels: Readonly<Record<string, string>> = endpointsByRoute
const streamEventLabels: Readonly<Record<string, string>> = eventsByRoute

const paths = {
  clock: 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0ZM12 6v6l4 2',
  request: 'm8 6-6 6 6 6m8-12 6 6-6 6m-2-15-4 18',
  cache: 'm12 3 9 5-9 5-9-5 9-5Zm-9 9 9 5 9-5M3 16l9 5 9-5',
  space: 'M4 13h16M4 13l2-8h12l2 8v6H4v-6Zm3 3h.01m3 0h.01',
  speech: 'M3 9v6h4l5 4V5L7 9H3Zm13 0a4 4 0 0 1 0 6m3-9a8 8 0 0 1 0 12',
  reset: 'M4 11a8 8 0 1 1 2 6M4 5v6h6',
}

const cacheLabels: Readonly<Record<string, string>> = {
  snapshot: '行情快照',
  previousTurnover: '上日成交额',
  stockCatalog: '股票目录',
  reviewDays: '复盘日 K',
  speech: '语音音频',
  pendingCharts: '个股分时复用',
}

function Icon({ name }: { name: keyof typeof paths }) {
  return <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d={paths[name]} />
  </svg>
}

function hitRate(hits: number, lookups: number) {
  return lookups ? `${Number((hits / lookups * 100).toFixed(1))}%` : '—'
}

function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KiB`
  return `${(bytes / 1024 ** 2).toFixed(1)} MiB`
}

type CountRow = { key: string; label: string; count: number }

function countRows(labels: Record<string, string>, counts: Record<string, number>): CountRow[] {
  const totals = new Map(Object.keys(labels).map(key => [key, 0]))
  for (const [route, count] of Object.entries(counts)) {
    // 旧版生涯统计按大屏标识分别计数。
    const key = screenRoute(route)
    totals.set(key, (totals.get(key) ?? 0) + count)
  }
  return Array.from(totals, ([key, count]) => {
    const route = key.split(' · ', 1)[0]!
    const label = labels[key] ?? (Object.hasOwn(endpointLabels, route) ? key : key + '（已移除）')
    return { key, label, count }
  })
}

function CountTable({ rows, heading, unit }: { rows: CountRow[]; heading: string; unit: string }) {
  if (!rows.length) return null
  return <table aria-label={heading}>
    <thead><tr><th scope="col">{heading}</th><th scope="col">{unit}</th></tr></thead>
    <tbody>
      {rows.map(({ key, label, count }) => <tr key={key} title={key}>
        <th scope="row">{label}</th><td>{count}</td>
      </tr>)}
    </tbody>
  </table>
}

function ZeroCountsToggle({ target, expanded, onClick }: { target: string; expanded: boolean; onClick: () => void }) {
  const label = expanded ? '隐藏零次记录' : '显示零次记录'
  return <button type="button" className="developer-zero-counts" aria-expanded={expanded}
    aria-controls={target} title={label} aria-label={label} onClick={onClick}>
    <span aria-hidden="true">⋯</span>
  </button>
}

function timingText({ count, totalMs, maxMs }: { count: number; totalMs: number; maxMs: number }) {
  return count ? `${(totalMs / count).toFixed(2)} / ${maxMs.toFixed(2)}` : '—'
}

function RequestTable({ requests, detail = false }: {
  requests: NonNullable<ReturnType<typeof getPerformanceSample>>['requests']
  detail?: boolean
}) {
  return <table aria-label={detail ? '分时请求来源' : 'HTTP 接口耗时'}>
    <thead><tr><th scope="col">{detail ? '来源 · 标的' : '接口'}</th><th scope="col">结束</th><th scope="col">失败 / 取消</th>
      <th scope="col" title="成功和 HTTP 错误计至收到响应头，网络错误和取消计至结束">平均 / 最长 ms</th></tr></thead>
    <tbody>{[...requests].sort(([, a], [, b]) => detail ? b.count - a.count : b.maxMs - a.maxMs).map(([route, row]) =>
      <tr key={route} title={route}><th scope="row">{endpointLabels[route] ?? route}</th>
        <td>{row.count}</td><td>{row.failed} / {row.aborted}</td>
        <td className="developer-metric-decimal">{timingText(row)}</td></tr>)}</tbody>
  </table>
}

function PerformanceResults({ sample }: { sample: NonNullable<ReturnType<typeof getPerformanceSample>> }) {
  const seconds = (sample.end! - sample.start) / 1000
  const { requests, streams, work, caches, canvas, resources, slow, slowEntry } = sample
  const requestsCompleted = [...requests.values()].reduce((total, row) => total + row.count, 0)
  const messages = [...streams.values()].reduce((total, row) => total + row.messages, 0)
  const drawing = pipDrawingSummary(sample.pipDrawing)
  const slowLabel = slowEntry === 'long-animation-frame' ? '慢动画帧' : '长任务'
  return <>
    <p className="developer-metric-decimal">采样 {seconds.toFixed(1)} 秒 · 后台 {(sample.hiddenMs / 1000).toFixed(1)} 秒
      · 节能 {(sample.suspendedMs / 1000).toFixed(1)} 秒</p>
    <details>
      <summary className="developer-metric"><span>HTTP 接口</span><strong>{requestsCompleted} 次结束</strong></summary>
      {requests.size ? <RequestTable requests={requests} /> : <p>采样期间没有结束的请求。</p>}
    </details>
    {sample.intradayRequests.size > 0 && <details>
      <summary className="developer-metric"><span>分时请求</span><strong>{sample.intradayRequests.size} 组</strong></summary>
      <RequestTable requests={sample.intradayRequests} detail />
    </details>}
    <details>
      <summary className="developer-metric"><span>SSE 推送</span><strong>{messages} 条消息</strong></summary>
      {streams.size ? <table aria-label="SSE 消息量和连接错误">
        <thead><tr><th scope="col">订阅或事件</th><th scope="col">消息</th><th scope="col">正文</th>
          <th scope="col">连接错误</th></tr></thead>
        <tbody>{[...streams].map(([key, row]) => <tr key={key} title={key}>
          <th scope="row">{streamEventLabels[key] ?? endpointLabels[key] ?? key}</th>
          <td>{row.messages}</td><td>{formatBytes(row.bytes)}</td><td>{row.errors}</td></tr>)}</tbody>
      </table> : <p>采样期间没有 SSE 消息或连接错误。</p>}
    </details>
    <details>
      <summary className="developer-metric"><span>绘图与页面处理</span><strong>{work.size} 项有记录</strong></summary>
      {work.size ? <table aria-label="绘图与页面处理耗时">
        <thead><tr><th scope="col">操作</th><th scope="col">次数</th><th scope="col">平均 / 最长 ms</th>
          <th scope="col">ms/秒</th></tr></thead>
        <tbody>{[...work].sort(([, a], [, b]) => b.totalMs - a.totalMs).map(([name, row]) =>
          <tr key={name}><th scope="row">{name}</th><td>{row.count}</td>
            <td className="developer-metric-decimal">{timingText(row)}</td>
            <td className="developer-metric-decimal">{seconds > 0 ? (row.totalMs / seconds).toFixed(1) : '—'}</td></tr>)}</tbody>
      </table> : <p>采样期间没有记录到绘图或数据处理。</p>}
      {canvas && <p className="developer-metric-decimal">最近画布 {canvas.width} × {canvas.height} px</p>}
      {drawing && <p className="developer-metric-decimal">{drawing}</p>}
    </details>
    <details>
      <summary className="developer-metric"><span>缓存命中</span><strong>{caches.size} 项有读取</strong></summary>
      {caches.size ? <table aria-label="采样期间的缓存命中率">
        <thead><tr><th scope="col">缓存</th><th scope="col">读取</th><th scope="col">命中率</th></tr></thead>
        <tbody>{[...caches].map(([key, row]) => <tr key={key}>
          <th scope="row">{cacheLabels[key] ?? key}</th><td>{row.reads}</td>
          <td className="developer-metric-decimal">{hitRate(row.hits, row.reads)}</td></tr>)}</tbody>
      </table> : <p>采样期间没有缓存读取。</p>}
    </details>
    <details>
      <summary className="developer-metric"><span>浏览器</span>
        <strong>{slowEntry ? `${slow.count} 个${slowLabel}` : `${resources.count} 项资源`}</strong></summary>
      <table aria-label="浏览器资源与响应性能" className="developer-metric-decimal">
        <tbody>
          <tr><th scope="row">资源条目</th><td>{resources.count}</td></tr>
          <tr title="按浏览器 Resource Timing 公开的数据统计"><th scope="row">资源传输量</th>
            <td>{formatBytes(resources.transferBytes)}</td></tr>
          <tr title="按浏览器 Resource Timing 公开的数据统计"><th scope="row">解压后资源体积</th>
            <td>{formatBytes(resources.bodyBytes)}</td></tr>
          <tr><th scope="row">{slowEntry ? slowLabel : '慢帧或长任务'}（平均 / 最长 ms）</th>
            <td>{slowEntry ? timingText(slow) : '浏览器未提供'}</td></tr>
        </tbody>
      </table>
    </details>
  </>
}

export function DeveloperPerformance() {
  const [sample, setSample] = useState(getPerformanceSample)
  const running = sample != null && sample.end == null
  const fallback = useRef<HTMLTextAreaElement>(null)
  const [message, setMessage] = useState('')

  useEffect(() => {
    if (!running) return
    const timer = window.setInterval(() => setSample(getPerformanceSample()), 1000)
    return () => window.clearInterval(timer)
  }, [running])

  async function copyReport() {
    const report = diagnosticReport({
      browser: navigator.userAgent, viewport: [innerWidth, innerHeight], pixelRatio: devicePixelRatio,
      reducedMotion: matchMedia('(prefers-reduced-motion: reduce)').matches,
      pictureInPicture: !!document.pictureInPictureElement,
    })
    const area = fallback.current!
    area.hidden = true
    try {
      if (navigator.clipboard) await navigator.clipboard.writeText(report)
      else {
        // Local HTTP dashboards may only have synchronous clipboard access.
        area.value = report
        area.hidden = false
        area.select()
        if (!document.execCommand('copy')) throw new Error()
        area.hidden = true
      }
      setMessage('诊断报告已复制')
    } catch {
      area.value = report
      area.hidden = false
      area.select()
      setMessage('请复制已选中的报告')
    }
  }

  function toggle() {
    setMessage('')
    fallback.current!.hidden = true
    if (running) stopPerformanceSample()
    else startPerformanceSample()
    setSample(getPerformanceSample())
  }

  return <section className="developer-metrics" aria-labelledby="developer-performance">
    <div className="developer-action developer-metrics-heading">
      <h3 id="developer-performance">性能采样</h3>
      <button type="button" onClick={copyReport}>复制诊断</button>
      <button type="button" onClick={toggle}>{running ? '停止采样' : '开始采样'}</button>
    </div>
    {message && <p role="status">{message}</p>}
    <textarea ref={fallback} hidden readOnly aria-label="诊断报告" />
    {sample && performanceSummary(sample).map((line, index) =>
      <p className="developer-metric-decimal" key={index}>{line}</p>)}
    {running ? <p role="status">采样中，关闭菜单后继续记录。</p> : sample && <PerformanceResults sample={sample} />}
  </section>
}

export function DeveloperDiagnostics() {
  const [showZeroCounts, setShowZeroCounts] = useState(false)
  const [showZeroCaches, setShowZeroCaches] = useState(false)
  const [scope, setScope] = useState<'page' | 'lifetime'>('page')
  const diagnostics = useDiagnostics()
  const clock = clockSample()
  const { requests, streamEvents, caches, announcements } = diagnostics[scope]
  const endpoints = countRows(endpointLabels, requests)
  const events = countRows(streamEventLabels, streamEvents)
  const hasZeroCounts = [...endpoints, ...events].some(row => row.count === 0)
  const isVisible = (row: CountRow) => showZeroCounts || row.count > 0
  const categories = (Object.keys(caches) as (keyof typeof caches)[]).map(key =>
    [key, { ...caches[key], bytes: diagnostics.bytes[key] ?? 0 }] as const)
  const usedCaches = categories.filter(([, cache]) => cache.lookups > 0)
  const visibleCaches = showZeroCaches ? categories : usedCaches
  const calls = Object.values(requests).reduce((total, count) => total + count, 0)
  const pushes = Object.values(streamEvents).reduce((total, count) => total + count, 0)
  const totals = categories.reduce((total, [, cache]) => ({
    lookups: total.lookups + cache.lookups,
    hits: total.hits + cache.hits,
    bytes: total.bytes + cache.bytes,
  }), { lookups: 0, hits: 0, bytes: 0 })

  return <section className="developer-metrics" aria-labelledby="developer-metrics-title">
    <div className="developer-metrics-heading">
      <h3 id="developer-metrics-title">运行统计</h3>
      <div className="developer-scope" role="tablist" aria-label="统计范围">
        {(['page', 'lifetime'] as const).map(key =>
          <button key={key} type="button" role="tab" id={`stats-${key}`} aria-controls="stats-panel"
            aria-selected={scope === key} tabIndex={scope === key ? 0 : -1}
            onClick={() => setScope(key)}
            onKeyDown={event => {
              const other = key === 'page' ? 'lifetime' : 'page'
              const next = { Home: 'page', End: 'lifetime', ArrowLeft: other, ArrowRight: other } as const
              if (!(event.key in next)) return
              event.preventDefault()
              const target = next[event.key as keyof typeof next]
              setScope(target)
              document.getElementById(`stats-${target}`)?.focus()
            }}>
            {key === 'page' ? '本页' : '生涯'}
          </button>
        )}
      </div>
      <ConfirmButton className="developer-reset" question="清零本浏览器的生涯统计？"
        note="本页统计和缓存将保留。" confirm="确认清零" onConfirm={resetLifetime}>
        <Icon name="reset" />生涯清零
      </ConfirmButton>
    </div>
    <div id="stats-panel" role="tabpanel" aria-labelledby={`stats-${scope}`} tabIndex={0}>
      {clock && <div className="developer-metric" title="按收到校时消息时的设备时间估算，包含网络延迟">
        <Icon name="clock" /><span>设备时差 · {formatMarketTime(new Date(clock.server).toISOString())} 校时</span>
        <strong>{clock.deviceOffset > 0 ? '+' : ''}{clock.deviceOffset} ms</strong>
      </div>}
      <details>
        <summary className="developer-metric">
          <Icon name="request" /><span>接口调用</span><strong>{calls} 次 · {pushes} 条推送</strong>
        </summary>
        <div id="developer-api-counts">
          <CountTable rows={endpoints.filter(isVisible)} heading="请求与连接" unit="次数" />
          <CountTable rows={events.filter(isVisible)} heading="SSE 推送" unit="条数" />
        </div>
        {hasZeroCounts && <ZeroCountsToggle target="developer-api-counts" expanded={showZeroCounts}
          onClick={() => setShowZeroCounts(show => !show)} />}
      </details>
      <details>
        <summary className="developer-metric">
          <Icon name="cache" /><span>缓存读取</span>
          <strong className="developer-metric-decimal">{totals.lookups} 次 · 命中 {hitRate(totals.hits, totals.lookups)}</strong>
        </summary>
        <div id="developer-cache-counts">
          {visibleCaches.length > 0 && <table aria-label="缓存明细">
            <thead><tr><th scope="col">数据</th><th scope="col">读取</th><th scope="col">命中</th>
              <th scope="col">命中率</th><th scope="col">占用</th></tr></thead>
            <tbody>
              {visibleCaches.map(([key, cache]) => <tr key={key}>
                <th scope="row">{cacheLabels[key]}</th><td>{cache.lookups}</td><td>{cache.hits}</td>
                <td className="developer-metric-decimal">{hitRate(cache.hits, cache.lookups)}</td>
                <td className="developer-metric-decimal" title={`估算 ${cache.bytes} B`}>{formatBytes(cache.bytes)}</td>
              </tr>)}
            </tbody>
          </table>}
        </div>
        {usedCaches.length < categories.length && <ZeroCountsToggle target="developer-cache-counts" expanded={showZeroCaches}
          onClick={() => setShowZeroCaches(show => !show)} />}
      </details>
      <div className="developer-metric">
        <Icon name="space" /><span>缓存占用</span>
        <strong className="developer-metric-decimal" title={`估算 ${totals.bytes} B`}>{formatBytes(totals.bytes)}</strong>
      </div>
      <div className="developer-metric">
        <Icon name="speech" /><span>语音播报</span><strong>{announcements} 次</strong>
      </div>
    </div>
  </section>
}
