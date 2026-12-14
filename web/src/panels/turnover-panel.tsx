import { use, useEffect, useState } from 'react'
import { TurnoverChart } from '../charts'
import type { MarketSnapshot, Turnover, TurnoverPoint } from '../contract'
import { copy } from '../copy'
import { DashboardPausedAt } from '../dashboard-pause'
import { fetchJson } from '../fetch-json'
import { readPrevious, savePrevious } from '../market-cache'
import { formatAmount, formatDelta, formatInteger, tone } from '../presentation'
import { forecastTurnover, turnoverChangePercent } from '../turnover'
import { useNumberFlash } from '../use-number-flash'
import { DelayClock } from './delay-clock'
import { Empty, Panel } from './shared'

const labels = copy.turnoverAndCapital

export function TurnoverPanel({ turnover, tradeDate, phase }: {
  turnover?: Turnover
  tradeDate?: string | null
  phase?: MarketSnapshot['phase']
}) {
  const [previous, setPrevious] = useState(() => readPrevious(tradeDate))
  const paused = use(DashboardPausedAt) !== undefined

  useEffect(() => {
    if (paused || !tradeDate || previous?.date === tradeDate) return
    const request = new AbortController()
    let retry: number | undefined
    let attempts = 0
    const load = () => {
      attempts += 1
      void fetchJson<TurnoverPoint[]>(`/api/turnover/${tradeDate}/previous`, request.signal)
        .then(points => {
          if (request.signal.aborted) return
          savePrevious(tradeDate, points)
          setPrevious({ date: tradeDate, points })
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
  }, [paused, tradeDate, previous?.date])

  const points = new Map<string, TurnoverPoint>()
  if (previous && previous.date === tradeDate) {
    for (const point of previous.points) points.set(point.time, point)
  }
  for (const point of turnover?.points ?? []) {
    points.set(point.time, { ...point, previous: point.previous ?? points.get(point.time)?.previous ?? null })
  }
  const chartPoints = [...points.values()].sort((a, b) => a.time.localeCompare(b.time))
  const latest = chartPoints.findLast((point) => point.today != null)
  const forecast = forecastTurnover(phase, latest, points)
  // 按上日进度等比例外推，预计全天增幅与同刻累计增幅相同。
  const forecastChange = latest && turnoverChangePercent(latest)
  const displayed = formatAmount(latest?.today)
  const numberRef = useNumberFlash<HTMLElement>(latest?.today, displayed)
  const comparison = chartPoints.findLast((point) => point.today != null && point.previous != null)
  const difference = comparison?.today != null && comparison.previous != null
    ? comparison.today - comparison.previous : null
  const magnitude = Math.abs(difference ?? 0)
  const shortDifference = magnitude >= 1e8 ? `${formatInteger(magnitude / 1e8)}亿` : formatAmount(magnitude)
  return (
    <Panel
      title={<>{labels.title}{latest && turnover?.feed.as_of && <DelayClock asOf={turnover.feed.as_of} />}
        <strong ref={numberRef}>{displayed}</strong></>}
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
          ? <TurnoverChart key={tradeDate} points={chartPoints} />
          : <Empty feed={turnover?.feed} />}
      </div>
    </Panel>
  )
}
