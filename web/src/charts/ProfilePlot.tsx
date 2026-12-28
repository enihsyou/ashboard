import { useMemo, useState, type ComponentType, type ReactNode } from 'react'
import type { PriceDay } from '../contract'
import { inspectionIndex } from '../keyboard-nav'
import { compact, date, lots, pct, price, range } from './profile-labels'
import { Icon } from '../ui/Icon'
import { bandWidths, dayStatus, peakRow, priceBands, priceHistory, type PriceHistory, type PriceRow } from './price-profile'
import { sameArea, selectedArea, wheelArea, type Cell, type ProfileArea, type ZoomAnchor } from './profile-viewport'
import { ProfileMap } from './ProfileMap'
import { ProfileStep, type StepChoice } from './ProfileStep'
import { barScale, compareWindows, dailyTrace, defaultWindows, volumeZones,
  type Activities, type Mode, type Trace, type Windows } from './profile-analysis'
import { ProfileStats, ProfileViews, WindowButtons } from './ProfileMetrics'
import './price-profile.css'

export type Annotation = { low: number; high: number; kind: string }
type View = ProfileArea & { automatic?: number }
type Props = {
  history: PriceHistory
  periods?: ReactNode
  stepChoice: StepChoice
  notice?: ReactNode
  slots?: (days: PriceDay[], step: number) => Activities
  detail?: ComponentType<{ day: PriceDay; row: PriceRow; step: number; volume: number; navigation: ReactNode }>
  levels?: Annotation[]
  focus?: Annotation
  onPick?: (price: number) => void
}

export function ProfilePlot({ history, periods, notice, stepChoice, slots, detail: Detail, levels, focus, onPick }: Props) {
  const [trail, setTrail] = useState<View[]>([])
  const area = trail.at(-1)
  const { manual } = stepChoice
  const [drawing, setDrawing] = useState(false)
  const [hover, preview] = useState<(Cell & { bar: boolean })>()
  const [picked, select] = useState<{ price: number; day: number }>()
  const period = useMemo(() => area ? priceHistory(history.days.slice(area.first, area.last + 1))! : history, [area, history])
  const { days, close, closeDay } = period
  const automatic = area?.automatic ?? (area ? bandWidths(area.low, area.high) : history.steps).at(-1)!
  const step = manual ?? automatic
  const bands = useMemo(() => priceBands(period, step, area), [period, step, area])
  const [view, setView] = useState<Mode>('成交量')
  // In the demo, let the report annotations take precedence on first open.
  const [density, setDensity] = useState(levels === undefined)
  const [trace, setTrace] = useState<Trace>()
  const [windows, setWindows] = useState<Windows>()
  const [editing, edit] = useState<keyof Windows>()
  const mode = days.length < 2 && view === '两段对比' ? '成交量' : view
  const zones = useMemo(() => density ? volumeZones(bands) : [], [density, bands])
  const line = useMemo(() => trace && dailyTrace(period, trace), [period, trace])
  const comparison = useMemo(() => mode === '两段对比'
    ? compareWindows(period, bands, windows ?? defaultWindows(days.length)) : undefined, [mode, period, bands, windows, days.length])
  const activity = useMemo(() => mode === '活跃时段' ? slots?.(days, step) : undefined, [mode, slots, days, step])
  const scale = useMemo(() => barScale(bands, comparison, activity), [bands, comparison, activity])
  const first = 0
  const last = bands.count - 1
  const { peak } = bands
  const initial = useMemo(() => {
    const marked = focus && bands.populated.filter(r => r.low + step > focus.low && r.low <= focus.high)
    return marked?.length ? peakRow(marked) : bands.peak
  }, [bands, focus, step])
  const index = picked ? Math.max(first, Math.min(last, bands.index(picked.price))) : bands.index(initial.low)
  const day = picked?.day ?? initial.best
  const selected = bands.at(index)
  const row = hover ? bands.at(hover.index) : selected
  const activeDay = hover?.day ?? day
  const current = days[day]!
  const selection = range(selected.low, step) + ' 元，' + current.date + '，' + (dayStatus[current.state] || lots(selected.volumes[day]!))
  const bounds = { first: 0, last: history.days.length - 1, low: history.low, high: history.high }

  function choose(index: number, day: number) {
    const target = bands.at(index)
    const value = bands.focus(target.low, day)
    select({ price: value, day })
    onPick?.(value)
  }

  function changeStep(next?: number) {
    if (!picked) select({ price: bands.focus(selected.low, day), day })
    stepChoice.change(next)
    preview(undefined)
  }

  function toggleDrawing() {
    edit(undefined)
    setDrawing(!drawing)
  }

  function changeView(next: Mode) {
    setView(next)
    edit(undefined)
    setDrawing(false)
  }

  function editRange(key?: keyof Windows) {
    setDrawing(false)
    edit(key)
  }

  function compare(from: number, to: number) {
    if (!editing || !comparison) return
    setWindows({ ...comparison.windows, [editing]: { first: Math.min(from, to), last: Math.max(from, to) } })
    edit(undefined)
    preview(undefined)
  }

  function show(next: typeof trail) {
    const current = area ?? bounds
    const nextDates = next.at(-1) ?? bounds
    if (nextDates.first !== current.first || nextDates.last !== current.last) setWindows(undefined)
    edit(undefined)
    setTrail(next)
    setDrawing(false)
    preview(undefined)
    select(undefined)
  }

  function reset() {
    setWindows(undefined)
    show([])
  }

  function back() {
    show(trail.slice(0, -1))
  }

  function zoom(target: ProfileArea) {
    const next = { ...target, low: Math.max(bounds.low, target.low), high: Math.min(bounds.high, target.high) }
    setDrawing(false)
    if (sameArea(next, area ?? bounds)) return
    if (sameArea(next, bounds)) return reset()
    const containsTrades = history.rows.some(r => r.low >= next.low && r.low <= next.high &&
      r.volumes.some((v, i) => v && i >= next.first && i <= next.last))
    if (containsTrades) show([...trail, next])
  }

  function wheel(anchor: ZoomAnchor) {
    zoom(wheelArea(area ?? bounds, bounds, step, anchor))
  }

  function locateClose(value: number, day: PriceDay) {
    const index = bands.index(value)
    if (area && (index < first || index > last)) {
      setTrail([...trail, { ...area, low: period.low, high: period.high, automatic }])
    }
    select({ price: value, day: days.indexOf(day) })
    onPick?.(value)
  }

  function navigate(event: React.KeyboardEvent) {
    const key = event.key
    if (key === 'Escape' && editing) edit(undefined)
    else if (key === 'Escape' && drawing) setDrawing(false)
    else if (key === 'Escape' && area) back()
    else if (key === 'ArrowUp') choose(Math.max(first, index - 1), day)
    else if (key === 'ArrowDown') choose(Math.min(last, index + 1), day)
    else if (key === 'Enter') choose(index, selected.best)
    else {
      const next = inspectionIndex(key, days.length, day)
      if (next === undefined) return
      choose(index, next)
    }
    event.preventDefault()
    preview(undefined)
  }

  const navigation = <div className="profile-controls">
    <button aria-label="上一交易日" disabled={!day} onClick={() => choose(index, day - 1)}>‹</button>
    <b>{date(current)} · {range(selected.low, step)} 元</b>
    <button aria-label="下一交易日" disabled={day === days.length - 1} onClick={() => choose(index, day + 1)}>›</button>
  </div>
  return <>
    <div className="profile-line profile-tools">
      <div className="profile-controls">
        {periods}
        <ProfileStep steps={history.steps} automatic={automatic} manual={manual} change={changeStep} />
      </div>
      <div className="profile-controls">
        <button className="profile-peak" title={range(peak.low, step) + ' 元'} onClick={() => choose(bands.index(peak.low), peak.best)}>
          峰值 {price(peak.low)}{step > 1 && <span>–{price(peak.low + step - 1)}</span>}
        </button>
        {close !== undefined && closeDay && <button className="profile-close" onClick={() => locateClose(close, closeDay)}>
          {closeDay !== days.at(-1) && <span>{date(closeDay)}　</span>}收盘 {price(close)}
        </button>}
        <button className="profile-zoom" aria-pressed={drawing} aria-label="框选放大" title="框选放大" onClick={toggleDrawing}>
          <Icon size={16}><path d="M9 3H3v6m12-6h6v6M3 15v6h6m12-6v6h-6M8 12h8m-4-4v8" /></Icon>
        </button>
        <button aria-label="上一步" title="上一步 (Esc)" disabled={!area} onClick={back}>
          <Icon size={16}><path d="m9 5-6 6 6 6M3 11h11a6 6 0 0 1 6 6v2" /></Icon>
        </button>
        <button disabled={!area && !drawing && !editing && !windows} onClick={reset}>全景</button>
      </div>
    </div>
    <ProfileViews mode={mode} change={changeView} hasSlots={!!slots}
      canCompare={days.length > 1} density={density} toggleDensity={() => setDensity(!density)} trace={trace} toggleTrace={setTrace} />
    <div className="profile-line profile-summary">
      <strong>{range(row.low, step)} 元</strong>
      <span title={lots(row.total)}>累计 <b>{compact(row.total)}</b></span>
      <ProfileStats period={period} row={row} comparison={comparison}
        activity={activity && (activity.get(row.low) ?? { count: 0, recent: 0, lots: 0 })}
        zone={zones.find(zone => row.low >= zone.low && row.low <= zone.high)} />
      <span className="profile-day">{hover?.bar && '最多 '}{date(days[activeDay]!)}　<b>{dayStatus[days[activeDay]!.state] || lots(row.volumes[activeDay]!)}</b></span>
    </div>
    <div className="profile-line profile-legend">
      {comparison ? <WindowButtons period={period} comparison={comparison} editing={editing}
        edit={editRange} /> : <>
        <span>{step === 1 ? '元' : '档底 / 元'}</span>
        <span title={lots(period.total)}>{date(days[0]!)} – {date(days.at(-1)!)} · {compact(period.total)}</span>
      </>}
      {notice}
      {!comparison && <span className="profile-key">
        {days.length > 5 && <><i />此前</>}<i />{days.length > 5 ? '近 5 日' : '累计'}
        {days.length > 5 && !activity && <span title="全股近 5 日成交占比">{pct(period.recent, period.total)}</span>}
      </span>}
    </div>
    <ProfileMap days={days} bands={bands}
      first={first} last={last} peak={peak} close={close} selected={{ index, day }} active={hover ?? { index, day }}
      drawing={drawing} zones={zones} line={line} scale={scale} windows={comparison?.windows}
      editing={editing} compare={compare} levels={levels} focus={focus} preview={preview} choose={choose} wheel={wheel}
      zoom={(from, to) => zoom(selectedArea(bands, from, to, area?.first))} reset={reset}
      label={selection} navigate={navigate} />
    {Detail && <div className="profile-detail">
      <Detail key={current.date + '/' + selected.low + '/' + step} day={current} row={selected}
        step={step} volume={selected.volumes[day]!} navigation={navigation} />
    </div>}
  </>
}
