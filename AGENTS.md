# ashboard

[启动](README.md) · [架构、契约与工程约定](docs/ARCHITECTURE.md) · [报警行为](docs/ALERTS.md)

- 长文案和文档编辑：当前模型是 Astra 或 Gemini 时自己写，其他模型一律交给 Gemini Hydrogen 系列，提交信息除外。代码优先用与主模型同级的模型。
- 只有当轮明确要求才部署或刷新 README 预览图。截图用真实行情。保留自托管 Dockerfile，默认不发布预构建镜像。
- 单实例、无数据库。优先复用已有订阅和缓存，避免无人观看时持续轮询。可以移除旧功能，同时清理调用方、接口、测试和文档。
- 行情数字格式以[可执行样例](web/tests/presentation.test.mjs)为准。界面精简、动效克制，桌面和超宽电视都要易读。沿用镜像 CDN 的 MiSans，`ss01` 只用于可能带小数的区域。新异动亮一次后保留浅蓝底。轮播时已有图表跟随卡片，迟到的图表单独淡入。
- README 只留最短启动路径，细节进指南。更新日志用自然句子，不加粗标签。
- 有阶段性成果时自主提交，仍按逻辑分批且每次可独立回滚。提交前运行相关测试，未安装钩子时用 `pnpm --dir web check:backend` 验证 Python 改动。优化提交写清做法、效果及已有的同条件实测数据。

## 工程约定与红线

- 职责归位：后端常量、市场时段与标的精度分别集中在 [constants.py](backend/ashboard/constants.py)、[calendar.py](backend/ashboard/calendar.py) 和 [instruments.py](backend/ashboard/instruments.py)，调度、增量状态与按日归档分别由 [scheduler.py](backend/ashboard/scheduler.py)、[incremental.py](backend/ashboard/incremental.py) 和 [history.py](backend/ashboard/history.py) 承担；前端行情同步走 [market-sync.ts](web/src/market-sync.ts)，视图能力走 [dashboard-view.ts](web/src/dashboard-view.ts)，标的与规则走 [target-catalog.ts](web/src/target-catalog.ts)、[alert-book.ts](web/src/alert-book.ts) 和 [subscription-plan.ts](web/src/subscription-plan.ts)，本地存储走 [storage.ts](web/src/storage.ts)，搜索选择走 [SecurityPicker.tsx](web/src/SecurityPicker.tsx)，令牌与减动效开关走 [theme.css](web/src/styles/theme.css)。完整模块地图与已决设计见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md#工程约定与已决设计)。
- 开发顺序：改后端模型或接口时，按「`models.py` / `api/` → `pnpm --dir web contract`（新接口同步补 [diagnostic-labels.js](web/src/diagnostic-labels.js)）→ 前端调用方 → 单测 → `pnpm --dir web check`」推进，绝不手改生成的 [contract.ts](web/src/contract.ts)。
- 禁止反模式：不散落无注释魔法数字；不用 `Decimal` 混算行情（统一 `float` 与 `price_decimals(kind)`）；不在业务代码里用正则猜股票/ETF 类型（只读 `SecurityRef.kind`）；不静默吞异常或伪造空数据；不在 SSE 里塞 `points` 数组；不绕过 `storage.ts` 直接读写 `localStorage`；不用模式布尔网或 CSS 隐藏代替订阅裁剪；不把多条独立流或交互图表硬塞进大基类（图表保持 `charts/kernel.ts` → `SeriesPlot.tsx` → 独立绘制器三层边界）。

## GitHub Issue 管理规范

- 定位：除本地 `docs/` 之外的动态决策与跟踪库，用于记录讨论中的功能设想、开发进度同步、外部或实测回报的问题，以及暂缓但留有重提条件的方案；定型的长期架构与契约仍沉淀回本地文档。
- 身份与尾部署名：人类监督下由本地 Agent 执行的操作使用个人 `gh` 身份，末尾附 `<sub>Assisted-by: <模型> (<工具>)</sub>`；无人值守的自动化、定时或事件驱动操作使用 GitHub App Bot 身份，末尾附 `<sub>Created-by: <模型> (<工具>)</sub>`。后续换其他模型更新同一顶楼时，在原署名行末尾按逗号去重追加，先到先得、顺序不变。
- 模板、标题与原生能力：建单参照 `.github/ISSUE_TEMPLATE/task.md`，按需取舍小节，保持自然克制、不留空标题。标签直接使用 GitHub 默认标签组，状态流转走 GitHub 原生 Issue Status 及原生关闭原因；组件范围在 Issue 标题和 Commit 标题中自然体现。涉及 UI/图表改动时附对比预览图或真实截图，涉及跨模块流程或状态机时优先用 Mermaid 表达；长篇实测报告、方案计划或交互式 HTML 原型按需挂为 Issue Artifacts，关键评论可置顶。
- 关联引用与排版：议题间关系优先使用 GitHub 原生 Relationships（父子拆解用 Sub-issues、前置依赖用 Blocked by、平等相关用 Relates to），避免在两边正文互写 `#N` 制造重复引用噪音；行文确需提及或集中列举议题时再用 `#N`（跨仓 `owner/repo#N`）或无序列表（`- #N`），普通序号和轮次用自然表述（如「第 1 次」「实测 01」）。提交与 PR 直接闭环议题时用 `Fixes #N` / `Closes #N`，阶段性推进用 `Refs #N` / `Part of #N`。提及代码时在段落或顶楼写明基准提交（7 位短 SHA）即可，具体函数、符号、变量、表达式、配置项和命令统一用行内等宽代码，仅重名或不易定位时附链接；确需展示代码片段时，将带行号范围的 GitHub permalink 单独成行以自动渲染为代码预览块。
- 进度同步与顶楼 SSOT：过程推进、实测观察与交接记录写在评论区，格式保持自由，说清改动、现象和下一步即可；达成阶段性结论、决定暂缓（注明重提条件）或进入终结态时，同步更新 Issue 顶楼汇总并附上关联提交或 PR。
- 隐私与脱敏：本仓库 Issue 公开可见且长期可检索，顶楼、评论、Artifacts、截图与代码片段写入前都按此对待并逐项自查。不写入账号、密码、令牌、API key、Cookie、Webhook 地址与私钥；真实姓名、邮箱、手机号、住址与证件；公网 IP、内网地址端口、私有域名、设备名及本机绝对路径里的用户名；持仓、成交与资金等个人财务信息，以及任何他人的个人信息。日志、配置、命令输出和截图贴出前先替换成占位符（如 `<TOKEN>`、`<HOST>`、`user@example.com`），截图裁掉或遮住通知渠道、账户与自选列表等无关区域，并留意粘贴内容里夹带的敏感值。排查离不开敏感值时只留在本地，Issue 里写明获取方式即可；发现已写入敏感内容或凭证泄露，先告知用户并撤销轮换，不在评论里复述原值。截图沿用真实行情数字，但不带个人账户与持仓。
