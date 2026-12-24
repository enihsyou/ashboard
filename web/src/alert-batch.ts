import { AlertBook, ruleKey, ruleKinds, ruleSpecs, validWindow, type Rule, type RuleKind } from './alert-book.ts'
import { breakoutMinutes } from './alert-constants.ts'
import { periodLabel, periods, type BreakoutKind, type Period } from './breakout.ts'
import { priceDecimals } from './stock-catalog.ts'
import { isObject } from './storage.ts'
import { breadthFlip, capabilities, type Target } from './target-catalog.ts'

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
    if (!changes.has(key) || rule.kind === 'etf') {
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
  toggleable: boolean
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

function flipLabel(target: Target) {
  if (target.symbol === 'breadth') return '涨跌反超'
  if (target.kind === 'funding') return '正负反转'
  return '涨跌'
}

export function formatRecipeSummary(recipe: BatchRecipe) {
  const parts: string[] = []
  if (recipe.newHigh?.length) parts.push(formatBreakoutPeriods(recipe.newHigh, '高'))
  if (recipe.newLow?.length) parts.push(formatBreakoutPeriods(recipe.newLow, '低'))
  if (recipe.flip) parts.push('涨跌')
  if (recipe.gain !== undefined) parts.push(`日涨 ${recipe.gain}%`)
  if (recipe.loss !== undefined) parts.push(`日跌 ${recipe.loss}%`)
  if (recipe.rise !== undefined) parts.push(`${recipe.rise.minutes}分涨 ${recipe.rise.threshold}%`)
  if (recipe.fall !== undefined) parts.push(`${recipe.fall.minutes}分跌 ${recipe.fall.threshold}%`)
  if (recipe.anomaly === false) parts.push('关异动')
  else if (recipe.anomaly === true) parts.push('异动')
  return parts
}

function chipForRule(rule: Rule, anomalyTotal: number, watched: boolean): RuleChip {
  const { target, kind } = rule
  if (rule.kind === 'etf') {
    return {
      id: rule.id, target, kind, label: '放量', value: `${rule.multiplier}×`,
      enabled: true, toggleable: false, removable: true, rule,
    }
  }
  switch (rule.kind) {
    case 'above':
      return { id: rule.id, target, kind, label: '上穿', value: rule.threshold.toFixed(priceDecimals(target.kind)), tone: 'up', enabled: rule.enabled, toggleable: true, removable: true, rule }
    case 'below':
      return { id: rule.id, target, kind, label: '下穿', value: rule.threshold.toFixed(priceDecimals(target.kind)), tone: 'down', enabled: rule.enabled, toggleable: true, removable: true, rule }
    case 'gain':
      return { id: rule.id, target, kind, label: '日涨', value: `${rule.threshold}%`, tone: 'up', enabled: rule.enabled, toggleable: true, removable: true, rule }
    case 'loss':
      return { id: rule.id, target, kind, label: '日跌', value: `${rule.threshold}%`, tone: 'down', enabled: rule.enabled, toggleable: true, removable: true, rule }
    case 'rise':
      return { id: rule.id, target, kind, label: `${rule.minutes}分涨`, value: `${rule.threshold}%`, tone: 'up', enabled: rule.enabled, toggleable: true, removable: true, rule }
    case 'fall':
      return { id: rule.id, target, kind, label: `${rule.minutes}分跌`, value: `${rule.threshold}%`, tone: 'down', enabled: rule.enabled, toggleable: true, removable: true, rule }
    case 'flow':
      return { id: rule.id, target, kind, label: `${rule.minutes}分流速`, value: `${rule.threshold}亿/分`, enabled: rule.enabled, toggleable: true, removable: true, rule }
    case 'newHigh':
      return { id: rule.id, target, kind, label: formatBreakoutPeriods(rule.periods, '高'), tone: target.symbol === 'down' ? 'down' : 'up', enabled: rule.enabled, toggleable: true, removable: true, rule }
    case 'newLow':
      return { id: rule.id, target, kind, label: formatBreakoutPeriods(rule.periods, '低'), tone: target.symbol === 'down' ? 'up' : 'down', enabled: rule.enabled, toggleable: true, removable: true, rule }
    case 'flip':
      return { id: rule.id, target, kind, label: flipLabel(target), enabled: rule.enabled, toggleable: true, removable: true, rule }
    case 'anomaly': {
      const excluded = rule.excludedTypes?.length ?? 0
      const value = excluded && anomalyTotal > 0 ? `${Math.max(0, anomalyTotal - excluded)}/${anomalyTotal}` : undefined
      return { id: rule.id, target, kind, label: '异动', value, enabled: rule.enabled, toggleable: true, removable: !watched, rule }
    }
  }
}

function ruleOrder(kind: RuleKind) {
  switch (kind) {
    case 'above':
    case 'below':
      return 0
    case 'gain':
    case 'loss':
      return 1
    case 'rise':
    case 'fall':
    case 'flow':
      return 2
    case 'etf':
      return 3
    case 'newHigh':
    case 'newLow':
    case 'flip':
      return 4
    case 'anomaly':
      return 5
  }
}

export function targetRuleChips(book: AlertBook, target: Target, watched: boolean, anomalyTotal: number): RuleChip[] {
  const saved = book.bySymbol.get(target.symbol) ?? []
  const items = [...saved].sort((a, b) => ruleOrder(a.kind) - ruleOrder(b.kind))
  const chips: RuleChip[] = []
  let hasAnomaly = false
  for (const rule of items) {
    if (rule.kind === 'anomaly') {
      hasAnomaly = true
      if (anomalyTotal <= 0) continue
    }
    chips.push(chipForRule(rule, anomalyTotal, watched))
  }
  if (!hasAnomaly && watched && anomalyTotal > 0 && capabilities(target).supportsAnomaly) {
    chips.push({
      id: 'anomaly-' + target.symbol, target, kind: 'anomaly', label: '异动',
      enabled: true, toggleable: true, removable: false,
    })
  }
  return chips
}

export function batchScopes(book: AlertBook, anomalyTotal: number): BatchScope[] {
  const { catalog } = book
  const watched = [...catalog.watched.values()]
  const detached = [...catalog.securities.values()].filter(item => !catalog.watched.has(item.symbol))

  function buildRows(list: readonly { target: Target; watched: boolean }[]): BatchRow[] {
    return list.map(({ target, watched }) => {
      const chips = targetRuleChips(book, target, watched, anomalyTotal)
      const configured = chips.some(chip => chip.kind !== 'anomaly')
      return { target, watched, chips, configured }
    })
  }

  const stocks = [
    ...watched.filter(item => item.kind === 'stock').map(target => ({ target, watched: true })),
    ...detached.filter(item => item.kind === 'stock').map(target => ({ target, watched: false })),
  ]
  const etfs = [
    ...watched.filter(item => item.kind === 'etf').map(target => ({ target, watched: true })),
    ...detached.filter(item => item.kind === 'etf').map(target => ({ target, watched: false })),
  ]
  const indexes = catalog.indexes.map(target => ({ target, watched: false }))
  const market = [...catalog.market, breadthFlip].map(target => ({ target, watched: false }))

  const all: BatchScope[] = [
    { key: 'market', title: '大盘', rows: buildRows(market) },
    { key: 'index', title: '指数', rows: buildRows(indexes) },
    { key: 'stock', title: '个股', rows: buildRows(stocks) },
    { key: 'etf', title: 'ETF', rows: buildRows(etfs) },
  ]
  return all.filter(scope => scope.rows.length > 0)
}

export function toggleRuleChip(rules: Rule[], chip: RuleChip, watched: boolean): Rule[] {
  if (!chip.toggleable) return rules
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
  if (!chip.rule || chip.rule.kind === 'etf') return rules
  return rules.map(item => item === chip.rule && item.kind !== 'etf' ? { ...item, enabled: nextEnabled } : item)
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

function normalizePeriods(days: readonly Period[]): Period[] | undefined {
  const ordered = periods.filter(day => days.includes(day))
  if (!ordered.length) return undefined
  return ordered.length === 1 && ordered[0] === 1 ? undefined : ordered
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

  // First pass: remove or update existing rules on selected targets.
  const replaceKinds = new Set<RuleKind>()
  if (mode === 'replace' || mode === 'remove') {
    if (recipe.gain !== undefined) replaceKinds.add('gain')
    if (recipe.loss !== undefined) replaceKinds.add('loss')
    if (recipe.rise !== undefined) replaceKinds.add('rise')
    if (recipe.fall !== undefined) replaceKinds.add('fall')
    if (recipe.flip) replaceKinds.add('flip')
    if (recipe.newHigh?.length) replaceKinds.add('newHigh')
    if (recipe.newLow?.length) replaceKinds.add('newLow')
  }

  let next: Rule[] = []
  for (const rule of rules) {
    const target = targetMap.get(rule.target.symbol)
    if (!target) {
      next.push(rule)
      continue
    }
    if (mode === 'remove') {
      if (rule.kind === 'newHigh' && recipe.newHigh?.length) {
        const remaining = (rule.periods ?? [1]).filter(day => !recipe.newHigh!.includes(day))
        if (remaining.length) {
          const normalized = normalizePeriods(remaining)
          const { periods: _removed, ...rest } = rule
          void _removed
          next.push(normalized ? { ...rest, periods: normalized } : rest)
        }
        continue
      }
      if (rule.kind === 'newLow' && recipe.newLow?.length) {
        const remaining = (rule.periods ?? [1]).filter(day => !recipe.newLow!.includes(day))
        if (remaining.length) {
          const normalized = normalizePeriods(remaining)
          const { periods: _removed, ...rest } = rule
          void _removed
          next.push(normalized ? { ...rest, periods: normalized } : rest)
        }
        continue
      }
      if (replaceKinds.has(rule.kind)) continue
      if (rule.kind === 'anomaly' && recipe.anomaly !== undefined) continue
      next.push(rule)
      continue
    }
    if (mode === 'replace' && replaceKinds.has(rule.kind)) {
      if (rule.kind === 'newHigh' && !filterPeriodsForTarget(target, recipe.newHigh!).length) {
        next.push(rule)
        continue
      }
      if (rule.kind === 'newLow' && !filterPeriodsForTarget(target, recipe.newLow!).length) {
        next.push(rule)
        continue
      }
      continue
    }
    next.push(rule)
  }

  // Handle anomaly separately because watched stocks default to enabled without a saved row.
  if (recipe.anomaly !== undefined) {
    const desired = mode === 'remove' ? false : recipe.anomaly
    const affected = targets.filter(target => ruleSpecs.anomaly.supports(target))
    const affectedSymbols = new Set(affected.map(target => target.symbol))
    const existingBySymbol = new Map<string, Rule>()
    const kept: Rule[] = []
    for (const rule of next) {
      if (rule.kind === 'anomaly' && affectedSymbols.has(rule.target.symbol)) {
        existingBySymbol.set(rule.target.symbol, rule)
      } else {
        kept.push(rule)
      }
    }
    next = kept
    for (const target of affected) {
      const saved = existingBySymbol.get(target.symbol)
      const watched = watchedSymbols ? watchedSymbols.has(target.symbol) : true
      const excluded = mode === 'remove' ? undefined : saved?.excludedTypes
      if (desired === watched && !excluded?.length) continue
      next.push({
        id: saved?.id ?? uniqueId(usedIds, 'anomaly-' + target.symbol),
        target,
        kind: 'anomaly',
        enabled: desired,
        ...(excluded?.length ? { excludedTypes: excluded } : {}),
        threshold: 0,
        minutes: breakoutMinutes,
      })
    }
  }

  if (mode === 'remove') return next

  const existingKeys = new Map<string, number>()
  next.forEach((rule, index) => existingKeys.set(ruleKey(rule), index))

  function upsertThreshold(target: Target, kind: 'gain' | 'loss' | 'rise' | 'fall', threshold: number, minutes: number) {
    if (!ruleSpecs[kind].supports(target)) return
    const candidate: Rule = {
      id: '', target, kind, enabled: true, threshold, minutes,
    }
    const key = ruleKey(candidate)
    const found = existingKeys.get(key)
    if (found !== undefined) {
      const current = next[found]!
      if (current.kind !== 'etf' && !current.enabled) next[found] = { ...current, enabled: true }
      return
    }
    candidate.id = uniqueId(usedIds, `${kind}-${target.symbol}-${minutes}m-${threshold}`)
    existingKeys.set(key, next.length)
    next.push(candidate)
  }

  function upsertBreakout(target: Target, kind: BreakoutKind, requested: readonly Period[]) {
    if (!ruleSpecs[kind].supports(target)) return
    const valid = filterPeriodsForTarget(target, requested)
    if (!valid.length) return
    const index = next.findIndex(rule => rule.target.symbol === target.symbol && rule.kind === kind)
    if (index >= 0) {
      const current = next[index]!
      if (current.kind === 'etf') return
      const merged = mode === 'append'
        ? periods.filter(day => (current.periods ?? [1]).includes(day) || valid.includes(day))
        : valid
      const normalized = normalizePeriods(merged)
      const { periods: _old, ...rest } = current
      void _old
      next[index] = normalized ? { ...rest, enabled: true, periods: normalized } : { ...rest, enabled: true }
      return
    }
    const normalized = normalizePeriods(valid)
    next.push({
      id: uniqueId(usedIds, `${kind}-${target.symbol}`),
      target, kind, enabled: true, threshold: 0, minutes: breakoutMinutes,
      ...(normalized ? { periods: normalized } : {}),
    })
  }

  for (const target of targets) {
    if (recipe.newHigh?.length) upsertBreakout(target, 'newHigh', recipe.newHigh)
    if (recipe.newLow?.length) upsertBreakout(target, 'newLow', recipe.newLow)
    if (recipe.flip && ruleSpecs.flip.supports(target)) {
      const index = next.findIndex(rule => rule.target.symbol === target.symbol && rule.kind === 'flip')
      if (index >= 0) {
        const current = next[index]!
        if (current.kind !== 'etf' && !current.enabled) next[index] = { ...current, enabled: true }
      } else {
        next.push({
          id: uniqueId(usedIds, `flip-${target.symbol}`),
          target, kind: 'flip', enabled: true, threshold: 0, minutes: breakoutMinutes,
        })
      }
    }
    if (recipe.gain !== undefined) upsertThreshold(target, 'gain', recipe.gain, 1)
    if (recipe.loss !== undefined) upsertThreshold(target, 'loss', recipe.loss, 1)
    if (recipe.rise !== undefined) upsertThreshold(target, 'rise', recipe.rise.threshold, recipe.rise.minutes)
    if (recipe.fall !== undefined) upsertThreshold(target, 'fall', recipe.fall.threshold, recipe.fall.minutes)
  }

  return next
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
    if (!symbols.has(rule.target.symbol) || rule.kind === 'etf') {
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
