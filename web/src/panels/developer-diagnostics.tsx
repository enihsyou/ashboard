import { useState } from 'react'
import { ConfirmButton } from '../ConfirmButton'
import { resetLifetime, useDiagnostics } from '../diagnostics'

const paths = {
  request: 'm8 6-6 6 6 6m8-12 6 6-6 6m-2-15-4 18',
  cache: 'm12 3 9 5-9 5-9-5 9-5Zm-9 9 9 5 9-5M3 16l9 5 9-5',
  space: 'M4 13h16M4 13l2-8h12l2 8v6H4v-6Zm3 3h.01m3 0h.01',
  speech: 'M3 9v6h4l5 4V5L7 9H3Zm13 0a4 4 0 0 1 0 6m3-9a8 8 0 0 1 0 12',
  reset: 'M4 11a8 8 0 1 1 2 6M4 5v6h6',
}

const endpointLabels: Record<string, string> = {
  'GET /api/snapshot': '行情快照',
  'GET /api/breadth/distribution': '涨跌幅分布',
  'GET /api/events': '行情订阅',
  'GET /api/stocks': '股票目录与搜索',
  'GET /api/stocks/{symbol}/candles': '个股日 K',
  'GET /api/etfs': 'ETF 名录',
  'GET /api/etfs/{trade_date}': 'ETF 分时行情',
  'GET /api/review': '复盘日 K',
  'GET /api/review/{trade_date}': '复盘行情',
  'GET /api/stock-quotes/events': '个股报价订阅',
  'GET /api/alert-preview/{trade_date}/{symbol}': '报警预览',
  'GET /api/intraday/{symbol}': '分时走势',
  'GET /api/anomalies/{trade_date}/history': '历史异动',
  'GET /api/turnover/{trade_date}/previous': '上日成交额',
  'POST /api/speech': '语音合成',
}

const streamEventLabels = {
  'GET /api/events · snapshot': '行情快照推送',
  'GET /api/events · update': '行情增量推送',
  'GET /api/stock-quotes/events · message': '个股报价推送',
}

const cacheLabels = {
  snapshot: '行情快照',
  previousTurnover: '上日成交额',
  stockCatalog: '股票目录',
  reviewDays: '复盘日 K',
  speech: '语音音频',
  pendingCharts: '异动分时复用',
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

export function DeveloperDiagnostics() {
  const [showZeroCounts, setShowZeroCounts] = useState(false)
  const [showZeroCaches, setShowZeroCaches] = useState(false)
  const [scope, setScope] = useState<'page' | 'lifetime'>('page')
  const diagnostics = useDiagnostics()
  const { requests, streamEvents, caches, announcements } = diagnostics[scope]
  const endpoints = [...new Set([...Object.keys(endpointLabels), ...Object.keys(requests)])]
    .map(key => ({ key, label: endpointLabels[key] ?? key, count: requests[key] ?? 0 }))
  const events = Object.entries(streamEventLabels)
    .map(([key, label]) => ({ key, label, count: streamEvents[key] ?? 0 }))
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
      <div className="developer-scope" role="group" aria-label="统计范围">
        <button type="button" aria-pressed={scope === 'page'} onClick={() => setScope('page')}>本页</button>
        <button type="button" aria-pressed={scope === 'lifetime'} onClick={() => setScope('lifetime')}>生涯</button>
      </div>
      <ConfirmButton className="developer-reset" question="清零本浏览器的生涯统计？"
        note="本页统计和缓存将保留。" confirm="确认清零" onConfirm={resetLifetime}>
        <Icon name="reset" />生涯清零
      </ConfirmButton>
    </div>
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
  </section>
}
