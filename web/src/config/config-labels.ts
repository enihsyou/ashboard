import { chartTitles, copy } from '../copy.ts'
import type { Module } from './config-transfer'

export const themes = { light: '浅色', dark: '深色', system: '跟随系统' }
export const layouts = { auto: '自动', tv: '超宽' }
export type Theme = keyof typeof themes
export type Layout = keyof typeof layouts

export const configLabels = {
  theme: '主题',
  layout: '布局',
  watchlist: copy.watchlist,
  hiddenAnomalies: copy.anomalyTypes,
  marketAnomalies: '全市场异动',
  rules: '报警规则',
  watchTemplate: copy.watchTemplate,
  speech: copy.speech,
  stockIndicators: `股票与 ETF ${chartTitles.candles} 指标`,
} satisfies Record<Module, string>

export const operationLabels = {
  export: '导出',
  import: '导入',
  send: '发送',
  receive: '接收',
  legacy: '旧版',
}
export type ConfigMode = keyof typeof operationLabels
