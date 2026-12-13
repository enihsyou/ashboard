import { useState, type PointerEvent } from 'react'
import { previewRule, type Rule } from './alert-engine'
import { chartDomain, nearestIndex, seriesPath, timePositions, tradingSessions } from './charts/geometry'
import { usePlotSize } from './charts/usePlotSize'
import './styles/alert-plot.css'

type Props = {
  rules: Rule[]
  points: { time: string; value: number }[]
  previousClose?: number | null
  onDrag?: (kind: Rule['kind'], threshold: number) => void
  compact?: boolean
}

const visibleHits = 5

function limits(rule: Rule): { kind: Rule['kind']; down: boolean; value: number }[] {
  const { kind, threshold } = rule
  if (kind === 'flow' || kind === 'move') {
    return [{ kind, down: false, value: threshold }, { kind, down: true, value: -threshold }]
  }
  const negative = kind === 'loss' || kind === 'fall'
  return [{ kind, down: negative || kind === 'below', value: negative ? -threshold : threshold }]
}

export function AlertPlot({ rules, points, previousClose, onDrag, compact }: Props) {
  const { ref, width, height } = usePlotSize()
  const [expanded, setExpanded] = useState(false)
  const previews = rules.map(rule => previewRule({ ...rule, enabled: true }, points, previousClose))
  const series = previews[0] ?? []
  const values = series.map(point => point.value)
  const hits = previews.flatMap((data, side) => data.flatMap(({ time, hit, value }, index) =>
    hit ? [{ time, index, value, down: value < 0 || rules[side]!.kind === 'below' }] : [])).sort((a, b) => a.index - b.index)
  const [drag, setDrag] = useState<{ index: number; domain: [number, number]; offset: number; hits: typeof hits }>()
  const resultHits = drag?.hits ?? hits
  const kind = rules[0]?.kind
  const price = kind === 'above' || kind === 'below'
  const flow = kind === 'flow'
  const lines = rules.flatMap(limits)
  const domain = drag?.domain ?? chartDomain([...values, ...lines.map(line => line.value)], price ? undefined : 0)
  const [min, max] = domain
  const top = compact ? 1 : 14
  const bottom = height - (compact ? 1 : 21)
  const right = width - (compact ? 1 : 80)
  const minutes = timePositions(series, 'mainland')
  const start = minutes[0] ?? 0
  const duration = Math.max(1, (minutes.at(-1) ?? 0) - start)
  const position = (minute: number) => 2 + ((minute - start) / duration) * (right - 4)
  const x = (index: number) => position(minutes[index]!)
  const afternoon = series.findIndex(point => point.time >= '13:00')
  const lunch = position(tradingSessions.mainland.morningMinutes)
  const y = (value: number) => top + (max - value) / (max - min) * (bottom - top)
  const suffix = price || flow ? '' : '%'
  const positions = lines.map(line => y(line.value))
  const labels = [...positions]
  // Keep both handles reachable when two prices coincide.
  if (labels.length === 2 && Math.abs(labels[0]! - labels[1]!) < 26) {
    const mid = Math.min(bottom - 13, Math.max(top + 13, (labels[0]! + labels[1]!) / 2))
    const upper = labels[0]! <= labels[1]! ? 0 : 1
    labels[upper] = mid - 13
    labels[1 - upper] = mid + 13
  }

  function begin(event: PointerEvent<SVGSVGElement>) {
    if (!onDrag || compact || event.button !== 0) return
    const bounds = event.currentTarget.getBoundingClientRect()
    const at = event.clientY - bounds.top
    const handles = event.clientX - bounds.left >= right ? labels : positions
    const index = nearestIndex(handles, at)
    if (Math.abs(at - handles[index]!) > 16) return
    event.currentTarget.setPointerCapture(event.pointerId)
    // Keep the scale and results panel steady while the chart previews the new threshold.
    setDrag({ index, domain, offset: at - positions[index]!, hits })
  }

  function move(event: PointerEvent<SVGSVGElement>) {
    if (!drag || !onDrag) return
    const line = lines[drag.index]!
    const at = event.clientY - event.currentTarget.getBoundingClientRect().top - drag.offset
    const ratio = Math.max(0, Math.min(1, (bottom - at) / (bottom - top)))
    const value = (min + ratio * (max - min)) * (line.down && !price ? -1 : 1)
    onDrag(line.kind, Math.max(0.01, Math.round(value * 100) / 100))
  }

  const available = series.length > 1
  return (
    <div className={compact ? 'alert-plot-mini' : 'alert-plot'}>
      <div ref={ref} className="alert-plot-area">
        {!available ? <small>{compact ? '—' : '暂无可预览的分时数据'}</small> :
          right > 4 && <svg width={width} height={height} role="img" aria-label="分时报警预览"
            data-interactive={!!onDrag && !compact} onPointerDown={begin} onPointerMove={move}
            onLostPointerCapture={() => setDrag(undefined)}>
            {!compact && [top, (top + bottom) / 2, bottom].map(at =>
              <line key={at} x2={right} y1={at} y2={at} stroke="var(--rule)" />)}
            {!compact && [max, (max + min) / 2, min].map(tick =>
              labels.every(position => Math.abs(position - y(tick)) > 21) &&
              <text key={tick} x={right + 41} y={y(tick)} dy=".35em" textAnchor="middle" fill="var(--muted)">
                {tick.toFixed(2)}{suffix}
              </text>)}
            {!price && <line x2={right} y1={y(0)} y2={y(0)} stroke="var(--muted)" opacity=".45" />}
            {lines.map(({ down }, i) => <rect key={i} width={right} y={down ? positions[i] : top}
              height={Math.max(0, down ? bottom - positions[i]! : positions[i]! - top)}
              fill={down ? 'var(--down)' : 'var(--up)'} opacity=".08" />)}
            {!compact && afternoon > 0 && <g fill="var(--muted)">
              <line x1={lunch} x2={lunch} y1={top} y2={bottom} stroke="currentColor" opacity=".3" strokeDasharray="3 3" />
              {Math.min(lunch, right - lunch) > 85 &&
                <text x={lunch} y={height - 3} textAnchor="middle">11:30 / 13:00</text>}
            </g>}
            {flow ? values.map((value, i) => <line key={i} x1={x(i)} x2={x(i)} y1={y(0)} y2={y(value)}
              stroke={value < 0 ? 'var(--down)' : 'var(--up)'} strokeWidth={Math.min(12, Math.max(1, right / duration * .72))} />)
              : <path d={seriesPath(values, x, y).path} fill="none" stroke="var(--accent)"
                  strokeLinejoin="round" strokeWidth={compact ? 1 : 1.6} />}
            {lines.map(({ down, value }, i) =>
              <g key={i} color={down ? 'var(--down)' : 'var(--up)'}>
                <line x2={right} y1={positions[i]} y2={positions[i]} stroke="currentColor"
                  strokeDasharray={compact ? '3 2' : '5 3'} />
                {!compact && <g transform={`translate(${right + 2} ${labels[i]})`}>
                  <rect width="78" height="23" y="-11.5" rx="5" fill="currentColor" />
                  <text x="39" textAnchor="middle" dy=".35em" fill="var(--surface)" fontWeight="600">
                    ↕ {value.toFixed(2)}{suffix}
                  </text>
                </g>}
              </g>)}
            {!compact && <>
              {hits.map(({ index, time, value, down }) =>
                <circle key={time} cx={x(index)} cy={y(value)} r="3.6" stroke="var(--surface)" strokeWidth="1.3"
                  fill={down ? 'var(--down)' : 'var(--up)'}>
                  <title>{time} · {value.toFixed(2)}</title>
                </circle>)}
              <text y={height - 3} fill="var(--muted)">{series[0]!.time}</text>
              <text x={right} y={height - 3} fill="var(--muted)" textAnchor="end">{series.at(-1)!.time}</text>
            </>}
          </svg>}
      </div>
      {!compact && available && <div className="alert-plot-results">
        <strong>{kind === 'rise' || kind === 'fall' ? `近 ${rules[0]!.minutes} 分钟涨跌幅` : '分时回放'} · 触发 {resultHits.length} 次</strong>
        {resultHits.length > visibleHits && <button type="button" aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}>{expanded ? '收起' : '展开全部'}</button>}
        {resultHits.length > 0 && <div className="alert-hit-times">
          {(expanded ? resultHits : resultHits.slice(-visibleHits)).map(hit =>
            <time key={hit.time} data-down={hit.down}>{hit.time}</time>)}
        </div>}
      </div>}
    </div>
  )
}
