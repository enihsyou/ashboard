import { useEffect, useRef, useState } from 'react'
import { copy } from '../copy'
import { clearMarketCache } from '../market-cache'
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
  voice,
  speed,
  onVoiceChange,
  onSpeedChange,
  onAlerts,
  onSimulate,
}: {
  connection: 'connecting' | 'connected' | 'reconnecting'
  theme: Theme
  onThemeChange: (theme: Theme) => void
  layout: Layout
  onLayoutChange: (layout: Layout) => void
  voice: boolean
  speed: number
  onVoiceChange: (value: boolean) => void
  onSpeedChange: (value: number) => void
  onAlerts: () => void
  onSimulate: () => void
}) {
  const [open, setOpen] = useState(false)
  const headerRef = useRef<HTMLElement>(null)
  const buttonRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (!open) return

    const closeOutside = (event: PointerEvent) => {
      if (event.target instanceof Node && !headerRef.current?.contains(event.target)) {
        setOpen(false)
      }
    }
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (headerRef.current?.contains(document.activeElement)) buttonRef.current?.focus()
        setOpen(false)
      }
    }
    document.addEventListener('pointerdown', closeOutside)
    document.addEventListener('keydown', closeOnEscape)
    return () => {
      document.removeEventListener('pointerdown', closeOutside)
      document.removeEventListener('keydown', closeOnEscape)
    }
  }, [open])

  function runAction(action: () => void) {
    setOpen(false)
    buttonRef.current?.focus()
    action()
  }

  return (
    <header
      ref={headerRef}
      className="market-header"
      onBlur={(event) => {
        if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setOpen(false)
      }}
    >
      <div className="market-clock">
        <span className="clock-display">
          <MarketClock connection={connection} />
        </span>
        <h1 className="clock-brand">
          <img src={favicon} width="22" height="22" alt="" />
          {copy.header.brand}
        </h1>
        <button
          ref={buttonRef}
          type="button"
          className="clock-settings"
          aria-label="看板设置"
          aria-controls="clock-options"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor"
            strokeWidth="1.7" strokeLinejoin="round" aria-hidden="true">
            <path d="m10 2-.6 2.4-2 .9-2.2-1.2-2 3.5L5 9.4v2.3L3 13.4l2 3.5 2.4-.7 2 1.2.6 2.6h4l.6-2.6 2-1.2 2.4.7 2-3.5-2-1.7V9.4l1.8-1.8-2-3.5-2.2 1.2-2-.9L14 2Z" transform="translate(0 1)" />
            <circle cx="12" cy="12" r="3.2" />
          </svg>
        </button>
      </div>

      <div id="clock-options" className="clock-options" data-open={open} inert={!open}>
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
        <label className="clock-voice">
          语音播报
          <input type="checkbox" role="switch" checked={voice}
            onChange={(event) => onVoiceChange(event.currentTarget.checked)} />
        </label>
        <label className="clock-speed">
          语速
          <input type="range" min={0.75} max={2.5} step={0.05} value={speed}
            aria-label="播报语速" aria-valuetext={`${speed} 倍`}
            onChange={(event) => onSpeedChange(event.currentTarget.valueAsNumber)} />
          <span>{speed.toFixed(2)}×</span>
        </label>
        <div className="clock-actions">
          <button type="button" aria-haspopup="dialog" onClick={() => runAction(onAlerts)}>配置报警</button>
          {open && <details>
            <summary>开发模式</summary>
            <button type="button" onClick={() => runAction(onSimulate)}>模拟异动</button>
            <button type="button" onClick={() => {
              // Clear after the market stream flushes its pending snapshot on pagehide.
              window.addEventListener('pagehide', clearMarketCache, { once: true })
              window.location.reload()
            }}>清理本地缓存并刷新</button>
          </details>}
        </div>
      </div>
    </header>
  )
}
