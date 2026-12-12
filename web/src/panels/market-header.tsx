import { useRef, useState, type ReactNode } from 'react'
import { usePopoverDismiss } from '../use-popover-dismiss'
import { copy } from '../copy'
import favicon from '../favicon.svg?no-inline'
import { MarketClock } from './market-clock'
import '../styles/clock.css'

export type Theme = keyof typeof copy.controls.themes
export type Layout = keyof typeof copy.controls.modes

export function MarketHeader({
  connection,
  reviewDate,
  reviewOpen,
  onReview,
  onExit,
  theme,
  onThemeChange,
  layout,
  onLayoutChange,
  voice,
  speed,
  onVoiceChange,
  onSpeedChange,
  onAlerts,
  developerMenu,
}: {
  reviewDate?: string | null
  reviewOpen: boolean
  onReview: (button: HTMLButtonElement) => void
  onExit: () => void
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
  developerMenu: ReactNode
}) {
  const [open, setOpen] = useState(false)
  const headerRef = useRef<HTMLElement>(null)
  const buttonRef = useRef<HTMLButtonElement>(null)

  usePopoverDismiss(open, headerRef, () => setOpen(false), buttonRef)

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
          {reviewDate ? <>
            <time className="clock-time review-date" dateTime={reviewDate}>{reviewDate}</time>
            <button className="review-return" aria-label="返回实时" onClick={onExit}>返回<span>实时</span></button>
          </> : <MarketClock connection={connection} />}
        </span>
        {!reviewDate && <h1 className="clock-brand">
          <img src={favicon} width="22" height="22" alt="" />
          {copy.header.brand}
        </h1>}
        <div className="clock-tools">
          <button type="button" className="review-trigger" aria-haspopup="dialog" aria-expanded={reviewOpen} data-active={!!reviewDate}
            aria-label="历史行情复盘" onClick={event => { setOpen(false); onReview(event.currentTarget) }}>
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor"
              strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M3 4v5h5M3.5 9a9 9 0 1 1 .6 7M12 7v5l3.5 2" />
            </svg>
            <span role="tooltip">历史行情复盘</span>
          </button>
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
      </div>

      <div id="clock-options" className="clock-options" data-open={open} inert={!open}>
        <RadioGroup name="dashboard-layout" legend={copy.controls.modeLabel}
          options={copy.controls.modes} value={layout} onChange={onLayoutChange} />
        <RadioGroup name="dashboard-theme" legend={copy.controls.themeLabel}
          options={copy.controls.themes} value={theme} onChange={onThemeChange} />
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
        {!reviewDate && <div className="clock-actions">
          <button type="button" aria-haspopup="dialog" onClick={() => runAction(onAlerts)}>配置报警</button>
          {open && developerMenu}
        </div>}
      </div>
    </header>
  )
}

function RadioGroup<T extends string>({ name, legend, options, value, onChange }: {
  name: string
  legend: string
  options: Record<T, string>
  value: T
  onChange: (value: T) => void
}) {
  return <fieldset>
    <legend>{legend}</legend>
    {(Object.keys(options) as T[]).map(key => (
      <label key={key}>
        <input type="radio" name={name} checked={value === key} onChange={() => onChange(key)} />
        <span>{options[key]}</span>
      </label>
    ))}
  </fieldset>
}
