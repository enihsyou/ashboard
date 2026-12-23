import { hundredMillion, speechLimit, volumeDefaults, volumeLifetime, volumeTolerance } from './alert-constants.ts'
import type { EtfRule, Rule } from './alert-book'
import type { Notice } from './alert-notice'
import { stockSuggestions, type WatchStock } from './stock-catalog.ts'
import type { EtfSeries } from './contract'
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

export function etfCatalog(catalog?: WatchStock[] | null) {
  const funds = new Map(catalog?.map(row => [row.symbol, row]))
  for (const [symbol, { name }] of Object.entries(presets)) {
    if (!funds.has(symbol)) funds.set(symbol, { symbol, name, kind: 'etf' })
  }
  return [...funds.values()]
}

export function etfSuggestions(rows: WatchStock[], configured: EtfRule[], query: string) {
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

export function signal(rule: EtfRule, data: EtfSeries) {
  const windows: Window[] = []
  const episodes: Episode[] = []
  let active: Episode | undefined
  const { minutes } = rule
  if (!data.means.length) return { windows, episodes }
  let amount = 0, mean = 0, length = 0
  for (const [i, bar] of data.points.entries()) {
    const { index } = bar
    if (data.points[i - 1]?.index !== index - 1) {
      amount = mean = length = 0
      active = undefined
    }
    amount += bar.amount
    mean += data.means[index]!
    if (length < minutes) length++
    else {
      amount -= data.points[i - minutes]!.amount
      mean -= data.means[index - minutes]!
    }
    const threshold = rule.multiplier * mean
    let minimum = bar.amount
    for (let j = i + 1 - length; j < i; j++) minimum = Math.min(minimum, data.points[j]!.amount)
    const point = { minutes: length, time: etfTime(index), index, amount, minimum, threshold, ratio: mean > 0 ? amount / mean : null,
      hit: minimum > rule.threshold * hundredMillion && amount >= threshold - volumeTolerance }
    windows.push(point)
    if (!point.hit) active = undefined
    else if (active) active.end = point
    else {
      active = { start: point, end: point }
      episodes.push(active)
    }
  }
  return { windows, episodes }
}

export function overlay(rules: EtfRule[], data: EtfData) {
  const hits = new Map<string, EtfHit[]>()
  for (const rule of rules) {
    const day = data[rule.target.symbol]
    if (!day) continue
    const { episodes, windows } = signal(rule, day)
    if (!episodes.length) continue
    const byIndex = new Map(windows.filter(point => point.hit).map(point => [point.index, point]))
    for (const episode of episodes) {
      for (let i = episode.start.index; i <= episode.end.index; i++) {
        const point = byIndex.get(i)!
        const list = hits.get(point.time) ?? []
        list.push({ point, episode, rule, data: day })
        hits.set(point.time, list)
      }
    }
  }
  const bands: EtfBand[] = []
  const { morningMinutes, duration } = tradingSessions.mainland
  for (let i = 0; i < duration && hits.size; i++) {
    const count = hits.get(etfTime(i))?.length
    if (!count) continue
    const last = bands.at(-1)
    // Minute-end labels are centred in their inspection cells.
    const start = i + .5
    const end = Math.min(i < morningMinutes ? morningMinutes : duration, i + 1.5)
    if (last && last.end === start && last.count === count && i !== morningMinutes) last.end = end
    else bands.push({ start, end, count })
  }
  return { hits, bands }
}

export type EtfOverlay = ReturnType<typeof overlay>

export function etfNotice(rule: EtfRule, point: Window, prefix = ''): Notice {
  return {
    name: rule.target.name, security: rule.target, direction: 'neutral',
    event: '近' + point.minutes + '分钟成交' + (point.amount / hundredMillion).toFixed(2) + '亿元，' + ratioLabel(point),
    speech: prefix + ([...rule.target.name].length <= speechLimit - '，明显放量'.length - prefix.length ? rule.target.name : rule.target.symbol.slice(2)) + '，明显放量',
  }
}

export class EtfAnnouncements {
  private seen = new Map<string, number>()

  update(rules: EtfRule[], data: EtfData, date: string, now: number, events = overlay(rules, data)): Notice[] {
    const notices: Notice[] = []
    const next = new Map<string, number>()
    for (const rule of rules) {
      const day = data[rule.target.symbol]
      const bar = day?.points.at(-1)
      if (!day?.means.length) continue
      const key = [date, rule.target.symbol, rule.minutes, rule.threshold, rule.multiplier].join('/')
      const last = this.seen.get(key)
      next.set(key, Math.max(last ?? -1, bar?.index ?? -1))
      // Initial, revised and gap-filled snapshots only establish the baseline.
      if (!bar || last !== bar.index - 1) continue
      const hit = events.hits.get(etfTime(bar.index))?.find(hit => hit.rule === rule)
      if (!hit || hit.episode.start.index !== bar.index) continue
      const { episode } = hit
      const age = now - Date.parse(date + 'T' + episode.end.time + ':00+08:00')
      if (age < 0 || age >= volumeLifetime) continue
      notices.push({
        ...etfNotice(rule, episode.start),
        episode: date + rule.target.symbol + episode.start.time,
      })
    }
    this.seen = next
    return notices
  }
}
