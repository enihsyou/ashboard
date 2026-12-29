import type { Card } from './app'
import type { DashboardDialog } from './dashboard-dialog'

const speed = '涨跌速'

// 同一个入口、标题或空态跨界面复用。业务选项和动态句子由各自模块维护。
export const panels = {
  breadth: '涨跌统计',
  funding: '主力净流入',
  turnover: '累计成交额',
  rankings: speed,
  anomalies: '个股异动',
} satisfies Record<Exclude<Card, 'overview' | 'mainIndex'>, string>

export const dialogs = {
  help: '看板帮助',
  shortcuts: '键盘快捷键',
  alerts: '报警设置',
  history: '报警历史',
  batch: '批量管理',
  config: '配置管理',
  analysts: 'AI 分析服务',
  reports: '研判报告',
  pipLayout: '画中画布局',
  watchImport: '批量导入自选',
} satisfies Record<DashboardDialog['kind'] | 'batch' | 'reports' | 'watchImport', string>

export const chartTitles = {
  candles: '日 K',
  profile: '分价成交',
  demo: 'AI 演示',
  analysis: 'AI 分析',
}

export const flowLabels = {
  hs300: '沪深 300',
  rest: '两市其余（估算）',
}

const breadthCounts = '涨跌家数'

export const breadthLabels = {
  counts: breadthCounts,
  intraday: `${breadthCounts}分时`,
  up: '上涨',
  down: '下跌',
  flat: '平盘',
  limitUp: '涨停',
  limitDown: '跌停',
  distribution: '涨跌幅分布',
  median: '中位数',
}

export const copy = {
  brand: 'A 股行情看板',
  settings: '看板设置',
  review: '行情复盘与回放',
  replay: '分时回放',
  simulation: '模拟分时',
  speech: '语音播报',
  chartHelp: '图表帮助',
  pipLimit: '同屏上限',
  paired: '配对成功',

  watchlist: '自选关注',
  watchTemplate: '新加自选模板',
  addWatch: '加入自选',
  removeWatch: '删除自选',
  removeWithRules: '删除自选与报警规则',
  watched: '已关注',
  anomalyTypes: '异动类型',
  marketAnomalies: '市场异动',
  stockReminder: '本股即时提醒',

  rankingList: `${panels.rankings}榜`,
  turnover: '成交额',
  changePct: '涨跌幅',
  speed,
  riseSpeed: '涨速',
  fallSpeed: '跌速',
  delayed: '行情延迟',
  historyUnavailable: '历史行情不可用',
  candlesUnavailable: `${chartTitles.candles} 暂不可用`,
  noData: '暂无数据',
  loadingIntraday: '正在加载分时图…',
  noIntraday: '暂无分时',
  noAnomalies: '暂无异动',
  loading: '加载中',
  loadFailed: '加载失败',
  loadMore: '加载更多',
  retry: '重试',
  cancel: '取消',
  notSet: '未设置',
}
