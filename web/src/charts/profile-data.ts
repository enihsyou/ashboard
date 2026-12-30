import type { PriceDay } from '../contract'

export const profilePeriods = [5, 10, 20, 30]

// Transfer two flat, price-sorted arrays instead of cloning a nested object
// for every price. Prices are cents, volumes are lots.
type DayInfo = Omit<PriceDay, 'cells'>
export type ProfileDay = ReturnType<typeof profileDay>

/** 用按价格升序排列的扁平数组汇总单日分价成交。totals 每组为分、手，trades 每组为分、时段编号、手。 */
export function profileDay(day: DayInfo, totals: Float64Array, trades: Float64Array) {
  let lots = 0,
    turnover = 0,
    max = 0,
    peak = 0
  // Ascending prices, so equal totals favor the higher price.
  for (let i = 0; i < totals.length; i += 2) {
    const price = totals[i]!
    const volume = totals[i + 1]!
    lots += volume
    turnover += price * volume
    if (volume && volume >= max) {
      max = volume
      peak = price
    }
  }
  return { ...day, totals, trades, lots, peak, average: lots ? turnover / lots : undefined }
}

export function prepareDay({ cells, ...day }: PriceDay): ProfileDay {
  const totals: number[] = [] // price, lots
  const trades: number[] = [] // price, slot, lots
  for (const key in cells) {
    const price = Number(key)
    const slots = cells[key]!
    let total = 0
    for (const slot in slots) {
      for (const volume of slots[slot]!) {
        trades.push(price, Number(slot), volume)
        total += volume
      }
    }
    totals.push(price, total)
  }
  return profileDay(day, new Float64Array(totals), new Float64Array(trades))
}

export function parseProfile(buffer: ArrayBuffer) {
  const days: PriceDay[] = JSON.parse(new TextDecoder().decode(buffer))
  return days.map(prepareDay)
}

export type Snapshot = { days: ProfileDay[]; version: string }

/** 按响应头合并分价成交。增量中的较早日期接在已有历史之前，基线版本不符时抛错。 */
export function mergeProfile(previous: Snapshot | undefined, days: ProfileDay[], headers: Headers): Snapshot {
  const base = headers.get('X-Profile-Base')
  if (base && base !== previous?.version) throw new Error('分价成交增量版本不匹配')
  return { days: base && previous ? days.concat(previous.days) : days, version: headers.get('X-Profile-Version') ?? '' }
}
