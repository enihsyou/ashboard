import { useState } from 'react'
import { OverlayScrollbar } from './OverlayScrollbar'
import type { AlertEntry } from './alert-history'
import { SettingsDialog } from './SettingsDialog'
import { StockName } from './StockChart'

const stamp = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
})
const speechErrors = new Set(['语音请求失败', '语音服务异常', '音频为空', '音频播放失败'])
const speechWarnings = new Set(['浏览器拦截', '页面已关闭', '新异动替换', '同标的已排队'])
const pageSize = 100

export function AlertHistory({ entries, onClose }: { entries: AlertEntry[]; onClose: () => void }) {
  const [visibleCount, setVisibleCount] = useState(pageSize)
  return <SettingsDialog title="报警历史" controls={null} onClose={onClose}>
    {entries.length ? <ol className="alert-history">
      {entries.slice(0, visibleCount).map(({ id, at, name, stockSymbol, event, announced, status }) => <li key={id}>
        <time dateTime={new Date(at).toISOString()}>{stamp.format(at)}</time>
        {stockSymbol ? <StockName symbol={stockSymbol} name={name} /> : <strong className="stock-name-text">{name}</strong>}
        <span>{event}<small data-status={status && speechErrors.has(status) ? 'error' : status && speechWarnings.has(status) ? 'warning' : status === '已播报' || (!status && announced) ? 'success' : undefined}>
          {status === '同标的已排队' ? '跳过播报（同标的语音未播完）' : status ?? (announced ? '已播报' : '未记录结果')}
        </small></span>
      </li>)}
      {visibleCount < entries.length && <li><button type="button" onClick={() => setVisibleCount(count => count + pageSize)}>加载更多</button></li>}
      <OverlayScrollbar list />
    </ol> : <p className="alert-history-empty">暂无报警记录</p>}
  </SettingsDialog>
}
