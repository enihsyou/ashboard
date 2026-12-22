import { useMemo, useState, type PointerEvent } from 'react'
import { breakoutColumns, setAlerts, togglePeriod } from './alert-batch'
import type { Rule } from './alert-engine'
import { breakoutLabel, breakoutLevel, breakoutOrigin, dailyRanges, periodLabel, periods, priceScale, winningPeriod, type Period } from './breakout'
import { timePositions } from './charts/geometry'
import { usePlotSize } from './charts/usePlotSize'
import type { StockCandle } from './contract'
import { formatDelta, formatMarketTime } from './presentation'
import { readCandles } from './stock-series'
import { useResource } from './use-json'
import './styles/breakout.css'

type Props = {
  symbol: string
  flipSymbol?: string
  flipLevel?: number
  unit?: string
  etfName?: string
  date?: string | null
  price?: number
  previousClose?: number | null
  asOf?: string | null
  intraday?: { time: string; value: number }[]
  points?: { high?: number | null; low?: number | null; value?: number; price?: number; opening_price?: number | null }[]
  rules: Rule[]
  onChange: (rules: Rule[]) => void
}

function flipPreview(symbol: string, current: number, preview: number, level: number) {
  if (symbol === '*') {
    if (preview > level && current <= level) return { label: '转正', color: 'var(--up)' }
    if (preview < level && current >= level) return { label: '转负', color: 'var(--down)' }
    return
  }
  if (symbol === 'up' || symbol === 'down') {
    const up = symbol === 'up'
    if (preview > level && current <= level) return { label: up ? '上涨家数反超' : '下跌家数反超', color: up ? 'var(--up)' : 'var(--down)' }
    if (preview < level && current >= level) return { label: up ? '下跌家数反超' : '上涨家数反超', color: up ? 'var(--down)' : 'var(--up)' }
    return
  }
  if (preview > level && current <= level) return { label: '由跌转涨', color: 'var(--up)' }
  if (preview < level && current >= level) return { label: '由涨转跌', color: 'var(--down)' }
}

export function BreakoutEditor({ symbol, flipSymbol = symbol, flipLevel, unit = '元', etfName, date, price, previousClose, points, intraday, asOf, rules, onChange }: Props) {
  const { data, retry } = useResource(intraday ? undefined : symbol, readCandles)
  const [cursorPrice, setCursorPrice] = useState<number>()
  const market = !!intraday
  const factor = unit === '亿' ? 1e8 : 1
  const decimals = unit === '家' ? 0 : etfName ? 3 : 2
  const format = (value: number) => (value / factor).toFixed(decimals)
  const current = price ?? intraday?.at(-1)?.value ?? data?.at(-1)?.close
  const minutes = useMemo(() => {
    if (!intraday || current == null) return
    const time = asOf ? formatMarketTime(asOf) : intraday.at(-1)?.time ?? '09:30'
    return [...intraday, { time, value: current }]
  }, [intraday, current, asOf])
  const candles = useMemo(() => {
    if (market) return []
    const candles = data?.slice(-20) ?? []
    const last = candles.at(-1)
    // Quotes and minute extremes can advance between two reads of the forming candle.
    if (date && (!last || date > last.date) && price != null) {
      const open = points?.[0]?.opening_price ?? points?.[0]?.value ?? points?.[0]?.price ?? price
      candles.push({ date, open, high: open, low: open, close: price, volume_lots: 0, amount: 0 })
      if (candles.length > 20) candles.shift()
    }
    if (!candles.length || current == null) return []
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
  }, [data, date, price, points, current, market])
  const values = minutes?.map(point => point.value)
  const today = values ? { high: Math.max(...values), low: Math.min(...values), date } : candles.at(-1)
  const ranges = dailyRanges(candles.slice(0, -1))
  const tracks = breakoutColumns.map(({ kind, label }) => {
    const saved = rules.find(rule => rule.symbol === symbol && rule.kind === kind)
    const selected: Period[] = saved?.enabled ? saved.periods ?? [1] : []
    const high = kind === 'newHigh'
    const record = high ? today?.high : today?.low
    return { kind, label, selected, high, record, color: high !== (symbol === 'down') ? 'var(--up)' : 'var(--down)' }
  })
  const flipChecked = !!rules.find(rule => rule.symbol === flipSymbol && rule.kind === 'flip')?.enabled
  const preview = cursorPrice ?? current
  const base = market ? undefined : previousClose ?? candles.at(-2)?.close
  const flipRef = market ? flipLevel : base
  const breakoutLines = new Map<number, Omit<BreakoutLine, 'price'>>()
  const direction = tracks.find(track => preview != null && track.record != null &&
    (track.high ? preview > track.record : preview < track.record))
  const hit = preview != null && direction?.record != null &&
    winningPeriod(direction.selected, direction.high, preview, direction.record, ranges)
  const flipHit = flipChecked && preview != null && current != null && flipRef != null
    ? flipPreview(symbol, current, preview, flipRef) : undefined
  const events = [hit && direction ? breakoutLabel(hit, direction.high) : undefined, flipHit?.label].filter(Boolean)
  const event = events.length ? events.join(' · ') : '暂无提醒'
  const color = hit && direction ? direction.color : flipHit ? flipHit.color : 'var(--muted)'
  const choices = market ? [1] as const : periods
  const controls = tracks.map(track => {
    const { kind, label, high, record, selected } = track
    return <div className="breakout-options" key={kind} style={{ color: track.color }}>
      {!market && <strong>{label}</strong>}
      {choices.map(period => {
        const level = record == null ? undefined : breakoutLevel(high, period, record, ranges)
        const checked = selected.includes(period)
        // Longer periods replace coincident lines, just as they replace shorter alerts.
        if (checked && level != null) breakoutLines.set(level, {
          label: periodLabel(period) + (high ? '高' : '低'), color: track.color,
          origin: values ? values.indexOf(level) : breakoutOrigin(candles, period, high, level),
        })
        return <button key={period} aria-pressed={checked} aria-label={periodLabel(period) + label}
          onClick={() => onChange(togglePeriod(rules, { symbol, etfName }, kind, period))}>
          <i aria-hidden="true" />{market && <span>{label}</span>}{level == null ? '—' : format(level)}
        </button>
      })}
    </div>
  })
  const lines: BreakoutLine[] = [...breakoutLines].map(([price, line]) => ({ ...line, price }))
  if (flipChecked && flipRef != null) {
    lines.push({
      price: flipRef,
      label: symbol === '*' ? '零轴' : symbol === 'up' || symbol === 'down' ? '反超' : '昨收',
      color: 'var(--accent)',
      origin: market ? 0 : Math.max(0, candles.length - 2),
    })
  }
  const flipControl = <div className={`breakout-options${market ? '' : ' breakout-flip'}`} style={{ color: 'var(--accent)' }}>
    <button aria-pressed={flipChecked} aria-label="涨跌"
      onClick={() => onChange(setAlerts(rules, [{ symbol: flipSymbol, etfName, kind: 'flip' }], !flipChecked))}>
      <i aria-hidden="true" /><span>涨跌</span>
      {flipRef != null && <>{market ? '' : '昨收 '}{format(flipRef)}</>}
    </button>
  </div>
  return <div className="alert-editor breakout-editor">
    {today && current != null && preview != null ? <div className="alert-plot breakout-plot">
      <div className="breakout-caption"><strong>{market ? '今日分时' : '日 K'}</strong><small>{today.date}</small>
        <small>{market ? unit : `近 ${candles.length} 个交易日 · ${unit}`}</small></div>
      <BreakoutChart {...{ candles, lines, decimals, cursorPrice, current, setCursorPrice, factor, minutes }} />
    </div> : <div role="status">
      {market ? '暂无分时数据' : data === undefined ? '加载中…' : <>日 K 暂不可用 <button onClick={retry}>重试</button></>}
    </div>}
    {market ? <div className="breakout-intraday">{controls}{flipControl}</div> : <>
      <div className="breakout-options"><span />{periods.map(period => <small key={period}>{periodLabel(period)}</small>)}</div>
      {controls}
      {flipControl}
    </>}
    {preview != null && <div className="alert-plot-results breakout-notice">
      <strong>提醒预览 ·</strong>
      <span style={{ color }}>{event}</span>
      <strong style={{ color }}>{format(preview)}{market ? unit : ''} {base ? formatDelta((preview / base - 1) * 100, '%') : ''}</strong>
    </div>}
  </div>
}

type BreakoutLine = { price: number; label: string; color: string; origin: number }

function BreakoutChart({ candles, lines, decimals, cursorPrice, current, setCursorPrice, factor, minutes }: {
  candles: StockCandle[]
  lines: BreakoutLine[]
  decimals: number
  cursorPrice?: number
  current: number
  factor: number
  minutes?: Props['intraday']
  setCursorPrice: (price: number) => void
}) {
  const { ref, width } = usePlotSize()
  const priceHeight = minutes ? 212 : 182
  const format = (price: number) => (price / factor).toFixed(decimals)
  const values = minutes ? minutes.map(point => point.value) : candles.flatMap(row => [row.high, row.low])
  const targets = lines.map(line => line.price)
  const low = Math.min(current, ...values, ...targets)
  const high = Math.max(current, ...values, ...targets)
  const left = 9 + 7 * Math.max(format(high).length, format(low).length)
  const right = width - left - 50
  const positions = minutes && timePositions(minutes, 'mainland')
  const dx = (right - left) / (positions ? 240 : candles.length)
  const x = (i: number) => left + (positions ? Math.min(240, Math.max(0, positions[i]!)) : i + 0.5) * dx
  const scale = priceScale(low / factor, high / factor, decimals, priceHeight,
    factor !== 1 ? -Infinity : minutes ? 0 : undefined)
  const y = (value: number) => scale.y(value / factor)
  const volume = Math.max(1, ...candles.map(row => row.volume_lots))
  function move(event: PointerEvent<SVGSVGElement>) {
    const offset = event.clientY - event.currentTarget.getBoundingClientRect().top
    if (offset >= 0 && offset <= priceHeight) setCursorPrice(Number(scale.price(offset)) * factor)
  }
  const marks = lines.map(line => ({ ...line, cy: y(line.price) }))
  marks.sort((a, b) => b.price - a.price)
  // Fan out labels near equal prices without moving their actual trigger lines.
  let edge = -10
  for (const mark of marks) edge = mark.cy = Math.max(edge + 17, mark.cy)
  edge = priceHeight + 10
  for (let i = marks.length - 1; i >= 0; i--) edge = marks[i]!.cy = Math.min(edge - 17, marks[i]!.cy)
  const cursor = cursorPrice == null ? undefined : y(cursorPrice)
  return <div ref={ref} className="breakout-chart">
    {width > 0 && <svg width="100%" height="238" role="img" aria-label={minutes ? '今日分时与日内高低点' : '日 K 与突破价'} onPointerMove={move} onPointerDown={move}>
      {[0.08, 0.36, 0.64, 0.92].map(fraction => {
        const cy = priceHeight * fraction
        return <g key={fraction}>
          <text x={left - 4} y={cy + 4} textAnchor="end">{scale.price(cy)}</text>
          <line x1={left} x2={right} y1={cy} y2={cy} stroke="var(--rule)" strokeDasharray="3 4" />
        </g>
      })}
      {minutes && <>
        <polyline points={minutes.map(({ value }, i) => x(i) + ',' + y(value)).join(' ')}
          stroke="var(--accent)" strokeWidth="1.5" fill="none" />
        <text x={left} y="232">09:30</text>
        <text x={(left + right) / 2} y="232" textAnchor="middle">11:30</text>
        <text x={right} y="232" textAnchor="end">15:00</text>
      </>}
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
      {!minutes && <line x1={left} x2={right} y1={y(current)} y2={y(current)} stroke="var(--accent)" strokeDasharray="4 3" />}
      {marks.map(({ price, label, origin, color, cy }) => {
        const py = y(price)
        const start = x(origin)
        return <g key={label} color={color}>
          <circle cx={start} cy={py} r="2.4" fill={color} />
          <line x1={start} x2={right + 3} y1={py} y2={py} stroke={color} strokeDasharray="4 3" />
          <line x1={right + 3} x2={right + 10} y1={py} y2={cy} stroke={color} />
          <text x={right + 12} y={cy + 4}>{label}</text>
          <text x={width} y={cy + 4} textAnchor="end">{format(price)}</text>
        </g>
      })}
      {cursorPrice != null && cursor != null && cursor >= 0 && cursor <= priceHeight && <g>
        <line x1={left} x2={right} y1={cursor} y2={cursor} stroke="var(--ink)" strokeDasharray="2 2" />
        <rect width={left + 2} y={cursor - 8} height="16" rx="3" fill="var(--ink)" />
        <text x={left - 3} y={cursor + 4} textAnchor="end" color="var(--surface)">{format(cursorPrice)}</text>
      </g>}
    </svg>}
  </div>
}
