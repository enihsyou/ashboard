import { OverlayScrollbar } from './OverlayScrollbar'
import type { AlertEntry } from './alert-history'
import { SettingsDialog } from './SettingsDialog'
import { StockName } from './StockChart'

const stamp = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
})

export function AlertHistory({ entries, onClose }: { entries: AlertEntry[]; onClose: () => void }) {
  return <SettingsDialog title="报警历史" controls={null} onClose={onClose}>
    {entries.length ? <ol className="alert-history">
      {entries.map(({ id, at, name, stockSymbol, event, announced, status }) => <li key={id}>
        <time dateTime={new Date(at).toISOString()}>{stamp.format(at)}</time>
        {stockSymbol ? <StockName symbol={stockSymbol} name={name} /> : <strong className="stock-name-text">{name}</strong>}
        <span>{event}<small>{status ?? (announced ? '已播报' : '未记录结果')}</small></span>
      </li>)}
      <OverlayScrollbar list />
    </ol> : <p className="alert-history-empty">暂无报警记录</p>}
  </SettingsDialog>
}
