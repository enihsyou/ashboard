import { useMemo, useState, type ComponentType, type ReactNode } from 'react'
import type { PriceDay } from '../contract'
import { inspectionIndex } from '../keyboard-nav'
import { compact, date, lots, pct, price, range } from './profile-labels'
import { Icon } from '../ui/Icon'
import { bandWidths, dayStatus, peakRow, priceBands, priceHistory, type PriceHistory, type PriceRow } from './price-profile'
import { selectedArea, type Cell, type ProfileArea } from './profile-viewport'
import { ProfileMap } from './ProfileMap'
import './price-profile.css'

export type Annotation = { low: number; high: number; kind: string }
type Props = {
  history: PriceHistory
  periods?: ReactNode
  detail?: ComponentType<{ day: PriceDay; row: PriceRow; step: number; volume: number; navigation: ReactNode }>
  levels?: Annotation[]
  focus?: Annotation
  onPick?: (price: number) => void
}

function StepPicker({ steps, step, change }: { steps: number[]; step: number; change: (n: number) => void }) {
  if (steps.length === 1) return null
  const choices = steps.toReversed()
  if (steps.length > 4) return <select aria-label="每档价格" value={step} onChange={e => change(+e.target.value)}>
    {choices.map(s => <option key={s} value={s}>{price(s)} 元/档</option>)}
  </select>
  return <div className="profile-segments" role="group" aria-label="每档价格（元）">
    {choices.map(s => <button key={s} aria-label={price(s) + ' 元/档'} aria-pressed={s === step}
      onClick={() => change(s)}>{price(s)}</button>)}
  </div>
}

export function ProfilePlot({ history, periods, detail: Detail, levels, focus, onPick }: Props) {
  const [area, setArea] = useState<ProfileArea>()
  const [manual, setManual] = useState<number>()
  const [drawing, setDrawing] = useState(false)
  const [hover, preview] = useState<(Cell & { bar: boolean })>()
  const [picked, select] = useState<{ price: number; day: number }>()
  const period = useMemo(() => area ? priceHistory(history.days.slice(area.first, area.last + 1))! : history, [area, history])
  const { days, close, closeDay } = period
  const step = manual ?? (area ? bandWidths(area.low, area.high) : history.steps).at(-1)!
  const bands = useMemo(() => priceBands(period, step), [period, step])
  const first = area ? Math.max(0, bands.index(area.high)) : 0
  const last = area ? Math.min(bands.count - 1, bands.index(area.low)) : bands.count - 1
  const { visible, peak, initial } = useMemo(() => {
    const visible = bands.populated.filter(row => {
      const index = bands.index(row.low)
      return index >= first && index <= last
    })
    const peak = peakRow(visible)
    const marked = focus && visible.filter(r => r.low >= focus.low && r.low <= focus.high)
    return { visible, peak, initial: marked?.length ? peakRow(marked) : peak }
  }, [bands, first, last, focus])
  const index = picked ? Math.max(first, Math.min(last, bands.index(picked.price))) : bands.index(initial.low)
  const day = picked?.day ?? initial.best
  const selected = bands.at(index)
  const row = hover ? bands.at(hover.index) : selected
  const activeDay = hover?.day ?? day
  const current = days[day]!
  const selection = range(selected.low, step) + ' 元，' + current.date + '，' + (dayStatus[current.state] || lots(selected.volumes[day]!))
  const zoomed = !!area || manual !== undefined

  function choose(index: number, day: number) {
    const target = bands.at(index)
    const value = bands.focus(target.low, day)
    select({ price: value, day })
    onPick?.(value)
  }

  function changeStep(next: number) {
    if (!picked) select({ price: bands.focus(selected.low, day), day })
    setManual(next === history.steps.at(-1) && !area ? undefined : next)
    preview(undefined)
  }

  function reset() {
    setArea(undefined)
    setManual(undefined)
    setDrawing(false)
    preview(undefined)
    select(undefined)
  }

  function zoom(from: Cell, to: Cell) {
    const next = selectedArea(bands, from, to, area?.first)
    setDrawing(false)
    preview(undefined)
    const containsTrades = visible.some(r => r.low >= next.low && r.low <= next.high &&
      r.volumes.some((v, i) => v && i >= from.day && i <= to.day))
    if (!containsTrades) return
    setArea(next)
    select(undefined)
  }

  function locateClose(value: number, day: PriceDay) {
    const index = bands.index(value)
    if (area && (index < first || index > last)) {
      setManual(step)
      setArea({ ...area, low: period.low, high: period.high })
    }
    select({ price: value, day: days.indexOf(day) })
    onPick?.(value)
  }

  function navigate(event: React.KeyboardEvent) {
    const key = event.key
    if (key === 'Escape' && drawing) setDrawing(false)
    else if (key === 'Escape' && zoomed) reset()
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
      {periods && <div className="profile-controls">
        {periods}
        <StepPicker steps={history.steps} step={step} change={changeStep} />
      </div>}
      <div className="profile-controls">
        <button className="profile-peak" onClick={() => choose(bands.index(peak.low), peak.best)}>
          峰值 {range(peak.low, step)}
        </button>
        {close !== undefined && closeDay && <button className="profile-close" onClick={() => locateClose(close, closeDay)}>
          {closeDay !== days.at(-1) && date(closeDay) + ' '}收盘 {price(close)}
        </button>}
        <button aria-pressed={drawing} aria-label="框选放大" title="框选放大" onClick={() => setDrawing(!drawing)}>
          <Icon size={16}><path d="M9 3H3v6m12-6h6v6M3 15v6h6m12-6v6h-6M8 12h8m-4-4v8" /></Icon>
        </button>
        <button disabled={!zoomed && !drawing} onClick={reset}>全景</button>
      </div>
    </div>
    <div className="profile-line profile-summary">
      <strong>{range(row.low, step)} 元</strong>
      <span title={lots(row.total)}>累计 <b>{compact(row.total)}</b></span>
      <span className="profile-stats">成交 {row.active}/{days.length} 日
        {days.length > 5 && <span>近 5 日 <b>{pct(row.recent, row.total)}</b></span>}
      </span>
      <span className="profile-day">{hover?.bar && '最多 '}{date(days[activeDay]!)}　<b>{dayStatus[days[activeDay]!.state] || lots(row.volumes[activeDay]!)}</b></span>
    </div>
    <div className="profile-line profile-legend">
      <span>{step === 1 ? '元' : '档底 / 元'}</span>
      <span title={lots(period.total)}>{date(days[0]!)} – {date(days.at(-1)!)} · {compact(period.total)}</span>
      <span className="profile-key">{days.length > 5 && <><i />此前</>}<i />{days.length > 5 ? '近 5 日' : '累计'}</span>
    </div>
    <ProfileMap days={days} bands={bands}
      first={first} last={last} peak={peak} close={close} selected={{ index, day }} active={hover ?? { index, day }}
      drawing={drawing} levels={levels} focus={focus} preview={preview} choose={choose} zoom={zoom} reset={reset}
      label={selection} navigate={navigate} />
    {Detail && <div className="profile-detail">
      <Detail key={current.date + '/' + selected.low + '/' + step} day={current} row={selected}
        step={step} volume={selected.volumes[day]!} navigation={navigation} />
    </div>}
  </>
}
