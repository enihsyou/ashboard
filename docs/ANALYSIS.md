# 从个股图表发起 AI 分析

一位分析师对应一个 Webhook。模型、提示词、分析方法和工具都由外部任务管理。看板发出任务编号，保存当时的行情和交回的报告。同一实例上的设备共享分析师和历史，浏览器只记住上次选择的分析师和预测周期。

## 先在本机试一次

在仓库根目录构建页面，启动带有本地分析师的试用实例。

```sh
pnpm --dir web build
uv run --locked python scripts/analysis_trial.py
```

打开 <http://127.0.0.1:8018/>，点股票名称 → AI 分析 → 开始分析。试用实例读取真实收盘行情，通过本机 HTTP 往返核对成交最多的价位。它不调用模型，也不预测走势。报告单独保存在 `.cache/analysis-trial`。关闭页面后再打开这只股票，可以从历史查看结果。在终端按 Ctrl+C 停止试用实例。

另有纯前端演示 `/?demo=analysis`，固定使用中国联通历史行情，刷新会重置。

## 接入外部分析师

1. **先确定网络路径。** 看板后端需要能访问 Webhook，执行任务的机器也要能访问看板。两台机器在同一内网时可以直接互访。T3 Connect 转发 Webhook 不会自动建立回程。跨网传输请用 HTTPS。
2. **启用服务。** 给正常启动的看板设置 `ASHBOARD_ANALYSIS_ADMIN`（随机管理密钥）和 `ASHBOARD_ANALYSIS_ORIGINS`（允许发送请求的来源，如 `https://hooks.example.org,http://127.0.0.1:9000`）。按协议、主机和端口精确匹配，不填路径，不跟随重定向。未配置时关闭外部分析。只允许可信用户访问看板，能访问页面的人均可发起或取消分析、查看共享报告，管理密钥只保护分析师配置。
3. **创建分析师。** 在 T3 Code 中新建 Webhook 触发的任务。提示词里用 `{{body.taskId}}` 引用任务编号，重复请求键也用它。回到「看板设置 → AI 分析服务」，输入管理密钥、分析师名称和 Webhook 地址。将只显示一次的分析师密钥保存到执行环境的 `ASHBOARD_ANALYST_KEY`，另设 `ASHBOARD_URL` 为执行端可访问的看板地址。地址与密钥不写进提示词或看板配置导出文件。
4. **配置取数和交报告工具。** 将 [analyst.py](../scripts/analyst.py) 放到执行端，只依赖 Python 标准库。让任务调用下列命令，工作目录设为脚本所在目录。用独立任务环境隔离不同分析师的密钥。

```sh
python3 analyst.py claim "$TASK_ID"
python3 analyst.py report "$TASK_ID" < report.json
```

`TASK_ID` 取自本次 Webhook 的 `taskId`。每个任务使用单独的报告文件，或直接通过标准输入提交。脚本只向标准输出写入快照或提交状态。

可在 T3 任务里写入下面这段说明，再按需要补充自己的分析方法。

> 从 Webhook 数据 {{body.taskId}} 中读取任务编号，只接受一个 32 位小写十六进制编号。用 analyst.py claim 获取快照，核对 task_id，仅用截至 as_of 的证据研判未来 horizon 个交易日。引用价格时注意日 K 的单位为元，分价和报告价带用整数分，成交量为手。按下面的 JSON 结构生成报告，用 analyst.py report 从标准输入提交给同一任务，看到 completed 后结束。不得把环境变量、Webhook 地址或鉴权头写入报告。

## 一次分析经过哪里

```mermaid
sequenceDiagram
    participant B as 浏览器
    participant A as ashboard
    participant W as 外部分析师
    B->>A: 创建任务（股票、截止日、分析师、预测周期）
    A-->>B: 202 + 任务编号
    A->>A: 核对交易日和成交量，保存快照
    A->>W: POST Webhook（含 taskId）
    W-->>A: 2xx 已接收
    W->>A: POST claim（分析师密钥）
    A-->>W: 冻结行情 + 限定本任务的回传凭据
    W->>A: PUT report（回传凭据）
    A->>A: 校验并保存报告
    B->>A: 打开个股分析或刷新任务状态
    A-->>B: 报告和对应快照
```

页面可见且有未结束的任务时，每 3 秒向看板查询一次状态。Webhook 接收后显示「等待分析师领取」，取数后显示「已领取，等待报告」。分析师无需发心跳，领取也不代表模型此刻还在运行。关页不取消任务，取消只会阻止继续领取和交回报告。任务从创建起 30 分钟后超时，未交回的结果不再接收。

## 行情快照

看板以最近已收盘的上证指数交易日为日历，取连续 20 个市场交易日，逐日对齐个股不复权日 K 和已校验的分价成交。若截止日已变化，或有停牌、缺日、成交量不匹配等情况，任务失败且不触发 Webhook。预测周期可选未来 1、5、10 个交易日，不改变取数窗口。

每个交易日保留日期、开高低收（元）、成交量（手）和按价格（分）汇总的手数。分价只保留日合计，无法据此还原日内成交时间或持仓成本。`recent_share` 为全股近 5 日占全期成交量的比例。`evidence` 按价格（分）给出全期手数、近 5 日手数和集中倍数，集中倍数等于该价位的近 5 日占比除以 `recent_share`。

快照落盘后才会发送 Webhook，回看时两张图都使用当时的快照。缓存更新或后续交易日不会改写报告。默认目录为 `~/.local/share/ashboard/analysis`，可用 `ASHBOARD_ANALYSIS_DIR` 覆盖。Docker 使用 `/data/ashboard-analysis`，请持久化 `/data`。目录含 Webhook 和分析师密钥，只向服务账号开放。移除分析师会撤销凭据，已保存的记录继续保留。当前不自动清理，需删除单份记录时，停服后删除 `tasks` 内该任务编号对应的 `.json` 和 `.json.gz` 两个文件。

## HTTP 协议 v1

看板向 Webhook 发送以下 JSON，请求头 `Idempotency-Key` 等于 `taskId`。接收端应尽快返回 2xx，随后异步处理。仅信任预先配置的看板地址。

```json
{
  "version": 1,
  "taskId": "0123456789abcdef0123456789abcdef",
  "symbol": "sh600050",
  "asOf": "2026-12-25",
  "horizon": 5
}
```

- `POST /api/analysis/tasks/{task_id}/claim` 使用 `Authorization: Bearer <分析师密钥>`。响应体为冻结快照，响应头 `X-Report-Token` 仅用于本任务回传。在有效期内、任务结束前重复领取会返回同一份快照与回传凭据。
- `PUT /api/analysis/tasks/{task_id}/report` 使用 `Authorization: Bearer <回传凭据>`，正文为 JSON。任务、标的、截止日和预测周期由看板绑定。必须提供标题、摘要、价带列表和失效条件。最多 12 个价带，ID 在报告内唯一，类型可选「支撑」「压力」「观察」。单价的上下界相同，均为正整数分。
- 提交相同报告可以重试。不同内容覆盖、取消或超时后回传会收到 HTTP 409，凭据错误为 403，报告结构错误为 422。外部执行端崩溃且没有回传时，看板只能等到超时。

```json
{
  "title": "观察近期成交集中的价位",
  "summary": "4.21 元这一档近 20 日的成交中，74.8% 集中在最近 5 日。",
  "levels": [
    {"id": "watch-1", "kind": "观察", "low": 421, "high": 421, "why": "近期成交集中倍数约为 4.02 倍。"}
  ],
  "invalid": "若收盘跌破 4.17 元，重新评估反弹判断。"
}
```
