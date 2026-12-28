import type { PriceHistory, PriceRow } from './price-profile'
import { compact, date, pct, range } from './profile-labels'
import { concentration, type Activity, type Comparison, type Mode, type Trace, type Windows, type Zone } from './profile-analysis'

type Tools = {
  mode: Mode
  change: (mode: Mode) => void
  hasSlots: boolean
  canCompare: boolean
  density: boolean
  toggleDensity: () => void
  trace?: Trace
  toggleTrace: (trace?: Trace) => void
}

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

export function WindowButtons({ period, comparison, editing, edit }: {
  period: PriceHistory; comparison: Comparison; editing?: keyof Windows; edit: (key?: keyof Windows) => void
}) {
  return <div className="profile-windows">
    {(['a', 'b'] as const).map(key => {
      const { first, last } = comparison.windows[key]
      const label = key.toUpperCase()
      return <button key={key} aria-pressed={key === editing} title={'点选后在热图横拖，重选 ' + label + ' 段'}
        onClick={() => edit(key === editing ? undefined : key)}>
        <i />{label} {date(period.days[first]!)}–{date(period.days[last]!)}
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
