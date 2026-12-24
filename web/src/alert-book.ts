import { anomalyLabels } from './anomaly-types.ts'
import { breakoutMinutes, windowMinutes } from './alert-constants.ts'
import { periods, type Period } from './breakout.ts'
import type { SecurityRef } from './contract'
import { isObject } from './storage.ts'
import { capabilities, isTarget, TargetCatalog, type Target } from './target-catalog.ts'

export function isAnomalyList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(label => anomalyLabels.includes(label)) &&
    new Set(value).size === value.length
}

export function validWindow(minutes: unknown): minutes is number {
  return typeof minutes === 'number' && Number.isInteger(minutes) && minutes >= windowMinutes.min && minutes <= windowMinutes.max
}

function positive(value: unknown) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
}

type Params = Record<string, unknown>
type RuleKindSpec = {
  label: string
  editor: 'price' | 'daily' | 'speed' | 'flow' | 'breakout' | 'anomaly' | 'volume'
  batch: 'custom' | 'toggle' | null
  unique: boolean
  feed: 'target' | 'anomalies' | 'etfMinutes'
  history: boolean
  daily: boolean
  fields: readonly string[]
  supports: (target: Target) => boolean
  validate: (value: Params, target: Target) => boolean
  limits?: typeof up[]
  speech?: string
}

// A lower price is still positive. Only losses and outflows invert the axis.
const up = { down: false, sign: 1, color: 'var(--up)' }
const down = { down: true, sign: -1, color: 'var(--down)' }
const threshold = {
  batch: 'custom', unique: false, feed: 'target', history: false, daily: false, fields: ['enabled'],
  supports: (target: Target) => capabilities(target).supportsDailyBreakout,
  validate: (value: Params) => positive(value.threshold),
} as const
const toggle = {
  batch: 'toggle', unique: true, feed: 'target', history: false, daily: false, fields: ['enabled'],
  validate: (value: Params) => value.threshold === 0 && value.minutes === breakoutMinutes,
} as const
const always: RuleKindSpec['supports'] = () => true
const extreme = {
  ...toggle, editor: 'breakout', history: true, daily: true, fields: ['enabled', 'periods'],
  supports: always,
  validate(value: Params, target: Target) {
    const days = value.periods
    return toggle.validate(value) && (days === undefined || (capabilities(target).supportsDailyBreakout &&
      Array.isArray(days) && days.length > 0 && days.every(day => periods.includes(day)) && new Set(days).size === days.length))
  },
} as const

export const ruleSpecs = {
  above: { ...threshold, editor: 'price', label: '上穿', limits: [up], speech: '突破目标位' },
  below: { ...threshold, editor: 'price', label: '下穿', limits: [{ ...down, sign: 1 }], speech: '跌破目标位' },
  gain: { ...threshold, editor: 'daily', label: '日涨幅', limits: [up], speech: '涨幅达标' },
  loss: { ...threshold, editor: 'daily', label: '日跌幅', limits: [down], speech: '跌幅达标' },
  rise: { ...threshold, editor: 'speed', history: true, label: '涨幅', limits: [up], speech: '快速拉升' },
  fall: { ...threshold, editor: 'speed', history: true, label: '跌幅', limits: [down], speech: '快速下跌' },
  flow: { ...threshold, editor: 'flow', history: true, label: '净流速', limits: [up, down],
    supports: target => target.kind === 'funding' },
  newHigh: { ...extreme, label: '新高' },
  newLow: { ...extreme, label: '新低' },
  flip: { ...toggle, editor: 'breakout', label: '涨跌反转', supports: always },
  anomaly: { ...toggle, editor: 'anomaly', label: '异动', feed: 'anomalies', fields: ['enabled', 'excludedTypes'],
    supports: target => capabilities(target).supportsAnomaly,
    validate: value => toggle.validate(value) && (value.excludedTypes === undefined || isAnomalyList(value.excludedTypes)) },
  etf: { ...threshold, editor: 'volume', label: '放量', batch: null, unique: true, feed: 'etfMinutes', fields: ['multiplier'],
    supports: target => capabilities(target).supportsEtfVolume,
    validate: value => threshold.validate(value) && positive(value.multiplier) },
} satisfies Record<string, RuleKindSpec>

export function flipRuleLabel(target: Target) {
  if (target.kind === 'breadth') return '涨跌反超'
  if (target.kind === 'funding') return '正负反转'
  return ruleSpecs.flip.label
}

export type RuleKind = keyof typeof ruleSpecs
export const ruleKinds = Object.keys(ruleSpecs) as RuleKind[]
type BaseRule = {
  id: string
  target: Target
  threshold: number
  minutes: number
  periods?: Period[]
  excludedTypes?: string[]
}
export type EtfRule = BaseRule & { kind: 'etf'; target: SecurityRef; enabled?: never; multiplier: number }
export type Rule = EtfRule | BaseRule & { kind: Exclude<RuleKind, 'etf'>; enabled: boolean }

const commonFields = new Set(['id', 'kind', 'target', 'minutes', 'threshold'])

export function isRule(value: unknown): value is Rule {
  if (!isObject(value)) return false
  const { id, kind, target, minutes, enabled } = value
  if (typeof id !== 'string' || !id.trim() || typeof kind !== 'string' || !Object.hasOwn(ruleSpecs, kind) ||
      !isTarget(target) || !validWindow(minutes)) return false
  const spec: RuleKindSpec = ruleSpecs[kind as RuleKind]
  return Object.keys(value).every(key => commonFields.has(key) || spec.fields.includes(key)) &&
    (!spec.fields.includes('enabled') || typeof enabled === 'boolean') &&
    spec.supports(target) && spec.validate(value, target)
}

export function ruleKey(rule: Rule) {
  const spec = ruleSpecs[rule.kind]
  const key = rule.kind + ':' + rule.target.symbol
  return spec.unique ? key : key + ':' + rule.threshold + (spec.history ? ':' + rule.minutes : '')
}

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

function isVolumeRule(rule: Rule): rule is EtfRule {
  return ruleSpecs[rule.kind].feed === 'etfMinutes'
}

export class AlertBook {
  readonly catalog: TargetCatalog
  readonly anomalies = new Map<string, Rule>()
  readonly volumes: EtfRule[] = []
  readonly active: Rule[] = []
  readonly bySymbol = new Map<string, Rule[]>()

  constructor(rules: Rule[], watchlist: SecurityRef[]) {
    this.catalog = new TargetCatalog(watchlist, rules)
    for (const rule of rules) {
      const { symbol } = rule.target
      const group = this.bySymbol.get(symbol) ?? []
      group.push(rule)
      this.bySymbol.set(symbol, group)
      if (isVolumeRule(rule)) this.volumes.push(rule)
      else if (ruleSpecs[rule.kind].feed === 'anomalies') this.anomalies.set(symbol, rule)
      else if (rule.enabled) this.active.push(rule)
    }
  }
}
