import { chartTitles, dialogs } from '../copy'
import { ProfileExample } from './ProfileExample'
import { largeRule, modeLabels, stepLabel, traceLabels } from './profile-labels'
import { createPortal } from 'react-dom'
import { SettingsDialog } from '../ui/SettingsDialog'
import '../styles/help-dialog.css'

type ChartTopic = keyof typeof chartTitles
const guides = { candles: CandleGuide, profile: ProfileGuide, demo: DemoGuide, analysis: AnalysisGuide } satisfies Record<
  ChartTopic,
  React.ComponentType
>

function ChartGuide({ topic }: { topic: ChartTopic }) {
  const Guide = guides[topic]
  return <Guide />
}

function CandleGuide() {
  return (
    <>
      <p>滚轮缩放，左右拖动查看历史。点击蜡烛固定日期，方向键逐日查看。</p>
      <p>放大窗口后可切换均线和 BBI。个股还可切换到分价成交，查看每个价位在哪些交易日成交。</p>
    </>
  )
}

function ReportGuide() {
  return <p>日 K 下，悬停或聚焦报告中带点线的数字，可对照价位或当天的量价。触屏点按查看。点击支撑、观察或压力可在两张图上定位价带。</p>
}

function AnalysisGuide() {
  return (
    <>
      <p>点击「开始分析」后，看板保存截至所示收盘日的 20 个交易日不复权日 K 和逐价成交手数。停牌、缺日或成交量校验失败时不会发送请求。</p>
      <p>分析师领取行情后，进度停在「等待报告」。关闭页面仍可接收报告。取消会拒收后续结果，外部任务可能继续运行。</p>
      <p>报告与行情快照由同一看板的设备共享。分析师的判断仅供参考。</p>
      <ReportGuide />
    </>
  )
}

function DemoGuide() {
  return (
    <>
      <p>图表取自中国联通的历史行情。分析报告、任务和 Webhook 回调都是模拟的，刷新后重置。请保留示例地址。</p>
      <p>选择历史报告，两张图会一起退回当时的收盘日。</p>
      <ReportGuide />
      <h3>{chartTitles.profile}</h3>
      <ProfileGuide demo />
    </>
  )
}

function ProfileGuide({ demo = false }: { demo?: boolean }) {
  return (
    <>
      <h3>哪一档成交最多？哪一档最近才热起来？</h3>
      <ProfileExample />
      <p>横看一行，颜色越深，那天在这个价位成交越多。竖看一列，找当天交易集中的价位。◆ 标出可见范围的成交峰值，虚线标出末次收盘价。</p>
      <h3>换个角度看成交</h3>
      <dl className='profile-help-actions'>
        <dt>疏密区</dt>
        <dd>
          青色是成交密集区，紫色是两片密集区之间的低量地带。悬停图例可突出同类区间，点按固定，再点取消。联通这 20 日按 0.01 元分档，4.27 至
          4.32 元就落在紫色带内。换档后区间可能改变。
        </dd>
        <dt>{traceLabels.average}</dt>
        <dd>按成交量加权的每日均价。切到「{traceLabels.peak}」看每天成交手数最多的价位。</dd>
        <dt>{modeLabels.comparison}</dt>
        <dd>
          左右拖动 A 或 B 的日期可平移整段。点一下，再在热图中横拖可重新选日。蓝条和橙条分别表示这档占各段全股成交的比例。4.21 元在前 15
          日占 1.93%，在后 5 日占 25.17%。
        </dd>
        {!demo && (
          <>
            <dt>{modeLabels.amount}</dt>
            <dd>按原价和手数估算每档成交额，含开收盘撮合。合档时先算金额再相加。</dd>
            <dt>大额筛选</dt>
            <dd>
              在成交量或成交额下拖动「大额」滑块调整最低金额，最左端关闭筛选，拖到菱形刻度会吸附到推荐门槛。推荐值取所选交易日成交记录金额的第
              95 百分位，向下取两位有效数字。{largeRule}
              {traceLabels.average}和{traceLabels.peak}始终按全天成交计算。
            </dd>
            <dt>{modeLabels.activity}</dt>
            <dd>
              横条显示有成交的 5
              分钟时段数，不计开收盘撮合。同一档在一段内成交多次只记一段。段均手数能帮助区分反复成交和短时放量，无法精确测出停留时长。
            </dd>
          </>
        )}
      </dl>
      <h3>试试这几个动作</h3>
      <dl className='profile-help-actions'>
        <dt>点格子</dt>
        <dd>锁定当天这一档。{!demo && '下方展开这格的 5 分钟成交。'}点右边的横条，跳到这档所选指标最高的一天。</dd>
        <dt>{stepLabel}</dt>
        <dd>
          点击或滚轮切换。选 0.05 元，4.20 这一行就包含 4.20 至 4.24
          元。带下划线的档宽随视野调整。手选其他档宽后，点回带下划线的数字即可恢复自动调整。
        </dd>
        <dt>图内滚轮</dt>
        <dd>对准想看的位置，上滚放大，下滚缩小。在右侧横条上滚动只缩放价格。</dd>
        <dt>拖框</dt>
        <dd>横拖选日期，竖拖选价格，斜拖同时选。触屏先点「框选放大」图标，再用单指拖动。</dd>
        <dt>退回</dt>
        <dd>点 ↶ 或在图中按 Esc 退一步，恢复当时的 A/B 选段。双击或点「全景」清除缩放和选段，保留手选档宽。</dd>
      </dl>
      <details>
        <summary>疏密区怎么算？</summary>
        按当前视野，把相邻三档的累计量按 1、2、1 加权平均。达到平滑后峰值的 50% 标为密集，不超过 30%
        且两侧都有密集区才标为稀疏。遇到空档就断开。少于 5 个有成交的价档或全部达到密集门槛时不标。
        这些阈值用来描述成交分布，无法据此断定支撑、压力或突破方向。
      </details>
      <details>
        <summary>统计范围和数据来源</summary>
        成交量和活跃时段按所选日期重算，橙色取区间最后 5 个交易日，缺失日不向前补。两段对比的橙色取 B
        段。档数超过像素时，每行画成交最多的一档。用方向键逐格看，回车定位最大日。
        通达信汇总成交明细含开收盘撮合，扣除盘后固定价成交。同一批股票可以反复成交，无法据此推算现有持仓成本。
      </details>
    </>
  )
}

export function ChartHelp({ topic, onClose }: { topic: ChartTopic; onClose: () => void }) {
  return createPortal(
    <SettingsDialog title={`${dialogs.help} · ${chartTitles[topic]}`} onClose={onClose}>
      <div className='help-content chart-guide'>
        <ChartGuide topic={topic} />
      </div>
    </SettingsDialog>,
    document.body,
  )
}
