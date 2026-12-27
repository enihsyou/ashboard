import { validWindow } from './alert-book.ts'
import { windowMinutes } from './alert-constants.ts'
import { breakoutColumns, type BatchMode, type BatchRecipe, type SpeedThreshold } from './alert-batch.ts'
import { periods, type Period } from './breakout.ts'

export const thresholds = [
  { kind: 'gain', label: '日涨', caption: '日涨', name: '日涨幅' },
  { kind: 'loss', label: '日跌', caption: '日跌', name: '日跌幅' },
  { kind: 'rise', label: '涨速', caption: '分涨', name: '涨速' },
  { kind: 'fall', label: '跌速', caption: '分跌', name: '跌速' },
] as const
export type ThresholdKind = typeof thresholds[number]['kind']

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

export function toggleDay(list: Period[], day: Period) {
  return periods.filter(item => list.includes(item) !== (item === day))
}

export function buildRecipe(draft: Draft, action: Action, supportsDaily: boolean, supportsAnomaly: boolean):
  { recipe?: BatchRecipe; error?: string } {
  const recipe: BatchRecipe = {}
  for (const { kind } of breakoutColumns) {
    const days = supportsDaily ? draft[kind] : draft[kind].filter(day => day === 1)
    if (days.length) recipe[kind] = days
  }
  if (draft.flip) recipe.flip = true
  // New watches already receive anomalies unless the template explicitly opts out.
  if (supportsAnomaly) {
    if (action === 'template' && !draft.anomaly) recipe.anomaly = false
    if (action !== 'template' && draft.anomaly) recipe.anomaly = action !== 'remove'
  }
  if (!supportsDaily) return { recipe }

  for (const { kind, name } of thresholds) {
    const field = draft[kind]
    if (!field.enabled) continue
    // Removal selects a kind regardless of the current input, even with a blank draft.
    const threshold = action === 'remove' ? 1 : Number(field.text)
    const error = '请输入有效' + name + ('minutes' in field ? '条件' : '')
    if (!Number.isFinite(threshold) || threshold <= 0) return { error }
    if (kind === 'gain' || kind === 'loss') {
      recipe[kind] = threshold
      continue
    }
    const minutes = action === 'remove' ? windowMinutes.initial : Number(draft[kind].minutes)
    if (!validWindow(minutes)) return { error }
    recipe[kind] = { minutes, threshold }
  }
  return { recipe }
}
