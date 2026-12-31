# 看板架构与开发

看板由一个 FastAPI 进程和一个 React 页面组成。所有页面共用进程内行情。浏览器各自保存偏好、判断报警并播放语音。运行服务只需一个 worker，增加 worker 会重复采集，还会让同一浏览器的推送与分时请求落到不同快照上。

[行情来源与统计口径](MARKET_DATA.md) · [界面与交互](DESIGN.md) · [报警指南](ALERTS.md) · [AI 分析与 Webhook](ANALYSIS.md) · [工程约定与已决设计](#工程约定与已决设计) · [开发检查](#开发检查) · [更新预览图](#更新预览图)

## 一次报价更新经过哪里

| 环节 | 代码入口 | 维护时要注意 |
| --- | --- | --- |
| 采集与调度 | [sources/eltdx.py](../backend/ashboard/sources/eltdx.py)、[scheduler.py](../backend/ashboard/scheduler.py) 与 [calendar.py](../backend/ashboard/calendar.py) | 数据源只声明采集任务、时段与连接释放；五个市场的时钟、标的精度与共享采集常量集中在 [calendar.py](../backend/ashboard/calendar.py)、[instruments.py](../backend/ashboard/instruments.py) 和 [constants.py](../backend/ashboard/constants.py)。 |
| 发布与增量 | [service.py](../backend/ashboard/service.py)、[incremental.py](../backend/ashboard/incremental.py) 与 [intraday.py](../backend/ashboard/intraday.py) | 采集结果以 [Observation](../backend/ashboard/models.py) 进入 [IncrementalEngine](../backend/ashboard/incremental.py)。标量状态 [MarketState](../backend/ashboard/models.py) 与内存点列 [SeriesStore](../backend/ashboard/intraday.py) 分离，所有映射按 `symbol` 键控，[MarketPatch](../backend/ashboard/models.py) 只推变化字段或单个标的。 |
| 推送与接口 | [api/events.py](../backend/ashboard/api/events.py)、[api/charts.py](../backend/ashboard/api/charts.py) 与 [api/securities.py](../backend/ashboard/api/securities.py) | SSE `/api/events` 只推标量状态和 `charts[key].rev`，曲线统一走 `GET /api/series` 增量游标，慢客户端按自身版本一次追齐。 |
| 同步与视图 | [market-stream.ts](../web/src/market/market-stream.ts)、[market-sync.ts](../web/src/market/market-sync.ts) 与 [use-dashboard-view.ts](../web/src/use-dashboard-view.ts) | [MarketSyncEngine](../web/src/market/market-sync.ts) 合并补丁并按 `rev` 补拉分时，未变化分区保持引用稳定；[dashboard-view.ts](../web/src/dashboard-view.ts) 用 `DashboardCapabilities` 统一驱动实时、暂停、复盘、回放与模拟。 |
| 显示与交互 | [app.tsx](../web/src/app.tsx)、[panels](../web/src/panels) 与 [charts](../web/src/charts) | 卡片读取自己的分区与能力开关；图表遵守三层边界，主题颜色、间距和动效收敛在 [theme.css](../web/src/styles/theme.css)。 |

## 订阅与缓存

服务启动时在后台预热，每个采集任务尝试读取一次；预热期间接入的 `/api/events` SSE 客户端共享同一组采集任务。[CollectorScheduler](../backend/ashboard/scheduler.py) 管理任务生命周期：预热结束后无人接入或最后一个 `/api/events` 客户端断开时，常规采集继续按市场时段运行 5 分钟。期间重连会取消倒计时，复用原采集任务、连接和缓存。连续空闲满 5 分钟后停止派发读取，已派发的同步读取完成后释放 TDX 和 MAC 连接。进程关闭时跳过宽限期。各市场的收盘归档独立运行。

空闲到期时清空标的分时与日 K 池、语音内存缓存及所有 `SingleFlightCache` 的过期条目。保留磁盘 MP3、行情快照、归档和仍有效的 ETF、复盘等缓存。客户端重连后先收到内存快照，上一轮同步读取结束后恢复采集，并通过 `update` 事件推送增量补丁。宽基 ETF 放量同样由后端按需共享一分钟 K 线采集与检测：首个订阅者加入后启动并推送放量区间，最后一个订阅者离开后停采；客户端重连只补齐已有放量区间，不补发起点提醒。

配置接收统一使用 WebSocket `/api/config/ws`（后端 [api/transfer.py](../backend/ashboard/api/transfer.py)，前端 [config-socket.ts](../web/src/config/config-socket.ts)），首帧指定接收模式。临时模式 `temporary` 的 6 位接收码 120 秒内可用一次，断线失效；大屏模式 `trusted` 在首帧携带密钥与设备名，断线后自动重连并重新注册。首帧非法或超时以 `1008` 关闭并记录日志，服务端用 `asyncio.TaskGroup` 实时感知断线并清理在线会话。

行情订阅每次连接先收到 `clock`，当天有交易时段调整时紧接着收到 `calendar`，然后收到 `snapshot`。之后按变化推送 `update`（[MarketPatch](../backend/ashboard/models.py)）和独立的 `alerts` 事件（用于传递溢出前 24 条列表的新增个股异动，不混入快照主体）。后端使用两市全部新增个股异动，按发生时间在最近 60 秒内对打开涨停和打开跌停分别按股票去重。达到 10 只时通过独立的 `wave` 事件向在线连接推送炸板潮或翘板潮，连续达标不重复发送，快照和历史分页均不携带此事件。服务端每分钟通过同一连接再发送一次 `clock`，值为发送时的 Unix 毫秒时间戳。每次校时后，若交易时段调整有变化，服务端会在行情前发送 `calendar`，恢复常规时段时发送空对象。浏览器以 `performance.now()` 推进校准后的时间，供北京时间、倒计时、报时、延迟判断和 ETF 报警使用。诊断统计里的设备时钟偏差按接收时间估算，包含传输延迟。快照的 `generated_at` 保留原生成时间，缓存和休市快照不参与校时。

同一交易日内，[IncrementalEngine](../backend/ashboard/incremental.py) 为每个标量分区及 `quotes`、`charts`、`stocks`、`index_funding` 映射中的单个标的记录修订号，落后的订阅者按自己的起点一次补齐变化。交易日切换时重发 `snapshot`，让客户端清除旧日行情。

[SnapshotCache](../backend/ashboard/cache.py) 常规采集时每 5 分钟至多保存一次，预热结束、交易时段结束一分钟后及正常关闭时另行保存有变化的标量快照 `state-YYYY-MM-DD.json`（不含点列，通过 [cache_utils.py](../backend/ashboard/cache_utils.py) 原子替换写入）。写入只锁定磁盘操作，其他采集器可以继续发布；写完只记录本次落盘的版本，后续更新仍待保存。快照按交易日保留最近两份，超过 7 个自然日过期。重启时先恢复标量快照并将数据源标记为延迟，再从 [DaySeriesLog](../backend/ashboard/history.py)（`series-YYYY-MM-DD.jsonl`）回填已有曲线，尚未落盘的曲线保持 `loading` 状态等待补采。完整 240 分钟的成交额历史直接作为 `TurnoverSeries` 存在 `DaySeriesLog` 中，不再维护单独的 `turnover.json`。

## 分时与按需查询

[api/shared.py](../backend/ashboard/api/shared.py) 创建共用行情实例。[api/charts.py](../backend/ashboard/api/charts.py) 提供元数据、统一分时、涨跌幅分布、复盘状态和异动历史。[api/securities.py](../backend/ashboard/api/securities.py) 提供股票与 ETF 名录、统一日 K、分价成交、股票与 ETF 的报价快照与订阅。

- `GET /api/meta`：下发五个市场（`CN`/`HK`/`JP`/`KR`/`TW`）的交易时段、集合竞价窗口、收盘集合竞价起点、统一的报价延迟阈值 `quote_delay_ms`（120000 毫秒）和指数名录。前端启动后同步刷新本地市场元信息，不再在两边重复硬编码时段和延迟阈值。
- `GET /api/etf-activity/events?trade_date=YYYY-MM-DD` 订阅宽基放量，首包和后续更新均以 `rows` 提供各标的最新分钟序号和当日达标分钟，以 `surges` 提供同步放量区间、起点成员和跟踪指数，收盘后以 `final` 结束。复盘通过 `GET /api/etf-activity?trade_date=YYYY-MM-DD` 一次读取。启用归档时，`etfs-YYYY-MM-DD.json` 保存首次查询的当日名单和跟踪指数。旧归档缺少跟踪关系时只汇总产品数量。缺少当日名单时只能按最新可得规模回推，无法还原历史规模。
- `GET /api/series?symbols=...&date=YYYY-MM-DD&cursors=...&review=false`：统一批量分时入口，支持所有指数代码、`breadth`、`turnover`、`funding`、沪深个股与 ETF，返回按代码键控的 `Series` 字典。海内外指数、涨跌家数、资金流向和累计成交额的点列都留在服务端内存 [SeriesStore](../backend/ashboard/intraday.py) 中，SSE 快照和增量补丁只推标量状态与 `charts[key].rev`，浏览器看到 `rev`、日期或状态变化后按需补拉。
- `GET /api/candles/{symbol}?closed=false`：统一日 K 入口，覆盖个股、ETF 以及海内外指数。可选正整数 `limit` 从结果末尾取指定根数，按实际可用的日 K 计数。多日报警复用完整图表或用 `limit=20` 一次覆盖所有周期，短序列不替代图表缓存。传 `closed=true` 时先按对应市场时钟筛出已收盘交易日，再应用 `limit`。省略 `limit` 时返回全部符合条件的可用日 K。
- `GET /api/price-profile/{symbol}?days=20` 仅接受沪深个股和 5、10、20、30 日窗口。按上证指数已收盘日期对齐，最早到个股首根可用日 K。缺日 K、零成交、缺明细和校验失败分别保留日期和状态，近 5 日不会因此向前补位。
- `GET /api/state/{trade_date}`：按交易日读取复盘标量快照 `MarketState`（响应头 `Cache-Control: no-store`）。
- `GET /api/catalog?q=...&kind=...&limit=...`：统一返回带 `kind`（`stock` / `etf`）的 `SecurityRef` 名录，服务端按上海交易日缓存，支持按代码或名称过滤。

价格曲线按 `kind` 区分。境外指数 `overseas` 只带时间、价格和可选成交额，个股 `price` 还带分钟高低价，内地指数 `index` 可再附领先值和动量。内地完整价格曲线含 09:30 开盘点和 240 个分钟收盘点。ETF 放量序列 `etf` 保留从 0 开始的 240 个分钟序号，`opening` 单独保存开盘点，展示和报警时拼到曲线开头。成交额、涨跌家数和放量基线仍按 240 根分钟线计算。

涨跌家数 `movers` 与涨跌停家数 `limits` 各自包含 `up`、`down`，平盘家数 `flat` 单列。实时快照等三个板块的两组计数齐备再更新。分时按分钟回填涨跌停家数，优先保留盘中采样，复盘没有记录时省略 `limits`。

资金分时点的 `market` 与快照的 `funding.current` 共用五项净额，主力、超大单、大单、中单和小单同时到齐才采纳。沪深 300 净额与指数大单样本按分钟另行对齐，缺失时省略。

累计成交额和上日对比都通过 `GET /api/series` 读取（`symbols=turnover`），首帧提供 `trade_date` 和 `previous_trade_date`，后者为空时只展示当日。单点结构为 `total`（截至该分钟累计金额）、`minute`（单分钟金额）和 `minute_change`（较前一分钟变化）。后端在入库阶段通过 [calendar.py](../backend/ashboard/calendar.py) 将内地上午末点 `13:00` 统一归整为 `11:30`，实盘与复盘共用同一条时间轴。

盘中刷新时，浏览器可把同一交易日、同一标的的上次响应 `cursor` 按 `symbols` 顺序拼成逗号分隔的 `cursors` 传回（新标的留空）。响应中的 `replace_from` 为从 0 开始的替换位置，浏览器保留此前的点，后面全部换成返回的 `points`。服务端用带进程随机密钥的 BLAKE2s 校验保留前缀、标的、日期和曲线类型，始终重发上一条曲线的最后一分钟。首次请求、复盘、前段修正、点列缩短或游标失效时，`replace_from` 为 `null`，返回整条曲线，服务端无需保存各浏览器的历史版本。

个股分时和宽基 ETF 详情分时只返回给请求方，服务端复用各自的行情缓存，查询不写入公共 `charts`，也不触发 SSE 更新。个股分时由浏览器按报价跨分钟校准，午休和收盘时补拉末点。宽基 ETF 放量由后端按每日筛选名单与前 10 个完整交易日基线统一检测并推送放量区间，前端不再为放量检测轮询多只 ETF 分钟线，仅在点击放量明细中的具体标的或历史复盘时按需载入对应分时；复盘时即使选中当天也传 `review=true`。

首次采集个股异动时，后端定位通达信当天记录的末尾，复用已读尾页，个股记录不足时再向前补读，推送最近 24 条。每轮新增但未进入前 24 条的个股异动通过独立的 SSE `alerts` 事件交给报警引擎，不为这些记录额外查询报价。列表滚到末尾时，浏览器通过 `GET /api/anomalies/{trade_date}/history` 按页请求更早的异动。

股票和 ETF 的报价与分时由 [security-series.ts](../web/src/securities/security-series.ts) 按交易日和证券代码共享，并与 [subscription-plan.ts](../web/src/market/subscription-plan.ts) 配合决定实际订阅集合。公共行情的 `snapshot` 和 `update` 用 `stocks` 按代码传送报价。异动历史页将事件和翻页游标放在 `anomalies`，随页报价放在 `stock_quotes`，异动与榜单行只保留事件或排名信息，入口层把报价交给共享池。两个采集器命中同股时取较新的价格，并保留榜单提供的换手率。缓存和历史分页只用于显示，个人订阅的实时报价独立驱动价格报警。已到达的正式分时与游标会被保留，避免较慢的旧请求覆盖更新的曲线。可见的涨跌速榜和异动行按交易日订阅分时，休市只读一次，暂停或离开可见区域时停止订阅。仅查看报价不会拉取分时。报价按分钟结束时间更新临时点，跨分钟时增量校准一次，午休和收盘时各补一次。同股请求至少间隔 5 秒，换交易日清空。首读和到期校正按交易日与复盘模式合批，每批最多 10 只，游标按代码顺序留空补位。北京时间 09:15 至 09:30 暂停当日实盘分时请求，开盘后自动恢复仍活跃的订阅，报价和复盘照常读取。后端继续按标的共享在途读取，分时内存缓存有效期为 3 秒。临时点只用于展示，正式分时返回后覆盖对应分钟，报警引擎读取正式分钟点作为涨速基线。

服务端首次读取个股分钟 K 线时，按已完成的交易分钟数加 2 根余量取数，排除午休，最多 240 根。后续按交易分钟缺口补齐并覆盖末尾两根。个股分时和日 K 共用 1,000 个标的的 LRU 池，按北京时间自然日清空。个股分时按标的保留完整曲线的 JSON 字节，读取或补尾时才还原分钟点，避免全天访问过的每个点都常驻一个 Pydantic 模型。盘中 3 秒内复用同股分时结果。收盘结算后（15:01 起）首次到期请求确认末点，缺少分钟时回读全天。只有收到收盘分钟且含开盘点共 241 点的当日曲线才写入 `ASHBOARD_CACHE_DIR/stock-minutes`，每个标的保留一份带日期的压缩文件。完整曲线在内存中不再按 3 秒刷新，逐出或空闲清理后以及复盘时可按交易日从磁盘恢复。不会主动补采所有浏览过的股票。浏览器不额外缓存分时响应，增量游标始终基于正式分时。

## 看板状态、布局与本地存储

[use-dashboard-view.ts](../web/src/use-dashboard-view.ts) 和 [dashboard-view.ts](../web/src/dashboard-view.ts) 统一管理实时（`live`）、暂停（`paused`）、历史复盘（`review`）、分时回放（`replay`）和分时模拟（`simulation`）五种模式，并通过 `DashboardCapabilities` 向所有面板下发能力开关，避免面板层拼接模式布尔条件。暂停、回放、模拟和复盘互斥，退出后回到最新行情。暂停时保留主画面，异动列表仍接收新条目并保持阅读位置；复盘与回放不再卸载主看板，也不中断后台实时连接——实时报警、语音播报和画中画继续使用真实行情，同时通过 `selectCharts` 将主屏分时拉取收缩到仅满足实时报警所需的曲线，返回实时后立即补齐主图。

卡片 ID 与 [layout.css](../web/src/styles/layout.css) 的网格区域同名，调整顺序只需修改对应宽度下的 `grid-template-areas`。看板宽度上限为 2460px。电视模式按 1920 × 460 等比缩放，自动模式随可用空间切换为单列、双列、三列或五列。

`web/src/panels` 组织面板，`web/src/charts` 负责图表绘制与交互，`web/src/styles` 定义布局和主题。全部颜色、间距、圆角、字号与动效时长统一在 [theme.css](../web/src/styles/theme.css) 中通过语义变量声明，系统减动效偏好（`prefers-reduced-motion: reduce`）也在同一处集中归零 `--motion-duration` 与 `--motion-repeat`。异动新条目亮起、榜单刷新提示等瞬时视觉反馈直接使用声明式 CSS `@keyframes`。

自选关注、报警设置和画中画共用 [SecurityPicker.tsx](../web/src/securities/SecurityPicker.tsx) 与 [use-security-search.ts](../web/src/securities/use-security-search.ts)。首次打开选择器时异步加载 `/api/catalog`，按北京时间当日缓存在内存中，跨日后自动刷新；全表就绪前或加载失败时，输入停顿 100 毫秒后通过同一接口的 `q`、`kind` 和 `limit` 参数检索，前端排除已选标的后最多展示 8 条。

前端统一通过 [storage.ts](../web/src/storage.ts) 读写 `localStorage`。行情缓存和按日历史只认当前格式。读取时遇到版本不符、内容无效或日期超出有效期，跳过该份数据，只在控制台记录警告，保留原键和值。成功写入后按保留天数清理，用户也可以手动清空缓存。

- 全部可导入导出的用户配置（主题、布局、自选关注、异动类型、全市场异动（含宽基 ETF 放量、炸板潮和翘板潮播报）、报警规则、新加自选模板、语音播报、个股指标）合并保存在单一版本键 `ashboard:config:v5` 中，内容与导入导出 JSON 完全一致，读取或导入 `v5` 时会自动忽略已移除的旧 ETF 逐只放量规则，保留 ETF 自选关注及其他报警；版本升级时，首次读取自动将最新旧键（如 `ashboard:config:v4`）中仍通过当前模块校验的模块移入新版，旧键原封不动留存至用户在「配置管理 → 旧版」手动清除，并支持查看原文或一键复制附带当前源码链接的转换提示交给 AI 处理；
- 运行统计（`ashboard:diagnostics:v2`）、画中画设置、大屏接收与配对凭据等设备私有状态各自使用独立的 `createStore<T>`（键名带 `:v<N>`）；
- 行情快照与上日成交额各保留最近 1 个有效交易日（8 天内有效），快照每 15 秒及离开页面时写入，重新打开时先显示未过期缓存，再接收服务端快照与补丁；
- [报警历史](../web/src/alerts/alert-history.ts)按北京时间日期保存，[本地个股异动](../web/src/market/intraday-history.ts)按交易日保存。两者使用 `DatedLog<T>`，各自保留最近 50 个有记录的日期，不限单日条数。实时列表只显示当前交易日，复盘时可查看本浏览器保留的所选日期条目。个股异动写入时按事件键去重，复盘时从事件表取名称和方向。播报结果直接保存状态键，展示时再取文案和颜色。

在时钟设置中展开「开发模式」，点击「清理并刷新」会清除本地快照、上日成交额、报警历史和新高新低记录，并随页面刷新释放内存中的证券名录与语音缓存；自选关注、报警规则、偏好设置、运行统计和服务端缓存均保留。

### 轻量运行统计与节能

浏览器只在本地汇总统计，不向后端上报。排查一次分价图加载时，先看下面三段，再对照[后端指标](#prometheus-性能指标)。

| 统计项 | 计时范围 |
| --- | --- |
| 请求均值 | 从发起 `fetch` 到收到响应头，失败和中止也计时。 |
| 响应体均值 | 只计处理成功的 GET JSON。读取包括等待剩余数据和解压，大小取解压后的字节数。处理包括解码、解析，分价成交还包括整理数据和合并增量。 |
| 分价图均值 | 按请求的交易日数分组。绘图从数据就绪开始，全程从发起请求开始，均计到热力图的 SVG 首次挂载。浏览器后续绘制不计时。复用数据切换范围不增加样本。 |

三项的样本可能不同。分价图全程均值直接取自同一次请求和挂载，不能用几列均值相加替代。

运行统计与诊断报告集中在 [telemetry.ts](../web/src/telemetry.ts) 与懒挂载的 [developer-diagnostics.tsx](../web/src/panels/developer-diagnostics.tsx) 中。热路径只累加内存计数，至多每 2000 毫秒（以及 `visibilitychange`、`pagehide` 时）合并落盘一次，避免在高频推送时同步写盘；只有用户展开「开发模式 → 运行统计与诊断」后才按 1 秒周期刷新展示，支持「复制诊断」和「清空统计」。统计涵盖各接口请求次数、失败数与平均耗时（标签定义在 [diagnostic-labels.js](../web/src/diagnostic-labels.js)）、SSE 推送计数、缓存命中与字节占用、报警与播报次数、画中画单帧平均/最长耗时以及设备时钟偏差。

浏览器同时支持 Document Picture-in-Picture 和视频画中画时，默认使用网页小窗，用户可切换到视频小窗。偏好随画中画布局保存在本机，旧设置缺少模式时沿用默认值。只支持一种模式时直接使用该模式。开启期间切换模式会在当前点击手势中直接打开新窗口并关闭旧窗口，保持画中画开启状态。两种窗口共用 [pip-pages.ts](../web/src/pip/pip-pages.ts) 的置顶和分页设置、[pip-session.ts](../web/src/pip/pip-session.ts) 的行情订阅、缺失报价补拉、变价记录和 8 秒轮播。会话把帧交给当前窗口的绘制器，计时器归显示行情的窗口管理。关闭开关或收到小窗的 `pagehide` 后释放会话。两种模式都参与主页面节能判断。

[pip-frame.ts](../web/src/pip/pip-frame.ts) 统一计算报价精度、分时坐标和逐行翻页进度。置顶行加最长分页决定窗口的初始尺寸，翻页时末页保留空位。单行用上方报价、下方分时图的卡片，变价渐变只覆盖报价行。双行加高行距和分时图，避免系统最小窗口高度把小窗撑得过宽。

- [网页小窗](../web/src/pip/DocumentPip.tsx) 在独立的 React 根节点中排版，复用主屏的滚动数字组件，用 SVG 绘制分时线和昨收虚线。窗口复制看板样式表和字体链接，主题跟随看板，字号和网格随窗口宽高调整。
- [视频小窗](../web/src/pip/pip-canvas.ts) 统一按 3× 绘制，宽 1170 像素。编辑器预览始终横排，按屏幕像素比绘制（最高 3×）。视频与主屏共用 [number-roll.ts](../web/src/ui/number-roll.ts) 的弹簧滚动动效。单只股票变价时重绘所在行，底色保持期间只重绘滚动的数字区。分时线通过 [charts/kernel.ts](../web/src/charts/kernel.ts) 的 `diffSeriesPoints` 比较前缀，同一分钟只改末点且比例不变时复用历史路径接上末段，跨分钟、历史修订或比例变化时重建路径。

页面活动状态由 [page-activity.ts](../web/src/page-activity.ts) 监测。页面隐藏，或画中画开启但主页面动画帧探测超过 1.5 秒无响应（收到一帧后每 2 秒探测一次），或 iPhone 开启画中画且连续失焦 1.5 秒时进入节能状态；恢复出帧或重新聚焦后退出节能。节能时保留主行情 SSE 和宽基 ETF 放量订阅，主看板分时请求收缩为只保留已开启涨速或跌速报警的指数，画中画与个股报警继续共用个股报价订阅；恢复时按当前交易日和已有游标补拉暂停的分时，不重连主行情。

### 图表三层边界与分时坐标

前端图表坚持三层边界，避免强行抽象出难以维护的万能图表基类：

1. **数学核** [charts/kernel.ts](../web/src/charts/kernel.ts)：只提供 `linearScale`（线性映射）、`relaxPositions`（重叠标签避让，保持原索引顺序）和 `diffSeriesPoints`（路径前缀比较），不碰 DOM、Canvas 或业务状态；
2. **通用分时图** [SeriesPlot.tsx](../web/src/charts/SeriesPlot.tsx) 按 [预设样式](../web/src/charts/plot-presets.ts) 绘制图形。[series-layout.ts](../web/src/charts/series-layout.ts) 先采样，再用 [plot-layout.ts](../web/src/charts/plot-layout.ts) 计算坐标轴和柱高，最后生成路径与极值标签。[useInspection.ts](../web/src/charts/useInspection.ts) 管理选点和固定状态。
3. **独立绘制器** 各自管理交互，包括 [报警阈值拖动](../web/src/alerts/AlertPlot.tsx)、[突破预览](../web/src/alerts/BreakoutEditor.tsx)、[日 K 缩放](../web/src/charts/ReviewCandles.tsx) 和 [画中画](../web/src/pip/pip-canvas.ts)。分时图与报警预览共用 [geometry.ts](../web/src/charts/geometry.ts) 的连线规则。午休前后的相邻交易分钟可以相连，缺分钟时断线。日 K 的均线按交易日排列，无需传入分钟坐标。

日内交易坐标和间隔统一用 [trading-time.ts](../web/src/market/trading-time.ts) 的 `tradingMinute`、`tradingSeconds` 或 `tradingMs` 按有序时段累计，开盘前为零，休市期间停在上一段收盘位置。判断时段和排列跨夜时间轴时用 [market-time.ts](../web/src/market/market-time.ts) 的自然整分钟 `clockMinute`。[models.py](../backend/ashboard/models.py) 校验分时键 `TimedPoint.time`（`HH:mm`）和异动时刻 `Anomaly.time`（`HH:mm:ss`，可带小数秒），格式说明随契约生成到前端。`market-time.ts` 用原生 `Temporal.PlainTime` 解析两种时刻，`beijingTime` 将整分钟写回分时键。海外分时图按 `marketMeta.sessions` 的常规时段铺满横轴，半日市收盘后保留空白。休市和延迟提示按 `marketMeta.changes` 中当日生效的时段判断。

| 样式 | 使用位置 | 显示内容 |
| --- | --- | --- |
| `full` 大图 | 主指数、涨跌统计、累计成交额、大盘资金 | 时间刻度、时段分隔线、上中下网格。底部成交额独占一栏 |
| `spark` 小图 | 指数小图、海外轮播、ETF 放量详情 | 有基准时画参考线，有海外交易时段时标出开收盘时间。成交额叠加显示 |
| `compact` 紧凑图 | 排行、异动列表 | 沿用小图样式，省略时间刻度和时段分隔线 |

纵轴随数据范围变化，昨收线和零轴都可以偏离绘图区中点。以下三个参数控制留白和柱高。

| 参数 | 取值 | 计算规则 |
| --- | --- | --- |
| `axisPaddingRatio` | 8% | 无基准线时，按数据跨度向两端各扩 8%。有基准线时，按两侧各自的最大偏离值向外扩 8% |
| `maxBarHeightRatio` | 33% | 从基准线起算，绝对值最大的红绿柱占绘图区高度的 33%，正负柱共用比例 |
| `minBaselineSideRatio` | 25% | 有从基准线伸出的非零柱时，基准线上下各留至少 25% 的高度。若某侧放不下柱子，再扩大该侧范围 |

全天数据都在基准线一侧时，另一侧按同样的最大偏离值留白。例如净流入在 -800 到 -100 之间时，计入零轴后的基础范围为 -864 到 64，再按分钟柱所需的空间调整。

标注极值时，数字中心距绘图区上下边缘至少留半行（9px）。比例留白不足时，围绕纵轴中点扩大范围，让基准线向中间移动，保留柱子所需的空间。两个标注优先换边保持水平，避不开曲线或其他数字时才折行。

绘图区高度已扣除时间刻度、顶部边距和独立成交额栏。33% 的规则适用于动量柱、差额柱和资金净流入柱。底部成交额柱由 `volumeLayout` 单独计算。

| 大图 | 基准线位置 | 曲线与柱子 |
| --- | --- | --- |
| 主指数 | 昨收（0%）自适应 | 叠加分时动量柱。宽度不足 210px 时隐藏两侧刻度 |
| 涨跌统计 | 有总家数时固定 0 到总家数，否则自适应 | 上涨和下跌共用纵轴；双击切占比面积图时下跌线位置不变 |
| 累计成交额增减幅 | 零轴自适应 | 增减幅曲线叠加当日与昨日同刻的金额差额柱 |
| 累计成交额双线 | 零轴自适应 | 当日、上日和预计成交额共用纵轴，预计值只用于绘图，不计入同刻差额柱和分钟明细 |
| 大盘资金 | 零轴自适应 | 两市主力净流入蓝线与沪深 300 黄线共用坐标，柱子表示两市主力每分钟净流入。[两线差额估算其余股票净流入](MARKET_DATA.md#指数资金与放量) |

### 历史复盘与个股日 K

复盘从 `GET /api/meta` 的 `review_days` 获取选日范围，通过 `GET /api/candles/sh000001?closed=true&limit=50` 读取最近 50 个已收盘交易日的上证日 K（默认显示最近 25 日），通过 `GET /api/state/{trade_date}` 读取当日标量摘要，并经 `GET /api/series?symbols=...&date=YYYY-MM-DD&review=true` 补齐当日曲线，确保即使选中刚收盘的当日也使用复盘补齐的分时。摘要与分时共用一次按日批量读取，服务端通过 [SingleFlightCache](../backend/ashboard/cache_utils.py) 最多保留 8 个交易日，黄线与资金完整时缓存 1 小时，缺失或当日复盘仅缓存 30 秒。四个 A 股指数的动量优先从当日归档恢复，黄线和缺失的动量从同日快照、通达信 MAC 单日分时补齐；MAC 按分钟起点标记时间，合并前向后移一分钟与分钟 K 线终点对齐。历史动量全天为零时视为缺失，底部成交额柱仍使用分钟 K 线的成交额；黄线缺点时用同日对应指数的逐笔行情补齐。上证复盘日 K 在浏览器内存缓存 5 分钟，复盘状态响应带 `Cache-Control: no-store`。

点击股票或 ETF 名称时，[SecurityChart.tsx](../web/src/securities/SecurityChart.tsx) 通过 `GET /api/candles/{symbol}` 按需加载日 K 线。后端从通达信读取最多 143 根日 K 线，前端最多展示 120 根，额外的 23 根为可见窗口起点的 BBI 计算提供收盘价。个股日 K 与整板复盘的上证日 K 共用 [ReviewCandles.tsx](../web/src/charts/ReviewCandles.tsx)。

个股详情首次切入「分价成交」才加载[独立图表](../web/src/charts/PriceProfile.tsx)和数据。窗口缩短时截取已加载的日期，切回日 K 保留两图各自的选择。[价档计算](../web/src/charts/price-profile.ts)始终以分为单位，默认按 1、2、5 的十进制倍数合成最多 40 档。自动档的最小档宽按当前窗口末次收盘价的万分之一向下取标准档，最低 0.01 元。手动仍可选 0.01 元。切换档宽保持图高，价档多于像素时，每个像素行绘制该行内所选指标最高的一档，方向键仍可逐档查看。左轴标档底，顶部显示完整区间。成交量和成交额按单格数值的平方根映射颜色，右侧横条以可见档最大累计值为满格。菱形标记当前档宽下的峰值，虚线标记区间末次收盘。点击只定位，不改变档宽。

[分价成交图](../web/src/charts/ProfilePlot.tsx)将悬停预览与点击选定分开。鼠标拖框或开启框选后单指拖动可放大日期、价格或两者，累计和近 5 日按框内日期重算。热图上的滚轮以指针位置缩放两轴，在右侧横条上只缩放价格。点上一步或在图中按 Esc 恢复上一视野和当时的 A/B 选段。双击或点全景清除缩放历史和选段，保留手选档宽。切换交易日范围时使用与图表同尺寸的骨架，标注直接绘在色带上，开关不改变坐标轴位置。

[分价统计](../web/src/charts/profile-analysis.ts)只使用当前已加载的成交明细。近 5 日集中倍数等于该档近 5 日成交占比除以同期全股近 5 日成交占比。左右拖动 A/B 图例可平移等长窗口，点选后在热图横拖可重新划定日期。两段对比按各自所选日期的全股成交量归一化，价格缩放不改变分母。日均价和日峰值二选一，疏密区可独立开关。两条线都用全天原始分价，不受合档和大额筛选影响，全天无成交或缺数据的日期断线。疏密区对可见档位按 1、2、1 平滑，达到平滑峰值 50% 的价档归为密集区，夹在密集区之间、不超过峰值 30% 的连续低量档归为稀疏区，遇空档截断。两者均为描述性标记。当前价档所在色带突出上下边界，悬停图例可预览同类区间，点按可固定或取消高亮。活跃时段按价档、日期、连续交易的 5 分钟时段去重，段均手数剔除开收盘撮合。联通演示只存日汇总，隐藏时段统计。

档位条可点击或用滚轮逐档切换。自动档随视野调整，手选档宽按股票代码通过 [storage.ts](../web/src/storage.ts) 存在当前浏览器，切周期、回全景或重新打开都保留。自动档在数字下方标线，切回该档清除这只股票的手选值。联通演示仅在演示内记住选择，使用本地历史快照，模拟分析流程不请求 Webhook。[帮助示例](../web/src/charts/ProfileExample.tsx) 复用这份快照，对照各价位的累计手数与近 5 日占比。

[分价成交](../backend/ashboard/sources/price_profile.py) 复用日 K 缓存，另用两个工作线程和独立的通达信连接按日读取历史汇总成交明细。[SingleFlightCache](../backend/ashboard/cache_utils.py) 先查内存，再由同一批请求的首个读取者查磁盘，只为缺少的日期连接通达信。内存最多保留 120 个标的交易日。磁盘按股票和交易日保存校验通过的明细，例如缓存目录下的 `price-profile/sh600050/2026-12-25.json.gz`。文件内记录股票代码、交易日、收盘价和成交量，日 K 修订或文件损坏时重新获取。文件原子替换，写入失败仍返回本次结果。磁盘文件不自动清理，删除后可按需重建。响应的 `cells` 按「价格（分）→ 时段 → 每条汇总成交记录的手数列表」传输有成交的格子，保留同一格内各条记录的金额差异。时段 0 和 49 分别为 09:25 和 15:00 撮合，1 至 48 从 09:30 和 13:00 起每 5 分钟一档，11:30 归入上午最后一档。

[响应](../backend/ashboard/api/profile_response.py)在工作线程中序列化并计算整个窗口的 `X-Profile-Version`。扩展窗口时，浏览器用 `base` 传回上个版本。仅当末尾各日与旧窗口完全相同时，响应才带 `X-Profile-Base` 并仅传更早的日期。跨收盘、补齐缺失日或修订导致版本不符时直接返回完整窗口。客户端接受 gzip 且响应至少 1 KiB 时启用快速压缩，仅作用于这个接口。

[浏览器](../web/src/charts/profile-loader.ts)按股票在图表生命周期内保留最新快照。解压后达到 128 KiB 的响应交给独立 Worker 解析并按日汇总原价成交量、日均价和日峰值。按价格升序排列的分价、分时数组通过转移缓冲区返回，合并日期、缩放、对比和活跃时段统计在主线程按当前视野计算。小响应或缺少 Worker 的环境直接运行同一套解析逻辑。

`actual_trades` 已去除竞价快照，另扣除盘后固定价成交。按原价累加整手数，与日 K 未取整的成交量相差须小于 1 手，全天成交量较大时另考虑单精度股数的舍入误差。整日未通过核对就不纳入统计，日 K 不用于推算成交分布。通达信一条明细可能汇总多笔撮合。

[大额筛选与推荐门槛](MARKET_DATA.md#个股分价成交)只在成交量和成交额下生效。浏览器按标的和交易日范围计算推荐值，滑块调整时直接过滤已加载的记录，不发请求。保留原价范围内筛选后手数为零的价位，避免坐标和框选范围变化。成交额先按每个原价的分值乘手数估算为元，再合并价格和日期。

### 报警与语音

报警子系统按职责拆成彼此正交的模块：

- [target-catalog.ts](../web/src/alerts/target-catalog.ts) 定义 `Target`（`index`、`funding`、`breadth`、`stock`、`etf`）及其能力矩阵，`watched` 只包含当前自选，`securities` 还包含移出自选后仍有规则的股票和 ETF。
- [alert-book.ts](../web/src/alerts/alert-book.ts) 通过 `ruleSpecs` 规格表统一驱动校验、编辑、批量管理与订阅元数据，并构造只读索引 `AlertBook`；
- [RuleBatch](../web/src/alerts/alert-batch.ts) 统一处理批量操作、单股异动设置和新加自选模板。自选股票默认开启异动，未关注股票需要显式规则才能保留在目录中。暂停必须保留这条规则。
- [breakout-view.ts](../web/src/alerts/breakout-view.ts) 为报警预览准备分时、日 K 和参考线。[breakout-monitor.ts](../web/src/alerts/breakout-monitor.ts) 跟踪实时极值和待播提醒。两者共用 [breakout.ts](../web/src/alerts/breakout.ts) 的周期与突破判定，预览不改动实时状态。
- [subscription-plan.ts](../web/src/market/subscription-plan.ts) 汇总 `AlertBook` 与排行榜、异动、自选和画中画的可见需求，输出统一的报价、分时和日 K 订阅清单；
- 规则在 `ruleSpecs`、异动在 [anomaly-types.ts](../web/src/alerts/anomaly-types.ts) 声明 `silence`。默认 `none`，`atOpen` 表示开盘静默，`atOpenExceptMultiDay` 只对实际命中的日内周期生效。[announcement-policy.ts](../web/src/alerts/announcement-policy.ts) 按事件发生时的交易时间判断静默。延后结算的极值保留突破时间。静默提醒更新行情状态、弹窗和历史，跳过全市场播报冷却和语音排队。
- [alert-engine.ts](../web/src/alerts/alert-engine.ts) 检测报警并应用静默策略，[announcement-scheduler.ts](../web/src/alerts/announcement-scheduler.ts) 按优先级调度和合并播报，[audio-player.ts](../web/src/alerts/audio-player.ts) 负责流式合成与播放。本地规则按 [rule-events.ts](../web/src/alerts/rule-events.ts) 的事件键合并，行情源异动按接口中的 `label` 合并。两类汇总语音分别带 `merged` 和 `merged-anomaly` 前缀，避免和已排队的领衔股去重。[use-market-alerts.ts](../web/src/alerts/use-market-alerts.ts) 与 [use-alerts.ts](../web/src/alerts/use-alerts.ts) 负责连接状态与行情分发，同股多条涨跌速规则共享同一份分时。宽基 ETF 放量由后端在有订阅者时共享一分钟 K 线并统一计算放量区间，向前端推送区间；单只和同步放量共用宽基语音开关，关闭后仍弹窗和记录，同时保留成交额图黄色高亮底纹、今日回放，以及点击明细时按需载入分时。

新增报警时先看数据需求。已有报价和分时能直接计算的规则留在浏览器。只缺少历史数据时，优先扩展通用行情接口。需要多步查询、跨标的统计或维护公共基准的事件由后端按需统一检测。各设备独立保存个人阈值，决定如何展示、合并与播报。接入时同步当前状态，不补播过期事件。

报警引擎在浏览器中处理实时推送，复用 `/api/events` 的指数、资金、异动以及独立的 `alerts` 溢出事件。共享池合并画中画和价格报警所需的证券代码，通过一条 `/api/stock-quotes/events` 连接接收报价，仅在代码集合变化时重建连接，关闭画中画后仍保留报警订阅。后端按所有在线设备所需的个股和 ETF 代码取并集，相同集合或子集接入时直接发送池内最新报价。并集变化时释放旧订阅后再按新集合激活，慢连接按标的保留最新价，各端只收到自己订阅的标的。开盘后，后端通过通达信 `0x0547` 订阅个股报价，激活后接收主站推送并每 7 秒续期，午休、收盘和最后一个客户端断开时结束上游订阅。首次连接或重连时先建立基准，历史分页和缓存快照不进入报警。异动只按事件 ID 去重，同股同类型的新事件也会触发报警。阈值规则只在进入触发区间时报警，同规则同方向冷却 60 秒。

报警配置复用快照里的指数分时和主力净流入。个股与 ETF 优先复用已有报价，缺少新鲜报价时通过 `/api/stock-quotes?symbols=sz000001,sh600000` 批量获取快照；预填价格可取自分时末点。规则预览使用独立状态，和实时引擎共用阈值、越界及冷却逻辑，不触发播报。配置导入导出（v5）直接携带完整 `SecurityRef`、`Rule` 与自选模板结构，由 [config-transfer.ts](../web/src/config/config-transfer.ts) 与 `alert-book.ts` 同步校验，导入时零网络请求，读取与导入时自动忽略已移除的旧 ETF 逐只放量规则并保留 ETF 自选与其余规则。

浏览器通过 `POST /api/speech` 提交短句，后端将 MiniMax SSE 音频块转成 MP3 流，在首块到达后发送响应头。支持 MP3 MediaSource 的浏览器将分块依次追加到 SourceBuffer。播报短句与屏幕文案分开生成，行情数字变化时可复用同一音频。页面内按短句缓存最近使用的 1024 条音频，后端进程缓存 8192 条。磁盘文件名取服务、模型、音色和短句的 SHA-256，不含密钥和日期，进程重启后按需读回内存。并发请求共享一次合成，中途加入的客户端从第一块开始读取。只有完整合成才会写入缓存，命中后直接返回完整 MP3。配置通知和 ETF 分时回放共用语音队列，不写入报警历史。实盘报警和模拟异动在浏览器确认开始播放后标记「已播报」，未开始播放时记录可识别的静音、取消、去重或失败原因。语速由播放器控制。底部最多显示 3 条提示，每条显示约 5 秒。

## 单服务运行与缓存

在仓库根目录构建前端后由后端直接提供页面，启动后访问 `http://127.0.0.1:8000/`。

```sh
uv sync --locked
pnpm --dir web install --frozen-lockfile
pnpm --dir web build
uv run uvicorn ashboard.app:app --port 8000
```

后端默认将行情缓存写入 `~/.cache/ashboard`，可通过 `ASHBOARD_CACHE_DIR` 指定目录。Docker 镜像使用 `/data/ashboard-cache`，将命名卷挂载到 `/data` 可在重建容器后保留数据。

宽基 ETF 放量结果按交易日共享，盘中只保留该日最近一帧和对应分钟线的引用。进入下一交易分钟或缺数据重试时，沿用同一门槛和历史均值下未被替换的分钟前缀，从首个变化点接上前两根分钟线重算。补点会重新判断后续放量，门槛或均值变化会整条重算。同步放量仍由已确认的起点推导，午休前后分开计数。收盘后的新结果只缓存放量帧。

### Prometheus 性能指标

启动前设置 `ASHBOARD_METRICS=1`，Prometheus 即可从服务端口的 `GET /metrics` 抓取指标。默认关闭。开启时通过 Python 日志过滤器省略 Uvicorn 的成功抓取记录，抓取失败和其他访问仍保留。该路径没有内置鉴权，只应开放给可信采集端。若反向代理对外提供看板，请单独限制此路径。

[metrics.py](../backend/ashboard/metrics.py) 在单进程内累计，重启后重新计数。抓取只读取现有指标，不订阅或查询行情。标签用路由模板、状态码类别和固定的缓存及行情源名称，不记录原始 URL、股票代码或配对凭据。

| 指标 | 口径 |
| --- | --- |
| `ashboard_log_records_total` | 按 `level` 统计 `ashboard` 和 `uvicorn.error` 的日志条数。异动单边读取失败仍返回 `partial`，具体市场见警告日志。 |
| `ashboard_log_reasons_total` | 对 WARNING 及以上日志按级别、组件和原因计数。按固定日志模板归类，未知模板归入 `other`，不导出原文和参数。 |
| `ashboard_cache_entries`、`ashboard_cache_points` | 抓取时读取驻留键数，过期未淘汰的条目仍计入。分时、日 K、大盘和 ETF 另计持有的点数。目录整表算一个键，日线资金按交易日计。 |
| `ashboard_cache_payload_bytes` | 个股分时（`stock_minutes`）的 JSON 和语音（`speech`）的 MP3 字节数，不含键与容器开销。抓取时不解码。 |
| `ashboard_process_resident_memory_bytes`、`ashboard_python_allocated_blocks` | 进程 RSS 取自 Linux `/proc/self/statm`，包含共享页，与容器 RSS 口径不同。CPython 已分配的内存块只计个数，大小不一。 |
| `ashboard_idle_resident_memory_bytes`、`ashboard_idle_python_allocated_blocks` | 最近一次空闲清理前（`phase="before"`）和清理后（`phase="after"`）的即时读数，首次清理前没有样本。对照缓存点数和块数，可观察释放对象后进程是否仍保留内存页。 |
| `ashboard_idle_cleanup_total` | 主行情最后一个订阅者离开并经过 5 分钟宽限期后，实际完成的清理次数。收盘本身不触发，清理后 RSS 不一定立即下降。 |
| `ashboard_collector_delay_seconds` | 每轮采集相对计划启动时间的延迟，单位为秒。首轮不计，连续订阅只统计重新启动，不统计每条推送。 |
| `ashboard_series_responses_total`、`ashboard_series_points_total` | `/api/series` 按曲线类型和返回方式计序列与点数，一次批量请求可含多条。无游标为 `full`，通过前缀校验为 `delta`，校验失败为 `fallback`，无点为 `empty`。在构造响应时统计，传输字节另看 HTTP。 |
| `ashboard_series_batch_size`、`ashboard_series_batch_duration_seconds` | 每次 `/api/series` 通过参数校验后统计去重标的数与整批处理耗时，含指数、股票和 ETF，覆盖读取、组装和游标处理，截止到返回模型。区分当前交易日实时读取（`mode="live"`）与复盘或其他日期（`review`）。失败也记录已花时间。 |
| `ashboard_series_stock_duration_seconds`、`ashboard_series_stock_serial_seconds` | 按相同模式统计单只股票分钟线读取耗时，含内存命中和等待共享任务，排除整条归档直接复用、指数和 ETF。实际读取至少两只股票才记录一次串行耗时，取各只耗时之和减去最慢一只。 |
| `ashboard_series_work_duration_seconds`、`ashboard_series_work_points_total` | 按 `stage`、`kind` 统计成功处理的累计秒数、次数和点数。个股内存 JSON 写入（`encode`）与还原（`decode`）仅计 `price`。游标指纹（`fingerprint`）含所有曲线的前缀切片、序列化和摘要，每次实际计算都计数，旧游标可能再算一次较短前缀。 |
| `ashboard_index_prefix_revisions_total` | 内地指数同日曲线更新时，对比前一帧除末点外的历史前缀。按 `field` 统计价格、高低价、成交额、领先值、动量变化，每字段每条曲线一次更新至多计一次。曲线缩短或历史时间错位时只计 `time`。多个字段可同时变化，不能相加当作回退条数。 |
| `ashboard_anomaly_reads_total`、`ashboard_anomaly_rows_total` | 按深市（0）、沪市（1）和用途统计成功的逻辑读取与原始行数，包含探测、尾页、轮询、续页和历史回读。原始行可重叠，传输层重试看上游调用。 |
| `ashboard_anomaly_cursor`、`ashboard_anomaly_cursor_resets_total` | 各市场最近成功读取后的游标位置，以及重叠行失配触发的重新定位次数。首次定位和正常跨日不计为失配。按原位置无数据（empty）、同标的同时同类异动的其他字段变化（revised）、事件不同（different）区分。 |
| `ashboard_anomaly_overlap_checks_total` | 按市场、前后两次读取重叠行的节点是否变化（same / changed）及校验结果（match / mismatch）计数。使用命令成功后的节点，不导出地址。 |
| `ashboard_anomaly_appended_rows_total` | 增量轮询和续页推进游标的行数，含板块等原始记录，排除重叠行、探测和重定位。跨重定位不保证事件唯一。 |
| `ashboard_http_requests_total`、`ashboard_http_request_duration_seconds`、`ashboard_http_response_bytes_total` | 按 `/api/` 路由统计次数、耗时分布和响应体字节数。耗时覆盖服务端处理和发送，响应体按实际编码计量，gzip 响应取压缩后的大小。 |
| `ashboard_cache_lookups_total` | 每批按去重后的键统计。免上游命中包括内存 `memory`、磁盘 `disk` 和共享在途请求 `wait`。复用过期序列补尾记为 `refresh`，首次加载或全量重读（含 ETF 复盘）记为 `load`。分价按交易日计数，一次请求可同时包含几种结果。 |
| `ashboard_pool_capacity`、`ashboard_pool_in_use_sum`、`ashboard_pool_in_use_count` | 共享行情池配置容量、各次采样占用槽位数之和、采样次数。分别对后两者取同一时段的增量，相除得到平均占用数，再除以容量得到使用率。 |
| `ashboard_pool_full_samples_total`、`ashboard_pool_queued_samples_total` | 分别统计占满全部槽位、有至少一个等待者的样本数。两者可以重叠，分别除以同一时段的采样次数增量得到占比。 |
| `ashboard_pool_waiters`、`ashboard_tdx_ready_slots` | 各池每次采样的等待请求数、共享 TDX 池中 TCP 状态为 READY 的连接数。分别用 `_sum` 和 `_count` 的同窗口增量相除得到平均数。就绪连接可以空闲，也可以正在使用。 |
| `ashboard_tdx_pool_busy_total` | 按 `source` 和 `op` 统计 TDX 调用明确抛出的 `PoolBusyError`，同时计入上游失败。区分普通调用 `tdx` 与逐笔调用 `tdx_trades`。超时不计作池拒绝。 |
| `ashboard_mac_pool_borrows_total`、`ashboard_mac_pool_wait_duration_seconds` | 按业务 `op` 统计取得 MAC 客户端时是否等过槽位（`immediate`、`waited`）。仅实际排队的借用记录耗时，从首次等待到获得槽位，重复唤醒合为一次，排除建连和握手。 |
| `ashboard_mac_node_connections_total` | 按候选节点 `node` 统计每次 TCP 建连和握手的整体结果（`success`、`error`）。尚未发命令的失败也会记录。 |
| `ashboard_mac_node_requests_total`、`ashboard_mac_node_request_duration_seconds` | 按 `op` 和实际尝试的 `node` 拆分 MAC 命令次数、成败与时延，重试分别计入各节点。连接预热探测单列为 `preconnect`。命令成功指执行和解析成功，业务校验另计。 |
| `ashboard_mac_node_transitions_total` | 逐指数（`index_charts`）或逐异动市场（`anomalies`）比较连续两次成功读取的最终节点，再按业务汇总 `same`、`changed`。首次不计，含异动探测与续页，排除独立复盘和历史查询。正常轮换也会使节点变化。 |
| `ashboard_upstream_requests_total`、`ashboard_upstream_request_duration_seconds` | 按来源 `source` 与业务入口 `op` 统计次数、成败和耗时。`mac` 按单次命令执行计数，断连后切节点重试成功会留下 1 次失败和 1 次成功，连接握手不计入。`eastmoney` 每次镜像尝试单列。`tdx` 和 `tdx_trades` 按客户端调用计数，含库内重试，后者包括分价成交和复盘逐笔补查。`minimax` 覆盖一次语音合成流，直到完成或失败。 |
| `ashboard_sse_connections`、`ashboard_sse_events_total` | 记录当前连接数和累计发送的事件数，排除保活注释。已建立的事件流不计入普通请求耗时。 |

缓存统计覆盖个股分时和日 K、股票目录、ETF 目录与宽基筛选、ETF 分时与放量、复盘、分价成交、涨跌幅分布、全市场日线资金和语音。语音按合成键计数，内存和磁盘 MP3 均可复用。行情归档与纯计算缓存不单列。

启用指标后，每 100 毫秒采样一次共享行情池，不创建连接，不含独立的推送和分价成交池。TDX 读取 eltdx 本地快照中的租用数、普通和固定连接等待数及 TCP 状态。具名采集器归还客户端后，仍可有就绪连接。MAC 统计正在独占借用的客户端和等待借用的请求。两者都按配置容量计算使用率。快照刷新与采样均有间隔，短暂排队可能漏采。eltdx 3.4.3 不公开 TDX 每次排队的起止时间或每条命令使用的节点，无法由快照推算逐次等待、节点时延或服务端限流。

MAC 的 `node` 是候选列表从 1 开始的序号，不导出地址。更换候选列表或依赖版本时需重新核对编号。判断有多少次借用等过槽位，用 `waited` 借用增量除以全部借用增量。判断多少时间存在队列，使用排队样本占比。连接故障、业务换节点与异动重叠行失配分别看，不能互相替代。

分时耗时均为经过时间。单只读取可包含解码，整批又包含单只读取和指纹计算，各层不能相加。串行耗时用来筛选值得做批内并发实验的场景，实际收益还受连接池竞争、共享请求和本地计算影响。

上游业务名由采集器或按需查询入口指定。四个境外指数合并为 `overseas`，收盘补采用相同业务名。实时推送仅统计订阅激活，等待推送时的本地超时检查不计数。只为实际使用的来源和入口组合预建序列。

Grafana 中的免上游命中率、增量刷新占比和冷加载占比使用同一分母，即该缓存最近 5 分钟查过的键数。没有查询时不展示比例。旧版将 ETF 分时补尾计入 `load`，跨版本回看时要注意这处差异。

下面两条 PromQL 分别查看各接口和各业务入口近 5 分钟的 P95 耗时（秒）。第二条只统计带 `op` 的样本，回看旧数据时可去掉 `op` 筛选和分组，按来源汇总。样本较少时，结合同期请求次数判断。

```promql
histogram_quantile(0.95, sum by (le, route) (rate(ashboard_http_request_duration_seconds_bucket[5m])))
```

```promql
histogram_quantile(0.95, sum by (le, source, op) (rate(ashboard_upstream_request_duration_seconds_bucket{op!=""}[5m])))
```

### 分时归档

[DaySeriesLog](../backend/ashboard/history.py) 是一个独立于实盘状态的可插拔追加日志，默认写入 `~/.local/share/ashboard/history`，可用 `ASHBOARD_HISTORY_DIR` 指定目录（置空可完全关闭磁盘归档而不影响实时看板）。Docker 使用 `/data/ashboard-history`。原有的 `/data` 卷会同时保留缓存和归档，也可单独将 `/data/ashboard-cache` 挂到 tmpfs。

每个交易日一个 `series-YYYY-MM-DD.jsonl`，每行是一次变化的 `Series` 增量（由 Pydantic `TypeAdapter(Series)` 校验，缺失或损坏行会记录告警并跳过）。除东方财富五档资金净流入、沪深 300 净额和指数大单快照、四个内地指数的动量、四个海外指数分时外，完整的 240 分钟两市成交额也统一归档于此。海外数据按各自市场交易日分文件，内存中最多同时保持 5 个打开日期（`HISTORY_OPEN_DAYS`），更早日期按需从磁盘读取。归档不压缩、不自动清理，删除后可随采集重新积累。

普通个股分时不再写入归档，旧记录仍可读取。宽基 ETF 的历史复盘与放量详情按需载入分时并保留放量区间；归档或上游数据不完整时展示已知区间，复盘与回放均不补发实盘历史提醒。

归档在内存中合并新旧点列（通过 [series.py](../backend/ashboard/series.py) 的 `coalesce_series` 与 `prefer_present`），只向磁盘追加发生变化的点，重启或上游补回缺口时按交易日、标的与分钟自动去重。重启时先加载 `state-YYYY-MM-DD.json`，过滤旧快照中按需查询留下的标的，再从 `DaySeriesLog` 恢复公共曲线，预热完成前即可展示已有快照。缺少归档时，实时看板照常预热，历史复盘只展示已知区间，整项缺失时显示「历史行情不可用」。

[收盘任务](../backend/ashboard/closing.py) 复用 [calendar.py](../backend/ashboard/calendar.py) 中各市场的工作日时段。午休一分钟后只保存已取得的收尾数据，收盘一分钟后若仍有缺失，每个相关数据源再尝试采集一次。没有客户端连接时也会执行。服务停机错过收盘后，启动预热仍可保存上游当时提供的分时。历史页点复盘按钮可切换日期或选择「当日分时回放」，播放按 A 股交易时间推进。

### 构建版本

设置菜单从 `web/package.json` 读取版本号。Vite 在 Git 工作区中构建时会读取当前提交，显示为 `vX.Y.Z (abc1234567)`。Docker 的默认构建上下文排除了 `.git`，直接构建时显示 `vX.Y.Z`。需要在镜像中追踪提交时，可以传入可选的构建参数。

```sh
docker build --build-arg ASHBOARD_GIT_COMMIT="$(git rev-parse HEAD)" -t ashboard .
```

### 发布 GitHub Release

同步 `pyproject.toml`、`uv.lock` 和 `web/package.json` 中的项目版本，在 `CHANGELOG.md` 添加对应的二级标题，例如 `## X.Y.Z`。把这些更新与发布工作流一并纳入要发布的提交，再从该提交创建并推送 tag。

```sh
tag="v$(node -p "require('./web/package.json').version")"
git tag -a "$tag" -m "$tag"
git push origin "$tag"
```

推送 `vX.Y.Z` 格式的 tag 后，[Release 工作流](../.github/workflows/release.yml) 会先检查该提交上是否已有通过或运行中的 [Checks 工作流](../.github/workflows/checks.yml)（`backend` 与 `web`），仅在缺少检查记录时补跑。检查通过后，Release 构建 `linux/amd64` 镜像并将其推送到 GHCR，例如 `ghcr.io/enihsyou/ashboard:vX.Y.Z`，然后用该版本的更新日志和镜像拉取命令发布 GitHub Release。

GitHub Release 的 Latest 和 GHCR 的 `latest` 都指向已发布的正式版本中 SemVer 最高的版本。补发旧版本时，仍可通过该版本的标签单独拉取镜像。

## 工程约定与已决设计

以下约定用于确保后续功能迭代与多代理协作不引入重复定义、隐式状态或过度抽象。

### 行情领域模型

在 ashboard 当前支持的品种里，指数、股票和 ETF 都有行情。股票和 ETF 还共用证券名录、搜索、自选与独立报价。这张图描述业务范围，代码中不要求建立对应的继承树。

```text
Instrument（行情标的）
├── Index（指数）
└── Security（证券）
    ├── Stock（股票）
    └── ETF（交易型开放式基金）
```

| 实际处理的对象 | 名称 | 项目里的例子 |
| --- | --- | --- |
| 仅指数 | `index` | 主指数、领先指数、指数轮播 |
| 仅股票 | `stock` | 涨跌速榜、个股异动、分价成交 |
| 仅 ETF | `etf` | 宽基 ETF 分钟数据和放量提醒 |
| 股票和 ETF | `security` | `SecurityRef`、`SecurityQuote`、`SecurityPicker` |
| 指数、股票和 ETF | `instrument` | [标的精度](../backend/ashboard/instruments.py)、[行情序列](../backend/ashboard/sources/instrument_series.py) |

**先核实数据来源。** 公共行情的 `snapshot.stocks` 只收录股票榜单和个股异动涉及的股票。独立报价接口 `/api/stock-quotes` 和它的事件流同时支持股票和 ETF，内部模型用 `SecurityQuote`。接口路径、已保存配置中的 `stockIndicators` 和报警历史中的 `stockSymbol` 保留原名以兼容旧数据。判断证券品种读 `SecurityRef.kind`，历史字段名和代码前缀都不能代替它。

**名称也可以直接说明职责或结构。** 自选集合叫 `watchlist`。[报警目标](../web/src/alerts/target-catalog.ts)叫 `Target`，它还包括主力净流入和涨跌家数等市场指标。用 `instrument` 会漏掉这些对象。

例如在 [models.py](../backend/ashboard/models.py) 里，`Candle` 包含日期和开高低收四个价格，`VolumeCandle` 在此基础上增加成交量（`volume_lots`）和成交额（`amount`）。读者看到名字就知道可以取哪些数据，品种由使用这根 K 线的上下文决定。

### 目录与职责地图

`web/src` 根目录保留应用入口、看板视图和全局基础能力。同一功能的组件、Hook 和业务逻辑放在一起，跨功能复用的控件放在 [ui](../web/src/ui)。

- [market](../web/src/market) 管行情同步、交易时段和订阅计划，[securities](../web/src/securities) 管股票和 ETF 共用的搜索、行情和详情，[etf](../web/src/etf) 管 ETF 分钟数据、放量和规则编辑。
- [alerts](../web/src/alerts) 管报警设置、检测、播报和历史，[config](../web/src/config) 管偏好、配置传输和设备配对。
- [pip](../web/src/pip) 管画中画布局、绘制和会话，[playback](../web/src/playback) 管历史复盘、分时回放和模拟。

| 领域 | 后端入口 | 前端入口 |
| --- | --- | --- |
| 常量、时钟与标的 | [constants.py](../backend/ashboard/constants.py)、[calendar.py](../backend/ashboard/calendar.py)、[instruments.py](../backend/ashboard/instruments.py) | [market-meta.ts](../web/src/market/market-meta.ts)、[market-time.ts](../web/src/market/market-time.ts)、[trading-time.ts](../web/src/market/trading-time.ts)、[index-catalog.ts](../web/src/market/index-catalog.ts) |
| 契约模型与增量 | [models.py](../backend/ashboard/models.py)、[schema.py](../backend/ashboard/schema.py)、[incremental.py](../backend/ashboard/incremental.py)、[intraday.py](../backend/ashboard/intraday.py) | [contract.ts](../web/src/contract.ts)（生成物）、[market-sync.ts](../web/src/market/market-sync.ts)、[intraday.ts](../web/src/market/intraday.ts) |
| 采集、连接池与镜像 | [scheduler.py](../backend/ashboard/scheduler.py)、[http.py](../backend/ashboard/http.py)、[cache_utils.py](../backend/ashboard/cache_utils.py)、[sources/](../backend/ashboard/sources) | [market-stream.ts](../web/src/market/market-stream.ts)、[security-series.ts](../web/src/securities/security-series.ts)、[fetch-json.ts](../web/src/fetch-json.ts) |
| 缓存与历史归档 | [cache.py](../backend/ashboard/cache.py)、[history.py](../backend/ashboard/history.py)、[closing.py](../backend/ashboard/closing.py) | [storage.ts](../web/src/storage.ts)、[market-cache.ts](../web/src/market/market-cache.ts) |
| 视图模式与交互 | — | [dashboard-view.ts](../web/src/dashboard-view.ts)、[use-dashboard-view.ts](../web/src/use-dashboard-view.ts)、[page-activity.ts](../web/src/page-activity.ts) |
| 报警与语音 | [api/speech.py](../backend/ashboard/api/speech.py)、[api/securities.py](../backend/ashboard/api/securities.py) | [target-catalog.ts](../web/src/alerts/target-catalog.ts)、[alert-book.ts](../web/src/alerts/alert-book.ts)、[subscription-plan.ts](../web/src/market/subscription-plan.ts)、[alert-engine.ts](../web/src/alerts/alert-engine.ts)、[announcement-scheduler.ts](../web/src/alerts/announcement-scheduler.ts)、[audio-player.ts](../web/src/alerts/audio-player.ts)、[etf.ts](../web/src/etf/etf.ts) |
| 远程配置 | [api/transfer.py](../backend/ashboard/api/transfer.py) | [config-transfer.ts](../web/src/config/config-transfer.ts)、[config-socket.ts](../web/src/config/config-socket.ts)、[use-config-screen.ts](../web/src/config/use-config-screen.ts) |
| 搜索、图表与样式 | — | [SecurityPicker.tsx](../web/src/securities/SecurityPicker.tsx)、[charts/kernel.ts](../web/src/charts/kernel.ts)、[charts/SeriesPlot.tsx](../web/src/charts/SeriesPlot.tsx)、[styles/theme.css](../web/src/styles/theme.css)、[telemetry.ts](../web/src/telemetry.ts) |

### 前端组件的写法

先读组件的 `return`，应该能顺着屏幕找到各个区域，再从事件名找到对应的操作。[画中画布局](../web/src/pip/PipEditor.tsx)的主体只排搜索框、分区和每行标的。要看拖动时如何滚屏，直接找 `moveTouch`。

- **按意图分组。** 把值和更新回调排在一起，无障碍描述、指针或键盘事件各自相邻。不同步骤可以用空行分开，具体换行以 [Oxfmt](../web/.oxfmtrc.json) 为准。大段的工具栏先命名为 `controls`，让父节点和正文挨在一起。
- **分支放在能看懂它的地方。** 简单显隐用 `&&`，数量要写成 `count > 0`，避免把零渲染到页面上。几个互斥页面用一个 `switch` 分派，见[配置管理](../web/src/config/ConfigDialog.tsx)的 `content()`。
- **同一结构只写一次。** [批量报警](../web/src/alerts/AlertBatch.tsx)用 `ThresholdFields` 画四种阈值，[草稿](../web/src/alerts/batch-draft.ts)负责默认值和校验。只在当前视图使用、需要读取局部变量的片段可以写成渲染函数，例如[分价成交](../web/src/charts/ProfileMap.tsx)的 `renderPriceRow`。有独立状态或需要复用时再拆组件。
- **让数据决定画面。** [突破编辑器](../web/src/alerts/BreakoutEditor.tsx)先算各周期的价位和选中状态，再分别生成参考线和按钮。调整按钮布局时，重合价位仍按最长周期显示。列表的 `key` 要对应希望保留的状态，切换标的时再按需要重置草稿或图表。

只有排版本身承载含义时才手动保留，例如需要逐列对照的测试数据或网格布局。在目标语句前写 `// oxfmt-ignore`，在 JSX 子节点前写 `{/* oxfmt-ignore */}`，在 CSS 规则前写 `/* oxfmt-ignore */`。注释只作用于紧随其后的节点，尽量缩小范围。

看板级弹窗的目标和切换规则集中在 [dashboard-dialog.ts](../web/src/dashboard-dialog.ts)，[SettingsDialog](../web/src/ui/SettingsDialog.tsx) 负责原生弹窗与焦点。如何区分替换和嵌套、处理取消事件及验证返回路径，见 [ashboard-dialogs](../.agents/skills/ashboard-dialogs/SKILL.md)。

### 标准开发顺序

- **新增或修改数据结构 / 接口**：先改 [models.py](../backend/ashboard/models.py) 与 `api/`，再运行 `pnpm --dir web contract` 同步生成 [contract.ts](../web/src/contract.ts)（禁止手编辑）；若有新接口或 SSE 事件，同步更新 [diagnostic-labels.js](../web/src/diagnostic-labels.js)；最后修改前端消费层并运行 `pnpm --dir web check`。
- **新增市场或指数**：先在 [calendar.py](../backend/ashboard/calendar.py) 和 [instruments.py](../backend/ashboard/instruments.py) 注册时段与标的，`/api/meta` 会自动下发给前端；接入采集器时在 [sources/](../backend/ashboard/sources) 复用 `MirrorJsonClient` 或现有连接池，并在 [scheduler.py](../backend/ashboard/scheduler.py) 注册任务。
- **新增报警规则类型**：先在 [alert-book.ts](../web/src/alerts/alert-book.ts) 的 `ruleSpecs` 中补一条声明，让校验、唯一键、订阅规划（`subscription-plan.ts`）与批量管理自动感知，再在 [alert-engine.ts](../web/src/alerts/alert-engine.ts) 和对应编辑器补逻辑；如涉及规则字段破坏性变化，显式递增 `configVersion`。
- **新增图表或面板**：优先判断能否直接用 [SeriesPlot.tsx](../web/src/charts/SeriesPlot.tsx) 的既有 `preset`；需定制交互时只复用 [charts/kernel.ts](../web/src/charts/kernel.ts) 与 `theme.css` 语义令牌，并通过 `DashboardCapabilities` 消费当前视图能力。

### 禁止的反模式红线

- 不在业务代码中散落裸时间、重试间隔、批量大小或延迟阈值，后端在使用模块内定义常量，多个模块共用且没有明确业务归属时才放进 [constants.py](../backend/ashboard/constants.py)。前端沿用 [alert-constants.ts](../web/src/alerts/alert-constants.ts) 和 [theme.css](../web/src/styles/theme.css)。
- 不引入 `Decimal` 混算行情，统一用 `float` 与 `price_decimals(kind)`，异常或非正数价格在入口过滤并记录日志。
- 不在前端业务层或下游接口用代码前缀正则猜测标的是股票还是 ETF，只在输入边界校验后统一读写 `SecurityRef.kind`。
- 不静默吞掉上游解析、网络或存储异常；失败必须带上下文记录日志，不得伪造零值或空成功状态掩盖错误。
- 不把分钟 `points` 数组放进 SSE `snapshot` 或 `update` 补丁，也不把实时公告列表与报警溢出流重新揉回同一字段。
- 不绕过 [storage.ts](../web/src/storage.ts) 直接调用 `localStorage`，不添加无语义的装饰性 key 后缀（版本键统一由 `storage.ts` 生成 `:v<N>`），也不为已废弃的旧格式保留自动迁移兼容层。
- 不在组件层拼接 `isReview || isPaused || isReplay` 这类布尔网，也不靠 CSS `display: none` 隐藏图表却让后台继续轮询分时。
- 不把 `/api/events`、`/api/stock-quotes/events` 与 `WS /api/config/ws` 强行抽象成一个大传输层，也不把分时、日 K、拖拽报警与画中画强行塞进一套渲染基类。

### 已定型的架构决策

- **`float` + `price_decimals(kind)` 取代 `Decimal`**：行情显示与涨跌幅计算在 2–3 位小数精度下用 IEEE 754 `float` 配合 `round(..., decimals)` 足够准确，且避免 Pydantic 序列化为字符串导致前端二次解析。
- **标量补丁（Scheme β）+ 独立 `alerts` 事件**：`MarketState` 只保存标量快照和 `charts[key].rev`，单个指数跳价补丁只传变化标的（约 268 字节）；前端合并函数 `applyMarketPatch` 保持极简，点列统一走 `/api/series` 游标增量拉取。
- **无状态 BLAKE2s 游标**：服务端用进程随机密钥对曲线前缀摘要签名，重发末尾形成中的一分钟，既支持前段修正回退全量，又无需为每个浏览器维护历史版本内存。
- **`SecurityRef` 与 `TargetCatalog` 统一身份**：配置导入导出直接携带完整标的与规则对象，消除异步查表和移除自选时丢失规则标的的问题。读取配置时，大盘指标和指数按 `kind`、`symbol` 匹配当前目录并更新名称。股票和 ETF 保留配置中的名称。
- **可插拔 `DaySeriesLog` 取代数据库**：延续单实例无数据库定位，按日追加的 JSONL 与原子替换的 `state-{day}.json` 职责清晰、易于排查和容器卷挂载。
- **轻量节流统计取代逐帧采样**：热路径只记内存计数并按 2000 毫秒合并落盘，只在展开面板时渲染，保持诊断模块极简且不干扰主线程。

## 开发检查

本地开发时运行 `pnpm --dir web dev:all`，同时启动支持自动重载的后端和 Vite。Vite 会把 `/api` 请求转发到本机的 `8000` 端口。

在仓库根目录执行以下命令：

```sh
pnpm --dir web check          # 完整检查（后端 + 前端）
pnpm --dir web check:backend  # 仅后端检查
pnpm --dir web check:web      # 仅前端检查
pnpm --dir web format         # 格式化前端脚本、组件和 CSS
pnpm --dir web format:check   # 只检查排版
pnpm --dir web test           # 单元测试
```

首次配置 Git 钩子可运行 `pnpm --dir web hooks:install`，将仓库本地 `core.hooksPath` 设为 `.githooks`（若已有自定义路径请先手动整合）。暂存文件的自动修复和检查见 [lint-staged 配置](../.lintstagedrc.json)。后端或测试的 Python 改动还会触发 [Pyright](../.githooks/pre-commit)。完整检查需另行运行。

提交时，暂存的 JS、MJS、TS 和 TSX 先由 Oxlint 修复，再由 Oxfmt 排版。CSS 直接用 Oxfmt。CI 通过 `check:web` 检查全部前端源码、脚本和测试的格式。生成的 [contract.ts](../web/src/contract.ts) 由契约脚本维护。

批量排版的纯格式提交登记在 [.git-blame-ignore-revs](../.git-blame-ignore-revs)。GitHub 的 Blame 视图会跳过这些提交。本地执行 `git config --local blame.ignoreRevsFile .git-blame-ignore-revs` 后，`git blame` 也会尽量追溯到排版前的改动。

修改 Python 数据模型后，运行 `pnpm --dir web contract` 重新生成前端类型。

Python 源码包和 wheel 随包提供 `LICENSE`。前端构建将本项目和浏览器依赖的许可汇总到 `web/dist/assets/LICENSES.txt`。

## 更新预览图

[真实页面截图流程](../.agents/skills/ashboard-screenshot/SKILL.md)包含试拍、验图和排障步骤。先启动看板，并确保终端可调用 [ego lite](https://lite.ego.app/) 提供的 `ego-browser`。在仓库根目录运行，默认访问 `http://localhost:5173/`。不传场景名时只生成 README 使用的三张图（`tv`、`desktop`、`turnover`）。

```sh
pnpm --dir web screenshots --list
ASHBOARD_SCREENSHOT_DIR="$PWD/.cache/screenshots" pnpm --dir web screenshots stock review turnover
ASHBOARD_SCREENSHOT_DIR="$PWD/.cache/screenshots" pnpm --dir web screenshots http://127.0.0.1:8000/ --all
```

可选的看板地址放在场景名前。脚本逐场核对主题、布局和 MiSans VF，整批图片通过 2 倍分辨率和无损 WebP 校验后再写入输出目录。省略 `ASHBOARD_SCREENSHOT_DIR` 会写入 `docs/dashboard-<场景名>.webp`，仅在明确要求更新预览图时使用。

| 场景 | 画面和所需数据 |
| --- | --- |
| `tv`、`desktop` | 浅色超宽全景和深色桌面全景。需有完整分时、资金、成交额对比和异动数据。桌面图用真实异动渲染报警组件，不发送报警。 |
| `menu`、`alerts` | 悬停时钟后打开设置菜单，以及指数报警的分时预览。 |
| `watchlist`、`types-preview` | 自选股菜单和异动类型的第一组。示例自选股只在截图页面生效。 |
| `stock` | 从自选股打开贵州茅台日 K，放大并叠加 MA 和 BBI。 |
| `review` | 打开历史复盘选日窗口，显示上证指数日 K。 |
| `replay` | 将分时回放拖到已有进度的 60%，保留控制条和第一条指数走势。今日回放不可用时，选择复盘窗口最近的交易日并打印日期。 |
| `breadth` | 点击涨跌家数展开分布。右上角常驻涨跌停家数，与涨跌平家数同批推送。双击分时图切换折线图和涨跌平占比面积图。面积图按当日参与交易总数推算每分钟的平盘家数，中间留白。悬停或按住右上角家数时临时叠加涨跌停曲线。两条叠加线共用独立的自适应比例，不显示纵轴，原图布局和比例保持不变。盘中复用每 5 秒的实时快照更新当前分钟，按分钟结束时间对齐。首次加载或重连后有缺口时，服务端在后台读取通达信 `sh880016`、`sh880036`、`sh880046` 当天分时的价格与均价字段，仅补齐缺失分钟。 |
| `turnover` | 在出现宽基 ETF 放量区间时切换到两日累计成交额，固定最宽放量区间首分钟的明细并按需载入对应 ETF 分时，截到分时图下沿。 |

如果当天没有符合规则的 ETF 放量区间，`turnover` 会超时并保留原图。只拍两张全景时，将场景名换成 `tv desktop`。

### 添加截图场景

在 [dashboard-scenes.mjs](../web/scripts/dashboard-scenes.mjs) 的 `scenes` 中新增一项，键名同时用作命令参数和文件名。每个场景重新打开页面，默认使用浅色自动布局和 1440 × 1000 视口。可单独指定 `layout`、`theme`、`width`、`height`，或用 `watchlist: true` 加载示例自选股。README 开始引用该图后加上 `readme: true`。

静态容器用 `target` 指定选择器，省略时截整个视口。需要交互时，在 `async prepare(page)` 中执行操作并等待目标内容出现。只等待本图需要的数据，行情页的 SSE 连接会一直保持打开。裁剪范围按元素位置计算，`padding` 以 CSS 像素为单位。用 `bottom` 截到指定元素的下沿（见 `types-preview`），用 `include` 把容器外的浮层也纳入画面（见 `turnover`）。
