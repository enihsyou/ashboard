import { setMarketMeta } from '../src/market-meta.ts'

setMarketMeta(JSON.parse(process.env.ASHBOARD_TEST_META))
