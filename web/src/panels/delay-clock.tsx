import type { MarketTimeAxis } from '../charts/geometry'
import { useDashboardTime } from '../dashboard-pause'
import { formatMarketTime, isMarketDelayed } from '../presentation'

export function DelayClock({ asOf, sessions }: {
  asOf: string
  sessions?: MarketTimeAxis['sessions']
}) {
  const { now } = useDashboardTime()

  if (!isMarketDelayed(now, Date.parse(asOf), sessions)) return null

  return <span className="delay-clock" role="img" aria-label="行情延迟"
    title={`行情延迟，数据截至 ${formatMarketTime(asOf)}（北京时间）`} />
}
