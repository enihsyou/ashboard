import { breadthLabels, chartTitles, copy, dialogs, panels } from './copy'
import { ChartGuide } from './charts/ChartHelp'
import type { ReactNode } from 'react'
import { alertSettings, useOpenDialog, type DashboardDialog } from './dashboard-dialog'
import { alertPriorityLevels } from './alerts/anomaly-types'
import type { Card } from './app'
import { BreakoutExample } from './alerts/BreakoutExample'
import { marketMeta } from './market/market-meta'
import { useDialogClose } from './ui/dialog-close'
import { SettingsDialog } from './ui/SettingsDialog'
import './styles/help-dialog.css'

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
        <h3>看懂行情</h3>
        <div className='help-grid'>
          <Guide title='切换指数' target='overview' icon='M3 7h18l-4-4M21 17H3l4 4'>
            <kbd>双击</kbd>A 股指数换到主图，双击海外指数锁定或解锁轮播。
            <span className='help-pointer'>悬停可暂停轮播。</span>
          </Guide>
          <Guide title='分时明细' target='mainIndex' icon='M3 16l6-7 5 5 7-9M12 3v3m0 11v4M3 12h2m14 0h2'>
            <kbd>点击</kbd>固定该分钟的行情，再点一次收起。
            主力净额和主买净额取自通达信。大单占比和气泡按东方财富数据计算。大单分钟均额达到此前连续 5 分钟中位数的 2
            倍时，指数线上显示气泡。均额越大，气泡越大。红色表示净流入，绿色表示净流出，持平为灰色。流入和流出越不均衡，填色越深。
            <span className='help-pointer'>
              也可按 <kbd>Esc</kbd>收起。
            </span>
            <span className='help-key'>
              <span>
                <i className='charts-accent' />
                指数
              </span>
              <span>
                <i className='charts-amber' />
                领先指数
              </span>
            </span>
          </Guide>
          {!unavailable.breadth && (
            <Guide title={breadthLabels.distribution} target='breadth' icon='M3 20h18M5 16v-4m5 4V4m5 12V7m5 9v-2'>
              <span className='help-pointer'>
                <kbd>悬停</kbd>
                {breadthLabels.counts}查看分布。
              </span>
              <kbd>点击</kbd>家数固定分布图，再点一次收起。<kbd>双击</kbd>
              分时图切换折线图和面积图。悬停或按住右上角涨跌停家数，临时叠加两条曲线。
              <span className='help-key dashed'>
                <span>
                  <i className='charts-violet' />
                  平均涨跌幅
                </span>
                <span>
                  <i className='charts-amber' />
                  {breadthLabels.median}
                </span>
              </span>
            </Guide>
          )}
          {!unavailable.turnover && (
            <Guide title={panels.turnover} target='turnover' icon='M3 15l6-5 4 2 8-9M3 20l3-2m3-2 3-1m4-1 4-3'>
              <kbd>双击</kbd>有上日数据时切换金额和增减幅。
              <span className='help-key'>
                <span>
                  <i className='charts-accent' />
                  当日金额
                </span>
                <span>
                  <i className='charts-muted' />
                  上日
                </span>
                <span>
                  <i className='help-bars' />
                  同刻差额
                </span>
              </span>
            </Guide>
          )}
          {!unavailable.funding && (
            <Guide title={panels.funding} target='funding' icon='M3 12h18M6 9V4m4 5V6m4 9v5m4-5v2'>
              <kbd>双击</kbd>展开或收起各档净流入。柱子表示{panels.funding}的分钟变化量。蓝线为两市合计，黄线为沪深
              300。蓝线减黄线可估算两市其余股票的净流入。
              <span className='help-key'>
                {[
                  ['accent', '主力'],
                  ['up', '超大'],
                  ['amber', '沪深 300'],
                  ['muted', '大'],
                  ['violet', '中'],
                  ['down', '小'],
                ].map(([color, label]) => (
                  <span key={color}>
                    <i className={`charts-${color}`} />
                    {label}
                  </span>
                ))}
              </span>
            </Guide>
          )}
          {!reviewing && onReview && (
            <div className='help-entry help-delay'>
              <span className='delay-clock' aria-hidden='true' />
              <span>
                <strong>{copy.delayed}</strong>交易时段内，行情时间落后超过 {Math.round(marketMeta.quote_delay_ms / 60_000)}{' '}
                分钟时显示小钟。午休和收盘后的时间不计入延迟。<span className='help-pointer'>悬停查看数据截至时间。</span>
              </span>
            </div>
          )}
        </div>
        {(!unavailable.rankings || !unavailable.anomalies || pipSupported) && (
          <>
            <h3>关注个股</h3>
            <div className='help-grid'>
              {!unavailable.rankings && (
                <Guide title={`${copy.rankingList}与${chartTitles.candles}`} target='rankings' icon='M4 5h16M4 12h12M4 19h8'>
                  <kbd>点击</kbd>股票名查看日 K。
                  <span className='help-pointer'>
                    悬停看报价明细。
                    <br />
                    <kbd>滚轮</kbd>缩放，
                  </span>
                  <kbd>拖动</kbd>左右平移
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
                  按代码或名称关注股票和 ETF。<span className='help-watched'>自选关注异动</span>闪亮后保留浅蓝底色。点击名称查看日 K。
                </Guide>
              )}
              {pipSupported && (
                <Guide title={dialogs.pipLayout} target={{ kind: 'pipLayout' }} icon='M3 4h18v16H3zM11 11h7v6h-7z'>
                  可单独添加股票或 ETF。
                  <br />
                  <kbd>拖动</kbd>行首手柄换屏，满屏时交换位置。用行尾按钮置顶或隐藏。
                </Guide>
              )}
            </div>
          </>
        )}
        <details className='chart-guide'>
          <summary>{chartTitles.profile}怎么看？</summary>
          <ChartGuide topic='profile' />
        </details>
        <h3>看盘工具</h3>
        <div className='help-grid'>
          {onReview && (
            <Guide title={copy.review} target={onReview} icon='M3 4v5h5M3.5 9a9 9 0 1 1 .6 7M12 7v5l3.5 2'>
              {reviewing ? '切换交易日或回放所选日期的分时。' : '选择历史交易日，或回放今日分时。'}
            </Guide>
          )}
          <Guide title={dialogs.alerts} target={alertSettings()} icon='M5 10a7 7 0 0 1 14 0v4l2 3H3l2-3zM10 20q2 2 4 0'>
            设置大盘、指数、个股和 ETF 报警。在「异动 → {copy.marketAnomalies}」中设置宽基 ETF 放量、炸板潮和翘板潮播报。
          </Guide>
          <Guide title={dialogs.history} target={{ kind: 'history' }} icon='M4 4h16v16H4zM8 8h8M8 12h8M8 16h4'>
            查看本浏览器保存的报警记录和播报结果。
          </Guide>
          <Guide
            title={pipSupported ? '语音与画中画开关' : copy.speech}
            target={onMedia}
            icon='M3 9h4l5-5v16l-5-5H3zM16 8q4 4 0 8M19 5q7 7 0 14'
          >
            开启语音播报并调整语速。{pipSupported && '开启画中画后，等小窗出现再切换应用。'}
          </Guide>
          <Guide title={dialogs.config} target={{ kind: 'config' }} icon='M4 15v5h16v-5M12 3v12m-5-5 5 5 5-5'>
            备份、恢复配置，或向已配对的大屏发送自选关注和报警规则。
          </Guide>
        </div>
        <h3>日内播报预览</h3>
        <BreakoutExample />
        <h3>播报优先级</h3>
        <div className='help-priorities'>
          <p>同股异动连发排队时，新异动会替换队列中同级或更低级的待播提醒，0 级永不替换。</p>
          <ol>
            {alertPriorityLevels.map(({ priority, name, items }) => (
              <li key={priority}>
                <strong>{name}</strong>
                <span>{items.join('、')}</span>
              </li>
            ))}
          </ol>
        </div>
        <h3>常见问题</h3>
        <details>
          <summary>为什么没听到报警？</summary>先查「{dialogs.history}
          」。有记录时查看播报结果，检查语音开关和浏览器播放权限。没有记录时，检查规则是否启用、行情是否达到阈值。
        </details>
        <details>
          <summary>
            {copy.speed}和当日{copy.changePct}有什么区别？
          </summary>
          {copy.speed}看最近一段交易时间内，现价从低点涨了多少、从高点跌了多少。午休不占用窗口。当日涨跌幅以昨收价为基准。
        </details>
        <details>
          <summary>移出自选关注会影响报警吗？</summary>选择「{copy.removeWatch}」会保留已设置的报警，选择「{copy.removeWithRules}
          」会同时清除该标的的规则。只想让它从小窗消失，可在{dialogs.pipLayout}中隐藏。
        </details>
        <details>
          <summary>画中画为什么不轮播？</summary>置顶标的每屏都显示。若已占满小窗，可取消部分置顶或提高「{copy.pipLimit}
          」。再检查其他标的是否已隐藏。
        </details>
        <details>
          <summary>切换应用后，报警还在运行吗？</summary>
          看板暂停主页面图表刷新，保留报警、语音和画中画。手机系统挂起网页时，监控和播报可能中断。关闭页面会停止监控。
        </details>
        <details>
          <summary>复盘时为什么看不到{copy.rankingList}和市场异动？</summary>历史行情不含全市场{copy.rankingList}
          和市场异动，仅展示本浏览器保存的个股提醒记录。点击日期旁的「返回实时」即可恢复。
        </details>
        <details>
          <summary>手机改了配置，电视为什么没变？</summary>配对后仍需手动发送。在手机的「{dialogs.config}
          」中选择大屏，勾选要更新的内容再发送。
        </details>
      </div>
    </SettingsDialog>
  )
}
