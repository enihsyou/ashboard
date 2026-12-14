# ashboard

ashboard 是为家庭局域网设计的 A 股行情看板。看板以上证指数分时图为主图，同时展示其他主要指数、涨跌家数、资金流向、累计成交额、涨跌速榜和个股异动。

A 股行情仅覆盖沪深两市，明确排除北交所。行情统计、个股异动、搜索、自选股和个股报警均采用这一范围。

支持桌面和超宽屏显示。添加自选股后，可以高亮关注的股票，也可以为指数和个股设置行情报警。

将鼠标移到左上角的时钟卡片，点击回滚时钟图标，再从上证指数日 K 线中选择一个交易日进行整板复盘。点击「返回实时」退出。点击涨跌速榜、个股异动或自选股列表中的股票名称，可以查看该股的日 K 线及 MA、BBI 指标。

[行情报警与语音播报指南](docs/ALERTS.md) · [架构说明](docs/ARCHITECTURE.md) · [更新日志](CHANGELOG.md)

## 界面预览

**超宽布局**按 `1920 × 460` 等比缩放，适合超宽矮屏。两种布局的显示宽度上限均为 `2460px`。

![超宽布局，浅色主题，五列展示行情](docs/dashboard-tv.webp)

**自动布局**随窗口大小切换为单列、双列、三列或五列。普通桌面上，主图居中，涨跌速榜、累计成交额和个股异动排在下方。

点击涨跌家数可查看涨跌幅分布。双击大盘资金流向图可展开各档订单的净流入曲线，双击累计成交额图可对比当日与上一交易日的成交额。

![1366 × 768 深色桌面布局，展示涨跌幅分布、五条资金净流入曲线、成交额对比、韩国 KOSPI 和个股异动提醒](docs/dashboard-desktop.webp)

## 常用设置

| 看板设置 | 个股异动与自选股 |
| :---: | :---: |
| 点击左上角时钟旁的齿轮，切换布局和主题、调整播报语速，或备份与恢复配置。 | 点击「个股异动」右上角的设置按钮，按名称或代码添加自选股。点击股票旁的铃铛，单独设置这只股票的提醒。 |
| [<img src="docs/dashboard-menu.webp" width="248" alt="看板设置菜单">](docs/dashboard-menu.webp) | [<img src="docs/dashboard-watchlist.webp" width="321" alt="异动列表设置与自选股管理">](docs/dashboard-watchlist.webp) |
| **报警设置** | **关注的异动类型** |
| 从齿轮菜单打开「报警设置」，为大盘资金、指数或自选股设置规则。分时图可预览当天哪些时刻会触发报警。 | 打开「关注的异动类型」，选择主力买入、封涨停板等事件。取消勾选后，异动列表和自选股提醒都会忽略该类型。 |
| [![报警规则与分时预览](docs/dashboard-alerts.webp)](docs/dashboard-alerts.webp) | [![关注的异动类型中的价格走势分组](docs/dashboard-types-preview.webp)](docs/dashboard-types-preview.webp) |

## 快速启动

### Docker

安装 Docker 后即可运行发布镜像。已发布的版本见 [GitHub Releases](https://github.com/enihsyou/ashboard/releases)，镜像平台为 `linux/amd64`。

```sh
docker run --rm -v ashboard-data:/data -p 127.0.0.1:8000:8000 ghcr.io/enihsyou/ashboard:latest
```

打开 [本机看板](http://localhost:8000/)。命名卷 `ashboard-data` 会在重建容器后保留缓存。

### 本地开发

在仓库根目录运行以下命令。需要 Python 3.12、Node.js 22 LTS（22.13 起）或 24 LTS、`uv` 与 `pnpm` 12.23.0。

```sh
uv sync --locked
pnpm --dir web install --frozen-lockfile
pnpm --dir web dev:all
```

打开 [开发看板](http://localhost:5173/)。修改代码后页面会自动更新，按 `Ctrl+C` 停止。

## 使用说明

本项目面向个人自托管。服务没有身份验证，请使用单个 worker，仅在本机或受信任的局域网内开放。行情数据仅供查看，可能存在延迟、缺失或错误，任何投资与交易决策请自行判断并承担风险。

界面使用小米 [MiSans VF](https://hyperos.mi.com/font/) 字体。代码按 MIT 许可原样提供，详见 [LICENSE](LICENSE)。
