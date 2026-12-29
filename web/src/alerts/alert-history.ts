import { quietReasons } from './announcement-policy.ts'
import type { AudioStatus } from './audio-player'
import type { Notice } from './alert-notice'
import { isSecurity } from './target-catalog.ts'
import type { SecurityRef } from '../contract'
import { DatedLog, historyDays, isObject } from '../storage.ts'
import { dayMs, shanghaiOffset } from './alert-constants.ts'

export const playbackLabels = {
  merged: quietReasons.merged, started: '已播报', duplicate: '同标的已排队', cancelled: '手动取消', replaced: '新异动替换',
  stopped: '语音已关闭', disposed: '页面已关闭', blocked: '浏览器拦截', request: '语音请求失败',
  service: '语音服务异常', empty: '音频为空', playback: '音频播放失败',
} as const satisfies Record<AudioStatus, string>
const speechStatuses = [...Object.values(playbackLabels), quietReasons.opening, quietReasons.small] as const
type SpeechStatus = typeof speechStatuses[number]

// These labels are also the values stored in existing browser history.
const statusViews: Partial<Record<SpeechStatus, { tone: 'error' | 'warning' | 'success'; text?: string }>> = {
  [playbackLabels.started]: { tone: 'success' },
  [playbackLabels.duplicate]: { tone: 'warning', text: '跳过播报（同标的语音未播完）' },
  [playbackLabels.blocked]: { tone: 'warning' },
  [playbackLabels.disposed]: { tone: 'warning' },
  [playbackLabels.replaced]: { tone: 'warning' },
  [playbackLabels.request]: { tone: 'error' },
  [playbackLabels.service]: { tone: 'error' },
  [playbackLabels.empty]: { tone: 'error' },
  [playbackLabels.playback]: { tone: 'error' },
}

export function speechStatusView(status?: SpeechStatus) {
  const view = status && statusViews[status]
  return { tone: view?.tone, text: view?.text ?? status ?? '未记录结果' }
}

export type AlertEntry = Pick<Notice, 'name' | 'event'> & {
  stockSymbol?: string
  at: number
  id: string
  kind?: SecurityRef['kind']
  status?: SpeechStatus
}

export const alertHistory = DatedLog<AlertEntry[]>({
  prefix: 'ashboard:alert-history', maxDays: historyDays,
  validate: (rows): rows is AlertEntry[] => Array.isArray(rows) && rows.every(row =>
    isObject(row) && typeof row.id === 'string' && typeof row.at === 'number' && !Number.isNaN(new Date(row.at).getTime()) &&
    typeof row.name === 'string' && typeof row.event === 'string' &&
    (row.status === undefined || speechStatuses.some(status => status === row.status)) &&
    (row.stockSymbol === undefined ? row.kind === undefined :
      isSecurity({ symbol: row.stockSymbol, kind: row.kind, name: row.name }))),
})

export function readAlertHistory(): AlertEntry[] {
  return alertHistory.dates().flatMap(date => alertHistory.read(date) ?? []).sort((a, b) => b.at - a.at)
}

export function recordAlerts(previous: AlertEntry[], notices: (Notice & { id: number })[], at: number,
  status?: SpeechStatus | ((notice: Notice & { id: number }) => SpeechStatus | undefined)) {
  const entries = notices.map((notice): AlertEntry => {
    const { id, name, security, event, tag } = notice
    const reason = typeof status === 'function' ? status(notice) : status
    return { id: `${at}-${id}`, at, name, stockSymbol: security?.symbol, kind: security?.kind, ...(reason && { status: reason }), event: tag ? tag + '，' + event : event }
  })
  return saveHistory([...entries.reverse(), ...previous], at)
}

export function setSpeechStatus(previous: AlertEntry[], at: number, id: number, status: SpeechStatus): AlertEntry[] {
  const entryId = `${at}-${id}`
  const index = previous.findIndex(row => row.id === entryId)
  if (index < 0) return previous
  return saveHistory(previous.with(index, { ...previous[index]!, status }), at)
}

function saveHistory(next: AlertEntry[], at: number) {
  const start = Math.floor((at + shanghaiOffset) / dayMs) * dayMs
  const date = new Date(start).toISOString().slice(0, 10)
  const entries = next.filter(row => row.at + shanghaiOffset >= start && row.at + shanghaiOffset < start + dayMs)
  alertHistory.write(date, entries)
  return next
}
