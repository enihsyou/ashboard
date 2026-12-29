import { useState } from 'react'
import { profileHistory, snapshot } from '../analysis-demo/sample'
import { concentration, heatScale, volumeParts } from './profile-analysis'
import { compact, pct, price } from './profile-labels'

// Keep the comparison tied to the same 20 sessions even if a newer demo report is added.
const history = profileHistory(snapshot('2026-12-25'))
const rows = history.rows.filter(row => row.low >= 418 && row.low <= 423)
const heat = heatScale(rows)

export function ProfileExample() {
  const [active, select] = useState(421)
  const selected = rows.find(row => row.low === active)!
  const peak = history.peak.low
  return (
    <figure className='profile-example'>
      <figcaption>中国联通 · 2026/11/30 – 12/25 · 节选 6 档</figcaption>
      <div className='example-row'>
        <span>元</span>
        <span className='example-dates'>
          <span>11/30</span>
          <span>12/25</span>
        </span>
        <span className='example-colors'>
          <i />
          此前
          <i />近 5 日
        </span>
        <span>近 5 日占比</span>
      </div>
      {rows.map(row => (
        <button key={row.low} className='example-row' aria-pressed={active === row.low} onClick={() => select(row.low)}>
          <b>{price(row.low)}</b>
          <span className='example-grid'>
            {row.volumes.map((v, i) => (
              <i key={i} style={{ opacity: heat(v) }} />
            ))}
          </span>
          <span className='example-volume' data-peak={row.low === peak}>
            {volumeParts(row).map((lots, i) => (
              <i key={i} style={{ width: pct(lots, history.peak.total) }} />
            ))}
          </span>
          <b>{pct(row.recent, row.total)}</b>
        </button>
      ))}
      <output>
        <strong>{price(active)} 元</strong>　{selected.active} 天有成交，累计 {compact(selected.total)}。<br />
        近 5 日占比 <strong>{pct(selected.recent, selected.total)}</strong> ÷ 全股 {pct(history.recent, history.total)} ≈
        <strong className='example-multiple'> {concentration(selected, history)!.toFixed(2)}×</strong>
      </output>
      <p>点 4.20 看累计峰值，再点 4.21 看橙色占比。倍数越高，这档成交越集中在最近 5 日。它不代表成交量增长了这么多倍。</p>
    </figure>
  )
}
