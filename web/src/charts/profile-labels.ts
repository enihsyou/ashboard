import type { ProfileDay } from './profile-data'
import { formatInteger, formatPrice } from '../presentation.ts'
import { formatYuan, hundredMillion, tenThousand } from '../market/amount.ts'
import type { Mode, ProfileBars, Trace, Zone } from './profile-analysis'
import { recentDays, type Metric, type PriceRow } from './price-profile.ts'

export const modeLabels = {
  volume: '成交量',
  amount: '成交额',
  comparison: '两段对比',
  activity: '活跃时段',
} satisfies Record<Mode, string>
export const stepLabel = '价格间距'
export const largeRule = '按通达信每条汇总记录的金额筛选，剔除开收盘撮合。每条记录可含多笔成交。'
export function minimumLabel(yuan: number) {
  return yuan >= tenThousand ? yuan / tenThousand + ' 万元' : formatInteger(yuan) + ' 元'
}
export const traceLabels = { average: '日均价', peak: '日峰值' } satisfies Record<Trace, string>
export const zoneLabels = { dense: '密集', sparse: '稀疏' } satisfies Record<Zone['kind'], string>
export const recentLabel = `近 ${recentDays} 日`

const dayMessages = {
  inactive: '当日无成交',
  no_bar: '停牌或缺日 K',
  missing: '缺成交明细',
  mismatch: '明细未通过核对',
}

export function dayNotice({ state }: ProfileDay) {
  if (state !== 'ready') return dayMessages[state]
}

export const price = (cents: number) => formatPrice(cents / 100)
export const date = (day: ProfileDay) => day.date.slice(5).replace('-', '/')
export const lots = (value: number) => formatInteger(value) + ' 手'
export const compact = (value: number) => (value < 10000 ? lots(value) : (value / 10000).toFixed(2) + ' 万手')
export const pct = (value: number, total: number) => (total ? ((100 * value) / total).toFixed(1) + '%' : '—')
export const rangeEnd = (low: number, step: number) => (step === 1 ? '' : `–${price(low + step - 1)}`)
export const range = (low: number, step: number) => price(low) + rangeEnd(low, step)

export function displayValue(metric: Metric, value: number, full = false) {
  if (metric === 'volume') return full ? lots(value) : compact(value)
  return full ? formatInteger(value) + ' 元' : formatYuan(value)
}

export function dayVolume(days: ProfileDay[], row: PriceRow, index: number, metric: Metric = 'volume') {
  const notice = dayNotice(days[index]!)
  if (notice) return notice
  return displayValue(metric, row.volumes[index]!, metric === 'volume')
}

function ticks(total: number, unit: string, digits: number) {
  const format = (value: number) => Number(value.toFixed(digits))
  return {
    middle: total > 2 ? format(total / 2) : undefined,
    end: total ? `${format(total)} ${unit}` : '—',
  }
}

export function barTicks({ mode, max }: Pick<ProfileBars, 'mode' | 'max'>) {
  switch (mode) {
    case 'comparison':
      return ticks(max * 100, '%', 2)
    case 'amount':
      if (max >= hundredMillion) return ticks(max / hundredMillion, '亿元', 2)
      if (max >= tenThousand) return ticks(max / tenThousand, '万元', 2)
      return ticks(max, '元', 0)
    case 'activity':
      return ticks(max, '段', 0)
    case 'volume':
      return max >= 10000 ? ticks(max / 10000, '万手', 1) : ticks(max, '手', 0)
  }
}
