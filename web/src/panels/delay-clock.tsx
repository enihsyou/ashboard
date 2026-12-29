import { copy } from '../copy'
import { use } from 'react'
import { DashboardCapabilities, useMarketFlag } from '../dashboard-view'
import { formatMarketTime, marketIndicator } from '../presentation'

export function DelayClock({ asOf, sessionKey = 'CN' }: { asOf?: string; sessionKey?: string }) {
  const { snapshotQuotes } = use(DashboardCapabilities)
  const timestamp = asOf ? Date.parse(asOf) : undefined
  const status = useMarketFlag(now => marketIndicator(now, timestamp, sessionKey))

  if (!status || snapshotQuotes) return null
  if (status === 'delayed' && asOf) {
    return (
      <span
        className='delay-clock'
        role='img'
        aria-label={copy.delayed}
        title={`${copy.delayed}，数据截至 ${formatMarketTime(asOf)}（北京时间）`}
      />
    )
  }
  if (sessionKey === 'CN') return null
  return (
    <span className='market-holiday' role='img' aria-label={status} title={status}>
      <svg viewBox='0 0 24 24' fill='none' stroke='currentColor' strokeWidth='2' strokeLinecap='round' aria-hidden='true'>
        <rect x='3' y='5' width='18' height='16' rx='3' />
        <path d='M7 3v4m10-4v4M3 10h18M9 15.5h6' />
      </svg>
    </span>
  )
}
