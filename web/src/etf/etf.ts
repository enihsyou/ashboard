import { formatNoticeAmount, hundredMillion, tenThousand } from '../market/amount.ts'
import { speechLimit } from '../alerts/alert-constants.ts'
import type { Notice } from '../alerts/alert-notice'
import type { SecurityRef, EtfActivity, EtfSurge, EtfHit as Hit } from '../contract'
import { barTime, mainlandSession } from '../market/trading-time.ts'

type Window = Hit & { time: string }
type Episode = { start: Window; end: Window }
export type EtfHit = { episode: Episode; point: Window; target: SecurityRef; date: string; latest: number }
type EtfBand = { start: number; end: number; count: number }
/** 将从 0 开始的 ETF 分钟下标转为该分钟结束时刻，首个点为 09:31。 */
export const etfTime = (index: number) => barTime(index + 1)

export function formatEtfLots(lots: number) {
  if (lots < tenThousand) return lots.toFixed(0) + ' 手'
  const inYi = lots >= hundredMillion
  const value = lots / (inYi ? hundredMillion : tenThousand)
  return Number(value.toFixed(value >= 100 ? 0 : value >= 10 ? 1 : 2)) + (inYi ? ' 亿手' : ' 万手')
}

export function ratioLabel(point: Window) {
  return point.ratio === null ? '同期均额为零' : '同期 ' + point.ratio.toFixed(1) + ' 倍'
}

function appendBand(bands: EtfBand[], index: number, count: number) {
  const { morningMinutes, duration } = mainlandSession
  const last = bands.at(-1)
  // Minute-end labels are centred in their inspection cells.
  const start = index + 0.5
  const end = Math.min(index < morningMinutes ? morningMinutes : duration, index + 1.5)
  if (last && last.end === start && last.count === count && index !== morningMinutes) last.end = end
  else bands.push({ start, end, count })
}

/** 按分钟索引合并连续命中。 */
export function etfOverlay(date: string, rows: EtfActivity[], surges: EtfSurge[] = []) {
  const hits = new Map<string, EtfHit[]>()
  for (const { target, latest, hits: minutes } of rows) {
    let episode: Episode | undefined
    for (const minute of minutes) {
      const time = etfTime(minute.index)
      const point = { ...minute, time }
      if (!episode || episode.end.index + 1 !== point.index) episode = { start: point, end: point }
      else episode.end = point
      const list = hits.get(time) ?? []
      list.push({ target, date, latest, point, episode })
      hits.set(time, list)
    }
  }
  const bands: EtfBand[] = []
  for (let i = 0; i < mainlandSession.duration && hits.size; i++) {
    const count = hits.get(etfTime(i))?.length
    if (count) appendBand(bands, i, count)
  }
  return { date, rows, hits, bands, surges }
}

export type EtfOverlay = ReturnType<typeof etfOverlay>

export function etfNotice(target: SecurityRef, point: Window): Notice {
  return {
    priority: 0,
    name: target.name,
    security: target,
    direction: 'neutral',
    event: `近${point.minutes}分钟成交${formatNoticeAmount(point.amount, 'full')}，${ratioLabel(point)}`,
    speech: ([...target.name].length <= speechLimit - '，明显放量'.length ? target.name : target.symbol.slice(2)) + '，明显放量',
  }
}

export function surgeNotice(date: string, surge: EtfSurge): Notice {
  const { benchmarks, starts, index } = surge
  const count = Object.keys(starts).length
  const name = benchmarks.length === 1 ? benchmarks[0]! : '宽基ETF'
  const event = count + '只ETF同步放量'
  const generic = count + '只宽基ETF同步放量'
  let summary = generic
  if (benchmarks.length === 1) summary = name + '，' + event
  if (benchmarks.length > 1) summary = benchmarks.length + '个指数，' + generic
  const speech = summary + '！'
  return {
    name,
    event: benchmarks.length > 1 ? event + '，涉及' + benchmarks.join('、') : event,
    direction: 'neutral',
    priority: 0,
    episode: date + ':sync:' + index,
    speech: [...speech].length <= speechLimit ? speech : generic + '！',
    mergedEpisodes: Object.entries(starts).map(([symbol, at]) => date + symbol + etfTime(at)),
  }
}
