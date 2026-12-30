import { marketMeta } from './market-meta.ts'
import { morningOpen, morningClose, afternoonOpen, afternoonClose } from '../charts/geometry.ts'

const [auction, match] = marketMeta.auction
const closeAuction = marketMeta.closing_auction

export const sessionLabels = {
  preOpen: '待开盘',
  openingAuction: '开盘集合竞价',
  trading: '交易中',
  lunchBreak: '午间休市',
  closingAuction: '收盘集合竞价',
  closed: '休市',
}

// 同一状态可出现多次，倒计时只跟随当前时段的结束时间。
const sessions = [
  { phase: 'preOpen', until: auction, color: 'open' },
  { phase: 'openingAuction', until: match, color: 'open' },
  { phase: 'preOpen', until: morningOpen, color: 'open' },
  { phase: 'trading', until: morningClose, color: 'close' },
  { phase: 'lunchBreak', until: afternoonOpen, color: 'open' },
  { phase: 'trading', until: closeAuction, color: 'close' },
  { phase: 'closingAuction', until: afternoonClose, color: 'close' },
] as const
const closed = { phase: 'closed', warning: undefined } as const

/** 按北京时间判断 A 股当前时段，最后 60 秒附带倒计时。相同状态可能对应不同的结束时刻。 */
export function marketSession(now: Date) {
  const local = new Date(now.getTime() + 8 * 3600_000)
  const day = local.getUTCDay()
  if (day === 0 || day === 6) return closed

  const minute = local.getUTCHours() * 60 + local.getUTCMinutes()
  const change = marketMeta.changes.CN
  if (change && change.day === local.toISOString().slice(0, 10) && minute >= (change.sessions.at(-1)?.[1] ?? 0)) return closed

  const session = sessions.find(({ until }) => minute < until)
  if (!session) return closed
  const { phase, until, color } = session
  const remaining = (until - minute) * 60 - local.getUTCSeconds()
  return { phase, warning: remaining <= 60 ? { remaining, color } : undefined }
}
