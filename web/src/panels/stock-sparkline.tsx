import { copy } from '../copy'
import { memo, use, useLayoutEffect, useState } from 'react'
import { Sparkline } from '../charts'
import { usePlotSize } from '../charts/usePlotSize'
import { DashboardCapabilities } from '../dashboard-view'
import { loadMessage } from '../market/data-status'
import { subscribeChart, type SecurityView } from '../securities/security-series'

// 窄于这个宽度的分时小图读不出形状，不显示也不请求。
const minSparklineWidth = 24

export const StockSparkline = memo(function StockSparkline({
  source,
  name,
  symbol,
  tradeDate,
  live,
  className,
}: {
  source: 'rankings' | 'anomalies'
  name: string
  symbol: string
  tradeDate?: string | null
  live: boolean
  className: string
}) {
  const { liveQuotes } = use(DashboardCapabilities)
  const { ref: container, width } = usePlotSize()
  const [history, setHistory] = useState<SecurityView>()
  const state = history?.state ?? 'loading'
  const narrow = width < minSparklineWidth
  const [visible, setVisible] = useState(false)

  useLayoutEffect(() => {
    if (!liveQuotes || narrow || !container.current || !tradeDate) return
    const observer = new IntersectionObserver(([entry]) => setVisible(!!entry?.isIntersecting))
    observer.observe(container.current)
    return () => observer.disconnect()
  }, [liveQuotes, tradeDate, narrow, container])

  const day = visible && liveQuotes && !narrow && tradeDate
  useLayoutEffect(() => {
    if (day) return subscribeChart(day, source, symbol, live, setHistory)
  }, [day, source, symbol, live])

  return (
    <div ref={container} className={className}>
      {!narrow &&
        (history?.points.length ? (
          <Sparkline
            preset='compact'
            points={history.points}
            previousClose={history.previousClose}
            label={`${name}分时`}
            session='mainland'
          />
        ) : (
          <span data-loading={state === 'loading'}>{loadMessage(state, copy.noIntraday)}</span>
        ))}
    </div>
  )
})
