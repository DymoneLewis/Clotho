# Clotho 动效与交互规范（`MOTION.zh-CN.md`）

> 结合 **Emil Kowalski 设计工程理念** 与 **Jakub Krehel `better-motion` / `better-accessibility` 规则** 制定。
> **英文原版**：[`MOTION.md`](MOTION.md)

---

## 1. 核心动效原则

1. **有目的才动，高频交互克制**：每一次动画都必须服务于空间指向、按压确认或状态变化。对于每天高频触发 50 次以上的操作（Tab 切换、键盘快捷键、日常输入），保持瞬时响应（`0ms`）或 ≤ `140ms` 的轻量颜色/透明度变化。
2. **交互态优先用可打断的 CSS Transition，而非 Keyframes**：下拉菜单、悬浮球气泡、浮层、Toast、侧栏折叠等动态控件一律使用 CSS `transition`，用户中途反悔或连续点击时能从当前帧平滑折返；`@keyframes` 仅保留给持续循环的加载指示器（`.mini-spinner`、`.agent-thinking-dots`）。
3. **只动画合成层属性**：仅对 `transform`、`opacity` 与 `clip-path` 做动画，严禁编写 `transition: all`。避免动画 `width`、`height`、`top`、`left`、`margin` 等触发回流的属性（侧栏折叠等单元素框架级过渡除外）。
4. **退出快于进入**：进入动画用于建立空间认知（`200ms–320ms`），退出动画迅速让路（`140ms–160ms`）。
5. **浮层从触发源缩放，弹窗保持居中**：Popovers 从触发锚点缩放出现（右下角悬浮球浮层 `transform-origin: bottom right`，右上角模型下拉 `top right`）；居中弹窗保持 `transform-origin: center` 并从 `scale(0.98)` 淡入（绝不从 `scale(0)` 凭空放大）。
6. **主题切换瞬时无拖影**：切换明暗模式或星星/下雪主题时，通过 1 帧全局过渡抑制（`html.theme-switching * { transition: none !important; }`）实现干脆利落的换肤，避免全页几百个节点同时渐变造成色彩拖影。

---

## 2. 标准动效令牌

| 令牌 | 数值 | 用途 |
| :--- | :--- | :--- |
| `--ease-out` | `cubic-bezier(0.23, 1, 0.32, 1)` | 进入、退出、按压反馈、浮层与弹窗 |
| `--ease-in-out` | `cubic-bezier(0.77, 0, 0.175, 1)` | 屏幕内形态位移与左侧导航栏伸缩 |
| `--ease-drawer` | `cubic-bezier(0.32, 0.72, 0, 1)` | 移动端底部 Sheet 与抽屉滑入 |
| `--dur-press` | `140ms` | 按钮与胶囊 `:active` 按压微缩（`scale(0.96)`） |
| `--dur-fast` | `150ms` | 悬停色彩变化、轻问候气泡、浮层退出 |
| `--dur-popover` | `200ms` | 下拉框、右下角日程助手浮层、`NotionPickers` |
| `--dur-modal-enter` | `300ms` | 居中弹窗进入（`scale(0.98)` + `opacity: 0 → 1`） |
| `--dur-modal-exit` | `160ms` | 居中弹窗退出（`opacity: 1 → 0`） |
| `--dur-drawer` | `360ms` | 左侧导航栏收起/展开、移动端抽屉 |

---

## 3. 组件动效配方表

| 组件 | 触发条件 | 动画属性 | 时长与曲线 | 锚点与缩放参数 |
| :--- | :--- | :--- | :--- | :--- |
| **按钮与胶囊** | `:not(:disabled):active` | `transform` | `140ms var(--ease-out)` | `scale(0.96)`（轻微物理触感，减弱动态下仍可保留） |
| **悬停高亮** | `@media (hover: hover) and (pointer: fine)` | `background-color, border-color, color` | `150ms ease-out` | 无位移，零抖动 |
| **悬浮球日程浮层** | 点击展开 / 收起 | `transform, opacity` | 展开 `200ms`，收起 `150ms var(--ease-out)` | `transform-origin: bottom right`；`scale(0.96) translateY(8px)` → `1` |
| **悬浮球轻问候气泡** | 悬停 / 聚焦 / 顺延或下班主动提醒 | `transform, opacity` | `180ms var(--ease-out)` | `translateX(8px) scale(0.96)` → `0, 1` |
| **业务弹窗（`#modal-dialog`）** | 打开 / 关闭 | `transform, opacity` | 打开 `300ms`，关闭 `160ms var(--ease-out)` | `transform-origin: center`；`scale(0.98)` → `1` |
| **Toast 提示** | 弹出 / 消失 | `transform, opacity` | `240ms var(--ease-out)` | `translateY(-8px)` → `0` |
| **Tab 与页面内容切换** | 点击导航或分段 Tab | 无（即时切换） | `0ms` | 高频操作零延迟 |
| **主题 / 氛围切换** | 切换明暗或星星/下雪 | `transition: none !important`（1 帧） | `0ms` | 避免全站色彩过渡粘连 |

---

## 4. Canvas 粒子物理引擎（`starfield.js`）治理规则

保留现有双层 Canvas 引擎（`#clotho-starfield` + `#clotho-fx-overlay`）作为 Clotho 的标志性氛围体验，同时纳入严格的无障碍与能耗规范：
1. **完整响应 `prefers-reduced-motion: reduce`**：
   - 检测到系统开启“减弱动态效果”时，自动停止 60fps `requestAnimationFrame` 循环，关闭飘落、滑落拖尾与打字跃起物理，仅渲染单帧静谧星空或冬日霜雾背景。
   - 实时监听 `matchMedia("(prefers-reduced-motion: reduce)").addEventListener("change", ...)`，系统设置变更即时生效。
2. **提供用户可见的暂停 / 静态省电开关（WCAG 2.2.2）**：
   - 在 **系统设置 → 主题与外观** 新增「动态粒子效果（动态飘落 / 静态省电）」开关，持久化至 `localStorage.clotho_bg_motion`（`"on"` | `"static"`），用户无需更改系统设置即可随时暂停背景动画。
3. **后台标签页 / 隐藏窗口自动休眠**：
   - 监听 `document.visibilitychange`，页面不可见时立即取消 `requestAnimationFrame`，降低 MacBook 与 iPhone 后台耗电。
4. **层级严格隔离**：
   - `#clotho-fx-overlay` 固定在 `--z-fx-overlay: 120` 且保持 `pointer-events: none`，严格位于选择器（`140`）、弹窗（`200`）、确认框（`250`）与 Toast（`300`）之下，防止雪花或星粒遮挡活动弹窗。

---

## 5. 减弱动态效果（Reduced Motion）回退契约

```css
@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after {
    scroll-behavior: auto !important;
  }
  .modal-dialog,
  .agent-sched-popover,
  .agent-sched-hover-bubble,
  .agent-icebreaker-card,
  .agent-sched-orb-btn,
  .toast {
    animation: none !important;
    transform: none !important;
    transition: opacity 150ms ease-out !important;
  }
  .agent-thinking-dots i {
    animation: none !important;
    opacity: 0.7;
  }
}
```
*（注：`.mini-spinner` 加载旋转与轻微按压反馈仍保持可见，确保加载与点击确认不丢失语义反馈。）*
