# 数据与实现

## 数据来源

- 通达信行情通过 [eltdx](https://github.com/electkismet/eltdx) 采集，覆盖沪深京市场行情、核心指数和异动。恒生科技指数的报价和 1 分钟 K 线来自通达信经典扩展行情的 `27 / HZ5017`。
- 大盘主力资金流由后端直接向牛股王采集，同一交易日暂时取数失败时，保留内存中最近一次成功读取的曲线。参考 [牛股王主力资金流向](https://skillhub.360.com/skills/main-capital-flow-direction)，其公开说明未细分资金覆盖范围。
- 海外轮播包含恒生科技、日经 225、韩国 KOSPI 和台湾加权。日经 225 和韩国 KOSPI 直接读取 NAVER 证券图表接口，台湾加权直接读取台湾证交所 MIS。后端将分时时间转为北京时间，浏览器通过同源 SSE 接收。（[NAVER 日经 225](https://api.stock.naver.com/chart/foreign/index/.N225?periodType=day) · [NAVER KOSPI](https://api.stock.naver.com/chart/domestic/index/KOSPI?periodType=day) · [台湾证交所 MIS](https://mis.twse.com.tw/stock/api/getChartOhlcStatis.jsp?ex=tse&ch=t00.tw)）
- 部分通达信协议解析参考 [gotdx](https://github.com/bensema/gotdx/blob/c01a48c3d3da60c1242b8a6ef86c72e018ac5483/proto/get_unusual.go#L239-L243)，包括按报文中涨跌值的符号区分「盘中强势」和「盘中弱势」。

项目的 MIT 许可适用于 ashboard 自身的代码。第三方依赖和行情数据各有使用条件，向他人提供行情前请确认数据源的授权范围。

## 采集与推送

`backend/ashboard/models.py` 定义完整快照和分区更新的数据模型。`MarketSource.collectors()` 声明采集函数及各自的轮询周期。eltdx 适配器负责市场标识、昨收基准和分时数据口径。最新快照、分钟数据与分页游标均保留在内存中，无数据库依赖。

指数报价和分时图分别记录各自的行情时间。上游没有提供可确认的时间时，该字段留空。分时图可用当日最后一个有效数据点的时间判断延迟。

A 股指数报价和涨跌家数以 1 秒为目标采集间隔，盘中涨跌幅分布和大盘资金流向以 15 秒为目标间隔。上证指数的主力净额和主买净额通过通达信 MAC 报价每 5 秒独立采集。指数分时、涨跌速和异动每 5 秒独立采集。有 SSE 客户端时，各市场按各自交易时段调度。采集启动、恢复和时段切换时各刷新一次，其他休市时间暂停常规轮询。恒生科技和日经 225 在休市期间查询失败时最多额外重试三次。最后一个客户端断开后，服务端停止安排重试。A 股在 09:25–09:30 和午休期间暂停。当前时段表仅覆盖固定交易时段与周末，交易所节假日和临时休市仍按常规工作日处理。

大盘、国内指数和恒生科技的分钟 K 线首次读取完整窗口，同日后续只读取交易分钟缺口，并覆盖可能仍在变化的末尾 K 线。累计成交额的上一交易日数据由浏览器通过 `/api/turnover/{trade_date}/previous` 独立请求，后端按交易日缓存。今日曲线和上一交易日曲线各自在收到数据后渐入。日经 225、韩国 KOSPI 和台湾加权分时使用上游的整段响应，上证领先和分时动量也通过独立接口全量读取。

恒生科技由后端每 5 秒独立采集。日经 225、韩国 KOSPI 和台湾加权在各自交易时段内每 60 秒采集一次，分时响应同时提供昨收。单次请求失败时使用最近一次成功的行情，下一轮再请求。上述网页行情接口没有查到公开的官方请求配额，60 秒是项目的轮询间隔。[NAVER 日经 225 元数据](https://api.stock.naver.com/index/.N225/basic) 将日经 225 标记为延时 15 分钟。

服务启动时在后台预热，每个采集任务尝试读取一次；预热期间接入的 `/api/events` SSE 客户端共享同一组采集任务。预热结束且没有客户端时停止采集，之后首个客户端接入时恢复采集。最后一个客户端断开后停止派发读取，已派发的同步读取可以完成。客户端重连后先收到内存快照。上一轮同步读取结束后，服务端恢复采集，并通过 `update` 事件推送刷新结果。

`/api/snapshot` 只返回内存快照，预热尚未完成时可能返回初始快照。异动历史、异动分时和上一交易日成交额仍由各自的 API 按需读取。首次采集个股异动时，后端定位通达信当天记录的末尾，并推送最近 24 条。列表滚到末尾时，浏览器通过 `/api/anomalies/{trade_date}/history` 按页请求更早的异动。迷你分时在对应条目可见时按股票代码单独加载，同一股票的并发请求共用结果。首次从带日期的分钟 K 线中提取该交易日的完整曲线，盘中后续只补缺口和刷新末尾，内存缓存按交易日隔离并限制为 300 只。异动列表和历史分页依赖通达信当前交易日的异动记录和偏移。

## 前端

`web/src/panels` 组织面板，`web/src/charts` 负责图表绘制与交互，`web/src/styles` 定义布局和主题。浏览器本地保存用户的主题和布局选项。

看板将卡片内容与网格位置分开定义。`App` 的 `slots` 指定每个位置显示哪张卡片，`.dashboard-grid` 的 `grid-template-areas` 决定各位置如何排列。看板宽度上限为 `2460px`。「电视」模式将 `1920×460` 画布按视口等比缩放；「自动」模式随可用空间重排为单列、双列、三列或五列。

上证指数主图在昨收线两侧显示通达信 MAC 分时动量，柱高使用独立比例。累计成交额卡片显示上一交易日同一时点的差额。大盘资金流向图用牛股王的分时数据绘制主力净流入曲线。零轴上的红绿柱表示较上一交易分钟的增减，悬停可查看数值。

海外市场卡片每五秒轮换，底部线段可手动切换。分时横轴以北京时间标注，各交易时段首尾相接，休盘处用竖虚线分隔。A 股交易时间之外的部分使用较深背景。

## 开发检查

本地开发时运行 `pnpm --dir web dev:all`，同时启动支持自动重载的后端和 Vite。Vite 会把 `/api` 请求转发到本机的 `8000` 端口。

在仓库根目录执行以下命令。

```sh
uv run ruff check .
uv run ruff format --check .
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

先启动看板，并确保终端可调用 [ego lite](https://lite.ego.app/) 提供的 `ego-browser`。在仓库根目录运行以下命令，默认访问 `http://localhost:5173/`：

```sh
pnpm --dir web screenshots
```

也可以指定已运行的看板地址，例如 `pnpm --dir web screenshots http://127.0.0.1:8000/`。

命令只访问指定页面，不构建项目或启停服务。浏览器等待行情和图表加载后，直接截取电视和桌面两种布局。两张 2 倍分辨率的无损 WebP 都通过校验后才替换 `docs/` 中的预览图。
