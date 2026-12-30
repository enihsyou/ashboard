import { dialogs } from '../copy'
import { Icon } from '../ui/Icon'
import type { SecurityRef } from '../contract'
import { useEffect, useRef, useState } from 'react'
import { drawPip } from './pip-canvas'
import type { PipQuote, PipScheme } from './pip-frame'
import { loadQuotes, securitySeries } from '../securities/security-series'
import { SettingsDialog } from '../ui/SettingsDialog'
import { movePip, pipZones, restorePip, type PipSettings, type PipZone } from './pip-pages'
import { SecurityPicker } from '../securities/SecurityPicker'
import { useSecuritySearch } from '../securities/use-security-search'

const icons = {
  pin: 'M15 3l6 6-3 1-4 5v4l-9-9h4l5-4zM9 15l-6 6',
  hide: 'M3 3l18 18M9 5.5Q16 3 22 12l-3 4M5 8l-3 4q5 9 14 6M10 10a3 3 0 0 0 4 4',
  show: 'M2 12Q12-2 22 12Q12 26 2 12ZM15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0',
  screen: 'M3 5h18v14H3zM12 11h6v5h-6z',
  add: 'M4 12h16M12 4v16',
  pause: 'M8 5v14M16 5v14',
  remove: 'M6 6l12 12M18 6 6 18',
  grip: 'M9 5h.1M15 5h.1M9 12h.1M15 12h.1M9 19h.1M15 19h.1',
}

function PipIcon({ name }: { name: keyof typeof icons }) {
  return (
    <Icon>
      <path d={icons[name]} />
    </Icon>
  )
}

type Preview = { day?: string | null; scheme: PipScheme }

function PipRow({ day, scheme, security }: Preview & { security: SecurityRef }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const { symbol, name } = security
  useEffect(() => {
    const element = canvas.current!
    const layout = { pinned: [], pages: [[security]] }
    const quotes = new Map<string, PipQuote>()
    drawPip(element, layout, quotes, 'preview', scheme)
    if (!day) return
    // Load minutes once as rows scroll into view. The editor never starts a live stream.
    let stop: (() => void) | undefined
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry?.isIntersecting) return
      observer.disconnect()
      stop = securitySeries(day, symbol).subscribe('once', ({ quote, points, previousClose }) => {
        quotes.set(symbol, {
          points,
          price: quote?.price ?? points.at(-1)?.price ?? null,
          previous_close: previousClose ?? null,
          change: quote?.change ?? null,
          change_pct: quote?.change_pct ?? null,
        })
        drawPip(element, layout, quotes, 'preview', scheme)
      })
    })
    observer.observe(element)
    return () => {
      observer.disconnect()
      stop?.()
    }
  }, [day, scheme, security, symbol])
  const label = name + ' ' + symbol.slice(2)
  return <canvas ref={canvas} title={label} aria-label={label} />
}

function touchTarget(event: React.PointerEvent) {
  return document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>('.pip-board [data-zone]')?.dataset
}

export function PipEditor({
  watchlist,
  securities,
  settings,
  save,
  onClose,
  day,
  scheme,
}: Preview & {
  watchlist: SecurityRef[]
  securities: SecurityRef[]
  settings: PipSettings
  save: (next: PipSettings) => void
  onClose: () => void
}) {
  const ghost = useRef<{ row: HTMLElement; x: number; y: number } | null>(null)
  const search = useSecuritySearch({ exclude: securities })
  const [drag, setDrag] = useState('')
  const [over, setOver] = useState<string>()
  const zones = pipZones(securities, settings)
  const { extras = [], slots } = settings
  useEffect(() => {
    if (day)
      void loadQuotes(
        day,
        securities.map(security => security.symbol),
      ).catch(() => {})
  }, [day, securities])

  function add(security: SecurityRef) {
    save({ ...settings, extras: [...extras, security], slots: { ...slots, [security.symbol]: 0 } })
  }

  function remove(symbol: string) {
    const next = { ...slots }
    delete next[symbol]
    save({
      ...settings,
      slots: next,
      extras: extras.filter(item => item.symbol !== symbol),
      order: settings.order?.filter(code => code !== symbol),
    })
  }

  function startTouch(event: React.PointerEvent<HTMLSpanElement>) {
    if (event.pointerType === 'mouse' || !event.isPrimary) return
    event.preventDefault()
    const grip = event.currentTarget
    grip.setPointerCapture(event.pointerId)
    const source = grip.parentElement!
    const bounds = source.getBoundingClientRect()
    const row = source.cloneNode(true) as HTMLElement
    // Cloning a canvas copies its dimensions but leaves its bitmap blank.
    row.querySelector('canvas')!.getContext('2d')!.drawImage(source.querySelector('canvas')!, 0, 0)
    row.inert = true
    row.classList.add('pip-ghost')
    row.style.width = bounds.width + 'px'
    row.style.left = bounds.left + 'px'
    row.style.top = bounds.top + 'px'
    source.closest('.pip-board')!.append(row)
    ghost.current = { row, x: event.clientX, y: event.clientY }
    source.classList.add('pip-dragging')
  }

  function moveTouch(event: React.PointerEvent<HTMLSpanElement>) {
    if (!event.currentTarget.hasPointerCapture(event.pointerId)) return
    const preview = ghost.current
    if (!preview || !event.isPrimary) return
    preview.row.style.transform = `translate(${event.clientX - preview.x}px, ${event.clientY - preview.y}px)`
    const dialog = event.currentTarget.closest('dialog')!
    const bounds = dialog.getBoundingClientRect()
    if (event.clientY < bounds.top + 80) dialog.scrollTop -= 12
    else if (event.clientY > bounds.bottom - 40) dialog.scrollTop += 12
    const hit = touchTarget(event)
    setOver(hit?.symbol ?? hit?.zone)
  }

  function dropTouch(event: React.PointerEvent<HTMLSpanElement>, symbol: string) {
    if (!event.isPrimary || !ghost.current || !event.currentTarget.hasPointerCapture(event.pointerId)) return
    endTouch(event)
    const hit = touchTarget(event)
    const to = hit?.zone
    if (to) save(movePip(securities, settings, symbol, to === 'hide' || to === 'pin' ? to : Number(to), hit?.symbol))
  }

  function endTouch(event: React.PointerEvent) {
    if (!event.isPrimary) return
    ghost.current?.row.remove()
    ghost.current = null
    event.currentTarget.parentElement?.classList.remove('pip-dragging')
    setOver(undefined)
  }

  function heading(zone: PipZone, count: number): [keyof typeof icons, string] {
    if (zone === 'pin') return ['pin', '每屏置顶']
    if (zone === 'hide') return ['hide', '已隐藏']
    if (!zone) return ['pause', '暂停轮播']
    return count ? ['screen', '第 ' + zone + ' 屏'] : ['add', '新建一屏']
  }

  function drop(zone: PipZone, before?: string) {
    const id = before ?? String(zone)
    return {
      'data-over': over === id,
      'data-zone': zone,
      'data-symbol': before,
      onDragOver(event: React.DragEvent) {
        if (!drag) return
        event.preventDefault()
        event.stopPropagation()
        setOver(id)
      },
      onDrop(event: React.DragEvent) {
        event.preventDefault()
        event.stopPropagation()
        save(movePip(securities, settings, drag, zone, before))
        setOver(undefined)
        setDrag('')
      },
    }
  }

  const watched = new Set(watchlist.map(security => security.symbol))
  const pinFull = zones.get('pin')!.length >= settings.limit

  function renderSecurity(security: SecurityRef, zone: PipZone) {
    const { name, symbol } = security
    const pin = zone === 'pin' ? '取消置顶' : '置顶'
    const hide = zone === 'hide' ? '恢复显示' : '隐藏'
    function toggle(target: 'pin' | 'hide') {
      if (zone === 'hide' && target === 'hide') return save(restorePip(securities, settings, symbol))
      save({ ...settings, slots: { ...slots, [symbol]: zone === target ? 0 : target } })
    }
    return (
      <div
        key={symbol}
        className='pip-row'
        draggable
        {...drop(zone, symbol)}
        onDragStart={event => {
          event.dataTransfer.setData('text/plain', symbol)
          setDrag(symbol)
        }}
        onDragEnd={() => {
          setDrag('')
          setOver(undefined)
        }}
      >
        <span
          className='pip-grip'
          onPointerDown={startTouch}
          onPointerMove={moveTouch}
          onPointerUp={event => dropTouch(event, symbol)}
          onPointerCancel={endTouch}
          onLostPointerCapture={endTouch}
        >
          <PipIcon name='grip' />
        </span>
        <PipRow {...{ security, day, scheme }} />
        <small>{symbol.slice(2)}</small>
        <button
          title={pin}
          aria-label={pin + name}
          aria-pressed={zone === 'pin'}
          disabled={zone !== 'pin' && pinFull}
          onClick={() => toggle('pin')}
        >
          <PipIcon name='pin' />
        </button>
        <button title={hide} aria-label={hide + name} onClick={() => toggle('hide')}>
          <PipIcon name={zone === 'hide' ? 'show' : 'hide'} />
        </button>
        {!watched.has(symbol) ? (
          <button className='alert-remove' title='移除' aria-label={'移除' + name} onClick={() => remove(symbol)}>
            <PipIcon name='remove' />
          </button>
        ) : (
          <span className='pip-spacer' />
        )}
      </div>
    )
  }

  return (
    <SettingsDialog title={dialogs.pipLayout} onClose={onClose} controls={<span>每屏 {settings.limit} 只</span>}>
      <div className='pip-search'>
        <SecurityPicker label='添加股票或 ETF' search={search} inline onSelect={add} />
      </div>
      <div className='pip-board'>
        {[...zones].map(([zone, items]) => {
          const [icon, label] = heading(zone, items.length)
          return (
            <section key={zone} data-empty={!items.length} {...drop(zone)}>
              <strong>
                <PipIcon name={icon} />
                {label}
              </strong>
              {items.map(security => renderSecurity(security, zone))}
            </section>
          )
        })}
      </div>
    </SettingsDialog>
  )
}
