import type { AnalysisDay } from '../contract'
import { tenThousand } from '../market/amount.ts'

export type Bar = Omit<AnalysisDay, 'prices'>
export type ReportMark = { kind: 'price'; low: number; high: number } | { kind: 'day'; date: string }
type Link = { start: number; text: string; mark: ReportMark }

/** 取日线价格范围，结果以分计，上下各放宽 2 分供报告文本匹配。 */
export function candleBounds(days: Bar[]) {
  const high = Math.round(Math.max(...days.map(d => d.high)) * 100) + 2
  const low = Math.round(Math.min(...days.map(d => d.low)) * 100) - 2
  return { high, low }
}

// 必须有「元」，区间可以共用末尾的单位。整段匹配后再校验，避免把越界区间截成单价。
const prices = /(?<![\d.,/+-])(\d+(?:\.\d{1,2})?)(?:\s*(?:元\s*)?[至到~～–—-]\s*(\d+(?:\.\d{1,2})?))?\s*元(?!\s*[/／]手)/g
const amounts =
  /(?:金额|成交额|成交|资金|流入|流出|收益|利润|分红|派息|涨跌|上涨|下跌|价差|每手|每笔|手续费|费用|成本合计)[为约达共计是仅有了近：:\s]*$/
const sessions = /(?<![\d/-])(?:(?:(\d{4})\s*年\s*)?(\d{1,2})\s*月\s*(\d{1,2})\s*日|(\d{4}-\d{2}-\d{2})(?!\d)|今天|今日)/g
const volume = /^\s*[仅只]?成交量?[了为]?\s*((\d+(?:\.\d{1,2})?)\s*(万?)手)/

function sessionLinks(text: string, days: Bar[]) {
  const links: Link[] = []
  for (const match of text.matchAll(sessions)) {
    const [label, year, month, day, iso] = match
    const suffix = month && day ? month.padStart(2, '0') + '-' + day.padStart(2, '0') : undefined
    const date = iso ?? (year ? year + '-' + suffix : suffix)
    const bar = date ? days.find(d => d.date.endsWith(date)) : days.at(-1)
    if (!bar) continue
    const mark = { kind: 'day', date: bar.date } as const
    if (date) links.push({ start: match.index, text: label, mark })

    // 只联动紧跟交易日的全日成交量，不能由相近手数反推日期。
    const end = match.index + label.length
    const lots = text.slice(end).match(volume)
    if (!lots) continue
    const [phrase, labelLots, quantity, unit] = lots
    const value = unit ? Number((bar.vol / tenThousand).toFixed(2)) : bar.vol
    if (Number(quantity) === value) links.push({ start: end + phrase.length - labelLots!.length, text: labelLots!, mark })
  }
  return links
}

/** 从报告提取可与日线联动的日期、成交量和价格，按原文位置排序。价格标记以分计。 */
export function reportLinks(text: string, days: Bar[]) {
  const bounds = candleBounds(days)
  const links = sessionLinks(text, days)
  for (const match of text.matchAll(prices)) {
    if (amounts.test(text.slice(0, match.index))) continue
    const from = Math.round(Number(match[1]) * 100)
    const to = Math.round(Number(match[2] ?? match[1]) * 100)
    const low = Math.min(from, to)
    const high = Math.max(from, to)
    if (low <= 0 || low < bounds.low || high > bounds.high) continue
    links.push({ start: match.index, text: match[0], mark: { kind: 'price', low, high } })
  }
  return links.sort((a, b) => a.start - b.start)
}
