# ashboard

ashboard 是装在家里的 A 股看盘网页，打开浏览器就能在电视、桌面副屏或手机上盯盘。

它最初源自客厅里一块闲置的屏幕：墙上挂着一台[小米电视](https://obsidian.kokomi.me/硬件设备/客厅的小米电视#pve-hdmi-看板显示在电视顶部)，前面的电视柜上又摆了台更大的，刚好挡住下半截，只露出顶部约 30 厘米。为了让这截狭长的画面派上用场，便把上证指数、市场涨跌、两市成交额和资金流向排成一条横幅，抬头看一眼就能掌握当天盘面。之所以做成网页而不是安卓 App，是因为这台电视虽然是 4K 屏幕，但系统桌面只支持 1080P，即便开发 APK 也无法充分利用它的显示效果。做成网页后，电视、电脑和手机就能共用同一套界面，窗口变窄时会自动重排，同时为 iPhone 做了画中画支持，盘后还能直接回看历史交易日或重放当天分时。

与常见的炒股软件相比，ashboard 更侧重长时间开着、不用一直动手操作。东方财富 App 的画中画一次只能看一只股票，而在手机浏览器里打开 ashboard 开启画中画后，可以把重点关注的自选股置顶，其余分组轮播，切到别的应用也能同时盯住多只标的。大盘、个股或宽基 ETF 出现异动和放量时，页面会弹窗并语音播报，人在房间另一头也能听清哪只标的出了状况。手机和电视连着同一个服务配对后，自选股和提醒规则也能直接从手机发到大屏上。

[行情报警与语音播报指南](docs/ALERTS.md) · [手机远程配置](docs/REMOTE.md) · [AI 分析服务](docs/ANALYSIS.md) · [行情来源与统计口径](docs/MARKET_DATA.md) · [架构与开发](docs/ARCHITECTURE.md) · [更新日志](CHANGELOG.md)

## 界面预览

超宽布局按 `1920 × 460` 等比缩放，五列横向铺开，适合挂在电视顶部或带鱼屏上长时间亮着。

![超宽布局，浅色主题，五列展示行情](docs/dashboard-tv.webp)

普通电脑和手机会使用自动布局，随窗口大小调整列数，把涨跌幅分布、各档资金净流入、两日成交额对比、海外指数和个股异动铺在同一屏里。

![1366 × 768 深色桌面布局，展示涨跌幅分布、五条资金净流入曲线、成交额对比、韩国 KOSPI 和个股异动提醒](docs/dashboard-desktop.webp)

遇到宽基 ETF 放量时，两市累计成交额图上会直接标出对应时段，点开就能看到放量标的、相对历史同期的倍数和分时量价。

![累计成交额图上固定的 ETF 放量明细，展示放量区间、同期倍数和分时量价](docs/dashboard-turnover.webp)

## 快速启动

### Docker

安装 Docker 后即可运行发布镜像。已发布的版本见 [GitHub Releases](https://github.com/enihsyou/ashboard/releases)，镜像平台为 `linux/amd64`。

```sh
docker run --rm -v ashboard-data:/data -p 127.0.0.1:8000:8000 ghcr.io/enihsyou/ashboard:latest
```

打开 [本机看板](http://localhost:8000/)。命名卷 `ashboard-data` 会在重建容器后保留缓存。

### 本地开发

在仓库根目录运行以下命令。需要 Python 3.15、Node.js 26 及以上、`uv` 与 `pnpm` 12。

```sh
uv sync --locked
pnpm --dir web install --frozen-lockfile
pnpm --dir web dev:all
```

打开 [开发看板](http://localhost:5173/)。修改代码后页面会自动更新，按 `Ctrl+C` 停止。

## 使用说明

本项目面向个人自托管。服务没有身份验证，请使用单个 worker，仅在本机或受信任的局域网内开放。行情数据仅供查看，可能存在延迟、缺失或错误，任何投资与交易决策请自行判断并承担风险。

界面使用小米 [MiSans VF](https://hyperos.mi.com/font/) 字体。代码按 MIT 许可原样提供，详见 [LICENSE](LICENSE)。
