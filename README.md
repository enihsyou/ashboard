# ashboard

ashboard 是为家庭局域网设计的 A 股行情看板，以上证指数分时图为主图，覆盖沪深两市。

**在手机上切换到其他应用，也能同时盯住多只自选股。** 东方财富 App 的画中画一次只能看一只股票。用支持视频画中画的手机浏览器打开 ashboard，在「看板设置 → 看盘辅助」中开启[自选股小窗](docs/ALERTS.md#自选股画中画)，就能把重点关注的几只股票置顶，其余的分组轮播。

可以为大盘、指数、个股和 ETF 设置弹窗与语音报警。点击股票名称可查看日 K 线和 MA、BBI 指标。时钟旁的复盘菜单支持按交易日复盘和今日分时回放。还可以[用手机管理大屏配置](docs/REMOTE.md)，配对后将自选股、报警规则等发送到电视。

[行情报警与语音播报指南](docs/ALERTS.md) · [行情来源与统计口径](docs/MARKET_DATA.md) · [架构与开发](docs/ARCHITECTURE.md) · [更新日志](CHANGELOG.md)

## 界面预览

**超宽布局**按 `1920 × 460` 等比缩放，两种布局的显示宽度上限均为 `2460px`。

这个尺寸不是设计师的偏好，是客厅的物理条件：墙上挂着一台电视，前面的电视柜上又摆了一台更大的，正好把墙上那台的下半截挡住，只露出顶部约 30 cm。闲着也是闲着，不如拿来盯盘。于是只把屏幕最顶上 `1920 × 460` 留给看板，行情就挤成了上沿的一条横幅。来龙去脉见[客厅的小米电视](https://obsidian.kokomi.me/硬件设备/客厅的小米电视#pve-hdmi-看板显示在电视顶部)。

![超宽布局，浅色主题，五列展示行情](docs/dashboard-tv.webp)

**自动布局**随窗口大小切换为单列、双列、三列或五列。点击涨跌家数可查看涨跌幅分布。双击大盘资金流向图可展开各档订单的净流入曲线，双击累计成交额图可对比当日与上一交易日的成交额。

![1366 × 768 深色桌面布局，展示涨跌幅分布、五条资金净流入曲线、成交额对比、韩国 KOSPI 和个股异动提醒](docs/dashboard-desktop.webp)

**ETF 放量**直接标在两市累计成交额图上。在「报警设置」的「ETF」页可一键添加 11 只宽基 ETF。点击琥珀色区间，可查看当时放量的 ETF、成交额及其相对过去 20 个交易日同期均额的倍数。点选其中一只，还能查看它的分时量价图。

![累计成交额图上固定的 ETF 放量明细，展示放量区间、同期倍数和分时量价](docs/dashboard-turnover.webp)

## 快速启动

### Docker

安装 Docker 后即可运行发布镜像。已发布的版本见 [GitHub Releases](https://github.com/enihsyou/ashboard/releases)，镜像平台为 `linux/amd64`。

```sh
docker run --rm -v ashboard-data:/data -p 127.0.0.1:8000:8000 ghcr.io/enihsyou/ashboard:latest
```

打开 [本机看板](http://localhost:8000/)。命名卷 `ashboard-data` 会在重建容器后保留缓存。

### 本地开发

在仓库根目录运行以下命令。需要 Python 3.12、Node.js 22 及以上、`uv` 与 `pnpm` 12。

```sh
uv sync --locked
pnpm --dir web install --frozen-lockfile
pnpm --dir web dev:all
```

打开 [开发看板](http://localhost:5173/)。修改代码后页面会自动更新，按 `Ctrl+C` 停止。

## 使用说明

本项目面向个人自托管。服务没有身份验证，请使用单个 worker，仅在本机或受信任的局域网内开放。行情数据仅供查看，可能存在延迟、缺失或错误，任何投资与交易决策请自行判断并承担风险。

界面使用小米 [MiSans VF](https://hyperos.mi.com/font/) 字体。代码按 MIT 许可原样提供，详见 [LICENSE](LICENSE)。
