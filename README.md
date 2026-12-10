# ashboard

A 股当日行情看板。电视以约 1920 × 461 CSS 像素显示完整一屏，桌面视口会自动调整列数。

## 启动

本地依赖为 Python、Node.js、`uv` 和 `pnpm`。在仓库根目录执行：

```sh
uv sync --locked
pnpm --dir web install --frozen-lockfile
uv run uvicorn ashboard.app:app --port 8000
```

另开一个终端运行 `pnpm --dir web dev`，打开 Vite 给出的网址。加 `?demo=1` 可在任意时段查看明确标注的演示行情。鼠标移到页面顶边或用键盘聚焦右上角时钟，就能打开标题栏里的界面选项。「电视比例」按 1920 × 461 的比例预览六列布局，「自动布局」按实际窗口重排。

构建并通过后端提供网页：

```sh
pnpm --dir web build
uv run uvicorn ashboard.app:app --host 0.0.0.0 --port 8000
```

## 数据和代码

`backend/ashboard/models.py` 定义面向浏览器的行情合同。`MarketSource.read()` 返回完整快照，eltdx 适配器负责市场标识、收盘基准和分时口径。替换行情源时，只需实现相同的读取接口，在应用组装处传入适配器。后端在内存保留最新结果，浏览器经 `/api/snapshot` 和 `/api/events` 读同一模型。亮暗主题等界面偏好保存在浏览器本地。

`web/src/panels` 负责面板内容，`web/src/charts` 负责图表绘制和交互，`web/src/styles` 负责布局和主题。数据面板带各自的覆盖范围和更新时间。资金接口只返回累计值时显示四档当前净额。个股异动与板块标注沿用源端事件。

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
