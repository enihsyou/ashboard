import { quietAfterOpen } from './alert-constants.ts'
import type { Period } from './breakout.ts'

export type QuietReason = 'opening' | 'small' | 'merged'

/**
 * `none` 不静默，`atOpen` 在开盘静默期内暂停该规则的所有语音。
 * `atOpenExceptMultiDay` 仅在本次突破按日内周期（period === 1）提醒时静默。
 * 例如同一笔行情同时突破已启用的日内和 5 日新高，按 5 日新高照常播报。
 */
export type Silence = 'none' | 'atOpen' | 'atOpenExceptMultiDay'

/** 按开盘后经过的交易毫秒数判断静默，周期传本次实际命中的突破周期。 */
export function silenceReason(policy: Silence, elapsed: number, period?: Period): QuietReason | undefined {
  if (policy === 'none' || (policy === 'atOpenExceptMultiDay' && period !== 1)) return
  if (elapsed >= 0 && elapsed < quietAfterOpen) return 'opening'
}
