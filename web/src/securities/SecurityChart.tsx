import { analysisEnabled } from '../analysis/tasks'
import { StockChartViews } from './StockChartViews'
import { chartTitles, copy } from '../copy'
import { HelpIcon } from '../ui/Icon'
import { ProfilePlaceholder } from '../charts/ProfilePlaceholder'
import { ChartHelp } from '../charts/ChartHelp'
import type { SecurityRef } from '../contract'
import { lazy, Suspense, createContext, use, useEffectEvent, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { addToWatchlist } from './security-catalog'
import { ConfirmButton } from '../ui/ConfirmButton'
import { readCandles } from './security-series'
import { SecurityCandles } from '../charts/SecurityCandles'
import { useResource } from '../use-json'
import '../styles/security-chart.css'

const StockAnalysis = lazy(() => import('../analysis/StockAnalysis'))
const PriceProfile = lazy(() => import('../charts/PriceProfile'))

type Target = SecurityRef & { anchor: HTMLButtonElement; fromRow: boolean; x: number; y: number }
const OpenChart = createContext<(target: Target) => void>(() => {})

type SecurityNameProps = SecurityRef & {
  tabIndex?: number
  description?: string
  className?: string
  children?: ReactNode
}

export function SecurityName({ symbol, name, kind, className = '', tabIndex, description, children }: SecurityNameProps) {
  const open = use(OpenChart)
  function openChart(event: React.MouseEvent<HTMLButtonElement>) {
    const anchor = event.currentTarget
    const rect = anchor.getBoundingClientRect()
    const fromRow = event.detail === 0 && !!anchor.closest('li:focus')
    if (!fromRow) anchor.focus({ preventScroll: true })
    open({
      symbol,
      name,
      kind,
      anchor,
      fromRow,
      x: event.detail ? event.clientX : rect.left,
      y: event.detail ? event.clientY : rect.bottom,
    })
  }

  return (
    <button
      type='button'
      tabIndex={tabIndex}
      className={`security-name ${className}`}
      aria-haspopup='dialog'
      aria-label={`${name} ${chartTitles.candles}`}
      aria-description={description}
      onClick={openChart}
    >
      {children ?? name}
    </button>
  )
}

type WatchActions = {
  watchlist: SecurityRef[]
  onChange: (watchlist: SecurityRef[]) => void
  onRemove: (target: SecurityRef, deleteRules: boolean) => void
  hasRules: (symbol: string) => boolean
}

const WatchContext = createContext<WatchActions | null>(null)

export function SecurityCharts({ children, ...actions }: WatchActions & { children: ReactNode }) {
  const [target, setTarget] = useState<Target>()
  return (
    <OpenChart value={setTarget}>
      <WatchContext value={actions}>
        {children}
        {target && <SecurityChart key={target.symbol} target={target} close={setTarget} />}
      </WatchContext>
    </OpenChart>
  )
}

function WatchButton({ target }: { target: SecurityRef }) {
  const { watchlist, onChange } = use(WatchContext)!
  const watched = watchlist.some(security => security.symbol === target.symbol)
  const icon = (
    <svg
      width='16'
      height='16'
      viewBox='0 0 16 16'
      fill='none'
      stroke='currentColor'
      strokeWidth='1.8'
      strokeLinecap='round'
      aria-hidden='true'
    >
      <path d={watched ? 'M2 8h12' : 'M2 8h12M8 2v12'} />
    </svg>
  )

  if (!watched)
    return (
      <button type='button' aria-label={copy.addWatch} title={copy.addWatch} onClick={() => onChange(addToWatchlist(watchlist, target))}>
        {icon}
      </button>
    )

  return <RemoveWatchButton target={target}>{icon}</RemoveWatchButton>
}

export function RemoveWatchButton({ target, children }: { target: SecurityRef; children: ReactNode }) {
  const { onRemove, hasRules } = use(WatchContext)!
  const configured = hasRules(target.symbol)
  return (
    <ConfirmButton
      className='security-watch'
      label={`将${target.name}移出自选`}
      question={`将「${target.name}」移出自选？`}
      alternative={configured ? { label: copy.removeWatch, action: () => onRemove(target, false) } : undefined}
      confirm={configured ? copy.removeWithRules : copy.removeWatch}
      onConfirm={() => onRemove(target, configured)}
    >
      {children}
    </ConfirmButton>
  )
}

function SecurityChart({ target, close }: { target: Target; close: (value?: undefined) => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [analysis, setAnalysis] = useState(false)
  const analysisEntry = useRef<HTMLButtonElement>(null)
  const [help, setHelp] = useState(false)
  const showingHelp = useEffectEvent(() => help)
  // Opening from a focused row lets the native modal restore that row on close.
  const [expanded, setExpanded] = useState(target.fromRow)
  const { data: rows, retry } = useResource(target.symbol, readCandles)
  const [view, setView] = useState<'initial' | 'candles' | 'profile'>('initial')
  const profile = view === 'profile'
  const topic = profile ? 'profile' : 'candles'
  const title = chartTitles[topic]
  const [selected, select] = useState<string>()

  function changeView(next: typeof topic) {
    if (next === topic) return
    if (view === 'initial') setExpanded(true)
    setView(next)
  }

  useLayoutEffect(() => {
    const box = dialog.current!
    if (expanded) {
      box.showModal()
      return () => box.close()
    }
    // A preview launched from a modal must join the top layer to remain interactive.
    const fromDialog = target.anchor.closest('dialog:modal')
    if (fromDialog) box.showModal()
    else box.open = true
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
      if (showingHelp()) return false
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
      if (fromDialog && event.target === box) {
        const rect = box.getBoundingClientRect()
        if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) close()
      }
    }
    function escape(event: KeyboardEvent) {
      if (!showingHelp() && !fromDialog && !event.defaultPrevented && event.key === 'Escape' && !box.querySelector(':popover-open')) close()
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

  useLayoutEffect(() => {
    if (analysis) dialog.current?.focus()
    else analysisEntry.current?.focus()
  }, [analysis])

  const resizeLabel = expanded ? '缩小' : '放大'
  return (
    <dialog
      ref={dialog}
      className='security-chart'
      data-expanded={expanded}
      data-analysis={analysis}
      aria-label={analysis ? `${target.name} ${chartTitles.analysis}` : `${target.name} ${title}`}
      onCancel={event => {
        if (event.target !== event.currentTarget) return
        if (!analysis) return close()
        event.preventDefault()
        setAnalysis(false)
      }}
    >
      {help && <ChartHelp topic={topic} onClose={() => setHelp(false)} />}
      {analysis && (
        <Suspense fallback={<div role='status'>加载分析…</div>}>
          <StockAnalysis target={target} onClose={() => setAnalysis(false)} />
        </Suspense>
      )}
      <section hidden={analysis}>
        <header className='security-heading'>
          <strong className='security-name-text'>{target.name}</strong>
          <span>
            {target.symbol.slice(2)}
            {target.kind === 'etf' && ` · ${chartTitles.candles}`}
          </span>
          {target.kind === 'stock' && <StockChartViews value={topic} onChange={changeView} />}
          {target.kind === 'stock' && analysisEnabled && (
            <button
              className='analysis-entry'
              title={chartTitles.analysis}
              onClick={event => {
                analysisEntry.current = event.currentTarget
                setExpanded(true)
                setAnalysis(true)
              }}
            >
              {chartTitles.analysis}
            </button>
          )}
          <WatchButton target={target} />
          <button aria-label={copy.chartHelp} title={copy.chartHelp} aria-haspopup='dialog' onClick={() => setHelp(true)}>
            <HelpIcon />
          </button>
          <button className='security-resize' aria-label={resizeLabel} title={resizeLabel} onClick={() => setExpanded(!expanded)}>
            <svg
              width='16'
              height='16'
              viewBox='0 0 24 24'
              fill='none'
              stroke='currentColor'
              strokeWidth='2'
              strokeLinecap='round'
              strokeLinejoin='round'
              aria-hidden='true'
            >
              <path d={expanded ? 'M9 3v6H3m12-6v6h6M9 21v-6H3m12 6v-6h6' : 'M3 9V3h6m6 0h6v6M3 15v6h6m6 0h6v-6'} />
            </svg>
          </button>
          <button aria-label={`关闭${title}`} onClick={() => close()}>
            ×
          </button>
        </header>
        <div hidden={profile}>
          {rows?.length ? (
            <SecurityCandles
              kind={target.kind}
              candles={rows}
              expanded={expanded}
              selected={selected ?? rows.at(-1)!.date}
              onSelect={select}
            />
          ) : (
            <div role='status'>
              {rows !== undefined ? (
                <>
                  {copy.candlesUnavailable}
                  <button onClick={retry}>{copy.retry}</button>
                </>
              ) : (
                copy.loading
              )}
            </div>
          )}
        </div>
        {view !== 'initial' && (
          <div hidden={!profile}>
            <Suspense
              fallback={
                <div className='price-profile'>
                  <ProfilePlaceholder />
                </div>
              }
            >
              <PriceProfile symbol={target.symbol} />
            </Suspense>
          </div>
        )}
      </section>
    </dialog>
  )
}
