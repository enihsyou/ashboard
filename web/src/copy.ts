/**
 * Centralized Simplified Chinese UI copy for the A-share market dashboard.
 * Optimized for across-the-room readability with concise, market-native terminology.
 */
export const copy = {
  /** Top bar: brand & market status */
  header: {
    brand: 'A 股看板',
    marketStatus: {
      trading: '交易中',
      preMarket: '盘前',
      middayBreak: '午休',
      closed: '已收盘',
    },
  },

  /** Data connection & freshness states */
  status: {
    waiting: '加载中',
    delayed: '延迟',
  },

  /** View & appearance controls */
  controls: {
    scopes: {
      hsj: '沪深京',
    },
    modeLabel: '布局',
    modes: {
      auto: '自动',
      tv: '电视',
    },
    themeLabel: '主题',
    themes: {
      light: '浅色',
      dark: '深色',
      system: '跟随系统',
    },
  },

  /** Market breadth (涨跌统计) */
  breadth: {
    title: '涨跌统计',
    up: '上涨',
    down: '下跌',
    flat: '平盘',
  },

  /** Turnover (累计成交额) */
  turnoverAndCapital: {
    title: '累计成交额',
    forecastLabel: '预计全天',
  },

  /** Speed movers (涨跌速) */
  rates: {
    title: '涨跌速',
    topGainers: '涨速前5',
    topLosers: '跌速前5',
  },

  /** Recent individual stock anomalies */
  anomalies: {
    title: '个股异动',
    empty: '暂无异动',
  },

  /** Common units */
  common: {
    yi: '亿',
    wanYi: '万亿',
  },
} as const
