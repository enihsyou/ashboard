import { DashboardCapabilities } from '../dashboard-view'
import { use, useLayoutEffect, useState } from 'react'
import { loadQuotes, subscribeChart, type SecurityView } from './security-series'

export function useQuoteView(date: string | null | undefined, symbol: string, live: boolean) {
  const { snapshotQuotes } = use(DashboardCapabilities)
  const [view, setView] = useState<SecurityView>()
  useLayoutEffect(() => {
    if (!date) return
    if (snapshotQuotes) return subscribeChart(date, 'history', symbol, false, setView)
    void loadQuotes(date, [symbol]).catch(() => {})
    return subscribeChart(date, 'watchlist', symbol, live, setView)
  }, [date, symbol, live, snapshotQuotes])
  const quote =
    view?.symbol === symbol
      ? {
          price: view.quote?.price ?? view.points.at(-1)?.price ?? null,
          previous_close: view.previousClose ?? null,
          points: view.points,
        }
      : undefined
  return { quote, loading: !!date && view?.state === 'loading' && !quote?.points.length }
}
