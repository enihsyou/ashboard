import { storedStatuses, type SpeechStatus } from './speech-status.ts'
import type { Notice } from './alert-notice'
import { isSecurity } from './target-catalog.ts'
import type { SecurityRef } from '../contract'
import { DatedLog, historyDays, isObject } from '../storage.ts'
import { dayMs, shanghaiOffset } from './alert-constants.ts'

type StoredStatus = typeof storedStatuses[SpeechStatus]
const statusKeys = new Map<unknown, SpeechStatus>(Object.entries(storedStatuses).map(([key, value]) => [value, key as SpeechStatus]))

export type AlertEntry = Pick<Notice, 'name' | 'event'> & {
  stockSymbol?: string
  at: number
  id: string
  kind?: SecurityRef['kind']
  status?: SpeechStatus
}

type StoredEntry = Omit<AlertEntry, 'status'> & { status?: StoredStatus }

export const alertHistory = DatedLog<StoredEntry[]>({
  prefix: 'ashboard:alert-history', maxDays: historyDays,
  validate: (rows): rows is StoredEntry[] => Array.isArray(rows) && rows.every(row =>
    isObject(row) && typeof row.id === 'string' && typeof row.at === 'number' && !Number.isNaN(new Date(row.at).getTime()) &&
    typeof row.name === 'string' && typeof row.event === 'string' &&
    (row.status === undefined || statusKeys.has(row.status)) &&
    (row.stockSymbol === undefined ? row.kind === undefined :
      isSecurity({ symbol: row.stockSymbol, kind: row.kind, name: row.name }))),
})

export function readAlertHistory(): AlertEntry[] {
  const rows = alertHistory.dates().flatMap(date => alertHistory.read(date) ?? [])
  return rows.map(({ status, ...entry }) => status ? { ...entry, status: statusKeys.get(status)! } : entry)
    .sort((a, b) => b.at - a.at)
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
  const entries: StoredEntry[] = []
  for (const row of next) {
    const local = row.at + shanghaiOffset
    if (local < start || local >= start + dayMs) continue
    entries.push({ ...row, status: row.status && storedStatuses[row.status] })
  }
  alertHistory.write(date, entries)
  return next
}
