---
name: ashboard-dialogs
description: 在 ashboard 新增、重构或排查看板弹窗、帮助跳转、嵌套对话框、Esc 取消和焦点恢复时使用。仅修改弹窗内的业务数据或文案时无需使用。
---

# ashboard 弹窗管理

先写清一条交互路径，尤其是「关闭后回到哪里，哪些内容要保留」。同一个组件可以有不同归属，例如报警历史从帮助打开时占用看板弹窗，从报警设置打开时保留父窗。

## 按返回路径放置状态

| 关闭后回到哪里 | 做法 | 参照 |
| --- | --- | --- |
| 看板 | 在 [DashboardDialog](../../../web/src/dashboard-dialog.ts) 中声明互斥目标，只有需要参数的分支携带参数。打开新目标会替换旧目标。 | 帮助 → 报警设置 → 看板 |
| 刚才的编辑页 | 父组件持有局部状态，保持父窗挂载。用一个联合类型表达互斥子页，关闭时只清掉当前子页。 | [报警设置](../../../web/src/alerts/AlertDialog.tsx) → 批量管理 → 原标的 |
| 锚点、菜单或图表 | 让持有触发元素和交互状态的组件管理。保留定位、失焦和模态模式的专有逻辑。 | 复盘日期、看盘辅助、[证券图表](../../../web/src/securities/SecurityChart.tsx) |

## 接入看板弹窗

- 只负责触发的组件用 `const openDialog = useOpenDialog()`。例如自选行调用 `openDialog(alertSettings(security.symbol))`。同一目标的默认参数只在创建目标的函数里定义一次。
- 在已有数据和生命周期的组件里用 `useDashboardDialogs()` 读取 `dialog`，按 `dialog?.kind` 渲染并传 `onClose={closeCurrent}`。例如 [WatchPip](../../../web/src/pip/WatchPip.tsx) 已持有布局和视频会话，切换弹窗不应重建视频。保留 [app.tsx](../../../web/src/app.tsx) 中已有的节能暂停边界。
- 异步事件只关闭自己负责的窗口。例如设备推送配置时调用 `closeIfActive('config')`，即使当时正在编辑报警也能正常接收配置。
- [帮助项](../../../web/src/HelpDialog.tsx) 直接声明目的地，如 `target={{ kind: 'history' }}`、`target={alertSettings()}` 或卡片 ID。需要操作局部菜单和锚点时才传函数。

## 关闭与焦点

复用 [SettingsDialog](../../../web/src/ui/SettingsDialog.tsx)。省略空的 `controls`。从即将隐藏的菜单打开弹窗前，先聚焦仍会留在页面上的触发按钮，保证原生弹窗关闭时有地方恢复焦点。

子组件要关闭所在窗口时，从 [dialog-close.ts](../../../web/src/ui/dialog-close.ts) 取 `useDialogClose()`。它读取 React 树中最近的弹窗，即使通过 Portal 渲染也适用。跨窗跳转按「同步调用原生 `close()` 解除模态限制 → 通知 React → 打开目标或移动焦点」执行。不要让每个入口查找 DOM 祖先或转传同一个关闭回调。

只处理当前 `dialog` 自身的取消事件。文件选择器取消和子窗取消都不能关闭父窗。需要优先收起提示时，在 `onCancel` 内调用 `event.preventDefault()`，其余情况交给外壳关闭，避免重复回调。

## 按改动验证

运行 `pnpm --dir web check:web`。状态切换用 [dashboard-dialog.test.mjs](../../../web/tests/dashboard-dialog.test.mjs) 覆盖，原生关闭顺序和取消分支见 [dialog-close.test.mjs](../../../web/tests/dialog-close.test.mjs)。

涉及浏览器交互时，按受影响的路径检查，并区分自动测试与实际操作结果。

- 帮助跳到卡片或菜单后，键盘能继续操作目标。从看盘辅助打开画中画布局，关闭后焦点回到看板设置按钮。跳到另一弹窗后，关闭回看板，再次打开可用。
- 报警设置选中标的后进入子窗，Esc 只退一层，原选择仍在。有提示时第一次 Esc 先收提示。
- 取消文件选择仍停留在配置管理。`?` 打开和关闭快捷键帮助，输入时不抢键。
