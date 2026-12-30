import { copy, panels } from '../copy'
import { OverlayScrollbar } from '../ui/OverlayScrollbar'
import type { Rule } from '../alerts/alert-book'
import { followsAnomaly, anomalyLabels, intradayAnomalyPrefix } from '../alerts/anomaly-types'
import { SecurityName } from '../securities/SecurityChart'
import { memo, use, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { createPortal } from 'react-dom'
import { Sparkline } from '../charts'
import { StockSparkline } from './stock-sparkline'
import type { MarketView } from '../market/market-sync'
import type { SecurityRef, Anomalies, Anomaly, SecurityQuote } from '../contract'
import { DashboardCapabilities } from '../dashboard-view'
import { fetchAnomalyPage } from '../securities/security-series'
import { useSecurityView } from '../securities/use-security-view'
import { formatDelta, tone } from '../presentation'
import '../styles/anomalies.css'
import { QuoteDetails } from './quote-details'
import { Empty, Panel } from './shared'
import { Watchlist } from './watchlist'

const eventClasses = { up: 'event-up', down: 'event-down', neutral: 'event-neutral' } as const
const pageSize = 100

function AnomalyChange({
  item,
  fallback,
  day,
  detailsId,
  detailStyle,
}: {
  item: Anomaly
  fallback?: SecurityQuote
  day?: string | null
  detailsId: string
  detailStyle?: CSSProperties
}) {
  const view = useSecurityView(day, item.symbol)
  const quote = view?.quote ?? fallback
  const percent = quote?.change_pct
  return (
    <>
      <span className={`anomaly-change ${tone(percent)}`}>{formatDelta(percent, '%')}</span>
      {detailStyle &&
        createPortal(<QuoteDetails id={detailsId} className='anomaly-detail' quote={quote} style={detailStyle} />, document.body)}
    </>
  )
}

export function AnomaliesPanel({
  hidden,
  data,
  intradayItems,
  tradeDate,
  quotes,
  phase,
  watchlist,
  anomalyRules,
  onWatchlistChange,
  sample,
  onTogglePause,
}: {
  hidden: string[]
  sample?: Anomaly
  quotes?: MarketView['stocks']
  data?: Anomalies
  intradayItems?: Anomaly[]
  tradeDate?: string | null
  phase?: MarketView['phase']
  watchlist: SecurityRef[]
  anomalyRules: ReadonlyMap<string, Rule>
  onWatchlistChange: (watchlist: SecurityRef[]) => void
  onTogglePause?: () => void
}) {
  const { paused } = use(DashboardCapabilities)
  const pauseLabel = paused ? '恢复看板更新' : '暂停看板更新'
  const listData = useMemo(
    () =>
      intradayItems?.length
        ? { items: intradayItems.concat(data?.items ?? []), trade_date: tradeDate ?? null, history_cursor: data?.history_cursor ?? null }
        : data,
    [data, intradayItems, tradeDate],
  )
  const tools = (
    <div className='anomaly-tools'>
      {onTogglePause && (
        <button
          type='button'
          className='anomaly-pause'
          data-paused={paused}
          aria-label={pauseLabel}
          title={pauseLabel}
          onClick={onTogglePause}
        >
          <svg width='17' height='17' viewBox='0 0 24 24' fill='currentColor' aria-hidden='true'>
            <path d={paused ? 'M8 5v14l11-7z' : 'M7 5h3v14H7zM14 5h3v14h-3z'} />
          </svg>
        </button>
      )}
      <Watchlist hidden={hidden} watchlist={watchlist} anomalyRules={anomalyRules} onChange={onWatchlistChange} />
    </div>
  )

  return (
    <Panel title={panels.anomalies} className='anomalies-panel' headerEnd={tools}>
      {sample && (
        <ol className='anomaly-list sample-list' aria-label='模拟异动'>
          <li key={sample.id} className={`${eventClasses[sample.direction]} watched-anomaly`}>
            <time>{sample.time}</time>
            <SecurityName kind='stock' tabIndex={-1} symbol={sample.symbol} name={sample.name} />
            <span>测试</span>
            <span />
            <span className='anomaly-type'>{sample.label}</span>
          </li>
        </ol>
      )}
      {listData?.items.length ? (
        <AnomalyList quotes={quotes} hidden={hidden} key={listData.trade_date} data={listData} phase={phase} watchlist={watchlist} />
      ) : (
        <Empty feed={data?.feed} label={copy.noAnomalies} />
      )}
    </Panel>
  )
}

/** 记录列表顶部第一条可见异动及其像素偏移，供插入新行后恢复阅读位置。首行部分滚出时偏移为负。 */
function visibleAnomaly(list: HTMLOListElement) {
  const top = list.getBoundingClientRect().top
  for (let row = list.firstElementChild; row instanceof HTMLLIElement; row = row.nextElementSibling) {
    const rect = row.getBoundingClientRect()
    if (rect.bottom > top) return { row, offset: rect.top - top }
  }
}

const AnomalyList = memo(function AnomalyList({
  hidden,
  data,
  quotes,
  phase,
  watchlist,
}: {
  hidden: string[]
  quotes?: MarketView['stocks']
  data: Pick<Anomalies, 'items' | 'trade_date' | 'history_cursor'>
  phase?: MarketView['phase']
  watchlist: SecurityRef[]
}) {
  const { paused, snapshotQuotes } = use(DashboardCapabilities)
  const list = useRef<HTMLOListElement>(null)
  const detailsId = useId()
  const [focusedId, setFocusedId] = useState<string>()
  const [details, setDetails] = useState<{ id: Anomaly['id']; style: CSSProperties }>()
  const anchor = useRef<ReturnType<typeof visibleAnomaly>>(undefined)
  const [arrival, setArrival] = useState(() => ({ items: data.items, fresh: new Set<string>() }))
  if (arrival.items !== data.items) {
    const previous = new Set(arrival.items.map(item => item.id))
    const fresh = new Set<string>()
    if (!paused && !snapshotQuotes) {
      for (const { id } of data.items) if (!previous.has(id) || arrival.fresh.has(id)) fresh.add(id)
    }
    setArrival({ items: data.items, fresh })
  }
  const loadingPage = useRef(false)
  const [history, setHistory] = useState<
    Pick<Anomalies, 'items' | 'history_cursor'> & {
      quotes?: MarketView['stocks']
      liveItems: Anomalies['items']
    }
  >()
  const [pageStatus, setPageStatus] = useState<'loading' | 'failed'>()
  const [visibleCount, setVisibleCount] = useState(pageSize)
  const cursor = history ? history.history_cursor : data.history_cursor
  const noneSelected = hidden.length === anomalyLabels.length
  const items = new Map(data.items.map(item => [item.id, item]))
  for (const item of history?.items ?? []) {
    if (paused || !items.has(item.id)) items.set(item.id, item)
  }
  if ((paused || history) && history?.liveItems !== data.items) {
    // Save the live window once paused or paginated so rows remain available as it advances.
    setHistory({ quotes: history?.quotes, items: [...items.values()], history_cursor: cursor, liveItems: data.items })
  }
  const matching = [...items.values()]
    .filter(item => item.kind === 'stock' && (item.id.startsWith(intradayAnomalyPrefix) || followsAnomaly(item.label, hidden)))
    .sort((left, right) => right.time.localeCompare(left.time))
  // Keep local breakouts within the loaded market window, including ties at its oldest second.
  const floor = cursor && matching.findLast(item => !item.id.startsWith(intradayAnomalyPrefix))?.time
  const stocks = floor ? matching.filter(item => item.time >= floor) : matching
  const watchedSymbols = useMemo(() => new Set(watchlist.map(item => item.symbol)), [watchlist])
  const moreLoaded = stocks.length > visibleCount
  const visible = stocks.slice(0, visibleCount)
  const active = visible.find(item => item.id === focusedId) ?? visible[0]

  function showDetails(id: Anomaly['id'], row: HTMLLIElement) {
    const rect = row.getBoundingClientRect()
    const viewport = list.current!.getBoundingClientRect()
    if (rect.bottom <= viewport.top || rect.top >= viewport.bottom) return setDetails(undefined)
    const right = Math.max(6, innerWidth - (rect.left >= 200 ? rect.left - 5 : rect.right))
    const vertical = rect.bottom < 110 ? { top: rect.top } : { bottom: innerHeight - rect.bottom }
    setDetails({ id, style: { right, ...vertical } })
  }

  async function loadOlder() {
    if (moreLoaded) {
      setVisibleCount(visibleCount + pageSize)
      return
    }
    if (noneSelected || !cursor || !data.trade_date || loadingPage.current) return
    loadingPage.current = true
    setPageStatus('loading')
    try {
      const { anomalies, stock_quotes } = await fetchAnomalyPage(data.trade_date, cursor)
      setHistory(previous => ({
        items: [...(previous?.items ?? data.items), ...anomalies.items],
        history_cursor: anomalies.history_cursor,
        quotes: { ...previous?.quotes, ...stock_quotes },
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
      element.scrollTop += current.row.getBoundingClientRect().top - element.getBoundingClientRect().top - current.offset
    }
    anchor.current = visibleAnomaly(element)
  }, [data.items, history, paused])

  function scrollList({ currentTarget }: React.UIEvent<HTMLOListElement>) {
    const focused = currentTarget.querySelector<HTMLLIElement>('li[data-event-id]:focus-visible')
    if (focused?.dataset.eventId) showDetails(focused.dataset.eventId, focused)
    else setDetails(undefined)
    if (paused) anchor.current = visibleAnomaly(currentTarget)
    if (pageStatus !== 'failed' && currentTarget.scrollHeight - currentTarget.scrollTop - currentTarget.clientHeight < 64) {
      void loadOlder()
    }
  }

  function focusRow(event: React.FocusEvent<HTMLLIElement>, id: Anomaly['id']) {
    const target = event.target
    if (target !== event.currentTarget) return
    setFocusedId(id)
    if (!target.matches(':focus-visible')) return
    event.currentTarget.scrollIntoView({ block: 'nearest' })
    showDetails(id, event.currentTarget)
  }

  return (
    <ol className='anomaly-list' data-paused={paused} ref={list} aria-label={panels.anomalies} tabIndex={-1} onScroll={scrollList}>
      {!stocks.length && <li className='anomaly-page-loader'>{noneSelected ? '未关注任何异动类型' : '暂无符合条件的异动'}</li>}
      {visible.map(item => {
        const quote = quotes?.[item.symbol] ?? history?.quotes?.[item.symbol]
        const watched = watchedSymbols.has(item.symbol)
        const name = item.name && item.name !== item.symbol.slice(2) ? item.name : '—'
        const detailStyle = details?.id === item.id ? details.style : undefined
        return (
          <li
            key={item.id}
            data-event-id={item.id}
            data-new={arrival.fresh.has(item.id) || undefined}
            tabIndex={item === active ? 0 : -1}
            aria-describedby={detailStyle ? detailsId : undefined}
            className={`${eventClasses[item.direction]}${watched ? ' watched-anomaly' : ''}`}
            onPointerOver={event => {
              if (event.pointerType !== 'mouse') return
              if ((event.target as Element).closest('.anomaly-chart .charts-plot')) setDetails(undefined)
              else if (!detailStyle) showDetails(item.id, event.currentTarget)
            }}
            onPointerLeave={() => setDetails(undefined)}
            onFocus={event => focusRow(event, item.id)}
            onBlur={() => setDetails(undefined)}
            onKeyDown={event => {
              if (event.key === 'Escape') setDetails(undefined)
            }}
          >
            <time dateTime={item.time}>{item.time}</time>
            <SecurityName kind='stock' tabIndex={-1} symbol={item.symbol} name={name} className={watched ? 'watched-name' : undefined} />
            {snapshotQuotes ? (
              <div className='anomaly-chart'>
                {!!quote?.points?.length && (
                  <Sparkline
                    preset='compact'
                    points={quote.points}
                    previousClose={quote.previous_close}
                    label={name + '分时'}
                    session='CN'
                  />
                )}
              </div>
            ) : (
              <StockSparkline
                source='anomalies'
                className='anomaly-chart'
                key={data.trade_date + item.symbol}
                name={name}
                symbol={item.symbol}
                tradeDate={data.trade_date}
                live={phase === 'open'}
              />
            )}
            <AnomalyChange
              item={item}
              fallback={quote}
              day={snapshotQuotes ? undefined : data.trade_date}
              detailsId={detailsId}
              detailStyle={detailStyle}
            />
            <span className='anomaly-type'>{item.label}</span>
          </li>
        )
      })}
      {(moreLoaded || (!noneSelected && cursor)) && (
        <li className='anomaly-page-loader'>
          {pageStatus === 'loading' ? (
            <span role='status'>
              <span className='anomaly-spinner' aria-hidden='true' />
              {copy.loading}
            </span>
          ) : (
            <button
              type='button'
              tabIndex={visible.length && pageStatus !== 'failed' ? -1 : 0}
              onClick={() => {
                void loadOlder()
              }}
            >
              {pageStatus === 'failed' ? '加载失败，重试' : copy.loadMore}
            </button>
          )}
        </li>
      )}
      <OverlayScrollbar list />
    </ol>
  )
})
