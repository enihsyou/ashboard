# ashboard

ashboard 是为家庭局域网设计的 A 股行情看板，以上证指数分时图为主图，覆盖沪深两市。

添加自选股后，可以为指数和个股设置行情报警。

点击股票名称，可以查看该股的日 K 线及 MA、BBI 指标。

[行情报警与语音播报指南](docs/ALERTS.md) · [架构说明](docs/ARCHITECTURE.md) · [更新日志](CHANGELOG.md)

## 界面预览

**超宽布局**按 `1920 × 460` 等比缩放，两种布局的显示宽度上限均为 `2460px`。

这个尺寸不是设计师的偏好，是客厅的物理条件：墙上挂着一台电视，前面的电视柜上又摆了一台更大的，正好把墙上那台的下半截挡住，只露出顶部约 30 cm。闲着也是闲着，不如拿来盯盘。于是只把屏幕最顶上 `1920 × 460` 留给看板，行情就挤成了上沿的一条横幅。来龙去脉见[客厅的小米电视](https://obsidian.kokomi.me/硬件设备/客厅的小米电视#pve-hdmi-看板显示在电视顶部)。

![超宽布局，浅色主题，五列展示行情](docs/dashboard-tv.webp)

**自动布局**随窗口大小切换为单列、双列、三列或五列。点击涨跌家数可查看涨跌幅分布。双击大盘资金流向图可展开各档订单的净流入曲线，双击累计成交额图可对比当日与上一交易日的成交额。

![1366 × 768 深色桌面布局，展示涨跌幅分布、五条资金净流入曲线、成交额对比、韩国 KOSPI 和个股异动提醒](docs/dashboard-desktop.webp)

## 常用设置

| 看板设置 | 个股异动与自选股 |
| :---: | :---: |
| 回滚图标可选择交易日整板复盘。 | 点击「个股异动」右上角的设置按钮。 |
| [<img src="docs/dashboard-menu.webp" width="248" alt="时钟卡片与看板设置菜单">](docs/dashboard-menu.webp) | [<img src="docs/dashboard-watchlist.webp" width="321" alt="异动列表设置与自选股管理">](docs/dashboard-watchlist.webp) |
| **报警设置** | **关注的异动类型** |
| [![报警规则与分时预览](docs/dashboard-alerts.webp)](docs/dashboard-alerts.webp) | [![关注的异动类型中的价格走势分组](docs/dashboard-types-preview.webp)](docs/dashboard-types-preview.webp) |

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
