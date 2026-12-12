import { useEffect, useMemo, useRef, useState } from 'react'

export type WatchStock = { symbol: string; name: string }

export function Watchlist({ stocks, onChange }: {
  stocks: WatchStock[]
  onChange: (stocks: WatchStock[]) => void
}) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [catalog, setCatalog] = useState<WatchStock[]>()
  const [failed, setFailed] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const toggle = useRef<HTMLButtonElement>(null)
  const container = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const close = (event: PointerEvent) => {
      if (!container.current?.contains(event.target as Node)) setOpen(false)
    }
    document.addEventListener('pointerdown', close)
    return () => document.removeEventListener('pointerdown', close)
  }, [open])

  async function loadStocks() {
    setFailed(false)
    try {
      const response = await fetch('/api/stocks')
      if (!response.ok) throw new Error('Stock list unavailable')
      setCatalog(await response.json() as WatchStock[])
    } catch {
      setFailed(true)
    }
  }

  const term = query.trim().toLowerCase()
  const suggestions = useMemo(() => {
    if (!term || !catalog) return []
    const selected = new Set(stocks.map((stock) => stock.symbol))
    return catalog.filter(({ symbol, name }) =>
      !selected.has(symbol) && (symbol.includes(term) || name.toLowerCase().includes(term)),
    ).slice(0, 8)
  }, [catalog, stocks, term])

  function add(stock: WatchStock) {
    onChange([...stocks, stock])
    setQuery('')
    input.current?.focus()
  }

  return <div className="watchlist" ref={container} onKeyDown={(event) => {
    if (event.key === 'Escape') {
      setOpen(false)
      toggle.current?.focus()
    }
  }}>
    <button type="button" ref={toggle} className="watchlist-toggle" aria-label="配置自选股" aria-expanded={open}
      onClick={() => {
        setOpen(!open)
        if (!open) void loadStocks()
      }}>
      <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"
        strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M3 7h4m4 0h10M3 17h10m4 0h4" />
        <circle cx="9" cy="7" r="2.5" /><circle cx="15" cy="17" r="2.5" />
      </svg>
    </button>
    {open && <div className="watchlist-popover">
      <label htmlFor="watchlist-search">自选股</label>
      <input ref={input} id="watchlist-search" autoFocus autoComplete="off" onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return
        if (event.key === 'ArrowDown') container.current?.querySelector<HTMLButtonElement>('.watchlist-results button')?.focus()
        if (event.key === 'Enter' && suggestions[0]) add(suggestions[0])
      }} placeholder="输入代码或名称" value={query}
        onChange={(event) => setQuery(event.target.value)} />
      {failed ? <button className="watchlist-retry" type="button" onClick={() => { void loadStocks() }}>加载失败，点击重试</button>
        : !catalog ? <span className="watchlist-hint">正在加载股票列表…</span>
          : term && !suggestions.length ? <span className="watchlist-hint">没有匹配的股票</span> : null}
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
      <ul className="watchlist-selected">{stocks.map((stock) =>
        <li key={stock.symbol}><span className="watched-name">{stock.name} <small>{stock.symbol.slice(2)}</small></span>
          <button type="button" aria-label={`删除 ${stock.name}`} onClick={() => onChange(stocks.filter((item) => item.symbol !== stock.symbol))}>×</button></li>,
      )}</ul>
    </div>}
  </div>
}
