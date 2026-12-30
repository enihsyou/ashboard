import { use, useLayoutEffect, useState } from 'react'
import { DashboardCapabilities } from '../dashboard-view'
import { securitySeries, type SecurityView } from './security-series'

/** 在实盘中被动跟随共享视图，不主动拉取分时。需要发起加载时用 useQuoteView。 */
export function useSecurityView(day: string | null | undefined, symbol: string) {
  const { liveQuotes } = use(DashboardCapabilities)
  const [view, setView] = useState<SecurityView>()
  useLayoutEffect(() => {
    if (day && liveQuotes) return securitySeries(day, symbol).subscribe('passive', setView)
  }, [day, symbol, liveQuotes])
  return day && view?.symbol === symbol ? view : undefined
}
