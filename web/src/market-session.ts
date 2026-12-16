export const secondsAt = (hour: number, minute: number) => hour * 3600 + minute * 60

export function marketSession(now: Date) {
  const local = new Date(now.getTime() + 8 * 3600_000)
  const day = local.getUTCDay()
  const seconds = secondsAt(local.getUTCHours(), local.getUTCMinutes()) + local.getUTCSeconds()
  if (day === 0 || day === 6) return { label: '休市', seconds }
  if (seconds < secondsAt(9, 15)) return { label: '待开盘', seconds }
  if (seconds < secondsAt(9, 25)) return { label: '开盘集合竞价', seconds }
  if (seconds < secondsAt(9, 30)) return { label: '待开盘', seconds }
  if (seconds < secondsAt(11, 30)) return { label: '交易中', seconds }
  if (seconds < secondsAt(13, 0)) return { label: '午间休市', seconds }
  if (seconds < secondsAt(14, 57)) return { label: '交易中', seconds }
  if (seconds < secondsAt(15, 0)) return { label: '收盘集合竞价', seconds }
  return { label: '休市', seconds }
}

export function marketWarning(now: Date) {
  const { label, seconds } = marketSession(now)
  const deadlines = [
    { at: secondsAt(9, 15), color: 'open', active: label === '待开盘' },
    { at: secondsAt(9, 25), color: 'open', active: label === '开盘集合竞价' },
    { at: secondsAt(9, 30), color: 'open', active: label === '待开盘' },
    { at: secondsAt(11, 30), color: 'close', active: label === '交易中' },
    { at: secondsAt(13, 0), color: 'open', active: label === '午间休市' },
    { at: secondsAt(14, 57), color: 'close', active: label === '交易中' },
    { at: secondsAt(15, 0), color: 'close', active: label === '收盘集合竞价' },
  ] as const
  const warning = deadlines.find(({ at, active }) => active && seconds >= at - 60 && seconds < at)
  return warning && { ...warning, remaining: warning.at - seconds }
}
