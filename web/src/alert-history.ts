import { speechStatuses, type SpeechStatus } from './speech-player.ts'
import type { Notice } from './alert-engine'
import { isSecurity } from './config-transfer.ts'
import type { SecurityRef } from './contract'
import { DatedLog, historyDays, isObject } from './storage.ts'

const dayMs = 86_400_000
const shanghaiOffset = 8 * 3_600_000

export type AlertEntry = Pick<Notice, 'name' | 'stockSymbol' | 'event'> & {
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
  status?: SpeechStatus | ((notice: Notice & { id: number }) => SpeechStatus | undefined), etfSymbols?: ReadonlySet<string>) {
  const entries = notices.map((notice): AlertEntry => {
    const { id, name, stockSymbol, event, tag } = notice
    const reason = typeof status === 'function' ? status(notice) : status
    const kind = stockSymbol === undefined ? undefined : etfSymbols?.has(stockSymbol) ? 'etf' : 'stock'
    return { id: `${at}-${id}`, at, name, stockSymbol, kind, ...(reason && { status: reason }), event: tag ? tag + '，' + event : event }
  })
  return saveHistory([...entries.reverse(), ...previous], at)
}

export function setSpeechStatus(previous: AlertEntry[], at: number, id: number, status: SpeechStatus): AlertEntry[] {
  const entryId = `${at}-${id}`
  const index = previous.findIndex(row => row.id === entryId)
  if (index < 0) return previous
  const next = previous.slice()
  next[index] = { ...previous[index]!, status }
  return saveHistory(next, at)
}

function saveHistory(next: AlertEntry[], at: number) {
  const start = Math.floor((at + shanghaiOffset) / dayMs) * dayMs
  const date = new Date(start).toISOString().slice(0, 10)
  const entries = next.filter(row => row.at + shanghaiOffset >= start && row.at + shanghaiOffset < start + dayMs)
  alertHistory.write(date, entries)
  return next
}
