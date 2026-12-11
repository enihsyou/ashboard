# ashboard

A 股当日行情看板。电视以约 1920 × 461 CSS 像素显示完整一屏，桌面视口会自动调整列数。

## 启动

本地依赖为 Python、Node.js、`uv` 和 `pnpm`。在仓库根目录执行：

```sh
uv sync --locked
pnpm --dir web install --frozen-lockfile
uv run uvicorn ashboard.app:app --port 8000
```

另开一个终端运行 `pnpm --dir web dev`，打开 Vite 给出的网址。加 `?demo=1` 可在任意时段查看明确标注的演示行情。悬停或点击左上角时钟可打开界面选项，也可以用键盘聚焦时钟后按 Enter。「电视比例」按 1920 × 461 预览，「自动布局」按实际窗口重排。

构建并通过后端提供网页：

```sh
pnpm --dir web build
uv run uvicorn ashboard.app:app --host 0.0.0.0 --port 8000
```

## 数据和代码

`backend/ashboard/models.py` 定义完整快照和分区更新的行情合同。`MarketSource.collectors()` 提供独立的采集函数及各自的轮询周期，eltdx 适配器负责市场标识、收盘基准和分时口径。后端在内存合并最新结果，`/api/snapshot` 返回完整快照，`/api/events` 在连接时发送 `snapshot` 事件，之后用 `update` 事件发送有新数据的分区。亮暗主题等界面偏好保存在浏览器本地。

A 股指数报价和涨跌家数各以 1 秒为目标采集周期，分时、资金、涨跌速和异动各按自己的周期采集并独立推送。盘中涨跌幅分布每 15 秒采集。恒生科技的最新价、昨收和分钟线使用通达信经典扩展行情的 `27 / HZ5017`。分时行情可核对的时间在盘中落后超过两分钟时标为延迟。

个股异动列表包含事件与个股报价。迷你分时由独立的采集任务按股票代码批量读取，浏览器收到 `anomaly_charts` 分区更新后补画同一交易日的分时图。

`web/src/panels` 负责面板内容，`web/src/charts` 负责图表绘制和交互，`web/src/styles` 负责布局和主题。宽屏上证指数独占一列，昨收虚线上的红绿柱显示通达信 MAC 分时动量，柱高使用独立比例。涨跌统计与累计成交额上下排列，累计成交额下方显示通达信大盘当日累计的四档净额、主力净额和主买净额。

## 检查

```sh
uv run ruff check .
uv run ruff format --check .
pnpm --dir web lint
pnpm --dir web typecheck
pnpm --dir web contract:check
pnpm --dir web build
```

修改 Python 模型后运行 `pnpm --dir web contract`，从序列化模型重新生成前端类型。
