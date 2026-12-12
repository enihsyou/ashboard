import { createContext, use, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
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

export function StockCharts({ children }: { children: ReactNode }) {
  const [target, setTarget] = useState<Target>()
  return <OpenChart value={setTarget}>
    {children}
    {target && <StockChart key={target.symbol} target={target} close={setTarget} />}
  </OpenChart>
}

function StockChart({ target, close }: { target: Target; close: (value?: undefined) => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [expanded, setExpanded] = useState(false)
  const [rows, setRows] = useState<StockCandle[] | null>()
  const [selected, select] = useState<string>()
  const [retry, setRetry] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    void fetch(`/api/stocks/${target.symbol}/candles`, { signal: controller.signal })
      .then(async response => response.ok ? await response.json() as StockCandle[] : null)
      .then(data => setRows(data?.length ? data : null))
      .catch(() => { if (!controller.signal.aborted) setRows(null) })
    return () => controller.abort()
  }, [target.symbol, retry])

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
    aria-label={`${target.name} 日 K 线`} onCancel={() => close()}
    onClick={event => { if (event.target === event.currentTarget) close() }}>
    <section>
      <header>
        <strong>{target.name}</strong>
        <span>{target.symbol.slice(2)} · 日 K</span>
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
      {rows ? <ReviewCandles candles={rows} expanded={expanded}
        selected={selected ?? rows.at(-1)!.date} onSelect={select} />
        : <div role="status">{rows === null ? <>日 K 暂不可用
          <button onClick={() => { setRows(undefined); setRetry(retry + 1) }}>重试</button>
        </> : '加载中…'}</div>}
    </section>
  </dialog>
}
