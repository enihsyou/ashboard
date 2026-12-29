import type { AnalysisDay } from '../contract'
import { profileDay } from '../charts/profile-data.ts'
import { priceHistory } from '../charts/price-profile.ts'

export type Day = Omit<AnalysisDay, 'prices'> & { prices: Partial<AnalysisDay['prices']> }

// 快照只有各价位的日合计，不提供分时明细。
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
