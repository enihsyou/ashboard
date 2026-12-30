import { copy, dialogs } from '../copy'
import { useDashboardDialogs } from '../dashboard-dialog'
import { HelpIcon } from '../ui/Icon'
import type { SecurityRef } from '../contract'
import { Switch } from '../ui/Switch'
import { SegmentedControl } from '../ui/SegmentedControl'
import { pipSettings } from './pip-settings'
import { useEffect, useEffectEvent, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { Theme } from '../config/config-labels'
import { createRoot } from 'react-dom/client'
import { DocumentPip } from './DocumentPip'
import type { PipRenderer } from './pip-frame'
import { openPipWindow, pipMode, type pipModes } from './pip-window'
import { PipEditor } from './PipEditor'
import { drawPip, sizePipCanvas } from './pip-canvas'
import { pipLimit, pipPages, pipSecurities, type PipMode, type PipSettings } from './pip-pages'
import { createPipSession } from './pip-session'
import '../styles/watch-pip.css'
import '../styles/document-pip.css'

function documentRenderer(popup: Window) {
  const root = createRoot(popup.document.body)
  const render: PipRenderer = (layout, quotes, index, _scheme, progress, rolls) => {
    root.render(<DocumentPip layout={layout} quotes={quotes} index={index} progress={progress} rolls={rolls} />)
    return undefined
  }
  return { render, dispose: () => root.unmount() }
}

const systemDark = matchMedia('(prefers-color-scheme: dark)')

function pipScheme(theme: Theme) {
  if (theme === 'system') return systemDark.matches ? 'dark' : 'light'
  return theme
}

export type PipSource = {
  watchlist: SecurityRef[]
  day?: string | null
  live: boolean
}

export function WatchPip({
  open,
  watchlist,
  day,
  live,
  theme,
  onDismissMenu,
  modes,
}: PipSource & {
  modes: ReturnType<typeof pipModes>
  open: boolean
  theme: Theme
  onDismissMenu: () => void
}) {
  const { dialog, openDialog, closeCurrent } = useDashboardDialogs()
  const [settings, setSettings] = useState(pipSettings.read)
  const mode = pipMode(modes, settings.mode)
  const supported = !!mode
  const [busy, setBusy] = useState(false)
  const [active, setActive] = useState<false | 'video' | Awaited<ReturnType<typeof openPipWindow>>>(false)
  const popup = typeof active === 'object' ? active : undefined
  const [error, setError] = useState('')
  const [help, setHelp] = useState(false)
  const [missingSelectionAttempt, setMissingSelectionAttempt] = useState(0)
  const video = useRef<HTMLVideoElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const { limit } = settings
  const securities = useMemo(() => pipSecurities(watchlist, settings), [watchlist, settings])
  const [displayLimit, setDisplayLimit] = useState(limit)
  const slider = useRef<HTMLInputElement>(null)
  const session = useRef<ReturnType<typeof createPipSession> | null>(null)
  const layout = useMemo(() => pipPages(securities, settings), [securities, settings])
  const ready = supported && !!day && !!layout.pages.length
  const prepare = ready && mode === 'video' && (open || !!active)
  if (active && !ready) setActive(false)

  function ensureVideoStream() {
    const player = video.current!
    if (player.srcObject instanceof MediaStream) return player.srcObject
    // Give Safari the final aspect ratio before it sees the first video track.
    sizePipCanvas(canvas.current!, layout)
    const stream = canvas.current!.captureStream()
    player.srcObject = stream
    return stream
  }

  const startCapture = useEffectEvent(ensureVideoStream)

  useEffect(() => {
    if (!prepare) return
    const player = video.current!
    const stream = startCapture()
    // The first frame must be drawn after capture starts. Warm up muted playback
    // while the submenu opens so Safari already has video metadata on the first tap.
    void player.play().catch(() => {
      // Autoplay may require a gesture. The switch calls play again on tap.
    })
    function leave() {
      setActive(current => (current === 'video' ? false : current))
    }
    player.addEventListener('leavepictureinpicture', leave)
    return () => {
      player.removeEventListener('leavepictureinpicture', leave)
      if (document.pictureInPictureElement === player) void document.exitPictureInPicture()
      player.pause()
      player.srcObject = null
      stream.getTracks().forEach(track => track.stop())
    }
  }, [prepare])

  useEffect(() => {
    if (!popup) return
    return popup.close
  }, [popup])

  useEffect(() => {
    if (!active || !day) return
    const render = popup?.render ?? drawPip.bind(null, canvas.current!)
    const current = createPipSession(render, day, live, popup?.host)
    session.current = current
    return () => {
      current.stop()
      session.current = null
    }
  }, [popup, active, day, live])

  useEffect(() => {
    if (!prepare && !active) return
    function paint() {
      const scheme = pipScheme(theme)
      if (session.current) session.current.update(layout, scheme)
      else drawPip(canvas.current!, layout, new Map(), 0, scheme)
    }
    paint()
    if (theme !== 'system') return
    systemDark.addEventListener('change', paint)
    return () => systemDark.removeEventListener('change', paint)
  }, [prepare, active, day, live, layout, theme])

  function editLayout() {
    onDismissMenu()
    openDialog({ kind: 'pipLayout' })
  }

  async function openMode(target: PipMode) {
    if (target === 'document') {
      return openPipWindow(layout, pipScheme(theme), documentRenderer, host =>
        setActive(current => (typeof current === 'object' && current.host === host ? false : current)),
      )
    }
    const player = video.current!
    const created = !(player.srcObject instanceof MediaStream)
    const stream = ensureVideoStream()
    try {
      const metadata =
        player.readyState >= HTMLMediaElement.HAVE_METADATA
          ? undefined
          : new Promise<void>(resolve => player.addEventListener('loadedmetadata', () => resolve(), { once: true }))
      // Both calls must share the tap's user activation on iOS.
      const playing = player.play()
      drawPip(canvas.current!, layout, new Map(), 0, pipScheme(theme))
      if (metadata) await Promise.all([playing, metadata])
      await Promise.all([playing, player.requestPictureInPicture()])
      return 'video' as const
    } catch (reason) {
      if (created && !prepare) {
        player.pause()
        player.srcObject = null
        stream.getTracks().forEach(track => track.stop())
      }
      throw reason
    }
  }

  async function toggle() {
    if (!securities.length) {
      setMissingSelectionAttempt(attempt => attempt + 1)
      return
    }
    const player = video.current!
    setError('')
    setHelp(false)
    setBusy(true)
    try {
      if (popup) return popup.close()
      if (active) return await document.exitPictureInPicture()
      if (!mode) return
      setActive(await openMode(mode))
      onDismissMenu()
    } catch (reason) {
      if (active) setError('未能关闭画中画，请轻点小窗上的关闭按钮。')
      else if (mode === 'document') setError('未能开启画中画，请重试。')
      else if (reason instanceof DOMException && reason.name === 'NotAllowedError') {
        setError('浏览器阻止了播放，请再轻点一次开关。')
        setHelp(true)
      } else {
        setError(player.readyState < HTMLMediaElement.HAVE_CURRENT_DATA ? '视频正在准备，请稍后再试。' : '未能开启画中画，请重试。')
      }
    } finally {
      setBusy(false)
    }
  }

  async function changeMode(nextMode: PipMode) {
    if (nextMode === mode) return
    setError('')
    setHelp(false)
    if (!active) {
      save({ ...settings, mode: nextMode })
      return
    }
    const previousPopup = popup
    const player = video.current
    setBusy(true)
    try {
      const nextActive = await openMode(nextMode)
      setActive(nextActive)
      save({ ...settings, mode: nextMode })
      if (previousPopup) previousPopup.close()
      else if (player && document.pictureInPictureElement === player) void document.exitPictureInPicture()
    } catch {
      setError('未能切换画中画模式，请重试。')
    } finally {
      setBusy(false)
    }
  }

  function save(next: PipSettings) {
    setSettings(next)
    pipSettings.write(next)
  }

  // React fires onChange on every input. Native change commits the drag on release.
  useEffect(() => {
    const input = slider.current!
    function commit() {
      if (input.valueAsNumber !== limit) save({ ...settings, limit: input.valueAsNumber })
    }
    input.addEventListener('change', commit)
    return () => input.removeEventListener('change', commit)
  }, [limit, settings])

  return (
    <>
      {modes.video &&
        createPortal(
          <>
            <canvas ref={canvas} hidden />
            <video ref={video} className='pip-video' muted playsInline aria-hidden='true' />
          </>,
          document.body,
        )}
      <div className='clock-voice'>
        <strong id='pip-title'>画中画</strong>
        {mode === 'video' && (
          <button
            type='button'
            className='pip-icon pip-help'
            aria-label='Safari 视频播放说明'
            title='Safari 视频播放说明'
            aria-expanded={help}
            onClick={() => setHelp(!help)}
          >
            <HelpIcon />
          </button>
        )}
        {supported && (
          <button
            type='button'
            className='pip-icon pip-edit'
            aria-haspopup='dialog'
            aria-label={dialogs.pipLayout}
            title={dialogs.pipLayout}
            onClick={editLayout}
          >
            <svg viewBox='0 0 24 24' aria-hidden='true'>
              <path d='M3 6h10M3 12h7M3 18h6M13 15l6-6 2 2-6 6-3 1z' />
            </svg>
          </button>
        )}
        <Switch
          aria-labelledby='pip-title'
          checked={!!active}
          aria-describedby={supported && !securities.length ? 'pip-missing-securities' : undefined}
          aria-disabled={busy || !ready}
          disabled={busy || (!ready && (!supported || securities.length > 0))}
          onChange={toggle}
        />
      </div>
      <div className='clock-suboptions' role='group' aria-labelledby='pip-title' aria-disabled={!supported}>
        {modes.document && modes.video && (
          <SegmentedControl
            name='pip-mode'
            label='小窗'
            options={[
              { key: 'document', title: '网页' },
              { key: 'video', title: '视频' },
            ]}
            value={mode}
            disabled={busy}
            onChange={changeMode}
          />
        )}
        <label className='clock-speed'>
          {copy.pipLimit}
          <input
            ref={slider}
            type='range'
            min={pipLimit.min}
            max={pipLimit.max}
            step={1}
            value={displayLimit}
            disabled={!supported}
            aria-label={copy.pipLimit}
            aria-valuetext={`${displayLimit} 只`}
            onChange={event => setDisplayLimit(event.currentTarget.valueAsNumber)}
          />
          <span>{displayLimit} 只</span>
        </label>
      </div>
      {!supported ? (
        <p>当前浏览器不支持画中画。</p>
      ) : !securities.length ? (
        <p key={missingSelectionAttempt} id='pip-missing-securities' className='pip-notice' data-flash={missingSelectionAttempt > 0}>
          请在{dialogs.pipLayout}中添加股票或 ETF。
        </p>
      ) : !day ? (
        <p>等待行情加载…</p>
      ) : null}
      {error && <p role='alert'>{error}</p>}
      {help && (
        <div className='pip-instructions'>
          <p>
            <strong>iPhone</strong> 在 Safari 中打开看板，轻点「画中画」开关，等小窗出现后再切换 App。iPhone 无需为网站单独授权自动播放。
          </p>
          <p>
            <strong>Mac</strong> 若 Safari 阻止播放，前往「Safari 浏览器 → 设置 → 网站 →
            自动播放」，将本站设为「允许所有自动播放」，再重试。
          </p>
        </div>
      )}
      {dialog?.kind === 'pipLayout' &&
        createPortal(
          <PipEditor
            watchlist={watchlist}
            day={day}
            scheme={pipScheme(theme)}
            securities={securities}
            settings={settings}
            save={save}
            onClose={closeCurrent}
          />,
          document.body,
        )}
    </>
  )
}
