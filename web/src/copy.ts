/**
 * Centralized Simplified Chinese UI copy for the 1920x461 TV A-share market dashboard.
 * Optimized for across-the-room readability with concise, market-native terminology.
 */
export const copy = {
  /** Top bar: 4 benchmark indexes, market status, timestamps, and controls */
  header: {
    brand: 'A 股看板',
    marketStatus: {
      trading: '交易中',
      preMarket: '盘前',
      middayBreak: '午休',
      closed: '已收盘',
      holiday: '休市',
    },
    asOfPrefix: '截至',
    updatedAt: '更新',
  },

  /** Data connection & freshness states */
  status: {
    live: '实时',
    demo: '演示',
    waiting: '等待数据',
    partial: '部分数据',
    delayed: '延迟',
    disconnected: '已断开',
    rest: '休市',
    stale: '数据过期',
  },

  /** View & appearance controls */
  controls: {
    scopeLabel: '统计口径',
    scopes: {
      hs: '沪深',
      hsj: '沪深京',
    },
    modeLabel: '页面比例',
    modes: {
      auto: '自动布局',
      tv: '电视比例',
    },
    themeLabel: '主题',
    themes: {
      light: '浅色',
      dark: '深色',
      system: '跟随系统',
    },
  },

  /** Column 1: Market breadth (涨跌统计) */
  breadth: {
    title: '涨跌统计',
    up: '上涨',
    down: '下跌',
    flat: '平盘',
    limitUp: '涨停',
    limitDown: '跌停',
    median: '中位数',
  },

  /** Column 2: Turnover & intraday cumulative capital flow (成交、分时资金累计) */
  turnoverAndCapital: {
    title: '累计成交额',
    turnoverLabel: '两市成交',
    forecastLabel: '预计全天',
    capitalFlowLabel: '分时资金累计',
    netInflow: '净流入',
    netOutflow: '净流出',
    mainForce: '主力',
    northbound: '北向',
    tooltip: {
      actualTurnover: '实际成交',
      forecastTurnover: '预计全天',
      todaySameMinute: '今日同时刻',
      yesterdaySameMinute: '昨日同时刻',
      minuteChange: '分钟变化',
      cumulativeFlow: '累计净额',
    },
  },

  /** Column 3: APAC markets */
  apac: {
    title: '亚太市场',
    nikkei225: '东京日经225',
    taiwanWeighted: '台北台湾加权',
    kospi: '首尔韩国KOSPI',
  },

  /** Column 4: Global commodities & futures */
  globals: {
    title: '全球市场',
    spotGold: '现货黄金',
    wtiCrude: 'WTI原油',
    eMiniNasdaq: '小型纳指当月连续',
  },

  /** Column 5: Speed movers (涨速前5 上 / 跌速前5 下) */
  rates: {
    title: '涨跌速',
    topGainers: '涨速前5',
    topLosers: '跌速前5',
    speedUnit: '%/分',
  },

  /** Column 6: Full-height recent individual stock anomalies */
  anomalies: {
    title: '个股异动',
    empty: '暂无异动',
    types: {
      surge: '急速拉升',
      plunge: '快速跳水',
      bigBuy: '大笔买入',
      bigSell: '大笔卖出',
      limitUpSeal: '封涨停',
      limitUpOpen: '打开涨停',
    },
  },

  /** Common units and empty/fallback labels */
  common: {
    noData: '--',
    yi: '亿',
    wanYi: '万亿',
    percent: '%',
  },
} as const;

/** Type of the dashboard copy dictionary. */
export type DashboardCopy = typeof copy;
