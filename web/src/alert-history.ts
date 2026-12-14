import type { Notice } from './alert-engine'

const key = 'ashboard:alert-history:v1'
const limit = 100

export type AlertEntry = Pick<Notice, 'name' | 'stockSymbol' | 'event'> & { at: number; id: string }

export function readAlertHistory(): AlertEntry[] {
  try {
    const rows = JSON.parse(localStorage.getItem(key) ?? '[]')
    if (!Array.isArray(rows)) return []
    return rows.filter(row => typeof row?.id === 'string' && typeof row.at === 'number' && !Number.isNaN(new Date(row.at).getTime())
      && typeof row.name === 'string' && typeof row.event === 'string'
      && (row.stockSymbol === undefined || /^(sh|sz)\d{6}$/.test(row.stockSymbol))).slice(0, limit)
  } catch {
    return []
  }
}

export function recordAlerts(previous: AlertEntry[], notices: (Notice & { id: number })[], at: number) {
  const entries = notices.map(({ id, name, stockSymbol, event }) => ({
    id: `${at}-${id}`, at, name, stockSymbol, event,
  }))
  const next = [...entries.reverse(), ...previous].slice(0, limit)
  try {
    localStorage.setItem(key, JSON.stringify(next))
  } catch {
    // A full browser cache must not interrupt on-screen or spoken alerts.
  }
  return next
}
