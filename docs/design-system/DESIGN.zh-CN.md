# Clotho 核心设计系统规范（`DESIGN.zh-CN.md`）

> **品牌 Slogan**：把想法，织进每一天的日程。（*Weave your ideas into every day.*）
> **系统版本**：`2.0.0`（跨平台现代化基线）
> **覆盖范围**：Web / PWA（核心 SPA）、macOS（`Clotho.app` AppKit + `WKWebView`）、iOS（`ClothoIOS` SwiftUI 混合壳 + `WKWebView`）
> **英文原版**：[`DESIGN.md`](DESIGN.md)

---

## 1. 设计理念

Clotho 是一个沉静、有触感、低思考负担的个人规划与日程工作区。其视觉语言融合了 **Apple Human Interface Guidelines（macOS Sequoia / iOS 18）**、**克制单色 Liquid Glass 液态玻璃材质** 与 **氛围感 Canvas 粒子物理引擎**（浅金星空主题 & 冬日落雪主题）。

### 核心设计原则
1. **安静画布，清晰层级**：中性表面承载界面 95% 的信息；彩色仅用于语义状态（P0 紧急/危险、完成成功、预警/负载偏紧、信息链接）与克制的品牌点缀（单色高对比主操作 + 浅金星光）。
2. **每屏仅一个主操作**：主 CTA 使用高对比单色实心填充（`--btn-primary-bg` / `--btn-primary-text`），同级次要按钮统一保持描边或幽灵态，避免同一区域出现多个实心按钮互相抢焦。
3. **先用留白分组，再用线条分隔**：遵循 `4px / 8px` 间距节律（组间距离 ≥ 组内距离的 2 倍），只有在留白不足以表达层级时才引入细线或嵌套边框。
4. **可读性优先的液态玻璃**：半透明磨砂（`--glass-alpha`，默认 `0.58`）绝不能牺牲可读性。全站所有语义文字令牌均经数学验证满足 **WCAG 2.2 AA（≥ 4.5:1）**，表单边框与焦点环满足 **≥ 3.0:1**，且覆盖全部四套主题矩阵。
5. **双模式，同一套视觉语法**：**传统工作台模式** 与 **对话引导模式（Agent）** 共享同一套色彩、字阶、圆角与层次令牌，仅在信息架构与交互流程上区分。
6. **零装饰性 Emoji**：所有结构图标在 Web 端严格使用矢量 SVG（`currentColor`、`1.5px–1.8px` 统一描边），在 macOS / iOS 原生壳中使用 **SF Symbols**。

---

## 2. 四套主题矩阵

Clotho 支持 **2 种明暗外观（`light`、`dark` 及跟随 `system`）× 2 种氛围特效（`stars` 星星、`snow` 下雪）**，共同构成 [`DESIGN-TOKENS.json`](DESIGN-TOKENS.json) 中的四套一等主题矩阵：

| 主题矩阵 | CSS 属性选择器 | 画布底色（`--bg`） | 主按钮底色（`--btn-primary-bg`） | 视觉气质 |
| :--- | :--- | :--- | :--- | :--- |
| **星星 · 浅色** | `:root`（`data-theme="light"`） | `#ffffff` | `#1d1d1f` | 纯净画廊白 + 浅金星芒（`#c9a452`） |
| **星星 · 深色** | `[data-theme="dark"]` | `#191919` | `#f5f5f7` | 深邃炭黑夜空 + 暖金星尘（`#e2c574`） |
| **下雪 · 浅色** | `[data-bg-effect="snow"]` | `#f6faff` | `#1c2c42` | 冬日霜白 + 冰蓝浅灰表面（`#ecf3fc`） |
| **下雪 · 深色** | `[data-theme="dark"][data-bg-effect="snow"]` | `#151a24` | `#e6f0ff` | 午夜霜蓝 + 冰白磨砂液态玻璃 |

### 对比度合规硬指标（WCAG 2.2 AA）
- **主/次/辅助文字（`--text-strong`、`--text`、`--text-muted`、`--text-faint`）**：在四套主题下相对 `--bg`、`--surface`、`--surface-subtle` 均 ≥ `4.5:1`。
- **可点击链接与焦点环（`--accent-link`、`--focus-ring-solid`）**：链接文本 ≥ `4.5:1`，焦点指示环 ≥ `3.0:1`。
- **表单控件边界（`--border-control`）**：相对 `--surface` ≥ `3.0:1`（将装饰分割线 `--border` 与无障碍输入控件边界 `--border-control` 解耦）。
- **状态胶囊（`--pill-*`）**：文字与浅底对比度均 ≥ `4.5:1`，且任何状态必须同时配有文案或图标，严禁仅靠颜色表达含义。

---

## 3. 字体排版系统

Clotho 坚持使用**操作系统原生字体栈**（零外链字体阻塞，保障 macOS / iOS 上最锐利的中英文混排渲染）：
- **无衬线 UI 字体**：`-apple-system, BlinkMacSystemFont, "SF Pro Display", "SF Pro Text", "PingFang SC", "Hiragino Sans GB", "Helvetica Neue", sans-serif`
- **等宽字体**：`ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace`

### 语义字阶（以 `rem` 定义，`1rem = 16px` 浏览器默认字号）

| 令牌 | 字号 | 字重 | 无单位行高 | 字距 | 适用场景 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `--text-2xl` | `1.5rem`（24px） | `700` | `1.25` | `-0.02em` | 页面主标题 `<h1>` |
| `--text-xl` | `1.25rem`（20px） | `700` | `1.3` | `-0.015em` | Agent 欢迎页标题、弹窗标题 |
| `--text-lg` | `1.0625rem`（17px） | `650` | `1.35` | `-0.01em` | 模块小标题、OKR / 草案卡片标题 |
| `--text-md` | `0.9375rem`（15px） | `600` | `1.45` | `-0.005em` | 二级标题、日程标题、顶部焦点条标题 |
| `--text-base` | `0.875rem`（14px） | `400` | `1.55` | `0` | 默认正文、对话消息正文、桌面端输入框 |
| `--text-sm` | `0.8125rem`（13px） | `500` | `1.45` | `0` | 辅助说明、常规按钮、次级元信息 |
| `--text-xs` | `0.75rem`（12px） | `500` | `1.4` | `0.01em` | 标签胶囊、徽章、时间戳（**全站最小可读字号底线**） |

### 排版刚性规则
1. **禁止低于 12px 的正文与控件文案**：全面淘汰旧版 `10px–11.5px` 微小文字（仅极紧凑序号角标例外），统一收敛至 `--text-xs`（`0.75rem`）。
2. **仅使用无单位行高**：严禁以 `px` 或 `rem` 写死 `line-height`，防止用户放大字号时行距塌陷。
3. **iOS 移动端输入框 16px 防缩放规则**：在 `≤ 860px` 视口下，所有 `<input>`、`<select>`、`<textarea>`、`.agent-chat-textarea` 与 `.rte-editor` 强制使用 `font-size: 1rem`（16px），移除 `user-scalable=no` 后依然不会触发 iOS 聚焦放大页面。
4. **等宽数字（Tabular Numbers）**：所有计数器、完成率百分比、时间段（`09:30–11:00`）、时长、看板指标与日期列统一应用 `font-variant-numeric: tabular-nums`。
5. **可读行宽限制**：长文本区域（周期复盘正文、Agent 对话流、食用指南卡片）严格控制阅读宽度（`max-width: 72ch` / `820px` 对话容器）。

---

## 4. 间距、圆角、层次与 Z-Index 体系

### 间距节律（`4px` 基准）
`--space-1`（`4px`）· `--space-2`（`8px`）· `--space-3`（`12px`）· `--space-4`（`16px`）· `--space-5`（`20px`）· `--space-6`（`24px`）· `--space-8`（`32px`）· `--space-10`（`40px`）

### 同心圆角体系
- `--radius-xs: 6px` — 行内标签、小徽章、行内代码
- `--radius-sm: 10px` — 输入框、按钮、列表子项、快捷胶囊
- `--radius-md: 14px` — 内嵌卡片、提示条、底部输入盒、草案审阅卡
- `--radius-lg: 18px` — 液态玻璃主容器、浮层、弹窗
- `--radius-xl: 22px` — 悬浮左侧导航栏、核心工作台主面板
- `--radius-full: 9999px` — 胶囊开关、圆形悬浮球
- **同心圆角规则**：当内层元素均匀内嵌在有内边距的父容器内（`padding ≤ 24px`），满足 `外圆角 ≈ 内圆角 + 内边距`（例如 `10px` 子项嵌套在 `8px` 内边距容器中 → 外容器取 `18px`）。

### 视觉高度与 Liquid Glass 分层
1. **第 0 层（画布层）**：`--bg` 与 `#clotho-starfield` 背景粒子画布（`z-index: 0`）。
2. **第 1 层（实体表面）**：卡片内的 `--surface` / `--surface-subtle`（`border: 1px solid var(--border)`）。
3. **第 2 层（液态玻璃容器）**：`--glass-bg` + `backdrop-filter: saturate(145%) blur(var(--glass-blur-px))` + `--glass-shadow` + `1px solid var(--glass-border)`。
4. **第 3 层（悬浮框架层）**：滚动渐显 35% 磨砂顶导背景、悬浮左导、右下角日程助手悬浮球（`--glass-shadow-float`）。
5. **第 4 层（浮层与弹窗层）**：下拉菜单、时间选择器、弹窗、二次确认框、Toast 提示，配合遮罩与 `overscroll-behavior: contain` 隔离滚动。

### 标准 Z-Index 层级栈

| 令牌 | 数值 | 承载层级 |
| :--- | :--- | :--- |
| `--z-canvas-bg` | `0` | `#clotho-starfield` 背景星空/落雪画布 |
| `--z-sticky` | `25` | 吸顶草案/复盘列表、底部吸顶收起按钮 |
| `--z-topbar-backdrop` | `75` | 随滚动显隐的顶导磨砂背景条 |
| `--z-chrome` | `85` | 左侧导航栏、移动端底部 Tabbar、顶导模块 |
| `--z-fab` | `95` | 右下角日程助手悬浮球与展开浮层 |
| `--z-fx-overlay` | `120` | `#clotho-fx-overlay` 前景堆叠滑落粒子层（`pointer-events: none`，严格低于选择器与弹窗） |
| `--z-popover` | `140` | 模型切换下拉、日期/时间选择器 `NotionPickers` |
| `--z-modal` | `200` | `#modal-overlay` 主业务弹窗 |
| `--z-confirm` | `250` | `#clotho-confirm-overlay` 废弃/破坏性二次确认弹窗 |
| `--z-toast` | `300` | `#toast-container` 全局状态通知层 |

---

## 5. 配套设计系统文档索引

- 机器可读设计令牌总表：[`DESIGN-TOKENS.json`](DESIGN-TOKENS.json)
- 跨端组件状态与无障碍契约：[`COMPONENTS.zh-CN.md`](COMPONENTS.zh-CN.md)（英文版 [`COMPONENTS.md`](COMPONENTS.md)）
- 动效曲线、时长与 Canvas 粒子规则：[`MOTION.zh-CN.md`](MOTION.zh-CN.md)（英文版 [`MOTION.md`](MOTION.md)）
- Web / macOS / iOS 三端实施指南：[`PLATFORM-GUIDELINES.zh-CN.md`](PLATFORM-GUIDELINES.zh-CN.md)（英文版 [`PLATFORM-GUIDELINES.md`](PLATFORM-GUIDELINES.md)）
- Phase 1 跨平台审计基线报告：[`AUDIT-REPORT.zh-CN.md`](AUDIT-REPORT.zh-CN.md)
