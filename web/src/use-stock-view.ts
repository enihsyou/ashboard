import { use, useLayoutEffect, useState } from 'react'
import { DashboardPausedAt } from './dashboard-pause'
import { stockSeries, type StockView } from './stock-series'

export function useStockView(day: string | null | undefined, symbol: string) {
  const paused = use(DashboardPausedAt) !== undefined
  const [view, setView] = useState<StockView>()
  useLayoutEffect(() => {
    if (day && !paused) return stockSeries(day, symbol).subscribe('passive', setView)
  }, [day, symbol, paused])
  return day && view?.symbol === symbol ? view : undefined
}
