import type { AnalysisDay } from '../contract'
import { profileDay } from '../charts/profile-data.ts'
import { priceHistory } from '../charts/price-profile.ts'

export type Day = Omit<AnalysisDay, 'prices'> & { prices: Partial<AnalysisDay['prices']> }

/** 将分析快照中的每日价位合计转成分价成交历史，不能用于分时明细。 */
export function profileHistory(days: Day[]) {
  return priceHistory(
    days.map(({ date, close, prices }) =>
      profileDay(
        { date, close, state: 'ready' },
        new Float64Array(Object.entries(prices).flatMap(([price, total]) => [+price, total!])),
        new Float64Array(),
      ),
    ),
  )!
}
