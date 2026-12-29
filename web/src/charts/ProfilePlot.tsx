import { useMemo, useState, type ComponentType, type ReactNode } from 'react'
import type { ProfileDay } from './profile-data'
import { date, dayVolume, range } from './profile-labels'
import { ProfileActions } from './ProfileActions'
import { priceBands, type PriceBands, type PriceHistory, type PriceRow } from './price-profile'
import {
  automaticStep,
  fullArea,
  initialCell,
  moveCell,
  selectedArea,
  visibleHistory,
  wheelArea,
  zoomView,
  type Cell,
  type Hit,
  type ProfileArea,
  type ProfileView,
  type Tool,
  type ZoomAnchor,
} from './profile-viewport'
import { ProfileMap } from './ProfileMap'
import { ProfileStep, type StepChoice } from './ProfileStep'
import { dailyTrace, profileBars, volumeZones, type Mode, type Windows, type Zone } from './profile-analysis'
import type { ProfileViewState } from './useProfileViews'
import { ProfileLegend, ProfileSummary, ProfileViews } from './ProfileMetrics'
import './price-profile.css'

export type Annotation = { id: string; low: number; high: number; kind: string }
export type ProfileDetailProps = {
  day: ProfileDay
  row: PriceRow
  step: number
  metric: PriceHistory['metric']
  volume: number
  navigation: ReactNode
}

type Props = {
  views: ProfileViewState
  history: PriceHistory
  filter?: ReactNode
  periods?: ReactNode
  stepChoice: StepChoice
  notice?: ReactNode
  detail?: ComponentType<ProfileDetailProps>
  levels?: Annotation[]
  focus?: Annotation
  onPick?: (price: number) => void
  onDraw?: (svg: SVGSVGElement | null) => void
}

function useSelection(bands: PriceBands, focus?: Annotation, onPick?: Props['onPick']) {
  const [hover, preview] = useState<Hit>()
  // Keep the original trade price, not the row index, when the band width changes.
  const [picked, select] = useState<{ price: number; day: number }>()
  const initial = useMemo(() => initialCell(bands, focus), [bands, focus])
  const selected = picked ? { index: Math.max(0, Math.min(bands.count - 1, bands.index(picked.price))), day: picked.day } : initial
  const row = bands.at(selected.index)
  const { days } = bands.history
  const current = days[selected.day]!
  const label = `${range(row.low, bands.step)} 元，${current.date}，${dayVolume(days, row, selected.day, bands.history.metric)}`

  function pick(price: number, day: number) {
    preview(undefined)
    select({ price, day })
    onPick?.(price)
  }

  function choose({ index, day }: Cell) {
    pick(bands.focus(bands.at(index).low, day), day)
  }

  function rememberPrice() {
    preview(undefined)
    if (!picked) select({ price: bands.focus(row.low, selected.day), day: selected.day })
  }

  function clear() {
    preview(undefined)
    select(undefined)
  }

  return { selected, active: hover ?? selected, row, current, label, pick, choose, preview, rememberPrice, clear }
}

function useZones(bands: PriceBands, density: boolean, active: Cell) {
  const zones = useMemo(() => (density ? volumeZones(bands) : []), [density, bands])
  const [pinned, pin] = useState<{ zones: Zone[]; kind: Zone['kind'] }>()
  const [hover, preview] = useState<Zone['kind']>()
  const pinnedKind = pinned?.zones === zones ? pinned.kind : undefined
  const price = bands.at(active.index).low
  const activeZone = zones.find(zone => price >= zone.low && price <= zone.high)
  function toggle(kind: Zone['kind']) {
    preview(undefined)
    pin(pinnedKind === kind ? undefined : { zones, kind })
  }
  return {
    map: { zones, activeZone, highlight: hover ?? pinnedKind },
    key: density ? { zones, pinnedKind, preview, toggle } : undefined,
  }
}

export function ProfilePlot({ views, history, periods, filter, notice, stepChoice, detail: Detail, levels, focus, onPick, onDraw }: Props) {
  const [view, setView] = useState<ProfileView>({})
  const [tool, setTool] = useState<Tool>()
  const { area, windows, previous } = view
  const period = useMemo(() => visibleHistory(history, area), [history, area])
  const { days, close, closeDay } = period
  const automatic = automaticStep(period, area)
  const step = stepChoice.manual ?? automatic
  const bands = useMemo(() => priceBands(period, step, area), [period, step, area])
  const bars = useMemo(() => profileBars(bands, views.mode, windows), [bands, views.mode, windows])
  const line = useMemo(() => dailyTrace(period, views.trace), [period, views.trace])
  const cursor = useSelection(bands, focus, onPick)
  const zones = useZones(bands, views.density, cursor.active)
  const { selected, current, row, choose } = cursor
  const { index, day } = selected
  const drawing = tool === 'zoom'
  const editing = drawing ? undefined : tool

  function changeStep(next?: number) {
    cursor.rememberPrice()
    stepChoice.change(next)
  }

  function changeMode(next: Mode) {
    setTool(undefined)
    views.change(next)
  }

  function changeWindows(windows: Windows) {
    setView({ ...view, windows })
    setTool(undefined)
    cursor.preview(undefined)
  }

  function show(next: ProfileView) {
    setTool(undefined)
    cursor.clear()
    setView(next)
  }

  function reset() {
    show({})
  }

  function zoom(target: ProfileArea) {
    const next = zoomView(view, history, target)
    if (next !== view) show(next)
    else if (drawing) setTool(undefined)
  }

  function selectBox(from: Cell, to: Cell) {
    if (editing && bars.mode === 'comparison') {
      changeWindows({ ...bars.windows, [editing]: { first: from.day, last: to.day } })
      return
    }
    zoom(selectedArea(bands, from, to, area?.first))
  }

  function wheel(anchor: ZoomAnchor) {
    const bounds = fullArea(history)
    zoom(wheelArea(area ?? bounds, bounds, step, anchor))
  }

  function locateClose() {
    if (close === undefined || !closeDay) return
    const index = bands.index(close)
    if (area && (index < 0 || index >= bands.count)) {
      show({ ...view, previous: view, area: { ...area, low: period.low, high: period.high, automatic } })
    }
    cursor.pick(close, days.indexOf(closeDay))
  }

  function navigate(event: React.KeyboardEvent) {
    if (event.key === 'Escape') {
      if (tool) setTool(undefined)
      else if (previous) show(previous)
      else return
    } else {
      const next = moveCell(event.key, bands, selected)
      if (!next) return
      choose(next)
    }
    event.preventDefault()
  }

  const navigation = (
    <div className='profile-controls'>
      <button aria-label='上一交易日' disabled={!day} onClick={() => choose({ index, day: day - 1 })}>
        ‹
      </button>
      <b>
        {date(current)} · {range(row.low, step)} 元
      </b>
      <button aria-label='下一交易日' disabled={day === days.length - 1} onClick={() => choose({ index, day: day + 1 })}>
        ›
      </button>
    </div>
  )
  return (
    <>
      <div className='profile-line profile-tools'>
        <div className='profile-controls'>
          {periods}
          <ProfileStep steps={history.steps} automatic={automatic} manual={stepChoice.manual} change={changeStep} />
        </div>
        <ProfileActions
          actions={{
            bands,
            pickPeak: () => choose(initialCell(bands)),
            pickClose: locateClose,
            drawing,
            toggleDrawing: () => setTool(drawing ? undefined : 'zoom'),
            back: previous && (() => show(previous)),
            reset: area || tool || windows ? reset : undefined,
          }}
        />
      </div>
      <ProfileViews filter={filter} {...views} mode={bars.mode} change={changeMode} hasSlots={!!Detail} canCompare={days.length > 1} />
      <ProfileSummary bars={bars} active={cursor.active} zone={zones.map.activeZone} />
      <ProfileLegend bars={bars} zoneKey={zones.key} notice={notice} editing={editing} edit={setTool} shift={changeWindows} />
      <ProfileMap
        onDraw={onDraw}
        bars={bars}
        line={line}
        levels={levels}
        focus={focus}
        zones={zones.map}
        cursor={cursor}
        navigate={navigate}
        tool={tool}
        selectBox={selectBox}
        wheel={wheel}
        reset={reset}
      />
      {Detail && (
        <div className='profile-detail'>
          <Detail
            key={`${current.date}/${row.low}/${step}/${period.metric}`}
            day={current}
            row={row}
            step={step}
            metric={period.metric}
            volume={row.volumes[day]!}
            navigation={navigation}
          />
        </div>
      )}
    </>
  )
}
