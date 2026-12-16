import type { SpeechStatus } from './speech-player'
import type { Notice } from './alert-engine'

const key = 'ashboard:alert-history:v1'
const limit = 100

export type AlertEntry = Pick<Notice, 'name' | 'stockSymbol' | 'event'> & {
  at: number
  id: string
  announced?: boolean
  status?: SpeechStatus
}

export function readAlertHistory(): AlertEntry[] {
  try {
    const rows = JSON.parse(localStorage.getItem(key) ?? '[]')
    if (!Array.isArray(rows)) return []
    return rows.filter(row => typeof row?.id === 'string' && typeof row.at === 'number' && !Number.isNaN(new Date(row.at).getTime())
      && typeof row.name === 'string' && typeof row.event === 'string'
      && (row.status === undefined || typeof row.status === 'string')
      && (row.announced === undefined || typeof row.announced === 'boolean')
      && (row.stockSymbol === undefined || /^(sh|sz)\d{6}$/.test(row.stockSymbol))).slice(0, limit)
  } catch {
    return []
  }
}

export function recordAlerts(previous: AlertEntry[], notices: (Notice & { id: number })[], at: number, status?: SpeechStatus) {
  const entries = notices.map(({ id, name, stockSymbol, event, tag }) => ({
    id: `${at}-${id}`, at, name, stockSymbol, ...(status && { status }), event: tag ? tag + '，' + event : event,
  }))
  return saveHistory([...entries.reverse(), ...previous].slice(0, limit))
}

export function setSpeechStatus(previous: AlertEntry[], at: number, id: number, status: SpeechStatus): AlertEntry[] {
  const entryId = `${at}-${id}`
  const index = previous.findIndex(row => row.id === entryId)
  if (index < 0) return previous
  const next = previous.slice()
  next[index] = { ...previous[index]!, status }
  return saveHistory(next)
}

function saveHistory(next: AlertEntry[]) {
  try {
    localStorage.setItem(key, JSON.stringify(next))
  } catch {
    // A full browser cache must not interrupt on-screen or spoken alerts.
  }
  return next
}
