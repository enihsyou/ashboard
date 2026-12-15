import type { ReactNode } from 'react'
import type { Card } from './app'
import { SettingsDialog } from './SettingsDialog'
import './styles/help-dialog.css'

function Guide({ icon, title, children, target, onClose }: {
  onClose: () => void
  icon: string
  title: string
  children: ReactNode
  target: Card | (() => void)
}) {
  return <button type="button" className="help-entry" onClick={event => {
    // Release the modal's focus trap before moving focus to the dashboard.
    event.currentTarget.closest('dialog')!.close()
    onClose()
    if (typeof target === 'function') return target()
    const card = document.getElementById(target)!
    card.tabIndex = -1
    card.addEventListener('blur', () => card.removeAttribute('tabindex'), { once: true })
    card.focus({ preventScroll: true })
    card.scrollIntoView({ block: 'center' })
  }}>
    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={icon} />
    </svg>
    <span><strong>{title}</strong>{children}</span>
  </button>
}

export function HelpDialog({ reviewing, onReview, onAlerts, onTransfer, onClose }: {
  reviewing: boolean
  onReview?: () => void
  onAlerts: () => void
  onTransfer: () => void
  onClose: () => void
}) {
  return <SettingsDialog title="看板帮助" controls={null} onClose={onClose}>
    <div className="help-grid">
      <Guide onClose={onClose} title="切换指数" target="overview" icon="M3 7h18l-4-4M21 17H3l4 4">
        双击 A 股指数卡片，把它换到主图。{!reviewing && '悬停海外指数可暂停轮播，双击锁定或解锁。'}
      </Guide>
      <Guide onClose={onClose} title="查看分时明细" target="mainIndex" icon="M3 16l6-7 5 5 7-9M12 3v3m0 11v4M3 12h2m14 0h2">
        在图上移动鼠标查看每分钟的数据。单击或轻触固定，再点一次或按 Esc 收起。
      </Guide>
      <Guide onClose={onClose} title="涨跌幅分布" target="breadth" icon="M3 20h18M5 16v-4m5 4V4m5 12V7m5 9v-2">
        悬停涨跌家数查看分布，点击家数固定，再点一次收起。<i className="charts-violet" />平均涨跌幅，<i className="charts-amber" />中位数。
      </Guide>
      <Guide onClose={onClose} title="累计成交额" target="turnover" icon="M3 15l6-5 4 2 8-9M3 20l3-2m3-2 3-1m4-1 4-3">
        有上日数据时，双击切换金额和增减幅。金额图实线为当日，虚线为上一交易日。柱子表示同刻差额。
      </Guide>
      {!reviewing && <>
        <Guide onClose={onClose} title="大盘资金流向" target="funding" icon="M3 12h18M6 9V4m4 5V6m4 9v5m4-5v2">
          双击展开或收起各档订单的净流入曲线。柱子表示主力净流入较前一分钟的变化。
        </Guide>
        <Guide onClose={onClose} title="个股异动与日 K" target="anomalies" icon="M7 2v5m-3 0h6v9H4zM7 16v5M17 4v7m-3 0h6v7h-6zM17 18v4">
          点击异动列表里的股票名查看日 K。滚轮缩放，左右拖动平移。浅蓝底标出自选股异动。
        </Guide>
      </>}
    </div>
    <p className="help-delay"><span className="delay-clock" aria-hidden="true" /> 小钟表示行情延迟，悬停可查看数据截至时间。</p>
    <div className="help-actions">
      {onReview && <Guide onClose={onClose} title={reviewing ? '历史行情复盘' : '复盘与回放'} target={onReview} icon="M3 4v5h5M3.5 9a9 9 0 1 1 .6 7M12 7v5l3.5 2">
        {reviewing ? '切换交易日' : '选日期或回放今日分时'}
      </Guide>}
      <Guide onClose={onClose} title="报警设置" target={onAlerts} icon="M5 10a7 7 0 0 1 14 0v4l2 3H3l2-3zM10 20q2 2 4 0">
        设置行情触发条件
      </Guide>
      <Guide onClose={onClose} title="配置管理" target={onTransfer} icon="M4 15v5h16v-5M12 3v12m-5-5 5 5 5-5">
        备份、恢复或在设备间传送配置
      </Guide>
    </div>
  </SettingsDialog>
}
