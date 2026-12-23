import type { Anomaly, Direction, SecurityRef } from './contract'
import type { ruleSpecs, Rule } from './alert-book.ts'
import { speechLimit } from './alert-constants.ts'
import { priceDecimals } from './stock-catalog.ts'

type QuietReason = '开盘静默' | '幅度过小' | '合并播报'

export type Notice = {
  tag?: '回放' | '测试'
  episode?: string
  speechKey?: string
  name: string
  security?: SecurityRef
  event: string
  speech: string
  anomaly?: boolean
  quiet?: QuietReason
  direction: Direction
}

export function noticeText(notice: Notice) {
  return notice.name + '，' + notice.event
}

const change = (value: number) => `${value >= 0 ? '上涨' : '下跌'}${Math.abs(value).toFixed(2)}%`

export function shortSpeech(name: string, symbol: string, event: string) {
  // Keep the event intact. Long stock names can be read as six-digit codes.
  const text = name + event
  if ([...text].length < speechLimit) return text + '！'
  if ([...text].length === speechLimit) return text
  const code = symbol.slice(2)
  return [...(code + event)].length <= speechLimit ? code + event : code + '，出现异动'
}

export function anomalyNotice(item: Anomaly, pct?: number | null): Notice {
  const name = item.name || item.symbol.slice(2)
  return {
    anomaly: true, name, security: item.symbol === 'test' ? undefined : { symbol: item.symbol, name, kind: 'stock' },
    event: item.label + (pct == null ? '' : '，今日' + change(pct)),
    speech: shortSpeech(name, item.symbol, '，' + item.label), direction: item.direction,
  }
}

type Spec = typeof ruleSpecs[Rule['kind']]

export function thresholdNotice(rule: Rule, spec: Spec, value: number, direction: Direction,
  { name, security }: Pick<Notice, 'name' | 'security'>): Notice {
  const event = noticeEvent(rule, spec, value)
  if (spec.editor === 'flow') {
    return { name, security, direction, event, speech: direction === 'up' ? '主力资金快速流入！' : '主力资金快速流出！' }
  }
  if (!('speech' in spec)) throw new Error('非阈值规则')
  const speech = shortSpeech(name, rule.target.symbol, (security ? '，' : '') + spec.speech)
  return { name, security, direction, event, speech }
}

function noticeEvent({ target, minutes, threshold }: Rule, spec: Spec, value: number) {
  if (spec.editor === 'flow') {
    return `近${minutes}分钟平均每分钟${value > 0 ? '增加' : '减少'}${Math.abs(value).toFixed(2)}亿元`
  }
  if (spec.editor === 'price') {
    const amount = value.toFixed(priceDecimals(target.kind))
    if (target.kind === 'index') return `点位${spec.label}${threshold}点，当前${amount}点`
    return `${target.kind === 'etf' ? '价格' : '股价'}${spec.label}${threshold}元，现价${amount}元`
  }
  const period = spec.editor === 'daily' ? '今日' : `近${minutes}分钟`
  return `${period}${change(value)}`
}
