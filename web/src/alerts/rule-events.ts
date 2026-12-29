import type { Anomaly } from '../contract'
import type { RuleKind } from './alert-book'

// 旧版复盘只存名称。改名时保留首个参数，用第二个参数指定新文案。
const up = (legacyLabel: string, label = legacyLabel) => ({ legacyLabel, label, direction: 'up' as const })
const down = (legacyLabel: string, label = legacyLabel) => ({ legacyLabel, label, direction: 'down' as const })

export const ruleEvents = {
  newHigh1: up('日内新高'), newLow1: down('日内新低'),
  newHigh5: up('5日新高'), newLow5: down('5日新低'),
  newHigh10: up('10日新高'), newLow10: down('10日新低'),
  newHigh20: up('20日新高'), newLow20: down('20日新低'),
  highPoint: down('日内高点'), lowPoint: up('日内低点'),
  pullback: down('冲高回落'), rebound: up('探低回升'),
  topReversal: down('触顶反转'), bottomReversal: up('触底反弹'),
  flipUp: up('由跌转涨'), flipDown: down('由涨转跌'),
  above: up('突破目标位'), below: down('跌破目标位'),
  gain: up('涨幅达标'), loss: down('跌幅达标'),
  rise: up('快速拉升'), fall: down('快速下跌'),
}

export type RuleEventKey = keyof typeof ruleEvents
export type StockAnomaly = Anomaly & { eventKey: RuleEventKey }

export function hasThresholdEvent(kind: RuleKind): kind is Extract<RuleKind, RuleEventKey> {
  return Object.hasOwn(ruleEvents, kind)
}

export function flipEvent(side: 'up' | 'down') {
  return side === 'up' ? 'flipUp' : 'flipDown'
}
