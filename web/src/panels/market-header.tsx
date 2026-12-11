import { useEffect, useRef, useState } from 'react'
import type { MarketSnapshot } from '../contract'
import { copy } from '../copy'
import { MarketClock } from './market-clock'
import '../styles/clock.css'

const phaseLabels: Record<MarketSnapshot['phase'], string> = {
  preopen: copy.header.marketStatus.preMarket,
  open: copy.header.marketStatus.trading,
  break: copy.header.marketStatus.middayBreak,
  closed: copy.header.marketStatus.closed,
  unknown: copy.status.waiting,
}

export type Theme = keyof typeof copy.controls.themes
export type Layout = keyof typeof copy.controls.modes

export function MarketHeader({
  snapshot,
  demo,
  connection,
  theme,
  onThemeChange,
  layout,
  onLayoutChange,
}: {
  snapshot?: MarketSnapshot
  demo: boolean
  connection: 'connecting' | 'connected' | 'reconnecting'
  theme: Theme
  onThemeChange: (theme: Theme) => void
  layout: Layout
  onLayoutChange: (layout: Layout) => void
}) {
  const [open, setOpen] = useState<'hover' | 'pinned' | null>(null)
  const headerRef = useRef<HTMLElement>(null)
  const buttonRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (!open) return

    const closeOutside = (event: PointerEvent) => {
      if (event.target instanceof Node && !headerRef.current?.contains(event.target)) {
        setOpen(null)
      }
    }
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (headerRef.current?.contains(document.activeElement)) buttonRef.current?.focus()
        setOpen(null)
      }
    }
    document.addEventListener('pointerdown', closeOutside)
    document.addEventListener('keydown', closeOnEscape)
    return () => {
      document.removeEventListener('pointerdown', closeOutside)
      document.removeEventListener('keydown', closeOnEscape)
    }
  }, [open])

  const isDemo = snapshot?.demo || demo
  const status = isDemo ? copy.status.demo : snapshot ? phaseLabels[snapshot.phase] : copy.status.waiting

  return (
    <header
      ref={headerRef}
      className="market-header"
      onPointerEnter={(event) => {
        if (event.pointerType === 'mouse') setOpen((current) => current ?? 'hover')
      }}
      onPointerLeave={() => {
        const active = document.activeElement
        if (active !== buttonRef.current && headerRef.current?.contains(active)) return
        setOpen((current) => current === 'hover' ? null : current)
      }}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setOpen(null)
      }}
    >
      <button
        ref={buttonRef}
        type="button"
        className="market-clock"
        aria-controls="clock-options"
        aria-expanded={open !== null}
        onClick={() => setOpen((current) => current === 'pinned' ? null : 'pinned')}
      >
        <span className="clock-display">
          <MarketClock snapshot={snapshot} demo={isDemo} />
          {connection === 'reconnecting'
            ? <span className="clock-warning">行情重连中</span>
            : <span className="clock-status">{status}</span>}
        </span>
      </button>

      <div id="clock-options" className="clock-options" hidden={!open}>
        <h1 className="clock-brand">
          <svg viewBox="0 0 18 18" aria-hidden="true">
            <path d="M2 13l4-5 3 3 6-7m-4 0h4v4" fill="none" stroke="currentColor"
              strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.6" />
          </svg>
          {copy.header.brand}
        </h1>
        <fieldset>
          <legend>{copy.controls.modeLabel}</legend>
          {Object.entries(copy.controls.modes).map(([value, label]) => (
            <label key={value}>
              <input type="radio" name="dashboard-layout" checked={layout === value}
                onChange={() => onLayoutChange(value as Layout)} />
              {label}
            </label>
          ))}
        </fieldset>
        <fieldset>
          <legend>{copy.controls.themeLabel}</legend>
          {Object.entries(copy.controls.themes).map(([value, label]) => (
            <label key={value}>
              <input type="radio" name="dashboard-theme" checked={theme === value}
                onChange={() => onThemeChange(value as Theme)} />
              {label}
            </label>
          ))}
        </fieldset>
      </div>
    </header>
  )
}
