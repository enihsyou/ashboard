import { setMarketMeta } from '../src/market/market-meta.ts'

// Holiday tests supply their own overrides, independent of the day the suite runs.
setMarketMeta({ ...JSON.parse(process.env.ASHBOARD_TEST_META), changes: {} })
