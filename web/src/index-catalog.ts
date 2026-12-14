export const shanghai = { symbol: 'sh000001', name: '上证指数', leadingLabel: '上证领先' }
export const mainlandIndexes = [
  shanghai,
  { symbol: 'sz399001', name: '深证成指', leadingLabel: '深证领先' },
  { symbol: 'sz399006', name: '创业板指', leadingLabel: '创业板领先' },
  { symbol: 'sh000688', name: '科创50', leadingLabel: '科创50领先' },
]

export function swapMainIndex(indexes: typeof mainlandIndexes, position: number) {
  const next = [...indexes]
  next[0] = indexes[position]!
  next[position] = indexes[0]!
  return next
}

export const hongKong = {
  symbol: 'HZ5017', name: '恒生科技', source: 'indexes',
  sessions: [[570, 720], [780, 970]],
} as const
export const overseasIndexes = [
  hongKong,
  { symbol: 'N225', name: '日经 225', source: 'apac' },
  { symbol: 'KS11', name: '韩国 KOSPI', source: 'apac' },
  { symbol: 'TWII', name: '台湾加权', source: 'apac' },
] as const
