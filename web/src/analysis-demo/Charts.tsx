import { price, range } from './price'
import { useState } from 'react'
import { linearScale } from '../charts/kernel'
import { formatPrice } from '../presentation'
import { distribution, type Day, type Level } from './sample'

const wan = (lots: number) => (lots / 10000).toFixed(2)
const percent = (value: number) => value * 100 + '%'
const shortDate = (day: Day) => day.date.slice(5).replace('-', '/')

type ChartProps = {
  days: Day[]
  focus?: Level
  levels: Level[]
  select: (level?: Level) => void
}

function Dates({ days }: { days: Day[] }) {
  return <div className="ad-dates">{days.map((day, i) =>
    <span key={day.date}>{i === 0 || (days.length - 1 - i) % 5 === 0 ? shortDate(day) : ''}</span>)}</div>
}

export function Candles({ days, focus, levels, select }: ChartProps) {
  const [selected, pick] = useState(days.length - 1)
  const [hover, preview] = useState<number>()
  const day = days[hover ?? selected]!
  const maxVolume = Math.max(...days.map(d => d.vol))
  const high = Math.round(Math.max(...days.map(d => d.high)) * 100) + 2
  const low = Math.round(Math.min(...days.map(d => d.low)) * 100) - 2
  const y = linearScale(high, low, 0, 1)
  const grid = Array.from({ length: 5 }, (_, i) => Math.round(low + i * (high - low) / 4))

  return <div className="ad-candles">
    <div className="ad-readout"><b>{shortDate(day)}</b>
      <span>开 {formatPrice(day.open)}</span><span>高 {formatPrice(day.high)}</span>
      <span>低 {formatPrice(day.low)}</span><span>收 {formatPrice(day.close)}</span>
      <span>{wan(day.vol)} 万手</span>
    </div>
    <div className="ad-plot" onPointerLeave={() => preview(undefined)}>
      {grid.map(tick => <div className="ad-grid" key={tick} style={{ top: percent(y(tick)) }}><span>{price(tick)}</span></div>)}
      {levels.map(level => <div key={level.kind} data-kind={level.kind} className="ad-band"
        data-active={level === focus} style={{ top: percent(y(level.high + .5)), height: percent((level.high - level.low + 1) / (high - low)) }}>
        <button onClick={() => select(level)} aria-pressed={level === focus}>{level.kind} {range(level)}</button>
      </div>)}
      <div className="ad-bars">
        {days.map((d, i) => {
          const top = Math.max(d.open, d.close)
          return <button key={d.date} className={d.close >= d.open ? 'positive' : 'negative'}
            aria-label={d.date + ' 收盘 ' + formatPrice(d.close) + ' 元'} aria-pressed={(hover ?? selected) === i}
            onPointerEnter={event => { if (event.pointerType === 'mouse') preview(i) }}
            onFocus={() => pick(i)} onClick={() => pick(i)}>
            <i style={{ top: percent(y(d.high * 100)), bottom: percent(1 - y(d.low * 100)) }} />
            <i style={{ top: percent(y(top * 100)), height: percent(Math.abs(d.open - d.close) * 100 / (high - low)) }} />
            <i style={{ height: 42 * d.vol / maxVolume }} />
          </button>
        })}
      </div>
      <div className="ad-volume">{Math.round(maxVolume / 10000)}<br />万手</div>
      <Dates days={days} />
    </div>
  </div>
}

export function Profile({ days, levels, focus, select }: ChartProps) {
  const rows = distribution(days)
  const max = Math.max(...rows.flatMap(r => r.values))
  const peak = Math.max(...rows.map(r => r.total))
  const [picked, pick] = useState<{ price: number; index: number }>()
  const target = rows.filter(r => !focus || (r.price >= focus.low && r.price <= focus.high))
  const row = rows.find(r => r.price === picked?.price) ?? target.reduce((a, b) => a.total > b.total ? a : b)
  const index = picked?.index ?? row.best
  return <div className="ad-profile">
    <div className="ad-readout">
      <b>{price(row.price)} 元</b><span>{wan(row.total)} 万手</span>
      <span>成交 {row.values.filter(Boolean).length} 天</span>
      <span>近 5 日占 {row.total ? (100 * row.recent / row.total).toFixed(1) + '%' : '—'}</span>
    </div>
    <div className="ad-legend"><span>元</span><span>每日成交</span><span><i />此前　<i />近 5 日</span></div>
    {rows.map(r => {
      const level = levels.find(l => l.low <= r.price && r.price <= l.high)
      const middle = level && r.price === Math.floor((level.low + level.high) / 2)
      return <button key={r.price} className="ad-heat" data-kind={level?.kind} data-focus={!!focus && level === focus} aria-pressed={row === r}
        aria-label={price(r.price) + ' 元 ' + wan(r.total) + ' 万手 ' + (level?.kind ?? '')}
        onClick={event => {
          const cell = (event.target as HTMLElement).dataset.index
          select(level)
          pick({ price: r.price, index: cell === undefined ? r.best : Number(cell) })
        }}>
        <span>{r.price % 5 === 0 || row === r || middle ? price(r.price) : ''}</span>
        <span>{r.values.map((v, i) => <i key={i} data-index={i} data-chosen={row === r && index === i}
          title={shortDate(days[i]!) + ' · ' + price(r.price) + ' 元 · ' + wan(v) + ' 万手'}
          style={{ opacity: row === r && index === i ? 1 : v ? .14 + .86 * Math.sqrt(v / max) : 0,
            background: v ? undefined : 'transparent' }} />)}</span>
        <span><i style={{ width: percent((r.total - r.recent) / peak) }} /><i style={{ width: percent(r.recent / peak) }} /></span>
        <span>{middle ? level.kind : ''}</span>
      </button>
    })}
    <Dates days={days} />
    <div className="ad-readout"><b>{shortDate(days[index]!)} · {price(row.price)} 元</b>
      <span>{wan(row.values[index]!)} 万手</span><span>点色块查看当日成交</span></div>
  </div>
}
