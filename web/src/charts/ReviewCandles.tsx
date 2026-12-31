import { linearScale } from './kernel'
import { formatEtfPrice } from './chart-labels'
import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { defaultCandleIndicators, readConfig, updateConfig } from '../config/preferences'
import { chartTitles } from '../copy'
import { formatAmount } from '../market/amount'
import { formatDelta, formatInteger, formatPrice as defaultPrice, tone } from '../presentation'
import { seriesPath, candlesWithIndicators, visibleCandleCount, zoomCandles } from './geometry'
import './review-candles.css'

import type { Candle, SecurityRef, VolumeCandle } from '../contract'

type Props = {
  selected: string
  onSelect: (date: string) => void
} & ({ kind: 'index'; candles: Candle[]; expanded?: never } | { kind: SecurityRef['kind']; candles: VolumeCandle[]; expanded: boolean })

function wheelPixels(event: WheelEvent, pageWidth: number) {
  // Convert line and page scrolling to the same units as a trackpad.
  switch (event.deltaMode) {
    case WheelEvent.DOM_DELTA_LINE:
      return event.deltaY * 16
    case WheelEvent.DOM_DELTA_PAGE:
      return event.deltaY * pageWidth
    default:
      return event.deltaY
  }
}

const chartLabels = {
  index: `上证指数${chartTitles.candles}，选择复盘日期`,
  stock: `个股${chartTitles.candles}`,
  etf: `ETF ${chartTitles.candles}`,
}

export function ReviewCandles({ kind, candles: history, selected, onSelect, expanded }: Props) {
  const formatPrice = kind === 'etf' ? formatEtfPrice : defaultPrice
  const isSecurity = kind !== 'index'
  const [{ ma, bbi }, setIndicators] = useState(() => (isSecurity ? readConfig().stockIndicators : defaultCandleIndicators))
  function toggleIndicator(indicator: keyof typeof defaultCandleIndicators) {
    const current = { ma, bbi }
    const next = { ...current, [indicator]: !current[indicator] }
    setIndicators(next)
    updateConfig({ stockIndicators: next })
  }

  const { candles, indicators } = useMemo(() => {
    const data = isSecurity ? candlesWithIndicators(history) : { candles: history, indicators: {} }
    const offset = history.length - data.candles.length
    const candles = data.candles.map((candle, index) => {
      const previous = history[offset + index - 1]?.close
      const percent = previous ? (candle.close / previous - 1) * 100 : null
      return { ...candle, percent, changeLabel: `涨跌幅 ${formatDelta(percent, '%')}` }
    })
    return { candles, indicators: data.indicators }
  }, [history, isSecurity])
  const lines = Object.entries(indicators).filter(([name]) => expanded && (name === 'BBI' ? bbi : ma))
  const [preview, setPreview] = useState<string>()
  const viewport = useRef<HTMLDivElement>(null)
  const activeIndex = candles.findIndex(c => c.date === (preview ?? selected))
  const active = candles[activeIndex]

  const drag = useRef<{ x: number; left: number } | null>(null)
  const moved = useRef(false)
  const visible = Math.min(visibleCandleCount, candles.length)
  const [view, setView] = useState({ start: candles.length - visible, end: candles.length })

  useLayoutEffect(() => {
    const box = viewport.current
    if (!box) return
    let scale = 1
    let firstDay: number | undefined
    box.style.setProperty('--day-width', `${100 / visible}%`)
    const updateRange = () => {
      if (!box.clientWidth) return
      const width = box.scrollWidth / candles.length
      firstDay = box.scrollLeft / width
      const start = Math.floor(firstDay)
      const end = Math.ceil((box.scrollLeft + box.clientWidth) / width)
      setView(previous => (previous.start === start && previous.end === end ? previous : { start, end }))
    }
    // Cached candles can mount before the parent dialog calls showModal().
    const observer = new ResizeObserver(() => {
      if (!box.clientWidth) return
      // On shrink the browser clamps scrollLeft before the resize callback.
      if (isSecurity && firstDay !== undefined) {
        box.scrollLeft = (firstDay * box.scrollWidth) / candles.length
      } else {
        const current = box.querySelector<HTMLButtonElement>('[aria-pressed=true]')
        if (current) box.scrollLeft = current.offsetLeft + (current.offsetWidth - box.clientWidth) / 2
      }
      updateRange()
    })
    observer.observe(box)
    const zoom = (event: WheelEvent) => {
      if (event.ctrlKey || !event.deltaY) return
      event.preventDefault()
      const delta = wheelPixels(event, box.clientWidth)
      const pointer = event.clientX - box.getBoundingClientRect().left
      const next = zoomCandles(scale, box.scrollLeft, pointer, delta, isSecurity ? visible / candles.length : 1)
      scale = next.scale
      box.style.setProperty('--day-width', `${(100 * scale) / visible}%`)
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
  }, [candles.length, visible, isSecurity])

  function startPan(event: React.PointerEvent<HTMLDivElement>) {
    if (!event.isPrimary || event.button !== 0) return
    moved.current = false
    const target = (event.target as HTMLElement).closest('button') ?? event.currentTarget
    target.setPointerCapture(event.pointerId)
    drag.current = { x: event.clientX, left: event.currentTarget.scrollLeft }
  }

  function pan(event: React.PointerEvent<HTMLDivElement>) {
    if (!drag.current || !event.isPrimary || !(event.buttons & 1)) return
    const box = event.currentTarget
    const offset = event.clientX - drag.current.x
    if (!moved.current && Math.abs(offset) < 4) return
    moved.current = true
    box.dataset.dragging = ''
    box.scrollLeft = drag.current.left - offset
  }

  function endPan(event: React.PointerEvent<HTMLDivElement>) {
    drag.current = null
    delete event.currentTarget.dataset.dragging
  }

  function focusDay(event: React.KeyboardEvent<HTMLButtonElement>) {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
    event.preventDefault()
    const button = event.currentTarget
    const next = event.key === 'ArrowLeft' ? button.previousElementSibling : button.nextElementSibling
    if (next instanceof HTMLButtonElement) next.focus()
  }

  if (!candles.length) return null
  const shown = candles.slice(view.start, view.end)
  const values = lines.flatMap(([, line]) => line.slice(view.start, view.end)).filter(v => v !== null)
  const high = Math.max(...shown.map(c => c.high), ...values)
  const low = Math.min(...shown.map(c => c.low), ...values)
  const labelStep = Math.max(5, Math.ceil((shown.length - 1) / 25) * 5)
  const margin = Math.ceil(shown.length / 16)
  function showDate(index: number) {
    const last = candles.length - 1
    if ((last - index) % labelStep) return false
    return (index === 0 || index >= view.start + margin) && (index === last || index < view.end - margin)
  }

  const y = linearScale(high, low, 0, 100)
  const tickPrice = linearScale(0, 4, high, low)
  const indicatorY = linearScale(high, low, 0, 1000)
  const band = (top: number, bottom: number) => ({
    top: `${y(top)}%`,
    height: `${y(bottom) - y(top)}%`,
  })

  return (
    <div className='review-candles'>
      {active && (
        <div className='candle-detail'>
          <strong>{active.date}</strong>
          <span>开 {formatPrice(active.open)}</span>
          <span>高 {formatPrice(active.high)}</span>
          <span>低 {formatPrice(active.low)}</span>
          <span className={tone(active.close - active.open)}>收 {formatPrice(active.close)}</span>
          <span className={tone(active.percent)}>{active.changeLabel}</span>
          {expanded && 'volume_lots' in active && (
            <>
              <span>量 {formatInteger(active.volume_lots)} 手</span>
              <span>额 {formatAmount(active.amount)}</span>
            </>
          )}
        </div>
      )}
      {expanded && (
        <div className='candle-indicators'>
          <button aria-pressed={ma} onClick={() => toggleIndicator('ma')}>
            MA
          </button>
          <button aria-pressed={bbi} onClick={() => toggleIndicator('bbi')}>
            BBI
          </button>
          {lines.map(([name, line]) => (
            <span key={name} className={name}>
              {name} {formatPrice(line[activeIndex])}
            </span>
          ))}
        </div>
      )}
      <div className='candle-plot'>
        {[0, 1, 2, 3, 4].map(i => (
          <div key={i} className='candle-tick' style={{ top: `${i * 25}%` }}>
            <span>{formatPrice(tickPrice(i))}</span>
          </div>
        ))}
        <div
          ref={viewport}
          className='candle-days'
          role='group'
          aria-label={chartLabels[kind]}
          onPointerDown={startPan}
          onPointerMove={pan}
          onLostPointerCapture={endPan}
          onPointerLeave={() => setPreview(undefined)}
          onBlur={() => setPreview(undefined)}
        >
          {candles.map(({ date, open, close, high, low, changeLabel }, i) => (
            <button
              key={date}
              type='button'
              className={tone(close - open)}
              aria-pressed={date === selected}
              tabIndex={date === selected ? 0 : -1}
              aria-label={`${date} 开 ${open} 高 ${high} 低 ${low} 收 ${close} ${changeLabel}`}
              onPointerEnter={event => {
                if (event.pointerType === 'mouse') setPreview(date)
              }}
              onFocus={() => setPreview(date)}
              onKeyDown={focusDay}
              onClick={event => {
                // Pointer capture sends the click back to the pressed candle after a pan.
                if (event.detail === 0 || !moved.current) onSelect(date)
              }}
            >
              <span className='candle-wick' style={band(high, low)} />
              <span className='candle-body' style={band(Math.max(open, close), Math.min(open, close))} />
              {showDate(i) && <span className='candle-date'>{date.slice(5)}</span>}
            </button>
          ))}
          {lines.length > 0 && (
            <svg
              className='candle-lines'
              aria-hidden='true'
              style={{ width: `calc(var(--day-width) * ${candles.length})` }}
              viewBox={`0 0 ${candles.length} 1000`}
              preserveAspectRatio='none'
            >
              {lines.map(([name, line]) => {
                const { path } = seriesPath(line, i => i + 0.5, indicatorY)
                return (
                  <g key={name} className={name}>
                    {name === 'BBI' && <path className='bbi-outline' d={path} />}
                    <path d={path} />
                  </g>
                )
              })}
            </svg>
          )}
        </div>
      </div>
    </div>
  )
}
