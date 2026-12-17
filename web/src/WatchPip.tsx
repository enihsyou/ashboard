import { Switch } from './Switch'
import { useEffect, useEffectEvent, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { HelpIcon } from './HelpIcon'
import type { Theme } from './panels/market-header'
import { PipEditor } from './PipEditor'
import { drawPip, sizePipCanvas } from './pip-canvas'
import { pipLimit, pipPages, pipStocks, type PipSettings } from './pip-pages'
import { createPipSession } from './pip-session'
import type { WatchStock } from './stock-catalog'
import './styles/watch-pip.css'

const key = 'ashboard:watch-pip'
const systemDark = matchMedia('(prefers-color-scheme: dark)')

function pipScheme(theme: Theme) {
  if (theme === 'system') return systemDark.matches ? 'dark' : 'light'
  return theme
}

function readSettings(): PipSettings {
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? 'null')
    if (Number.isInteger(saved?.limit) && saved.limit >= pipLimit.min && saved.limit <= pipLimit.max && saved.slots &&
      (saved.order == null || Array.isArray(saved.order) && saved.order.every((s: unknown) => typeof s === 'string')) &&
      (saved.extras == null || Array.isArray(saved.extras) && saved.extras.every((s: WatchStock) =>
        typeof s.name === 'string' && /^(sh|sz)\d{6}$/.test(s.symbol))) &&
      Object.values(saved.slots).every(slot => slot === 'pin' || slot === 'hide' ||
        (typeof slot === 'number' && Number.isSafeInteger(slot) && slot >= 0))) return saved
  } catch {
    // Discard malformed local preferences.
  }
  return { limit: 4, slots: {} }
}

export type PipSource = {
  stocks: WatchStock[]
  day?: string | null
  live: boolean
}

export function WatchPip({ open, stocks: watchlist, day, live, theme, onStart, grouping, setGrouping, supported }: PipSource & {
  grouping: boolean; setGrouping: (open: boolean) => void; supported: boolean
  open: boolean; theme: Theme; onStart: () => void
}) {
  const [settings, setSettings] = useState(readSettings)
  const [active, setActive] = useState(false)
  const [error, setError] = useState('')
  const [help, setHelp] = useState(false)
  const [missingStocksAttempt, setMissingStocksAttempt] = useState(0)
  const video = useRef<HTMLVideoElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const { limit } = settings
  const stocks = useMemo(() => pipStocks(watchlist, settings), [watchlist, settings])
  const [displayLimit, setDisplayLimit] = useState(limit)
  const slider = useRef<HTMLInputElement>(null)
  const session = useRef<ReturnType<typeof createPipSession> | null>(null)
  const layout = useMemo(() => pipPages(stocks, settings), [stocks, settings])
  const ready = supported && !!day && !!layout.pages.length
  const prepare = ready && (open || active)
  if (active && !ready) setActive(false)

  const startCapture = useEffectEvent(() => {
    // Give Safari the final aspect ratio before it sees the first video track.
    sizePipCanvas(canvas.current!, layout)
    return canvas.current!.captureStream()
  })

  useEffect(() => {
    if (!prepare) return
    const player = video.current!
    const stream = startCapture()
    player.srcObject = stream
    // The first frame must be drawn after capture starts. Warm up muted playback
    // while the submenu opens so Safari already has video metadata on the first tap.
    void player.play().catch(() => {
      // Autoplay may require a gesture. The switch calls play again on tap.
    })
    function leave() { setActive(false) }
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
    if (!prepare || !active || !day) return
    const current = createPipSession(canvas.current!, day, live)
    session.current = current
    return () => {
      current.stop()
      session.current = null
    }
  }, [prepare, active, day, live])

  useEffect(() => {
    if (!prepare) return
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

  async function toggle() {
    if (!stocks.length) {
      setMissingStocksAttempt(attempt => attempt + 1)
      return
    }
    const player = video.current!
    setError('')
    setHelp(false)
    try {
      if (active) {
        await document.exitPictureInPicture()
      } else {
        // Both calls must share the tap's user activation on iOS.
        const playing = player.play()
        drawPip(canvas.current!, layout, new Map(), 0, pipScheme(theme))
        await Promise.all([playing, player.requestPictureInPicture()])
        setActive(true)
        onStart()
      }
    } catch (reason) {
      if (active) setError('未能关闭画中画，请轻点小窗上的关闭按钮。')
      else if (reason instanceof DOMException && reason.name === 'NotAllowedError') {
        setError('浏览器阻止了播放，请再轻点一次开关。')
        setHelp(true)
      } else {
        setError(player.readyState < HTMLMediaElement.HAVE_CURRENT_DATA
          ? '视频正在准备，请稍后再试。' : '未能开启画中画，请重试。')
      }
    }
  }

  function save(next: PipSettings) {
    setSettings(next)
    localStorage.setItem(key, JSON.stringify(next))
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

  return <>
    {createPortal(<>
      <canvas ref={canvas} hidden />
      <video ref={video} className="pip-video" muted playsInline aria-hidden="true" />
    </>, document.body)}
    <div className="clock-voice">
      <strong id="pip-title">画中画</strong>
      <button type="button" className="pip-icon pip-help" aria-label="Safari 视频播放说明"
        title="Safari 视频播放说明" aria-expanded={help} onClick={() => setHelp(!help)}>
        <HelpIcon />
      </button>
      {supported && <button type="button" className="pip-icon" aria-haspopup="dialog"
        aria-label="画中画布局" title="画中画布局" onClick={() => setGrouping(true)}>
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M3 6h10M3 12h7M3 18h6M13 15l6-6 2 2-6 6-3 1z" />
        </svg>
      </button>}
      <Switch aria-labelledby="pip-title" checked={active}
        aria-describedby={supported && !stocks.length ? 'pip-missing-stocks' : undefined}
        aria-disabled={!ready} disabled={!ready && (!supported || stocks.length > 0)} onChange={toggle} />
    </div>
    <div className="clock-suboptions" role="group" aria-labelledby="pip-title" aria-disabled={!supported}>
      <label className="clock-speed">
        同屏上限
        <input ref={slider} type="range" min={pipLimit.min} max={pipLimit.max} step={1} value={displayLimit} disabled={!supported}
          aria-label="同屏上限" aria-valuetext={`${displayLimit} 只`}
          onChange={event => setDisplayLimit(event.currentTarget.valueAsNumber)} />
        <span>{displayLimit} 只</span>
      </label>
    </div>
    {!supported ? <p>当前浏览器不支持视频画中画。</p> : !stocks.length ?
      <p key={missingStocksAttempt} id="pip-missing-stocks" className="pip-notice"
        data-flash={missingStocksAttempt > 0}>请在画中画布局中添加股票或 ETF。</p>
      : !day ? <p>等待行情加载…</p> : null}
    {error && <p role="alert">{error}</p>}
    {help && <div className="pip-instructions">
      <p><strong>iPhone</strong> 在 Safari 中打开看板，轻点「画中画」开关，等小窗出现后再切换 App。iPhone 无需为网站单独授权自动播放。</p>
      <p><strong>Mac</strong> 若 Safari 阻止播放，前往「Safari 浏览器 → 设置 → 网站 → 自动播放」，将本站设为「允许所有自动播放」，再重试。</p>
    </div>}
    {grouping && createPortal(<PipEditor watchlist={watchlist} day={day} scheme={pipScheme(theme)} stocks={stocks} settings={settings} save={save}
      onClose={() => setGrouping(false)} />, document.body)}
  </>
}
