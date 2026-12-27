import { AlertBook, flipRuleLabel, ruleKey, ruleKinds, ruleSpecs, validWindow, type Rule, type RuleKind } from './alert-book.ts'
import { breakoutMinutes } from './alert-constants.ts'
import { periodLabel, periods, type BreakoutKind, type Period } from './breakout.ts'
import { priceDecimals } from './stock-catalog.ts'
import { isObject } from './storage.ts'
import { capabilities, type Target } from './target-catalog.ts'

type Toggle = { [K in RuleKind]: typeof ruleSpecs[K]['batch'] extends 'toggle' ? K : never }[RuleKind]
type Kind = Toggle | 'custom'
const toggles = ruleKinds.filter((kind): kind is Toggle => ruleSpecs[kind].batch === 'toggle')
  .map(kind => ({ kind, label: ruleSpecs[kind].label }))
export const breakoutColumns = toggles.filter((item): item is { kind: BreakoutKind; label: string } =>
  ruleSpecs[item.kind].daily)
type Selection = { target: Target; kind: Kind }

function columnFor({ kind }: Rule) {
  const batch = ruleSpecs[kind].batch
  return batch === 'toggle' ? kind : batch
}

export function setAlerts(rules: Rule[], targets: Selection[], enabled: boolean) {
  const changes = new Map(targets.map(item => [item.target.symbol + ':' + item.kind, item]))
  const next: Rule[] = []
  for (const rule of rules) {
    const kind = columnFor(rule)
    const key = rule.target.symbol + ':' + kind
    if (!changes.has(key)) {
      next.push(rule)
      continue
    }
    if (kind !== 'custom') changes.delete(key)
    if (kind === 'anomaly' && enabled && !rule.excludedTypes?.length) continue
    if (!enabled && kind !== 'custom' && kind !== 'anomaly' && !rule.periods) continue
    next.push(rule.enabled === enabled ? rule : { ...rule, enabled })
  }
  for (const { target, kind } of changes.values()) {
    if (kind === 'custom' || (kind === 'anomaly' ? enabled : !enabled)) continue
    next.push({ id: kind + '-' + target.symbol, target, kind, enabled, threshold: 0, minutes: breakoutMinutes })
  }
  return next
}

export function togglePeriod(rules: Rule[], target: Target, kind: BreakoutKind, period: Period) {
  const saved = rules.find(rule => rule.target.symbol === target.symbol && rule.kind === kind)
  const active = saved?.enabled ? saved.periods ?? [1] : []
  const selected = periods.filter(day => active.includes(day) !== (day === period))
  if (!selected.length) return rules.filter(rule => rule !== saved)
  return setAlerts(rules, [{ target, kind }], true).map(rule =>
    rule.target.symbol === target.symbol && rule.kind === kind
      ? { ...rule, periods: selected.at(-1) === 1 ? undefined : selected } : rule)
}

export type BatchScopeKey = 'market' | 'index' | 'stock' | 'etf'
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

export type BatchScope = {
  key: BatchScopeKey
  title: string
  rows: BatchRow[]
}

function positive(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
}

function validPeriods(value: unknown): value is Period[] {
  return Array.isArray(value) && value.length > 0 &&
    value.every(day => periods.includes(day)) && new Set(value).size === value.length
}

function validSpeed(value: unknown): value is SpeedThreshold {
  return isObject(value) && Object.keys(value).length === 2 &&
    validWindow(value.minutes) && positive(value.threshold)
}

const recipeKeys = new Set(['anomaly', 'flip', 'newHigh', 'newLow', 'gain', 'loss', 'rise', 'fall'])

export function isBatchRecipe(value: unknown): value is BatchRecipe {
  if (!isObject(value)) return false
  for (const key of Object.keys(value)) {
    if (!recipeKeys.has(key)) return false
  }
  if (value.anomaly !== undefined && typeof value.anomaly !== 'boolean') return false
  if (value.flip !== undefined && typeof value.flip !== 'boolean') return false
  if (value.newHigh !== undefined && !validPeriods(value.newHigh)) return false
  if (value.newLow !== undefined && !validPeriods(value.newLow)) return false
  if (value.gain !== undefined && !positive(value.gain)) return false
  if (value.loss !== undefined && !positive(value.loss)) return false
  if (value.rise !== undefined && !validSpeed(value.rise)) return false
  if (value.fall !== undefined && !validSpeed(value.fall)) return false
  return true
}

export function hasBatchRecipe(recipe: BatchRecipe) {
  return recipe.anomaly !== undefined || recipe.flip !== undefined ||
    !!recipe.newHigh?.length || !!recipe.newLow?.length ||
    recipe.gain !== undefined || recipe.loss !== undefined ||
    recipe.rise !== undefined || recipe.fall !== undefined
}

function formatBreakoutPeriods(days: readonly Period[] | undefined, suffix: '高' | '低') {
  const list = days?.length ? days : [1 as Period]
  return list.map(periodLabel).join('/') + suffix
}

export function formatRecipeSummary(recipe: BatchRecipe) {
  const parts: string[] = []
  if (recipe.newHigh?.length) parts.push(formatBreakoutPeriods(recipe.newHigh, '高'))
  if (recipe.newLow?.length) parts.push(formatBreakoutPeriods(recipe.newLow, '低'))
  if (recipe.flip) parts.push(ruleSpecs.flip.label)
  if (recipe.gain !== undefined) parts.push(`日涨 ${recipe.gain}%`)
  if (recipe.loss !== undefined) parts.push(`日跌 ${recipe.loss}%`)
  if (recipe.rise !== undefined) parts.push(`${recipe.rise.minutes}分涨 ${recipe.rise.threshold}%`)
  if (recipe.fall !== undefined) parts.push(`${recipe.fall.minutes}分跌 ${recipe.fall.threshold}%`)
  if (recipe.anomaly === false) parts.push('关异动')
  else if (recipe.anomaly === true) parts.push('异动')
  return parts
}

function chipForRule(rule: Rule, anomalyTotal: number, watched: boolean): RuleChip {
  const { id, target, kind, enabled, threshold, minutes } = rule
  const chip = { id, target, kind, enabled, rule, removable: true, label: ruleSpecs[kind].label }
  switch (kind) {
    case 'above':
    case 'below':
      return { ...chip, value: threshold.toFixed(priceDecimals(target.kind)), tone: kind === 'above' ? 'up' : 'down' }
    case 'gain':
    case 'loss':
      return { ...chip, label: kind === 'gain' ? '日涨' : '日跌', value: `${threshold}%`, tone: kind === 'gain' ? 'up' : 'down' }
    case 'rise':
    case 'fall':
      return { ...chip, label: minutes + (kind === 'rise' ? '分涨' : '分跌'), value: `${threshold}%`, tone: kind === 'rise' ? 'up' : 'down' }
    case 'flow':
      return { ...chip, label: `${minutes}分流速`, value: `${threshold}亿/分` }
    case 'newHigh':
    case 'newLow': {
      const high = kind === 'newHigh'
      const label = target.kind === 'breadth' ? '上涨' + chip.label : formatBreakoutPeriods(rule.periods, high ? '高' : '低')
      return { ...chip, label, tone: high ? 'up' : 'down' }
    }
    case 'flip':
      return { ...chip, label: flipRuleLabel(target) }
    case 'anomaly': {
      const excluded = rule.excludedTypes?.length ?? 0
      const value = excluded ? `${Math.max(0, anomalyTotal - excluded)}/${anomalyTotal}` : undefined
      return { ...chip, value, removable: !watched }
    }
  }
}

const editorOrder = { price: 0, daily: 1, speed: 2, flow: 2, breakout: 3, anomaly: 4 }

function ruleOrder(rule: Rule) {
  return editorOrder[ruleSpecs[rule.kind].editor]
}

export function targetRuleChips(book: AlertBook, target: Target, watched: boolean, anomalyTotal: number): RuleChip[] {
  const saved = book.bySymbol.get(target.symbol) ?? []
  const chips = saved.toSorted((a, b) => ruleOrder(a) - ruleOrder(b))
    .filter(rule => rule.kind !== 'anomaly' || anomalyTotal > 0)
    .map(rule => chipForRule(rule, anomalyTotal, watched))

  if (watched && anomalyTotal > 0 && capabilities(target).supportsAnomaly && !book.anomalies.has(target.symbol)) {
    chips.push({
      id: 'anomaly-' + target.symbol, target, kind: 'anomaly', label: '异动',
      enabled: true, removable: false,
    })
  }
  return chips
}

export function batchScopes(book: AlertBook, anomalyTotal: number): BatchScope[] {
  const { catalog } = book
  const securities = [...catalog.securities.values()]

  function scope(key: BatchScopeKey, title: string, targets: readonly Target[]): BatchScope {
    const rows = targets.map(target => {
      const watched = catalog.watched.has(target.symbol)
      const chips = targetRuleChips(book, target, watched, anomalyTotal)
      return { target, watched, chips, configured: chips.some(chip => chip.kind !== 'anomaly') }
    })
    return { key, title, rows }
  }

  return [
    scope('market', '大盘', catalog.market),
    scope('index', '指数', catalog.indexes),
    scope('stock', '个股', securities.filter(item => item.kind === 'stock')),
    scope('etf', 'ETF', securities.filter(item => item.kind === 'etf')),
  ].filter(scope => scope.rows.length > 0)
}

export function toggleRuleChip(rules: Rule[], chip: RuleChip, watched: boolean): Rule[] {
  const nextEnabled = !chip.enabled
  if (chip.kind === 'anomaly') {
    const saved = chip.rule
    const rest = rules.filter(item => item !== saved)
    if (nextEnabled === watched && !saved?.excludedTypes?.length) return rest
    return [...rest, {
      id: saved?.id ?? 'anomaly-' + chip.target.symbol,
      target: chip.target,
      kind: 'anomaly',
      enabled: nextEnabled,
      ...(saved?.excludedTypes?.length ? { excludedTypes: saved.excludedTypes } : {}),
      threshold: 0,
      minutes: breakoutMinutes,
    }]
  }
  if (!chip.rule) return rules
  return rules.map(item => item === chip.rule ? { ...item, enabled: nextEnabled } : item)
}

export function removeRuleChip(rules: Rule[], chip: RuleChip, watched: boolean): Rule[] {
  if (chip.kind === 'anomaly') {
    const rest = rules.filter(item => !(item.kind === 'anomaly' && item.target.symbol === chip.target.symbol))
    if (!watched) return rest
    return [...rest, {
      id: chip.rule?.id ?? 'anomaly-' + chip.target.symbol,
      target: chip.target,
      kind: 'anomaly',
      enabled: false,
      threshold: 0,
      minutes: breakoutMinutes,
    }]
  }
  if (!chip.rule) return rules
  return rules.filter(item => item !== chip.rule)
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

export function applyBatchRecipe(
  rules: Rule[],
  targets: readonly Target[],
  recipe: BatchRecipe,
  mode: BatchMode,
  watchedSymbols?: ReadonlySet<string>,
): Rule[] {
  if (!targets.length || !hasBatchRecipe(recipe)) return rules

  const targetMap = new Map(targets.map(target => [target.symbol, target]))
  const usedIds = new Set(rules.map(rule => rule.id))

  const anomalies = new Map<string, Rule>()
  const next: Rule[] = []
  for (const rule of rules) {
    const target = targetMap.get(rule.target.symbol)
    if (!target) next.push(rule)
    else if (rule.kind === 'anomaly' && recipe.anomaly !== undefined) anomalies.set(target.symbol, rule)
    else {
      const kept = keepRule(rule, target, recipe, mode)
      if (kept) next.push(kept)
    }
  }

  // A watched stock has an implicit anomaly alert. Only store overrides and filters.
  if (recipe.anomaly !== undefined) {
    const enabled = mode !== 'remove' && recipe.anomaly
    for (const target of targets) {
      if (!ruleSpecs.anomaly.supports(target)) continue
      const saved = mode === 'remove' ? undefined : anomalies.get(target.symbol)
      const excludedTypes = saved?.excludedTypes
      if (enabled === (watchedSymbols?.has(target.symbol) ?? true) && !excludedTypes?.length) continue
      next.push({
        id: saved?.id ?? uniqueId(usedIds, 'anomaly-' + target.symbol),
        target, kind: 'anomaly', enabled, threshold: 0, minutes: breakoutMinutes,
        ...(excludedTypes?.length && { excludedTypes }),
      })
    }
  }
  if (mode === 'remove') return next

  const positions = new Map(next.map((rule, index) => [ruleKey(rule), index]))
  for (const target of targets) {
    for (const candidate of recipeRules(target, recipe)) {
      const key = ruleKey(candidate)
      const index = positions.get(key)
      if (index === undefined) {
        candidate.id = uniqueId(usedIds, candidate.id)
        positions.set(key, next.length)
        next.push(candidate)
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

function keepRule(rule: Rule, target: Target, recipe: BatchRecipe, mode: BatchMode) {
  if (mode === 'append') return rule
  const { kind } = rule
  switch (kind) {
    case 'newHigh':
    case 'newLow': {
      const days = recipe[kind]
      if (!days?.length) return rule
      if (mode === 'replace') return filterPeriodsForTarget(target, days).length ? undefined : rule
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
  for (const kind of ['gain', 'loss', 'rise', 'fall'] as const) {
    const value = recipe[kind]
    if (value === undefined || !ruleSpecs[kind].supports(target)) continue
    const { threshold, minutes } = typeof value === 'number' ? { threshold: value, minutes: 1 } : value
    const id = `${kind}-${target.symbol}-${minutes}m-${threshold}`
    rules.push({ id, target, kind, enabled: true, threshold, minutes })
  }
  return rules
}

export function setTargetsEnabled(
  rules: Rule[],
  targets: readonly Target[],
  enabled: boolean,
  watchedSymbols: ReadonlySet<string>,
): Rule[] {
  const symbols = new Set(targets.map(target => target.symbol))
  const seenAnomaly = new Set<string>()
  const next: Rule[] = []
  for (const rule of rules) {
    if (!symbols.has(rule.target.symbol)) {
      next.push(rule)
      continue
    }
    if (rule.kind === 'anomaly') {
      seenAnomaly.add(rule.target.symbol)
      if (enabled && watchedSymbols.has(rule.target.symbol) && !rule.excludedTypes?.length) continue
    }
    next.push(rule.enabled === enabled ? rule : { ...rule, enabled })
  }
  if (!enabled) {
    for (const target of targets) {
      if (watchedSymbols.has(target.symbol) && capabilities(target).supportsAnomaly && !seenAnomaly.has(target.symbol)) {
        next.push({
          id: 'anomaly-' + target.symbol,
          target, kind: 'anomaly', enabled: false, threshold: 0, minutes: breakoutMinutes,
        })
      }
    }
  }
  return next
}

export function clearTargetsRules(
  rules: Rule[],
  targets: readonly Target[],
  watchedSymbols: ReadonlySet<string>,
): Rule[] {
  const symbols = new Set(targets.map(target => target.symbol))
  const next = rules.filter(rule => !symbols.has(rule.target.symbol))
  for (const target of targets) {
    if (watchedSymbols.has(target.symbol) && capabilities(target).supportsAnomaly) {
      next.push({
        id: 'anomaly-' + target.symbol,
        target, kind: 'anomaly', enabled: false, threshold: 0, minutes: breakoutMinutes,
      })
    }
  }
  return next
}
