# ashboard

这是一个个人项目，起初为了在家庭局域网搭建 A 股行情看板而写。界面针对 `1920 × 460` 超宽矮屏定制，也支持在普通桌面视口下自动重排。

## 界面预览

![超宽矮屏布局，亮色主题，内置演示行情](docs/dashboard-tv.webp)

版本功能见 [更新日志](CHANGELOG.md)，模块与数据说明见 [架构说明](docs/ARCHITECTURE.md)。

## 本地启动

需要 Python 3.12、Node.js 22 LTS（22.13 起）或 24 LTS、`uv` 与 `pnpm` 12.23.0。在仓库根目录执行以下命令。

首次安装依赖后，启动开发服务器：

```sh
uv sync --locked
pnpm --dir web install --frozen-lockfile
pnpm --dir web dev:all
```

打开 `http://localhost:5173/`。前端和后端代码修改后会自动更新，按 `Ctrl+C` 停止。使用内置演示行情可运行 `ASHBOARD_DEMO=1 pnpm --dir web dev:all`。

也可以构建前端，由后端单独提供页面：

```sh
uv sync --locked
pnpm --dir web install --frozen-lockfile
pnpm --dir web build
ASHBOARD_DEMO=1 uv run uvicorn ashboard.app:app --port 8000
```

在浏览器打开 `http://127.0.0.1:8000/`。`ASHBOARD_DEMO=1` 使用内置行情，可离线演示。

使用以下命令连接实时行情。

```sh
uv run uvicorn ashboard.app:app --port 8000
```

实时服务下也可在网址后加上 `?demo=1`，让当前页面显示演示行情。悬停或点击左上角时钟，或用键盘聚焦时钟后按 Enter，可切换主题和布局。

界面使用小米 MiSans VF 字体。 [MiSans](https://hyperos.mi.com/font/)

## Docker 启动

```sh
docker build -t ashboard .
docker run --rm -p 127.0.0.1:8000:8000 -e ASHBOARD_DEMO=1 ashboard
```

实时行情容器使用以下命令启动。

```sh
docker run --rm -p 127.0.0.1:8000:8000 ashboard
```

自托管时使用单个 worker 即可。

## 使用说明

本项目面向个人自托管。行情数据仅供查看，可能存在延迟、缺失或错误，任何投资与交易决策请自行判断并承担风险。

代码按 MIT 许可原样提供，详见 [LICENSE](LICENSE)。
