import type { EtfRule, Notice, Rule } from './alert-engine'
import { stockSuggestions, type WatchStock } from './stock-catalog.ts'
import type { EtfDay } from './contract'
import { beijingTime } from './charts/geometry.ts'

export const presets: Record<string, Pick<EtfRule, 'name' | 'minutes' | 'multiplier' | 'threshold'>> = {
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
  const { minutes, multiplier, threshold } = presets[symbol] ?? { minutes: 3, multiplier: 5, threshold: 1 }
  return { id: 'etf-' + symbol, kind: 'etf', symbol, name, minutes, multiplier, threshold }
}

export function etfCatalog(catalog?: Record<string, string> | null) {
  return Object.entries({ ...catalog, ...presets }).map(([symbol, item]) =>
    ({ symbol, name: typeof item === 'string' ? item : item.name }))
}

export function etfSuggestions(rows: WatchStock[], configured: EtfRule[], query: string) {
  const term = query.trim().toLowerCase()
  const existing = configured.find(rule => rule.symbol === term || rule.symbol.slice(2) === term)
  return { existing, choices: existing ? [existing] : stockSuggestions(rows, configured, term) }
}

export function addPresets(rules: Rule[]) {
  const missing = Object.entries(presets).filter(([symbol]) =>
    !rules.some(rule => rule.kind === 'etf' && rule.symbol === symbol))
  return [...rules, ...missing.map(([symbol, { name }]) => etfRule(symbol, name))]
}

export type EtfData = Record<string, EtfDay>

export function etfUrl(date: string, codes: string[], base: EtfData) {
  const cursors = codes.map(code => base[code]?.cursor)
  return '/api/etfs/' + date + '?symbols=' + codes.join(',') +
    (cursors.some(Boolean) ? '&cursors=' + cursors.join(',') : '')
}

export function mergeEtfs(base: EtfData, batch: EtfData): EtfData {
  for (const [code, day] of Object.entries(batch)) {
    const offset = day.replace_from
    if (offset == null) continue
    const previous = base[code]
    if (!previous?.cursor || offset !== Math.max(0, previous.points.length - 1)) throw new Error('Missing ETF baseline')
    batch[code] = { ...day, replace_from: null, means: previous.means,
      points: previous.points.slice(0, offset).concat(day.points) }
  }
  return batch
}

type Window = { minutes: number; time: string; index: number; amount: number; minimum: number; threshold: number; ratio: number | null; hit: boolean }
type Episode = { start: Window; end: Window }
export type EtfHit = { episode: Episode; point: Window; rule: EtfRule; data: EtfDay }
export type EtfBand = { start: number; end: number; count: number }
export const etfTime = (index: number) => beijingTime(index + (index < 120 ? 571 : 661))

export function formatEtfLots(lots: number) {
  if (lots < 1e4) return lots.toFixed(0) + ' 手'
  const inYi = lots >= 1e8
  const value = lots / (inYi ? 1e8 : 1e4)
  return Number(value.toFixed(value >= 100 ? 0 : value >= 10 ? 1 : 2)) + (inYi ? ' 亿手' : ' 万手')
}

export function ratioLabel(point: Window) {
  return point.ratio === null ? '同期均额为零' : '同期 ' + point.ratio.toFixed(1) + ' 倍'
}

export function signal(rule: EtfRule, data: EtfDay) {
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
      hit: minimum > rule.threshold * 1e8 && amount >= threshold - 1e-4 }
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
    const day = data[rule.symbol]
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
  for (let i = 0; i < 240 && hits.size; i++) {
    const count = hits.get(etfTime(i))?.length
    if (!count) continue
    const last = bands.at(-1)
    // Minute-end labels are centred in their inspection cells.
    const start = i + .5
    const end = Math.min(i < 120 ? 120 : 240, i + 1.5)
    if (last && last.end === start && last.count === count && i !== 120) last.end = end
    else bands.push({ start, end, count })
  }
  return { hits, bands }
}

export type EtfOverlay = ReturnType<typeof overlay>

export function etfNotice(rule: EtfRule, point: Window, prefix = ''): Notice {
  return {
    name: rule.name, direction: 'neutral',
    event: '近' + point.minutes + '分钟成交' + (point.amount / 1e8).toFixed(2) + '亿元，' + ratioLabel(point),
    speech: prefix + ([...rule.name].length <= 15 - prefix.length ? rule.name : rule.symbol.slice(2)) + '，明显放量',
  }
}

export class EtfAnnouncements {
  private seen = new Map<string, number>()

  update(rules: EtfRule[], data: EtfData, date: string, now: number, events = overlay(rules, data)): Notice[] {
    const notices: Notice[] = []
    const next = new Map<string, number>()
    for (const rule of rules) {
      const day = data[rule.symbol]
      const bar = day?.points.at(-1)
      if (!day?.means.length) continue
      const key = [date, rule.symbol, rule.minutes, rule.threshold, rule.multiplier].join('/')
      const last = this.seen.get(key)
      next.set(key, Math.max(last ?? -1, bar?.index ?? -1))
      // Initial, revised and gap-filled snapshots only establish the baseline.
      if (!bar || last !== bar.index - 1) continue
      const hit = events.hits.get(etfTime(bar.index))?.find(hit => hit.rule === rule)
      if (!hit || hit.episode.start.index !== bar.index) continue
      const { episode } = hit
      const age = now - Date.parse(date + 'T' + episode.end.time + ':00+08:00')
      if (age < 0 || age >= 60_000) continue
      notices.push({
        ...etfNotice(rule, episode.start),
        episode: date + rule.symbol + episode.start.time,
      })
    }
    this.seen = next
    return notices
  }
}
