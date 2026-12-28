import { useMemo, useState, type MouseEvent } from 'react'
import type { ProfileDay } from './profile-data'
import { createStore } from '../storage'
import { ProfilePlaceholder } from './ProfilePlaceholder'
import { profileLoader } from './profile-loader'
import { useResource } from '../use-json'
import { inspectionIndex } from '../keyboard-nav'
import { dayStatus, priceHistory, type PriceRow } from './price-profile'
import { activeSlots, intraday, slotLabel } from './profile-intraday'
import { date, lots, pct } from './profile-labels'
import { ProfileStep } from './ProfileStep'
import { useProfileViews } from './useProfileViews'
import { ProfileViews } from './ProfileMetrics'
import { ProfilePlot } from './ProfilePlot'

export default function PriceProfile({ symbol }: { symbol: string }) {
  const store = useMemo(() => createStore<number | undefined>({
    key: 'ashboard:profile-step:' + symbol, version: 1, fallback: undefined,
    validate: (n): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n > 0,
  }), [symbol])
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
  const days = useMemo(() => data?.slice(-period) ?? [], [data, period])
  const history = useMemo(() => priceHistory(days), [days])
  const gaps = days.filter(day => day.state !== 'ready')
  function choosePeriod(days: number) {
    setPeriod(days)
    if (days <= requested && data) return
    if (history) setPendingSteps(history.steps)
    request(days)
  }

  function retryProfile() {
    if (history) setPendingSteps(history.steps)
    retry()
  }

  const periods = <div className="profile-segments" role="group" aria-label="交易日范围">
    {[5, 10, 20, 30].map(n => <button key={n} aria-pressed={n === period} onClick={() => choosePeriod(n)}>{n} 日</button>)}
  </div>

  const notice = gaps.length > 0 && <details className="profile-gaps">
    <summary title="无成交或数据不全，仅统计已核对明细">{gaps.length} 日未计入</summary>
    <div>
      {gaps.map(day => <span key={day.date}>{date(day)} {dayStatus[day.state]}</span>)}
      <button onClick={retryProfile}>重新核对</button>
    </div>
  </details>
  return <div className="price-profile" aria-busy={data === undefined}>
    {history ? <ProfilePlot views={views} key={period} history={history} detail={Intraday} slots={activeSlots} periods={periods}
      notice={notice} stepChoice={{ manual, change: changeStep }} />
      : <ProfilePlaceholder periods={periods}
        steps={<ProfileStep steps={pendingSteps} manual={manual} change={changeStep} />}
        views={<ProfileViews {...views} hasSlots canCompare />}>
        {data !== undefined ? <>
          {data === null ? '分价成交暂不可用' : '区间内暂无可用的已收盘成交'}
          {notice || <button onClick={retryProfile}>重试</button>}
        </> : undefined}
      </ProfilePlaceholder>}
  </div>
}

function Intraday({ day, row, step, volume, navigation }: {
  day: ProfileDay; row: PriceRow; step: number; volume: number; navigation: React.ReactNode
}) {
  const [selected, select] = useState<number>()
  const [hover, preview] = useState<number>()
  const slots = useMemo(() => intraday(day, row.low, step), [day, row.low, step])
  const max = Math.max(...slots)
  const active = hover ?? selected ?? slots.indexOf(max)
  function slotAt(event: MouseEvent) {
    const box = event.currentTarget.getBoundingClientRect()
    const i = Math.floor((event.clientX - box.left) / box.width * slots.length)
    return Math.min(slots.length - 1, Math.max(0, i))
  }
  function navigateSlots(event: React.KeyboardEvent<HTMLDivElement>) {
    const next = inspectionIndex(event.key, slots.length, active)
    if (next === undefined) return
    event.preventDefault()
    preview(undefined)
    select(next)
  }

  return <>
    <div className="profile-line">
      {navigation}
      <span className="profile-readout" aria-live="polite">
        {volume ? <>{slotLabel(active)} · <b>{lots(slots[active]!)}</b> ({pct(slots[active]!, volume)})</>
          : dayStatus[day.state] || '当日该档无成交'}
      </span>
    </div>
    <div className="profile-time" tabIndex={volume ? 0 : -1} role="group" aria-label="分时成交，左右键查看各时段"
      onPointerMove={event => preview(slotAt(event))}
      onPointerCancel={() => preview(undefined)}
      onPointerLeave={() => preview(undefined)}
      onClick={event => select(slotAt(event))}
      onKeyDown={navigateSlots}>
      {slots.map((v, i) => <div key={i} className={i === active && volume ? 'active' : ''}>
        <i style={{ height: max ? v / max * 100 + '%' : 0 }} />
      </div>)}
    </div>
    <div className="profile-axis"><span>开盘撮合</span><span>11:30 / 13:00</span><span>收盘撮合</span></div>
  </>
}
