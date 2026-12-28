import { memo, use, useEffect, useState } from 'react'
import type { EtfOverlay } from '../etf/etf'
import { TurnoverChart } from '../charts'
import type { MarketView, Turnover } from '../market/market-sync'
import type { TurnoverPoint } from '../contract'
import { copy } from '../copy'
import { DashboardCapabilities } from '../dashboard-view'
import { fetchLine } from '../market/intraday'
import { readTurnover, saveTurnover } from '../market/market-cache'
import { formatAmount, formatDelta, formatInteger, tone } from '../presentation'
import { forecastTurnover, turnoverByTime, turnoverChangePercent } from '../market/turnover'
import { RollingNumber } from '../ui/RollingNumber'
import { DelayClock } from './delay-clock'
import { Empty, Panel } from './shared'

const labels = copy.turnoverAndCapital

export const TurnoverPanel = memo(function TurnoverPanel({ turnover, tradeDate, previousDate, comparisonPoints, phase, etfs }: {
  etfs?: EtfOverlay
  turnover?: Turnover
  tradeDate?: string | null
  previousDate?: string | null
  comparisonPoints?: TurnoverPoint[]
  phase?: MarketView['phase']
}) {
  const [previous, setPrevious] = useState(() => readTurnover(previousDate))
  const { loadComparison } = use(DashboardCapabilities)

  useEffect(() => {
    if (!loadComparison || !previousDate || previous?.date === previousDate) return
    const request = new AbortController()
    let retry: number | undefined
    let attempts = 0
    const load = () => {
      attempts += 1
      void fetchLine('turnover', previousDate, { signal: request.signal })
        .then(chart => {
          if (request.signal.aborted || chart.kind !== 'turnover') return
          saveTurnover(previousDate, chart.points)
          setPrevious({ date: previousDate, points: chart.points })
        })
        .catch(() => {
          if (!request.signal.aborted && attempts < 3) retry = window.setTimeout(load, 15_000)
        })
    }
    load()
    return () => {
      request.abort()
      window.clearTimeout(retry)
    }
  }, [loadComparison, previousDate, previous?.date])

  const previousPoints = comparisonPoints ?? (previous && previous.date === previousDate ? previous.points : [])
  const points = turnoverByTime(turnover?.points ?? [], previousPoints, turnover?.feed.as_of)
  const chartPoints = [...points.values()].sort((a, b) => a.time.localeCompare(b.time))
  const latest = chartPoints.findLast((point) => point.today != null)
  const forecast = forecastTurnover(phase, latest, points)
  // 按上日进度等比例外推，预计全天增幅与同刻累计增幅相同。
  const forecastChange = latest && turnoverChangePercent(latest)
  const displayed = formatAmount(latest?.today)
  const comparison = chartPoints.findLast((point) => point.today != null && point.previous != null)
  const difference = comparison?.today != null && comparison.previous != null
    ? comparison.today - comparison.previous : null
  const magnitude = Math.abs(difference ?? 0)
  const shortDifference = magnitude >= 1e8 ? `${formatInteger(magnitude / 1e8)}亿` : formatAmount(magnitude)
  return (
    <Panel
      title={<>{labels.title}{latest && turnover?.feed.as_of && <DelayClock asOf={turnover.feed.as_of} />}
        <strong><RollingNumber key={tradeDate} value={latest?.today} displayed={displayed} /></strong></>}
      feed={turnover?.feed}
      meta={difference != null ? '' : undefined}
      headerEnd={difference != null && comparison && (
        <div className="turnover-stats">
          {forecast != null && (
            <span className="turnover-forecast" title="按上一交易日同刻的成交进度估算，百分比为较上一交易日全天的增减幅">
              预计全天 <b>{formatAmount(forecast)}</b> <span className={tone(forecastChange)}>{formatDelta(forecastChange, '%')}</span>
            </span>
          )}
          <span className={`turnover-comparison ${tone(difference)}`}
            title={`较上一交易日同刻（${comparison.time}）${formatAmount(difference, true)}`}>
            {difference === 0 ? '较上日持平' : `较上日 ${difference > 0 ? '+' : '-'}${shortDifference}`}
          </span>
        </div>
      )}
      className="turnover-panel"
    >
      <div className="primary-chart">
        {chartPoints.length
          ? <TurnoverChart etfs={etfs} key={tradeDate} points={chartPoints} />
          : <Empty feed={turnover?.feed} />}
      </div>
    </Panel>
  )
})
