import type { Funding } from './market-sync'

/** 仅当分时末点与实时资金的时间和主力净额都一致时取沪深 300 净额，避免混用同一分钟的不同版本。 */
export function matchingHs300({ points, current, feed }: Funding, date: string) {
  const point = points?.at(-1)
  if (point?.hs300_net == null || point.market.main_net !== current?.main_net || !feed.as_of) return
  if (Date.parse(feed.as_of) === Date.parse(`${date}T${point.time}:00+08:00`)) return point.hs300_net
}
