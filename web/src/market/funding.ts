import type { Funding } from './market-sync'

// The scalar can arrive before the chart, even for a revision within the same minute.
export function matchingHs300({ points, current, feed }: Funding, date: string) {
  const point = points?.at(-1)
  if (point?.hs300_net == null || point.main_net !== current?.main_net || !feed.as_of) return
  if (Date.parse(feed.as_of) === Date.parse(`${date}T${point.time}:00+08:00`)) return point.hs300_net
}
