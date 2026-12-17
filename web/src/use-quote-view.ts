import { useLayoutEffect, useState } from 'react'
import { loadQuotes, stockSeries, type StockView } from './stock-series'

export function useQuoteView(date: string | null | undefined, symbol: string, live: boolean) {
  const [view, setView] = useState<StockView>()
  useLayoutEffect(() => {
    if (!date) return
    const series = stockSeries(date, symbol)
    const unsubscribe = series.subscribe(live ? 'live' : 'once', setView)
    void loadQuotes(date, [symbol]).catch(() => {})
    return unsubscribe
  }, [date, symbol, live])
  const quote = view?.symbol === symbol ? { price: view.quote?.price ?? null, previous_close: view.previousClose ?? null, points: view.points } : undefined
  return { quote, loading: !!date && view?.state === 'loading' && !quote?.points.length }
}
