import type { Silence } from './announcement-policy.ts'
import { anomalyLabels } from './anomaly-types.ts'
import { breakoutMinutes, windowMinutes } from './alert-constants.ts'
import { periods, type BreakoutKind, type Period } from './breakout.ts'
import type { SecurityRef } from '../contract'
import { isObject } from '../storage.ts'
import { capabilities, isTarget, TargetCatalog, type Target } from './target-catalog.ts'

export function isAnomalyList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(label => anomalyLabels.includes(label)) && new Set(value).size === value.length
}

export function validWindow(minutes: unknown): minutes is number {
  return typeof minutes === 'number' && Number.isInteger(minutes) && minutes >= windowMinutes.min && minutes <= windowMinutes.max
}

export function positive(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
}

export function validPeriods(value: unknown): value is Period[] {
  return Array.isArray(value) && value.length > 0 && value.every(day => periods.includes(day)) && new Set(value).size === value.length
}

type Params = Record<string, unknown>
type RuleKindSpec = {
  silence: Silence
  label: string
  editor: 'price' | 'daily' | 'speed' | 'flow' | 'breakout' | 'anomaly'
  batch: 'custom' | 'toggle'
  unique: boolean
  feed: 'target' | 'anomalies'
  history: boolean
  daily: boolean
  fields: readonly string[]
  supports: (target: Target) => boolean
  validate: (value: Params, target: Target) => boolean
  limits?: (typeof up)[]
}

// A lower price is still positive. Only losses and outflows invert the axis.
const up = { down: false, sign: 1, color: 'var(--up)' }
const down = { down: true, sign: -1, color: 'var(--down)' }
const threshold = {
  silence: 'none',
  batch: 'custom',
  unique: false,
  feed: 'target',
  history: false,
  daily: false,
  fields: [],
  supports: (target: Target) => capabilities(target).supportsDailyBreakout,
  validate: (value: Params) => positive(value.threshold),
} as const
const toggle = {
  silence: 'none',
  batch: 'toggle',
  unique: true,
  feed: 'target',
  history: false,
  daily: false,
  fields: [],
  validate: (value: Params) => value.threshold === 0 && value.minutes === breakoutMinutes,
} as const
const always: RuleKindSpec['supports'] = () => true
const extreme = {
  ...toggle,
  silence: 'atOpenExceptMultiDay',
  editor: 'breakout',
  history: true,
  daily: true,
  fields: ['periods'],
  supports: always,
  validate(value: Params, target: Target) {
    const days = value.periods
    return toggle.validate(value) && (days === undefined || (capabilities(target).supportsDailyBreakout && validPeriods(days)))
  },
} as const

export const ruleSpecs = {
  above: { ...threshold, editor: 'price', label: '上穿', limits: [up] },
  below: { ...threshold, editor: 'price', label: '下穿', limits: [{ ...down, sign: 1 }] },
  gain: { ...threshold, editor: 'daily', label: '日涨幅', limits: [up] },
  loss: { ...threshold, editor: 'daily', label: '日跌幅', limits: [down] },
  rise: { ...threshold, editor: 'speed', history: true, label: '涨幅', limits: [up] },
  fall: { ...threshold, editor: 'speed', history: true, label: '跌幅', limits: [down] },
  flow: {
    ...threshold,
    silence: 'atOpen',
    editor: 'flow',
    history: true,
    label: '净流速',
    limits: [up, down],
    supports: target => target.kind === 'funding',
  },
  newHigh: { ...extreme, label: '新高' },
  newLow: { ...extreme, label: '新低' },
  flip: { ...toggle, silence: 'atOpen', editor: 'breakout', label: '涨跌反转', supports: always },
  anomaly: {
    ...toggle,
    editor: 'anomaly',
    label: '异动',
    feed: 'anomalies',
    fields: ['excludedTypes'],
    supports: target => capabilities(target).supportsAnomaly,
    validate: value => toggle.validate(value) && (value.excludedTypes === undefined || isAnomalyList(value.excludedTypes)),
  },
} satisfies Record<string, RuleKindSpec>

export function flipRuleLabel(target: Target) {
  if (target.kind === 'breadth') return '涨跌反超'
  if (target.kind === 'funding') return '正负反转'
  return ruleSpecs.flip.label
}

export type RuleKind = keyof typeof ruleSpecs
export const ruleKinds = Object.keys(ruleSpecs) as RuleKind[]
export const breakoutColumns = ruleKinds
  .filter((kind): kind is BreakoutKind => ruleSpecs[kind].daily)
  .map(kind => ({ kind, label: ruleSpecs[kind].label }))

export type Rule = {
  kind: RuleKind
  enabled: boolean
  id: string
  target: Target
  threshold: number
  minutes: number
  periods?: Period[]
  excludedTypes?: string[]
}

const commonFields = new Set(['enabled', 'id', 'kind', 'target', 'minutes', 'threshold'])

export function isRule(value: unknown): value is Rule {
  if (!isObject(value)) return false
  const { id, kind, target, minutes, enabled } = value
  if (
    typeof id !== 'string' ||
    !id.trim() ||
    typeof kind !== 'string' ||
    !Object.hasOwn(ruleSpecs, kind) ||
    !isTarget(target) ||
    !validWindow(minutes)
  )
    return false
  const spec: RuleKindSpec = ruleSpecs[kind as RuleKind]
  return (
    Object.keys(value).every(key => commonFields.has(key) || spec.fields.includes(key)) &&
    typeof enabled === 'boolean' &&
    spec.supports(target) &&
    spec.validate(value, target)
  )
}

export function usesWindow(editor: RuleKindSpec['editor']) {
  return editor === 'speed' || editor === 'flow'
}

/** 生成规则去重键，忽略 ID 和启停状态。允许多条的规则再按阈值和适用的窗口区分。 */
export function ruleKey(rule: Rule) {
  const spec = ruleSpecs[rule.kind]
  const key = rule.kind + ':' + rule.target.symbol
  return spec.unique ? key : key + ':' + rule.threshold + (usesWindow(spec.editor) ? ':' + rule.minutes : '')
}

/** 导入时校验整组规则。非数组返回 false，单条无效、规则重复或 ID 重复会抛错。 */
export function validRules(value: unknown): value is Rule[] {
  if (!Array.isArray(value)) return false
  const ids = new Set<string>()
  const unique = new Set<string>()
  for (const [index, rule] of value.entries()) {
    if (!isRule(rule)) throw new Error(`第 ${index + 1} 条报警规则的标的或参数无效`)
    const key = ruleKey(rule)
    if (unique.has(key)) throw new Error(`${rule.target.symbol} 的同类报警规则重复`)
    unique.add(key)
    if (ids.has(rule.id)) throw new Error('报警规则 ID 重复')
    ids.add(rule.id)
  }
  return true
}

/** 按标的索引全部规则。异动规则单独收在 anomalies，active 只包含已启用的其他规则。 */
export class AlertBook {
  readonly rules: Rule[]
  readonly catalog: TargetCatalog
  readonly anomalies = new Map<string, Rule>()
  readonly active: Rule[] = []
  readonly bySymbol = new Map<string, Rule[]>()

  constructor(rules: Rule[], watchlist: SecurityRef[]) {
    this.rules = rules
    this.catalog = new TargetCatalog(watchlist, rules)
    for (const rule of rules) {
      const { symbol } = rule.target
      const group = this.bySymbol.get(symbol) ?? []
      group.push(rule)
      this.bySymbol.set(symbol, group)
      if (ruleSpecs[rule.kind].feed === 'anomalies') this.anomalies.set(symbol, rule)
      else if (rule.enabled) this.active.push(rule)
    }
  }
}
