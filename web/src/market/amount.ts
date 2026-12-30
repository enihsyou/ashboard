import { decimalNumber, formatDelta, formatInteger, formatPrice } from '../presentation.ts'

export const tenThousand = 1e4
export const hundredMillion = 1e8
const trillion = 1e12

/** 将元自动换算为万、亿或万亿。图表中需要固定单位时用 formatChartAmount。 */
export function formatAmount(value: number | null | undefined, style: 'standard' | 'signed' | 'compact' = 'standard') {
  if (value == null) return '—'
  const format = style === 'signed' ? formatDelta : formatPrice
  const absolute = Math.abs(value)
  if (absolute >= trillion) return format(value / trillion) + '万亿'
  if (absolute >= hundredMillion) {
    const formatHundredMillion = style === 'compact' ? formatInteger : format
    return formatHundredMillion(value / hundredMillion) + '亿'
  }
  if (absolute >= tenThousand) return format(value / tenThousand) + '万'
  return format(value)
}

export function formatYuan(value: number) {
  return formatAmount(value) + '元'
}

export function formatNetFlow(value: number | null) {
  if (value === null) return '—'
  return formatAmount(value, 'signed') + (Math.abs(value) < tenThousand ? '元' : '')
}

/** 将元统一换算为亿，便于对照同图中的当日、上日和分钟差额。 */
export function formatChartAmount(value: number | null, signed = false) {
  if (value === null) return '—'
  const sign = signed && value > 0 ? '+' : ''
  return sign + decimalNumber.format(value / hundredMillion) + ' 亿'
}

/** 将元换算为保留两位小数的亿，完整播报用 full 补齐单位。 */
export function formatNoticeAmount(value: number, style: 'short' | 'full' = 'short') {
  return (value / hundredMillion).toFixed(2) + (style === 'full' ? '亿元' : ' 亿')
}

export function formatTurnoverDifference(value: number) {
  if (value === 0) return '较上日持平'
  const magnitude = Math.abs(value)
  const amount = magnitude >= hundredMillion ? formatInteger(magnitude / hundredMillion) + '亿' : formatAmount(magnitude)
  return `较上日 ${value > 0 ? '+' : '-'}${amount}`
}
