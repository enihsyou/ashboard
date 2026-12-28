import { memo, useMemo, useState, type PointerEvent } from 'react'
import type { PriceDay } from '../contract'
import { useProfileWheel } from './useProfileWheel'
import { usePlotSize } from './usePlotSize'
import { date, price } from './profile-labels'
import { displayRows, dragBox, plotCell, type Cell, type Hit, type ZoomAnchor } from './profile-viewport'
import type { PriceBands, PriceRow } from './price-profile'
import type { Annotation } from './ProfilePlot'

type Props = {
  days: PriceDay[]
  bands: PriceBands
  first: number
  last: number
  peak: PriceRow
  close?: number
  selected: Cell
  active: Cell
  drawing: boolean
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

type GridProps = Pick<Props, 'days' | 'bands' | 'peak' | 'close' | 'levels' | 'focus'> & {
  grid: ReturnType<typeof layout>
}

// Moving the crosshair should not redraw thousands of heatmap cells.
const Grid = memo(function Grid({ days, bands, peak, close, levels, focus, grid }: GridProps) {
  const { left, right, height, start, end, column, indices, rowHeight, x, y } = grid
  const gap = rowHeight >= 6 ? 1 : 0
  const inset = gap ? Math.min(2, rowHeight * .16) : 0
  const length = (end - start) / peak.total
  const peakY = y(bands.index(peak.low)) + rowHeight / 2
  const closeY = close === undefined ? undefined : boundary(close + .5)
  const middle = (start + end) / 2
  const rows = indices.map(i => bands.at(i))
  const max = Math.max(1, ...rows.map(row => row.max))
  // A marked price can occupy only part of a merged band.
  function boundary(cents: number) {
    return y(bands.index(cents)) + rowHeight * (1 - cents % bands.step / bands.step)
  }

  function renderPriceRow(row: PriceRow, i: number) {
    const older = (row.total - row.recent) * length
    return <g key={row.low} transform={`translate(0 ${i * rowHeight})`}>
      {row.volumes.map((v, j) => v > 0 && <rect key={j} x={x(j) + .5} y={gap / 2}
        width={Math.max(0, column - 1)} height={rowHeight - gap} rx={gap}
        fill="var(--profile-blue)" opacity={.14 + .86 * Math.sqrt(v / max)} />)}
      <rect x={start} y={inset} width={older} height={rowHeight - 2 * inset} fill="var(--profile-blue)" />
      <rect x={start + older} y={inset} width={row.recent * length} height={rowHeight - 2 * inset} fill="var(--profile-recent)" />
    </g>
  }

  return <>
    <rect x={left} width={right - left} height={height} fill="var(--surface-alt)" />
    {[middle, end].map(x => <path key={x} d={`M${x} 0v${height}`} stroke="var(--rule)" />)}
    {days.map((d, i) => <g key={d.date}>
      {i > 0 && (days.length - i) % 5 === 0 && <rect x={x(i) - .5} width={1} height={height} fill="var(--rule)" />}
      {d.state !== 'ready' && <rect x={x(i)} width={column} height={height} fill="var(--warn)" opacity=".16" />}
    </g>)}
    {rows.map(renderPriceRow)}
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
    <path d={`M${start - 5} ${peakY - 4}l4 4-4 4-4-4z`} fill="var(--ink)" />
  </>
})

function Axes({ days, grid, peak, active, bands }: Pick<GridProps, 'days' | 'grid' | 'peak' | 'bands'> & { active: Cell }) {
  const { left, right, start, end, height, x, y, column, rowHeight } = grid
  const center = Math.max(10, Math.min(height - 10, y(active.index) + rowHeight / 2))
  const dx = (i: number) => Math.max(left + 18, Math.min(right - 18, x(i) + column / 2))
  const stride = Math.ceil(46 / column)
  const tickEvery = Math.max(1, Math.ceil(23 / rowHeight))
  const ticks = grid.indices.filter((_, i) => i % tickEvery === 0)
  const wan = peak.total >= 10000
  const total = wan ? peak.total / 10000 : peak.total
  const number = (value: number) => Number(value.toFixed(wan ? 1 : 0))
  return <>
    {ticks.map(index => {
      const tick = Math.max(7, Math.min(height - 7, y(index) + rowHeight / 2))
      if (Math.abs(tick - center) < 17) return null
      return <text key={index} x={left - 7} y={tick}>{price(bands.at(index).low)}</text>
    })}
    <rect y={center - 9} width={left - 4} height={18} rx="3" fill="var(--ink)" />
    <text x={(left - 4) / 2} y={center} className="cursor">{price(bands.at(active.index).low)}</text>
    <g transform={`translate(0 ${height + 12})`}>
      {days.map((d, i) => {
        if (Math.abs(dx(i) - dx(active.day)) < 45) return null
        if (i && i < days.length - 1 && (i % stride || dx(i) - dx(0) < 45 || dx(days.length - 1) - dx(i) < 45)) return null
        return <text className="middle" key={d.date} x={dx(i)}>{date(d)}</text>
      })}
      <rect x={dx(active.day) - 21} y={-9} width={42} height={18} rx="3" fill="var(--ink)" />
      <text className="cursor" x={dx(active.day)}>{date(days[active.day]!)}</text>
      <text x={start + 5}>0</text>
      {end - start > 160 && total > 2 && <text className="middle" x={(start + end) / 2}>{number(total / 2)}</text>}
      <text x={end}>{number(total)} {wan ? '万手' : '手'}</text>
    </g>
  </>
}

export function ProfileMap({ days, bands, first, last, peak, close, selected, active, drawing, levels, focus,
  preview, choose, zoom, wheel, reset, label, navigate }: Props) {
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
  const box = drag && dragBox(drag.start, drag.end, first, last, days.length)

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
    if (start.y >= grid.height) return
    ref.current?.focus({ preventScroll: true })
    event.currentTarget.setPointerCapture(event.pointerId)
    setDrag({ start, end: start })
  }
  function move(event: PointerEvent<SVGSVGElement>) {
    if (!event.isPrimary) return
    const end = hit(event)
    if (drag && (event.pointerType !== 'touch' || drawing)) setDrag({ start: drag.start, end })
    else if (event.pointerType !== 'touch') preview(end.y < grid.height ? end : undefined)
  }
  function finish(event: PointerEvent<SVGSVGElement>) {
    if (!drag || !event.isPrimary) return
    setDrag(undefined)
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
  return <div ref={ref} className="profile-map" role="group" tabIndex={0} data-drawing={drawing}
    aria-label={`分价成交，方向键选择价档与日期，回车定位最大日。已选 ${label}`} onKeyDown={keyDown}>
    {width > 120 && height > 24 && <svg width={width} height={height} aria-hidden="true"
      onPointerDown={begin} onPointerMove={move} onPointerUp={finish}
      onPointerCancel={() => setDrag(undefined)} onLostPointerCapture={() => setDrag(undefined)} onPointerLeave={() => preview(undefined)}
      onDoubleClick={reset}>
      <Grid days={days} grid={grid} bands={bands} close={close} peak={peak} levels={levels} focus={focus} />
      <rect x={left} width={grid.end - left} y={y(active.index)} height={strokeHeight} fill="var(--ink)" opacity=".09" />
      <rect x={x(active.day)} width={column} height={grid.height} fill="var(--ink)" opacity=".08" />
      {[selected, active].map((cell, i) => <rect key={i} x={x(cell.day)} y={y(cell.index)}
        width={column} height={strokeHeight} fill="none" stroke="var(--ink)" strokeOpacity={i ? .55 : 1} strokeWidth={i ? 1 : 1.6} />)}
      <Axes grid={grid} days={days} peak={peak} active={active} bands={bands} />
      {box && <rect x={x(box.from.day)} y={y(box.from.index)} width={column * (box.to.day - box.from.day + 1)}
        height={y(box.to.index) - y(box.from.index) + rowHeight} stroke="var(--accent)" strokeWidth="1.5"
        fill="var(--accent)" fillOpacity=".16" />}
    </svg>}
  </div>
}
