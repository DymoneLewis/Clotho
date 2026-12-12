# Clotho 组件规范与状态契约（`COMPONENTS.zh-CN.md`）

> 所有组件必须消费 [`DESIGN-TOKENS.json`](DESIGN-TOKENS.json) 中的语义令牌。严禁出现散落硬编码色值、缺少替代环的裸 `outline: none` 以及未做触控隔离的 `:hover`。
> **英文原版**：[`COMPONENTS.md`](COMPONENTS.md)

---

## 1. 通用交互与无障碍契约

Web / PWA、macOS 与 iOS 全部可交互组件必须满足以下 5 条底线：
1. **原生语义优先**：触发操作一律使用 `<button type="button">`，页面跳转使用 `<a href>`，严禁使用 `<div onclick>` 假冒按钮；严禁在可点击容器内嵌套 `<button>`。
2. **清晰可见的键盘焦点环**：统一采用 `:focus-visible`（而非裸 `:focus`），设置 `outline: 2px solid var(--focus-ring-solid); outline-offset: 2px;`（对比度 ≥ `3.0:1`），同时兼容系统高对比度（forced-colors）模式。
3. **触控安全的 Hover 隔离**：所有仅限鼠标悬停的样式必须包裹在 `@media (hover: hover) and (pointer: fine)` 中，彻底根除 iPhone / iPad 点击后悬停态粘滞不消的问题。
4. **最小点击热区**：桌面端常规控件高度 ≥ `28px`（推荐 `34px–40px`）；移动端及触控控件（底部 Tabbar、图标按钮、胶囊、关闭按钮）热区 ≥ `44×44px`（视觉尺寸更小时通过内边距或伪元素无重叠扩展热区）。
5. **矢量图标纪律**：统一采用 `stroke="currentColor"` 的 SVG（`1.5px–1.8px` 描边、`flex-shrink: 0`）；文字旁的装饰图标加 `aria-hidden="true"`；纯图标按钮必须带动词开头的 `aria-label`（如 `"关闭弹窗"`、`"删除对话"`）。

---

## 2. 核心组件规范矩阵

### 2.1 按钮体系（`.btn`、`.btn-primary`、`.btn-danger`、`.btn-ghost`、`.ghost-icon-btn`）

| 变体 | 背景表面 | 边框 | 文案颜色 | 悬停态（仅指针设备） | 按压态 | 禁用态 |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **常规按钮（`.btn`）** | `var(--surface-subtle)` | `1px solid var(--border-strong)` | `var(--text)` | `border-color: var(--text-strong); color: var(--text-strong)` | `scale(0.96)`（`140ms`） | `opacity: 0.45; cursor: not-allowed`（禁用态不缩放） |
| **主操作按钮（`.btn-primary`）** | `var(--btn-primary-bg)` | `1px solid var(--btn-primary-bg)` | `var(--btn-primary-text)` | `background: var(--btn-primary-hover)` | `scale(0.96)` | `opacity: 0.45` |
| **危险/废弃按钮（`.btn-danger`）** | `var(--pill-red-bg)` | `1px solid var(--pill-red-border)` | `var(--pill-red-text)` | `border-color: var(--danger)` | `scale(0.96)` | `opacity: 0.45` |
| **纯图标按钮（`.ghost-icon-btn`）** | `transparent` | `1px solid transparent` | `var(--text-muted)` | `border-color: var(--text-strong); color: var(--text-strong)` | `scale(0.96)` | `opacity: 0.4` |

- **单主操作纪律**：同一视图或弹窗底部操作组中，仅最核心的前进动作使用 `.btn-primary`。

### 2.2 分段切换与双模式开关（`.apple-segmented`、`.topbar-mode-switch`）
- **结构**：全圆角胶囊底座（`--radius-full`，`padding: 3px`）+ 原生 `<button>` 子项（配合 `role="group"` 或 `role="tablist"` 与 `aria-pressed` / `aria-selected`）。
- **激活项**：高对比单色胶囊填充（`background: var(--text-strong); color: var(--bg)`）。
- **未激活项**：`color: var(--text-muted)`；仅在指针设备悬停时高亮边框与文字。
- **高频切换零延迟**：Tab 内容区立即切换（`0ms`），避免高频切换带来拖沓感。

### 2.3 表单输入控件（`.input`、`.select`、`.textarea`、`.rte-editor`、`.agent-chat-textarea`）
- **明确边界**：`border: 1px solid var(--border-control)`（已验证相对 `--surface` ≥ `3.0:1`）。
- **聚焦态**：`border-color: var(--focus-ring-solid); box-shadow: 0 0 0 3px var(--focus-ring)`。
- **标签绑定**：所有字段必须配对可见 `<label for>`（或如底部对话框等上下文自明场景配显式 `aria-label`）；`placeholder` 仅用于给出现实示例，绝不替代必填说明。
- **移动端防缩放**：在 `max-width: 860px` 下，所有文本输入与富文本编辑器字号统一升至 `1rem`（16px）。
- **Agent 底部输入盒（`.agent-composer-box`）**：默认 1 行高度（`rows="1"`，无单位 `line-height: 1.5`），随输入平滑增高至 `9.75rem`，底部右侧对齐发送按钮；方案采纳后立即切换为只读锁定横幅 `.agent-archived-banner`。

### 2.4 液态玻璃表面与卡片（`.glass-panel`、`.card`、`.okr-card`、`.agent-draft-card`）
- **液态玻璃材质**：`background: var(--glass-bg); backdrop-filter: var(--glass-blur); border: 1px solid var(--glass-border); box-shadow: var(--glass-shadow); border-radius: var(--radius-lg)`。
- **三档推进方案连接式卡片 Tab（`.draft-mode-tabs` + `.draft-mode-card-body`）**：激活 Tab 与下方卡片面板使用统一 `1px` 边框和 `10px` SVG 内凹圆角（`.draft-tab-fillet`）无缝融合。
- **内嵌子卡片**：采用 `--surface` / `--surface-subtle` 与 `--radius-sm` / `--radius-md`，遵循同心圆角比例。

### 2.5 弹窗、确认框与浮层（`#modal-overlay`、`#clotho-confirm-overlay`、`.agent-sched-popover`、`NotionPickers`）
- **浮层无障碍契约**：
  - 弹窗容器标记 `role="dialog"`、`aria-modal="true"` 及 `aria-labelledby`。
  - 打开时给背景 `#app-shell` 设置 `inert`，记录触发元素 `document.activeElement`，并将焦点自动移入弹窗。
  - 按 `Escape` 或点击右上角固定关闭图标（`#m-close`，`aria-label="关闭弹窗"`）时关闭弹窗、移除 `inert` 并将焦点归还至原触发按钮。
  - 所有可滚动浮层（`.modal-dialog`、`.agent-sched-popover-body`、`.agent-chat-scroll`、`.agent-sessions-rail`）均配置 `overscroll-behavior: contain`，杜绝滚动穿透。
- **破坏性操作确认**：所有废弃与彻底清理操作一律使用系统内弹窗 `showConfirmDialog`，按钮文案采用动词+对象（如 `"确认废弃"`、`"永久删除"`），禁用浏览器原生 `window.confirm()`。

### 2.6 Toast 全局反馈（`#toast-container`）
- 页面启动时即以空容器挂载，声明 `role="status" aria-live="polite" aria-atomic="true"`。
- 错误类 Toast 声明 `role="alert"`，停留时间更长或支持手动关闭，并给出明确的下一步恢复动作。
- 进出动画使用可打断的 CSS `transition`（`transform`、`opacity`），多条叠加时平滑衔接不跳闪。

### 2.7 对话引导模式（Agent）专属组件
- **会话历史侧栏（`.agent-sessions-rail`）**：每条记录容器 `.agent-sess-item` 内部由主选择 `<button type="button" class="agent-sess-select-btn">`（可键盘聚焦）与同级删除 `<button type="button" class="agent-sess-del-btn" aria-label="删除对话">` 并列组成，绝不嵌套按钮。
- **现实负载体检卡片（`.agent-workload-card`）**：语义边框 + 状态徽章（`节奏健康` / `负载偏紧` / `明显过载`）配文字与图标双重提示，指标采用 `tabular-nums`。
- **开放性选择题卡片（`.agent-questions-wrap`）**：每个选项为原生 `<button>`，展示文案 + `pace_hint` 节奏提示 + `AI 推荐` 徽章，支持自定义 `<input>` 补充，以及底部主操作 `选好了，继续` 和低负担出口 `拿不准，按你推荐的继续`。
- **日程页右下角悬浮球（`.agent-sched-fab-wrap`）**：`54×54px` 液态玻璃圆球按钮（`aria-expanded`、`aria-controls="agent-sched-popover"`）、不阻挡点击的口语化轻问候气泡（`pointer-events: none`），以及从右下角展开的触发源浮层（`transform-origin: bottom right`）。

### 2.8 原生壳组件（macOS & iOS · 已确认方案 1）
- **macOS 启动页与断线恢复页（`main.swift`）**：完全对齐 `DESIGN-TOKENS.json` 的四套主题底色、AA 对比度文本与单色高对比主按钮，淘汰低对比白字蓝底按钮。
- **iOS `ServerSetupView` 与 `RootView` 离线覆盖层**：全程使用 SwiftUI 语义 Dynamic Type 字阶（`.headline`、`.subheadline`、`.body`、`.caption`、`.footnote`）、`@Environment(\.dismiss)`、Sheet 抓手与圆角、触感反馈，以及与 Web 统一的单色主操作风格。
