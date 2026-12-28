import { memo, useMemo, useState, type PointerEvent } from 'react'
import type { ProfileDay } from './profile-data'
import { useProfileWheel } from './useProfileWheel'
import { usePlotSize } from './usePlotSize'
import { date, price } from './profile-labels'
import { displayRows, dragBox, plotCell, type Cell, type Hit, type ZoomAnchor } from './profile-viewport'
import type { PriceBands, PriceRow } from './price-profile'
import type { BarScale, Windows, Zone } from './profile-analysis'
import type { Annotation } from './ProfilePlot'

type Props = {
  days: ProfileDay[]
  bands: PriceBands
  first: number
  last: number
  peak: PriceRow
  close?: number
  selected: Cell
  active: Cell
  drawing: boolean
  zones: Zone[]
  activeZone?: Zone
  highlight?: Zone['kind']
  scale: BarScale
  line?: (number | undefined)[]
  windows?: Windows
  editing?: keyof Windows
  compare: (first: number, last: number) => void
  levels?: Annotation[]
  focus?: Annotation
  preview: (hit?: Hit) => void
  choose: (index: number, day: number) => void
  zoom: (from: Cell, to: Cell) => void
  wheel: (anchor: ZoomAnchor) => void
  reset: () => void
  label: string
  navigate: (event: React.KeyboardEvent) => void
}

function layout(width: number, height: number, bands: PriceBands, first: number, last: number, days: number) {
  const left = 15 + price(bands.at(first).low).length * 7
  const end = width - 2
  const right = left + (end - left - 10) * (width < 560 ? .62 : .66)
  const start = right + 10
  const column = (right - left) / days
  const { indices, rowHeight, lineAt } = displayRows(bands, first, last, height)
  const y = (index: number) => lineAt(index) * rowHeight
  const x = (day: number) => left + day * column
  return { width, height, left, right, start, end, column, indices, rowHeight, x, y }
}

type GridProps = Pick<Props, 'bands' | 'peak' | 'close' | 'levels' | 'focus' | 'line' | 'scale' | 'windows'> & {
  grid: ReturnType<typeof layout>
}

type BackgroundProps = Pick<GridProps, 'bands' | 'grid'> & Pick<Props, 'days' | 'zones' | 'activeZone' | 'highlight'>

const Background = memo(function Background({ days, bands, grid, zones, activeZone, highlight }: BackgroundProps) {
  const { left, right, height, start, end, column, rowHeight, x, y } = grid
  const middle = (start + end) / 2
  return <>
    <rect x={left} width={right - left} height={height} fill="var(--surface-alt)" />
    {[middle, end].map(x => <path key={x} d={`M${x} 0v${height}`} stroke="var(--rule)" />)}
    {days.map((d, i) => <g key={d.date}>
      {i > 0 && (days.length - i) % 5 === 0 && <rect x={x(i) - .5} width={1} height={height} fill="var(--rule)" />}
      {d.state !== 'ready' && <rect x={x(i)} width={column} height={height} fill="var(--warn)" opacity=".16" />}
    </g>)}
    {zones.map(zone => {
      const top = y(bands.index(zone.high))
      const bottom = y(bands.index(zone.low)) + rowHeight
      const emphasized = highlight ? zone.kind === highlight : zone === activeZone
      const edge = emphasized ? 4 : 3
      return <g key={zone.low} data-zone={zone.kind} opacity={highlight && !emphasized ? .2 : 1}>
        <rect x={left} y={top} width={end - left} height={bottom - top} opacity={emphasized ? .14 : .08} fill="currentColor" />
        <rect x={left - edge} y={top} width={edge} height={bottom - top} fill="currentColor" />
        {emphasized && <path d={`M${left} ${top}H${end}M${left} ${bottom}H${end}`} stroke="currentColor" opacity=".5" />}
      </g>
    })}
  </>
})

// Moving the crosshair should not redraw thousands of heatmap cells.
const Grid = memo(function Grid({ bands, peak, close, levels, focus, grid, line, scale, windows }: GridProps) {
  const { left, height, start, end, column, indices, rowHeight, x, y } = grid
  const gap = rowHeight >= 6 ? 1 : 0
  const inset = gap ? Math.min(2, rowHeight * .16) : 0
  const length = (end - start) / (scale.max || 1)
  const peakY = y(bands.index(peak.low)) + rowHeight / 2
  const closeY = close === undefined ? undefined : boundary(close + .5)
  const rows = indices.map(i => bands.at(i))
  const max = Math.max(1, ...rows.map(row => row.max))
  // A marked price can occupy only part of a merged band.
  function boundary(cents: number) {
    return y(bands.index(cents)) + rowHeight * (1 - cents % bands.step / bands.step)
  }

  function renderPriceRow(row: PriceRow, i: number) {
    const [a = 0, b = 0] = scale.values(row)
    const barHeight = (rowHeight - 2 * inset) / (windows ? 2 : 1)
    return <g key={row.low} transform={`translate(0 ${i * rowHeight})`}>
      {row.volumes.map((v, j) => v > 0 && <rect key={j} x={x(j) + .5} y={gap / 2}
        width={Math.max(0, column - 1)} height={rowHeight - gap} rx={gap}
        fill="var(--profile-blue)" opacity={.14 + .86 * Math.sqrt(v / max)} />)}
      <rect x={start} y={inset} width={a * length} height={barHeight} fill="var(--profile-blue)" />
      <rect x={windows ? start : start + a * length} y={windows ? inset + barHeight : inset}
        width={b * length} height={barHeight} fill="var(--profile-recent)" />
    </g>
  }

  return <>
    {rows.map(renderPriceRow)}
    {windows && (['a', 'b'] as const).map(key => {
      const { first, last } = windows[key]
      return <rect key={key} x={x(first)} width={column * (last - first + 1)} height={height}
        stroke={key === 'a' ? 'var(--profile-blue)' : 'var(--profile-recent)'} strokeWidth={2} fill="none" />
    })}
    {levels?.map(level => {
      const top = Math.max(0, boundary(level.high + 1))
      const bottom = Math.min(height, boundary(level.low))
      const center = Math.max(7, Math.min(height - 7, (top + bottom) / 2))
      if (bottom <= 0 || top >= height) return null
      return <g key={level.kind} data-kind={level.kind}>
        <rect x={left} width={end - left} y={top} height={bottom - top} fill="var(--level)" opacity={level === focus ? .24 : .08} />
        <rect x={left - 3} y={top} width={3} height={bottom - top} fill="var(--level)" />
        <text className="profile-level" x={end - 4} y={center}>{level.kind}</text>
      </g>
    })}
    {closeY !== undefined && closeY >= 0 && closeY <= height &&
      <path d={`M${left} ${closeY}H${end}`} stroke="var(--ink)" strokeOpacity=".65" strokeDasharray="4 3" />}
    {line && <svg width={end} height={height} overflow="hidden">
      {line.map((value, i) => {
        if (value === undefined) return null
        const prev = line[i - 1]
        const cx = x(i) + column / 2
        const cy = boundary(value + .5)
        return <g key={i} stroke="var(--surface)">
          {prev !== undefined && <path d={`M${cx - column} ${boundary(prev + .5)}L${cx} ${cy}`}
            stroke="var(--ink)" strokeWidth={1.5} />}
          <circle cx={cx} cy={cy} r={2.8} fill="var(--ink)" />
        </g>
      })}
    </svg>}
    <path d={`M${start - 5} ${peakY - 4}l4 4-4 4-4-4z`} fill="var(--ink)" />
  </>
})

function Axes({ days, grid, scale, active, bands }: Pick<GridProps, 'grid' | 'scale' | 'bands'> & Pick<Props, 'days'> & { active: Cell }) {
  const { left, right, start, end, height, x, y, column, rowHeight } = grid
  const center = Math.max(10, Math.min(height - 10, y(active.index) + rowHeight / 2))
  const dx = (i: number) => Math.max(left + 18, Math.min(right - 18, x(i) + column / 2))
  const stride = Math.ceil(46 / column)
  const tickEvery = Math.max(1, Math.ceil(23 / rowHeight))
  const ticks = grid.indices.filter((_, i) => i % tickEvery === 0)
  const { unit, max } = scale
  const total = unit === '万手' ? max / 10000 : unit === '%' ? max * 100 : max
  const number = (value: number) => Number(value.toFixed(unit === '%' ? 2 : unit === '万手' ? 1 : 0))
  return <>
    {ticks.map(index => {
      const tick = Math.max(7, Math.min(height - 7, y(index) + rowHeight / 2))
      return <text key={index} x={left - 7} y={tick}>{price(bands.at(index).low)}</text>
    })}
    <rect y={center - 9} width={left - 4} height={18} rx="3" fill="var(--ink)" />
    <text x={(left - 4) / 2} y={center} className="cursor">{price(bands.at(active.index).low)}</text>
    <g transform={`translate(0 ${height + 12})`}>
      {days.map((d, i) => {
        if (i && i < days.length - 1 && (i % stride || dx(i) - dx(0) < 45 || dx(days.length - 1) - dx(i) < 45)) return null
        return <text className="middle" key={d.date} x={dx(i)}>{date(d)}</text>
      })}
      <rect x={dx(active.day) - 21} y={-9} width={42} height={18} rx="3" fill="var(--ink)" />
      <text className="cursor" x={dx(active.day)}>{date(days[active.day]!)}</text>
      <text x={start + 5}>0</text>
      {end - start > 160 && total > 2 && <text className="middle" x={(start + end) / 2}>{number(total / 2)}</text>}
      <text x={end}>{total ? number(total) + ' ' + unit : '—'}</text>
    </g>
  </>
}

export function ProfileMap({ days, bands, first, last, peak, close, selected, active, drawing, levels, focus,
  zones, activeZone, highlight, line, scale, windows, editing, compare, preview, choose, zoom, wheel, reset, label, navigate }: Props) {
  const { ref, width, height } = usePlotSize()
  const [drag, setDrag] = useState<{ start: Hit; end: Hit }>()
  const grid = useMemo(() => layout(width, Math.max(1, height - 24), bands, first, last, days.length),
    [width, height, bands, first, last, days.length])
  const { left, right, column, rowHeight, indices, x, y } = grid
  useProfileWheel(ref, (event, inward) => {
    if (drag) return
    const rect = ref.current!.getBoundingClientRect()
    const px = event.clientX - rect.left
    const py = event.clientY - rect.top
    if (py >= grid.height) return
    wheel({ x: px < left || px >= right ? undefined : (px - left) / (right - left), y: py / grid.height, inward })
  })
  const box = drag && (editing ? {
    from: { index: first, day: Math.min(drag.start.day, drag.end.day) },
    to: { index: last, day: Math.max(drag.start.day, drag.end.day) },
  } : dragBox(drag.start, drag.end, first, last, days.length))

  function hit(event: PointerEvent<SVGSVGElement>): Hit {
    const rect = event.currentTarget.getBoundingClientRect()
    const px = event.clientX - rect.left
    const py = event.clientY - rect.top
    const index = indices[plotCell(py, grid.height, indices.length)]!
    const bar = px >= right || px < left
    const day = bar && !drag ? bands.at(index).best : plotCell(px - left, right - left, days.length)
    return { x: px, y: py, index, day, bar }
  }
  function begin(event: PointerEvent<SVGSVGElement>) {
    if (event.button !== 0 || !event.isPrimary) return
    const start = hit(event)
    if (start.y >= grid.height || (editing && start.bar)) return
    ref.current?.focus({ preventScroll: true })
    event.currentTarget.setPointerCapture(event.pointerId)
    setDrag({ start, end: start })
  }
  function move(event: PointerEvent<SVGSVGElement>) {
    if (!event.isPrimary) return
    const end = hit(event)
    if (drag && (event.pointerType !== 'touch' || drawing || editing)) setDrag({ start: drag.start, end })
    else if (event.pointerType !== 'touch') preview(end.y < grid.height ? end : undefined)
  }
  function finish(event: PointerEvent<SVGSVGElement>) {
    if (!drag || !event.isPrimary) return
    setDrag(undefined)
    if (editing) return compare(drag.start.day, hit(event).day)
    const selection = dragBox(drag.start, hit(event), first, last, days.length)
    if (selection) {
      if (event.pointerType !== 'touch' || drawing) zoom(selection.from, selection.to)
      return
    }
    const { index, day } = drag.start
    choose(index, day)
    preview(event.pointerType === 'touch' ? undefined : drag.start)
  }
  function keyDown(event: React.KeyboardEvent) {
    if (event.key !== 'Escape' || !drag) return navigate(event)
    event.preventDefault()
    setDrag(undefined)
  }
  const strokeHeight = Math.max(2, rowHeight)
  return <div ref={ref} className="profile-map" role="group" tabIndex={0} data-drawing={drawing || !!editing} data-editing={!!editing}
    aria-label={`分价成交，方向键选择价档与日期，回车定位最大日。已选 ${label}`} onKeyDown={keyDown}>
    {width > 120 && height > 24 && <svg width={width} height={height} aria-hidden="true"
      onPointerDown={begin} onPointerMove={move} onPointerUp={finish}
      onPointerCancel={() => setDrag(undefined)} onLostPointerCapture={() => setDrag(undefined)} onPointerLeave={() => preview(undefined)}
      onDoubleClick={reset}>
      <Background days={days} grid={grid} bands={bands} zones={zones} activeZone={activeZone} highlight={highlight} />
      <Grid grid={grid} bands={bands} close={close} peak={peak} levels={levels} focus={focus}
        line={line} scale={scale} windows={windows} />
      <rect x={left} width={grid.end - left} y={y(active.index)} height={strokeHeight} fill="var(--ink)" opacity=".09" />
      <rect x={x(active.day)} width={column} height={grid.height} fill="var(--ink)" opacity=".08" />
      {[selected, active].map((cell, i) => <rect key={i} x={x(cell.day)} y={y(cell.index)}
        width={column} height={strokeHeight} fill="none" stroke="var(--ink)" strokeOpacity={i ? .55 : 1} strokeWidth={i ? 1 : 1.6} />)}
      <Axes grid={grid} days={days} scale={scale} active={active} bands={bands} />
      {box && <rect x={x(box.from.day)} y={y(box.from.index)} width={column * (box.to.day - box.from.day + 1)}
        height={y(box.to.index) - y(box.from.index) + rowHeight} stroke="var(--accent)" strokeWidth="1.5"
        fill="var(--accent)" fillOpacity=".16" />}
    </svg>}
  </div>
}
