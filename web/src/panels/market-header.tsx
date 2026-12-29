import { copy, dialogs } from '../copy'
import { configLabels, layouts, themes, type Layout, type Theme } from '../config/config-labels'
import { HelpIcon, HistoryIcon } from '../ui/Icon'
import { speechSpeed } from '../alerts/alert-constants'
import { SegmentedControl } from '../ui/SegmentedControl'
import { Switch } from '../ui/Switch'
import type { Card } from '../app'
import { OverlayScrollbar } from '../ui/OverlayScrollbar'
import { useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import type { Connection } from '../market/market-stream'
import { WatchPip, type PipSource } from '../pip/WatchPip'
import { alertSettings, useDashboardDialogs, type DashboardDialog } from '../dashboard-dialog'
import { HelpDialog } from '../HelpDialog'
import { usePopoverDismiss } from '../ui/use-popover-dismiss'
import favicon from '../favicon.svg?no-inline'
import { MarketClock } from './market-clock'
import '../styles/clock.css'

const layoutOptions = (Object.keys(layouts) as Layout[]).map(key => ({ key, title: layouts[key] }))
const themeOptions = (Object.keys(themes) as Theme[]).map(key => ({ key, title: themes[key] }))

const repository = import.meta.env.ASHBOARD_REPOSITORY_URL
const tag = import.meta.env.ASHBOARD_BUILD_VERSION
const commit = import.meta.env.ASHBOARD_GIT_COMMIT

export function MarketHeader({
  unavailable,
  connection,
  reviewDate,
  reviewOpen,
  onReplay,
  playback,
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
  pip,
  developerMenu,
}: {
  reviewDate?: string | null
  reviewOpen: boolean
  onReplay?: () => void
  playback?: ReactNode
  onReview: (button: HTMLButtonElement) => void
  onExit: () => void
  unavailable: Partial<Record<Card, ReactNode>>
  connection: Connection
  theme: Theme
  onThemeChange: (theme: Theme) => void
  layout: Layout
  onLayoutChange: (layout: Layout) => void
  voice: boolean
  speed: number
  onVoiceChange: (value: boolean) => void
  onSpeedChange: (value: number) => void
  pip: PipSource
  developerMenu: ReactNode
}) {
  const [open, setOpen] = useState(false)
  const supported = document.pictureInPictureEnabled && !!HTMLCanvasElement.prototype.captureStream
  const { dialog, openDialog, closeCurrent } = useDashboardDialogs()
  const [media, setMedia] = useState(false)
  const [choosing, setChoosing] = useState(false)
  const [brand, setBrand] = useState(false)
  const clockRef = useRef<HTMLDivElement>(null)
  const reviewTrigger = useRef<HTMLButtonElement>(null)
  const choices = useRef<HTMLDivElement>(null)
  usePopoverDismiss(choosing, choices, () => setChoosing(false), reviewTrigger)
  const showBrand = brand && !reviewDate && !playback
  usePopoverDismiss(showBrand, clockRef, () => setBrand(false))
  const headerRef = useRef<HTMLElement>(null)
  const buttonRef = useRef<HTMLButtonElement>(null)

  usePopoverDismiss(open, headerRef, () => setOpen(false), buttonRef)

  function toggleReview() {
    setBrand(false)
    setOpen(false)
    setChoosing(!choosing)
  }

  function dismissMenu() {
    setOpen(false)
    buttonRef.current?.focus()
  }

  function openFromMenu(target: DashboardDialog) {
    dismissMenu()
    openDialog(target)
  }

  function leaveHeader(event: React.FocusEvent<HTMLElement>) {
    if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) {
      setOpen(false)
      setChoosing(false)
    }
  }

  return (
    <header ref={headerRef} className='market-header' onBlur={leaveHeader}>
      <div className='market-clock' ref={clockRef} data-brand={showBrand}>
        {playback ?? (
          <span
            className='clock-display'
            onPointerUp={event => {
              if (event.pointerType !== 'mouse' && !reviewDate) setBrand(value => !value)
            }}
          >
            {reviewDate ? (
              <>
                <time className='clock-time review-date' dateTime={reviewDate}>
                  {reviewDate}
                </time>
                <button className='review-return' aria-label='返回实时' onClick={onExit}>
                  返回<span>实时</span>
                </button>
              </>
            ) : (
              <MarketClock connection={connection} />
            )}
          </span>
        )}
        {!reviewDate && !playback && (
          <h1 className='clock-brand'>
            <img src={favicon} width='22' height='22' alt='' />
            {copy.brand}
          </h1>
        )}
        <div className='clock-tools'>
          {!playback && (
            <button
              type='button'
              className='review-trigger'
              aria-expanded={reviewOpen || choosing}
              data-active={!!reviewDate}
              aria-label={copy.review}
              onClick={toggleReview}
              ref={reviewTrigger}
            >
              <HistoryIcon />
              <span role='tooltip'>{copy.review}</span>
            </button>
          )}
          {choosing && (
            <div className='review-choices' ref={choices}>
              <button
                type='button'
                aria-haspopup='dialog'
                onClick={() => {
                  setChoosing(false)
                  reviewTrigger.current!.focus()
                  onReview(reviewTrigger.current!)
                }}
              >
                历史行情复盘
              </button>
              <button
                type='button'
                disabled={!onReplay}
                onClick={() => {
                  setChoosing(false)
                  onReplay?.()
                }}
              >
                {reviewDate ? '当日' : '今日'}
                {copy.replay}
              </button>
            </div>
          )}
          <button
            ref={buttonRef}
            type='button'
            className='clock-settings'
            aria-label={copy.settings}
            aria-controls='clock-options'
            aria-expanded={open}
            onClick={() => {
              setBrand(false)
              setMedia(false)
              setOpen(!open)
            }}
          >
            <svg
              width='18'
              height='18'
              viewBox='0 0 24 24'
              fill='none'
              stroke='currentColor'
              strokeWidth='1.7'
              strokeLinejoin='round'
              aria-hidden='true'
            >
              <path
                d='m10 2-.6 2.4-2 .9-2.2-1.2-2 3.5L5 9.4v2.3L3 13.4l2 3.5 2.4-.7 2 1.2.6 2.6h4l.6-2.6 2-1.2 2.4.7 2-3.5-2-1.7V9.4l1.8-1.8-2-3.5-2.2 1.2-2-.9L14 2Z'
                transform='translate(0 1)'
              />
              <circle cx='12' cy='12' r='3.2' />
            </svg>
          </button>
        </div>
      </div>

      <div id='clock-options' className='clock-options' data-open={open} data-media={media} inert={!open}>
        <div>
          <SegmentedControl
            name='dashboard-layout'
            label={configLabels.layout}
            options={layoutOptions}
            value={layout}
            onChange={onLayoutChange}
          />
          <SegmentedControl
            name='dashboard-theme'
            label={configLabels.theme}
            options={themeOptions}
            value={theme}
            onChange={onThemeChange}
          />
        </div>
        <button className='clock-media' type='button' aria-controls='media-options' aria-expanded={media} onClick={() => setMedia(!media)}>
          <svg
            width='16'
            height='16'
            viewBox='0 0 16 16'
            fill='none'
            stroke='currentColor'
            strokeWidth='1.6'
            strokeLinecap='round'
            strokeLinejoin='round'
            aria-hidden='true'
          >
            <path d='m6 3 5 5-5 5' />
          </svg>
          看盘辅助
        </button>
        <div>
          <div className='clock-actions'>
            <button type='button' aria-haspopup='dialog' onClick={() => openFromMenu(alertSettings())}>
              {dialogs.alerts}
            </button>
            <button type='button' aria-haspopup='dialog' onClick={() => openFromMenu({ kind: 'config' })}>
              {dialogs.config}
            </button>
            <button type='button' aria-haspopup='dialog' onClick={() => openFromMenu({ kind: 'analysts' })}>
              {dialogs.analysts}
            </button>
          </div>
          <div className='clock-build'>
            <span>
              <a href={`${repository}/releases/tag/${tag}`} target='_blank' rel='noopener noreferrer'>
                {tag}
              </a>
              {commit && (
                <>
                  {' '}
                  (
                  <a href={`${repository}/commit/${commit}`} target='_blank' rel='noopener noreferrer'>
                    {commit.slice(0, 8)}
                  </a>
                  )
                </>
              )}
            </span>
            {open && developerMenu}
            <button
              type='button'
              aria-label={dialogs.help}
              title={dialogs.help}
              aria-haspopup='dialog'
              onClick={() => openFromMenu({ kind: 'help' })}
            >
              <HelpIcon />
            </button>
            <a href={repository} target='_blank' rel='noopener noreferrer' aria-label='在 GitHub 查看源码' title='GitHub'>
              <svg width='16' height='16' viewBox='0 0 16 16' fill='currentColor' aria-hidden='true'>
                <path d='M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38v-1.49c-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27s1.36.09 2 .27c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48v2.19c0 .21.15.46.55.38A8.013 8.013 0 0 0 16 8c0-4.42-3.58-8-8-8Z' />
              </svg>
            </a>
          </div>
        </div>
        <OverlayScrollbar />
      </div>
      <div id='media-options' className='clock-media-panel' hidden={!open || !media}>
        <button type='button' className='clock-media-back' onClick={() => setMedia(false)}>
          ‹ 返回{copy.settings}
        </button>
        <div className='clock-voice'>
          <strong id='voice-title'>{copy.speech}</strong>
          <Switch aria-labelledby='voice-title' checked={voice} onChange={onVoiceChange} />
        </div>
        <div className='clock-suboptions' role='group' aria-labelledby='voice-title' aria-disabled={!voice}>
          <label className='clock-speed'>
            语速
            <input
              type='range'
              min={speechSpeed.min}
              max={speechSpeed.max}
              step={speechSpeed.step}
              value={speed}
              disabled={!voice}
              aria-label='播报语速'
              aria-valuetext={`${speed} 倍`}
              onChange={event => onSpeedChange(event.currentTarget.valueAsNumber)}
            />
            <span>{speed.toFixed(2)}×</span>
          </label>
        </div>
        <WatchPip {...pip} supported={supported} theme={theme} open={open && media} onDismissMenu={dismissMenu} />
        <OverlayScrollbar />
      </div>
      {dialog?.kind === 'help' &&
        createPortal(
          <HelpDialog
            reviewing={!!reviewDate}
            onClose={closeCurrent}
            unavailable={unavailable}
            tv={layout === 'tv'}
            pipSupported={supported}
            onMedia={() => {
              buttonRef.current!.focus()
              setMedia(true)
              setOpen(true)
            }}
            onReview={
              playback
                ? undefined
                : () => {
                    reviewTrigger.current!.focus()
                    toggleReview()
                  }
            }
          />,
          document.body,
        )}
    </header>
  )
}
