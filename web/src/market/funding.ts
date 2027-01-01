import type { Funding } from './market-sync'

/** 优先取同一份资金快照中的沪深 300 净额。从分时补取时须匹配时间和主力净额，避免混用不同版本。 */
export function matchingHs300({ snapshotHs300, points, current, feed }: Funding, date: string) {
  if (snapshotHs300 != null) return snapshotHs300
  const point = points?.at(-1)
  if (point?.hs300_net == null || point.market.main_net !== current?.main_net || !feed.as_of) return
  if (Date.parse(feed.as_of) === Date.parse(`${date}T${point.time}:00+08:00`)) return point.hs300_net
}
