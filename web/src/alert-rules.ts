import type { Rule } from './alert-engine'

export type Kind = Exclude<Rule['kind'], 'newHigh' | 'newLow' | 'flip' | 'move' | 'anomaly' | 'etf'>
export type ThresholdRule = Rule & { kind: Kind }
export type Group = {
  id: 'price' | 'daily' | 'speed' | 'flow'
  decimals?: number
  title: string
  kinds: readonly [Kind, ...Kind[]]
  unit: string
  windowed: boolean
  paired: boolean
  axis: { baseline?: number; suffix: string; bars?: boolean }
  initial: (price?: number) => string
  invalid: string
  previewTitle: (minutes: number) => string
}

const replayTitle = () => '分时回放'
const relative = {
  initial: () => '1',
  invalid: '请填写有效的报警条件',
  previewTitle: replayTitle,
  axis: { baseline: 0, suffix: '%' },
}

const daily: Group = {
  ...relative,
  id: 'daily', title: '当日涨跌幅', kinds: ['gain', 'loss'], unit: '%',
  windowed: false, paired: true,
}
const speed: Group = {
  ...relative,
  previewTitle: minutes => `近 ${minutes} 分钟涨跌幅`,
  id: 'speed', title: '涨跌速', kinds: ['rise', 'fall'], unit: '%',
  windowed: true, paired: true,
}
export const flow: Group = {
  ...relative,
  id: 'flow', title: '净流入速度', kinds: ['flow'], unit: '亿/分钟',
  windowed: true, paired: false, axis: { baseline: 0, suffix: '', bars: true },
}
export function quoteGroups(title: string, unit: string, decimals = 2): Group[] {
  return [
    {
      id: 'price', title, decimals, kinds: ['above', 'below'], unit, windowed: false, paired: false,
      axis: { suffix: '' }, initial: price => price?.toFixed(decimals) ?? '',
      invalid: '请输入穿越阈值', previewTitle: replayTitle,
    },
    daily, speed,
  ]
}

// A lower price is still positive. Only percentage losses and outflows invert the axis.
const up = { down: false, sign: 1, color: 'var(--up)' }
const down = { down: true, sign: -1, color: 'var(--down)' }
export const directions = {
  above: { label: '上穿', limits: [up] },
  below: { label: '下穿', limits: [{ ...down, sign: 1 }] },
  gain: { label: '当日涨幅', limits: [up] },
  loss: { label: '当日跌幅', limits: [down] },
  rise: { label: '涨幅', limits: [up] },
  fall: { label: '跌幅', limits: [down] },
  flow: { label: flow.title, limits: [up, down] },
} satisfies Record<Kind, { label: string; limits: typeof up[] }>

export function limits({ kind, threshold }: ThresholdRule) {
  return directions[kind].limits.map(side => ({
    kind, ...side, value: threshold * side.sign,
  }))
}

export type Field = { kind: Kind; text?: string; active: boolean }
export type Fields = { mode: 'pair'; linked: boolean; inputs: Field[] }
  | { mode: 'single'; inputs: [Field] }

export function initialFields(group: Group, editing?: ThresholdRule): Fields {
  if (editing) return { mode: 'single', inputs: [{ kind: editing.kind, active: true, text: String(editing.threshold) }] }
  if (group.paired) return { mode: 'pair', linked: true, inputs: group.kinds.map(kind => ({ kind, active: true })) }
  return { mode: 'single', inputs: [{ kind: group.kinds[0], active: true }] }
}

export function changeThreshold(fields: Fields, kind: Kind, text: string): Fields {
  if (fields.mode === 'single') return { mode: 'single', inputs: [{ kind, active: true, text }] }
  return { ...fields, inputs: fields.inputs.map(input => fields.linked || input.kind === kind ? { ...input, text } : input) }
}

export function toggleDirection(fields: Extract<Fields, { mode: 'pair' }>, kind: Kind): Fields {
  const inputs = fields.inputs.map(input => input.kind === kind ? { ...input, active: !input.active } : input)
  return { ...fields, inputs }
}

export function toggleLink(fields: Extract<Fields, { mode: 'pair' }>): Fields {
  if (fields.linked) return { ...fields, linked: false }
  const source = fields.inputs.find(input => input.active) ?? fields.inputs[0]!
  return { ...fields, linked: true, inputs: fields.inputs.map(input => ({ ...input, text: source.text })) }
}

export function draftError(group: Group, draft: ThresholdRule[]) {
  if (!draft.length) return '请选择报警方向'
  const { minutes } = draft[0]!
  if (group.windowed && (!Number.isInteger(minutes) || minutes < 1 || minutes > 60)) return '请填写有效的报警条件'
  if (draft.some(rule => !(rule.threshold > 0))) return group.invalid
}

function belongsTo(rule: Rule, group: Group): rule is ThresholdRule {
  return group.kinds.some(kind => kind === rule.kind)
}

export function rulesForTarget(rules: Rule[], symbol: string, groups: Group[]) {
  const rows: { rule: ThresholdRule; group: Group }[] = []
  for (const rule of rules) {
    if (rule.symbol !== symbol) continue
    for (const group of groups) {
      if (!belongsTo(rule, group)) continue
      rows.push({ rule, group })
      break
    }
  }
  return rows
}
