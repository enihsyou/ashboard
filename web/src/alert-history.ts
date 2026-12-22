import type { SpeechStatus } from './speech-player'
import type { Notice } from './alert-engine'
import { alertHistoryKey, datedHistoryKeys } from './history-storage.ts'

const dayMs = 86_400_000
const shanghaiOffset = 8 * 3_600_000

export type AlertEntry = Pick<Notice, 'name' | 'stockSymbol' | 'event'> & {
  at: number
  id: string
  announced?: boolean
  status?: SpeechStatus
}

export function readAlertHistory(): AlertEntry[] {
  const byId = new Map<string, AlertEntry>()
  try {
    for (const key of [...datedHistoryKeys(alertHistoryKey), alertHistoryKey]) {
      for (const row of readEntries(key)) if (!byId.has(row.id)) byId.set(row.id, row)
    }
  } catch {
    // Browser storage may be unavailable.
  }
  return [...byId.values()].sort((left, right) => right.at - left.at)
}

function readEntries(key: string): AlertEntry[] {
  try {
    const rows = JSON.parse(localStorage.getItem(key) ?? '[]')
    if (!Array.isArray(rows)) return []
    return rows.filter(row => typeof row?.id === 'string' && typeof row.at === 'number' && !Number.isNaN(new Date(row.at).getTime())
      && typeof row.name === 'string' && typeof row.event === 'string'
      && (row.status === undefined || typeof row.status === 'string')
      && (row.announced === undefined || typeof row.announced === 'boolean')
      && (row.stockSymbol === undefined || /^(sh|sz)\d{6}$/.test(row.stockSymbol)))
  } catch {
    return []
  }
}

export function recordAlerts(previous: AlertEntry[], notices: (Notice & { id: number })[], at: number,
  status?: SpeechStatus | ((notice: Notice & { id: number }) => SpeechStatus | undefined)) {
  const entries = notices.map(notice => {
    const { id, name, stockSymbol, event, tag } = notice
    const reason = typeof status === 'function' ? status(notice) : status
    return { id: `${at}-${id}`, at, name, stockSymbol, ...(reason && { status: reason }), event: tag ? tag + '，' + event : event }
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
  try {
    const start = Math.floor((at + shanghaiOffset) / dayMs) * dayMs
    const date = new Date(start).toISOString().slice(0, 10)
    const entries = next.filter(row => row.at + shanghaiOffset >= start && row.at + shanghaiOffset < start + dayMs)
    localStorage.setItem(`${alertHistoryKey}:${date}`, JSON.stringify(entries))
  } catch {
    // A full browser cache must not interrupt on-screen or spoken alerts.
  }
  return next
}
