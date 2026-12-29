import { linearScale, relaxPositions } from '../charts/kernel'
import { capabilities, type Target } from './target-catalog'
import { hundredMillion } from './alert-constants'
import { priceDecimals } from '../securities/security-catalog'
import { useMemo, useState, type PointerEvent } from 'react'
import { breakoutColumns, setAlerts, togglePeriod } from './alert-batch'
import { flipRuleLabel, type Rule } from './alert-book'
import { breakoutLabel, breakoutLevel, breakoutOrigin, dailyRanges, flipPreview, periodLabel, periods, priceScale, winningPeriod, type Period } from './breakout'
import { barTime, timePositions, tradingSessions } from '../charts/geometry'
import { usePlotSize } from '../charts/usePlotSize'
import type { VolumeCandle } from '../contract'
import { formatDelta, formatMarketTime } from '../presentation'
import { readCandles } from '../securities/security-series'
import { useResource } from '../use-json'
import '../styles/breakout.css'

type IntradayPoint = { time: string; value: number }

type Props = {
  target: Target
  flipLevel?: number
  unit?: string
  date?: string | null
  price?: number
  previousClose?: number | null
  asOf?: string | null
  intraday?: IntradayPoint[]
  counterpart?: {
    current?: number
    flat?: number | null
    intraday: IntradayPoint[]
  }
  points?: { high?: number | null; low?: number | null; value?: number; price?: number; opening_price?: number | null }[]
  rules: Rule[]
  onChange: (rules: Rule[]) => void
}

export function BreakoutEditor({ target, flipLevel, unit = '元', date, price, previousClose, points, intraday, counterpart, asOf, rules, onChange }: Props) {
  const { symbol, kind } = target
  const isBreadth = kind === 'breadth'
  const market = !capabilities(target).supportsDailyBreakout
  const { data, retry } = useResource(market ? undefined : symbol, readCandles)
  const [cursorPrice, setCursorPrice] = useState<number>()
  const factor = unit === '亿' ? hundredMillion : 1
  const decimals = priceDecimals(kind)
  const format = (value: number) => (value / factor).toFixed(decimals)
  const current = price ?? intraday?.at(-1)?.value ?? data?.at(-1)?.close
  const counterpartCurrent = counterpart?.current ?? counterpart?.intraday.at(-1)?.value
  const latestTime = asOf ? formatMarketTime(asOf) : intraday?.at(-1)?.time ?? barTime(0)
  const minutes = useMemo(() => {
    if (!intraday || current == null) return
    return [...intraday, { time: latestTime, value: current }]
  }, [intraday, current, latestTime])
  const counterpartMinutes = useMemo(() => {
    if (!counterpart || counterpartCurrent == null) return
    return [...counterpart.intraday, { time: latestTime, value: counterpartCurrent }]
  }, [counterpart, counterpartCurrent, latestTime])
  const activeTotal = isBreadth && current != null && counterpartCurrent != null
    ? current + counterpartCurrent : undefined
  const candles = useMemo(() => {
    if (market) return []
    const candles = data?.slice(-periods.at(-1)!) ?? []
    const last = candles.at(-1)
    // Quotes and minute extremes can advance between two reads of the forming candle.
    if (date && (!last || date > last.date) && price != null) {
      const open = points?.[0]?.opening_price ?? points?.[0]?.value ?? points?.[0]?.price ?? price
      candles.push({ date, open, high: open, low: open, close: price, volume_lots: 0, amount: 0 })
      if (candles.length > periods.at(-1)!) candles.shift()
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
  const choices = market ? [1] as const : periods
  const tracks = breakoutColumns.map(({ kind, label }) => {
    const saved = rules.find(rule => rule.target.symbol === symbol && rule.kind === kind)
    const selected: Period[] = saved?.enabled ? saved.periods ?? [1] : []
    const high = kind === 'newHigh'
    const record = high ? today?.high : today?.low
    const options = choices.map(period => ({
      period, checked: selected.includes(period),
      level: record == null ? undefined : breakoutLevel(high, period, record, ranges),
    }))
    return {
      kind, label: isBreadth ? '上涨' + label : label, selected, high, record, options,
      color: high ? 'var(--up)' : 'var(--down)',
    }
  })
  const flipChecked = !!rules.find(rule => rule.target.symbol === symbol && rule.kind === 'flip')?.enabled
  const preview = cursorPrice ?? current
  const previewDown = activeTotal != null && preview != null ? Math.max(0, Math.round(activeTotal - preview)) : undefined
  const base = market ? undefined : previousClose ?? candles.at(-2)?.close
  const flipRef = market ? flipLevel : base
  const direction = tracks.find(track => preview != null && track.record != null &&
    (track.high ? preview > track.record : preview < track.record))
  const hit = preview != null && direction?.record != null &&
    winningPeriod(direction.selected, direction.high, preview, direction.record, ranges)
  const flipHit = flipChecked && preview != null && current != null && flipRef != null
    ? flipPreview(symbol, current, preview, flipRef) : undefined
  const breakoutText = hit && direction ? (isBreadth ? '上涨' : '') + breakoutLabel(hit, direction.high) : undefined
  const event = [breakoutText, flipHit?.label].filter(Boolean).join(' · ') || '暂无提醒'
  const color = hit && direction ? direction.color : flipHit?.color ?? 'var(--muted)'
  // A longer period replaces coincident lines, just as it replaces shorter alerts.
  const breakoutLines = new Map<number, BreakoutLine>()
  for (const { options, high, color } of tracks) {
    for (const { period, level, checked } of options) {
      if (!checked || level == null) continue
      breakoutLines.set(level, {
        price: level, color, label: periodLabel(period) + (high ? '高' : '低'),
        origin: values ? values.indexOf(level) : breakoutOrigin(candles, period, high, level),
      })
    }
  }
  const lines = [...breakoutLines.values()]
  if (flipChecked && flipRef != null) {
    lines.push({
      price: flipRef,
      label: symbol === 'funding' ? '零轴' : isBreadth ? '反超' : '昨收',
      color: 'var(--accent)',
      origin: market ? 0 : Math.max(0, candles.length - 2),
    })
  }

  const controls = tracks.map(({ kind, label, color, options }) => (
    <div className="breakout-options" key={kind} style={{ color }}>
      {!market && <strong>{label}</strong>}
      {options.map(({ period, checked, level }) => (
        <button key={period} type="button" aria-pressed={checked}
          aria-label={market ? label : periodLabel(period) + label}
          onClick={() => onChange(togglePeriod(rules, target, kind, period))}>
          <i className="alert-check" aria-hidden="true" />
          {market && <span>{label}</span>}
          {level == null ? '—' : format(level)}
        </button>
      ))}
    </div>
  ))
  const flipText = flipRuleLabel(target)
  const flipControl = <div className={`breakout-options${market ? '' : ' breakout-flip'}`} style={{ color: 'var(--accent)' }}>
    <button type="button" aria-pressed={flipChecked} aria-label={flipText}
      onClick={() => onChange(setAlerts(rules, [{ target, kind: 'flip' }], !flipChecked))}>
      <i className="alert-check" aria-hidden="true" /><span>{flipText}</span>
      {flipRef != null && <>{market ? '' : '昨收 '}{format(flipRef)}</>}
    </button>
  </div>
  return <div className="alert-editor breakout-editor">
    {today && current != null && preview != null ? <div className="alert-plot breakout-plot">
      <div className="breakout-caption">
        <strong>{market ? '今日分时' : '日 K'}</strong>
        <small>{today.date}</small>
        {isBreadth && counterpartCurrent != null ? <span className="breakout-breadth-stats">
          <span className="positive">涨 {format(current)}</span>
          <span className="negative">跌 {format(counterpartCurrent)}</span>
          {counterpart?.flat != null && <small>平 {format(counterpart.flat)}</small>}
        </span> : <small>{market ? unit : `近 ${candles.length} 个交易日 · ${unit}`}</small>}
      </div>
      <BreakoutChart {...{
        candles, lines, decimals, cursorPrice, current, setCursorPrice, factor, minutes,
        counterpartMinutes, counterpartCurrent, activeTotal,
      }} />
    </div> : <div role="status">
      {market ? '暂无分时数据' : data === undefined ? '加载中…' : <>日 K 暂不可用 <button type="button" onClick={retry}>重试</button></>}
    </div>}
    {market ? <div className="breakout-intraday">{controls}{flipControl}</div> : <>
      <div className="breakout-options"><span />{periods.map(period => <small key={period}>{periodLabel(period)}</small>)}</div>
      {controls}
      {flipControl}
    </>}
    {preview != null && <div className="alert-plot-results breakout-notice" aria-live="polite">
      <strong>提醒预览 ·</strong>
      <span style={{ color }}>{event}</span>
      {isBreadth && previewDown != null
        ? <span className="breakout-preview-breadth">
            <strong style={{ color }}>涨 {format(preview)}</strong>
            <small>跌 {format(previewDown)} {unit}</small>
          </span>
        : <strong style={{ color }}>{format(preview)}{market ? unit : ''} {base ? formatDelta((preview / base - 1) * 100, '%') : ''}</strong>}
    </div>}
  </div>
}

const labelInset = 7
const labelSpacing = 17

type BreakoutLine = { price: number; label: string; color: string; origin: number }

function BreakoutChart({
  candles, lines, decimals, cursorPrice, current, setCursorPrice, factor, minutes,
  counterpartMinutes, counterpartCurrent, activeTotal,
}: {
  candles: VolumeCandle[]
  lines: BreakoutLine[]
  decimals: number
  cursorPrice?: number
  current: number
  factor: number
  minutes?: IntradayPoint[]
  counterpartMinutes?: IntradayPoint[]
  counterpartCurrent?: number
  activeTotal?: number
  setCursorPrice: (price: number) => void
}) {
  const { ref, width } = usePlotSize()
  const priceHeight = minutes ? 212 : 182
  const format = (price: number) => (price / factor).toFixed(decimals)
  const values = minutes ? minutes.map(point => point.value) : candles.flatMap(row => [row.high, row.low])
  const counterpartValues = counterpartMinutes?.map(point => point.value) ?? []
  const targets = lines.map(line => line.price)
  const low = Math.min(current, ...values, ...counterpartValues, ...(counterpartCurrent == null ? [] : [counterpartCurrent]), ...targets)
  const high = Math.max(current, ...values, ...counterpartValues, ...(counterpartCurrent == null ? [] : [counterpartCurrent]), ...targets)
  const left = 9 + 7 * Math.max(format(high).length, format(low).length)
  const right = width - left - 50
  const positions = minutes && timePositions(minutes, 'mainland')
  const { duration, morningMinutes, close } = tradingSessions.mainland
  const columns = positions ? duration : candles.length
  const dx = (right - left) / columns
  const position = linearScale(0, columns, left, right)
  const x = (i: number) => position(positions ? Math.min(duration, Math.max(0, positions[i]!)) : i + 0.5)
  const scale = priceScale(low / factor, high / factor, decimals, priceHeight,
    factor !== 1 ? -Infinity : minutes ? 0 : undefined)
  const y = (value: number) => scale.y(value / factor)
  const volume = Math.max(1, ...candles.map(row => row.volume_lots))
  const bar = Math.max(1, Math.min(18, dx * 0.62))
  const path = (points: IntradayPoint[]) => points.map(({ value }, i) => x(i) + ',' + y(value)).join(' ')
  function move(event: PointerEvent<SVGSVGElement>) {
    const offset = event.clientY - event.currentTarget.getBoundingClientRect().top
    if (offset >= 0 && offset <= priceHeight) setCursorPrice(Number(scale.price(offset)) * factor)
  }
  const labels = relaxPositions(lines.map(line => y(line.price)), labelInset, priceHeight - labelInset, labelSpacing)
  const cursor = cursorPrice == null ? undefined : y(cursorPrice)
  const mirrorPrice = activeTotal != null && cursorPrice != null ? Math.max(0, activeTotal - cursorPrice) : undefined
  const mirror = mirrorPrice == null ? undefined : y(mirrorPrice)
  const chartLabel = counterpartMinutes ? '今日涨跌家数分时与日内高低点' : minutes ? '今日分时与日内高低点' : '日 K 与突破价'
  return <div ref={ref} className="breakout-chart">
    {width > 0 && <svg width="100%" height="238" role="img" aria-label={chartLabel} onPointerMove={move} onPointerDown={move}>
      {[0.08, 0.36, 0.64, 0.92].map(fraction => {
        const cy = priceHeight * fraction
        return <g key={fraction}>
          <text x={left - 4} y={cy + 4} textAnchor="end">{scale.price(cy)}</text>
          <line x1={left} x2={right} y1={cy} y2={cy} stroke="var(--rule)" strokeDasharray="3 4" />
        </g>
      })}
      {counterpartMinutes && <polyline points={path(counterpartMinutes)}
        stroke="var(--down)" strokeWidth="1.25" opacity=".72" fill="none" />}
      {minutes && <>
        <polyline points={path(minutes)}
          stroke={counterpartMinutes ? 'var(--up)' : 'var(--accent)'} strokeWidth={counterpartMinutes ? '1.6' : '1.5'} fill="none" />
        <text x={left} y="232">{barTime(0)}</text>
        <text x={position(morningMinutes)} y="232" textAnchor="middle">{barTime(morningMinutes)}</text>
        <text x={right} y="232" textAnchor="end">{close}</text>
      </>}
      {candles.map(({ date, open, close, low, high, volume_lots }, i) => {
        const color = close >= open ? 'var(--up)' : 'var(--down)'
        const h = volume_lots / volume * 27
        return <g key={date} transform={`translate(${x(i)},0)`}>
          <line y1={y(high)} y2={y(low)} stroke={color} />
          <rect x={-bar / 2} y={y(Math.max(open, close))} width={bar} height={Math.max(1, Math.abs(y(open) - y(close)))} fill={color} />
          <rect x={-bar / 2} y={216 - h} width={bar} height={h} fill={color} opacity=".55" />
          {(i === 0 || i === candles.length - 1 || (i === Math.floor(candles.length / 2) && dx * i > 45)) &&
            <text y="232" textAnchor="middle">{date.slice(5).replace('-', '/')}</text>}
        </g>
      })}
      {!minutes && <line x1={left} x2={right} y1={y(current)} y2={y(current)} stroke="var(--accent)" strokeDasharray="4 3" />}
      {lines.map(({ price, label, origin, color }, i) => {
        const cy = labels[i]!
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
      {mirror != null && mirror >= 0 && mirror <= priceHeight &&
        <line x1={left} x2={right} y1={mirror} y2={mirror} stroke="var(--down)" strokeDasharray="2 3" opacity=".55" />}
      {cursorPrice != null && cursor != null && cursor >= 0 && cursor <= priceHeight && <g>
        <line x1={left} x2={right} y1={cursor} y2={cursor} stroke="var(--ink)" strokeDasharray="2 2" />
        <rect width={left + 2} y={cursor - 8} height="16" rx="3" fill="var(--ink)" />
        <text x={left - 3} y={cursor + 4} textAnchor="end" color="var(--surface)">{format(cursorPrice)}</text>
      </g>}
    </svg>}
  </div>
}
