import { useEffect, useState } from 'react'
import type { MarketSnapshot, MarketUpdate } from './contract'
import { subscribeMarket, type Connection } from './market-stream'
import { applyChart, chartSymbols, fetchIntraday, type Intraday } from './intraday'
import { readSnapshot, saveSnapshot } from './market-cache'
import { mergeMarketUpdate } from './merge-market-update'
import { receiveStockQuotes } from './stock-series'
import { measureWork } from './performance-sample'

export function useMarketStream(enabled: boolean) {
  const [initial] = useState(() => enabled ? readSnapshot() : undefined)
  const [snapshot, setSnapshot] = useState(initial)
  const [connection, setConnection] = useState<Connection>('connecting')

  useEffect(() => {
    if (!enabled) return
    if (initial?.trade_date) receiveStockQuotes(initial.trade_date, initial.stock_quotes)
    let streamSnapshot = initial
    const charts = new Map<string, AbortController>()
    const baselines = new Map<string, Intraday>()
    let pending: MarketSnapshot | undefined
    let timer: number | undefined
    function flush() {
      window.clearTimeout(timer)
      timer = undefined
      if (pending) saveSnapshot(pending)
      pending = undefined
    }
    function display(next: MarketSnapshot) {
      // An empty warmup response must not erase a populated browser snapshot.
      setSnapshot((previous) => previous?.trade_date && !next.trade_date && next.breadth.points_state === 'loading'
        ? previous : next)
      if (!next.trade_date) return
      pending = next
      timer ??= window.setTimeout(flush, 15_000)
    }
    function receive(next: MarketSnapshot, update?: MarketUpdate) {
      const day = next.trade_date
      const previous = streamSnapshot
      if (previous?.trade_date !== day) {
        for (const controller of charts.values()) controller.abort()
        baselines.clear()
      }
      const quotes = update ? update.stock_quotes : next.stock_quotes
      if (day && quotes) receiveStockQuotes(day, quotes)
      const symbols = chartSymbols(next, update)
      // Keep same-day lines visible while their replacement is in flight.
      if (day && previous?.trade_date === day && symbols.length) {
        next = {
          ...next,
          indexes: next.indexes.map(q => symbols.includes(q.symbol)
            ? { ...q, points: previous.indexes.find(old => old.symbol === q.symbol)?.points ?? [] } : q),
          turnover: symbols.includes('turnover') ? { ...next.turnover, points: previous.turnover.points } : next.turnover,
          breadth: symbols.includes('breadth') ? { ...next.breadth, points: previous.breadth.points } : next.breadth,
        }
      }
      streamSnapshot = next
      display(next)
      if (!day) return
      for (const symbol of symbols) {
        charts.get(symbol)?.abort()
        const controller = new AbortController()
        charts.set(symbol, controller)
        void fetchIntraday(symbol, day, { signal: controller.signal, previous: baselines.get(symbol) }).then(chart => {
          if (!streamSnapshot || controller.signal.aborted || streamSnapshot.trade_date !== day) return
          baselines.set(symbol, chart)
          streamSnapshot = applyChart(streamSnapshot, chart)
          display(streamSnapshot)
        }).catch(() => {
          // A failed chart read must not interrupt quote updates or erase a previous line.
        })
      }
    }
    window.addEventListener('pagehide', flush)

    const disconnect = subscribeMarket(receive, update => {
      if (!streamSnapshot) return
      const previous = streamSnapshot
      receive(measureWork('合并行情增量', () => mergeMarketUpdate(previous, update)), update)
    }, setConnection)

    return () => {
      disconnect()
      for (const chart of charts.values()) chart.abort()
      window.removeEventListener('pagehide', flush)
      flush()
    }
  }, [enabled, initial])

  return { snapshot, connection }
}
