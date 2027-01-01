import { dayMs, minute, shanghaiOffset } from '../alerts/alert-constants.ts'
import { marketMeta } from '../market/market-meta.ts'
import { securitySuggestions } from '../securities/security-catalog.ts'
import type { SecurityRef } from '../contract'

export const wholeMarket = { symbol: '', name: '全市场' }

/** 只提交用户改过的数字。聚焦、取消和失焦时保留未经显示舍入的原始报价。 */
export function editedPrice(draft: string | undefined, value: number, delta: number) {
  const base = draft?.trim() ? Number(draft.trim().replace(/%$/, '')) : value
  const next = base + delta
  if (Number.isFinite(next) && next !== value) return next
}

/** 空查询保留自选和指数，输入后再从完整名录补充匹配项。 */
export function simulationChoices(query: string, watchlist: SecurityRef[], catalog: SecurityRef[]) {
  const term = query.trim().toLowerCase()
  const targets = [wholeMarket, ...marketMeta.indexes, ...watchlist]
  if (!term) return targets
  const matches = targets.filter(item => item.symbol.toLowerCase().includes(term) || item.name.toLowerCase().includes(term))
  return [...matches, ...securitySuggestions(catalog, watchlist, term)]
}

export const clockParts = [
  { label: '小时', step: 60 * minute, max: 23 },
  { label: '分钟', step: minute, max: 59 },
  { label: '秒', step: 1000, max: 59 },
]

function midnight(now: number) {
  return now - ((now + shanghaiOffset) % dayMs)
}

/** 解析模拟交易日内的北京时间，编辑尚未完成时不提交。 */
export function timeFromParts(now: number, parts: string[]) {
  let at = midnight(now)
  for (const [index, { max, step }] of clockParts.entries()) {
    const value = parts[index]
    if (!value || !/^\d{1,2}$/.test(value) || Number(value) > max) return
    at += Number(value) * step
  }
  return at
}

/** 草稿可反向微调，最早为当前模拟时间，最晚为当日最后一秒。 */
export function stepTime(now: number, draft: number, delta: number) {
  const current = Math.floor(now / 1000) * 1000
  return Math.max(current, Math.min(draft + delta, midnight(now) + dayMs - 1000))
}
