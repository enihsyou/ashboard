export const endpointLabels = {
  'GET /api/breadth/distribution': '涨跌幅分布',
  'GET /api/events': '行情订阅',
  'GET /api/meta': '市场时段与指数名录',
  'GET /api/catalog': '股票与 ETF 名录',
  'GET /api/candles/{symbol}': '个股、ETF 与指数日 K',
  'GET /api/state/{trade_date}': '复盘行情',
  'GET /api/series': '分时走势与成交额',
  'GET /api/stock-quotes/events': '个股报价订阅',
  'GET /api/stock-quotes': '个股报价快照',
  'GET /api/anomalies/{trade_date}/history': '历史异动',
  'POST /api/config/send': '通过接收码发送配置',
  'GET /api/config/screens': '获取大屏列表',
  'POST /api/config/screens/{key}/request': '请求大屏配对',
  'POST /api/config/screens/{key}/pair': '确认大屏配对',
  'POST /api/config/screens/{key}/send': '向大屏发送配置',
  'POST /api/speech': '语音合成',
}

export const streamEventLabels = {
  'GET /api/events · calendar': '当日交易时段调整',
  'GET /api/events · clock': '服务端校时',
  'GET /api/events · snapshot': '行情快照推送',
  'GET /api/events · alerts': '异动补充提醒',
  'GET /api/events · update': '行情增量推送',
  'GET /api/stock-quotes/events · message': '个股报价推送',
}
