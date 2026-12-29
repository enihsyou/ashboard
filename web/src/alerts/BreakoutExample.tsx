import { speechStatusView } from './speech-status'
import { linearScale } from '../charts/kernel'
import { useRef, useState, type PointerEvent } from 'react'
import { previewBreakouts } from './breakout-monitor'

const example = [0, 1, 1, 3, 5, 4, 3, 2, 1, 2, 2, 4, 5, 4, 4, 5, 6, 4, 3, 1, 2, 4, 5, 6, 7]
const last = example.length - 1
const tickPercent = linearScale(0, last, 0, 100)
const pricePercent = linearScale(10, -10, 0, 100)
const x = (i: number) => tickPercent(i) + '%'
const y = (cents: number) => pricePercent(cents) + '%'
const price = (cents: number) => ((1000 + cents) / 100).toFixed(2)
const time = (i: number) => '10:0' + Math.floor(i / 4) + ':' + String((i % 4) * 15).padStart(2, '0')

export function BreakoutExample() {
  const [line, setLine] = useState(example)
  const [cursor, setCursor] = useState<number | null>(null)
  const pen = useRef<number | null>(null)
  const prices = line.map(cents => (1000 + cents) / 100)
  const highs = previewBreakouts(prices, 'newHigh', 15)
  const lows = previewBreakouts(prices, 'newLow', 15)
  const active =
    cursor == null
      ? []
      : [highs[cursor], lows[cursor]].flatMap(event =>
          event ? [event.state === 'speech' ? '播报「' + event.label + '」' : event.label] : [],
        )

  function draw(event: PointerEvent<HTMLDivElement>) {
    const plot = event.currentTarget
    const bounds = plot.getBoundingClientRect()
    const tick = Math.max(0, Math.min(last, Math.round(((event.clientX - bounds.left) / bounds.width) * last)))
    setCursor(tick)
    if (!plot.hasPointerCapture(event.pointerId)) return
    const cents = Math.max(-10, Math.min(10, Math.round(10 - ((event.clientY - bounds.top) / bounds.height) * 20)))
    const from = pen.current ?? tick
    pen.current = tick
    setLine(old => {
      const next = old.slice()
      const stroke = linearScale(from, tick, old[from]!, cents)
      for (let i = Math.max(1, Math.min(from, tick)); i <= Math.max(from, tick); i++) {
        next[i] = from === tick ? cents : Math.round(stroke(i))
      }
      return next
    })
  }

  function editPoint(event: React.KeyboardEvent<HTMLDivElement>) {
    const i = cursor || 1
    if (event.key === 'ArrowLeft') setCursor(Math.max(1, i - 1))
    else if (event.key === 'ArrowRight') setCursor(Math.min(last, i + 1))
    else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      setCursor(i)
      const cents = line[i]! + (event.key === 'ArrowUp' ? 1 : -1)
      setLine(line.with(i, Math.min(10, Math.max(-10, cents))))
    } else return
    event.preventDefault()
  }

  function reset(points: number[]) {
    setLine(points)
    setCursor(null)
  }

  return (
    <div className='help-breakout'>
      <div className='trace-tools'>
        <span>拖动画线 · 每格 0.01 元</span>
        <button type='button' onClick={() => reset(example)}>
          恢复示例
        </button>
        <button type='button' onClick={() => reset(example.map(() => 0))}>
          清空
        </button>
      </div>
      <div
        className='help-trace'
        role='slider'
        tabIndex={0}
        aria-label='绘制个股分时线，左右选时间，上下改价格'
        aria-valuemin={9.9}
        aria-valuemax={10.1}
        aria-valuenow={prices[cursor ?? 1]}
        aria-valuetext={time(cursor ?? 1) + ' ' + price(line[cursor ?? 1]!) + ' 元'}
        onPointerDown={event => {
          if (!event.isPrimary || event.button !== 0) return
          event.currentTarget.setPointerCapture(event.pointerId)
          draw(event)
        }}
        onPointerMove={event => {
          if (event.isPrimary) draw(event)
        }}
        onLostPointerCapture={() => {
          pen.current = null
        }}
        onPointerLeave={event => {
          if (event.pointerType === 'mouse') setCursor(null)
        }}
        onKeyDown={editPoint}
      >
        {[-10, -5, 0, 5, 10].map(cents => (
          <span className='trace-price' key={cents} style={{ top: y(cents) }}>
            {price(cents)}
          </span>
        ))}
        {[0, 8, 16, 24].map(i => (
          <span className='trace-time' key={i} style={{ left: x(i) }}>
            {time(i).slice(0, 5)}
          </span>
        ))}
        <svg viewBox='0 0 24 20' preserveAspectRatio='none' aria-hidden='true'>
          <polyline
            points={line.map((cents, i) => i + ',' + (10 - cents)).join(' ')}
            fill='none'
            stroke='currentColor'
            strokeWidth='2'
            strokeLinejoin='round'
            vectorEffect='non-scaling-stroke'
          />
        </svg>
        {[highs, lows].map((events, side) =>
          events.map(
            (event, i) =>
              event && (
                <span
                  key={i}
                  className='trace-mark'
                  data-side={side}
                  data-state={event.state}
                  style={{ left: x(i), top: side ? y(line[i]!) : 0, bottom: side ? 0 : y(-line[i]!) }}
                >
                  {event.state === 'speech' && <b>{event.label}</b>}
                </span>
              ),
          ),
        )}
        {cursor != null && <i className='trace-cursor' style={{ left: x(cursor), top: y(line[cursor]!) }} />}
      </div>
      <div className='trace-caption' aria-live='polite'>
        {cursor == null ? (
          <>
            <span>● 播报</span>
            <span>○ {speechStatusView('small').text}</span>
            <span>◆ 等待</span>
          </>
        ) : (
          <>
            <span>
              {time(cursor)} · {price(line[cursor]!)} 元
            </span>
            <span>{cursor === 0 ? '起点' : active.join('、') || '不播报'}</span>
          </>
        )}
      </div>
    </div>
  )
}
