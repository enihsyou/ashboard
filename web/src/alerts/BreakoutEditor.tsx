import { chartTitles, copy } from '../copy'
import { useState, type PointerEvent, type ReactNode } from 'react'
import { barTime, mainlandSession } from '../market/trading-time'
import { seriesPath, timePositions } from '../charts/geometry'
import { linearScale, relaxPositions } from '../charts/kernel'
import { usePlotSize } from '../charts/usePlotSize'
import { formatDelta } from '../presentation'
import { readCandles } from '../securities/security-series'
import { useResource } from '../use-json'
import { toggleBreakout, type BreakoutChange } from './alert-batch'
import type { Rule } from './alert-book'
import { periodLabel, periods, priceScale } from './breakout'
import { breakoutAxes, breakoutSamples, breakoutView, previewAt, type BreakoutSource, type BreakoutView } from './breakout-view'
import { capabilities } from './target-catalog'
import '../styles/breakout.css'

type Props = BreakoutSource & {
  rules: Rule[]
  onChange: (rules: Rule[]) => void
}

export function BreakoutEditor({ rules, onChange, ...source }: Props) {
  const { target } = source
  const symbol = capabilities(target).supportsDailyBreakout ? target.symbol : undefined
  const { data, retry } = useResource(symbol, readCandles)
  const view = breakoutView(source, rules, data)

  function emptyState() {
    if (view.market) return copy.noIntraday
    if (data === undefined) return copy.loading
    return (
      <>
        {copy.candlesUnavailable}{' '}
        <button type='button' onClick={retry}>
          {copy.retry}
        </button>
      </>
    )
  }

  return (
    <BreakoutPanel view={view} empty={emptyState()}>
      <BreakoutControls view={view} rules={rules} onChange={onChange} />
    </BreakoutPanel>
  )
}

function BreakoutPanel({ view, empty, children }: { view: BreakoutView; empty: ReactNode; children: ReactNode }) {
  const [cursor, setCursor] = useState<number>()
  const { today, current } = view
  const price = cursor ?? current
  const preview = price == null ? undefined : previewAt(view, price)
  return (
    <div className='alert-editor breakout-editor'>
      {today && preview ? (
        <div className='alert-plot breakout-plot'>
          <Caption view={view} />
          <BreakoutChart view={view} cursor={cursor == null ? undefined : preview} onMove={setCursor} />
        </div>
      ) : (
        <div role='status'>{empty}</div>
      )}
      {children}
      {preview && <Preview view={view} preview={preview} />}
    </div>
  )
}

function Caption({ view }: { view: BreakoutView }) {
  const { market, candles, today, flat, current, falling, format, unit } = view
  const down = falling?.at(-1)?.value
  return (
    <div className='breakout-caption'>
      <strong>{market ? '今日分时' : chartTitles.candles}</strong>
      <small>{today?.date}</small>
      {down != null && current != null ? (
        <span className='breakout-breadth-stats'>
          <span className='positive'>涨 {format(current)}</span>
          <span className='negative'>跌 {format(down)}</span>
          {flat != null && <small>平 {format(flat)}</small>}
        </span>
      ) : (
        <small>{market ? unit : `近 ${candles.length} 个交易日 · ${unit}`}</small>
      )}
    </div>
  )
}

function BreakoutControls({ view, rules, onChange }: Pick<Props, 'rules' | 'onChange'> & { view: BreakoutView }) {
  const { target, tracks, market, format, reference, flip } = view
  const toggle = (change: BreakoutChange) => onChange(toggleBreakout(rules, target, change))
  const controls = tracks.map(({ kind, label, color, options }) => (
    <div className='breakout-options' key={kind} style={{ color }}>
      {!market && <strong>{label}</strong>}
      {options.map(({ period, checked, level }) => (
        <button
          key={period}
          type='button'
          aria-pressed={checked}
          aria-label={market ? label : periodLabel(period) + label}
          onClick={() => toggle({ kind, period })}
        >
          <i className='alert-check' aria-hidden='true' />
          {market && <span>{label}</span>}
          {level == null ? '—' : format(level)}
        </button>
      ))}
    </div>
  ))
  const flipControl = (
    <div className={market ? 'breakout-options' : 'breakout-options breakout-flip'} style={{ color: 'var(--accent)' }}>
      <button type='button' aria-pressed={flip.checked} aria-label={flip.label} onClick={() => toggle({ kind: 'flip' })}>
        <i className='alert-check' aria-hidden='true' />
        <span>{flip.label}</span>
        {reference != null && (
          <>
            {!market && `${view.referenceLabel} `}
            {format(reference)}
          </>
        )}
      </button>
    </div>
  )
  if (market)
    return (
      <div className='breakout-intraday'>
        {controls}
        {flipControl}
      </div>
    )
  return (
    <>
      <div className='breakout-options'>
        <span />
        {periods.map(period => (
          <small key={period}>{periodLabel(period)}</small>
        ))}
      </div>
      {controls}
      {flipControl}
    </>
  )
}

type PreviewValue = ReturnType<typeof previewAt>

function Preview({ view, preview }: { view: BreakoutView; preview: PreviewValue }) {
  const { market, format, reference, unit } = view
  const { price, event, color, down } = preview
  const delta = !market && reference ? formatDelta((price / reference - 1) * 100, '%') : ''
  return (
    <div className='alert-plot-results breakout-notice' aria-live='polite'>
      <strong>提醒预览 ·</strong>
      <span style={{ color }}>{event}</span>
      {down != null ? (
        <span className='breakout-preview-breadth'>
          <strong style={{ color }}>涨 {format(price)}</strong>
          <small>
            跌 {format(down)} {unit}
          </small>
        </span>
      ) : (
        <strong style={{ color }}>
          {format(price)}
          {market ? unit : ''} {delta}
        </strong>
      )}
    </div>
  )
}

function chartLayout(view: BreakoutView, axes: ReturnType<typeof breakoutAxes>) {
  const { candles, lines, decimals, factor, minutes, falling, floor } = view
  const priceHeight = minutes ? 212 : 182
  const values = minutes ? minutes.map(point => point.value) : candles.flatMap(row => [row.high, row.low])
  if (view.current != null) values.push(view.current)
  for (const point of falling ?? []) values.push(point.value)
  for (const line of lines) values.push(line.price)
  const low = Math.min(...values)
  const high = Math.max(...values)
  const { left, right, labelInset, labelSpacing, cursorHeight } = axes
  const positions = minutes && timePositions(minutes, 'CN')
  const { duration } = mainlandSession
  const columns = positions ? duration : candles.length
  const dx = (right - left) / columns
  const position = linearScale(0, columns, left, right)
  const x = (i: number) => position(positions ? Math.min(duration, Math.max(0, positions[i]!)) : i + 0.5)
  const scale = priceScale(low / factor, high / factor, decimals, priceHeight, floor)
  const y = (value: number) => scale.y(value / factor)
  const volume = Math.max(1, ...candles.map(row => row.volume_lots))
  const bar = Math.max(1, Math.min(18, dx * 0.62))
  const path = (points: { value: number }[]) =>
    seriesPath(
      points.map(point => point.value),
      x,
      y,
      positions,
    ).path
  const labels = relaxPositions(
    lines.map(line => y(line.price)),
    labelInset,
    priceHeight - labelInset,
    labelSpacing,
  )
  return { priceHeight, left, right, dx, position, x, scale, y, volume, bar, path, labels, cursorHeight }
}

function BreakoutChart({
  view,
  cursor: selection,
  onMove,
}: {
  view: BreakoutView
  cursor?: PreviewValue
  onMove: (price: number) => void
}) {
  const { ref, width, text } = usePlotSize(breakoutSamples)
  const { candles, lines, current, factor, minutes, falling, chartLabel, format } = view
  const { priceHeight, left, right, dx, position, x, scale, y, volume, bar, path, labels, cursorHeight } = chartLayout(
    view,
    breakoutAxes(width, text),
  )
  const { morningMinutes, close } = mainlandSession
  const cursor = selection && y(selection.price)
  const mirror = selection?.down == null ? undefined : y(selection.down)

  function move(event: PointerEvent<SVGSVGElement>) {
    const offset = event.clientY - event.currentTarget.getBoundingClientRect().top
    if (offset < 0 || offset > priceHeight) return
    onMove(Number(scale.price(offset)) * factor)
  }

  return (
    <div ref={ref} className='breakout-chart'>
      {right > left && (
        <svg width='100%' height='238' role='img' aria-label={chartLabel} onPointerMove={move} onPointerDown={move}>
          {[0.08, 0.36, 0.64, 0.92].map(fraction => {
            const cy = priceHeight * fraction
            return (
              <g key={fraction}>
                <text x={left - 4} y={cy} dominantBaseline='central' textAnchor='end'>
                  {scale.price(cy)}
                </text>
                <line x1={left} x2={right} y1={cy} y2={cy} stroke='var(--rule)' strokeDasharray='3 4' />
              </g>
            )
          })}
          {falling && <path strokeLinecap='round' d={path(falling)} stroke='var(--down)' strokeWidth='1.25' opacity='.72' fill='none' />}
          {minutes && (
            <>
              <path
                strokeLinecap='round'
                d={path(minutes)}
                stroke={falling ? 'var(--up)' : 'var(--accent)'}
                strokeWidth={falling ? '1.6' : '1.5'}
                fill='none'
              />
              <text x={left} y='232'>
                {barTime(0)}
              </text>
              <text x={position(morningMinutes)} y='232' textAnchor='middle'>
                {barTime(morningMinutes)}
              </text>
              <text x={right} y='232' textAnchor='end'>
                {close}
              </text>
            </>
          )}
          {candles.map(({ date, open, close, low, high, volume_lots }, i) => {
            const color = close >= open ? 'var(--up)' : 'var(--down)'
            const h = (volume_lots / volume) * 27
            return (
              <g key={date} transform={`translate(${x(i)},0)`}>
                <line y1={y(high)} y2={y(low)} stroke={color} />
                <rect
                  x={-bar / 2}
                  y={y(Math.max(open, close))}
                  width={bar}
                  height={Math.max(1, Math.abs(y(open) - y(close)))}
                  fill={color}
                />
                <rect x={-bar / 2} y={216 - h} width={bar} height={h} fill={color} opacity='.55' />
                {(i === 0 || i === candles.length - 1 || (i === Math.floor(candles.length / 2) && dx * i > 45)) && (
                  <text y='232' textAnchor='middle'>
                    {date.slice(5).replace('-', '/')}
                  </text>
                )}
              </g>
            )
          })}
          {!minutes && current != null && (
            <line x1={left} x2={right} y1={y(current)} y2={y(current)} stroke='var(--accent)' strokeDasharray='4 3' />
          )}
          {lines.map(({ price, label, origin, color }, i) => {
            const cy = labels[i]!
            const py = y(price)
            const start = x(origin)
            return (
              <g key={label} color={color}>
                <circle cx={start} cy={py} r='2.4' fill={color} />
                <line x1={start} x2={right + 3} y1={py} y2={py} stroke={color} strokeDasharray='4 3' />
                <line x1={right + 3} x2={right + 10} y1={py} y2={cy} stroke={color} />
                <text x={right + 12} y={cy} dominantBaseline='central'>
                  {label}
                </text>
                <text x={width} y={cy} dominantBaseline='central' textAnchor='end'>
                  {format(price)}
                </text>
              </g>
            )
          })}
          {mirror != null && mirror >= 0 && mirror <= priceHeight && (
            <line x1={left} x2={right} y1={mirror} y2={mirror} stroke='var(--down)' strokeDasharray='2 3' opacity='.55' />
          )}
          {selection && cursor != null && cursor >= 0 && cursor <= priceHeight && (
            <g>
              <line x1={left} x2={right} y1={cursor} y2={cursor} stroke='var(--ink)' strokeDasharray='2 2' />
              <rect width={left + 2} y={cursor - cursorHeight / 2} height={cursorHeight} rx='3' fill='var(--ink)' />
              <text x={left - 3} y={cursor} dominantBaseline='central' textAnchor='end' color='var(--surface)'>
                {format(selection.price)}
              </text>
            </g>
          )}
        </svg>
      )}
    </div>
  )
}
