---
name: ashboard-figure
description: 在 ashboard 为议题、PR 或设计讨论制作图表示意图、同数据多视图对比图时使用。无需浏览器，复用 React 图表、MiSans VF 和看板明暗主题，输出本地 PNG。真实页面截图和浏览器布局验收用 ashboard-screenshot。
---

# ashboard 图表示意图

要看真实页面、容器换行或浮层遮挡，走 [ashboard-screenshot](../ashboard-screenshot/SKILL.md)。

只生成所需的本地示意图。用项目里的图表组件和数据计算，单独排版图外标题。无需启动浏览器、开发服务器或行情订阅。产物标明「示意图」，使用模拟数据时在图中标明。发布、替换附件或刷新 README 预览图按用户授权另行处理。

## 从成交额对比图开始

在仓库根目录用项目的 pnpm 12、uv 和 Node.js（已验证 22.24 和 26.13）。首次安装或锁文件变化时执行前两行。脚本依赖与应用隔离。

```sh
pnpm --dir web install --frozen-lockfile
pnpm --dir .agents/skills/ashboard-figure/scripts install --frozen-lockfile --ignore-scripts
node .agents/skills/ashboard-figure/scripts/turnover.mjs dark
node .agents/skills/ashboard-figure/scripts/turnover.mjs light
```

[成交额示例](scripts/turnover.mjs)用相同的模拟行情，先画增减幅，再双击切到金额视图。输出到 `.cache/ashboard-figure/turnover-{dark,light}.png`，同主题重跑覆盖本地样例。要看指定行情，在主题后传本地 JSON 路径。每行是 `["HH:mm", 当日累计元, 上日累计元]`，按交易分钟升序排列，未来的当日值填 `null`，保留上日到收盘的数据才能画预计走势。另记交易日、来源与观察时刻。

## 换一张图

以成交额示例为起点，把一次性脚本放到 `.cache/ashboard-figure/`，从 `../../.agents/skills/ashboard-figure/scripts/figure.mjs` 导入。一个 Node 进程生成一张图，可横排多张等宽卡片。

1. 先 `await figure({ theme, width, height })`，再用 `await source('charts/组件名.tsx')` 导入组件。宽高是绘图区的 CSS 像素。初始化会从项目后端读取交易时段，可传入与前端测试相同的 `ASHBOARD_TEST_META` JSON 省去本地 Python 调用。直接导入绘制器，绕开需要页面和网络的面板入口。
2. 用 `await image.render(h(Component, props))` 挂载，`await image.capture('标题')` 捕获当前图。默认取首个 `.charts-svg`，可传第二个参数指定选择器。通过 `act` 触发真实交互，或用下一组参数重新渲染，再捕获。对比时固定数据、时点、绘图区和主题，只改要展示的条件。复现旧版时使用可核对的旧实现，手绘还原要明确标注。
3. 用 `await image.save('.cache/ashboard-figure/name.png')` 输出 2 倍 PNG。打开成图核对中文、单位、小数点、正负色、虚线、端点和标签避让。需要公开时按 [ashboard-issues](../ashboard-issues/SKILL.md) 检查隐私和授权。

## 保持字体和主题一致

- [字体处理](scripts/misans.mjs)读取 [网页入口](../../../web/index.html) 指向的 MiSans VF 字体清单，按需下载 WOFF2 分包，在 `.cache/ashboard-figure/` 按版本缓存。首次使用、新字符分包或字体升级可能需要联网。缓存齐全后可离线重跑。遇到缺字或下载失败，检查清单、缓存和网络，保留错误，别用系统黑体顶替。
- 字体测量和绘制共用 fontkit 排版结果。保留等宽数字，按元素样式启用 `ss01` 和字重。字形转路径后交给 Resvg。若组件在布局阶段就要测量额外字符，在 `figure` 参数中加 `characters: '所需字符'`。禁止用字符数乘固定宽度。
- [渲染脚本](scripts/figure.mjs)读取 [主题](../../../web/src/styles/theme.css) 和 [图表样式](../../../web/src/charts/charts.css)。优先沿用主题变量。遇到新样式、渐变、遮罩或特殊变换，先检查输出是否保留效果。当前只提取 SVG，外部 HTML 图例、容器换行、动画与 Canvas 不会自动复现。jsdom 使用指定尺寸，无法证明浏览器里的布局和动效。
