import { useEffect, useRef, useState } from 'react'
import { copy } from '../copy'
import favicon from '../favicon.svg?no-inline'
import { MarketClock } from './market-clock'
import '../styles/clock.css'

export type Theme = keyof typeof copy.controls.themes
export type Layout = keyof typeof copy.controls.modes

export function MarketHeader({
  connection,
  theme,
  onThemeChange,
  layout,
  onLayoutChange,
}: {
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
        if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setOpen(null)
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
          <MarketClock connection={connection} />
        </span>
      </button>

      <div id="clock-options" className="clock-options" data-open={!!open} inert={!open}>
        <h1 className="clock-brand">
          <img src={favicon} width="20" height="20" alt="" />
          {copy.header.brand}
        </h1>
        <fieldset>
          <legend>{copy.controls.modeLabel}</legend>
          {Object.entries(copy.controls.modes).map(([value, label]) => (
            <label key={value}>
              <input type="radio" name="dashboard-layout" checked={layout === value}
                onChange={() => onLayoutChange(value as Layout)} />
              <span>{label}</span>
            </label>
          ))}
        </fieldset>
        <fieldset>
          <legend>{copy.controls.themeLabel}</legend>
          {Object.entries(copy.controls.themes).map(([value, label]) => (
            <label key={value}>
              <input type="radio" name="dashboard-theme" checked={theme === value}
                onChange={() => onThemeChange(value as Theme)} />
              <span>{label}</span>
            </label>
          ))}
        </fieldset>
      </div>
    </header>
  )
}
