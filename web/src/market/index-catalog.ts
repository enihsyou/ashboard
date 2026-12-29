import { marketMeta } from './market-meta.ts'

const leadingLabels: Record<string, string> = {
  sh000001: '上证领先',
  sz399001: '深证领先',
  sz399006: '创业板领先',
  sh000688: '科创50领先',
}

export const mainlandIndexes = marketMeta.indexes
  .filter(index => index.session_key === 'CN')
  .map(index => ({ ...index, leadingLabel: leadingLabels[index.symbol] ?? index.name }))
export const shanghai = mainlandIndexes.find(index => index.symbol === 'sh000001')!
export const overseasIndexes = marketMeta.indexes
  .filter(index => index.session_key !== 'CN')
  .map(index => ({ ...index, sessions: marketMeta.sessions[index.session_key]! }))

export function swapMainIndex(indexes: typeof mainlandIndexes, position: number) {
  const next = [...indexes]
  next[0] = indexes[position]!
  next[position] = indexes[0]!
  return next
}
