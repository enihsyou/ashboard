import { marketMeta } from './market-meta.ts'
import { morningOpen, morningClose, afternoonOpen, afternoonClose } from '../charts/geometry.ts'

const [auction, match] = marketMeta.auction
const closeAuction = marketMeta.closing_auction

const secondsAt = (hour: number, minute: number) => hour * 3600 + minute * 60

export function marketSession(now: Date) {
  const local = new Date(now.getTime() + 8 * 3600_000)
  const day = local.getUTCDay()
  const seconds = secondsAt(local.getUTCHours(), local.getUTCMinutes()) + local.getUTCSeconds()
  if (day === 0 || day === 6) return { label: '休市', seconds }
  const change = marketMeta.changes.CN
  if (change && change.day === local.toISOString().slice(0, 10)) {
    const close = change.sessions.at(-1)?.[1] ?? 0
    if (seconds >= close * 60) return { label: '休市', seconds }
  }
  if (seconds < auction * 60) return { label: '待开盘', seconds }
  if (seconds < match * 60) return { label: '开盘集合竞价', seconds }
  if (seconds < morningOpen * 60) return { label: '待开盘', seconds }
  if (seconds < morningClose * 60) return { label: '交易中', seconds }
  if (seconds < afternoonOpen * 60) return { label: '午间休市', seconds }
  if (seconds < closeAuction * 60) return { label: '交易中', seconds }
  if (seconds < afternoonClose * 60) return { label: '收盘集合竞价', seconds }
  return { label: '休市', seconds }
}

export function marketWarning(now: Date) {
  const { label, seconds } = marketSession(now)
  const deadlines = [
    { at: auction * 60, color: 'open', active: label === '待开盘' },
    { at: match * 60, color: 'open', active: label === '开盘集合竞价' },
    { at: morningOpen * 60, color: 'open', active: label === '待开盘' },
    { at: morningClose * 60, color: 'close', active: label === '交易中' },
    { at: afternoonOpen * 60, color: 'open', active: label === '午间休市' },
    { at: closeAuction * 60, color: 'close', active: label === '交易中' },
    { at: afternoonClose * 60, color: 'close', active: label === '收盘集合竞价' },
  ] as const
  const warning = deadlines.find(({ at, active }) => active && seconds >= at - 60 && seconds < at)
  return warning && { ...warning, remaining: warning.at - seconds }
}
