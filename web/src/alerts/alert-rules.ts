import { copy } from '../copy.ts'
import { flipRuleLabel, ruleKinds, ruleSpecs, usesWindow, validWindow, type Rule, type RuleKind } from './alert-book.ts'
import { breakoutLabel, targetBreakoutLabel } from './breakout.ts'
import { priceDecimals } from '../securities/security-catalog.ts'

export type Kind = { [K in RuleKind]: (typeof ruleSpecs)[K]['batch'] extends 'custom' ? K : never }[RuleKind]

export type ThresholdRule = Rule & { kind: Kind }
export type Group = {
  id: 'price' | 'daily' | 'speed' | 'flow'
  decimals?: number
  title: string
  kinds: readonly Kind[]
  unit: string
  paired: boolean
  axis: { baseline?: number; suffix: string; bars?: boolean }
  initial: (price?: number) => string
  invalid: string
  previewTitle: (minutes: number) => string
}

function groupKinds(group: Group['id']) {
  return ruleKinds.filter((kind): kind is Kind => ruleSpecs[kind].editor === group)
}

const intradayTitle = () => '分时走势'
const relative = {
  initial: () => '1',
  invalid: '请填写有效的报警条件',
  previewTitle: intradayTitle,
  axis: { baseline: 0, suffix: '%' },
}

const daily: Group = {
  ...relative,
  id: 'daily',
  title: copy.changePct,
  kinds: groupKinds('daily'),
  unit: '%',
  paired: true,
}
const speed: Group = {
  ...relative,
  previewTitle: minutes => `近 ${minutes} 分钟${copy.changePct}`,
  id: 'speed',
  title: copy.speed,
  kinds: groupKinds('speed'),
  unit: '%',
  paired: true,
}
export const flow: Group = {
  ...relative,
  id: 'flow',
  title: ruleSpecs.flow.label,
  kinds: groupKinds('flow'),
  unit: '亿/分钟',
  paired: false,
  axis: { baseline: 0, suffix: '', bars: true },
}
export function quoteGroups(kind: 'index' | 'stock' | 'etf'): Group[] {
  const decimals = priceDecimals(kind)
  const title = kind === 'index' ? '点位穿越' : '价格穿越'
  const unit = kind === 'index' ? '点' : '元'
  return [
    {
      id: 'price',
      title,
      decimals,
      kinds: groupKinds('price'),
      unit,
      paired: false,
      axis: { suffix: '' },
      initial: price => price?.toFixed(decimals) ?? '',
      invalid: '请输入穿越阈值',
      previewTitle: intradayTitle,
    },
    daily,
    speed,
  ]
}

export function ruleDescription({ kind, minutes, threshold }: ThresholdRule, group: Group) {
  const period = usesWindow(group.id) ? `近 ${minutes} 分钟` : ''
  const label = `${ruleSpecs[kind].label} ${threshold} ${group.unit}`
  return { period, label, description: period + label }
}

export function limits({ kind, threshold }: ThresholdRule) {
  return ruleSpecs[kind].limits.map(side => ({
    kind,
    ...side,
    value: threshold * side.sign,
  }))
}

export type Field = { kind: Kind; text?: string; active: boolean }
export type Fields = { mode: 'pair'; linked: boolean; inputs: Field[] } | { mode: 'single'; inputs: [Field] }

export function initialFields(group: Group, editing?: ThresholdRule): Fields {
  if (editing) return { mode: 'single', inputs: [{ kind: editing.kind, active: true, text: String(editing.threshold) }] }
  if (group.paired) return { mode: 'pair', linked: true, inputs: group.kinds.map(kind => ({ kind, active: true })) }
  return { mode: 'single', inputs: [{ kind: group.kinds[0]!, active: true }] }
}

export function changeThreshold(fields: Fields, kind: Kind, text: string): Fields {
  if (fields.mode === 'single') return { mode: 'single', inputs: [{ kind, active: true, text }] }
  return { ...fields, inputs: fields.inputs.map(input => (fields.linked || input.kind === kind ? { ...input, text } : input)) }
}

export function toggleDirection(fields: Extract<Fields, { mode: 'pair' }>, kind: Kind): Fields {
  const inputs = fields.inputs.map(input => (input.kind === kind ? { ...input, active: !input.active } : input))
  return { ...fields, inputs }
}

/** 联动两个方向的阈值，开启时复制首个已启用方向的输入，解除时保留两边的值。 */
export function toggleLink(fields: Extract<Fields, { mode: 'pair' }>): Fields {
  if (fields.linked) return { ...fields, linked: false }
  const source = fields.inputs.find(input => input.active) ?? fields.inputs[0]!
  return { ...fields, linked: true, inputs: fields.inputs.map(input => ({ ...input, text: source.text })) }
}

export function draftError(group: Group, draft: ThresholdRule[]) {
  if (!draft.length) return '请选择报警方向'
  const { minutes } = draft[0]!
  if (usesWindow(group.id) && !validWindow(minutes)) return group.invalid
  if (draft.some(rule => !ruleSpecs[rule.kind].validate(rule))) return group.invalid
}

function belongsTo(rule: Rule, group: Group): rule is ThresholdRule {
  return group.kinds.some(kind => kind === rule.kind)
}

type RuleRow = { rule: ThresholdRule; group: Group } | { rule: Rule; group: 'breakout'; label: string }

function breakoutTitle({ target, kind, periods = [1] }: Rule) {
  if (kind === 'flip') return flipRuleLabel(target)
  if (kind !== 'newHigh' && kind !== 'newLow') return
  return periods.map(day => targetBreakoutLabel(target, breakoutLabel(day, kind === 'newHigh'))).join('、')
}

/** 标的下的已存规则按保存顺序展示。ETF 的列表按当前类型单独筛选。 */
export function rulesForTarget(rules: Rule[], symbol: string, groups: Group[]) {
  const rows: RuleRow[] = []
  for (const rule of rules) {
    if (rule.target.symbol !== symbol) continue
    const label = breakoutTitle(rule)
    if (label && rule.target.kind !== 'etf') {
      rows.push({ rule, group: 'breakout', label })
      continue
    }
    for (const group of groups) {
      if (!belongsTo(rule, group)) continue
      rows.push({ rule, group })
      break
    }
  }
  return rows
}
