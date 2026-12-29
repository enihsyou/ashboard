import { chartTitles, copy } from '../copy'
import { useMemo, useState, type MouseEvent } from 'react'
import { usePlotSize } from './usePlotSize'
import { plotCell, slotAtOffset, slotColumns } from './profile-viewport'
import { createStore } from '../storage'
import { ProfilePlaceholder } from './ProfilePlaceholder'
import { profileLoader } from './profile-loader'
import { useResource } from '../use-json'
import { inspectionIndex } from '../keyboard-nav'
import { priceHistory } from './price-profile'
import { profilePeriods, type ProfileDay } from './profile-data'
import { heatMetric, type Mode } from './profile-analysis'
import { intraday, slotLabel, largeThresholds, filterDay, resetLargeFilter, resolveLargeFilter, type LargeFilter } from './profile-intraday'
import { date, dayNotice, displayValue, pct } from './profile-labels'
import { ProfileStep } from './ProfileStep'
import { useProfileViews } from './useProfileViews'
import { ProfileViews } from './ProfileMetrics'
import { ProfilePlot, type ProfileDetailProps } from './ProfilePlot'
import { ProfileFilter } from './ProfileFilter'

export default function PriceProfile({ symbol }: { symbol: string }) {
  const store = useMemo(
    () =>
      createStore<number | undefined>({
        key: 'ashboard:profile-step:' + symbol,
        version: 1,
        fallback: undefined,
        validate: (n): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n > 0,
      }),
    [symbol],
  )
  const [manual, setManual] = useState(store.read)
  function changeStep(step?: number) {
    setManual(step)
    if (step) store.write(step)
    else store.remove()
  }
  const views = useProfileViews()
  const [period, setPeriod] = useState(20)
  const [pendingSteps, setPendingSteps] = useState<number[]>([])
  const [requested, request] = useState(20)
  const load = useMemo(() => profileLoader(symbol), [symbol])
  const { data, retry } = useResource(String(requested), load)
  const days = useMemo(() => data?.days.slice(-period) ?? [], [data, period])
  const metric = heatMetric(views.mode)
  const { filtered, filter, resetMinimum } = useLargeFilter(days, views.mode)
  const history = useMemo(() => priceHistory(filtered, metric), [filtered, metric])
  const gaps = days.filter(day => day.state !== 'ready')
  function choosePeriod(days: number) {
    setPeriod(days)
    if (days !== period) resetMinimum()
    if (days <= requested && data) return
    if (history) setPendingSteps(history.steps)
    request(days)
  }

  function retryProfile() {
    if (history) setPendingSteps(history.steps)
    retry()
  }

  const periods = (
    <div className='profile-segments' role='group' aria-label='交易日范围'>
      {profilePeriods.map(n => (
        <button key={n} aria-pressed={n === period} onClick={() => choosePeriod(n)}>
          {n} 日
        </button>
      ))}
    </div>
  )

  const notice = gaps.length > 0 && (
    <details className='profile-gaps'>
      <summary title='无成交或数据不全，仅统计已核对明细'>{gaps.length} 日未计入</summary>
      <div>
        {gaps.map(day => (
          <span key={day.date}>
            {date(day)} {dayNotice(day)}
          </span>
        ))}
        <button onClick={retryProfile}>重新核对</button>
      </div>
    </details>
  )
  const stepChoice = { manual, change: changeStep }
  const loading = data === undefined
  function content() {
    if (history)
      return (
        <ProfilePlot
          key={period}
          onDraw={data?.onDraw}
          history={history}
          filter={filter}
          periods={periods}
          notice={notice}
          views={views}
          stepChoice={stepChoice}
          detail={Intraday}
        />
      )
    const message = data === null ? `${chartTitles.profile}暂不可用` : '区间内暂无可用的已收盘成交'
    return (
      <ProfilePlaceholder
        periods={periods}
        steps={<ProfileStep steps={pendingSteps} {...stepChoice} />}
        views={<ProfileViews {...views} filter={filter} hasSlots canCompare />}
      >
        {loading ? undefined : (
          <>
            {message}
            {notice || <button onClick={retryProfile}>{copy.retry}</button>}
          </>
        )}
      </ProfilePlaceholder>
    )
  }
  return (
    <div className='price-profile' aria-busy={loading}>
      {content()}
    </div>
  )
}

function useLargeFilter(days: ProfileDay[], mode: Mode) {
  const [state, setState] = useState<LargeFilter>({ kind: 'off' })
  const thresholds = useMemo(() => largeThresholds(days), [days])
  const supported = mode === 'volume' || mode === 'amount'
  const { minimum } = resolveLargeFilter(state, thresholds)
  const cutoff = supported ? minimum : undefined
  const filtered = useMemo(() => (cutoff ? days.map(day => filterDay(day, cutoff)) : days), [days, cutoff])
  const filter = <ProfileFilter filter={state} thresholds={thresholds} supported={supported} onChange={setState} />
  return { filtered, filter, resetMinimum: () => setState(resetLargeFilter) }
}

function Intraday({ day, row, step, metric, volume, navigation }: ProfileDetailProps) {
  const [selected, select] = useState<number>()
  const [hover, preview] = useState<number>()
  const slots = useMemo(() => intraday(day, row.low, step, metric), [day, row.low, step, metric])
  const max = Math.max(...slots)
  const available = volume > 0
  const active = hover ?? selected ?? Math.max(0, slots.indexOf(max))
  const value = slots[active]
  const { ref: timelineRef, style: timeStyle, slotAt: slotAtTrack } = useSlotColumns(slots.length)
  function slotAt(event: MouseEvent) {
    const box = event.currentTarget.getBoundingClientRect()
    const offset = event.clientX - box.left
    return slotAtTrack(offset) ?? plotCell(offset, box.width, slots.length)
  }
  function navigateSlots(event: React.KeyboardEvent<HTMLDivElement>) {
    const next = inspectionIndex(event.key, slots.length, active)
    if (next === undefined) return
    event.preventDefault()
    preview(undefined)
    select(next)
  }

  return (
    <>
      <div className='profile-line'>
        {navigation}
        <span className='profile-readout' aria-live='polite'>
          {available ? (
            <>
              {slotLabel(active)} · <b>{value === undefined ? '—' : displayValue(metric, value, metric === 'volume')}</b>
              {value !== undefined && ` (${pct(value, volume)})`}
            </>
          ) : (
            (dayNotice(day) ?? '当日该档无成交')
          )}
        </span>
      </div>
      <div
        ref={timelineRef}
        className='profile-time'
        style={timeStyle}
        tabIndex={available ? 0 : -1}
        role='group'
        aria-label='分时成交，左右键查看各时段'
        onPointerMove={event => preview(slotAt(event))}
        onPointerCancel={() => preview(undefined)}
        onPointerLeave={() => preview(undefined)}
        onClick={event => select(slotAt(event))}
        onKeyDown={navigateSlots}
      >
        {slots.map((v, i) => (
          <div key={i} className={i === active && available ? 'active' : ''}>
            <i style={{ height: max && v ? (v / max) * 100 + '%' : 0 }} />
          </div>
        ))}
      </div>
      <div className='profile-axis'>
        <span>开盘撮合</span>
        <span>11:30 / 13:00</span>
        <span>收盘撮合</span>
      </div>
    </>
  )
}

function useSlotColumns(count: number) {
  const { ref, width } = usePlotSize()
  const columns = useMemo(() => slotColumns(width, count), [width, count])
  const style = useMemo(
    () =>
      columns && {
        gridTemplateColumns: columns.widths.map(column => column + 'px').join(' '),
        columnGap: columns.gap + 'px',
      },
    [columns],
  )
  return {
    ref,
    style,
    slotAt: (offset: number) => (columns ? slotAtOffset(offset, columns) : undefined),
  }
}
