import { use, useLayoutEffect, useState } from 'react'
import { DashboardPausedAt } from './dashboard-pause'
import type { StockQuote } from './contract'
import { stockSeries, type StockView } from './stock-series'

// Market snapshots supply quotes and sometimes minutes without creating another polling subscription.
export function useStockView(day: string | null | undefined, symbol: string, snapshot?: StockQuote | null) {
  const paused = use(DashboardPausedAt) !== undefined
  const [view, setView] = useState<StockView>()
  useLayoutEffect(() => {
    if (day && !paused && snapshot) stockSeries(day, symbol).receive(snapshot)
  }, [day, symbol, snapshot, paused])
  useLayoutEffect(() => {
    if (day && !paused) return stockSeries(day, symbol).subscribe('passive', setView)
  }, [day, symbol, paused])
  return day && view?.symbol === symbol ? view : undefined
}
