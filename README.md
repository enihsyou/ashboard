# ashboard

ashboard 是为家庭局域网设计的 A 股行情看板。看板以上证指数分时图为主图，同时展示其他主要指数、涨跌家数、资金流向、累计成交额、涨跌速榜和个股异动。

## 界面预览

**电视布局**按 `1920 × 460` 等比缩放，适合超宽矮屏。两种布局的显示宽度上限均为 `2460px`。

![电视布局，浅色主题，五列展示行情](docs/dashboard-tv.webp)

**自动布局**随窗口大小切换为单列、双列、三列或五列。普通桌面上，主图居中，涨跌速榜、累计成交额和个股异动排在下方。

![1366 × 768 桌面上的自动布局，深色主题](docs/dashboard-desktop.webp)

悬停或点击左上角时钟可切换布局和主题。用键盘时，按 Tab 聚焦时钟，再按 Enter 打开设置。

点击「个股异动」右上角的设置按钮，输入沪深北 A 股代码或名称，点击候选项或按 Enter 添加第一项，点击 × 删除。自选股保存在当前浏览器，在涨跌速榜和异动列表中高亮。自选股出现新异动时，整行短暂亮起，随后保留浅蓝色背景。

版本功能见 [更新日志](CHANGELOG.md)，模块与数据说明见 [架构说明](docs/ARCHITECTURE.md)。

## 本地启动

需要 Python 3.12、Node.js 22 LTS（22.13 起）或 24 LTS、`uv` 与 `pnpm` 12.23.0。在仓库根目录执行以下命令。

安装依赖后启动开发服务器，页面运行在 `http://localhost:5173/`。前后端代码修改后会自动更新，按 `Ctrl+C` 停止。

```sh
uv sync --locked
pnpm --dir web install --frozen-lockfile
pnpm --dir web dev:all
```

也可以构建前端后由后端直接提供页面，启动后访问 `http://127.0.0.1:8000/`。

```sh
uv sync --locked
pnpm --dir web install --frozen-lockfile
pnpm --dir web build
uv run uvicorn ashboard.app:app --port 8000
```

界面使用小米 [MiSans VF](https://hyperos.mi.com/font/) 字体。

## Docker 启动

```sh
docker build -t ashboard .
docker run --rm -v ashboard-data:/data -p 127.0.0.1:8000:8000 ashboard
```

后端默认将行情缓存写入 `~/.cache/ashboard`，可通过 `ASHBOARD_CACHE_DIR` 指定目录。Docker 镜像使用 `/data/ashboard-cache`，上面的命名卷可在重建容器后保留数据。

自托管时使用单个 worker，并将看板放在本机或受信任的局域网内。服务的行情接口没有身份验证。

## 使用说明

本项目面向个人自托管。行情数据仅供查看，可能存在延迟、缺失或错误，任何投资与交易决策请自行判断并承担风险。

代码按 MIT 许可原样提供，详见 [LICENSE](LICENSE)。
