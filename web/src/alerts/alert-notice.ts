import type { Anomaly, Direction, LimitWave, SecurityRef } from '../contract'
import type { QuietReason } from './announcement-policy'
import type { ruleSpecs, Rule } from './alert-book.ts'
import type { Tick } from './alert-engine'
import { isRuleEventKey, ruleEvents } from './rule-events.ts'
import { breakoutMovement, flipLabel, targetBreakoutLabel, type Period } from './breakout.ts'
import { formatNoticeAmount } from '../market/amount.ts'
import { speechLimit } from './alert-constants.ts'
import { anomalyPriority, type AlertPriority } from './anomaly-types.ts'
import { priceDecimals } from '../securities/security-catalog.ts'

export type Notice = {
  tag?: '回放' | '测试'
  episode?: string
  mergedEpisodes?: string[]
  speechKey?: string
  priority?: AlertPriority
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

function punctuate(text: string) {
  const length = [...text].length
  if (length < speechLimit) return text + '！'
  if (length === speechLimit) return text
}

export function mergedSpeech(name: string, count: number, label: string) {
  return punctuate(`${name}等${count}只${label}`) ?? `${count}只标的${label}！`
}

function shortSpeech(name: string, symbol: string, event: string) {
  // Keep the event intact. Long stock names can be read as six-digit codes.
  const text = punctuate(name + event)
  if (text) return text
  const code = symbol.slice(2)
  return [...(code + event)].length <= speechLimit ? code + event : code + '，出现异动'
}

export function anomalyNotice(item: Anomaly, pct?: number | null): Notice {
  const name = item.name || item.symbol.slice(2)
  return {
    anomaly: true,
    priority: anomalyPriority(item.label),
    name,
    security: item.symbol === 'test' ? undefined : { symbol: item.symbol, name, kind: 'stock' },
    event: item.label + (pct == null ? '' : '，今日' + change(pct)),
    speech: shortSpeech(name, item.symbol, '，' + item.label),
    direction: item.direction,
  }
}

type Spec = (typeof ruleSpecs)[Rule['kind']]

// 由引擎传入 spec。这里直接导入 ruleSpecs 会在加载时读取指数目录，独立渲染报警卡片时还没有行情元数据。
export function thresholdNotice(
  rule: Rule,
  spec: Spec,
  value: number,
  direction: Direction,
  { name, security }: Pick<Notice, 'name' | 'security'>,
): Notice {
  const event = noticeEvent(rule, spec, value)
  const priority: AlertPriority = spec.editor === 'speed' || spec.editor === 'flow' ? 2 : 0
  if (spec.editor === 'flow') {
    return { priority, name, security, direction, event, speech: direction === 'up' ? '主力资金快速流入！' : '主力资金快速流出！' }
  }
  if (!isRuleEventKey(rule.kind)) throw new Error('非阈值规则')
  const speech = shortSpeech(name, rule.target.symbol, (security ? '，' : '') + ruleEvents[rule.kind].label)
  return { priority, name, security, direction, event, speech }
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

function breakoutValue(kind: Rule['target']['kind'], current: number, peak?: number) {
  if (kind === 'funding') return valueText(formatNoticeAmount, '现值')
  if (kind === 'breadth') return valueText(value => `${value} 家`, '现值')
  return valueText(String, '现价')

  function valueText(format: (value: number) => string, latest: string) {
    if (peak == null || peak === current) return format(current)
    return `${format(peak)}，${latest} ${format(current)}`
  }
}

export function breakoutNotice(
  rule: Rule,
  { name, security, current }: Tick,
  period: Period,
  deferred?: { base: number; value: number },
  quiet?: QuietReason,
) {
  const retraced = deferred ? (deferred.value - current) / (deferred.value - deferred.base) : 0
  const { eventKey, label, direction, reversed } = breakoutMovement(period, rule.kind === 'newHigh', retraced)
  const { kind, symbol } = rule.target
  const breadth = kind === 'breadth'
  const value = breakoutValue(kind, current, deferred?.value)
  const notice: Notice = {
    priority: period === 1 ? 5 : 1,
    name,
    security,
    direction,
    event: `${targetBreakoutLabel(rule.target, label)}，${value}`,
    speech: shortSpeech(breadth ? '上涨家数' : name, symbol, '，' + label),
    ...(quiet && { quiet }),
  }
  return { eventKey, label, notice, reversed }
}

export function flipNotice({ target }: Rule, { name, security, current, breadth }: Tick, direction: 'up' | 'down'): Notice {
  const label = flipLabel(target.symbol, direction)
  const common = { priority: 0, name, direction } as const
  if (target.kind === 'funding') {
    const event = `${label}，${formatNoticeAmount(current)}`
    return { ...common, event, speech: `${name}${label}！` }
  }
  if (breadth) {
    const event = `${label}，涨 ${breadth.up} 跌 ${breadth.down}`
    return { ...common, event, speech: `${label}！` }
  }
  const speech = shortSpeech(name, target.symbol, '，' + label)
  return { ...common, security, event: `${label}，${current}`, speech }
}

const waves = {
  炸板潮: { limit: '涨停', direction: 'down' },
  翘板潮: { limit: '跌停', direction: 'up' },
} as const satisfies Record<LimitWave['label'], { limit: string; direction: Direction }>

export function waveNotice({ label, count }: LimitWave, at: number): Notice {
  const { limit, direction } = waves[label]
  const event = `近1分钟${count}只股票打开${limit}`
  return { name: label, event, speech: `${label}，${event}！`, direction, priority: 0, speechKey: `${label}:${at}` }
}
