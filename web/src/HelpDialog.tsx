import { breadthLabels, chartTitles, copy, dialogs, panels } from './copy'
import { ProfileExample } from './charts/ProfileExample'
import type { ReactNode } from 'react'
import { alertSettings, useOpenDialog, type DashboardDialog } from './dashboard-dialog'
import type { Card } from './app'
import { BreakoutExample } from './alerts/BreakoutExample'
import { marketMeta } from './market/market-meta'
import { useDialogClose } from './ui/dialog-close'
import { SettingsDialog } from './ui/SettingsDialog'
import './styles/help-dialog.css'

function DocLink({ page, children }: { page: string; children: string }) {
  const url = `${import.meta.env.ASHBOARD_REPOSITORY_URL}/blob/main/docs/${page}`
  return (
    <a href={url} target='_blank' rel='noopener noreferrer'>
      {children} <span aria-hidden='true'>↗</span>
    </a>
  )
}

function Guide({
  icon,
  title,
  children,
  target,
}: {
  icon: string
  title: string
  children: ReactNode
  target: Card | DashboardDialog | (() => void)
}) {
  const close = useDialogClose()
  const openDialog = useOpenDialog()

  function followGuide() {
    close()
    if (typeof target === 'object') return openDialog(target)
    if (typeof target === 'function') return target()
    const card = document.getElementById(target)!
    card.tabIndex = -1
    card.addEventListener('blur', () => card.removeAttribute('tabindex'), { once: true })
    card.focus({ preventScroll: true })
    card.scrollIntoView({ block: 'center' })
  }

  return (
    <button type='button' className='help-entry' onClick={followGuide}>
      <svg
        width='24'
        height='24'
        viewBox='0 0 24 24'
        fill='none'
        stroke='currentColor'
        strokeWidth='1.7'
        strokeLinecap='round'
        strokeLinejoin='round'
        aria-hidden='true'
      >
        <path d={icon} />
      </svg>
      <span>
        <strong>{title}</strong>
        {children}
      </span>
    </button>
  )
}

export function HelpDialog({
  reviewing,
  unavailable,
  tv,
  onReview,
  onMedia,
  pipSupported,
  onClose,
}: {
  reviewing: boolean
  unavailable: Partial<Record<Card, ReactNode>>
  tv: boolean
  onMedia: () => void
  pipSupported: boolean
  onReview?: () => void
  onClose: () => void
}) {
  return (
    <SettingsDialog title={dialogs.help} onClose={onClose}>
      <div className='help-content' data-tv={tv}>
        <div className='help-heading'>
          <h3>看懂行情</h3>
          <DocLink page='MARKET_DATA.md'>图例与数据来源</DocLink>
        </div>
        <div className='help-grid'>
          <Guide title='切换指数' target='overview' icon='M3 7h18l-4-4M21 17H3l4 4'>
            双击 A 股指数换到主图，双击海外指数锁定或解锁轮播。
          </Guide>
          <Guide title='分时明细' target='mainIndex' icon='M3 16l6-7 5 5 7-9M12 3v3m0 11v4M3 12h2m14 0h2'>
            点击分时图固定该分钟的行情，再点一次收起。
          </Guide>
          {!unavailable.breadth && (
            <Guide title={breadthLabels.distribution} target='breadth' icon='M3 20h18M5 16v-4m5 4V4m5 12V7m5 9v-2'>
              点击{breadthLabels.counts}固定分布图，再点一次收起。
            </Guide>
          )}
          {!unavailable.turnover && (
            <Guide title={panels.turnover} target='turnover' icon='M3 15l6-5 4 2 8-9M3 20l3-2m3-2 3-1m4-1 4-3'>
              有上日数据时，双击切换金额和同刻增减幅。
            </Guide>
          )}
          {!unavailable.funding && (
            <Guide title={panels.funding} target='funding' icon='M3 12h18M6 9V4m4 5V6m4 9v5m4-5v2'>
              双击展开各档净流入曲线，再双击收起。
            </Guide>
          )}
          {!reviewing && onReview && (
            <div className='help-entry'>
              <span>
                <strong>
                  <span className='market-delayed'>{copy.delayed}</span>
                </strong>
                盘中数据落后超过 {Math.round(marketMeta.quote_delay_ms / 60_000)} 分钟时，指标名显示橙色斜纹。
                <span className='help-pointer'>悬停查看数据截至时间。</span>
              </span>
            </div>
          )}
        </div>
        {(!unavailable.rankings || !unavailable.anomalies || pipSupported) && (
          <>
            <div className='help-heading'>
              <h3>关注个股</h3>
              <DocLink page='ALERTS.md#添加自选关注'>自选与画中画</DocLink>
            </div>
            <div className='help-grid'>
              {!unavailable.rankings && (
                <Guide title={`${copy.rankingList}与${chartTitles.candles}`} target='rankings' icon='M4 5h16M4 12h12M4 19h8'>
                  点击股票名查看{chartTitles.candles}，左右拖动查看历史走势。
                </Guide>
              )}
              {!unavailable.anomalies && (
                <Guide
                  title={`${copy.watchlist}与异动`}
                  icon='M3 7h18M3 17h18M9 4v6m6 4v6'
                  target={() => {
                    const toggle = document.querySelector<HTMLButtonElement>('#anomalies .watchlist-toggle')!
                    toggle.scrollIntoView({ block: 'center' })
                    toggle.click()
                  }}
                >
                  按代码或名称添加股票和 ETF，自选异动会高亮。
                </Guide>
              )}
              {pipSupported && (
                <Guide title={dialogs.pipLayout} target={{ kind: 'pipLayout' }} icon='M3 4h18v16H3zM11 11h7v6h-7z'>
                  拖动行首手柄换屏，用行尾按钮置顶或隐藏。
                </Guide>
              )}
            </div>
          </>
        )}
        <div className='help-heading'>
          <h3>看盘工具</h3>
          <DocLink page='ALERTS.md'>报警指南</DocLink>
          <DocLink page='REMOTE.md'>大屏配对</DocLink>
        </div>
        <div className='help-grid'>
          {onReview && (
            <Guide title={copy.review} target={onReview} icon='M3 4v5h5M3.5 9a9 9 0 1 1 .6 7M12 7v5l3.5 2'>
              {reviewing ? '切换交易日或回放所选日期的分时。' : '选择历史交易日，或回放今日分时。'}
            </Guide>
          )}
          <Guide title={dialogs.alerts} target={alertSettings()} icon='M5 10a7 7 0 0 1 14 0v4l2 3H3l2-3zM10 20q2 2 4 0'>
            选择标的设置提醒，或在「异动」中开启{copy.marketAnomalies}播报。
          </Guide>
          <Guide title={dialogs.history} target={{ kind: 'history' }} icon='M4 4h16v16H4zM8 8h8M8 12h8M8 16h4'>
            查看当前浏览器保存的报警记录和播报结果。
          </Guide>
          <Guide
            title={pipSupported ? '语音与画中画开关' : copy.speech}
            target={onMedia}
            icon='M3 9h4l5-5v16l-5-5H3zM16 8q4 4 0 8M19 5q7 7 0 14'
          >
            开启播报、调整语速。{pipSupported && '等画中画小窗出现后再切换应用。'}
          </Guide>
          <Guide title={dialogs.config} target={{ kind: 'config' }} icon='M4 15v5h16v-5M12 3v12m-5-5 5 5 5-5'>
            备份或恢复配置，向已配对的大屏发送自选和报警规则。
          </Guide>
          <Guide title={dialogs.analysts} target={{ kind: 'analysts' }} icon='M10 3q1 8 9 9-8 1-9 9-1-8-9-9 8-1 9-9ZM19 2v6m-3-3h6'>
            接入外部分析师后，点击股票名打开「{chartTitles.analysis}」。分析期间，自选股名周围会亮起彩色光圈。
          </Guide>
          <Guide title={dialogs.shortcuts} target={{ kind: 'shortcuts' }} icon='M2 5h20v14H2zM6 9h1m4 0h2m4 0h1M6 12h1m4 0h2m4 0h1M8 15h8'>
            按 <kbd>?</kbd> 查看移动焦点、切换图表等快捷键。
          </Guide>
        </div>
        <h3>互动示例</h3>
        <details>
          <summary>{chartTitles.profile}怎么看？</summary>
          <ProfileExample />
        </details>
        <details>
          <summary>日内新高新低何时播报？</summary>
          <BreakoutExample />
        </details>
      </div>
    </SettingsDialog>
  )
}
