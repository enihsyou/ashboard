import { copy } from '../copy'
import { use } from 'react'
import { DashboardCapabilities, useMarketFlag } from '../dashboard-view'
import { formatMarketTime, marketIndicator } from '../presentation'

export function MarketLabel({
  name,
  asOf,
  preview,
  sessionKey = 'CN',
  title,
}: {
  name: string
  asOf?: string | null
  preview?: boolean
  sessionKey?: string
  title?: string
}) {
  const { snapshotQuotes, showQuoteDelay } = use(DashboardCapabilities)
  const timestamp = asOf && showQuoteDelay ? Date.parse(asOf) : undefined
  const status = useMarketFlag(now => (snapshotQuotes ? '' : marketIndicator(now, timestamp, sessionKey)))

  const delayed = status === 'delayed' && asOf
  if (delayed || preview) {
    const detail = delayed ? `${copy.delayed}，数据截至 ${formatMarketTime(asOf)}（北京时间）` : `模拟${copy.delayed}`
    return (
      <span className='market-delayed' title={detail} aria-description={detail}>
        {name}
      </span>
    )
  }

  return (
    <>
      <span title={title}>{name}</span>
      {status && sessionKey !== 'CN' && <MarketHoliday status={status} />}
    </>
  )
}

function MarketHoliday({ status }: { status: string }) {
  return (
    <span className='market-holiday' role='img' aria-label={status} title={status}>
      <svg viewBox='0 0 24 24' fill='none' stroke='currentColor' strokeWidth='2' strokeLinecap='round' aria-hidden='true'>
        <rect x='3' y='5' width='18' height='16' rx='3' />
        <path d='M7 3v4m10-4v4M3 10h18M9 15.5h6' />
      </svg>
    </span>
  )
}
