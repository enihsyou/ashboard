import { copy } from '../copy.ts'
import {
  breakoutColumns,
  flipRuleLabel,
  positive,
  ruleKey,
  ruleSpecs,
  usesWindow,
  validPeriods,
  validWindow,
  type AlertBook,
  type Rule,
  type RuleKind,
} from './alert-book.ts'
import { breakoutMinutes } from './alert-constants.ts'
import { breakoutPeriodsLabel, periods, targetBreakoutLabel, type BreakoutKind, type Period } from './breakout.ts'
import { priceDecimals } from '../securities/security-catalog.ts'
import { isObject } from '../storage.ts'
import { availableTypes } from './anomaly-types.ts'
import { capabilities, targetScopes, type Target, type TargetCapabilities, type TargetScope } from './target-catalog.ts'

export function toggleDay(list: readonly Period[], day: Period) {
  return periods.filter(item => list.includes(item) !== (item === day))
}

export type BreakoutChange = { kind: 'flip' } | { kind: BreakoutKind; period: Period }

/** 切换单个方向的突破周期，取消最后一个周期会删除该规则。暂停的规则按未选处理。 */
export function toggleBreakout(rules: Rule[], target: Target, change: BreakoutChange) {
  const { kind } = change
  const index = rules.findIndex(rule => rule.target.symbol === target.symbol && rule.kind === kind)
  const saved = rules[index]
  const id = saved?.id ?? uniqueId(new Set(rules.map(rule => rule.id)), `${kind}-${target.symbol}`)
  let next: Rule = { id, target, kind, enabled: true, threshold: 0, minutes: breakoutMinutes }
  if (change.kind === 'flip') {
    if (saved?.enabled) return rules.toSpliced(index, 1)
  } else {
    const selected = saved?.enabled ? (saved.periods ?? [1]) : []
    const days = toggleDay(selected, change.period)
    if (!days.length) return rules.toSpliced(index, 1)
    next = withPeriods(next, days)
  }
  return saved ? rules.with(index, next) : [...rules, next]
}

export type BatchMode = 'append' | 'replace' | 'remove'

export type SpeedThreshold = { minutes: number; threshold: number }
export type BatchRecipe = {
  anomaly?: boolean
  flip?: boolean
  newHigh?: Period[]
  newLow?: Period[]
  gain?: number
  loss?: number
  rise?: SpeedThreshold
  fall?: SpeedThreshold
}

export type RuleChip = {
  id: string
  target: Target
  kind: RuleKind
  label: string
  value?: string
  tone?: 'up' | 'down'
  enabled: boolean
  removable: boolean
  rule?: Rule
}

export type BatchRow = {
  target: Target
  watched: boolean
  chips: RuleChip[]
  configured: boolean
}

export type BatchScope = TargetCapabilities & {
  key: TargetScope
  title: string
  rows: BatchRow[]
}

function validSpeed(value: unknown): value is SpeedThreshold {
  return isObject(value) && Object.keys(value).length === 2 && validWindow(value.minutes) && positive(value.threshold)
}

const isBoolean = (value: unknown) => typeof value === 'boolean'
const recipeFields = {
  anomaly: isBoolean,
  flip: isBoolean,
  newHigh: validPeriods,
  newLow: validPeriods,
  gain: positive,
  loss: positive,
  rise: validSpeed,
  fall: validSpeed,
} satisfies Record<keyof BatchRecipe, (value: unknown) => boolean>

export function isBatchRecipe(value: unknown): value is BatchRecipe {
  if (!isObject(value)) return false
  return Object.entries(value).every(
    ([key, field]) => Object.hasOwn(recipeFields, key) && (field === undefined || recipeFields[key as keyof BatchRecipe](field)),
  )
}

/** 判断批量模板是否包含操作。显式关闭异动也算一项，空周期列表不算。 */
export function hasBatchRecipe(recipe: BatchRecipe) {
  return Object.values(recipe).some(value => (Array.isArray(value) ? value.length > 0 : value !== undefined))
}

export const thresholds = [
  { kind: 'gain', caption: '日涨', name: ruleSpecs.gain.label, tone: 'up' },
  { kind: 'loss', caption: '日跌', name: ruleSpecs.loss.label, tone: 'down' },
  { kind: 'rise', caption: '分涨', name: copy.riseSpeed, tone: 'up' },
  { kind: 'fall', caption: '分跌', name: copy.fallSpeed, tone: 'down' },
] as const
export type ThresholdKind = (typeof thresholds)[number]['kind']

function thresholdText(kind: ThresholdKind, threshold: number, minutes?: number) {
  const { caption, tone } = thresholds.find(field => field.kind === kind)!
  const label = usesWindow(ruleSpecs[kind].editor) ? `${minutes}${caption}` : caption
  return { label, tone, value: `${threshold}%` }
}

export function formatRecipeSummary(recipe: BatchRecipe) {
  const parts: string[] = []
  for (const { kind } of breakoutColumns) {
    if (recipe[kind]?.length) parts.push(breakoutPeriodsLabel(kind, recipe[kind]))
  }
  if (recipe.flip) parts.push(ruleSpecs.flip.label)
  for (const { kind } of thresholds) {
    const field = recipe[kind]
    if (field === undefined) continue
    const { label, value } = typeof field === 'number' ? thresholdText(kind, field) : thresholdText(kind, field.threshold, field.minutes)
    parts.push(`${label} ${value}`)
  }
  if (recipe.anomaly !== undefined) parts.push(recipe.anomaly ? ruleSpecs.anomaly.label : '关异动')
  return parts
}

function chipForRule(rule: Rule, hidden: readonly string[], watched: boolean): RuleChip {
  const { id, target, kind, enabled, threshold, minutes } = rule
  const chip = { id, target, kind, enabled, rule, removable: true, label: ruleSpecs[kind].label }
  switch (kind) {
    case 'above':
    case 'below':
      return { ...chip, value: threshold.toFixed(priceDecimals(target.kind)), tone: kind === 'above' ? 'up' : 'down' }
    case 'gain':
    case 'loss':
    case 'rise':
    case 'fall':
      return { ...chip, ...thresholdText(kind, threshold, minutes) }
    case 'flow':
      return { ...chip, label: `${minutes}分流速`, value: `${threshold}亿/分` }
    case 'newHigh':
    case 'newLow': {
      const title = target.kind === 'breadth' ? chip.label : breakoutPeriodsLabel(kind, rule.periods)
      return { ...chip, label: targetBreakoutLabel(target, title), tone: kind === 'newHigh' ? 'up' : 'down' }
    }
    case 'flip':
      return { ...chip, label: flipRuleLabel(target) }
    case 'anomaly': {
      const { total, count } = availableTypes(hidden, rule.excludedTypes)
      const value = count === total ? undefined : `${count}/${total}`
      return { ...chip, value, removable: !watched }
    }
  }
}

const editorOrder = { price: 0, daily: 1, speed: 2, flow: 2, breakout: 3, anomaly: 4 }

function ruleOrder(rule: Rule) {
  return editorOrder[ruleSpecs[rule.kind].editor]
}

export function batchScopes(book: AlertBook, hidden: readonly string[]): BatchScope[] {
  const { catalog } = book
  const showAnomalies = availableTypes(hidden).total > 0

  function row(target: Target): BatchRow {
    const { symbol } = target
    const watched = catalog.watched.has(symbol)
    const saved = book.bySymbol.get(symbol) ?? []
    const chips = saved
      .toSorted((a, b) => ruleOrder(a) - ruleOrder(b))
      .filter(rule => rule.kind !== 'anomaly' || showAnomalies)
      .map(rule => chipForRule(rule, hidden, watched))
    if (showAnomalies && watched && capabilities(target).supportsAnomaly && !book.anomalies.has(symbol)) {
      chips.push({
        id: `anomaly-${symbol}`,
        target,
        kind: 'anomaly',
        label: ruleSpecs.anomaly.label,
        enabled: true,
        removable: false,
      })
    }
    return { target, watched, chips, configured: chips.some(chip => chip.kind !== 'anomaly') }
  }

  return targetScopes
    .map(scope => {
      const { supportsDailyBreakout, supportsAnomaly } = capabilities(scope.key)
      return { ...scope, rows: catalog[scope.key].map(row), supportsDailyBreakout, supportsAnomaly: supportsAnomaly && showAnomalies }
    })
    .filter(scope => scope.rows.length > 0)
}

export function toggleRuleChip(book: AlertBook, chip: RuleChip) {
  const { rule, target } = chip
  const enabled = !chip.enabled
  if (chip.kind === 'anomaly') {
    return RuleBatch.selected(book, [target]).setAnomaly({ enabled, excludedTypes: rule?.excludedTypes })
  }
  return book.rules.map(item => (item === rule ? { ...item, enabled } : item))
}

export function removeRuleChip(book: AlertBook, chip: RuleChip) {
  return book.rules.filter(item => item !== chip.rule)
}

function withPeriods(rule: Rule, days: readonly Period[]): Rule {
  const next = { ...rule }
  const ordered = periods.filter(day => days.includes(day))
  if (ordered.at(-1) === 1) delete next.periods
  else next.periods = ordered
  return next
}

function uniqueId(used: Set<string>, base: string) {
  let candidate = base
  let seq = 2
  while (used.has(candidate)) {
    candidate = `${base}-${seq++}`
  }
  used.add(candidate)
  return candidate
}

function filterPeriodsForTarget(target: Target, days: readonly Period[]): Period[] {
  if (capabilities(target).supportsDailyBreakout) return periods.filter(day => days.includes(day))
  return days.includes(1) ? [1] : []
}

type AnomalySettings = { enabled: boolean; excludedTypes?: string[] }
type AnomalyAction = 'enable' | 'resume' | 'pause' | 'remove' | AnomalySettings

/** 批量编辑选中标的，返回完整规则列表。追加时去重，替换时保留价格穿越规则。 */
export class RuleBatch {
  private readonly rules: Rule[]
  private readonly targets: Map<string, Target>
  private readonly watched: ReadonlyMap<string, Target>

  private constructor(rules: Rule[], targets: readonly Target[], watched?: ReadonlyMap<string, Target>) {
    this.rules = rules
    this.targets = new Map(targets.map(target => [target.symbol, target]))
    this.watched = watched ?? this.targets
  }

  static selected(book: AlertBook, targets: readonly Target[]) {
    return new RuleBatch(book.rules, targets, book.catalog.watched)
  }

  static addWatches(rules: Rule[], added: readonly Target[], template: BatchRecipe) {
    return new RuleBatch(rules, added).apply(template, 'append')
  }

  setEnabled(enabled: boolean) {
    return this.edit(rule => (rule.enabled === enabled ? rule : { ...rule, enabled }), enabled ? 'resume' : 'pause')
  }

  setAnomaly(settings: AnomalySettings) {
    return this.edit(rule => rule, settings)
  }

  clear() {
    return this.edit(() => undefined, 'remove')
  }

  apply(recipe: BatchRecipe, mode: BatchMode) {
    if (!this.targets.size || !hasBatchRecipe(recipe)) return this.rules
    const next = this.edit(rule => keepRule(rule, recipe, mode), anomalyAction(recipe, mode))
    if (mode === 'remove') return next
    return mergeRules(next, this.targets.values(), recipe)
  }

  private edit(change: (rule: Rule) => Rule | undefined, action?: AnomalyAction) {
    const next: Rule[] = []
    const overrides = new Map<string, Rule>()
    for (const rule of this.rules) {
      const { symbol } = rule.target
      if (!this.targets.has(symbol)) {
        next.push(rule)
        continue
      }
      if (action && rule.kind === 'anomaly') {
        overrides.set(symbol, rule)
        continue
      }
      const kept = change(rule)
      if (kept) next.push(kept)
    }
    if (!action) return next

    const used = new Set(this.rules.map(rule => rule.id))
    for (const target of this.targets.values()) {
      if (!ruleSpecs.anomaly.supports(target)) continue
      const saved = overrides.get(target.symbol)
      const watched = this.watched.has(target.symbol)
      const override = anomalyOverride(action, target, watched, saved, used)
      if (override) next.push(override)
    }
    return next
  }
}

function anomalyAction(recipe: BatchRecipe, mode: BatchMode): AnomalyAction | undefined {
  if (recipe.anomaly === undefined) return
  if (mode === 'remove') return 'remove'
  return recipe.anomaly ? 'enable' : 'pause'
}

function anomalyOverride(
  action: AnomalyAction,
  target: Target,
  watched: boolean,
  saved: Rule | undefined,
  used: Set<string>,
): Rule | undefined {
  // Watches default to enabled. Detached stocks need an explicit rule even while paused.
  if (action === 'remove' && !watched) return
  if (!watched && !saved && (action === 'resume' || action === 'pause')) return
  const { enabled, excludedTypes } =
    typeof action === 'object'
      ? action
      : {
          enabled: action === 'enable' || action === 'resume',
          excludedTypes: action === 'remove' ? undefined : saved?.excludedTypes,
        }
  if (watched && enabled && !excludedTypes?.length) return
  const id = saved?.id ?? uniqueId(used, `anomaly-${target.symbol}`)
  return {
    id,
    target,
    kind: 'anomaly',
    enabled,
    threshold: 0,
    minutes: breakoutMinutes,
    ...(excludedTypes?.length && { excludedTypes }),
  }
}

function mergeRules(next: Rule[], targets: Iterable<Target>, recipe: BatchRecipe) {
  const used = new Set(next.map(rule => rule.id))
  const positions = new Map(next.map((rule, index) => [ruleKey(rule), index]))
  for (const target of targets) {
    for (const candidate of recipeRules(target, recipe)) {
      const key = ruleKey(candidate)
      const index = positions.get(key)
      if (index === undefined) {
        next.push({ ...candidate, id: uniqueId(used, candidate.id) })
        continue
      }
      const saved = next[index]!
      const enabled = saved.enabled ? saved : { ...saved, enabled: true }
      next[index] = ruleSpecs[candidate.kind].daily
        ? withPeriods(enabled, [...(saved.periods ?? [1]), ...(candidate.periods ?? [1])])
        : enabled
    }
  }
  return next
}

function keepRule(rule: Rule, recipe: BatchRecipe, mode: BatchMode) {
  if (mode === 'append') return rule
  const { kind } = rule
  switch (kind) {
    case 'newHigh':
    case 'newLow': {
      const days = recipe[kind]
      if (!days?.length) return rule
      if (mode === 'replace') return filterPeriodsForTarget(rule.target, days).length ? undefined : rule
      const remaining = (rule.periods ?? [1]).filter(day => !days.includes(day))
      return remaining.length ? withPeriods(rule, remaining) : undefined
    }
    case 'flip':
      return recipe.flip ? undefined : rule
    case 'gain':
    case 'loss':
    case 'rise':
    case 'fall':
      return recipe[kind] === undefined ? rule : undefined
    default:
      return rule
  }
}

function recipeRules(target: Target, recipe: BatchRecipe) {
  const rules: Rule[] = []
  const base = { target, enabled: true, threshold: 0, minutes: breakoutMinutes }
  for (const { kind } of breakoutColumns) {
    const days = filterPeriodsForTarget(target, recipe[kind] ?? [])
    if (days.length) rules.push(withPeriods({ ...base, kind, id: kind + '-' + target.symbol }, days))
  }
  if (recipe.flip) rules.push({ ...base, kind: 'flip', id: 'flip-' + target.symbol })
  for (const { kind } of thresholds) {
    const value = recipe[kind]
    if (value === undefined || !ruleSpecs[kind].supports(target)) continue
    const { threshold, minutes } = typeof value === 'number' ? { threshold: value, minutes: 1 } : value
    const id = `${kind}-${target.symbol}-${minutes}m-${threshold}`
    rules.push({ id, target, kind, enabled: true, threshold, minutes })
  }
  return rules
}
