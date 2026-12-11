# ashboard

这是一个个人项目，起初为了在家庭局域网搭建 A 股行情看板而写。界面针对 `1920 × 460` 超宽矮屏定制，也支持在普通桌面视口下自动重排。

## 界面预览

![超宽矮屏布局，浅色主题](docs/dashboard-tv.webp)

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

悬停或点击左上角时钟，或用键盘聚焦时钟后按 Enter，可切换主题和布局。

界面使用小米 [MiSans VF](https://hyperos.mi.com/font/) 字体。

## Docker 启动

```sh
docker build -t ashboard .
docker run --rm -p 127.0.0.1:8000:8000 ashboard
```

自托管时使用单个 worker，并将看板放在本机或受信任的局域网内。服务的行情接口没有身份验证。

## 使用说明

本项目面向个人自托管。行情数据仅供查看，可能存在延迟、缺失或错误，任何投资与交易决策请自行判断并承担风险。

代码按 MIT 许可原样提供，详见 [LICENSE](LICENSE)。
