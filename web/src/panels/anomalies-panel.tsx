import type { Rule } from '../alert-engine'
import { followsAnomaly, anomalyLabels } from '../anomaly-types'
import type { AnomalyFilterProps } from './anomaly-filter'
import { StockName } from '../StockChart'
import { memo, use, useId, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { createPortal } from 'react-dom'
import { Sparkline } from '../charts'
import { usePlotSize } from '../charts/usePlotSize'
import type { Anomalies, Anomaly, MarketSnapshot, PriceIntraday } from '../contract'
import { copy } from '../copy'
import { DashboardPausedAt } from '../dashboard-pause'
import { recordCacheLookup } from '../diagnostics'
import { fetchJson } from '../fetch-json'
import { fetchIntraday } from '../intraday'
import { loadMessage } from '../data-status'
import { formatDelta, tone } from '../presentation'
import '../styles/anomalies.css'
import { QuoteDetails } from './quote-details'
import { Empty, Panel } from './shared'
import { Watchlist, type WatchStock } from './watchlist'

const eventClasses = { up: 'event-up', down: 'event-down', neutral: 'event-neutral' } as const
const pendingCharts = new Map<string, Promise<PriceIntraday | undefined>>()
// 窄于这个宽度的分时小图读不出形状，不显示也不请求。
const minSparklineWidth = 24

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

const AnomalySparkline = memo(function AnomalySparkline({ previousClose, name, symbol, tradeDate, phase, paused }: {
  previousClose?: number | null
  name: string
  symbol: string
  tradeDate: Anomalies['trade_date']
  phase?: MarketSnapshot['phase']
  paused: boolean
}) {
  const { ref: container, width } = usePlotSize()
  const baseline = useRef<PriceIntraday | undefined>(undefined)
  const [history, setHistory] = useState<PriceIntraday | null>()
  const state = history ? 'ready' : history === null ? 'failed' : 'loading'
  const narrow = width < minSparklineWidth

  useLayoutEffect(() => {
    if (paused || narrow || !container.current || !tradeDate) return
    let active = true
    let timer: number | undefined
    const refresh = () => {
      void loadChart(symbol, tradeDate, baseline.current).then((result) => {
        if (!active) return
        if (result) baseline.current = result
        setHistory((previous) => result ?? previous ?? null)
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
  }, [paused, phase, symbol, tradeDate, narrow, container])

  return (
    <div ref={container} className="anomaly-chart">
      {!narrow && (history?.points.length
        ? <Sparkline preset="compact" points={history.points} previousClose={previousClose ?? history.previous_close}
            label={`${name}分时`} session="mainland" />
        : <span data-loading={state === 'loading'}>{loadMessage(state, '暂无分时')}</span>)}
    </div>
  )
})

export function AnomaliesPanel({ filter, data, phase, watchlist, anomalyRules, onWatchlistChange, onAlerts, sample, onTogglePause }: {
  filter: AnomalyFilterProps
  sample?: Anomaly
  onAlerts: (symbol: string) => void
  data?: Anomalies
  phase?: MarketSnapshot['phase']
  watchlist: WatchStock[]
  anomalyRules: ReadonlyMap<string, Rule>
  onWatchlistChange: (stocks: WatchStock[]) => void
  onTogglePause?: () => void
}) {
  const paused = use(DashboardPausedAt) !== undefined
  const pauseLabel = paused ? '恢复看板更新' : '暂停看板更新'
  return (
    <Panel title={copy.anomalies.title} feed={data?.feed} className="anomalies-panel"
      headerEnd={<div className="anomaly-tools">
        {onTogglePause && <button type="button" className="anomaly-pause" data-paused={paused}
          aria-label={pauseLabel} title={pauseLabel} onClick={onTogglePause}>
          <svg width="17" height="17" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
            <path d={paused ? 'M8 5v14l11-7z' : 'M7 5h3v14H7zM14 5h3v14h-3z'} />
          </svg>
        </button>}
        <Watchlist filter={filter} onAlerts={onAlerts} stocks={watchlist} anomalyRules={anomalyRules}
          onChange={onWatchlistChange} />
      </div>}>
      {sample && <ol className="anomaly-list sample-list" aria-label="模拟异动">
        <li key={sample.id} className={`${eventClasses[sample.direction]} watched-anomaly`}>
          <time>{sample.time}</time><StockName symbol={sample.symbol} name={sample.name} /><span>测试</span>
          <span /><span className="anomaly-type">{sample.label}</span>
        </li>
      </ol>}
      {data?.items.length
        ? <AnomalyList hidden={filter.hidden} key={data.trade_date} data={data} phase={phase} watchlist={watchlist} replay={!onTogglePause} paused={!!onTogglePause && paused} />
        : <Empty feed={data?.feed} label={copy.anomalies.empty} />}
    </Panel>
  )
}

function visibleAnomaly(list: HTMLOListElement) {
  const top = list.getBoundingClientRect().top
  for (let row = list.firstElementChild; row instanceof HTMLLIElement; row = row.nextElementSibling) {
    const rect = row.getBoundingClientRect()
    if (rect.bottom > top) return { row, offset: rect.top - top }
  }
}

const AnomalyList = memo(function AnomalyList({ hidden, data, phase, watchlist, paused, replay }: {
  replay: boolean
  hidden: string[]
  data: Anomalies
  phase?: MarketSnapshot['phase']
  watchlist: WatchStock[]
  paused: boolean
}) {
  const list = useRef<HTMLOListElement>(null)
  const detailsId = useId()
  const [details, setDetails] = useState<{ id: Anomaly['id']; style: CSSProperties }>()
  const anchor = useRef<ReturnType<typeof visibleAnomaly>>(undefined)
  const previousIds = useRef<Set<string | undefined> | undefined>(undefined)
  const loadingPage = useRef(false)
  const [history, setHistory] = useState<(Pick<Anomalies, 'items' | 'history_cursor'> & {
    liveItems: Anomalies['items']
  })>()
  const [pageStatus, setPageStatus] = useState<'loading' | 'failed'>()
  const cursor = history ? history.history_cursor : data.history_cursor
  const noneSelected = hidden.length === anomalyLabels.length
  const items = new Map(data.items.map((item) => [item.id, item]))
  for (const item of history?.items ?? []) {
    if (paused || !items.has(item.id)) items.set(item.id, item)
  }
  if ((paused || history) && history?.liveItems !== data.items) {
    // Save the live window once paused or paginated so rows remain available as it advances.
    setHistory({ items: [...items.values()], history_cursor: cursor, liveItems: data.items })
  }
  const stocks = [...items.values()].filter((item) => item.kind === 'stock' && followsAnomaly(item.label, hidden))
  stocks.sort((left, right) => right.time.localeCompare(left.time))

  function showDetails(id: Anomaly['id'], row: HTMLLIElement) {
    const rect = row.getBoundingClientRect()
    const right = Math.max(6, innerWidth - (rect.left >= 200 ? rect.left - 5 : rect.right))
    const vertical = rect.bottom < 110 ? { top: rect.top } : { bottom: innerHeight - rect.bottom }
    setDetails({ id, style: { right, ...vertical } })
  }

  async function loadOlder() {
    if (noneSelected || !cursor || !data.trade_date || loadingPage.current) return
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
    const element = list.current
    if (!element) return
    if (!paused) {
      if (anchor.current) element.scrollTop = 0
      anchor.current = undefined
      return
    }
    const current = anchor.current
    if (current && element.contains(current.row)) {
      // Prepending events must preserve even the first visible row at scrollTop = 0.
      element.scrollTop += current.row.getBoundingClientRect().top
        - element.getBoundingClientRect().top - current.offset
    }
    anchor.current = visibleAnomaly(element)
  }, [data.items, history, paused])

  useLayoutEffect(() => {
    const previous = previousIds.current
    previousIds.current = new Set(data.items.map((item) => item.id))
    if (paused || !previous || matchMedia('(prefers-reduced-motion: reduce)').matches) return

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
  }, [data.items, paused])

  return (
    <ol className="anomaly-list" data-paused={paused} ref={list} aria-label={copy.anomalies.title} tabIndex={0}
      onScroll={({ currentTarget }) => {
        setDetails(undefined)
        if (paused) anchor.current = visibleAnomaly(currentTarget)
        if (pageStatus !== 'failed' && currentTarget.scrollHeight - currentTarget.scrollTop - currentTarget.clientHeight < 64) {
          void loadOlder()
        }
      }}>
      {!stocks.length && <li className="anomaly-page-loader">{noneSelected ? '未关注任何异动类型' : '暂无符合条件的异动'}</li>}
      {stocks.map((item) => {
        const watched = watchlist.some((stock) => stock.symbol === item.symbol)
        const percent = item.quote?.change_pct
        const name = item.name && item.name !== item.symbol.slice(2) ? item.name : '—'
        const detailStyle = details?.id === item.id ? details.style : undefined
        return (
          <li key={item.id} data-event-id={item.id} tabIndex={0} aria-describedby={detailStyle ? detailsId : undefined}
            className={`${eventClasses[item.direction]}${watched ? ' watched-anomaly' : ''}`}
            onPointerOver={event => {
              if (event.pointerType !== 'mouse') return
              if ((event.target as Element).closest('.anomaly-chart .charts-plot')) setDetails(undefined)
              else if (!detailStyle) showDetails(item.id, event.currentTarget)
            }}
            onPointerLeave={() => setDetails(undefined)}
            onFocus={event => {
              const target = event.target
              if (!target.matches(':focus-visible') || target.closest('.anomaly-chart .charts-plot')) return
              showDetails(item.id, event.currentTarget)
            }}
            onBlur={() => setDetails(undefined)}
            onKeyDown={event => { if (event.key === 'Escape') setDetails(undefined) }}>
            <time dateTime={item.time}>{item.time}</time>
            <StockName symbol={item.symbol} name={name} className={watched ? 'watched-name' : undefined} />
            {replay ? <div className="anomaly-chart">{!!item.quote?.points.length &&
              <Sparkline preset="compact" points={item.quote.points} previousClose={item.quote.previous_close} label={name + '分时'} session="mainland" />}
            </div> : <AnomalySparkline key={data.trade_date + item.symbol} previousClose={item.quote?.previous_close} name={name}
              symbol={item.symbol} tradeDate={data.trade_date} phase={phase} paused={paused} />}
            <span className={`anomaly-change ${tone(percent)}`}>
              {formatDelta(percent, '%')}
            </span>
            <span className="anomaly-type">
              {item.label}
            </span>
            {detailStyle && createPortal(<QuoteDetails id={detailsId} className="anomaly-detail"
              quote={item.quote} style={detailStyle} />, document.body)}
          </li>
        )
      })}
      {!noneSelected && cursor && <li className="anomaly-page-loader">
        {pageStatus === 'loading'
          ? <span role="status"><span className="anomaly-spinner" aria-hidden="true" />加载中</span>
          : <button type="button" onClick={() => { void loadOlder() }}>
              {pageStatus === 'failed' ? '加载失败，重试' : '加载更多'}
            </button>}
      </li>}
    </ol>
  )
})
