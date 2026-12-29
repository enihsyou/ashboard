import { breadthLabels, copy } from '../copy.ts'
import type { Silence } from './announcement-policy.ts'

export const icons = {
  rise: 'M3 18l7-8 4 4 7-9m-7 0h7v7',
  fall: 'M3 6l7 8 4-4 7 9m-7 0h7v-7',
  rebound: 'M3 6l7 13L21 5m-7 0h7v7',
  retreat: 'M3 18l7-13 11 14m-7 0h7v-7',
  buy: 'M4 12h16m-6-6 6 6-6 6M4 5v14',
  sell: 'M20 12H4m6-6-6 6 6 6M20 5v14',
  top: 'M4 4h16m-8 16V8m-5 5 5-5 5 5',
  bottom: 'M4 20h16m-8-16v12m-5-5 5 5 5-5',
  volume: 'M4 20v-5m5 5V9m5 11V4m5 16v-9',
  swap: 'M3 8h18l-4-4M21 16H3l4 4',
  pulse: 'M2 12h5l3-8 4 16 3-8h5',
}

export type AlertPriority = 0 | 1 | 2 | 3 | 4 | 5 | 6
export const fallbackAnomalyPriority: AlertPriority = 6

export type AnomalyOption = [
  label: string,
  icon: keyof typeof icons,
  description: string,
  silence?: Exclude<Silence, 'atOpenExceptMultiDay'>,
]

const rise = '急速拉升'
const fall = '急速下跌'
const limitUp = '封涨停板'
const limitDown = '封跌停板'

export const simulationPresets = [
  { label: rise, direction: 'up' },
  { label: fall, direction: 'down' },
  { label: limitUp, direction: 'up' },
  { label: limitDown, direction: 'down' },
  { label: '大笔成交', direction: 'neutral' },
] as const

export const anomalyGroups: { priority: 1 | 2 | 3 | 4 | 5; name: string; options: AnomalyOption[] }[] = [
  {
    priority: 1,
    name: '1 级 · 涨跌停状态',
    options: [
      [limitUp, 'top', '股价封在涨停价'],
      [limitDown, 'bottom', '股价封在跌停价'],
      ['打开涨停', 'retreat', '股价从涨停价回落'],
      ['打开跌停', 'rebound', '股价从跌停价回升'],
      ['封涨大减', 'fall', '涨停价上的买入封单大幅减少'],
      ['封跌大减', 'rise', '跌停价上的卖出封单大幅减少'],
    ],
  },
  {
    priority: 2,
    name: '2 级 · 股价大幅波动',
    options: [
      ['逼近涨停', 'rise', '股价接近涨停价'],
      ['逼近跌停', 'fall', '股价接近跌停价'],
      [rise, 'rise', '股价在短时间内快速上涨'],
      [fall, 'fall', '股价在短时间内快速下跌'],
      ['加速拉升', 'rise', '上涨过程中涨速进一步加快'],
      ['加速下跌', 'fall', '下跌过程中跌速进一步加快'],
      ['撑杆跳高', 'rise', '股价突然向上突破整理区间'],
      ['平台跳水', 'fall', '股价突然跌破横盘区间'],
    ],
  },
  {
    priority: 3,
    name: '3 级 · 价格走势与关键时段',
    options: [
      ['低位反弹', 'rebound', '股价从盘中低位回升', 'atOpen'],
      ['高位回落', 'retreat', '股价从盘中高位回落', 'atOpen'],
      ['单笔冲涨', 'buy', '一笔成交明显推高股价'],
      ['单笔冲跌', 'sell', '一笔成交明显压低股价'],
      ['盘中强势', 'rise', '盘中一段时间内走势偏强', 'atOpen'],
      ['盘中弱势', 'fall', '盘中一段时间内走势偏弱', 'atOpen'],
      ['竞价拉升', 'rise', '开盘竞价期间撮合价快速上升'],
      ['竞价打压', 'fall', '开盘竞价期间撮合价快速下降'],
      ['尾盘拉升', 'rise', '临近收盘时价格快速上升'],
      ['尾盘打压', 'fall', '临近收盘时价格快速下降'],
    ],
  },
  {
    priority: 4,
    name: '4 级 · 放量与主力成交',
    options: [
      ['区间放量涨', 'volume', '区间成交量放大，股价上涨'],
      ['区间放量跌', 'volume', '区间成交量放大，股价下跌'],
      ['主力买入', 'buy', '出现较大金额的主动买入成交'],
      ['主力卖出', 'sell', '出现较大金额的主动卖出成交'],
    ],
  },
  {
    priority: 5,
    name: '5 级 · 盘口与弱量能',
    options: [
      ['大单托盘', 'top', '买盘出现较大的挂单'],
      ['大单压盘', 'bottom', '卖盘出现较大的挂单'],
      ['大单锁盘', 'swap', '买卖两侧同时出现大额挂单'],
      ['区间放量平', 'volume', '区间成交量放大，股价持平'],
      ['区间缩量', 'volume', '区间成交量明显减少'],
      ['竞价试买', 'buy', '开盘竞价期间出现试探性买单'],
      ['竞价对倒', 'swap', '行情源标记的开盘竞价对倒信号'],
      ['尾盘对倒', 'swap', '行情源标记的尾盘对倒信号'],
    ],
  },
]

export const intradayAnomalyPrefix = 'intraday-'
const anomalySpecs = new Map(
  anomalyGroups.flatMap(({ priority, options }) => options.map(([label, , , silence = 'none']) => [label, { priority, silence }] as const)),
)
export const anomalyLabels = anomalyGroups.flatMap(group => group.options.map(([label]) => label))

export function anomalySpec(label: string) {
  return anomalySpecs.get(label) ?? ({ priority: fallbackAnomalyPriority, silence: 'none' } as const)
}

const anomalyGroupLabels = (priority: 1 | 2 | 3 | 4 | 5) =>
  anomalyGroups.find(group => group.priority === priority)!.options.map(([label]) => label)

export const alertPriorityLevels: { priority: 0 | 1 | 2 | 3 | 4 | 5; name: string; items: string[] }[] = [
  {
    priority: 0,
    name: '0 级 · 价格、放量与涨跌反转（不替换）',
    items: [
      '价格 / 点位穿越',
      '当日涨跌幅',
      'ETF 放量',
      `涨跌反转（翻红 / 翻绿、净流入转正 / 转负、${breadthLabels.counts}反超）`,
      '回放与配置提示',
    ],
  },
  { priority: 1, name: '1 级 · 涨跌停状态与多日极值', items: ['5 日 / 10 日 / 20 日新高新低', ...anomalyGroupLabels(1)] },
  { priority: 2, name: '2 级 · 股价大幅波动与变动速度', items: [copy.speed, '大盘主力净流速', ...anomalyGroupLabels(2)] },
  { priority: 3, name: '3 级 · 价格走势与关键时段', items: anomalyGroupLabels(3) },
  { priority: 4, name: '4 级 · 放量与主力成交', items: anomalyGroupLabels(4) },
  { priority: 5, name: '5 级 · 盘口、弱量能与日内极值', items: ['日内新高新低（含高点 / 回落 / 反转）', ...anomalyGroupLabels(5)] },
]

export function anomalyPriority(label: string): AlertPriority {
  return anomalySpec(label).priority
}

export function followsAnomaly(label: string, hidden: readonly string[]) {
  return anomalySpecs.has(label) ? !hidden.includes(label) : hidden.length < anomalyLabels.length
}

export function availableTypes(disabled: readonly string[], excluded: readonly string[] = []) {
  const available = anomalyLabels.filter(label => !disabled.includes(label))
  return { total: available.length, count: available.filter(label => !excluded.includes(label)).length }
}
