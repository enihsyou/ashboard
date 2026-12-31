# ashboard

[启动](README.md) · [架构、契约与工程约定](docs/ARCHITECTURE.md) · [报警行为](docs/ALERTS.md)

- 长文案和文档编辑：当前模型是 Astra 或 Gemini 时自己写，其他模型一律交给 Gemini Hydrogen 系列，提交信息除外。代码优先用与主模型同级的模型。
- 只有当轮明确要求才部署或刷新 README 预览图。截图用真实行情。保留自托管 Dockerfile，默认不发布预构建镜像。
- 单实例、无数据库。优先复用已有订阅和缓存，避免无人观看时持续轮询。可以移除旧功能，同时清理调用方、接口、测试和文档。
- 行情数字格式以[可执行样例](web/tests/presentation.test.mjs)为准。界面精简、动效克制，桌面和超宽电视都要易读。沿用镜像 CDN 的 MiSans，`ss01` 只用于可能带小数的区域。新异动亮一次后保留浅蓝底。轮播时已有图表跟随卡片，迟到的图表单独淡入。
- 保持布局稳定。加载、空态和报错沿用内容区的尺寸，必要时用等尺寸骨架占位。切换数据范围或叠加标注时，控件、图表和周围内容不能跳动。
- 分档滑块参照[同股同类冷却](web/src/panels/anomaly-filter.tsx)。有关闭选项时放在端点，推荐值做成可吸附的刻度，旁边显示当前值。
- README 只留最短启动路径，细节进指南。更新日志用自然句子，不加粗标签。
- 本地计划放在 `docs/plan/`，讨论放在 `docs/discussion/`，均不提交。文件按主题命名，例如 `docs/plan/后端性能观察.md`，文件名无需重复目录名。
- 有阶段性成果时自主提交，仍按逻辑分批且每次可独立回滚。提交前运行相关测试，未安装钩子时用 `pnpm --dir web check:backend` 验证 Python 改动。

## Git 提交

- 标题写成「模块: 具体改动」，例如「看板设置: 合并看板偏好更新，按操作组织配置与报警弹窗，复用范围和规则选项」。语言不限，不加 feat、fix 等类型前缀。按改动目的从[模块词表](scripts/commit_scopes.txt)选一个主模块，同一行的名称可任选。跨前后端的同一功能沿用同名模块。新模块随实现补入词表。
- 让人只看标题就能区分同模块的不同提交。保留具体对象、操作、触发条件和有辨识度的细节。给已有标题补模块时保留原题和正文，只替换旧前缀。中文能写清时建议在 32 个字符以内，不为凑字数删减信息。所有标题含模块上限 128 个字符，末尾不加句号、问号或感叹号。
- 正文与标题空一行，补充背景、改动前后的差异与署名，避免重复标题。优化提交写清做法和效果，有同条件实测数据时给出前后对比。验证只写有助于理解改动的场景和观察结果，省略测试通过数和例行检查清单。
- 提交前确认 `git config --get core.hooksPath` 为 `.githooks`，未设置时运行 `pnpm --dir web hooks:install`，已有自定义钩子时保留并整合。若 commit-msg 拒绝提交，根据提示修正消息并重试 `git ai-commit`，不得跳过校验。
- 前端依赖发布满 24 小时后才可用。本地、CI 和镜像构建共用 [pnpm 配置](web/pnpm-workspace.yaml)，升级依赖时保留此限制。

## 工程约定与红线

- 前端、后端和客户端面向最新稳定运行环境，浏览器按最新版开发。优先用原生能力，避免为旧版本保留兼容层。
- 给可复用的工具函数、对外接口和有特殊使用条件的函数在定义处写简短的 JSDoc 或 Python docstring。先说做什么、何时用，再按需交代签名看不出的单位、边界、前提或副作用。容易混用时指出另一种场景该用哪个入口。以调用方和测试为准，行为变更时同步更新。用途一目了然的单处函数可省略，不按导出与否逐个补注释。
- 沉淀已确认的设计经验时，跨任务的短规则写在这里，领域概念和设计理由写进架构文档，需要按场景判断和验证的流程放进项目 skill。各处用链接互相引用，避免维护多份指南。
- 重构时遇到看似多余却原因不明的代码，先查调用方、测试和引入它的提交，确认原约束是否仍在。修复回归时优先从真实入口复现，验证测试能抓住旧故障。容易被误删的设计就地注释原因，反复出现且能静态判定的约束再考虑用 lint。
- 主流程参考 [events()](backend/ashboard/api/events.py)。一眼能看出「发时钟和有变化的日历 → 发行情 → 等待」。像 `clock.tick()` 这样，把是否到期、更新期限和构造事件放在一起，调用方拿到事件就发。
- 前端排版以 [Oxfmt 配置](web/.oxfmtrc.json) 为准。用空行和属性顺序表达分组，确实需要手动对齐时只跳过[最小的代码片段](docs/ARCHITECTURE.md#前端组件的写法)。
- TSX 从上往下能读出页面结构。简单显隐和单步操作就地写，多步交互用具名函数，同构控件按数据渲染。事件回调只有一次简单赋值时，用 `() => void (composing.current = true)` 丢弃赋值结果，方便 Oxfmt 保持单行。图表先算好数据再画，别在生成按钮时顺手修改参考线。参见[前端组件的写法](docs/ARCHITECTURE.md#前端组件的写法)。
- 按[行情领域模型](docs/ARCHITECTURE.md#行情领域模型)命名。仅股票用 `stock`，仅 ETF 用 `etf`，股票和 ETF 共用 `security`，同时覆盖指数时用 `instrument`。职责或结构更准确时优先用 `watchlist`、`Target`、`VolumeCandle` 这样的名字。
- 互斥状态用联合类型表达，避免串联三元表达式。分支比较稳定的业务键，显示文案随选项或格式化函数集中维护。重复传递的固定参数归到共同的父组件或最近的 Context。
- 新增、改名或整理界面文案、报警播报和数字格式时，先读 [ashboard-copy](.agents/skills/ashboard-copy/SKILL.md)。跨功能共用的名称放在 [copy.ts](web/src/copy.ts)，领域文案随规则维护，单处交互就近写。
- 新增或调整弹窗、帮助跳转、嵌套关闭和焦点恢复时，先读 [ashboard-dialogs](.agents/skills/ashboard-dialogs/SKILL.md)。
- 职责归位：后端常量由决定其取值的模块定义，其他模块可直接引用。跨模块共用且没有明确归属的常量放在 [constants.py](backend/ashboard/constants.py)。不同用途的常量分别命名，有明确依赖时可引用另一个常量赋值。市场时段与标的精度分别由 [calendar.py](backend/ashboard/calendar.py) 和 [instruments.py](backend/ashboard/instruments.py) 管理，调度、增量状态与按日归档分别由 [scheduler.py](backend/ashboard/scheduler.py)、[incremental.py](backend/ashboard/incremental.py) 和 [history.py](backend/ashboard/history.py) 承担；前端行情同步走 [market-sync.ts](web/src/market/market-sync.ts)，视图能力走 [dashboard-view.ts](web/src/dashboard-view.ts)，标的与规则走 [target-catalog.ts](web/src/alerts/target-catalog.ts)、[alert-book.ts](web/src/alerts/alert-book.ts) 和 [subscription-plan.ts](web/src/market/subscription-plan.ts)，本地存储走 [storage.ts](web/src/storage.ts)，搜索选择走 [SecurityPicker.tsx](web/src/securities/SecurityPicker.tsx)，令牌与减动效开关走 [theme.css](web/src/styles/theme.css)。完整模块地图与已决设计见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md#工程约定与已决设计)。
- 开发顺序：改后端模型或接口时，按「`models.py` / `api/` → `pnpm --dir web contract`（新接口同步补 [diagnostic-labels.js](web/src/diagnostic-labels.js)）→ 前端调用方 → 单测 → `pnpm --dir web check`」推进，绝不手改生成的 [contract.ts](web/src/contract.ts)。
- 禁止反模式：不散落无注释魔法数字；不用 `Decimal` 混算行情（统一 `float` 与 `price_decimals(kind)`）；不在业务代码里用正则猜股票/ETF 类型（只读 `SecurityRef.kind`）；不静默吞异常或伪造空数据；不在 SSE 里塞 `points` 数组；不绕过 `storage.ts` 直接读写 `localStorage`；不用模式布尔网或 CSS 隐藏代替订阅裁剪；不把多条独立流或交互图表硬塞进大基类（图表保持 `charts/kernel.ts` → `SeriesPlot.tsx` → 独立绘制器三层边界）。

## GitHub 议题

- 每项新功能、发现的缺陷（包括已当场修复的）和性能优化都应有对应议题。其他需要独立跟踪的事项也应建单，例如兼容性变更、分阶段迁移、待验证的问题和暂缓的方案。
- 每次提交前，逐项核对本次改动和排查中发现的问题是否已有议题。复用已有议题，只关联本次提交涉及的议题。漏建时，已获授权就直接补建，否则在提交前提醒用户并给出建议标题。
- 查重、建单、更新、关联、关单或提交、推送、合并涉及议题的改动前，读取 [ashboard-issues](.agents/skills/ashboard-issues/SKILL.md)。保留原提案，目标改变就另建关联议题。公开记录不写本地哈希。实现进入远端默认分支后，逐项核对 GitHub 上的议题状态并按授权补关。
