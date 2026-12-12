import { StockName } from '../StockChart'
import { useEffect, useMemo, useRef, useState } from 'react'
import { fetchStocks, loadCatalog, stockSuggestions, type WatchStock } from '../stock-catalog'

export type { WatchStock } from '../stock-catalog'

export function Watchlist({ stocks, mutedAnomalies, onChange, onAlerts }: {
  stocks: WatchStock[]
  mutedAnomalies: ReadonlySet<string>
  onAlerts: (symbol: string) => void
  onChange: (stocks: WatchStock[]) => void
}) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [catalog, setCatalog] = useState<WatchStock[]>()
  const [remote, setRemote] = useState<{ term: string; rows: WatchStock[] | null }>()
  const [retry, setRetry] = useState(0)
  const input = useRef<HTMLInputElement>(null)
  const toggle = useRef<HTMLButtonElement>(null)
  const container = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    input.current?.focus()
    const close = (event: PointerEvent) => {
      if (!container.current?.contains(event.target as Node)) setOpen(false)
    }
    document.addEventListener('pointerdown', close)
    return () => document.removeEventListener('pointerdown', close)
  }, [open])

  useEffect(() => {
    if (!open) return
    let active = true
    void loadCatalog().then((rows) => {
      if (active) setCatalog(rows)
    })
    return () => { active = false }
  }, [open])

  const term = query.trim().toLowerCase()
  useEffect(() => {
    if (!open || !term || catalog) return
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
  }, [open, term, catalog, stocks.length, retry])

  const rows = catalog ?? (remote?.term === term ? remote.rows : undefined)
  const suggestions = useMemo(() => term && rows ? stockSuggestions(rows, stocks, term) : [], [rows, stocks, term])

  function add(stock: WatchStock) {
    onChange([...stocks, { ...stock, addedAt: new Date().toISOString() }])
    setQuery('')
  }

  return <div className="watchlist" ref={container} onKeyDown={(event) => {
    if (event.key === 'Escape') {
      setOpen(false)
      toggle.current?.focus()
    }
  }}>
    <button type="button" ref={toggle} className="watchlist-toggle" aria-label="配置自选股" aria-expanded={open}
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
      <div className="watchlist-title">自选股</div>
      <input ref={input} aria-label="自选股搜索" autoComplete="off" onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return
        if (event.key === 'ArrowDown') container.current?.querySelector<HTMLButtonElement>('.watchlist-results button')?.focus()
        if (event.key === 'Enter' && suggestions[0]) add(suggestions[0])
      }} placeholder="输入代码或名称" value={query}
        onChange={(event) => setQuery(event.target.value)} />
      {rows === null ? <button className="watchlist-retry" type="button" onClick={() => {
        setRemote(undefined)
        setRetry(retry + 1)
      }}>查询失败，点击重试</button>
        : rows && term && !suggestions.length ? <span className="watchlist-hint">没有匹配的股票</span> : null}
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
                <span>{stock.name}</span><span>{stock.symbol.slice(2)}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      <ul className="watchlist-selected">{stocks.map(stock => {
        const muted = mutedAnomalies.has(stock.symbol)
        const alertLabel = `配置 ${stock.name} 报警（异动提醒已${muted ? '关闭' : '开启'}）`
        return <li key={stock.symbol}>
          <StockName symbol={stock.symbol} name={stock.name} className="watched-name" />
          <small>{stock.symbol.slice(2)}</small>
          <button type="button" aria-label={alertLabel} title={alertLabel} aria-haspopup="dialog" onClick={() => {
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
          <button type="button" aria-label={`删除 ${stock.name}`} onClick={() => onChange(stocks.filter((item) => item.symbol !== stock.symbol))}>×</button>
        </li>
      })}</ul>
    </div>
  </div>
}
