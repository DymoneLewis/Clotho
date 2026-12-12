# Clotho 跨平台 UI/UX 现代化 — Phase 1 审计报告（中文版）

> **状态**：Phase 1 只读审计基线（零代码改动）
> **方法论**：遵循 Jakub Krehel 的 `better-interface` 编排规范，逐一核查 `better-accessibility`、`better-layout`、`better-writing`、`better-typography`、`better-colors`、`better-ui` 与 `better-motion` 七大领域。
> **已确认路线**：iOS 采用 **方案 1（保留 `ClothoWebView` 混合壳 + 全面现代化 Web 移动端与 3 个 iOS 原生 SwiftUI 壳页面）**。

---

## 1. 审计范围与覆盖情况

- **审查范围**：
  1. **Web / PWA**：`frontend/index.html`、`frontend/css/styles.css`（7,949 行）、`frontend/js/app.js`（13,161 行）、`frontend/js/pickers.js`、`frontend/js/starfield.js`、`frontend/js/theme-boot.js`、`frontend/manifest.json`。
  2. **macOS 桌面端**：`desktop/ClothoMac/main.swift`（817 行）— AppKit 桌面壳、`WKWebView`、内嵌启动/报错页与菜单栏。
  3. **iOS 移动端**：`mobile/ios/ClothoIOS/` 全部源码（`ClothoIOSApp.swift`、`RootView.swift`、`ServerSetupView.swift`、`ClothoWebView.swift`、`ServerStore.swift`、`NotificationManager.swift`、`BonjourDiscovery.swift`）。
- **发现的既有项目文档**：`README.md`、`docs/PROJECT_GUIDE.md`、`mobile/ARCHITECTURE.md`（审计时项目中尚无独立设计系统文档，已在 Phase 2 补齐）。
- **未实时验证边界**：Phase 1 聚焦源码盘点与数学对比度核算；实时浏览器 320px/200% 缩放渲染、VoiceOver 实测与真机截图留待 Phase 3–4 实机验证。

### 七大领域审查覆盖表

| 领域 | 检查证据 | 结论 |
| :--- | :--- | :--- |
| **无障碍（Accessibility）** | `index.html`、`styles.css`（`:focus-visible`、`outline: none`、`prefers-reduced-motion`）、`app.js`（弹窗/确认框/会话列表/Toast）、`starfield.js`、`ServerSetupView.swift` | 5 项发现（含 5 项 `HIGH` 触发项） |
| **布局（Layout）** | `styles.css`（`100vh`/`100vw`、`scroll-padding`、弹性与网格轨道、安全区、移动端断点）、`RootView.swift`、`main.swift` | 2 项发现（1 `MEDIUM`、1 `LOW`） |
| **文案（Writing）** | `main.swift`（菜单栏提示、关于面板、弹窗）、`ServerSetupView.swift`、`ClothoWebView.swift`、`app.js` | 1 项发现（`MEDIUM`） |
| **排版（Typography）** | `styles.css`（`px` 与 `rem`、移动端输入字号、低于 12px 标签、行高单位、`tabular-nums`）、`ServerSetupView.swift` | 2 项发现（1 `HIGH` 移动端防缩放、1 `MEDIUM`） |
| **色彩（Colors）** | `styles.css:6–219`（四套主题矩阵）、Python 精确计算的 WCAG 2.2 对比度、47 处硬编码 hex、`main.swift` 启动页配色、`ClothoWebView.swift` | 2 项发现（1 `HIGH` 对比度触发项、1 `MEDIUM`） |
| **界面打磨（UI Polish）** | `styles.css`（`@media (hover: hover)` 隔离、`overscroll-behavior`、圆角、图标描边）、`main.swift` 窗口标题栏 | 2 项发现（2 `MEDIUM`） |
| **动效（Motion）** | `styles.css`（`html.theme-transitioning *`、`transition: all`、`will-change`）、`starfield.js` 动画循环 | 1 项发现（`MEDIUM`；减弱动态归属无障碍项） |

---

## 2. 现有三端页面、组件与令牌盘点

### 2.1 三端现有界面清单
- **Web / PWA（同步运行于 macOS & iOS WebView）**：登录/注册门户、日程安排（传统模式 + 对话模式时间轴/焦点条/悬浮球）、计划拟定（传统三档草案 + 对话工作台）、目标制定（传统分层 OKR/标签 + 对话工作台）、执行看板、周期复盘（图表/纯文本 + 30 秒速览）、废弃箱、系统设置（8 个 Tab）及多类业务弹窗。
- **macOS 原生（AppKit）**：主窗口（`NSWindow` + `WKWebView`）、内嵌启动与断线恢复页、顶部主菜单（应用/编辑/视图/窗口）、菜单栏状态图标（`NSStatusItem`）及原生 `NSAlert`。
- **iOS 原生（SwiftUI 混合壳）**：`RootView`（全屏 `ClothoWebView` + 断线重试覆盖层）、`ServerSetupView`（云端快捷连接、Bonjour 局域网发现、手动输入、历史服务器、7 日原生通知同步状态）与 `ClothoWebView`（`clothoNative` 桥接 + 下拉刷新 + `UIAlertController`）。

### 2.2 主要跨平台视觉不一致问题
1. **主操作视觉割裂**：Web 端主按钮采用克制的单色高对比填充（`#1d1d1f` / `#f5f5f7`），而 macOS 启动页与 iOS 原生页仍使用鲜艳系统蓝（`#007aff` / `.blue`）与橙色（`.orange`）。
2. **macOS 原生壳残留旧品牌文案**：状态栏提示（`main.swift:599`）与关于面板（`main.swift:713`）仍写着「个人 SOP 工作区」，未对齐新 Slogan。
3. **iOS WebView 未同步主题与雪地背景色**：`theme-boot.js` 与 `app.js` 仅向 `clothoDesktop` 同步主题，未发给 `clothoNative`，导致 iOS 下拉刷新或回弹时背景色与当前主题（尤其下雪主题）不匹配。
4. **硬编码色值散落**：`styles.css` 第 220 行之后存在 47 处硬编码 hex，在切换星星/下雪主题时容易色偏。
5. **macOS 标题栏偏厚重**：主窗口使用默认不透明标题栏，位于悬浮液态玻璃顶导上方，缺乏现代 macOS Sequoia 一体化质感。

---

## 3. 汇总审计发现表（按严重程度与影响面排序，共 15 项）

| 严重度 | 领域 | 代码位置 | 现状（Before） | 改进方案（After） | 影响与违反原则（Why） |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **HIGH** | Accessibility | `frontend/index.html:5` | `viewport` 含 `maximum-scale=1.0, user-scalable=no` | 移除这两项，保留 `width=device-width, initial-scale=1.0, viewport-fit=cover`（配合 16px 移动端输入框） | **阻断项（WCAG 1.4.4）**：禁用双指缩放，导致视力障碍用户无法在手机端放大阅读。 |
| **HIGH** | Accessibility | `styles.css` & `starfield.js:1367–1545` | CSS 中零 `prefers-reduced-motion` 规则；Canvas 60fps 粒子循环无条件运行且无暂停开关 | 增加全局 `@media (prefers-reduced-motion: reduce)` 回退；`starfield.js` 响应减弱动态进入静态模式，并在设置中增加动态/静态切换开关 | **阻断项（WCAG 2.3.3 & 2.2.2）**：忽略系统减弱动态偏好，持续运动粒子缺少用户暂停控制。 |
| **HIGH** | Accessibility | `styles.css:879,1411,2345,6693,7600` | 8 处 `outline: none`，全文件仅 2 处 `:focus-visible`，且 `--focus-ring` 对比度仅 ~1.3:1 | 清理多余 `outline: none`，统一定义 ≥ `3:1` 的高对比全局 `:focus-visible` 焦点环 | **阻断项（WCAG 2.4.7 & 1.4.11）**：键盘用户在导航、Tab、胶囊和输入框中丢失焦点位置指示。 |
| **HIGH** | Accessibility | `app.js:666–699`、`index.html:250–255` | 弹窗缺少 `role="dialog"`、`aria-modal="true"`、`inert` 背景锁定与焦点恢复；Toast 无 `aria-live` | 弹窗补齐标准 ARIA 语义、焦点锁定/还原及背景 `inert`；Toast 容器添加 `role="status" aria-live="polite"`，错误提示用 `role="alert"` | **阻断项（WCAG 2.4.3 & 4.1.3）**：弹窗打开时键盘焦点会漏到背景页，读屏器无法播报操作结果与报错。 |
| **HIGH** | Accessibility | `app.js:5297`、`pickers.js` | `.agent-sess-item` 用 `<div onclick>` 且内部嵌套删除 `<button>`；自定义选择器缺键盘导航 | 改为「主选择 `<button>` + 同级删除 `<button>`」无嵌套语义；补齐 `NotionPickers` 键盘操作 | **阻断项（WCAG 2.1.1）**：Agent 对话历史项无法通过键盘 Tab/Enter 访问。 |
| **HIGH** | Colors | `styles.css:21–26,107–111,174–207`、`main.swift:417` | 实测多组低于 AA：浅色 `--text-faint` **2.24:1**、浅色 `--text-muted` **3.87:1**、浅色 `--blue` **4.02:1**、深色 `--text-faint` **3.15:1**、表单 `--border` **1.23:1**、macOS 启动主按钮 **3.65:1** | 启用 `DESIGN-TOKENS.json` 中经数学校验的新色阶，全部正文/标签 ≥ `4.5:1`，表单边框 `--border-control` 与焦点环 ≥ `3.0:1`，macOS 启动页改用单色主按钮 | **阻断项（WCAG 1.4.3 & 1.4.11）**：全站四套主题下辅助文字和输入边框均未达最低可读对比度。 |
| **HIGH** | Typography | `styles.css:1590–1610,7604` | 输入框与聊天框字号为 `13.5px–14px`，缺少移动端 `16px` 覆盖 | 移除 `user-scalable=no` 的同时，在 `@media (max-width: 860px)` 下将所有输入控件设为 `font-size: 1rem`（16px） | **阻断项（iOS 防缩放）**：不升至 16px 会导致 iPhone 上每次点输入框页面自动放大错位。 |
| **MEDIUM** | UI Polish | `styles.css`（94 处 `:hover` 仅 2 处隔离） | 92 处 `:hover` 在触控设备上粘滞生效；弹窗/浮层滚动容器缺少 `overscroll-behavior: contain` | 指针悬停规则统一迁入 `@media (hover: hover) and (pointer: fine)`；全部滚动浮层添加 `overscroll-behavior: contain` | 解决 iPhone 点击后悬停高亮粘住不退、弹窗滑到底带动背后页面滚动的问题。 |
| **MEDIUM** | Layout | `styles.css:266,267,515,6884,7019` | 10 处 `100vh`（仅 1 处 `100dvh`）、`width: 100vw`、且全站零 `scroll-padding-block-start` | 全屏容器改用 `100dvh`，`100vw` 改为 `100%`，`html` 增加 `scroll-padding-block-start: 80px` | 防止手机 Safari 地址栏遮挡底部输入栏，防止聚焦元素滚入固定顶导下方（WCAG 2.4.11）。 |
| **MEDIUM** | Typography | `styles.css`（289 处 `px`、4 处 `px` 行高） | 全部字号写死 `px`（0 `rem`），4 处 `line-height` 用 `px`，15+ 处标签低于 12px | 引入 `rem` 语义字阶令牌（最低 `0.75rem` / 12px），全部行高改为无单位数值 | 遵循用户系统字号偏好，避免放大字体时行高塌陷与小字模糊。 |
| **MEDIUM** | Colors | `styles.css:221+`、`main.swift:409`、`ClothoWebView.swift:36` | 47 处硬编码 hex；macOS 启动页未同步令牌；iOS `ClothoWebView` 未接收主题消息 | 清理散落 hex 改用语义令牌，同步 macOS 启动页与 iOS `clothoNative` 主题桥接 | 消除跨端割裂感与 iOS 下拉/回弹时的背景色差。 |
| **MEDIUM** | Motion | `styles.css:226–231,3540,4983,5245,5540,5667` | 切换主题时全局强制 `transition` 造成拖影；5 处使用 `transition: all` | 主题切换改用 1 帧 `transition: none !important`；5 处 `transition: all` 替换为精确属性；统一按压 `scale(0.96)` | 提升响应干脆度与合成层性能（`better-motion` & Emil Kowalski 规范）。 |
| **MEDIUM** | Writing | `main.swift:599,713`、`ClothoWebView.swift:181,187` | macOS 菜单栏与关于面板仍含旧「个人 SOP」文案；原生确认弹窗文案偏泛（`"请确认"`/`"确定"`） | 更新 macOS 品牌文案为新 Slogan，原生弹窗统一为动词优先的清晰表述 | 统一三端品牌口径并提高确认弹窗可读性。 |
| **MEDIUM** | UI Polish | `main.swift:363–397` | macOS 窗口为传统不透明标题栏；复制地址弹窗阻塞交互；缺原生桌面通知桥接 | 升级为透明融合标题栏（`fullSizeContentView`）、非阻塞复制反馈并补齐 `UNUserNotificationCenter` 桥接 | 让 `Clotho.app` 呈现原生 macOS Sequoia 液态玻璃质感。 |
| **LOW** | Layout | `RootView.swift:27`、`index.html:171–213` | 顶导 6 个控件在 `320px–375px` 极窄屏较拥挤 | 窄屏断点精简次要顶导文案/间距，并结合 iOS 模拟器实测安全区留白 | 保障小屏 iPhone 与分屏窗口不拥挤、不裁切。 |

---

## 4. 基线结论与实施顺序

- **Phase 1 审计结论**：**`Block`（基线存在 7 项 `HIGH` 阻断项，须在 Phase 3 优先清零）**。
- **已确认的 Phase 3 实施顺序**：
  1. 采集 Web 桌面端与移动端 **Before 现状截图**；
  2. **Track A（Web/PWA）**：落地 `DESIGN-TOKENS.json`，清零全部 7 项 `HIGH` 与其余 `MEDIUM`/`LOW` 项；
  3. **Track B（macOS）**：透明融合标题栏、启动页对齐、新 Slogan、非阻塞反馈与通知桥接，重新打包 `Clotho.app`；
  4. **Track C（iOS 混合壳 · 方案 1）**：新增 `ClothoTheme.swift`，打通 `clothoNative` 主题与背景色同步，优化 `RootView` 与 `ServerSetupView`；
  5. **Phase 4 回归评审**：执行 `better-interface` 复检、采集 **After 对比截图**、全量 `.venv/bin/pytest -q` 验证并提交 Git Commit。
