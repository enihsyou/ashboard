import { panels } from '../copy'
import { memo, use, useEffect, useState } from 'react'
import type { EtfOverlay } from '../etf/etf'
import { TurnoverChart } from '../charts'
import type { MarketView, Turnover } from '../market/market-sync'
import type { TurnoverPoint } from '../contract'
import { DashboardCapabilities } from '../dashboard-view'
import { fetchLine } from '../market/intraday'
import { readTurnover, saveTurnover } from '../market/market-cache'
import { formatAmount, formatTurnoverDifference } from '../market/amount'
import { tone } from '../presentation'
import { forecastTurnover, formatTurnoverChange, turnoverByTime, turnoverChangePercent } from '../market/turnover'
import { RollingNumber } from '../ui/RollingNumber'
import { MarketLabel } from './market-label'
import { Empty, Panel } from './shared'

export const TurnoverPanel = memo(function TurnoverPanel({
  turnover,
  tradeDate,
  previousDate,
  comparisonPoints,
  phase,
  etfs,
}: {
  etfs?: EtfOverlay
  turnover?: Turnover
  tradeDate?: string | null
  previousDate?: string | null
  comparisonPoints?: TurnoverPoint[]
  phase?: MarketView['phase']
}) {
  const [previous, setPrevious] = useState(() => readTurnover(previousDate))
  const { loadComparison, delayPreview } = use(DashboardCapabilities)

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
  const latest = chartPoints.findLast(point => point.today != null)
  const forecast = forecastTurnover(phase, latest, points)
  const displayed = formatAmount(latest?.today, 'compact')
  const change = latest && turnoverChangePercent(latest)
  const difference = latest?.today != null && latest.previous != null ? latest.today - latest.previous : null
  return (
    <Panel
      title={
        <>
          <MarketLabel name={panels.turnover} asOf={latest && turnover?.feed.as_of} preview={delayPreview !== 'off'} />
          <strong>
            <RollingNumber key={tradeDate} value={latest?.today} displayed={displayed} />
          </strong>
          {change != null && (
            <span className={`turnover-change ${tone(change)}`} title='较上一交易日同刻'>
              {formatTurnoverChange(change)}
            </span>
          )}
        </>
      }
      feed={turnover?.feed}
      meta={difference != null ? '' : undefined}
      headerEnd={
        forecast != null ? (
          <span className='turnover-forecast' title='按上一交易日同刻的成交进度估算全天成交额'>
            预计 <b>{formatAmount(forecast.total, 'compact')}</b>
          </span>
        ) : (
          difference != null &&
          latest && (
            <span
              className={`turnover-comparison ${tone(difference)}`}
              title={`较上一交易日同刻（${latest.time}）${formatAmount(difference, 'signed')}`}
            >
              {formatTurnoverDifference(difference)}
            </span>
          )
        )
      }
      className='turnover-panel'
    >
      <div className='primary-chart'>
        {chartPoints.length ? (
          <TurnoverChart etfs={etfs} key={tradeDate} points={chartPoints} projection={forecast?.value} />
        ) : (
          <Empty feed={turnover?.feed} />
        )}
      </div>
    </Panel>
  )
})
