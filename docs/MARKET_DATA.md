# 行情来源与统计口径

采集周期与常量集中在 [constants.py](../backend/ashboard/constants.py)，采集任务由 [EltdxSource.collectors](../backend/ashboard/sources/eltdx.py) 声明并交给 [CollectorScheduler](../backend/ashboard/scheduler.py) 调度；五个市场的交易时段与标的精度分别定义在 [calendar.py](../backend/ashboard/calendar.py) 和 [instruments.py](../backend/ashboard/instruments.py)，经 `GET /api/meta` 统一下发给前端。服务生命周期与浏览器协议见[架构说明](ARCHITECTURE.md)。

## 数据来源

- 通达信行情通过 [eltdx](https://github.com/electkismet/eltdx) 采集，A 股统计、异动、榜单、搜索、自选股和个股报警仅覆盖沪深两市。所有报价统一采用 `float` 与按标的类别区分的小数精度（`price_decimals(kind)`：指数与股票 2 位，ETF 3 位），入口处过滤非正数或非法数值并记录告警日志。
- 大盘资金流向与海外指数的 HTTP 镜像切换和冷却降级共用 [http.py](../backend/ashboard/http.py) 的 `MirrorJsonClient` 与 `SourceChain`。大盘资金使用东方财富 `fflow/kline` 的沪深合并数据（`1.000001` 与 `0.399001`），单次只发一个请求，主站传输失败后切换备用站，两站均失败则独立冷却 5 分钟。同一交易日暂时取数失败时，保留内存中最近一次成功读取的曲线。复盘缺少本地分时归档时，按需通过 `push2his` 的 `fflow/daykline`（失败回退至 `33.push2his`，独立冷却 5 分钟）读取最近 60 个交易日的收盘汇总并在内存中复用。
- 海外轮播包含恒生科技、日经 225、韩国 KOSPI 和台湾加权。四项均优先读取东方财富 `trends2` 分时，用最新有效分钟的收盘价和昨收计算涨跌。恒生科技使用 `124.HSTECH`。东财不可用时，恒生科技回退到通达信扩展行情 `27 / HZ5017`，日经 225 和韩国 KOSPI 回退到 NAVER 证券图表接口，台湾加权回退到台湾证交所 MIS，盘中均标记为延迟。后端将分时时间转为北京时间，浏览器通过同源 SSE 接收。（[NAVER 日经 225](https://api.stock.naver.com/chart/foreign/index/.N225?periodType=day) · [NAVER KOSPI](https://api.stock.naver.com/chart/domestic/index/KOSPI?periodType=day) · [台湾证交所 MIS](https://mis.twse.com.tw/stock/api/getChartOhlcStatis.jsp?ex=tse&ch=t00.tw)）
- 部分通达信协议解析参考 [gotdx](https://github.com/bensema/gotdx/blob/c01a48c3d3da60c1242b8a6ef86c72e018ac5483/proto/get_unusual.go#L239-L243)，包括按报文中涨跌值的符号区分「盘中强势」和「盘中弱势」。

项目的 MIT 许可适用于 ashboard 自身的代码。第三方依赖和行情数据各有使用条件，向他人提供行情前请确认数据源的授权范围。

## 采集频率

下表是有看板连接时的目标间隔。每次读取的耗时计入间隔。服务启动时各采集一次，休市时按各市场的时段表暂停。

| 行情 | 刷新方式 |
| --- | --- |
| 四只 A 股指数报价 | 盘前快照每 5 秒一次，连续竞价时订阅通达信 `0x0547`，激活后接收推送，eltdx 默认每 7 秒在原连接续期 |
| 个股异动 | 2.5 秒，按沪深各自的偏移增量读取 |
| 沪深涨跌平家数、大盘分钟线、指数分时、指数资金、涨跌速榜 | 各 5 秒 |
| 涨跌幅分布 | 展开时按需加载，收起后停止；竞价和盘中每分钟刷新，午休和盘后各读取一次 |
| 大盘资金流向 | 20 秒 |
| 恒生科技、日经 225、韩国 KOSPI、台湾加权 | 各 30 秒 |

指数报价、指数分时、指数资金、大盘历史和涨跌家数共用 09:15–11:30、13:00–15:00 的采集时段。其他 A 股任务在 09:25–09:30 暂停常规轮询。各市场的交易日与半日市按「[年度安排 + 当天时段 + 固定兜底](#交易日历与休市数据源)」三层判定，确认休市或半日市休市时不再按常规工作日继续轮询。进入休市时刷新一次，随后释放连接。同一休市时段重新打开看板会复用已完成的收盘读取。恒生科技和日经 225 在休市时失败可额外重试三次，最后一个客户端断开后停止重试。

普通查询按协议共用连接池：TDX 7709 共用一个 6 连接客户端，MAC 最多 4 个独占借用的客户端，扩展市场使用独立连接池（当前按 1 个并发）。指数报价和个股报价等实时推送继续使用独立连接，收盘补采也保留独立实例。盘中常规采集与按需请求共用上述连接池；最后一个相关采集任务退出后，空闲连接立即释放，尚在使用的连接等归还后再关闭；无常规采集时，按需查询用完即释放。

## 交易日与开盘

[MarketHistory](../backend/ashboard/sources/market_history.py) 维护当前和上一交易日，供缺少日期的采集结果共用。

有看板连接时，工作日 09:14 单独读取一次大盘分钟线。主板、创业板和科创板都出现当日 09:31 首点时，即使成交额和涨跌家数仍为零，也按首点日期切换交易日，清空上一日 A 股实时行情，保留上日成交额曲线。三个板块尚未对齐时从 09:15 起继续检查，已切日则等到 09:25 撮合后再读大盘分钟线。涨跌家数从 09:15 开始采集，确认交易日后发布。

09:15 起每 5 秒批量查询四只指数快照，指数资金也从此时开始采集。确认交易日后，指数即使尚未成交也显示上游最新价，最新价为零时使用昨收。09:29:30 从快照轮询切换到指数订阅，09:30 起发布连续竞价推送。涨跌速榜等待当日大盘分钟线。

指数分时图从 09:15 起按原样显示通达信返回的当前交易日价格点。若上游先返回昨收水平，再以撮合结果更新同一时点，图上同步替换该点。大盘首点的成交额和涨跌家数在各自有值后显示。撮合后首点会持续更新，到 09:31 才参与上日同期对比和全天预测。

指数报价和分时图分别记录各自的行情时间。上游没有提供可确认的时间时，该字段留空。分时图可用当日最后一个有效数据点的时间判断延迟。指数旁的小钟取报价和分时中较早的可用时间，按该市场工作日交易时段累计延迟，超过 2 分钟（由 `/api/meta` 的 `quote_delay_ms` 统一定义为 120000 毫秒）才在盘中显示。午休、隔夜和周末不计时。

有看板连接时，工作日 09:29:30 和 12:59:30 提前激活指数报价订阅。指数分时、大盘分钟线、涨跌家数和指数资金早盘沿用竞价期间的连接，午后开盘前 30 秒预连接。指数分时同时连接 TDX 和 MAC，指数资金只连接 MAC，大盘分钟线和涨跌家数只连接 TDX。预热期间的订阅报价只用于比较价格变化，开盘后沿用同一订阅并立即开始轮询。日志记录订阅开始、激活、各路预连接完成、本次订阅首次变价，以及当天各时段首次收到的新分时点。开盘耗时以服务端北京时间为准。

## 沪深统计与分钟对齐

实时涨跌平家数合计沪深主板、创业板和科创板三组通达信涨跌数据（`sh880015`、`sh880035`、`sh880045`）。分时、昨日对比和历史复盘按分钟对齐三个板块的总值指数（`sh880011`、`sh880031`、`sh880041`），相加得到涨跌家数和成交额。历史收盘平盘家数取前三个涨跌指标同日的日 K 最低值之和。回放按当天参与统计的股票总数保持不变来估算每分钟平盘数，用收盘时涨、跌、平三项之和减去该分钟的上涨和下跌家数。日 K 最高值还包含没有参加涨跌平统计的股票。

涨跌幅分布通过 `GET /api/breadth/distribution` 单独加载。后端共用通达信 `7709`（`0x054B`）连接池，按代码排序四路并发分页读取（每页 80 只）；计入有成交量或开盘金额的沪深个股，计算分布、均值和中位数。并发请求共享查询，同一交易阶段内的结果从发起查询起复用 60 秒。浏览器收起图表后停止轮询，同一交易日再次展开时先用灰色柱条显示上次结果，刷新成功后恢复颜色。

大盘、国内指数和恒生科技备用源的分钟 K 线首次读取完整窗口，同日后续只读取交易分钟缺口，并覆盖可能仍在变化的末尾两根 K 线。所有分时曲线（指数、涨跌家数、资金流向、累计成交额、个股与 ETF）统一通过 `GET /api/series?symbols=...&date=YYYY-MM-DD` 按需读取；浏览器用 `trade_date` 和 `previous_trade_date` 分别请求 `turnover`，盘中按 `charts.turnover.rev` 变化携带 `cursor` 增量刷新当日序列，历史与复盘查询不会影响实盘订阅。缺少上一交易日日期或完整分钟线时省略对比和预测。今日曲线和上一交易日曲线各自在收到数据后渐入。日经 225、韩国 KOSPI 和台湾加权分时使用上游的整段响应，四个 A 股指数通过通达信 MAC 分时接口读取各自的领先黄线和动量，上证领先优先使用通达信当日分时的均价字段。主力净额和主买净额每 5 秒批量查询一次，按指数代码写入 `index_funding`。

[rankings.py](../backend/ashboard/sources/rankings.py) 从同一次 MAC 排行请求读取涨跌速、成交额和换手率（百分数），缺失时不补查。[calendar.py](../backend/ashboard/calendar.py) 与 [minute_bars.py](../backend/ashboard/sources/minute_bars.py) 提供实盘与复盘共用的分钟标签和归整规则：通达信把上午最后一根分钟线标为 `13:00` 时，在数据进入系统时即统一归整为 `11:30`。

指数主图在昨收线两侧显示通达信 MAC 分时动量，柱高使用独立比例。大盘资金流向的单位为元。主力净流入等于超大单与大单净流入之和，零轴上的红绿柱表示主力净流入较上一交易分钟的增减。

## 海外行情

四个海外指数与 A 股五个市场的常规固定兜底时段统一由 [calendar.py](../backend/ashboard/calendar.py) 定义并随 `/api/meta` 下发（北京时间：A 股 09:30–11:30、13:00–15:00；恒生科技 09:30–12:00、13:00–16:00；日经 225 08:00–10:30、11:30–14:30；韩国 KOSPI 08:00–14:30；台湾加权 09:00–13:30），并结合年度休市安排与当天分时时段共同决定实际开闭市与节假日状态。东财请求与日经、韩国、台湾的备用请求全局串行，单次超时 10 秒。东财断连或超时后，四个指数共用 5 分钟冷却期，期间直接请求备用源。主备均失败时保留最近一次成功的行情。[NAVER 日经 225 元数据](https://api.stock.naver.com/index/.N225/basic) 将日经 225 标记为延时 15 分钟。

海外市场卡片每 10 秒轮换，底部线段可手动切换。分时横轴以北京时间标注，各交易时段首尾相接，休盘处用竖虚线分隔。A 股交易时间之外的部分使用较深背景。

## 交易日历与休市数据源

以下接口与日历规则于 2026-12-24 至 2026-12-25 实测。五个市场的年度休市与港股半日市统一由本地轻量库 `holidays`（[vacanza/holidays](https://github.com/vacanza/holidays)）在 [holidays.py](../backend/ashboard/holidays.py) 按年惰性生成并常驻内存缓存，无需定时抓取外部日历接口或磁盘持久化。

### 项目判定层级与展示规则

- **三层判定顺序**：① **年度安排**（`holidays.financial_holidays` 覆盖 A 股、港股、日本、韩国、台湾的全天休市及港股半日市）→ ② **当天时段**（复用海外分时 `trends2` 返回的当日实时交易窗口）→ ③ **固定兜底**（[calendar.py](../backend/ashboard/calendar.py) 的常规北京时间时段表与周末规则）。
- **节假日标识规则**：仅在确认命中节假日全天休市或半日市休市时段时显示节假日标识；**普通盘后收盘与常规午休不显示节假日标识**。

### 本地交易所日历（`vacanza/holidays`）

按 `(SessionKey, year)` 惰性缓存周一至周五的休市日与半日市，不发起外部网络请求：

- **A 股（`XSHG`，`zh_CN`）**：包含法定假日及国务院年度调休休市日。
- **港股（`XHKG`，`zh_CN`）**：同时读取 `PUBLIC` 全天休市与 `HALF_DAY` 半日市（农历除夕、平安夜、新年前夕，去除名称尾部「（半日交易日）」）。
- **日本（`XJPX`，`zh_CN`）**：包含日本法定假日及 12/31、1/2、1/3 银行休市日，2026–2027 年实测与 JPX 官网完全一致。
- **韩国（`XKRX`，`en_US`）**：包含韩国公休日与年末休市日（`End of Year Holiday`）。
- **台湾（`XTAI`，`zh_CN`）**：包含法定假日及台湾证交所特有的农历除夕前两天「无交易（仅办理结算交割）」，不受 `www.twse.com.tw` 经 `cdn.hinet.net` 在中国大陆直连的 DNS 污染影响。

若某市场临时新增一次性特休日或临时调休，需随 `holidays` 依赖升级同步；当日实盘时段仍由第二层 `trends2.f14` 校验。

### 参考外部数据源：东财国内休市日历（未接入生产）

以下外部接口曾用于核验与交叉比对，留作后续排查或重新接入在线日历时的参考：

- **来源**：东财休市日历页 `https://data.eastmoney.com/dcrl/close.aspx` 及其前端脚本 `/newstatic/js/dcrl/close.js`，实际请求数据中心接口 `https://datacenter-web.eastmoney.com/api/data/v1/get`（报表 `RPTA_WEB_ZGXSRL`）。
- **上游字段口径**：
  - `MKT`：精确筛选 `A股` 或 `港股`，**不要混入互联互通**（沪深股通、港股通通道休市与正股交易所休市不一致）。
  - `SDATE`、`EDATE`：休市起止日期，**含首尾两天**。
  - `XS`：字符串类型；值为 `"1"` 表示**半日市**，否则为**全天休市**。
  - `HOLIDAY`：上游说明文案中偶尔出现 `13:00` 等字样，**该文案中的 `13:00` 不可靠**，半日市判定以 `XS` 为准，不能从 `HOLIDAY` 文案解析休市时刻。
  - **覆盖与核验**：2026 年港股休市及半日市记录实测与 HKEX 官方 CSV 逐日完全一致；**不覆盖日本、韩国、台湾市场**。
- **对比说明（东财国际 `hafoo` `tradeDate`）**：[按月查询](https://emisdatacenterzp.hafoo.com.cn/operate/api/official/tradeDate?year=2026&month=12)能区分交易和休市，但港股半日市仍标为正常。A 股通也不能代表沪深交易所（如 2026-12-25 圣诞节 A 股正常交易，但 `ashareState` 标为休市）。

可复用的年度查询示例（2026 全年）：

```sh
curl -G 'https://datacenter-web.eastmoney.com/api/data/v1/get' \
  --data-urlencode 'reportName=RPTA_WEB_ZGXSRL' \
  --data-urlencode 'columns=ALL' \
  --data-urlencode 'pageSize=200' \
  --data-urlencode 'sortColumns=SDATE' \
  --data-urlencode 'sortTypes=-1' \
  --data-urlencode "filter=(SDATE>='2026-01-01')(SDATE<'2027-01-01')"
```

### 上游与项目校验：海外 `trends2` 当天时段（`f14`）

- **上游字段**：复用 [eastmoney.py](../backend/ashboard/sources/eastmoney.py) 的 `trends2/get` 请求，在 `fields1` 中新增 `f14` 后，上游返回 `data.tradePeriods.periods` 数组，元素形如 `{"b": 202612240930, "e": 202612241200}`（北京时间 `YYYYMMDDHHMM` 整数，分别表示连续交易段起止时刻，如 2026-12-24 港股半日市仅早盘 `09:30–12:00`）。
- **项目校验规则**：全天休市或盘前尚未刷新时，上游可能仍返回上一交易日的 `tradePeriods`。项目使用时必须确认 `periods` 属于**北京时间今天**，且与该次分时行情自身的交易日期一致；**不能仅凭昨日遗留数据断言今天休市**。

[《从东财爬取分时数据》](https://zhuanlan.zhihu.com/p/653608581) 有 SSE 响应样例。下表为单独指定 `fields1` 后在 `trends2/get` 实测的响应键。可将示例中的 `fields1` 改成 `f14`，观察 `data` 下除 `trends` 外的字段。不要套用其他行情接口的同名编号。

| fields1 | 响应键 | fields1 | 响应键 | fields1 | 响应键 |
|---|---|---|---|---|---|
| f1 | code | f8 | preClose | f15 | qtMiscType |
| f2 | market | f9 | beticks | f16 | volUnit |
| f3 | type | f10 | trendsTotal | f17 | hisPrePrices |
| f4 | status | f11 | time | f18 | nameLong |
| f5 | name | f12 | kind | f19 | ocaTrendsNum |
| f6 | decimal | f13 | prePrice | f20 | ccaTrendsNum |
| f7 | preSettlement | f14 | tradePeriods | f21 | nocaTrendsNum |

恒生科技样本追加 `f22` 到 `f40` 没有新增响应键。未验证 `status` 枚举含义，不用它推断休市。通过 `/api/meta` 的 `changes` 和 SSE 的 `calendar` 事件同步当日特殊时段，空时段表示全天休市。

可复用的分时与时段查询示例（以恒生科技 `124.HSTECH` 为例）：

```sh
curl -H 'Referer: https://quote.eastmoney.com/' \
  'https://push2.eastmoney.com/webguest/api/qt/stock/trends2/get?secid=124.HSTECH&fields1=f1,f2,f3,f4,f5,f6,f7,f8,f14&fields2=f51,f52,f53,f54,f55,f56,f57,f58&ndays=1&iscr=0'
```
