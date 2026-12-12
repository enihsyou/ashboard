import { useLayoutEffect, useRef, useState } from 'react'
import { formatPrice, tone } from '../presentation'
import { zoomCandles } from './geometry'
import './review-candles.css'

import type { Candle } from '../contract'

type Props = {
  candles: Candle[]
  selected: string
  onSelect: (date: string) => void
}

export function ReviewCandles({ candles, selected, onSelect }: Props) {
  const [preview, setPreview] = useState<string>()
  const viewport = useRef<HTMLDivElement>(null)
  const active = candles.find(c => c.date === preview) ?? candles.find(c => c.date === selected)

  const drag = useRef<{ x: number; left: number } | null>(null)
  const moved = useRef(false)
  const visible = Math.min(25, candles.length)
  const [view, setView] = useState({ start: candles.length - visible, end: candles.length })

  useLayoutEffect(() => {
    const box = viewport.current
    if (!box) return
    let scale = 1
    box.style.setProperty('--day-width', `${100 / visible}%`)
    const updateRange = () => {
      if (!box.clientWidth) return
      const width = box.scrollWidth / candles.length
      const start = Math.floor(box.scrollLeft / width)
      const end = Math.ceil((box.scrollLeft + box.clientWidth) / width)
      setView(previous => previous.start === start && previous.end === end ? previous : { start, end })
    }
    // Cached candles can mount before the parent dialog calls showModal().
    const observer = new ResizeObserver(() => {
      if (!box.clientWidth) return
      const current = box.querySelector<HTMLButtonElement>('[aria-pressed=true]')
      if (current) box.scrollLeft = current.offsetLeft + (current.offsetWidth - box.clientWidth) / 2
      updateRange()
    })
    observer.observe(box)
    const zoom = (event: WheelEvent) => {
      if (event.ctrlKey || !event.deltaY) return
      event.preventDefault()
      const unit = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16
        : event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? box.clientWidth : 1
      const pointer = event.clientX - box.getBoundingClientRect().left
      const next = zoomCandles(scale, box.scrollLeft, pointer, event.deltaY * unit)
      scale = next.scale
      box.style.setProperty('--day-width', `${100 * scale / visible}%`)
      box.scrollLeft = next.left
      updateRange()
    }
    box.addEventListener('wheel', zoom, { passive: false })
    box.addEventListener('scroll', updateRange)
    return () => {
      observer.disconnect()
      box.removeEventListener('wheel', zoom)
      box.removeEventListener('scroll', updateRange)
    }
  }, [candles.length, visible])

  if (!candles.length) return null
  const shown = candles.slice(view.start, view.end)
  const high = Math.max(...shown.map(c => c.high))
  const low = Math.min(...shown.map(c => c.low))
  const range = high - low || 1
  const band = (top: number, bottom: number) => ({
    top: `${100 * (high - top) / range}%`,
    height: `${100 * (top - bottom) / range}%`,
  })

  return (
    <div className="review-candles">
      {active && <div className="candle-detail">
        <strong>{active.date}</strong>
        <span>开 {formatPrice(active.open)}</span>
        <span>高 {formatPrice(active.high)}</span>
        <span>低 {formatPrice(active.low)}</span>
        <span className={tone(active.close - active.open)}>收 {formatPrice(active.close)}</span>
      </div>}
      <div className="candle-plot">
        {[0, 1, 2, 3, 4].map(i => (
          <div key={i} className="candle-tick" style={{ top: `${i * 25}%` }}>
            <span>{formatPrice(high - i * range / 4)}</span>
          </div>
        ))}
        <div ref={viewport} className="candle-days" role="group" aria-label="上证指数日 K 线，选择复盘日期"
          onPointerDown={event => {
            if (!event.isPrimary || event.button !== 0) return
            moved.current = false
            const target = (event.target as HTMLElement).closest('button') ?? event.currentTarget
            target.setPointerCapture(event.pointerId)
            drag.current = { x: event.clientX, left: event.currentTarget.scrollLeft }
          }}
          onPointerMove={event => {
            if (!drag.current || !event.isPrimary || !(event.buttons & 1)) return
            const box = event.currentTarget
            const offset = event.clientX - drag.current.x
            if (!moved.current && Math.abs(offset) < 4) return
            moved.current = true
            box.dataset.dragging = ''
            box.scrollLeft = drag.current.left - offset
          }}
          onLostPointerCapture={event => {
            drag.current = null
            delete event.currentTarget.dataset.dragging
          }}
          onPointerLeave={() => setPreview(undefined)} onBlur={() => setPreview(undefined)}>
          {candles.map(({ date, open, close, high, low }, i) => (
            <button key={date} type="button" className={tone(close - open)}
              aria-pressed={date === selected} tabIndex={date === selected ? 0 : -1}
              aria-label={`${date} 开 ${open} 高 ${high} 低 ${low} 收 ${close}`}
              onPointerEnter={event => { if (event.pointerType === 'mouse') setPreview(date) }}
              onFocus={() => setPreview(date)}
              onKeyDown={event => {
                if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
                event.preventDefault()
                const button = event.currentTarget
                const next = event.key === 'ArrowLeft' ? button.previousElementSibling : button.nextElementSibling
                if (next instanceof HTMLButtonElement) next.focus()
              }}
              onClick={event => {
                // Pointer capture sends the click back to the pressed candle after a pan.
                if (event.detail === 0 || !moved.current) onSelect(date)
              }}>
              <span className="candle-wick" style={band(high, low)} />
              <span className="candle-body" style={band(Math.max(open, close), Math.min(open, close))} />
              {(candles.length - 1 - i) % 5 === 0 && <span className="candle-date">{date.slice(5)}</span>}
            </button>
          ))}
        </div>
      </div>
    </div>
  )
}
