import type { MarketMeta } from '../contract'

export let marketMeta: MarketMeta

/** 导入看板模块前先写入市场元数据，交易时段等常量在模块加载时就会读取它。 */
export function setMarketMeta(meta: MarketMeta) {
  marketMeta = meta
}
