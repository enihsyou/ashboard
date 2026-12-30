import { isSpeechStatus, type SpeechStatus } from './speech-status.ts'
import type { Notice } from './alert-notice'
import { isSecurity } from './target-catalog.ts'
import type { SecurityRef } from '../contract'
import { DatedLog, historyDays, isObject } from '../storage.ts'
import { dayMs, shanghaiOffset } from './alert-constants.ts'

export type AlertEntry = Pick<Notice, 'name' | 'event'> & {
  stockSymbol?: string
  at: number
  id: string
  kind?: SecurityRef['kind']
  status?: SpeechStatus
}

export const alertHistory = DatedLog<AlertEntry[]>({
  prefix: 'ashboard:alert-history',
  maxDays: historyDays,
  validate: (rows): rows is AlertEntry[] =>
    Array.isArray(rows) &&
    rows.every(
      row =>
        isObject(row) &&
        typeof row.id === 'string' &&
        typeof row.at === 'number' &&
        !Number.isNaN(new Date(row.at).getTime()) &&
        typeof row.name === 'string' &&
        typeof row.event === 'string' &&
        (row.status === undefined || isSpeechStatus(row.status)) &&
        (row.stockSymbol === undefined ? row.kind === undefined : isSecurity({ symbol: row.stockSymbol, kind: row.kind, name: row.name })),
    ),
})

export function readAlertHistory(): AlertEntry[] {
  return alertHistory
    .dates()
    .flatMap(date => alertHistory.read(date) ?? [])
    .sort((a, b) => b.at - a.at)
}

/** 将新报警按最新在前合入历史，按 at 的北京时间日期分日保存。at 为毫秒时间戳。 */
export function recordAlerts(
  previous: AlertEntry[],
  notices: (Notice & { id: number })[],
  at: number,
  status?: SpeechStatus | ((notice: Notice & { id: number }) => SpeechStatus | undefined),
) {
  const entries = notices.map((notice): AlertEntry => {
    const { id, name, security, event, tag } = notice
    const reason = typeof status === 'function' ? status(notice) : status
    return {
      id: `${at}-${id}`,
      at,
      name,
      stockSymbol: security?.symbol,
      kind: security?.kind,
      ...(reason && { status: reason }),
      event: tag ? tag + '，' + event : event,
    }
  })
  return saveHistory([...entries.reverse(), ...previous], at)
}

/** 用报警创建时的毫秒时间戳和通知 ID 回写播报结果，避免更新到后来到达的报警。 */
export function setSpeechStatus(previous: AlertEntry[], at: number, id: number, status: SpeechStatus): AlertEntry[] {
  const entryId = `${at}-${id}`
  const index = previous.findIndex(row => row.id === entryId)
  if (index < 0) return previous
  return saveHistory(previous.with(index, { ...previous[index]!, status }), at)
}

function saveHistory(next: AlertEntry[], at: number) {
  const start = Math.floor((at + shanghaiOffset) / dayMs) * dayMs
  const date = new Date(start).toISOString().slice(0, 10)
  const entries = next.filter(row => {
    const local = row.at + shanghaiOffset
    return local >= start && local < start + dayMs
  })
  alertHistory.write(date, entries)
  return next
}
