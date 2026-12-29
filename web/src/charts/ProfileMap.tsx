import { chartTitles } from '../copy'
import { memo, useMemo, useState, type PointerEvent } from 'react'
import { useWheelStep } from '../ui/use-wheel-step'
import { usePlotSize } from './usePlotSize'
import { barTicks, date, price } from './profile-labels'
import {
  displayRows,
  dragBox,
  plotCell,
  profileAxes,
  profileSamples,
  type Cell,
  type Hit,
  type Tool,
  type ZoomAnchor,
} from './profile-viewport'
import { recentDays, type PriceBands, type PriceRow } from './price-profile'
import { heatScale, windowKeys, type ProfileBars, type Zone } from './profile-analysis'
import type { Annotation } from './ProfilePlot'

type Layers = {
  bars: ProfileBars
  line: (number | undefined)[]
  levels?: Annotation[]
  focus?: Annotation
}

type ZoneState = { zones: Zone[]; activeZone?: Zone; highlight?: Zone['kind'] }

type Props = Layers & {
  onDraw?: (svg: SVGSVGElement | null) => void
  zones: ZoneState
  cursor: {
    selected: Cell
    active: Cell
    label: string
    preview: (hit?: Hit) => void
    choose: (cell: Cell) => void
  }
  tool?: Tool
  selectBox: (from: Cell, to: Cell) => void
  wheel: (anchor: ZoomAnchor) => void
  reset: () => void
  navigate: (event: React.KeyboardEvent) => void
}

function layout(width: number, totalHeight: number, bands: PriceBands, axes: ReturnType<typeof profileAxes>) {
  const { left, bottom } = axes
  const height = Math.max(1, totalHeight - bottom)
  const end = width - 2
  const right = left + (end - left - 10) * (width < 560 ? 0.62 : 0.66)
  const start = right + 10
  const column = (right - left) / bands.history.days.length
  const { indices, rowHeight, lineAt } = displayRows(bands, height)
  const y = (index: number) => lineAt(index) * rowHeight
  const x = (day: number) => left + day * column
  return { width, height, ...axes, right, start, end, column, indices, rowHeight, x, y }
}

type GridProps = Layers & { grid: ReturnType<typeof layout> }
type BackgroundProps = { bands: PriceBands; grid: GridProps['grid'] } & ZoneState

const Background = memo(function Background({ bands, grid, zones, activeZone, highlight }: BackgroundProps) {
  const { days } = bands.history
  const { left, right, height, start, end, column, rowHeight, x, y } = grid
  const middle = (start + end) / 2
  return (
    <>
      <rect x={left} width={right - left} height={height} fill='var(--surface-alt)' />
      {[middle, end].map(x => (
        <path key={x} d={`M${x} 0v${height}`} stroke='var(--rule)' />
      ))}
      {days.map((d, i) => (
        <g key={d.date}>
          {i > 0 && (days.length - i) % recentDays === 0 && <rect x={x(i) - 0.5} width={1} height={height} fill='var(--rule)' />}
          {d.state !== 'ready' && <rect x={x(i)} width={column} height={height} fill='var(--warn)' opacity='.16' />}
        </g>
      ))}
      {zones.map(zone => {
        const top = y(bands.index(zone.high))
        const bottom = y(bands.index(zone.low)) + rowHeight
        const emphasized = highlight ? zone.kind === highlight : zone === activeZone
        const edge = emphasized ? 4 : 3
        return (
          <g key={zone.low} data-zone={zone.kind} opacity={highlight && !emphasized ? 0.2 : 1}>
            <rect x={left} y={top} width={end - left} height={bottom - top} opacity={emphasized ? 0.14 : 0.08} fill='currentColor' />
            <rect x={left - edge} y={top} width={edge} height={bottom - top} fill='currentColor' />
            {emphasized && <path d={`M${left} ${top}H${end}M${left} ${bottom}H${end}`} stroke='currentColor' opacity='.5' />}
          </g>
        )
      })}
    </>
  )
})

function priceRowLayout({ rowHeight, start, end }: GridProps['grid'], bars: ProfileBars) {
  const gap = rowHeight >= 6 ? 1 : 0
  const inset = gap ? Math.min(2, rowHeight * 0.16) : 0
  const length = (end - start) / (bars.max || 1)
  // A/B shares occupy separate lanes. Recent activity and volume stack horizontally.
  const split = bars.mode === 'comparison'
  const barHeight = (rowHeight - 2 * inset) / (split ? 2 : 1)
  const secondY = split ? inset + barHeight : inset
  const secondX = (first: number) => (split ? start : start + first * length)
  return { gap, inset, length, barHeight, secondX, secondY }
}

// Moving the crosshair should not redraw thousands of heatmap cells.
const Grid = memo(function Grid({ bars, levels, focus, grid, line }: GridProps) {
  const { bands } = bars
  const {
    peak,
    history: { close },
  } = bands
  const windows = bars.mode === 'comparison' && bars.windows
  const { left, height, start, end, column, indices, rowHeight, x, y } = grid
  const { gap, inset, length, barHeight, secondX, secondY } = priceRowLayout(grid, bars)
  const peakY = y(bands.index(peak.low)) + rowHeight / 2
  const closeY = close === undefined ? undefined : boundary(close + 0.5)
  const rows = indices.map(i => bands.at(i))
  const heat = heatScale(rows)

  // A marked price can occupy only part of a merged band.
  function boundary(cents: number) {
    return y(bands.index(cents)) + rowHeight * (1 - (cents % bands.step) / bands.step)
  }

  function renderPriceRow(row: PriceRow, i: number) {
    const [a, b] = bars.values(row)
    return (
      <g key={row.low} transform={`translate(0 ${i * rowHeight})`}>
        {row.volumes.map(
          (v, j) =>
            v > 0 && (
              <rect
                key={j}
                x={x(j) + 0.5}
                y={gap / 2}
                width={Math.max(0, column - 1)}
                height={rowHeight - gap}
                rx={gap}
                fill='var(--profile-blue)'
                opacity={heat(v)}
              />
            ),
        )}
        <rect x={start} y={inset} width={a * length} height={barHeight} fill='var(--profile-blue)' />
        <rect x={secondX(a)} y={secondY} width={b * length} height={barHeight} fill='var(--profile-recent)' />
      </g>
    )
  }

  return (
    <>
      {rows.map(renderPriceRow)}
      {windows &&
        windowKeys.map(key => {
          const { first, last } = windows[key]
          return (
            <rect
              key={key}
              x={x(first)}
              width={column * (last - first + 1)}
              height={height}
              stroke={key === 'a' ? 'var(--profile-blue)' : 'var(--profile-recent)'}
              strokeWidth={2}
              fill='none'
            />
          )
        })}
      {levels?.map(level => {
        const top = Math.max(0, boundary(level.high + 1))
        const bottom = Math.min(height, boundary(level.low))
        const center = clampLabel((top + bottom) / 2, height, grid.cursorHeight)
        if (bottom <= 0 || top >= height) return null
        return (
          <g key={level.kind} data-kind={level.kind}>
            <rect x={left} width={end - left} y={top} height={bottom - top} fill='var(--level)' opacity={level === focus ? 0.24 : 0.08} />
            <rect x={left - 3} y={top} width={3} height={bottom - top} fill='var(--level)' />
            <text className='profile-level' x={end - 4} y={center}>
              {level.kind}
            </text>
          </g>
        )
      })}
      {closeY !== undefined && closeY >= 0 && closeY <= height && (
        <path d={`M${left} ${closeY}H${end}`} stroke='var(--ink)' strokeOpacity='.65' strokeDasharray='4 3' />
      )}
      <svg width={end} height={height} overflow='hidden'>
        {line.map((value, i) => {
          if (value === undefined) return null
          const prev = line[i - 1]
          const cx = x(i) + column / 2
          const cy = boundary(value + 0.5)
          return (
            <g key={i} stroke='var(--surface)'>
              {prev !== undefined && (
                <path d={`M${cx - column} ${boundary(prev + 0.5)}L${cx} ${cy}`} stroke='var(--ink)' strokeWidth={1.5} />
              )}
              <circle cx={cx} cy={cy} r={2.8} fill='var(--ink)' />
            </g>
          )
        })}
      </svg>
      {peak.total > 0 && <path d={`M${start - 5} ${peakY - 4}l4 4-4 4-4-4z`} fill='var(--ink)' />}
    </>
  )
})

function clampLabel(y: number, height: number, cursorHeight: number) {
  const inset = cursorHeight / 2
  return Math.max(inset, Math.min(height - inset, y))
}

function Axes({ grid, bars, active }: Pick<GridProps, 'grid' | 'bars'> & { active: Cell }) {
  const { bands } = bars
  const { days } = bands.history
  const { left, right, start, end, height, x, y, column, rowHeight, cursorWidth, cursorHeight, bottom } = grid
  const center = clampLabel(y(active.index) + rowHeight / 2, height, cursorHeight)
  const half = cursorWidth / 2
  const dx = (i: number) => Math.max(left + half, Math.min(right - half, x(i) + column / 2))
  const dateSpacing = cursorWidth + 4
  const stride = Math.ceil(dateSpacing / column)
  const tickEvery = Math.max(1, Math.ceil((cursorHeight + 5) / rowHeight))
  const ticks = grid.indices.filter((_, i) => i % tickEvery === 0)
  const axis = barTicks(bars)
  return (
    <>
      {ticks.map(index => {
        const tick = clampLabel(y(index) + rowHeight / 2, height, cursorHeight)
        return (
          <text key={index} x={left - 7} y={tick}>
            {price(bands.at(index).low)}
          </text>
        )
      })}
      <rect y={center - cursorHeight / 2} width={left - 4} height={cursorHeight} rx='3' fill='var(--ink)' />
      <text x={(left - 4) / 2} y={center} className='cursor'>
        {price(bands.at(active.index).low)}
      </text>
      <g transform={`translate(0 ${height + bottom / 2})`}>
        {days.map((d, i) => {
          if (i && i < days.length - 1 && (i % stride || dx(i) - dx(0) < dateSpacing || dx(days.length - 1) - dx(i) < dateSpacing))
            return null
          return (
            <text className='middle' key={d.date} x={dx(i)}>
              {date(d)}
            </text>
          )
        })}
        <rect x={dx(active.day) - half} y={-cursorHeight / 2} width={cursorWidth} height={cursorHeight} rx='3' fill='var(--ink)' />
        <text className='cursor' x={dx(active.day)}>
          {date(days[active.day]!)}
        </text>
        <text x={start + 5}>0</text>
        {end - start > 160 && axis.middle !== undefined && (
          <text className='middle' x={(start + end) / 2}>
            {axis.middle}
          </text>
        )}
        <text x={end}>{axis.end}</text>
      </g>
    </>
  )
}

export function ProfileMap({ zones, cursor, tool, selectBox, wheel, reset, navigate, onDraw, ...layers }: Props) {
  const { bars } = layers
  const { bands } = bars
  const { days } = bands.history
  const { selected, active, label, preview, choose } = cursor
  const editing = tool === 'zoom' ? undefined : tool
  const { ref, width, height, text } = usePlotSize(profileSamples)
  const [drag, setDrag] = useState<{ start: Hit; end: Hit; canDrag: boolean }>()
  const grid = useMemo(() => layout(width, height, bands, profileAxes(text)), [width, height, bands, text])
  const { left, right, column, rowHeight, indices, x, y } = grid
  useWheelStep(ref, (event, inward) => {
    if (drag) return
    const rect = ref.current!.getBoundingClientRect()
    const px = event.clientX - rect.left
    const py = event.clientY - rect.top
    if (py >= grid.height) return
    wheel({ x: px < left || px >= right ? undefined : (px - left) / (right - left), y: py / grid.height, inward })
  })
  const box = drag && dragBox(bands, drag.start, drag.end, editing)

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
    setDrag({ start, end: start, canDrag: event.pointerType !== 'touch' || !!tool })
  }
  function move(event: PointerEvent<SVGSVGElement>) {
    if (!event.isPrimary) return
    const end = hit(event)
    if (drag?.canDrag) setDrag({ ...drag, end })
    else if (event.pointerType !== 'touch') preview(end.y < grid.height ? end : undefined)
  }
  function finish(event: PointerEvent<SVGSVGElement>) {
    if (!drag || !event.isPrimary) return
    setDrag(undefined)
    const selection = dragBox(bands, drag.start, hit(event), editing)
    if (selection) {
      if (drag.canDrag) selectBox(selection.from, selection.to)
      return
    }
    choose(drag.start)
    preview(event.pointerType === 'touch' ? undefined : drag.start)
  }
  function keyDown(event: React.KeyboardEvent) {
    if (event.key !== 'Escape' || !drag) return navigate(event)
    event.preventDefault()
    setDrag(undefined)
  }
  const strokeHeight = Math.max(2, rowHeight)
  return (
    <div
      ref={ref}
      className='profile-map'
      role='group'
      tabIndex={0}
      data-drawing={!!tool}
      data-editing={!!editing}
      aria-label={`${chartTitles.profile}，方向键选择价档与日期，回车定位最大日。已选 ${label}`}
      onKeyDown={keyDown}
    >
      {width > 120 && right > left && height > grid.bottom && (
        <svg
          ref={onDraw}
          width={width}
          height={height}
          aria-hidden='true'
          onPointerDown={begin}
          onPointerMove={move}
          onPointerUp={finish}
          onPointerCancel={() => setDrag(undefined)}
          onLostPointerCapture={() => setDrag(undefined)}
          onPointerLeave={() => preview(undefined)}
          onDoubleClick={reset}
        >
          <Background grid={grid} bands={bands} {...zones} />
          <Grid grid={grid} {...layers} />
          {!bands.peak.total && (
            <text x={(left + right) / 2} y={grid.height / 2} className='middle'>
              当前范围无大额成交
            </text>
          )}
          <rect x={left} width={grid.end - left} y={y(active.index)} height={strokeHeight} fill='var(--ink)' opacity='.09' />
          <rect x={x(active.day)} width={column} height={grid.height} fill='var(--ink)' opacity='.08' />
          {[selected, active].map((cell, i) => (
            <rect
              key={i}
              x={x(cell.day)}
              y={y(cell.index)}
              width={column}
              height={strokeHeight}
              fill='none'
              stroke='var(--ink)'
              strokeOpacity={i ? 0.55 : 1}
              strokeWidth={i ? 1 : 1.6}
            />
          ))}
          <Axes grid={grid} bars={bars} active={active} />
          {box && (
            <rect
              x={x(box.from.day)}
              y={y(box.from.index)}
              width={column * (box.to.day - box.from.day + 1)}
              height={y(box.to.index) - y(box.from.index) + rowHeight}
              stroke='var(--accent)'
              strokeWidth='1.5'
              fill='var(--accent)'
              fillOpacity='.16'
            />
          )}
        </svg>
      )}
    </div>
  )
}
