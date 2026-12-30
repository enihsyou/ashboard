import { breakoutColumns, positive, validWindow } from './alert-book.ts'
import { windowMinutes } from './alert-constants.ts'
import { thresholds, type BatchMode, type BatchRecipe, type SpeedThreshold } from './alert-batch.ts'
import type { TargetCapabilities } from './target-catalog'

function daily(value?: number) {
  return { enabled: value !== undefined, text: String(value ?? 4) }
}

function speed(value?: SpeedThreshold) {
  return {
    enabled: value !== undefined,
    text: String(value?.threshold ?? 2),
    minutes: String(value?.minutes ?? windowMinutes.initial),
  }
}

export function draftFromRecipe(recipe: BatchRecipe, defaultAnomaly = false) {
  return {
    newHigh: recipe.newHigh ?? [],
    newLow: recipe.newLow ?? [],
    flip: !!recipe.flip,
    anomaly: recipe.anomaly ?? defaultAnomaly,
    gain: daily(recipe.gain),
    loss: daily(recipe.loss),
    rise: speed(recipe.rise),
    fall: speed(recipe.fall),
  }
}

export type Draft = ReturnType<typeof draftFromRecipe>
export type Action = BatchMode | 'template'

/** 按标的能力和批量操作生成模板。新自选默认开启异动，只有明确关闭时才写入该项。 */
export function buildRecipe(draft: Draft, action: Action, scope: TargetCapabilities): { recipe?: BatchRecipe; error?: string } {
  const recipe: BatchRecipe = {}
  const { supportsDailyBreakout, supportsAnomaly } = scope
  for (const { kind } of breakoutColumns) {
    const days = supportsDailyBreakout ? draft[kind] : draft[kind].filter(day => day === 1)
    if (days.length) recipe[kind] = days
  }
  if (draft.flip) recipe.flip = true
  // New watches already receive anomalies unless the template explicitly opts out.
  if (supportsAnomaly) {
    if (action === 'template' && !draft.anomaly) recipe.anomaly = false
    if (action !== 'template' && draft.anomaly) recipe.anomaly = action !== 'remove'
  }
  const error = supportsDailyBreakout && addThresholds(recipe, draft, action)
  return error ? { error } : { recipe }
}

function addThresholds(recipe: BatchRecipe, draft: Draft, action: Action) {
  for (const { kind, name } of thresholds) {
    const field = draft[kind]
    if (!field.enabled) continue
    // Removal selects a kind regardless of the current input, even with a blank draft.
    const threshold = action === 'remove' ? 1 : Number(field.text)
    const error = `请输入有效${name}${'minutes' in field ? '条件' : ''}`
    if (!positive(threshold)) return error
    if (kind === 'gain' || kind === 'loss') {
      recipe[kind] = threshold
      continue
    }
    const minutes = action === 'remove' ? windowMinutes.initial : Number(draft[kind].minutes)
    if (!validWindow(minutes)) return error
    recipe[kind] = { minutes, threshold }
  }
}
