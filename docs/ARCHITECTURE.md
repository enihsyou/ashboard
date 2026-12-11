# 数据与实现

## 数据来源

- 通达信行情通过 Python SDK 采集，覆盖沪深京市场行情、核心指数、资金净额和异动。恒生科技指数使用通达信经典扩展行情的 `27 / HZ5017`。 [eltdx](https://github.com/electkismet/eltdx)
- 部分通达信协议解析参考 gotdx，包括按报文中涨跌值的符号区分「盘中强势」和「盘中弱势」。 [gotdx](https://github.com/bensema/gotdx/blob/c01a48c3d3da60c1242b8a6ef86c72e018ac5483/proto/get_unusual.go#L239-L243)

## 采集与推送

`backend/ashboard/models.py` 定义完整快照和分区更新的数据模型。`MarketSource.collectors()` 声明采集函数及各自的轮询周期。eltdx 适配器负责市场标识、昨收基准和分时数据口径。后端在内存保留各分区的最新结果。

A 股指数报价和涨跌家数以 1 秒为目标采集间隔，盘中涨跌幅分布和资金净额以 15 秒为目标间隔。指数分时、涨跌速和异动独立采集。恒生科技分时图使用港股交易时段，盘中检测到行情滞后超过两分钟时显示延迟状态。

`/api/snapshot` 返回当前完整快照。`/api/events` 建立 SSE 连接后发送 `snapshot` 事件，随后通过 `update` 事件推送有新数据的分区。个股异动的迷你分时按股票代码单独批量采集，浏览器收到 `anomaly_charts` 更新后补画同一交易日的图表。

## 前端

`web/src/panels` 组织面板，`web/src/charts` 负责图表绘制与交互，`web/src/styles` 定义布局和主题。浏览器本地保存用户的主题和布局选项。

上证指数主图在昨收线两侧显示通达信 MAC 分时动量，柱高使用独立比例。累计成交额显示与上一交易日同一时点的差额。资金净额来自通达信大盘的当日累计值，包含主力、主买及四档净额。

## 开发检查

本地开发时运行 `pnpm --dir web dev:all`，同时启动支持自动重载的后端和 Vite。Vite 会把 `/api` 请求转发到本机的 `8000` 端口。

在仓库根目录执行以下命令。

```sh
uv run ruff check .
uv run ruff format --check .
pnpm --dir web lint
pnpm --dir web typecheck
pnpm --dir web contract:check
pnpm --dir web build
```

修改 Python 数据模型后，运行 `pnpm --dir web contract` 重新生成前端类型。
