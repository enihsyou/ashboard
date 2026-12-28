import { ProfileExample } from './ProfileExample'
import { createPortal } from 'react-dom'
import { SettingsDialog } from '../ui/SettingsDialog'
import '../styles/help-dialog.css'

type ChartTopic = '日 K' | '分价成交' | 'AI 演示'

export function ChartGuide({ topic, demo = false }: { topic: ChartTopic; demo?: boolean }) {
  if (topic === '日 K') return <>
    <p>滚轮缩放，左右拖动查看历史。点击蜡烛固定日期，方向键逐日查看。</p>
    <p>放大窗口后可切换均线和 BBI。个股还可切换到分价成交，查看每个价位在哪些交易日成交。</p>
  </>
  if (topic === 'AI 演示') return <>
    <p>图表取自中国联通的历史行情。分析报告、任务和 Webhook 回调都是模拟的，刷新后重置。请保留示例地址。</p>
    <p>点报告中的价格区间定位标注，切换日 K 与分价成交可对照同一区域。选择历史报告，两张图会一起退回当时的收盘日。</p>
  </>
  return <>
    <h3>哪一档成交最多？哪一档最近才热起来？</h3>
    <ProfileExample />
    <p>横看一行，颜色越深，那天在这个价位成交越多。竖看一列，找当天交易集中的价位。◆ 标出可见范围的成交峰值，虚线标出末次收盘价。</p>
    <h3>试试这几个动作</h3>
    <dl className="profile-actions">
      <dt>点格子</dt><dd>锁定当天这一档。{!demo && '下方展开这格的 5 分钟成交。'}点右边的横条，跳到这档成交最多的一天。</dd>
      <dt>档位条</dt><dd>点击或滚轮切换。选 0.05 元，4.20 这一行就包含 4.20 至 4.24 元。选「自动」随视野调整。</dd>
      <dt>图内滚轮</dt><dd>对准想看的位置，上滚放大，下滚缩小。在右侧横条上滚动只缩放价格。</dd>
      <dt>拖框</dt><dd>横拖选日期，竖拖选价格，斜拖同时选。触屏先点「框选放大」图标，再用单指拖动。</dd>
      <dt>退回</dt><dd>点 ↶ 或在图中按 Esc 退一步。双击或点「全景」看完整区间，保留手选档宽。</dd>
    </dl>
    <details><summary>统计范围和数据来源</summary>
      横条按所选日期重算，橙色取区间最后 5 个交易日，缺失日不向前补。档数超过像素时，每行画成交最多的一档。用方向键逐格看，回车定位最大日。
      通达信汇总成交明细含开收盘撮合，扣除盘后固定价成交。同一批股票可以反复成交，无法据此推算现有持仓成本。
    </details>
  </>
}

export function ChartHelp({ topic, onClose }: { topic: ChartTopic; onClose: () => void }) {
  return createPortal(<SettingsDialog title={'看板帮助 · ' + topic} controls={null} onClose={onClose}>
    <div className="help-content chart-guide">
      <ChartGuide topic={topic} />
      {topic === 'AI 演示' && <><h3>分价成交</h3><ChartGuide topic="分价成交" demo /></>}
    </div>
  </SettingsDialog>, document.body)
}
