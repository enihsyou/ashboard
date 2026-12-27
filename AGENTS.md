# ashboard

[启动](README.md) · [架构、契约与工程约定](docs/ARCHITECTURE.md) · [报警行为](docs/ALERTS.md)

- 长文案和文档编辑：当前模型是 Astra 或 Gemini 时自己写，其他模型一律交给 Gemini Hydrogen 系列，提交信息除外。代码优先用与主模型同级的模型。
- 只有当轮明确要求才部署或刷新 README 预览图。截图用真实行情。保留自托管 Dockerfile，默认不发布预构建镜像。
- 单实例、无数据库。优先复用已有订阅和缓存，避免无人观看时持续轮询。可以移除旧功能，同时清理调用方、接口、测试和文档。
- 行情数字格式以[可执行样例](web/tests/presentation.test.mjs)为准。界面精简、动效克制，桌面和超宽电视都要易读。沿用镜像 CDN 的 MiSans，`ss01` 只用于可能带小数的区域。新异动亮一次后保留浅蓝底。轮播时已有图表跟随卡片，迟到的图表单独淡入。
- README 只留最短启动路径，细节进指南。更新日志用自然句子，不加粗标签。
- 有阶段性成果时自主提交，仍按逻辑分批且每次可独立回滚。提交前运行相关测试，未安装钩子时用 `pnpm --dir web check:backend` 验证 Python 改动。优化提交写清做法、效果及已有的同条件实测数据。

## 工程约定与红线

- 主流程参考 [events()](backend/ashboard/api/events.py)。一眼能看出「发时钟和有变化的日历 → 发行情 → 等待」。像 `clock.tick()` 这样，把是否到期、更新期限和构造事件放在一起，调用方拿到事件就发。
- TSX 从上往下能读出页面结构。简单显隐和单步操作就地写，多步交互用具名函数，同构控件按数据渲染。图表先算好数据再画，别在生成按钮时顺手修改参考线。参见[前端组件的写法](docs/ARCHITECTURE.md#前端组件的写法)。
- 职责归位：后端常量、市场时段与标的精度分别集中在 [constants.py](backend/ashboard/constants.py)、[calendar.py](backend/ashboard/calendar.py) 和 [instruments.py](backend/ashboard/instruments.py)，调度、增量状态与按日归档分别由 [scheduler.py](backend/ashboard/scheduler.py)、[incremental.py](backend/ashboard/incremental.py) 和 [history.py](backend/ashboard/history.py) 承担；前端行情同步走 [market-sync.ts](web/src/market-sync.ts)，视图能力走 [dashboard-view.ts](web/src/dashboard-view.ts)，标的与规则走 [target-catalog.ts](web/src/target-catalog.ts)、[alert-book.ts](web/src/alert-book.ts) 和 [subscription-plan.ts](web/src/subscription-plan.ts)，本地存储走 [storage.ts](web/src/storage.ts)，搜索选择走 [SecurityPicker.tsx](web/src/SecurityPicker.tsx)，令牌与减动效开关走 [theme.css](web/src/styles/theme.css)。完整模块地图与已决设计见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md#工程约定与已决设计)。
- 开发顺序：改后端模型或接口时，按「`models.py` / `api/` → `pnpm --dir web contract`（新接口同步补 [diagnostic-labels.js](web/src/diagnostic-labels.js)）→ 前端调用方 → 单测 → `pnpm --dir web check`」推进，绝不手改生成的 [contract.ts](web/src/contract.ts)。
- 禁止反模式：不散落无注释魔法数字；不用 `Decimal` 混算行情（统一 `float` 与 `price_decimals(kind)`）；不在业务代码里用正则猜股票/ETF 类型（只读 `SecurityRef.kind`）；不静默吞异常或伪造空数据；不在 SSE 里塞 `points` 数组；不绕过 `storage.ts` 直接读写 `localStorage`；不用模式布尔网或 CSS 隐藏代替订阅裁剪；不把多条独立流或交互图表硬塞进大基类（图表保持 `charts/kernel.ts` → `SeriesPlot.tsx` → 独立绘制器三层边界）。

## GitHub 议题

建单、更新、关联、关单或提交涉及议题的改动前，读取 [ashboard-issues](.agents/skills/ashboard-issues/SKILL.md)。保留原提案，目标改变就另建关联议题。公开记录不写本地哈希，完成实现的提交用 `Closes #N` 或 `Fixes #N` 关单。
