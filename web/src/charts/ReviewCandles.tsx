import { linearScale } from './kernel'
import { priceDecimals } from '../stock-catalog'
import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { defaultStockIndicators, preferences } from '../preferences'
import { formatAmount, formatDelta, formatInteger, formatPrice as defaultPrice, tone } from '../presentation'
import { seriesPath, stockChartData, zoomCandles } from './geometry'
import { measureWork } from '../performance-sample'
import './review-candles.css'

import type { Candle, StockCandle } from '../contract'

type Props = { etf?: boolean } & ({
  expanded?: never
  candles: Candle[]
  selected: string
  onSelect: (date: string) => void
} | {
  expanded: boolean
  candles: StockCandle[]
  selected: string
  onSelect: (date: string) => void
})

export function ReviewCandles({ etf, candles: history, selected, onSelect, expanded }: Props) {
  const formatPrice = etf ? (value: number | null | undefined) => value?.toFixed(priceDecimals('etf')) ?? '—' : defaultPrice
  const stock = expanded !== undefined
  const [{ ma, bbi }, setIndicators] = useState(() =>
    stock ? preferences.stockIndicators.read() : defaultStockIndicators,
  )
  function toggleIndicator(indicator: keyof typeof defaultStockIndicators) {
    const current = { ma, bbi }
    const next = { ...current, [indicator]: !current[indicator] }
    setIndicators(next)
    preferences.stockIndicators.write(next)
  }

  const { candles, indicators } = useMemo(() => measureWork(stock ? '个股日 K 数据准备' : '复盘日 K 数据准备', () => {
    const data = stock ? stockChartData(history) : { candles: history, indicators: {} }
    const offset = history.length - data.candles.length
    const candles = data.candles.map((candle, index) => {
      const previous = history[offset + index - 1]?.close
      const percent = previous ? (candle.close / previous - 1) * 100 : null
      return { ...candle, percent, changeLabel: `涨跌幅 ${formatDelta(percent, '%')}` }
    })
    return { candles, indicators: data.indicators }
  }), [history, stock])
  const lines = Object.entries(indicators).filter(([name]) => expanded && (name === 'BBI' ? bbi : ma))
  const [preview, setPreview] = useState<string>()
  const viewport = useRef<HTMLDivElement>(null)
  const activeIndex = candles.findIndex(c => c.date === (preview ?? selected))
  const active = candles[activeIndex]

  const drag = useRef<{ x: number; left: number } | null>(null)
  const moved = useRef(false)
  const visible = Math.min(25, candles.length)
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
      setView(previous => previous.start === start && previous.end === end ? previous : { start, end })
    }
    // Cached candles can mount before the parent dialog calls showModal().
    const observer = new ResizeObserver(() => {
      if (!box.clientWidth) return
      // On shrink the browser clamps scrollLeft before the resize callback.
      if (stock && firstDay !== undefined) {
        box.scrollLeft = firstDay * box.scrollWidth / candles.length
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
      const unit = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16
        : event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? box.clientWidth : 1
      const pointer = event.clientX - box.getBoundingClientRect().left
      const next = zoomCandles(scale, box.scrollLeft, pointer, event.deltaY * unit, stock ? visible / candles.length : 1)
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
  }, [candles.length, visible, stock])

  if (!candles.length) return null
  const shown = candles.slice(view.start, view.end)
  const values = lines.flatMap(([, line]) => line.slice(view.start, view.end)).filter(v => v !== null)
  const high = Math.max(...shown.map(c => c.high), ...values)
  const low = Math.min(...shown.map(c => c.low), ...values)
  const labelStep = Math.max(5, Math.ceil((shown.length - 1) / 25) * 5)
  const margin = Math.ceil(shown.length / 16)
  const y = linearScale(high, low, 0, 100)
  const tickPrice = linearScale(0, 4, high, low)
  const indicatorY = linearScale(high, low, 0, 1000)
  const band = (top: number, bottom: number) => ({
    top: `${y(top)}%`,
    height: `${y(bottom) - y(top)}%`,
  })

  return (
    <div className="review-candles">
      {active && <div className="candle-detail">
        <strong>{active.date}</strong>
        <span>开 {formatPrice(active.open)}</span>
        <span>高 {formatPrice(active.high)}</span>
        <span>低 {formatPrice(active.low)}</span>
        <span className={tone(active.close - active.open)}>收 {formatPrice(active.close)}</span>
        <span className={tone(active.percent)}>{active.changeLabel}</span>
        {expanded && 'volume_lots' in active && <>
          <span>量 {formatInteger(active.volume_lots)} 手</span>
          <span>额 {formatAmount(active.amount)}</span>
        </>}
      </div>}
      {expanded && <div className="candle-indicators">
        <button aria-pressed={ma} onClick={() => toggleIndicator('ma')}>MA</button>
        <button aria-pressed={bbi} onClick={() => toggleIndicator('bbi')}>BBI</button>
        {lines.map(([name, line]) => <span key={name} className={name}>
          {name} {formatPrice(line[activeIndex])}
        </span>)}
      </div>}
      <div className="candle-plot">
        {[0, 1, 2, 3, 4].map(i => (
          <div key={i} className="candle-tick" style={{ top: `${i * 25}%` }}>
            <span>{formatPrice(tickPrice(i))}</span>
          </div>
        ))}
        <div ref={viewport} className="candle-days" role="group" aria-label={stock ? '个股日 K 线' : '上证指数日 K 线，选择复盘日期'}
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
          {candles.map(({ date, open, close, high, low, changeLabel }, i) => (
            <button key={date} type="button" className={tone(close - open)}
              aria-pressed={date === selected} tabIndex={date === selected ? 0 : -1}
              aria-label={`${date} 开 ${open} 高 ${high} 低 ${low} 收 ${close} ${changeLabel}`}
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
              {(candles.length - 1 - i) % labelStep === 0 &&
                (i === 0 || i >= view.start + margin) &&
                (i === candles.length - 1 || i < view.end - margin) &&
                <span className="candle-date">{date.slice(5)}</span>}
            </button>
          ))}
          {lines.length > 0 && <svg className="candle-lines" aria-hidden="true"
            style={{ width: `calc(var(--day-width) * ${candles.length})` }}
            viewBox={`0 0 ${candles.length} 1000`} preserveAspectRatio="none">
            {lines.map(([name, line]) => {
              const { path } = seriesPath(line, i => i + .5, indicatorY)
              return <g key={name} className={name}>
                {name === 'BBI' && <path className="bbi-outline" d={path} />}
                <path d={path} />
              </g>
            })}
          </svg>}
        </div>
      </div>
    </div>
  )
}
