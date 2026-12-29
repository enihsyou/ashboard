---
name: ashboard-screenshot
description: 在 ashboard 用真实行情截取看板全景、弹窗、菜单或图表交互状态，核对浏览器布局，或按要求刷新 README 预览图时使用。沿用页面的 MiSans VF 和明暗主题，输出 2 倍无损 WebP。无需浏览器的图表对比示意图用 ashboard-figure。
---

# ashboard 真实页面截图

要看卡片排版、文字换行、浮层遮挡或实际操作结果，用浏览器拍真实页面。只想用同一组数据比较图表方案，走 [ashboard-figure](../ashboard-figure/SKILL.md)。静态截图无法验证动画过程。

## 本地试拍

先确认目标地址是所需版本的看板，能收到真实行情。优先复用现有服务。本地开发环境缺依赖时运行 `pnpm --dir web install --frozen-lockfile`，需要启动前后端时用 `pnpm --dir web dev:all`。默认地址为 `http://localhost:5173/`。

Codex 把浏览器操作交给 Terra。先用 T3 `preview_status` 检查浏览器，按需用 `preview_*` 查看页面。批量脚本需要 [Ego Browser](https://lite.ego.app/) 的 `ego-browser nodejs` 来创建隔离页面、在加载前注入偏好和导出无损 WebP，T3 预览无法执行这一步。用下列项目命令，勿换用 Playwright。关闭自己打开的页面。

在仓库根目录执行。先列场景，再选需要的拍。用绝对路径，避免 pnpm 切换到 `web/` 后写错位置。

```sh
pnpm --dir web screenshots --list
mkdir -p "$PWD/.cache/screenshots"
out="$(mktemp -d "$PWD/.cache/screenshots/run.XXXXXXXX")"
ASHBOARD_SCREENSHOT_DIR="${out:?}" pnpm --dir web screenshots tv desktop
```

可选的看板 URL 放在场景名前。把 `tv desktop` 换成其他场景名或 `--all`。保留 `ASHBOARD_SCREENSHOT_DIR`，整批通过校验后才会写出 `dashboard-<场景名>.webp`。**省略输出目录会覆盖仓库的 `docs/` 图片**。只有当轮明确要求更新 README 预览图时，才把验过的指定图片复制过去。不传场景名会拍 `tv`、`desktop`、`turnover`。

## 选场景和验图

- `tv` 是浅色超宽全景，`desktop` 是深色桌面全景。核对可见分时、资金、成交额和异动行。桌面图还要有韩国 KOSPI、涨跌幅分布和各档订单曲线。报警浮层用快照里的真实个股异动和报价静态渲染，不触发报警。
- `menu` 拍时钟设置，`alerts` 拍上证指数报警预览，`types-preview` 展开第一组异动。`watchlist` 和 `stock` 使用页面内的示例自选股，后者拍贵州茅台日 K，核对 MA、BBI 和选中日期。
- `review` 拍复盘选日。`replay` 在已有进度约 60% 处暂停，今日回放不可用时从复盘窗口选最近交易日。记录终端打印的历史日期，用户指定今日时不能拿历史图代替。
- `breadth` 拍涨跌幅分布。`turnover` 展示两日累计金额和固定的宽基 ETF 放量明细。检查两条线、放量区间和 ETF 分时都可见。缺少放量区间、异动报价或历史行情时，说明缺哪项，单独重跑可用场景，不补造数据。

逐张打开成图，核对主题、中文、数字、涨跌色、裁剪边界和浮层，排除骨架与空图。记录交易日、观察时间、视口和主题。公开分享前按 [ashboard-issues](../ashboard-issues/SKILL.md) 检查授权和隐私。

## 排障与扩展

[截图脚本](../../../web/scripts/capture-dashboard.mjs)逐场新建文档，隔离本地配置和缓存，使用减动效模式。主题或布局不符时核对[配置读取逻辑](../../../web/src/config/preferences.ts)与[主题样式](../../../web/src/styles/theme.css)。字体失败时检查[网页入口](../../../web/index.html)引用的 MiSans VF 样式表和 WOFF2 分包。保留页面的字重、等宽数字和小数区域的 `ss01`，不要强制替换字体。

按[添加截图场景](../../../docs/ARCHITECTURE.md#添加截图场景)扩展[场景表](../../../web/scripts/dashboard-scenes.mjs)。SSE 长连接不会空闲。等待目标控件可用、选中状态和实际曲线出现，避免按固定延时或曲线总数判断。对同一场景复验时沿用视口、主题和交互步骤，行情跨时点时说明差异。
