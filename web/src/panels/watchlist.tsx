import { copy } from '../copy'
import { analysisEnabled, watchAnalyses } from '../analysis/tasks'
import '../analysis/ring.css'
import { alertSettings, useOpenDialog } from '../dashboard-dialog'
import { Icon } from '../ui/Icon'
import type { SecurityRef } from '../contract'
import { OverlayScrollbar } from '../ui/OverlayScrollbar'
import { availableTypes } from '../alerts/anomaly-types'
import type { Rule } from '../alerts/alert-book'
import { AnomalyFilter } from './anomaly-filter'
import { WatchlistImport } from './watchlist-import'
import { RemoveWatchButton, SecurityName } from '../securities/SecurityChart'
import { useEffect, useRef, useState } from 'react'
import { usePopoverDismiss } from '../ui/use-popover-dismiss'
import { SecurityPicker } from '../securities/SecurityPicker'
import { useSecuritySearch } from '../securities/use-security-search'
import { type WatchCategory, watchCategory, addToWatchlist } from '../securities/security-catalog'

const categories = [
  { value: 'all', label: '全部' },
  { value: 'stock', label: '股票' },
  { value: 'etf', label: 'ETF' },
] as const

/** 作为名称容器的 ref 使用，按容器与首个子元素的实测宽度压缩文字，卸载时停止观察。 */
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

function WatchName({ name, status }: { name: string; status?: string }) {
  return (
    <span className='watch-label' data-analyzing={!!status} title={status ? name + ' · ' + status : name}>
      <span className='watch-name security-name-text' ref={fitWatchName}>
        <span>{name}</span>
      </span>
    </span>
  )
}

function WatchCode({ symbol, kind }: SecurityRef) {
  return (
    <span className='watch-code'>
      {kind === 'etf' && (
        <svg role='img' aria-label='ETF' width='18' height='18' viewBox='0 0 20 20'>
          <rect width='20' height='20' rx='4' fill='currentColor' opacity='.14' />
          <path
            d='M6 4H3v12h3M3 10h3M8 4h4m-2 0v12M17 4h-3v12m0-6h3'
            stroke='currentColor'
            strokeWidth='1.6'
            strokeLinecap='square'
            fill='none'
          />
        </svg>
      )}
      {symbol.slice(2)}
    </span>
  )
}

export function Watchlist({
  hidden,
  watchlist,
  anomalyRules,
  onChange,
}: {
  hidden: string[]
  watchlist: SecurityRef[]
  anomalyRules: ReadonlyMap<string, Rule>
  onChange: (watchlist: SecurityRef[]) => void
}) {
  const openDialog = useOpenDialog()
  const [open, setOpen] = useState(false)
  const [filterTab, setFilterTab] = useState<WatchCategory>('all')
  const [inferred, setInferred] = useState<ReturnType<typeof watchCategory>>()
  const category = inferred ?? filterTab
  const search = useSecuritySearch({ enabled: open, exclude: watchlist, category })
  const { selected, query } = search
  const [analyzing, showAnalyses] = useState<Set<string>>()
  const hasStocks = open && selected.some(item => item.kind === 'stock')
  const input = useRef<HTMLInputElement>(null)
  const toggle = useRef<HTMLButtonElement>(null)
  const container = useRef<HTMLDivElement>(null)

  usePopoverDismiss(open, container, () => setOpen(false))

  useEffect(() => {
    if (hasStocks && analysisEnabled) return watchAnalyses(showAnalyses)
  }, [hasStocks])

  useEffect(() => {
    if (open) input.current?.focus()
  }, [open])

  function dismissWatchlist() {
    setOpen(false)
    toggle.current?.focus()
  }

  function openAlerts(symbol: string) {
    dismissWatchlist()
    openDialog(alertSettings(symbol))
  }

  function add(security: SecurityRef) {
    onChange(addToWatchlist(watchlist, security))
    if (filterTab !== 'all') setFilterTab(category)
  }

  function closeOnEscape(event: React.KeyboardEvent<HTMLDivElement>) {
    if (open && event.key === 'Escape' && !event.nativeEvent.isComposing) {
      event.preventDefault()
      dismissWatchlist()
    }
  }

  return (
    <div
      className='watchlist'
      ref={container}
      onBlur={event => {
        if (event.relatedTarget?.closest('.dashboard-frame') && !event.currentTarget.contains(event.relatedTarget)) setOpen(false)
      }}
      onKeyDown={closeOnEscape}
    >
      <button
        type='button'
        ref={toggle}
        className='watchlist-toggle'
        aria-label={`配置${copy.anomalyTypes}和${copy.watchlist}`}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <Icon size={17}>
          <path d='M3 7h4m4 0h10M3 17h10m4 0h4' />
          <circle cx='9' cy='7' r='2.5' />
          <circle cx='15' cy='17' r='2.5' />
        </Icon>
      </button>
      <div className='watchlist-popover' data-open={open} inert={!open}>
        <AnomalyFilter hidden={hidden} onOpen={() => openAlerts('marketAnomalies')} />
        <div className='watchlist-title'>
          <span>{copy.watchlist}</span>
          <WatchlistImport watchlist={watchlist} onChange={onChange} onOpen={dismissWatchlist} />
        </div>
        <SecurityPicker
          label={`${copy.watchlist}搜索`}
          inline
          inputRef={input}
          search={search}
          onSelect={add}
          onQuery={text => setInferred(watchCategory(text))}
        >
          <select
            aria-label='自选分类'
            value={category}
            onChange={event => {
              setFilterTab(categories[event.target.selectedIndex]!.value)
              setInferred(undefined)
              input.current?.focus()
            }}
          >
            {categories.map(({ value, label }) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </SecurityPicker>
        {query.trim() && selected.length > 0 && (
          <span className='watchlist-hint' role='status'>
            {copy.watched}
          </span>
        )}
        <ul className='watchlist-selected'>
          {selected.map(security => {
            const etf = security.kind === 'etf'
            const status = !etf && analyzing?.has(security.symbol) ? 'AI 分析中' : undefined
            const rule = anomalyRules.get(security.symbol)
            const { count, total } = availableTypes(hidden, rule?.excludedTypes)
            const muted = !etf && (rule?.enabled === false || !count)
            const mode = muted ? '已关闭' : count < total ? `已选 ${count} 种` : '全部开启'
            const alertLabel = etf ? `配置 ${security.name} ETF 报警` : `配置 ${security.name} 异动（即时提醒${mode}）`
            return (
              <li key={security.symbol}>
                <SecurityName {...security} className='watched-name' description={status}>
                  <WatchName name={security.name} status={status} />
                </SecurityName>
                <WatchCode {...security} />
                <button
                  type='button'
                  data-custom={!muted && count < total}
                  aria-label={alertLabel}
                  title={alertLabel}
                  aria-haspopup='dialog'
                  onClick={() => openAlerts(security.symbol)}
                >
                  <Icon size={16}>
                    {muted ? (
                      <path d='M12 4a5 5 0 0 0-6 5c0 5-2 5-2 8h16c0-2-2-3-2-7M10 20a2.5 2.5 0 0 0 4 0M15 2h6l-6 6h6' />
                    ) : (
                      <path d='M6 9a6 6 0 0 1 12 0c0 5 2 6 2 8H4c0-2 2-3 2-8ZM10 20a2.5 2.5 0 0 0 4 0' />
                    )}
                  </Icon>
                </button>
                <RemoveWatchButton target={security}>×</RemoveWatchButton>
              </li>
            )
          })}
        </ul>
        <OverlayScrollbar />
      </div>
    </div>
  )
}
