import { useMemo, useState, type PointerEvent } from 'react'
import { breakoutColumns, togglePeriod } from './alert-batch'
import type { Rule } from './alert-engine'
import { breakoutLabel, breakoutLevel, dailyRanges, periodLabel, periods, priceScale, winningPeriod, type Period } from './breakout'
import { usePlotSize } from './charts/usePlotSize'
import type { StockCandle } from './contract'
import { formatDelta } from './presentation'
import { readCandles } from './stock-series'
import { useResource } from './use-json'
import './styles/breakout.css'

type Props = {
  symbol: string
  name: string
  etfName?: string
  date?: string | null
  price?: number
  previousClose?: number | null
  points?: { high?: number | null; low?: number | null; value?: number; price?: number; opening_price?: number | null }[]
  rules: Rule[]
  onChange: (rules: Rule[]) => void
}

export function BreakoutEditor(props: Props) {
  const { data, retry } = useResource(props.symbol, readCandles)
  if (!data?.length) return <div className="alert-editor" role="status">
    {data === undefined ? '加载中…' : <>日 K 暂不可用 <button onClick={retry}>重试</button></>}
  </div>
  return <PriceEditor {...props} rows={data} />
}

function PriceEditor({ symbol, name, etfName, date, price, previousClose, points, rules, onChange, rows }: Props & { rows: StockCandle[] }) {
  const [input, setInput] = useState<string>()
  const [manualPrice, setManualPrice] = useState<number>()
  function editPrice(value: string) {
    setInput(value)
    setManualPrice(Number(value) > 0 ? Number(value) : undefined)
  }
  const decimals = etfName ? 3 : 2
  const step = 10 ** -decimals
  const format = (value: number) => value.toFixed(decimals)
  const current = price ?? rows.at(-1)!.close
  const candles = useMemo(() => {
    const candles = rows.slice(-20)
    const last = candles.at(-1)!
    // Quotes and minute extremes can advance between two reads of the forming candle.
    if (date && date > last.date && price != null && points?.length) {
      const open = points[0]!.opening_price ?? price
      candles.push({ date, open, high: open, low: open, close: price, volume_lots: 0, amount: 0 })
      if (candles.length > 20) candles.shift()
    }
    const today = { ...candles.at(-1)! }
    if (today.date === date) {
      today.close = current
      today.high = Math.max(today.high, current)
      today.low = Math.min(today.low, current)
      for (const point of points ?? []) {
        const value = point.value ?? point.price!
        today.high = Math.max(today.high, point.high ?? value, point.opening_price ?? value, value)
        today.low = Math.min(today.low, point.low ?? value, point.opening_price ?? value, value)
      }
      candles[candles.length - 1] = today
    }
    return candles
  }, [rows, date, price, points, current])
  const today = candles.at(-1)!
  const ranges = dailyRanges(candles.slice(0, -1))
  const tracks = breakoutColumns.map(({ kind, label }) => {
    const saved = rules.find(rule => rule.symbol === symbol && rule.kind === kind)
    const selected: Period[] = saved?.enabled ? saved.periods ?? [1] : []
    const high = kind === 'newHigh'
    const record = high ? today.high : today.low
    return { kind, label, selected, high, record, color: high ? 'var(--up)' : 'var(--down)' }
  })
  const value = input ?? format(current)
  const preview = Number(format(Number(value)))
  const base = previousClose ?? candles.at(-2)?.close
  const lines = new Map<number, { label: string; color: string; period: Period }>()
  const direction = tracks.find(track => track.high ? preview > track.record : preview < track.record)
  const hit = preview > 0 && direction && winningPeriod(direction.selected, direction.high, preview, direction.record, ranges)
  const event = hit && direction ? breakoutLabel(hit, direction.high) : '暂无提醒'
  const color = hit && direction ? direction.color : 'var(--muted)'
  const controls = tracks.map(track => {
    const { kind, label, high, record, selected } = track
    return <div className="breakout-options" key={kind} style={{ color: track.color }}>
      <strong>{label}</strong>
      {periods.map(period => {
        const level = breakoutLevel(high, period, record, ranges)
        const checked = selected.includes(period)
        // Longer periods replace coincident lines, just as they replace shorter alerts.
        if (checked && level != null) lines.set(level, { label: periodLabel(period) + (high ? '高' : '低'), color: track.color, period })
        return <button key={period} aria-pressed={checked} aria-label={periodLabel(period) + label}
          onClick={() => onChange(togglePeriod(rules, { symbol, etfName }, kind, period))}>
          <i aria-hidden="true" />{level == null ? '—' : format(level)}
        </button>
      })}
    </div>
  })
  return <div className="breakout-editor">
    <div className="breakout-caption"><strong>日 K</strong><small>{today.date}</small>
      <small>近 {candles.length} 个交易日 · 元</small></div>
    <BreakoutChart {...{ candles, lines, decimals, preview, current, manualPrice, setInput }} />
    <div className="breakout-options"><span />{periods.map(period => <small key={period}>{periodLabel(period)}</small>)}</div>
    {controls}
    <div className="breakout-input">
      <small>提醒预览</small>
      <button aria-label="降低预览价格" disabled={preview <= step} onClick={() => editPrice(format(preview - step))}>−</button>
      <input aria-label="预览价格" type="number" inputMode="decimal" step={step} min={step} value={value}
        onChange={e => editPrice(e.currentTarget.value)}
        onBlur={() => setInput(preview > 0 ? format(preview) : undefined)} />
      <button aria-label="提高预览价格" onClick={() => editPrice(format(preview + step))}>+</button>
    </div>
    <div className="breakout-notice">
      <strong>{name}</strong><span style={{ color }}>{event}</span>
      {preview > 0 && <b style={{ color }}>{format(preview)} {base ? formatDelta((preview / base - 1) * 100, '%') : ''}</b>}
    </div>
  </div>
}

const priceHeight = 182

function BreakoutChart({ candles, lines, decimals, preview, current, manualPrice, setInput }: {
  candles: StockCandle[]
  lines: Map<number, { label: string; color: string; period: Period }>
  decimals: number
  preview: number
  current: number
  manualPrice?: number
  setInput: (value: string) => void
}) {
  const { ref, width } = usePlotSize()
  const left = decimals === 3 ? 43 : 38
  const right = width - (decimals === 3 ? 94 : 88)
  const dx = (right - left) / candles.length
  const x = (i: number) => left + (i + 0.5) * dx
  // Include typed prices outside the candles without moving the scale under the pointer.
  const scale = priceScale(Math.min(manualPrice ?? current, ...candles.map(row => row.low)),
    Math.max(manualPrice ?? current, ...candles.map(row => row.high)), decimals, priceHeight)
  const { y } = scale
  const volume = Math.max(1, ...candles.map(row => row.volume_lots))
  const format = (price: number) => price.toFixed(decimals)
  function move(event: PointerEvent<SVGSVGElement>) {
    const offset = event.clientY - event.currentTarget.getBoundingClientRect().top
    if (offset >= 0 && offset <= priceHeight) setInput(scale.price(offset))
  }
  const marks = [...lines].map(([price, line]) => ({ ...line, price, cy: y(price) }))
  marks.push({ price: current, label: '现', color: 'var(--accent)', period: 1, cy: y(current) })
  marks.sort((a, b) => b.price - a.price)
  // Fan out labels near equal prices without moving their actual trigger lines.
  let edge = -10
  for (const mark of marks) edge = mark.cy = Math.max(edge + 17, mark.cy)
  edge = priceHeight + 10
  for (let i = marks.length - 1; i >= 0; i--) edge = marks[i]!.cy = Math.min(edge - 17, marks[i]!.cy)
  const cursor = y(preview)
  return <div ref={ref} className="breakout-chart">
    {width > 0 && <svg width="100%" height="238" role="img" aria-label="日 K 与突破价" onPointerMove={move} onPointerDown={move}>
      {[0.08, 0.36, 0.64, 0.92].map(fraction => {
        const cy = priceHeight * fraction
        return <g key={fraction}>
          <text x={left - 4} y={cy + 4} textAnchor="end">{scale.price(cy)}</text>
          <line x1={left} x2={right} y1={cy} y2={cy} stroke="var(--rule)" strokeDasharray="3 4" />
        </g>
      })}
      {candles.map(({ date, open, close, low, high, volume_lots }, i) => {
        const color = close >= open ? 'var(--up)' : 'var(--down)'
        const h = volume_lots / volume * 27
        const bar = Math.max(1, Math.min(18, dx * 0.62))
        return <g key={date} transform={`translate(${x(i)},0)`}>
          <line y1={y(high)} y2={y(low)} stroke={color} />
          <rect x={-bar / 2} y={y(Math.max(open, close))} width={bar} height={Math.max(1, Math.abs(y(open) - y(close)))} fill={color} />
          <rect x={-bar / 2} y={216 - h} width={bar} height={h} fill={color} opacity=".55" />
          {(i === 0 || i === candles.length - 1 || (i === Math.floor(candles.length / 2) && dx * i > 45)) &&
            <text y="232" textAnchor="middle">{date.slice(5).replace('-', '/')}</text>}
        </g>
      })}
      {marks.map(({ price, label, period, color, cy }) => {
        const py = y(price)
        const start = label === '现' ? left : x(Math.max(0, candles.length - Math.max(3, period)))
        return <g key={label} color={color}>
          {label !== '现' && <circle cx={x(candles.findLastIndex(row => (label.endsWith('高') ? row.high : row.low) === price))} cy={py} r="2.4" fill={color} />}
          <line x1={start} x2={right + 3} y1={py} y2={py} stroke={color} strokeDasharray="4 3" />
          <line x1={right + 3} x2={right + 10} y1={py} y2={cy} stroke={color} />
          <text x={right + 12} y={cy + 4}>{label}</text>
          <text x={width} y={cy + 4} textAnchor="end">{format(price)}</text>
        </g>
      })}
      {cursor >= 0 && cursor <= priceHeight && <g>
        <line x1={left} x2={right} y1={cursor} y2={cursor} stroke="var(--ink)" strokeDasharray="2 2" />
        <rect width={left + 2} y={cursor - 8} height="16" rx="3" fill="var(--ink)" />
        <text x={left - 3} y={cursor + 4} textAnchor="end" color="var(--surface)">{format(preview)}</text>
      </g>}
    </svg>}
  </div>
}
