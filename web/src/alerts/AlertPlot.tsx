import { linearScale, relaxPositions } from '../charts/kernel'
import { ruleSpecs } from './alert-book'
import { useState, type PointerEvent } from 'react'
import { previewRule } from './alert-engine'
import { limits, type Group, type Kind, type ThresholdRule } from './alert-rules'
import { afternoonOpen, morningClose, mainlandSession } from '../market/trading-time'
import { beijingTime } from '../market/market-time'
import { chartDomain, nearestIndex, seriesPath, timePositions } from '../charts/geometry'
import { usePlotSize } from '../charts/usePlotSize'
import '../styles/alert-plot.css'

type Data = {
  group: Group
  points: Parameters<typeof previewRule>[1]
  previousClose?: number | null
}
type Hit = { time: string; index: number; value: number; down: boolean; color: string }
type Drag = { index: number; domain: [number, number]; offset: number; hits: Hit[] }

const mini = { top: 1, bottom: 1, right: 1, stroke: 1, dash: '3 2' }
const full = { top: 14, bottom: 21, right: 80, stroke: 1.6, dash: '5 3' }

function layout(
  series: ReturnType<typeof previewRule>,
  rules: ThresholdRule[],
  group: Group,
  size: { width: number; height: number },
  style: typeof full,
  fixed?: Drag['domain'],
  second?: number[],
) {
  const { top } = style
  const right = size.width - style.right
  const bottom = size.height - style.bottom
  const values = series.map(point => point.value)
  const thresholds = rules.flatMap(limits)
  const { baseline } = group.axis
  const domain = fixed ?? chartDomain([...values, ...(second ?? []), ...thresholds.map(line => line.value)], baseline)
  const [min, max] = domain
  const minutes = timePositions(series, 'CN')
  const start = minutes[0] ?? 0
  const duration = Math.max(1, (minutes.at(-1) ?? 0) - start)
  const position = linearScale(start, start + duration, 2, right - 2)
  const x = (index: number) => position(minutes[index]!)
  const y = linearScale(max, min, top, bottom)
  const lines = thresholds.map(line => {
    const at = y(line.value)
    return { ...line, at, start: line.down ? at : top, height: Math.max(0, line.down ? bottom - at : at - top) }
  })
  return { top, right, bottom, style, domain, lines, minutes, values, second, baseline, duration, x, y, position, axis: group.axis }
}

type Plot = ReturnType<typeof layout>

function Trace({ plot }: { plot: Plot }) {
  const { baseline, lines, values, axis, style, right, x, y, duration } = plot
  return (
    <>
      {baseline !== undefined && <line x2={right} y1={y(baseline)} y2={y(baseline)} stroke='var(--muted)' opacity='.45' />}
      {lines.map(({ color, start, height }, i) => (
        <rect key={i} width={right} y={start} height={height} fill={color} opacity='.08' />
      ))}
      {axis.bars ? (
        values.map((value, i) => (
          <line
            key={i}
            x1={x(i)}
            x2={x(i)}
            y1={y(0)}
            y2={y(value)}
            stroke={value < 0 ? 'var(--down)' : 'var(--up)'}
            strokeWidth={Math.min(12, Math.max(1, (right / duration) * 0.72))}
          />
        ))
      ) : (
        <path
          d={seriesPath(values, x, y, plot.minutes).path}
          fill='none'
          stroke={plot.second ? lines[0]!.color : 'var(--accent)'}
          strokeLinecap='round'
          strokeLinejoin='round'
          strokeWidth={style.stroke}
        />
      )}
      {plot.second && (
        <path
          d={seriesPath(plot.second, x, y, plot.minutes).path}
          fill='none'
          stroke={lines[1]!.color}
          strokeLinecap='round'
          strokeLinejoin='round'
          strokeWidth={style.stroke}
        />
      )}
      {lines.map(({ color, at }, i) => (
        <line key={i} x2={right} y1={at} y2={at} stroke={color} strokeDasharray={style.dash} />
      ))}
    </>
  )
}

export function AlertSparkline({ rule, group, points, previousClose }: Data & { rule: ThresholdRule }) {
  const { ref, ...size } = usePlotSize()
  const series = previewRule(rule, points, previousClose)
  return (
    <div className='alert-plot-mini'>
      <div ref={ref} className='alert-plot-area'>
        {series.length < 2 ? (
          <small>—</small>
        ) : (
          size.width > 5 && (
            <svg width={size.width} height={size.height} role='img' aria-label='分时报警预览'>
              <Trace plot={layout(series, [rule], group, size, mini)} />
            </svg>
          )
        )}
      </div>
    </div>
  )
}

const handleSpacing = 26

function Results({ title, hits }: { title: string; hits: Hit[] }) {
  const [expanded, setExpanded] = useState(false)
  const visibleHits = 5
  return (
    <div className='alert-plot-results'>
      <strong>
        {title} · 触发 {hits.length} 次
      </strong>
      {hits.length > visibleHits && (
        <button type='button' aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          {expanded ? '收起' : '展开全部'}
        </button>
      )}
      {hits.length > 0 && (
        <div className='alert-hit-times'>
          {(expanded ? hits : hits.slice(-visibleHits)).map(hit => (
            <time key={hit.time + hit.down} data-down={hit.down}>
              {hit.time}
            </time>
          ))}
        </div>
      )}
    </div>
  )
}

export function AlertPlot({
  rules,
  group,
  points,
  previousClose,
  onDrag,
}: Data & {
  rules: ThresholdRule[]
  onDrag: (kind: Kind, threshold: number) => void
}) {
  const { ref, ...size } = usePlotSize()
  const [drag, setDrag] = useState<Drag>()
  const previews = rules.map(rule => previewRule(rule, points, previousClose))
  const series = previews[0] ?? []
  if (series.length < 2)
    return (
      <div className='alert-plot'>
        <div className='alert-plot-area' ref={ref}>
          <small>暂无可预览的分时数据</small>
        </div>
      </div>
    )

  const hits: Hit[] = []
  previews.forEach((data, side) => {
    const { limits: sides } = ruleSpecs[rules[side]!.kind]
    data.forEach(({ time, hit, value }, index) => {
      if (!hit) return
      const side = (value < 0 ? sides.at(-1) : sides[0])!
      hits.push({ time, index, value, down: side.down, color: side.color })
    })
  })
  hits.sort((a, b) => a.index - b.index)
  const plot = layout(
    series,
    rules,
    group,
    size,
    full,
    drag?.domain,
    group.id === 'speed' ? previews[1]?.map(point => point.value) : undefined,
  )
  const { top, bottom, right, x, y, lines, domain } = plot
  const [min, max] = domain
  const labels = relaxPositions(
    lines.map(line => line.at),
    top,
    bottom,
    handleSpacing,
  )
  const decimals = group.decimals ?? 2
  const { suffix } = group.axis
  const lunch = plot.position(mainlandSession.morningMinutes)
  const title = group.previewTitle(rules[0]!.minutes)

  function begin(event: PointerEvent<SVGSVGElement>) {
    if (event.button !== 0) return
    const bounds = event.currentTarget.getBoundingClientRect()
    const at = event.clientY - bounds.top
    const handles = event.clientX - bounds.left >= right ? labels : lines.map(line => line.at)
    const index = nearestIndex(handles, at)
    if (Math.abs(at - handles[index]!) > 16) return
    event.currentTarget.setPointerCapture(event.pointerId)
    setDrag({ index, domain, offset: at - lines[index]!.at, hits })
  }

  function move(event: PointerEvent<SVGSVGElement>) {
    if (!drag) return
    const line = lines[drag.index]!
    const at = event.clientY - event.currentTarget.getBoundingClientRect().top - drag.offset
    const ratio = Math.max(0, Math.min(1, (bottom - at) / (bottom - top)))
    const value = (min + ratio * (max - min)) * line.sign
    onDrag(line.kind, Math.max(10 ** -decimals, Number(value.toFixed(decimals))))
  }

  return (
    <div className='alert-plot'>
      <div ref={ref} className='alert-plot-area'>
        {right > 4 && (
          <svg
            width={size.width}
            height={size.height}
            role='img'
            aria-label='分时报警预览'
            data-interactive
            onPointerDown={begin}
            onPointerMove={move}
            onLostPointerCapture={() => setDrag(undefined)}
          >
            {[max, (max + min) / 2, min].map(tick => (
              <g key={tick}>
                <line x2={right} y1={y(tick)} y2={y(tick)} stroke='var(--rule)' />
                {labels.every(at => Math.abs(at - y(tick)) > 21) && (
                  <text x={right + 41} y={y(tick)} dy='.35em' textAnchor='middle' fill='var(--muted)'>
                    {tick.toFixed(decimals)}
                    {suffix}
                  </text>
                )}
              </g>
            ))}
            {series.findIndex(point => point.time >= beijingTime(afternoonOpen)) > 0 && (
              <g fill='var(--muted)'>
                <line x1={lunch} x2={lunch} y1={top} y2={bottom} stroke='currentColor' opacity='.3' strokeDasharray='3 3' />
                {Math.min(lunch, right - lunch) > 85 && (
                  <text x={lunch} y={size.height - 3} textAnchor='middle'>
                    {beijingTime(morningClose)} / {beijingTime(afternoonOpen)}
                  </text>
                )}
              </g>
            )}
            <Trace plot={plot} />
            {lines.map(({ color, value }, i) => (
              <g key={i} color={color} transform={`translate(${right + 2} ${labels[i]})`}>
                <rect width='78' height='23' y='-11.5' rx='5' fill='currentColor' />
                <text x='39' textAnchor='middle' dy='.35em' fill='var(--surface)' fontWeight='600'>
                  ↕ {value.toFixed(decimals)}
                  {suffix}
                </text>
              </g>
            ))}
            {hits.map(({ index, time, value, color }) => (
              <circle key={time + color} cx={x(index)} cy={y(value)} r='3.6' stroke='var(--surface)' strokeWidth='1.3' fill={color}>
                <title>
                  {time} · {value.toFixed(decimals)}
                </title>
              </circle>
            ))}
            <text y={size.height - 3} fill='var(--muted)'>
              {series[0]!.time}
            </text>
            <text x={right} y={size.height - 3} fill='var(--muted)' textAnchor='end'>
              {series.at(-1)!.time}
            </text>
          </svg>
        )}
      </div>
      <Results title={title} hits={drag?.hits ?? hits} />
    </div>
  )
}
