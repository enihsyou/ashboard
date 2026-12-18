import { useMemo } from 'react'
import type { MarketTimeAxis } from '../charts/geometry'
import { useMarketFlag } from '../dashboard-pause'
import { formatMarketTime, isMarketDelayed } from '../presentation'

export function DelayClock({ asOf, sessions }: {
  asOf: string
  sessions?: MarketTimeAxis['sessions']
}) {
  const timestamp = useMemo(() => Date.parse(asOf), [asOf])
  const delayed = useMarketFlag(now => isMarketDelayed(now, timestamp, sessions))

  if (!delayed) return null

  return <span className="delay-clock" role="img" aria-label="行情延迟"
    title={`行情延迟，数据截至 ${formatMarketTime(asOf)}（北京时间）`} />
}
