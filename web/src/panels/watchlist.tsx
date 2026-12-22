import { OverlayScrollbar } from '../OverlayScrollbar'
import { availableTypes } from '../anomaly-types'
import type { Rule } from '../alert-engine'
import { AnomalyFilter, type AnomalyFilterProps } from './anomaly-filter'
import { RemoveWatchButton, StockName } from '../StockChart'
import { useEffect, useMemo, useRef, useState } from 'react'
import { usePopoverDismiss } from '../use-popover-dismiss'
import { etfCatalog } from '../etf'
import { useJson } from '../use-json'
import { isEtfSymbol, watchCategory, addWatchStock, fetchStocks, loadCatalog, watchResults, type WatchStock } from '../stock-catalog'

export type { WatchStock } from '../stock-catalog'

const categories = ['全部', '证券', 'ETF'] as const

function fitWatchName(box: HTMLSpanElement | null) {
  if (!box) return
  const text = box.firstElementChild as HTMLElement
  // Observe both widths so a font swap also updates the horizontal scale.
  const observer = new ResizeObserver(() => {
    text.style.transform = `scaleX(${Math.min(1, box.clientWidth / text.offsetWidth)})`
  })
  observer.observe(box)
  observer.observe(text)
  return () => observer.disconnect()
}

function WatchName({ name }: { name: string }) {
  return <span className="watch-name stock-name-text" title={name} ref={fitWatchName}><span>{name}</span></span>
}

function WatchCode({ symbol }: { symbol: string }) {
  return <span className="watch-code">{isEtfSymbol(symbol) &&
    <svg role="img" aria-label="ETF" width="18" height="18" viewBox="0 0 20 20">
      <rect width="20" height="20" rx="4" fill="currentColor" opacity=".14" />
      <path d="M6 4H3v12h3M3 10h3M8 4h4m-2 0v12M17 4h-3v12m0-6h3"
        stroke="currentColor" strokeWidth="1.6" strokeLinecap="square" fill="none" />
    </svg>}{symbol.slice(2)}</span>
}

export function Watchlist({ filter, stocks, anomalyRules, onChange, onAlerts }: {
  filter: AnomalyFilterProps
  stocks: WatchStock[]
  anomalyRules: ReadonlyMap<string, Rule>
  onAlerts: (symbol: string) => void
  onChange: (stocks: WatchStock[]) => void
}) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [filterTab, setFilterTab] = useState<typeof categories[number]>('全部')
  const [inferred, setInferred] = useState<ReturnType<typeof watchCategory>>()
  const category = inferred ?? filterTab
  const { data: funds, retry: retryFunds } = useJson<Record<string, string>>(open ? '/api/etfs' : undefined)
  const etfs = useMemo(() => etfCatalog(funds), [funds])
  const [catalog, setCatalog] = useState<WatchStock[]>()
  const [remote, setRemote] = useState<{ term: string; rows: WatchStock[] | null }>()
  const [retry, setRetry] = useState(0)
  const input = useRef<HTMLInputElement>(null)
  const toggle = useRef<HTMLButtonElement>(null)
  const container = useRef<HTMLDivElement>(null)

  usePopoverDismiss(open, container, () => setOpen(false))

  useEffect(() => {
    if (!open) return
    input.current?.focus()
    let active = true
    void loadCatalog().then((rows) => {
      if (active) setCatalog(rows)
    })
    return () => { active = false }
  }, [open])

  const term = query.trim().toLowerCase()
  useEffect(() => {
    if (!open || !term || catalog || category === 'ETF') return
    const controller = new AbortController()
    const timer = window.setTimeout(() => {
      void fetchStocks(controller.signal, term, stocks.length)
        .then((rows) => setRemote({ term, rows }))
        .catch(() => {
          if (!controller.signal.aborted) setRemote({ term, rows: null })
        })
    }, 100)
    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [open, category, term, catalog, stocks.length, retry])

  const rows = catalog ?? (remote?.term === term ? remote.rows : undefined)
  const { selected, suggestions } = watchResults(stocks, rows ?? [], etfs, category, term)
  const failed = (category !== 'ETF' && rows === null) || (category !== '证券' && funds === null)
  const ready = (category === 'ETF' || rows !== undefined) && (category === '证券' || funds !== undefined)

  function add(stock: WatchStock) {
    onChange(addWatchStock(stocks, stock))
    setQuery('')
    setInferred(undefined)
    if (filterTab !== '全部') setFilterTab(category)
  }

  return <div className="watchlist" ref={container} onBlur={event => {
    if (event.relatedTarget?.closest('.dashboard-frame') && !event.currentTarget.contains(event.relatedTarget)) setOpen(false)
  }} onKeyDown={(event) => {
    if (open && event.key === 'Escape') {
      event.preventDefault()
      setOpen(false)
      toggle.current?.focus()
    }
  }}>
    <button type="button" ref={toggle} className="watchlist-toggle" aria-label="配置异动类型和自选关注" aria-expanded={open}
      onClick={() => {
        if (!open) {
          setCatalog(undefined)
          setRemote(undefined)
        }
        setOpen(!open)
      }}>
      <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"
        strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M3 7h4m4 0h10M3 17h10m4 0h4" />
        <circle cx="9" cy="7" r="2.5" /><circle cx="15" cy="17" r="2.5" />
      </svg>
    </button>
    <div className="watchlist-popover" data-open={open} inert={!open}>
      <AnomalyFilter {...filter} onOpen={() => {
        setOpen(false)
        toggle.current?.focus()
      }} />
      <div className="watchlist-title">自选关注
        <div role="group" aria-label="自选分类">{categories.map(item =>
          <button type="button" key={item} aria-pressed={category === item}
            onClick={() => { setFilterTab(item); setInferred(undefined); input.current?.focus() }}>{item}</button>)}</div>
      </div>
      <input ref={input} aria-label="自选关注搜索" autoComplete="off" onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return
        if (event.key === 'ArrowDown') container.current?.querySelector<HTMLButtonElement>('.watchlist-results button')?.focus()
        if (event.key === 'Enter' && suggestions[0]) add(suggestions[0])
      }} placeholder="输入代码或名称" value={query}
        onChange={({ target }) => {
          setQuery(target.value)
          setInferred(watchCategory(target.value))
        }} />
      {term && failed ? <button className="watchlist-retry" type="button" onClick={() => {
        setRemote(undefined)
        if (funds === null) retryFunds()
        setRetry(retry + 1)
      }}>部分名录查询失败，点击重试</button>
        : ready && term && !suggestions.length && !selected.length ? <span className="watchlist-hint">没有匹配项</span> : null}
      {suggestions.length > 0 && (
        <ul className="watchlist-results" onKeyDown={(event) => {
          if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
          event.preventDefault()
          const row = (event.target as HTMLElement).closest('li')
          const next = event.key === 'ArrowDown' ? row?.nextElementSibling : row?.previousElementSibling
          if (next) next.querySelector('button')?.focus()
          else if (event.key === 'ArrowUp') input.current?.focus()
        }}>
          {suggestions.map((stock) => (
            <li key={stock.symbol}>
              <button type="button" onClick={() => add(stock)}>
                <WatchName name={stock.name} /><WatchCode symbol={stock.symbol} />
              </button>
            </li>
          ))}
        </ul>
      )}
      {term && selected.length > 0 && <span className="watchlist-hint" role="status">已关注</span>}
      <ul className="watchlist-selected">{selected.map(stock => {
        const etf = isEtfSymbol(stock.symbol)
        const rule = anomalyRules.get(stock.symbol)
        const { count, total } = availableTypes(filter.hidden, rule?.excludedTypes)
        const muted = !etf && (rule?.enabled === false || !count)
        const mode = muted ? '已关闭' : count < total ? `已选 ${count} 种` : '全部开启'
        const alertLabel = etf ? `配置 ${stock.name} ETF 报警` : `配置 ${stock.name} 报警（异动提醒${mode}）`
        return <li key={stock.symbol}>
          <StockName symbol={stock.symbol} name={stock.name} className="watched-name"><WatchName name={stock.name} /></StockName>
          <WatchCode symbol={stock.symbol} />
          <button type="button" data-custom={!muted && count < total} aria-label={alertLabel} title={alertLabel} aria-haspopup="dialog" onClick={() => {
            setOpen(false)
            toggle.current?.focus()
            onAlerts(stock.symbol)
          }}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor"
              strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              {muted ? <path d="M12 4a5 5 0 0 0-6 5c0 5-2 5-2 8h16c0-2-2-3-2-7M10 20a2.5 2.5 0 0 0 4 0M15 2h6l-6 6h6" />
                : <path d="M6 9a6 6 0 0 1 12 0c0 5 2 6 2 8H4c0-2 2-3 2-8ZM10 20a2.5 2.5 0 0 0 4 0" />}
            </svg>
          </button>
          <RemoveWatchButton target={stock}>×</RemoveWatchButton>
        </li>
      })}</ul>
      <OverlayScrollbar />
    </div>
  </div>
}
