import { candleBounds, type Bar, type ReportMark } from './report-links'
import { price, range } from './price'
import { useMemo, useState } from 'react'
import { linearScale, relaxPositions } from '../charts/kernel'
import { formatPrice } from '../presentation'
import { profileHistory, type Day } from './profile'
import type { AnalysisLevel as Level } from '../contract'
import type { StepChoice } from '../charts/ProfileStep'
import { useProfileViews } from '../charts/useProfileViews'
import { ProfilePlot } from '../charts/ProfilePlot'

const wan = (lots: number) => (lots / 10000).toFixed(2)
const percent = (value: number) => value * 100 + '%'
const shortDate = (day: Bar) => day.date.slice(5).replace('-', '/')

type ChartProps = {
  days: Bar[]
  focus?: Level
  levels: Level[]
  select: (level?: Level) => void
}

function Dates({ days }: { days: Bar[] }) {
  return (
    <div className='ad-dates'>
      {days.map((day, i) => (
        <span key={day.date}>{i === 0 || (days.length - 1 - i) % 5 === 0 ? shortDate(day) : ''}</span>
      ))}
    </div>
  )
}

// 最矮的日 K 图高 258px，价签上下间隔至少一行。
const labelGap = 0.075

export function Candles({ days, focus, levels, select, mark }: ChartProps & { mark?: ReportMark }) {
  const [selected, pick] = useState(days.length - 1)
  const [hover, preview] = useState<number>()
  const linked = mark?.kind === 'day' ? days.find(d => d.date === mark.date) : undefined
  const day = linked ?? days[hover ?? selected]!
  const maxVolume = Math.max(1, ...days.map(d => d.vol))
  const { high, low } = candleBounds(days)
  const y = linearScale(high, low, 0, 1)
  const band = mark?.kind === 'price' ? mark : undefined
  const ticks = band ? [...new Set([band.high, band.low])] : []
  const labels = relaxPositions(ticks.map(y), 0, 1, labelGap)
  const grid = Array.from({ length: 5 }, (_, i) => Math.round(low + (i * (high - low)) / 4))

  return (
    <div className='ad-candles'>
      <div
        className='ad-readout'
        style={{ '--price-width': price(high).length + 'ch', '--volume-width': wan(maxVolume).length + 'ch' } as React.CSSProperties}
      >
        <b>{shortDate(day)}</b>
        <span>开 {formatPrice(day.open)}</span>
        <span>高 {formatPrice(day.high)}</span>
        <span>低 {formatPrice(day.low)}</span>
        <span>收 {formatPrice(day.close)}</span>
        <span>{wan(day.vol)} 万手</span>
      </div>
      <div className='ad-plot' onPointerLeave={() => preview(undefined)}>
        {grid.map(tick => (
          <div className='ad-grid' key={tick} style={{ top: percent(y(tick)) }}>
            {labels.every(pos => Math.abs(pos - y(tick)) >= labelGap) && <span>{price(tick)}</span>}
          </div>
        ))}
        {levels
          .filter(level => level.high >= low && level.low <= high)
          .map(level => (
            <div
              key={level.id}
              data-kind={level.kind}
              className='ad-band'
              data-active={level === focus}
              style={{
                top: percent(y(Math.min(high, level.high + 0.5))),
                height: percent((Math.min(high, level.high + 0.5) - Math.max(low, level.low - 0.5)) / (high - low)),
              }}
            >
              <button
                onClick={() => select(level === focus ? undefined : level)}
                aria-pressed={level === focus}
                aria-label={level.kind + ' ' + range(level) + ' 元'}
              >
                {level.kind}
              </button>
            </div>
          ))}
        {band && <div className='ad-guide' style={{ top: percent(y(band.high)), height: percent(y(band.low) - y(band.high)) }} />}
        {ticks.map((tick, i) => (
          <span key={tick} className='ad-price' style={{ top: percent(labels[i]!) }}>
            {price(tick)}
          </span>
        ))}
        <div className='ad-bars'>
          {days.map((d, i) => {
            const top = Math.max(d.open, d.close)
            return (
              <button
                key={d.date}
                className={d.close >= d.open ? 'positive' : 'negative'}
                aria-label={d.date + ' 收盘 ' + formatPrice(d.close) + ' 元'}
                aria-pressed={selected === i}
                data-active={day === d}
                data-linked={linked === d}
                onPointerEnter={event => {
                  if (event.pointerType === 'mouse') preview(i)
                }}
                onFocus={() => pick(i)}
                onClick={() => pick(i)}
              >
                <i style={{ top: percent(y(d.high * 100)), bottom: percent(1 - y(d.low * 100)) }} />
                <i style={{ top: percent(y(top * 100)), height: percent((Math.abs(d.open - d.close) * 100) / (high - low)) }} />
                <i style={{ height: (42 * d.vol) / maxVolume }} />
              </button>
            )
          })}
        </div>
        <div className='ad-volume'>
          {Math.round(maxVolume / 10000)}
          <br />
          万手
        </div>
        <Dates days={days} />
      </div>
    </div>
  )
}

export function Profile({ days, levels, focus, select, stepChoice }: Omit<ChartProps, 'days'> & { days: Day[]; stepChoice: StepChoice }) {
  const views = useProfileViews(false)
  const history = useMemo(() => profileHistory(days), [days])
  return (
    <div className='price-profile'>
      <ProfilePlot
        views={views}
        history={history}
        stepChoice={stepChoice}
        levels={levels}
        focus={focus}
        onPick={value => select(levels.find(level => level.low <= value && value <= level.high))}
      />
    </div>
  )
}
