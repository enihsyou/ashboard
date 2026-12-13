import { StockName } from '../StockChart'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Sparkline } from '../charts'
import type { Anomalies, Anomaly, MarketSnapshot, PriceIntraday } from '../contract'
import { copy } from '../copy'
import { recordCacheLookup } from '../diagnostics'
import { fetchJson } from '../fetch-json'
import { fetchIntraday } from '../intraday'
import { loadMessage } from '../data-status'
import { formatDelta, tone } from '../presentation'
import '../styles/anomalies.css'
import { Empty, Panel } from './shared'
import { Watchlist, type WatchStock } from './watchlist'

const eventClasses = { up: 'event-up', down: 'event-down', neutral: 'event-neutral' } as const
const pendingCharts = new Map<string, Promise<PriceIntraday | undefined>>()

function loadChart(symbol: string, day: string, previous?: PriceIntraday) {
  const url = day + symbol
  const pending = pendingCharts.get(url)
  recordCacheLookup('pendingCharts', !!pending)
  if (pending) return pending

  const request = fetchIntraday(symbol, day, { previous })
    .then(chart => chart.kind === 'price' ? chart : undefined)
    .catch(() => undefined)
    .finally(() => pendingCharts.delete(url))
  pendingCharts.set(url, request)
  return request
}

function AnomalySparkline({ previousClose, name, symbol, tradeDate, phase }: {
  previousClose?: number | null
  name: string
  symbol: string
  tradeDate: Anomalies['trade_date']
  phase?: MarketSnapshot['phase']
}) {
  const container = useRef<HTMLDivElement>(null)
  const baseline = useRef<PriceIntraday | undefined>(undefined)
  const [history, setHistory] = useState<PriceIntraday['points'] | null>()
  const state = Array.isArray(history) ? 'ready' : history === null ? 'failed' : 'loading'

  useEffect(() => {
    if (!container.current || !tradeDate) return
    let active = true
    let timer: number | undefined
    const refresh = () => {
      void loadChart(symbol, tradeDate, baseline.current).then((result) => {
        if (!active) return
        if (result) baseline.current = result
        setHistory((previous) => result?.points ?? previous ?? null)
      })
    }
    const observer = new IntersectionObserver(([entry]) => {
      window.clearInterval(timer)
      if (!entry?.isIntersecting) return
      refresh()
      if (phase === 'open') timer = window.setInterval(refresh, 30_000)
    })
    observer.observe(container.current)
    return () => {
      active = false
      window.clearInterval(timer)
      observer.disconnect()
    }
  }, [phase, symbol, tradeDate])

  return (
    <div ref={container} className="anomaly-chart">
      {history?.length
        ? <Sparkline points={history} previousClose={previousClose}
            label={`${name}分时`} compact session="mainland" />
        : <span data-loading={state === 'loading'}>{loadMessage(state, '暂无分时')}</span>}
    </div>
  )
}

export function AnomaliesPanel({ data, phase, watchlist, mutedAnomalies, onWatchlistChange, onAlerts, sample }: {
  sample?: Anomaly
  onAlerts: (symbol: string) => void
  data?: Anomalies
  phase?: MarketSnapshot['phase']
  watchlist: WatchStock[]
  mutedAnomalies: ReadonlySet<string>
  onWatchlistChange: (stocks: WatchStock[]) => void
}) {
  return (
    <Panel title={copy.anomalies.title} feed={data?.feed} className="anomalies-panel"
      headerEnd={<Watchlist onAlerts={onAlerts} stocks={watchlist} mutedAnomalies={mutedAnomalies}
        onChange={onWatchlistChange} />}>
      {sample && <ol className="anomaly-list sample-list" aria-label="模拟异动">
        <li key={sample.id} className={`${eventClasses[sample.direction]} watched-anomaly`}>
          <time>{sample.time}</time><StockName symbol={sample.symbol} name={sample.name} /><span>测试</span>
          <span /><span className="anomaly-type">{sample.label}</span>
        </li>
      </ol>}
      {data?.items.length
        ? <AnomalyList key={data.trade_date} data={data} phase={phase} watchlist={watchlist} />
        : <Empty feed={data?.feed} label={copy.anomalies.empty} />}
    </Panel>
  )
}

function AnomalyList({ data, phase, watchlist }: { data: Anomalies; phase?: MarketSnapshot['phase']; watchlist: WatchStock[] }) {
  const list = useRef<HTMLOListElement>(null)
  const previousIds = useRef<Set<string | undefined> | undefined>(undefined)
  const loadingPage = useRef(false)
  const [history, setHistory] = useState<(Pick<Anomalies, 'items' | 'history_cursor'> & {
    liveItems: Anomalies['items']
  })>()
  const [pageStatus, setPageStatus] = useState<'loading' | 'failed'>()
  const cursor = history ? history.history_cursor : data.history_cursor
  const items = new Map((history?.items ?? []).map((item) => [item.id, item]))
  for (const item of data.items) items.set(item.id, item)
  if (history && history.liveItems !== data.items) {
    // Keep the connection to the older pages as the live window advances.
    setHistory({ ...history, items: [...items.values()], liveItems: data.items })
  }
  const stocks = [...items.values()].filter((item) => item.kind === 'stock')
  stocks.sort((left, right) => right.time.localeCompare(left.time))

  async function loadOlder() {
    if (!cursor || !data.trade_date || loadingPage.current) return
    loadingPage.current = true
    setPageStatus('loading')
    try {
      const page = await fetchJson<Anomalies>(`/api/anomalies/${data.trade_date}/history?before=${encodeURIComponent(cursor)}`)
      setHistory((previous) => ({
        items: [...(previous?.items ?? data.items), ...page.items],
        history_cursor: page.history_cursor,
        liveItems: previous?.liveItems ?? data.items,
      }))
      setPageStatus(undefined)
    } catch {
      setPageStatus('failed')
    } finally {
      loadingPage.current = false
    }
  }

  useLayoutEffect(() => {
    const previous = previousIds.current
    previousIds.current = new Set(data.items.map((item) => item.id))
    if (!previous || matchMedia('(prefers-reduced-motion: reduce)').matches) return

    if (data.items.every((item) => previous.has(item.id))) return
    const rows = list.current?.querySelectorAll<HTMLLIElement>('[data-event-id]')
    for (const row of Array.from(rows ?? [])) {
      if (!previousIds.current.has(row.dataset.eventId) || previous.has(row.dataset.eventId)) continue
      if (row.classList.contains('watched-anomaly')) {
        // The last frame inherits the persistent highlight from the row.
        row.animate([
          { backgroundColor: 'transparent', boxShadow: 'none' },
          { offset: .2, backgroundColor: 'color-mix(in srgb, var(--accent) 26%, transparent)' },
          {},
        ], { duration: 1600, easing: 'ease-out' })
        continue
      }
      row.animate([
        { opacity: .7, backgroundColor: 'color-mix(in srgb, var(--event-ink) 10%, transparent)' },
        { opacity: 1, backgroundColor: 'transparent' },
      ], { duration: 260, easing: 'ease-out' })
    }
  }, [data.items])

  return (
    <ol className="anomaly-list" ref={list} aria-label={copy.anomalies.title} tabIndex={0}
      onScroll={({ currentTarget }) => {
        if (pageStatus !== 'failed' && currentTarget.scrollHeight - currentTarget.scrollTop - currentTarget.clientHeight < 64) {
          void loadOlder()
        }
      }}>
      {stocks.map((item) => {
        const watched = watchlist.some((stock) => stock.symbol === item.symbol)
        const percent = item.quote?.change_pct
        const name = item.name && item.name !== item.symbol.slice(2) ? item.name : '—'
        return (
          <li key={item.id} data-event-id={item.id} className={`${eventClasses[item.direction]}${watched ? ' watched-anomaly' : ''}`}>
            <time dateTime={item.time}>{item.time}</time>
            <StockName symbol={item.symbol} name={name} className={watched ? 'watched-name' : undefined} />
            <AnomalySparkline key={data.trade_date + item.symbol} previousClose={item.quote?.previous_close} name={name}
              symbol={item.symbol} tradeDate={data.trade_date} phase={phase} />
            <span className={`anomaly-change ${tone(percent)}`} title="当日涨跌幅">
              {formatDelta(percent, '%')}
            </span>
            <span className="anomaly-type" title={item.value ? `${item.label} · ${item.value}` : item.label}>
              {item.label}
            </span>
          </li>
        )
      })}
      {cursor && <li className="anomaly-page-loader">
        {pageStatus === 'loading'
          ? <span role="status"><span className="anomaly-spinner" aria-hidden="true" />加载中</span>
          : <button type="button" onClick={() => { void loadOlder() }}>
              {pageStatus === 'failed' ? '加载失败，重试' : '加载更多'}
            </button>}
      </li>}
    </ol>
  )
}
