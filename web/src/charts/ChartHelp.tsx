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
    <p>横向看日期，纵向看价格。格子越深，当天在这档成交越多。右侧横条是该档累计手数，橙色是所看区间最后 5 个交易日的部分。缺数据的日期不会向前补。</p>
    <p>◆ 峰值是当前可见范围内累计成交最多的一档，虚线是区间末次收盘价。合档时左轴标最低价，顶部显示完整范围。点击峰值或收盘只定位，档宽不变。</p>
    <p>悬停预览，点击锁定。点横条选中该档成交最多的一天。{!demo && '下方按 5 分钟展示选中格的成交量，首尾单列开盘和收盘撮合。'}方向键移动，回车定位成交量最大的一天。</p>
    <p>鼠标拖框放大，触屏先点框选图标再单指拖动。只横拖选日期，只竖拖选价格。横条按所选日期重算。双击或点全景复原，图表聚焦时也可按 Esc。价档多于像素时，每行优先显示成交最多的一档。</p>
    <p>先看长横条，再看成交集中在某一天还是连续多天。回到日 K，观察价格再次靠近时能否站稳。通达信汇总成交明细含开收盘撮合，扣除盘后固定价成交。同一批股票可以反复成交，无法据此推算现有持仓成本。</p>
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
