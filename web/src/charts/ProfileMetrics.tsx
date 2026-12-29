import { useRef, type PointerEvent, type ReactNode } from 'react'
import type { ProfileViewState } from './useProfileViews'
import { recentDays, type PriceHistory, type PriceRow } from './price-profile'
import type { Cell } from './profile-viewport'
import { compact, date, dayVolume, lots, modeLabels, pct, range, recentLabel, traceLabels, zoneLabels } from './profile-labels'
import { concentration, windowKeys, type Mode, type ProfileBars, type Trace, type Windows, type Zone } from './profile-analysis'

type Tools = ProfileViewState & { hasSlots: boolean; canCompare: boolean }
const modes = Object.keys(modeLabels) as Mode[]
const traces = Object.keys(traceLabels) as Trace[]
const kinds = Object.keys(zoneLabels) as Zone['kind'][]

export function ProfileViews({ mode, change, canCompare, hasSlots, density, toggleDensity, trace, toggleTrace }: Tools) {
  return (
    <div className='profile-line profile-views'>
      <div className='profile-segments' role='group' aria-label='横条统计'>
        {modes
          .filter(view => hasSlots || view !== 'activity')
          .map(view => (
            <button key={view} disabled={view === 'comparison' && !canCompare} aria-pressed={mode === view} onClick={() => change(view)}>
              {modeLabels[view]}
            </button>
          ))}
      </div>
      <div className='profile-controls'>
        <button aria-pressed={density} onClick={toggleDensity} title='成交密集区与稀疏区'>
          疏密区
        </button>
        {traces.map(line => (
          <button key={line} aria-pressed={trace === line} onClick={() => toggleTrace(trace === line ? undefined : line)}>
            {traceLabels[line]}
          </button>
        ))}
      </div>
    </div>
  )
}

type WindowControls = {
  editing?: keyof Windows
  edit: (key?: keyof Windows) => void
  shift: (windows: Windows) => void
}

function WindowButtons({ period, windows, editing, edit, shift }: WindowControls & { period: PriceHistory; windows: Windows }) {
  const drag = useRef<{ x: number; windows: Windows; moved: boolean } | null>(null)
  function begin(event: PointerEvent<HTMLButtonElement>) {
    if (!event.isPrimary || event.button !== 0) return
    event.currentTarget.setPointerCapture(event.pointerId)
    drag.current = { x: event.clientX, windows, moved: false }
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
    if (windows[key].first !== first + delta) {
      shift({ ...start.windows, [key]: { first: first + delta, last: last + delta } })
    }
  }
  return (
    <div className='profile-windows'>
      {windowKeys.map(key => {
        const { first, last } = windows[key]
        const label = key.toUpperCase()
        const dates = `${date(period.days[first]!)}–${date(period.days[last]!)}`
        return (
          <button
            key={key}
            aria-label={`${label} 段 ${dates}`}
            aria-pressed={key === editing}
            title='左右拖动平移，点选后在热图横拖重选'
            onPointerDown={begin}
            onPointerMove={event => move(event, key)}
            onPointerCancel={() => {
              drag.current = null
            }}
            onClick={event => {
              if (!event.detail || !drag.current?.moved) edit(key === editing ? undefined : key)
              drag.current = null
            }}
          >
            <i aria-hidden='true' />
            <b>{label}</b>
            <span>{dates}</span>
          </button>
        )
      })}
    </div>
  )
}

function share(value?: number) {
  return value === undefined ? '—' : (100 * value).toFixed(2) + '%'
}

function ProfileStats({ row, bars, zone }: { row: PriceRow; bars: ProfileBars; zone?: Zone }) {
  if (bars.mode === 'comparison')
    return (
      <span className='profile-stats profile-shares'>
        {windowKeys.map(key => (
          <span key={key}>
            {key.toUpperCase()} <b>{share(bars[key](row))}</b>
          </span>
        ))}
      </span>
    )
  if (bars.mode === 'activity') {
    const { count, lots } = bars.activity(row)
    return (
      <span className='profile-stats'>
        <span>
          <b>{count}</b> 段
        </span>
        <span>
          段均 <b>{count ? compact(Math.round(lots / count)) : '—'}</b>
        </span>
      </span>
    )
  }
  const period = bars.bands.history
  const multiple = concentration(row, period)
  const interval = zone && range(zone.low, zone.high - zone.low + 1)
  return (
    <span className='profile-stats'>
      <span className='profile-active'>
        成交 {row.active}/{period.days.length} 日
      </span>
      {period.days.length > recentDays && (
        <span title={`该档${recentLabel}占比 ÷ 全股${recentLabel}占比（${pct(period.recent, period.total)}）`}>
          {recentLabel} <b>{pct(row.recent, row.total)}</b>
          {multiple !== undefined && <b className='profile-ratio'> {multiple.toFixed(2)}×</b>}
        </span>
      )}
      {zone && (
        <b data-zone={zone.kind} title={interval + ' 元'}>
          {zoneLabels[zone.kind]}
          <span> {interval}</span>
        </b>
      )}
    </span>
  )
}

export function ProfileSummary({ bars, active, zone }: { bars: ProfileBars; active: Cell & { bar?: boolean }; zone?: Zone }) {
  const { history, step } = bars.bands
  const row = bars.bands.at(active.index)
  return (
    <div className='profile-line profile-summary'>
      <strong>{range(row.low, step)} 元</strong>
      <span title={lots(row.total)}>
        累计 <b>{compact(row.total)}</b>
      </span>
      <ProfileStats row={row} bars={bars} zone={zone} />
      <span className='profile-day'>
        {active.bar && '最多 '}
        {date(history.days[active.day]!)}　<b>{dayVolume(history.days, row, active.day)}</b>
      </span>
    </div>
  )
}

type ZoneKey = {
  zones: Zone[]
  pinnedKind?: Zone['kind']
  preview: (kind?: Zone['kind']) => void
  toggle: (kind: Zone['kind']) => void
}

function ZoneLegend({ zones, pinnedKind, preview, toggle }: ZoneKey) {
  return (
    <span className='profile-zone-key'>
      {kinds.map(kind => (
        <button
          key={kind}
          data-zone={kind}
          aria-pressed={pinnedKind === kind}
          disabled={!zones.some(zone => zone.kind === kind)}
          onPointerEnter={event => {
            if (event.pointerType !== 'touch') preview(kind)
          }}
          onPointerLeave={() => preview(undefined)}
          onClick={() => toggle(kind)}
        >
          {zoneLabels[kind]}
        </button>
      ))}
    </span>
  )
}

export function ProfileLegend({
  bars,
  zoneKey,
  notice,
  ...controls
}: WindowControls & {
  bars: ProfileBars
  zoneKey?: ZoneKey
  notice?: ReactNode
}) {
  const { history, step } = bars.bands
  const { days, total, recent } = history
  const split = days.length > recentDays
  return (
    <div className='profile-line profile-legend'>
      <span>{step === 1 ? '元' : '档底 / 元'}</span>
      {bars.mode !== 'comparison' && (
        <span className='profile-total' title={lots(total)}>
          {date(days[0]!)} – {date(days.at(-1)!)} · {compact(total)}
        </span>
      )}
      {zoneKey && <ZoneLegend {...zoneKey} />}
      {notice}
      {bars.mode === 'comparison' ? (
        <WindowButtons period={history} windows={bars.windows} {...controls} />
      ) : (
        <span className='profile-key'>
          {split && (
            <>
              <i />
              此前
            </>
          )}
          <i />
          {split ? recentLabel : '累计'}
          {split && bars.mode === 'volume' && <span title={`全股${recentLabel}成交占比`}>{pct(recent, total)}</span>}
        </span>
      )}
    </div>
  )
}
