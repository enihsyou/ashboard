import { flowLabels, panels } from '../copy'
import { DashboardCapabilities } from '../dashboard-view'
import { memo, use, useState } from 'react'
import { FundingChart } from '../charts'
import type { Funding } from '../market/market-sync'
import { matchingHs300 } from '../market/funding'
import { formatAmount } from '../market/amount'
import { tone } from '../presentation'
import { RollingNumber } from '../ui/RollingNumber'
import { MarketLabel } from './market-label'
import { Empty, Panel } from './shared'

export const FundingPanel = memo(function FundingPanel({ data, tradeDate }: { data?: Funding; tradeDate?: string | null }) {
  const { historicalEmptyState, delayPreview } = use(DashboardCapabilities)
  const [showOrders, setShowOrders] = useState(false)
  const current = data?.current
  const net = current?.main_net
  const orders = [
    ...(showOrders
      ? []
      : [{ label: flowLabels.hs300, key: 'hs300', value: data && tradeDate ? matchingHs300(data, tradeDate) : undefined }]),
    { label: '超大单', value: current?.super_large_net },
    { label: '大单', value: current?.large_net },
    { label: '中单', value: current?.medium_net },
    { label: '小单', value: current?.small_net },
  ].filter(({ value }) => value != null)

  return (
    <Panel
      title={
        <>
          <MarketLabel
            name={panels.funding}
            asOf={data?.points.length ? data.feed.as_of : undefined}
            preview={delayPreview === 'multiple'}
          />
          <strong className={tone(net)}>
            <RollingNumber key={tradeDate} value={net} displayed={formatAmount(net, 'signed')} />
          </strong>
        </>
      }
      feed={data?.feed}
      meta=''
      className='funding-panel'
      headerEnd={
        orders.length > 0 && (
          <div className='funding-orders'>
            {orders.map(({ label, value, key }) => (
              <span key={label} className={key === 'hs300' ? 'flow-key' : undefined}>
                {label}
                <strong className={tone(value)}>{formatAmount(value, 'signed')}</strong>
              </span>
            ))}
          </div>
        )
      }
    >
      {data?.points.length ? (
        <FundingChart points={data.points} showOrders={showOrders} onToggle={() => setShowOrders(current => !current)} />
      ) : (
        <Empty feed={data?.feed} label={historicalEmptyState ? '历史分时不可用' : undefined} />
      )}
    </Panel>
  )
})
