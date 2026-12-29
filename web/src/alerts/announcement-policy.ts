import { quietAfterOpen } from './alert-constants.ts'
import type { Period } from './breakout.ts'

export const quietReasons = { opening: '开盘静默', small: '幅度过小', merged: '合并播报' } as const
export type QuietReason = typeof quietReasons[keyof typeof quietReasons]

/**
 * `none` 不静默，`atOpen` 在开盘静默期内暂停该规则的所有语音。
 * `atOpenExceptMultiDay` 仅在本次突破按日内周期（period === 1）提醒时静默。
 * 例如同一笔行情同时突破已启用的日内和 5 日新高，按 5 日新高照常播报。
 */
export type Silence = 'none' | 'atOpen' | 'atOpenExceptMultiDay'

export function silenceReason(policy: Silence, elapsed: number, period?: Period) {
  if (policy === 'none' || (policy === 'atOpenExceptMultiDay' && period !== 1)) return
  if (elapsed >= 0 && elapsed < quietAfterOpen) return quietReasons.opening
}
