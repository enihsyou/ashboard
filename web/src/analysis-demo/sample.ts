import source from './unicom.json' with { type: 'json' }

// 中国联通 2026-11-23 至 12-25，通达信不复权日 K 和成交明细汇总。
// prices 以分为键、手为单位，含开收盘撮合，剔除竞价快照和盘后固定价成交。
export type Day = Omit<typeof source[number], 'prices'> & { prices: Partial<Record<string, number>> }
export const days: Day[] = source
export type Level = { kind: '压力' | '观察' | '支撑'; low: number; high: number; why: string }
export type Report = {
  date: string
  title: string
  summary: string
  levels: Level[]
  invalid: string
  horizon: number
  service: string
}

export const latest: Report = {
  date: '2026-12-25', horizon: 5, service: '收盘复盘',
  title: '反弹接近前高，量能还没跟上',
  summary: '收盘从 4.16 元回升到 4.23 元，但今天只成交了 91.47 万手。先看能否放量站上 4.26 元。',
  levels: [
    { kind: '压力', low: 424, high: 426, why: '今天上探 4.26 元，收盘又回到区间下方。' },
    { kind: '观察', low: 421, high: 421, why: '该价近 20 日的成交中，74.8% 集中在最近 5 日。' },
    { kind: '支撑', low: 417, high: 419, why: '12 月 14 日至 17 日多次在这里成交，留意回踩时是否缩量。' },
  ],
  invalid: '若收盘跌破 4.17 元，反弹判断失效。',
}

export const prior: Report = {
  date: '2026-12-18', horizon: 5, service: '收盘复盘',
  title: '低点继续下移，先看能否收复 4.20 元',
  summary: '12 月 11 日放量下跌后，今天再次创出阶段新低。反弹若不能站回前期成交密集区，弱势可能延续。',
  levels: [
    { kind: '压力', low: 420, high: 422, why: '12 月 11 日的收盘价附近，随后几次反弹都没能站稳。' },
    { kind: '观察', low: 418, high: 418, why: '14 日和 16 日在此价各成交超过 50 万手。' },
    { kind: '支撑', low: 414, high: 416, why: '今天最低 4.14 元，收盘回到 4.16 元。' },
  ],
  invalid: '若放量收复 4.22 元，需要重新评估弱势判断。',
}

export function sampleReport(service: string, horizon: number): Report {
  const outlook = horizon === 1
    ? { title: '明日先看 4.21 元能否守住', summary: '本周后三天成交量都低于周一。若低开，先看 4.21 元附近能否重新出现承接。' }
    : horizon === 10
      ? { title: '反弹仍在前期下跌区间内', summary: '未来两周先观察能否站稳 4.26 元，再看 12 月 11 日放量下跌留下的压力。' }
      : { title: '成交重心上移，关注 4.21 元', summary: '4.18 元与 4.21 元都成交了 8 天，但最近 5 日的成交占比分别为 19.0% 和 74.8%。回踩时观察买盘能否延续。' }
  return { ...latest, ...outlook, service, horizon }
}

export function snapshot(date: string) {
  return days.filter(day => day.date <= date).slice(-20)
}

export function distribution(window: Day[]) {
  const top = Math.round(Math.max(...window.map(day => day.high)) * 100)
  const bottom = Math.round(Math.min(...window.map(day => day.low)) * 100)
  return Array.from({ length: top - bottom + 1 }, (_, index) => {
    const price = top - index
    const values = window.map(day => day.prices[price] ?? 0)
    const total = values.reduce((a, b) => a + b, 0)
    const recent = values.slice(-5).reduce((a, b) => a + b, 0)
    return { price, values, total, recent, best: values.indexOf(Math.max(...values)) }
  })
}
