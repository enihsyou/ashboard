import { useRef, type PointerEvent } from 'react'
import type { ProfileViewState } from './useProfileViews'
import type { PriceHistory, PriceRow } from './price-profile'
import { compact, date, pct, range } from './profile-labels'
import { concentration, type Activity, type Comparison, type Mode, type Windows, type Zone } from './profile-analysis'

type Tools = ProfileViewState & { hasSlots: boolean; canCompare: boolean }

export function ProfileViews({ mode, change, canCompare, hasSlots, density, toggleDensity, trace, toggleTrace }: Tools) {
  const modes: Mode[] = ['成交量', '两段对比']
  if (hasSlots) modes.push('活跃时段')
  return <div className="profile-line profile-views">
    <div className="profile-segments" role="group" aria-label="横条统计">
      {modes.map(view => <button key={view} disabled={view === '两段对比' && !canCompare}
        aria-pressed={mode === view} onClick={() => change(view)}>{view}</button>)}
    </div>
    <div className="profile-controls">
      <button aria-pressed={density} onClick={toggleDensity} title="成交密集区与稀疏区">疏密区</button>
      {(['日均价', '日峰值'] as const).map(line => <button key={line} aria-pressed={trace === line}
        onClick={() => toggleTrace(trace === line ? undefined : line)}>{line}</button>)}
    </div>
  </div>
}

export function WindowButtons({ period, comparison, editing, edit, shift }: {
  period: PriceHistory; comparison: Comparison; editing?: keyof Windows; edit: (key?: keyof Windows) => void
  shift: (windows: Windows) => void
}) {
  const drag = useRef<{ x: number; windows: Windows; moved: boolean } | null>(null)
  function begin(event: PointerEvent<HTMLButtonElement>) {
    if (!event.isPrimary || event.button !== 0) return
    event.currentTarget.setPointerCapture(event.pointerId)
    drag.current = { x: event.clientX, windows: comparison.windows, moved: false }
  }
  function move(event: PointerEvent<HTMLButtonElement>, key: keyof Windows) {
    const start = drag.current
    if (!start || !event.currentTarget.hasPointerCapture(event.pointerId)) return
    // One day per 12 CSS pixels, keeping the length of the dragged window.
    const offset = Math.round((event.clientX - start.x) / 12)
    if (!offset && !start.moved) return
    start.moved = true
    const { first, last } = start.windows[key]
    const delta = Math.max(-first, Math.min(period.days.length - 1 - last, offset))
    if (comparison.windows[key].first !== first + delta) {
      edit(undefined)
      shift({ ...start.windows, [key]: { first: first + delta, last: last + delta } })
    }
  }
  return <div className="profile-windows">
    {(['a', 'b'] as const).map(key => {
      const { first, last } = comparison.windows[key]
      const label = key.toUpperCase()
      const dates = date(period.days[first]!) + '–' + date(period.days[last]!)
      return <button key={key} aria-label={label + ' 段 ' + dates} aria-pressed={key === editing} title="左右拖动平移，点选后在热图横拖重选"
        onPointerDown={begin} onPointerMove={event => move(event, key)}
        onPointerCancel={() => { drag.current = null }}
        onClick={event => {
          if (!event.detail || !drag.current?.moved) edit(key === editing ? undefined : key)
          drag.current = null
        }}>
        <i aria-hidden="true" />
        <b>{label}</b><span>{dates}</span>
      </button>
    })}
  </div>
}

function share(value?: number) {
  return value === undefined ? '—' : (100 * value).toFixed(2) + '%'
}

export function ProfileStats({ period, row, comparison, activity, zone }: {
  period: PriceHistory; row: PriceRow; comparison?: Comparison; activity?: Activity; zone?: Zone
}) {
  if (comparison) {
    const a = comparison.a(row)
    const b = comparison.b(row)
    return <span className="profile-stats profile-shares">
      <span>A <b>{share(a)}</b></span><span>B <b>{share(b)}</b></span>
    </span>
  }
  if (activity) return <span className="profile-stats">
    <span><b>{activity.count}</b> 段</span>
    <span>段均 <b>{activity.count ? compact(Math.round(activity.lots / activity.count)) : '—'}</b></span>
  </span>
  const multiple = concentration(row, period)
  const interval = zone && range(zone.low, zone.high - zone.low + 1)
  return <span className="profile-stats">
    <span className="profile-active">成交 {row.active}/{period.days.length} 日</span>
    {period.days.length > 5 && <span title={'该档近 5 日占比 ÷ 全股近 5 日占比（' + pct(period.recent, period.total) + '）'}>
      近 5 日 <b>{pct(row.recent, row.total)}</b>
      {multiple !== undefined && <b className="profile-ratio"> {multiple.toFixed(2)}×</b>}
    </span>}
    {zone && <b data-zone={zone.kind} title={interval + ' 元'}>
      {zone.kind}<span> {interval}</span>
    </b>}
  </span>
}
