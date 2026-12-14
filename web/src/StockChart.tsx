import { createContext, use, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { addWatchStock, type WatchStock } from './stock-catalog'
import { usePopoverDismiss } from './use-popover-dismiss'
import { useJson } from './use-json'
import { ReviewCandles } from './charts/ReviewCandles'
import type { StockCandle } from './contract'
import './styles/stock-chart.css'

type Stock = { symbol: string; name: string }
type Target = Stock & { anchor: HTMLButtonElement; x: number; y: number }
const OpenChart = createContext<(target: Target) => void>(() => {})

export function StockName({ symbol, name, className = '' }: Stock & { className?: string }) {
  const open = use(OpenChart)
  return <button type="button" className={`stock-name ${className}`} aria-haspopup="dialog"
    aria-label={`${name} 日 K 线`} onClick={event => {
      const anchor = event.currentTarget
      const rect = anchor.getBoundingClientRect()
      anchor.focus({ preventScroll: true })
      open({ symbol, name, anchor, x: event.detail ? event.clientX : rect.left,
        y: event.detail ? event.clientY : rect.bottom })
    }}>{name}</button>
}

type WatchActions = {
  watchlist: WatchStock[]
  onChange: (stocks: WatchStock[]) => void
  hasRules: (symbol: string) => boolean
}

export function StockCharts({ children, ...actions }: WatchActions & { children: ReactNode }) {
  const [target, setTarget] = useState<Target>()
  return <OpenChart value={setTarget}>
    {children}
    {target && <StockChart key={target.symbol} target={target} close={setTarget} {...actions} />}
  </OpenChart>
}

function WatchButton({ target, watchlist, onChange, hasRules }: WatchActions & { target: Stock }) {
  const root = useRef<HTMLDivElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  const [confirming, setConfirming] = useState(false)
  const watched = watchlist.some(stock => stock.symbol === target.symbol)
  const label = watched ? '移出自选' : '加入自选'
  usePopoverDismiss(confirming, root, () => setConfirming(false))

  function cancel() {
    setConfirming(false)
    button.current?.focus({ preventScroll: true })
  }

  return <div className="stock-watch" ref={root} onKeyDown={event => {
    if (confirming && event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      cancel()
    }
  }} onBlur={event => {
    if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setConfirming(false)
  }}>
    <button type="button" ref={button} aria-label={label} title={label}
      aria-expanded={watched ? confirming : undefined} aria-haspopup={watched ? 'dialog' : undefined}
      onClick={() => {
        if (watched) setConfirming(!confirming)
        else onChange(addWatchStock(watchlist, target))
      }}>
      <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor"
        strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
        <path d={watched ? 'M2 8h12' : 'M2 8h12M8 2v12'} />
      </svg>
    </button>
    {watched && confirming && <div className="stock-watch-confirm" role="dialog" aria-label="确认移出自选">
      <p>将「{target.name}」移出自选？</p>
      {hasRules(target.symbol) && <small>该股的报警规则也会删除。</small>}
      <div>
        <button type="button" autoFocus onClick={cancel}>取消</button>
        <button type="button" onClick={() => {
          cancel()
          onChange(watchlist.filter(stock => stock.symbol !== target.symbol))
        }}>确认移出</button>
      </div>
    </div>}
  </div>
}

function StockChart({ target, close, ...actions }: WatchActions & { target: Target; close: (value?: undefined) => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [expanded, setExpanded] = useState(false)
  const { data: rows, retry } = useJson<StockCandle[]>(`/api/stocks/${target.symbol}/candles`)
  const [selected, select] = useState<string>()

  useLayoutEffect(() => {
    const box = dialog.current!
    if (expanded) {
      box.showModal()
      return () => box.close()
    }
    // Non-modal preview keeps keyboard focus on the triggering stock.
    box.open = true
    function position() {
      const x = target.x + 10 + box.offsetWidth <= innerWidth ? target.x + 10 : target.x - box.offsetWidth - 10
      const detail = target.anchor.closest('.rank-row')?.querySelector('.rank-detail')?.getBoundingClientRect()
      const overlap = detail && detail.right > x && detail.left < x + box.offsetWidth
      const below = overlap ? Math.max(target.y, detail.bottom) : target.y
      const above = overlap ? Math.min(target.y, detail.top) : target.y
      const y = below + 8 + box.offsetHeight <= innerHeight ? below + 8 : above - box.offsetHeight - 8
      box.style.left = Math.max(6, Math.min(x, innerWidth - box.offsetWidth - 6)) + 'px'
      box.style.top = Math.max(6, Math.min(y, innerHeight - box.offsetHeight - 6)) + 'px'
    }
    position()
    const observer = new ResizeObserver(position)
    observer.observe(box)
    window.addEventListener('resize', position)
    let timer: number | undefined
    function outside(event: Event) {
      const node = event.target as Node
      return !box.contains(node) && !target.anchor.contains(node)
    }
    function track(event: PointerEvent) {
      if (event.pointerType !== 'mouse') return
      if (!outside(event)) {
        clearTimeout(timer)
        timer = undefined
      } else if (timer === undefined) timer = window.setTimeout(close, 800)
    }
    function dismiss(event: PointerEvent) {
      if (outside(event)) close()
    }
    function escape(event: KeyboardEvent) {
      if (event.key === 'Escape') close()
    }
    document.addEventListener('pointerover', track)
    document.documentElement.addEventListener('pointerleave', track)
    document.addEventListener('pointerdown', dismiss)
    document.addEventListener('keydown', escape)
    return () => {
      clearTimeout(timer)
      observer.disconnect()
      window.removeEventListener('resize', position)
      document.removeEventListener('pointerover', track)
      document.documentElement.removeEventListener('pointerleave', track)
      document.removeEventListener('pointerdown', dismiss)
      document.removeEventListener('keydown', escape)
      box.close()
      box.style.left = box.style.top = ''
    }
  }, [target, expanded, close])

  const resizeLabel = expanded ? '缩小' : '放大'
  return <dialog ref={dialog} className="stock-chart" data-expanded={expanded}
    aria-label={`${target.name} 日 K 线`} onCancel={() => close()}>
    <section>
      <header>
        <strong>{target.name}</strong>
        <span>{target.symbol.slice(2)} · 日 K</span>
        <WatchButton target={target} {...actions} />
        <button className="stock-resize" aria-label={resizeLabel} title={resizeLabel}
          onClick={() => setExpanded(!expanded)}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor"
            strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d={expanded
              ? 'M9 3v6H3m12-6v6h6M9 21v-6H3m12 6v-6h6'
              : 'M3 9V3h6m6 0h6v6M3 15v6h6m6 0h6v-6'} />
          </svg>
        </button>
        <button aria-label="关闭日 K 线" onClick={() => close()}>×</button>
      </header>
      {rows?.length ? <ReviewCandles candles={rows} expanded={expanded}
        selected={selected ?? rows.at(-1)!.date} onSelect={select} />
        : <div role="status">{rows !== undefined ? <>日 K 暂不可用
          <button onClick={retry}>重试</button>
        </> : '加载中…'}</div>}
    </section>
  </dialog>
}
