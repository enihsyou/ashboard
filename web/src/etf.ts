import { hundredMillion, speechLimit, volumeDefaults, volumeTolerance } from './alert-constants.ts'
import type { EtfRule, Rule } from './alert-book'
import type { Notice } from './alert-notice'
import { stockSuggestions } from './stock-catalog.ts'
import type { SecurityRef, EtfSeries } from './contract'
import { barTime, tradingSessions } from './charts/geometry.ts'

const presets: Record<string, { name: string } & typeof volumeDefaults> = {
  sh510300: { name: '沪深300ETF华泰柏瑞', minutes: 3, multiplier: 5, threshold: 1.5 },
  sh510310: { name: '沪深300ETF易方达', minutes: 4, multiplier: 5, threshold: 0.8 },
  sh510330: { name: '沪深300ETF华夏', minutes: 4, multiplier: 5, threshold: 0.5 },
  sz159919: { name: '沪深300ETF嘉实', minutes: 4, multiplier: 5, threshold: 0.5 },
  sh588000: { name: '科创50ETF华夏', minutes: 3, multiplier: 5, threshold: 1.5 },
  sh588080: { name: '科创50ETF易方达', minutes: 4, multiplier: 5, threshold: 1 },
  sz159915: { name: '创业板ETF易方达', minutes: 4, multiplier: 6, threshold: 1 },
  sh510500: { name: '中证500ETF南方', minutes: 4, multiplier: 5, threshold: 1 },
  sh512100: { name: '中证1000ETF南方', minutes: 4, multiplier: 5, threshold: 1 },
  sh510050: { name: '上证50ETF华夏', minutes: 3, multiplier: 5, threshold: 0.5 },
  sh563360: { name: 'A500ETF华泰柏瑞', minutes: 3, multiplier: 5, threshold: 0.5 },
}

export function etfRule(symbol: string, name: string): EtfRule {
  const { minutes, multiplier, threshold } = presets[symbol] ?? volumeDefaults
  return { id: 'etf-' + symbol, kind: 'etf', target: { symbol, name, kind: 'etf' }, minutes, multiplier, threshold }
}

export function etfCatalog(catalog?: SecurityRef[] | null) {
  const funds = new Map(catalog?.map(row => [row.symbol, row]))
  for (const [symbol, { name }] of Object.entries(presets)) {
    if (!funds.has(symbol)) funds.set(symbol, { symbol, name, kind: 'etf' })
  }
  return [...funds.values()]
}

export function etfSuggestions(rows: SecurityRef[], configured: EtfRule[], query: string) {
  const term = query.trim().toLowerCase()
  const existing = configured.find(rule => rule.target.symbol === term || rule.target.symbol.slice(2) === term)
  return { existing, choices: existing ? [existing.target] : stockSuggestions(rows, configured.map(rule => rule.target), term) }
}

export function addPresets(rules: Rule[]) {
  const missing = Object.entries(presets).filter(([symbol]) =>
    !rules.some(rule => rule.kind === 'etf' && rule.target.symbol === symbol))
  return [...rules, ...missing.map(([symbol, { name }]) => etfRule(symbol, name))]
}

export type EtfData = Record<string, EtfSeries>

type Window = { minutes: number; time: string; index: number; amount: number; minimum: number; threshold: number; ratio: number | null; hit: boolean }
type Episode = { start: Window; end: Window }
export type EtfHit = { episode: Episode; point: Window; rule: EtfRule; data: EtfSeries }
type EtfBand = { start: number; end: number; count: number }
export const etfTime = (index: number) => barTime(index + 1)

export function formatEtfLots(lots: number) {
  if (lots < 1e4) return lots.toFixed(0) + ' 手'
  const inYi = lots >= hundredMillion
  const value = lots / (inYi ? hundredMillion : 1e4)
  return Number(value.toFixed(value >= 100 ? 0 : value >= 10 ? 1 : 2)) + (inYi ? ' 亿手' : ' 万手')
}

export function ratioLabel(point: Window) {
  return point.ratio === null ? '同期均额为零' : '同期 ' + point.ratio.toFixed(1) + ' 倍'
}

function appendBand(bands: EtfBand[], index: number, count: number) {
  const { morningMinutes, duration } = tradingSessions.mainland
  const last = bands.at(-1)
  // Minute-end labels are centred in their inspection cells.
  const start = index + .5
  const end = Math.min(index < morningMinutes ? morningMinutes : duration, index + 1.5)
  if (last && last.end === start && last.count === count && index !== morningMinutes) last.end = end
  else bands.push({ start, end, count })
}

export function analyzeEtf(rule: EtfRule, data: EtfSeries) {
  const windows: Window[] = []
  const episodes: Episode[] = []
  const hits: EtfHit[] = []
  const bands: EtfBand[] = []
  const result = { rule, data, windows, episodes, hits, bands }
  if (!data.means.length) return result

  const { minutes } = rule
  const floor = rule.threshold * hundredMillion
  const minima: number[] = []
  let head = 0, amount = 0, mean = 0, length = 0
  let active: Episode | undefined
  for (const [i, bar] of data.points.entries()) {
    const { index, amount: turnover } = bar
    if (data.points[i - 1]?.index !== index - 1) {
      amount = mean = length = head = minima.length = 0
      active = undefined
    }
    amount += turnover
    mean += data.means[index]!
    if (length < minutes) length++
    else {
      amount -= data.points[i - minutes]!.amount
      mean -= data.means[index - minutes]!
      if (minima[head] === i - minutes) head++
    }
    // Increasing deque of bar positions, so each minute enters and leaves at most once.
    while (minima.length > head && data.points[minima.at(-1)!]!.amount >= turnover) minima.pop()
    minima.push(i)
    const minimum = data.points[minima[head]!]!.amount
    const threshold = rule.multiplier * mean
    const point = { minutes: length, time: etfTime(index), index, amount, minimum, threshold,
      ratio: mean > 0 ? amount / mean : null, hit: minimum > floor && amount >= threshold - volumeTolerance }
    windows.push(point)
    if (!point.hit) {
      active = undefined
      continue
    }
    if (active) active.end = point
    else {
      active = { start: point, end: point }
      episodes.push(active)
    }
    hits.push({ point, episode: active, rule, data })
    appendBand(bands, index, 1)
  }
  return result
}

type Analysis = ReturnType<typeof analyzeEtf>

export function etfOverlay(analyses: Iterable<Analysis>, until?: string) {
  const hits = new Map<string, EtfHit[]>()
  for (const analysis of analyses) {
    if (!analysis.hits.length) continue
    const { windows, data } = analysis
    // Clip both the detail plot and the current episode without recomputing any windows.
    let length = windows.length
    if (until) {
      let start = 0
      while (start < length) {
        const middle = Math.floor((start + length) / 2)
        if (windows[middle]!.time <= until) start = middle + 1
        else length = middle
      }
    }
    if (!length) continue
    const visible = length === windows.length ? data : { ...data, points: data.points.slice(0, length) }
    const end = windows[length - 1]!
    for (const hit of analysis.hits) {
      if (hit.point.index > end.index) break
      const list = hits.get(hit.point.time) ?? []
      const episode = hit.episode.end.index > end.index ? { start: hit.episode.start, end } : hit.episode
      list.push(visible === data ? hit : { ...hit, episode, data: visible })
      hits.set(hit.point.time, list)
    }
  }
  const bands: EtfBand[] = []
  for (let i = 0; i < tradingSessions.mainland.duration && hits.size; i++) {
    const count = hits.get(etfTime(i))?.length
    if (count) appendBand(bands, i, count)
  }
  return { hits, bands }
}

export type EtfOverlay = ReturnType<typeof etfOverlay>

export function analyzeEtfs(rules: EtfRule[], data: EtfData) {
  const bySymbol = new Map<string, Analysis>()
  for (const rule of rules) {
    const { symbol } = rule.target
    const day = data[symbol]
    if (day) bySymbol.set(symbol, analyzeEtf(rule, day))
  }
  return { rules, data, bySymbol, ...etfOverlay(bySymbol.values()) }
}

export type EtfAnalysis = ReturnType<typeof analyzeEtfs>

export function etfNotice(rule: EtfRule, point: Window, prefix = ''): Notice {
  return {
    priority: 0, name: rule.target.name, security: rule.target, direction: 'neutral',
    event: '近' + point.minutes + '分钟成交' + (point.amount / hundredMillion).toFixed(2) + '亿元，' + ratioLabel(point),
    speech: prefix + ([...rule.target.name].length <= speechLimit - '，明显放量'.length - prefix.length ? rule.target.name : rule.target.symbol.slice(2)) + '，明显放量',
  }
}
