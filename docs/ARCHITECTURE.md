# 看板架构与开发

看板由一个 FastAPI 进程和一个 React 页面组成。所有页面共用进程内行情。浏览器各自保存偏好、判断报警并播放语音。运行服务只需一个 worker，增加 worker 会重复采集，还会让同一浏览器的推送与分时请求落到不同快照上。

[行情来源与统计口径](MARKET_DATA.md) · [界面与交互](DESIGN.md) · [报警指南](ALERTS.md) · [开发检查](#开发检查) · [更新预览图](#更新预览图)

## 一次报价更新经过哪里

| 环节 | 代码入口 | 维护时要注意 |
| --- | --- | --- |
| 读取 | [sources/eltdx.py](../backend/ashboard/sources/eltdx.py) 和 [schedule.py](../backend/ashboard/schedule.py) | 新数据源声明交易时段、采集周期和连接释放方式。需要额外请求的详情由用户操作触发。 |
| 发布 | [service.py](../backend/ashboard/service.py) 和 [snapshot.py](../backend/ashboard/snapshot.py) | 采集结果是 [MarketUpdate](../backend/ashboard/models.py)。合并时只替换变化的部分，已经发布的对象保持只读。 |
| 推送 | [increments.py](../backend/ashboard/increments.py)、[app.py](../backend/ashboard/app.py) 和 [intraday.py](../backend/ashboard/intraday.py) | 分区记录最近一次变化的版本。报价和图表按代码分别记录，慢客户端也能一次追上最新状态。 |
| 接收 | [market-stream.ts](../web/src/market-stream.ts)、[use-market-stream.ts](../web/src/use-market-stream.ts) 和 [merge-market-update.ts](../web/src/merge-market-update.ts) | 更新保留未变化的数据引用。补取分时时继续展示同日旧线，换日取消在途请求并丢弃旧游标。 |
| 显示 | [app.tsx](../web/src/app.tsx)、[panels](../web/src/panels) 和 [charts](../web/src/charts) | 卡片接收自己的分区。指数报价更新标题，曲线组件只接收点列、昨收和绘图所需的字段。 |

## 订阅与缓存

服务启动时在后台预热，每个采集任务尝试读取一次；预热期间接入的 `/api/events` SSE 客户端共享同一组采集任务。预热结束且没有客户端时停止常规轮询，之后首个客户端接入时恢复采集。各市场的收盘归档独立运行。最后一个客户端断开后停止派发读取，已派发的同步读取可以完成。客户端重连后先收到内存快照。上一轮同步读取结束后，服务端恢复采集，并通过 `update` 事件推送刷新结果。

配置接收统一使用 `/api/config/events`。临时模式 `mode=temporary` 的接收码 120 秒内可用一次，断线失效。大屏模式 `mode=trusted` 每次重连先获取 challenge，再通过 POST 注册，长期密钥只放在请求体里。

行情订阅每次连接先收到 `clock` 和 `snapshot`。服务端每分钟通过同一连接再发送一次 `clock`，值为发送时的 Unix 毫秒时间戳。浏览器以 `performance.now()` 推进校准后的时间，供北京时间、倒计时、报时、延迟判断和 ETF 报警使用。运行统计里的设备时差按接收时间估算，包含传输延迟。快照的 `generated_at` 保留原生成时间，缓存和休市快照不参与校时。

同一交易日内，起止快照相同的订阅者共享最近一次 `update` 的 JSON 编码结果。落后的订阅者按自己的起点补齐变化。交易日切换时重新发送 `snapshot`，让客户端清除旧日行情。

[SnapshotCache](../backend/ashboard/cache.py) 常规采集时每 5 分钟至多保存一次，预热结束、交易时段结束一分钟后及正常关闭时另行保存有变化的快照。可重取的指数价格、黄线、成交额和涨跌家数等已完成分时追加到同名 JSONL，最新状态及仍可能变化的尾点保存在原子替换的 JSON 中。写入只锁定磁盘操作，其他采集器可以继续发布。写完只记录本次落盘的版本，后续更新仍待保存。快照按交易日保留最近两份，超过 7 个自然日过期。重启时恢复原始时间，行情标记为延迟。成交额历史缓存按数据所属交易日匹配，只收录完整的 240 分钟。服务端在内存中最多保留 16 天，上日单独读取的结果另行落盘。

## 分时与按需查询

[api/shared.py](../backend/ashboard/api/shared.py) 创建共用行情实例。[api/charts.py](../backend/ashboard/api/charts.py) 提供分时、复盘、ETF、异动历史和按日成交额。[api/stocks.py](../backend/ashboard/api/stocks.py) 负责股票搜索、日 K、个股报价快照和报价订阅。

页面通过 `/api/events` 获取首帧。连接失败时交给浏览器自动重连，预热尚未完成时可能收到初始快照。

内地指数、涨跌家数和异动个股共用 `GET /api/intraday/{symbol}?date=YYYY-MM-DD`，日期为目标交易日。个股和指数返回 `kind=price`，指数点保留成交额、领先值和动量等可用字段。涨跌家数使用 `symbol=breadth`，返回 `kind=breadth` 和每分钟的上涨、下跌家数。

内地指数、涨跌家数和累计成交额的点列留在服务端内存中，快照和 SSE 只发送摘要。浏览器收到首份摘要时加载已就绪的曲线，随后通过 `index_charts`、`breadth_points` 和 `turnover` 字段识别变化，按需重新取图。同一分钟内的数据修正也会触发刷新。实时报价和涨跌家数的当前值仍由 SSE 推送。

成交额通过 `GET /api/turnover?date=YYYY-MM-DD` 按目标交易日读取。首帧给出 `trade_date` 和 `previous_trade_date`，后者为空时只展示当日。两日使用相同点列结构，`total` 为当日截至该分钟的累计金额，`minute` 和 `minute_change` 分别为单分钟金额和较前一分钟的变化。浏览器按时间标签对齐两日，上午末点的 13:00 与 11:30 视为同一时刻。复盘从同一批分钟 K 线缓存两日的完整序列。

盘中刷新时，浏览器可把同一交易日、同一标的的上次响应 `cursor` 作为查询参数传回。响应中的 `replace_from` 为从 0 开始的替换位置，浏览器保留此前的点，后面全部换成返回的 `points`。服务端用带进程随机密钥的 BLAKE2s 校验保留部分及标的、日期和曲线类型，始终重发上一条曲线的最后一分钟。首次请求、复盘、前段修正、点列缩短或游标失效时，`replace_from` 为 `null`，返回整条曲线。服务端无需保存各浏览器的历史版本。

ETF 分时批量请求的 `cursors` 与 `symbols` 按位置对应，用逗号分隔，新标的留空。每只 ETF 的游标还校验 20 日同期均额。增量响应中 `means` 为空数组，浏览器按 `replace_from` 替换分钟线并沿用已有均额。全量响应直接替换两者。

首次采集个股异动时，后端定位通达信当天记录的末尾，复用已读尾页，个股记录不足时再向前补读，推送最近 24 条。每轮新增但未进入前 24 条的个股异动随同一批推送的 `alert_overflow` 交给报警引擎，不为这些记录额外查询报价。列表滚到末尾时，浏览器通过 `/api/anomalies/{trade_date}/history` 按页请求更早的异动。异动列表和历史分页依赖通达信当前交易日的异动记录和偏移。

个股报价和分时由 [stock-series.ts](../web/src/stock-series.ts) 按交易日和股票代码共享。公共行情的 `snapshot`、`update` 和异动历史页都用 `stock_quotes` 按代码传送报价。异动与榜单行只保留事件或排名信息，数据入口把报价交给共享池。两个采集器命中同股时取较新的价格，并保留榜单提供的换手率。缓存和历史分页只用于显示，个人订阅的实时报价独立驱动价格报警。可见的涨跌速榜和异动行按交易日订阅分时。休市只读一次，暂停或离开可见区域时停止订阅。首次加载时先更新价格，等正式分时到达后再一起画出走势和临时点。异动列表、画中画和报警设置先展示缓存，再合并同股请求。仅查看报价不会拉取分时。可见小图和个股涨跌速报警共享分时订阅。报价按分钟结束时间更新临时点，报价跨分钟时增量校准一次，午休和收盘时各补一次。没有新报价时不轮询，首次加载失败后 30 秒重试，重新订阅时检查 30 秒缓存有效期。同股请求至少间隔 5 秒，换交易日清空。临时点只用于展示，正式分时返回后覆盖对应分钟。报警引擎读取正式分钟点作为涨速基线。

服务端首次从分钟 K 线提取当日完整曲线，后续补缺口并刷新最后一根。个股分时缓存按交易日隔离，最多保留 5000 只，3 秒内复用同股结果。浏览器不额外缓存分时响应，增量游标始终基于正式分时。

## 看板状态与布局

[use-dashboard-view.ts](../web/src/use-dashboard-view.ts) 管理暂停、今日回放和模拟。三种状态互斥，退出后回到最新行情。暂停时保留画面，异动列表仍接收新条目并保持阅读位置。今日回放只在开始时整理完整分钟序列。回放和模拟期间，实时报警继续使用真实行情。历史复盘单独挂载看板，关闭实时订阅。

卡片 ID 与 [layout.css](../web/src/styles/layout.css) 的网格区域同名，调整顺序只需修改对应宽度下的 `grid-template-areas`。看板宽度上限为 2460px。电视模式按 1920 × 460 等比缩放，自动模式随可用空间切换为单列、双列、三列或五列。

`web/src/panels` 组织面板，`web/src/charts` 负责图表绘制与交互，`web/src/styles` 定义布局和主题。浏览器本地保存主题、布局、自选股与报警设置。首次打开自选股配置时，浏览器异步从 `/api/stocks` 读取沪深 A 股代码表。同一页面当天复用，按北京时间跨日后在下次打开配置时刷新。全表就绪前或读取失败时，输入停顿 100 毫秒后通过同一接口的 `q` 和 `limit` 参数查询。两种方式共用服务端每日缓存，前端排除已选股票后最多显示 8 条。浏览器用固定的两个存储项分别保存最新快照和上一交易日成交额，快照每 15 秒及离开页面时更新。重新打开时先显示未过期的缓存，再接收服务器快照和增量。

在时钟设置中展开「开发模式」，点击「清理并刷新」可清除这两项行情缓存，并随页面刷新释放内存中的股票代码表和语音缓存。自选股、报警设置、主题、布局和服务端缓存均保留。

「开发模式 → 性能采样」按手动开始和停止的时间收集当前页指标。收起菜单或切换 App 时，页面能执行的工作仍会记入采样，结果同时显示总时长和后台时长。采样结果留在当前页面内存中。

性能采样按采样时长计算已测处理耗时（ms/秒）和重绘次数，按画中画绘制次数计算平均单帧耗时。已测处理耗时汇总绘图与页面处理各项计时，不含网络等待、系统视频捕获和合成。点击「复制诊断」可复制当前采样汇总和明细、本页及生涯统计、校时、浏览器和屏幕信息。采样中复制只取当时的快照，采样会继续。画中画重绘按翻页、价格动画（含闪烁淡出）和其他帧计数，重叠时优先计入翻页。

画中画在 iPhone 保持 3×，其他设备按像素比绘制，最高 3×。翻页和布局变化时重绘整帧，单只股票变价时重绘所在行，底色保持期间只重绘滚动的数字区。分时线按昨收上下的最大偏差缩放；同一分钟只改末点且比例不变时，复用历史路径接上末段。跨分钟、历史修订、昨收或比例变化会重建路径。

复制报告的 pipDrawing 中，pixels 记录绘制矩形的累计像素数，fullFrames、rows、numberStrips 分别统计整帧、局部整行和数字区绘制次数。pathBuilds、tailUpdates、pathReuses 分别统计历史路径重建、只接末段和完整路径复用次数。

「后台」统计浏览器报告的页面隐藏时间。「节能」还包括画中画开启且页面仍报告可见、但主页面动画帧探测超过 1.5 秒没有响应的时间。探测在收到一帧后间隔 2 秒再发起，恢复出帧后退出节能。iPhone 开启画中画后，即使仍能出帧，连续失焦 1.5 秒也会进入节能，重新聚焦时立即恢复。诊断报告的 activity 记录状态变化，suspendedRequests 和 suspendedMessages 分别按接口统计节能期间发起的请求和收到的推送。

节能时保留主行情 SSE，供异动、指数、资金报警及 ETF 分钟更新使用。主看板的分时请求只保留已开启涨速或跌速报警的指数。画中画和个股报警继续共用个股报价订阅。恢复时按当前交易日和已有游标补拉暂停的分时，不重连主行情。

HTTP 统计按接口汇总在采样内发起并结束的请求。成功和 HTTP 错误计至收到响应头，网络错误和取消计至请求结束。SSE 正文大小按 UTF-8 字节数计算。绘图与页面处理记录网页代码耗时，其中 HTTP JSON 读取包含等待响应体的时间。SVG 指标覆盖路径生成和极值标签布局，Canvas 指标记录提交绘制调用的时间。资源大小及慢动画帧或长任务取自浏览器 Performance API。

### 分时图样式与坐标

[SeriesPlot.tsx](../web/src/charts/SeriesPlot.tsx) 按 `preset` 直接读取 [plot-presets.ts](../web/src/charts/plot-presets.ts) 中的三套样式。接入新分时图时，按展示空间选择样式，按数据含义提供基准值和序列。三套样式共用 [plot-layout.ts](../web/src/charts/plot-layout.ts) 的自适应纵轴和柱高计算。

| 样式 | 使用位置 | 显示内容 |
| --- | --- | --- |
| `full` 大图 | 主指数、涨跌统计、累计成交额、大盘资金、ETF 放量预览 | 时间刻度、时段分隔线、上中下网格。底部成交额独占一栏 |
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
| 涨跌统计 | 按两条曲线的范围自适应 | 上涨和下跌均按实际家数绘制，共用纵轴 |
| 累计成交额增减幅 | 零轴自适应 | 增减幅曲线叠加当日与昨日同刻的金额差额柱 |
| 累计成交额双线 | 零轴自适应 | 当日和昨日共用纵轴，叠加同刻金额差额柱 |
| 大盘资金 | 零轴自适应 | 净流入曲线叠加主力每分钟净流入柱 |
| ETF 放量预览 | 零轴自适应 | 滚动成交额与同期倍数线共用纵轴 |

### 历史复盘与个股日 K

复盘通过 `/api/review` 读取最近 50 个已收盘交易日的上证日 K，默认显示最近 25 日，通过 `/api/review/{trade_date}` 按需加载当日摘要。复盘分时请求附加 `review=true`，确保即使选中刚收盘的当日，也使用复盘补齐的曲线。摘要与分时共用一次按日批量读取，服务端最多保留 8 个交易日，黄线完整时缓存 1 小时，缺失时缓存 30 秒。四个 A 股指数的动量优先从当日归档恢复，黄线和缺失的动量从同日快照、通达信 MAC 单日分时补齐。MAC 按分钟起点标记时间，合并前向后移一分钟，与分钟 K 线的终点对齐。历史动量全天为零时视为缺失，底部成交额柱仍使用分钟 K 线的成交额。黄线缺点时用同日对应指数的逐笔行情补齐。日 K 列表缓存 5 分钟，黄线完整的按日快照在浏览器缓存 1 小时，黄线缺失时不缓存。当日归档在 A 股收盘后仍可能更新，服务端仅缓存当日复盘 30 秒，浏览器不缓存。

点击股票名称时，`web/src/StockChart.tsx` 通过 `/api/stocks/{symbol}/candles` 按需加载日 K 线。后端从通达信读取最多 143 根日 K 线，前端最多展示 120 根，额外的 23 根为可见窗口起点的 BBI 计算提供收盘价。个股日 K 与整板复盘的上证日 K 共用图表组件。

### 报警与语音

[alert-subscriptions.ts](../web/src/alert-subscriptions.ts) 根据规则和自选股确定所需的分区、代码和分钟历史。[use-market-alerts.ts](../web/src/use-market-alerts.ts) 处理连接与行情变化，同股的多条涨跌速规则共享分时。[use-etfs.ts](../web/src/use-etfs.ts) 让成交额图和播报使用同一批放量区间。

报警引擎在浏览器中处理实时推送，复用 `/api/events` 的指数、资金和异动。共享池合并画中画和个股价格报警所需的股票代码，通过一条 `/api/stock-quotes/events` 连接接收报价。仅在代码集合变化时重建连接，关闭画中画后仍保留报警订阅。开盘后，后端通过通达信 `0x0547` 订阅个股报价，激活后接收主站推送并每 7 秒续期，午休、收盘和断开连接时结束上游订阅。首次连接或重连时先建立基准，历史分页和缓存快照不进入报警。异动只按事件 ID 去重，同股同类型的新事件也会触发报警。阈值规则只在进入触发区间时报警，同规则同方向冷却 60 秒。

报警配置复用快照里的指数分时和主力净流入。个股优先复用已有报价，缺少新鲜报价时通过 `/api/stock-quotes?symbols=sz000001,sh600000` 批量获取快照。预填价格可取自分时末点。规则预览使用独立状态，和实时引擎共用阈值、越界及冷却逻辑，不触发播报。旧版双向分钟规则在读取时拆为涨速和跌速两条规则。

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

### 分时归档

[HistoryArchive](../backend/ashboard/history.py) 默认写入 `~/.local/share/ashboard/history`，可用 `ASHBOARD_HISTORY_DIR` 单独指定。Docker 使用 `/data/ashboard-history`。原有的 `/data` 卷会同时保留缓存和归档，也可单独将 `/data/ashboard-cache` 挂到 tmpfs。

每个交易日一个 `YYYY-MM-DD.jsonl`，每行是一次新增的分时数据。只长期保存东方财富五档资金净流入、四个内地指数的动量、恒生科技和亚太指数分时。海外数据按各自行情日期分文件，首次写入时带上昨收和交易时段。归档不压缩、不自动清理，删除后可随采集重新积累。日 K 选择器仍提供最近 50 个已收盘交易日。

各序列出现下一分钟后才保存前面的点，已保存的分钟不重复写入。重启或上游补回中间缺口时，按交易日、数据系列和分钟去重。重启时合并缓存和归档，已有快照可在预热完成前展示。缺少归档时，实时看板照常预热，历史复盘只展示已知区间，整项缺失时显示「历史行情不可用」。

[收盘任务](../backend/ashboard/closing.py) 复用各市场的工作日时段。午休一分钟后只保存已取得的收尾数据，收盘一分钟后若仍有缺失，每个相关数据源再尝试采集一次。没有客户端连接时也会执行。服务停机错过收盘后，启动预热仍可保存上游当时提供的分时。历史页点复盘按钮可切换日期或选择「当日分时回放」，播放按 A 股交易时间推进。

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

推送 `vX.Y.Z` 格式的 tag 后，[Release 工作流](../.github/workflows/release.yml) 会调用 [Checks 工作流](../.github/workflows/checks.yml) 验证该提交。检查通过后，Release 构建 `linux/amd64` 镜像并将其推送到 GHCR，例如 `ghcr.io/enihsyou/ashboard:vX.Y.Z`，然后用该版本的更新日志和镜像拉取命令发布 GitHub Release。

GitHub Release 的 Latest 和 GHCR 的 `latest` 都指向已发布的正式版本中 SemVer 最高的版本。补发旧版本时，仍可通过该版本的标签单独拉取镜像。

## 开发检查

本地开发时运行 `pnpm --dir web dev:all`，同时启动支持自动重载的后端和 Vite。Vite 会把 `/api` 请求转发到本机的 `8000` 端口。

在仓库根目录执行以下命令。

```sh
uv run ruff check .
uv run ruff format --check .
uvx --from pyright==1.1.414 pyright --pythonpath .venv/bin/python backend tests
uv run --locked python -m unittest discover -s tests
pnpm --dir web lint
pnpm --dir web typecheck
(cd web && pnpm exec node --experimental-strip-types --test tests/*.test.mjs)
pnpm --dir web contract:check
pnpm --dir web build
```

修改 Python 数据模型后，运行 `pnpm --dir web contract` 重新生成前端类型。

Python 源码包和 wheel 随包提供 `LICENSE`。前端构建将本项目和浏览器依赖的许可汇总到 `web/dist/assets/LICENSES.txt`。

## 更新预览图

先启动看板，并确保终端可调用 [ego lite](https://lite.ego.app/) 提供的 `ego-browser`。在仓库根目录运行，默认访问 `http://localhost:5173/`。不传场景名时只生成 README 使用的三张图（`tv`、`desktop`、`turnover`）。

```sh
pnpm --dir web screenshots
pnpm --dir web screenshots --list
pnpm --dir web screenshots stock review turnover
pnpm --dir web screenshots http://127.0.0.1:8000/ --all
```

可选的看板地址放在场景名前。要试拍而不覆盖文档图片，在命令前加 `ASHBOARD_SCREENSHOT_DIR="$PWD/.cache/screenshots"`。脚本会等本批所有图片通过 2 倍分辨率和无损 WebP 校验后，再写入输出目录，默认文件名为 `docs/dashboard-<场景名>.webp`。

| 场景 | 画面和所需数据 |
| --- | --- |
| `tv`、`desktop` | 浅色超宽全景和深色桌面全景。需有完整分时、资金、成交额对比和异动数据。桌面图用真实异动渲染报警组件，不发送报警。 |
| `menu`、`alerts` | 悬停时钟后打开设置菜单，以及指数报警的分时预览。 |
| `watchlist`、`types-preview` | 自选股菜单和异动类型的第一组。示例自选股只在截图页面生效。 |
| `stock` | 从自选股打开贵州茅台日 K，放大并叠加 MA 和 BBI。 |
| `review` | 打开历史复盘选日窗口，显示上证指数日 K。 |
| `replay` | 将今日分时回放拖到已有进度的 60%，保留控制条和第一条指数走势。需要北京时间当天至少两个回放时间点，运行 `--all` 时也需要。 |
| `breadth` | 点击涨跌家数展开分布。 |
| `turnover` | 在截图页面一键添加 11 只宽基 ETF 的默认报警，切换到两日累计成交额，固定最宽放量区间首分钟的明细，截到 ETF 分时图下沿。 |

如果当天没有符合规则的 ETF 放量区间，`turnover` 会超时并保留原图。要单独刷新两张全景，运行 `pnpm --dir web screenshots tv desktop`。

### 添加截图场景

在 [dashboard-scenes.mjs](../web/scripts/dashboard-scenes.mjs) 的 `scenes` 中新增一项，键名同时用作命令参数和文件名。每个场景重新打开页面，默认使用浅色自动布局和 1440 × 1000 视口。可单独指定 `layout`、`theme`、`width`、`height`，或用 `watchlist: true` 加载示例自选股。README 开始引用该图后加上 `readme: true`。

静态容器用 `target` 指定选择器，省略时截整个视口。需要交互时，在 `async prepare(page)` 中执行操作并等待目标内容出现。只等待本图需要的数据，行情页的 SSE 连接会一直保持打开。裁剪范围按元素位置计算，`padding` 以 CSS 像素为单位。用 `bottom` 截到指定元素的下沿（见 `types-preview`），用 `include` 把容器外的浮层也纳入画面（见 `turnover`）。
