import { readFileSync } from 'node:fs'
import { act, figure, h, source } from './figure.mjs'

const [theme = 'dark', input] = process.argv.slice(2)
const image = await figure({ theme, width: 320, height: 145 })
const { TurnoverChart } = await source('charts/CapitalCharts.tsx')
const { barTime, tradingSessions } = await source('charts/geometry.ts')
const { forecastTurnover } = await source('market/turnover.ts')

function example() {
  const { duration } = tradingSessions.mainland
  return Array.from({ length: duration }, (_, i) => {
    const minute = i + 1
    const previous = 1e10 * (minute + 12 * Math.log1p(minute))
    const today = minute <= 90 ? previous * (1.02 + 0.035 * Math.sin(i / 11) + 0.01 * Math.sin(i / 3)) : null
    return [barTime(minute), today, previous]
  })
}

const rows = input ? JSON.parse(readFileSync(input, 'utf8')) : example()
const points = rows.map(([time, today, previous]) => ({ time, today, previous }))
const latest = points.findLast(point => point.today != null)
const forecast = forecastTurnover('open', latest, new Map(points.map(point => [point.time, point])))
if (!latest || !points.some(point => point.today != null && point.previous > 0)) throw new Error('需要可比较的当日和上日成交额')
const stamp = `${latest.time}${input ? '' : ' · 模拟数据'}`
await image.render(h(TurnoverChart, { points, projection: forecast?.value }))
await image.capture(`累计成交额 · 增减幅 · ${stamp}`)
await act(async () => document.querySelector('.charts-plot').dispatchEvent(new window.MouseEvent('dblclick', { bubbles: true })))
if (forecast && !document.querySelector('[data-line="forecast"]')) throw new Error('预计走势未绘制')
await image.capture(`累计成交额 · 金额 · ${stamp}`)
await image.save(`.cache/ashboard-figure/turnover-${theme}.png`)
