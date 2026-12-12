export const shanghai = { symbol: 'sh000001', name: '上证指数' }
export const secondaryIndexes = [
  { symbol: 'sz399001', name: '深证成指' },
  { symbol: 'sz399006', name: '创业板指' },
  { symbol: 'sh000688', name: '科创50' },
]
export const mainlandIndexes = [shanghai, ...secondaryIndexes]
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
