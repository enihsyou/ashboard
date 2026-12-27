import { useLayoutEffect, useMemo, useState, type MouseEvent } from 'react'
import type { PriceDay } from '../contract'
import { useJson } from '../use-json'
import { formatInteger, formatPrice } from '../presentation'
import { inspectionIndex } from '../keyboard-nav'
import { usePlotSize } from './usePlotSize'
import {
  dayStatus, intraday, priceBands, priceHistory, slotLabel,
  type PriceBands, type PriceHistory, type PriceRow,
} from './price-profile'
import './price-profile.css'

const price = (cents: number) => formatPrice(cents / 100)
const date = (day: PriceDay) => day.date.slice(5).replace('-', '/')
const lots = (value: number) => formatInteger(value) + ' 手'
const pct = (value: number, total: number) => total ? (100 * value / total).toFixed(1) + '%' : '—'
const range = (low: number, step: number) => step === 1 ? price(low) : price(low) + '–' + price(low + step - 1)
const recent = 'var(--profile-recent)'
const earlier = 'var(--profile-blue)'

export default function PriceProfile({ symbol }: { symbol: string }) {
  const [period, setPeriod] = useState(20)
  const [requested, request] = useState(20)
  const { data, retry } = useJson<PriceDay[]>(`/api/price-profile/${symbol}?days=${requested}`)
  const days = useMemo(() => data?.slice(-period) ?? [], [data, period])
  const history = useMemo(() => priceHistory(days), [days])
  const gaps = days.filter(day => day.state !== 'ready')
  function choosePeriod(days: number) {
    setPeriod(days)
    if (days > requested || !data) request(days)
  }

  return <div className="price-profile">
    <div className="profile-line">
      <div className="profile-controls">
        {[5, 10, 20, 30].map(n => <button key={n} aria-pressed={n === period} onClick={() => choosePeriod(n)}>{n} 日</button>)}
      </div>
      {days.length > 0 && <span>{days[0]!.date} 至 {days.at(-1)!.date} · {days.length} 个交易日</span>}
      {history && <strong>{gaps.length ? '已核对 ' : '共 '}{lots(history.total)}</strong>}
    </div>
    {gaps.length > 0 && <div className="profile-gaps">
      <details>
        <summary>{gaps.length} 日无成交或数据不全，统计仅含已核对明细</summary>
        {gaps.map(day => <span key={day.date}>{date(day)} {dayStatus[day.state]}</span>)}
      </details>
      <button onClick={retry}>重新核对</button>
    </div>}
    {history ? <Distribution key={period} history={history} /> : <div role="status">
      {data === undefined ? '正在逐日核对成交明细…' : <>
        {data === null ? '分价成交暂不可用' : '区间内暂无可用的已收盘成交'}
        {!gaps.length && <button onClick={retry}>重试</button>}
      </>}
    </div>}
  </div>
}

function Distribution({ history }: { history: PriceHistory }) {
  const { days, steps, close, closeDay } = history
  const [zoom, setZoom] = useState<number>()
  const step = zoom ?? steps.at(-1)!
  const bands = useMemo(() => priceBands(history, step), [history, step])
  const [pick, setPick] = useState(() => ({
    price: bands.focus(bands.peak.low, bands.peak.best), day: bands.peak.best,
  }))
  const index = bands.index(pick.price)
  const row = bands.at(index)
  const day = pick.day
  const current = days[day]!
  function choose(index: number, day?: number) {
    const next = bands.at(index)
    const selected = day ?? next.best
    setPick({ price: bands.focus(next.low, selected), day: selected })
  }
  function locate(price: number, day: number) {
    setPick({ price, day })
    if (step > 1) setZoom(1)
  }

  return <>
    <div className="profile-line profile-tools">
      <div className="profile-controls">
        <button className="profile-peak" onClick={() => locate(history.peak.low, history.peak.best)}>
          峰值 {price(history.peak.low)}
        </button>
        {close !== undefined && closeDay && <button className="profile-close" onClick={() => locate(close, days.indexOf(closeDay))}>
          {closeDay !== days.at(-1) && date(closeDay) + ' '}收盘 {price(close)}
        </button>}
      </div>
      <div className="profile-controls">
        <button aria-pressed={zoom === undefined} onClick={() => setZoom(undefined)}>全景</button>
        {steps.length === 1
          ? <button aria-pressed={zoom === 1} onClick={() => setZoom(1)}>放大</button>
          : <select aria-label="每档价格" value={step} onChange={e => setZoom(+e.target.value)}>
            {steps.toReversed().map(s => <option key={s} value={s}>{price(s)} 元/档</option>)}
          </select>}
        {steps.length === 1 && <span>0.01 元/档</span>}
      </div>
    </div>
    <div className="profile-legend">
      <span>{step === 1 ? '价格' : '档底'} / 元</span>
      <span>少</span>{[.14, .3, .5, .72, 1].map(alpha => <i key={alpha} style={{ opacity: alpha }} />)}<span>多</span>
      <span className="profile-key">{days.length > 5 && <><i />此前</>} <i style={{ background: recent }} />近 5 日</span>
      <span>累计 / {bands.peak.total >= 10000 ? '万手' : '手'}</span>
    </div>
    <Heatmap history={history} bands={bands} pick={pick} choose={choose} zoomed={zoom !== undefined} />
    <div className="profile-detail">
      <div className="profile-line" aria-live="polite">
        <strong>{range(row.low, step)} 元 · {lots(row.total)}</strong>
        <span>成交 <b>{row.active}</b> 天</span>
        <span>近 5 日占 <b>{pct(row.recent, row.total)}</b></span>
        {row.total > 0 && <button onClick={() => choose(index)}>最多 {date(days[row.best]!)} · {pct(row.max, row.total)}</button>}
      </div>
      <div className="profile-line">
        <div className="profile-controls">
          <button aria-label="上一交易日" disabled={!day} onClick={() => choose(index, day - 1)}>‹</button>
          <b>{date(current)} · {dayStatus[current.state] || lots(row.volumes[day]!)}</b>
          <button aria-label="下一交易日" disabled={day === days.length - 1} onClick={() => choose(index, day + 1)}>›</button>
        </div>
        <span>5 分钟 · 开收盘撮合单列</span>
      </div>
      <Intraday key={current.date + '/' + row.low + '/' + step} day={current} row={row} step={step} volume={row.volumes[day]!} />
    </div>
    <div className="profile-note">点色块看当日，点横条看该档成交最多的一天。通达信汇总成交明细，含开收盘撮合，扣除盘后固定价成交。</div>
  </>
}

type MapProps = {
  history: PriceHistory
  bands: PriceBands
  pick: { price: number; day: number }
  zoomed: boolean
  choose: (index: number, day?: number) => void
}

function Heatmap({ history, bands, pick, zoomed, choose }: MapProps) {
  const index = bands.index(pick.price)
  const day = pick.day
  const { ref, width, height } = usePlotSize()
  const [top, setTop] = useState(0)
  const [hover, setHover] = useState<{ index: number; day?: number; x: number; y: number }>()
  const { days, close } = history
  const { step, count, peak } = bands
  // The native scrollbar spans all prices. Render only the viewport and
  // a small overscan so a one-cent step can cover thousands of rows.
  const detailHeight = 25
  const rowHeight = zoomed ? detailHeight : height / count
  const first = zoomed ? Math.min(count - 1, Math.max(0, Math.floor(top / rowHeight) - 1)) : 0
  const end = Math.min(count, zoomed ? first + Math.ceil(height / rowHeight) + 3 : count)
  const left = 13 + price(history.high).length * 7
  const right = Math.round(width * .63)
  const column = (right - left) / days.length
  const start = right + 9
  const wan = peak.total >= 10000
  const barWidth = width - start - (wan ? 51 : 36)
  const labelEvery = Math.ceil(14 / rowHeight)
  const closeIndex = close !== undefined ? bands.index(close) : -1
  const peakIndex = bands.index(history.peak.low)
  const selected = bands.at(index)
  const hovered = hover && bands.at(hover.index)

  useLayoutEffect(() => {
    const box = ref.current!
    const y = index * rowHeight
    if (y < box.scrollTop || y + rowHeight > box.scrollTop + height) {
      box.scrollTop = y - (height - rowHeight) / 2
    }
    setTop(box.scrollTop)
  }, [ref, index, rowHeight, height, step, pick])

  function hit(event: MouseEvent) {
    const box = event.currentTarget.getBoundingClientRect()
    const x = event.clientX - box.left
    const y = event.clientY - box.top
    const i = first + Math.floor(y / rowHeight)
    if (i < first || i >= end) return
    return { index: i, day: x >= left && x < right ? Math.floor((x - left) / column) : undefined, x, y }
  }

  function navigateMap(event: React.KeyboardEvent<HTMLDivElement>) {
    const { key } = event
    if (key === 'ArrowUp') choose(Math.max(0, index - 1), day)
    else if (key === 'ArrowDown') choose(Math.min(count - 1, index + 1), day)
    else if (key === 'Enter') choose(index)
    else {
      const next = inspectionIndex(key, days.length, day)
      if (next === undefined) return
      choose(index, next)
    }
    event.preventDefault()
    setHover(undefined)
  }

  function selectCell(event: MouseEvent) {
    const pos = hit(event)
    if (pos) choose(pos.index, pos.day)
    setHover(undefined)
  }

  const plotHeight = (end - first) * rowHeight
  const selectedDay = days[day]!
  const volume = dayStatus[selectedDay.state] || lots(selected.volumes[day]!)
  const selection = `${range(selected.low, step)} 元，${selectedDay.date}，${volume}`

  function renderPriceRow(offset: number) {
    const i = first + offset
    const row = bands.at(i)
    const earlierWidth = barWidth * (row.total - row.recent) / peak.total
    const recentWidth = barWidth * row.recent / peak.total
    const label = i === index || (i % labelEvery === 0 && Math.abs(i - index) >= labelEvery)
    const y = offset * rowHeight
    const center = Math.max(7, Math.min((offset + .5) * rowHeight, plotHeight - 7)) - y
    const total = wan ? (row.total / 10000).toFixed(1) : formatInteger(row.total)
    return <g key={i} transform={`translate(0 ${y})`}>
      {i === index && <rect width={width} height={rowHeight} fill="var(--accent)" opacity=".13" />}
      {label && <text x={left - 6} y={center} className={i === index ? 'chosen' : ''}>{price(row.low)}</text>}
      {i === closeIndex && <rect x={left - 4} width="3" height={rowHeight} rx="1" fill={recent} />}
      {i === peakIndex && <rect x={right + 3} width="3" height={rowHeight} rx="1" fill={earlier} />}
      {row.volumes.map((v, j) => v > 0 && <rect key={j} x={left + j * column + .5} y={.5}
        width={column - 1} height={rowHeight - 1} rx={1.5} fill={earlier} opacity={.1 + .9 * Math.sqrt(v / bands.max)} />)}
      <rect x={start} y={2} width={earlierWidth} height={rowHeight - 4} fill={earlier} rx={1} />
      <rect x={start + earlierWidth} y={2} width={recentWidth} height={rowHeight - 4} fill={recent} rx={1} />
      {row.total > 0 && label && <text x={width - 2} y={center} className={row === peak || i === index ? 'chosen' : ''}>
        {total === '0.0' ? '<0.1' : total}
      </text>}
    </g>
  }

  return <>
    <div ref={ref} className="profile-map" role="group" tabIndex={0}
      style={{ maxHeight: count * detailHeight, minHeight: Math.min(230, count * detailHeight) }}
      aria-label={`分价成交，方向键选择价档与日期，回车定位最大日。已选 ${selection}`}
      onScroll={event => { setTop(event.currentTarget.scrollTop); setHover(undefined) }}
      onKeyDown={navigateMap}>
      {width > 0 && <div style={{ height: rowHeight * count }}>
        <svg width={width} height={plotHeight} style={{ top: first * rowHeight }}
          onPointerMove={event => setHover(hit(event))}
          onPointerCancel={() => setHover(undefined)}
          onPointerLeave={() => setHover(undefined)}
          onClick={selectCell}>
          <rect x={left} width={right - left} height="100%" fill="var(--surface-alt)" />
          {days.map((d, i) => <g key={d.date}>
            {i > 0 && (days.length - i) % 5 === 0 && <rect x={left + i * column - .5} width={1} height="100%" fill="var(--rule)" />}
            {d.state !== 'ready' && <rect x={left + i * column} width={column} height="100%" fill="var(--warn)" opacity=".16" />}
          </g>)}
          {Array.from({ length: end - first }, (_, offset) => renderPriceRow(offset))}
          {hover && <rect width={width} y={(hover.index - first) * rowHeight} height={rowHeight} fill="var(--ink)" opacity=".07" />}
          {hover?.day !== undefined && <rect x={left + hover.day * column} width={column} height="100%" fill="var(--ink)" opacity=".06" />}
          <rect x={left + day * column + .8} y={(index - first) * rowHeight + .8} rx="2" width={column - 1.6}
            height={rowHeight - 1.6} fill="none" stroke="var(--ink)" strokeWidth="1.6" />
        </svg>
      </div>}
    </div>
    <div className="profile-dates">
      {hover && hovered && <div className="profile-tip" style={{
        left: hover.x < width / 2 ? hover.x + 8 : undefined, right: hover.x >= width / 2 ? width - hover.x + 8 : undefined,
        top: first * rowHeight + hover.y - top - height - 36,
      }}>
        {hover.day === undefined ? '累计' : date(days[hover.day]!)} · {range(hovered.low, step)} 元 · {' '}
        {hover.day === undefined ? lots(hovered.total) : dayStatus[days[hover.day]!.state] || lots(hovered.volumes[hover.day]!)}
      </div>}
      {days.map((d, i) => {
        const x = (i + .5) * column
        const stride = 5 * Math.ceil(42 / (5 * column))
        if (i && i !== days.length - 1 && (i % stride || x < 65 || right - left - x < 65)) return null
        return <span key={d.date} style={{ left: left + Math.min(Math.max(19, x), right - left - 19) }}>{date(d)}</span>
      })}
    </div>
  </>
}

function Intraday({ day, row, step, volume }: { day: PriceDay; row: PriceRow; step: number; volume: number }) {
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
    <div className="profile-readout" aria-live="polite">
      {volume ? <>{hover === undefined && selected === undefined && '最多在 '}{slotLabel(active)} · <b>{lots(slots[active]!)}</b> · 占当日该档 {pct(slots[active]!, volume)}</>
        : dayStatus[day.state] || '当日该档无成交'}
    </div>
  </>
}
