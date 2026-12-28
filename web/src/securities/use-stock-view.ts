import { use, useLayoutEffect, useState } from 'react'
import { DashboardCapabilities } from '../dashboard-view'
import { stockSeries, type StockView } from './stock-series'

export function useStockView(day: string | null | undefined, symbol: string) {
  const { liveQuotes } = use(DashboardCapabilities)
  const [view, setView] = useState<StockView>()
  useLayoutEffect(() => {
    if (day && liveQuotes) return stockSeries(day, symbol).subscribe('passive', setView)
  }, [day, symbol, liveQuotes])
  return day && view?.symbol === symbol ? view : undefined
}
