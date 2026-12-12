# Clotho 三端平台实现指南（`PLATFORM-GUIDELINES.zh-CN.md`）

> 一套共享核心设计系统（`DESIGN-TOKENS.json`），三条独立实施轨道，严格尊重各平台原生交互习惯与已确认的 **iOS 混合壳方案 1**。
> **英文原版**：[`PLATFORM-GUIDELINES.md`](PLATFORM-GUIDELINES.md)

---

## Track A：Web / PWA（`frontend/`）

### 架构约束
- 保持零前端框架、零构建工具（原生 HTML5 / CSS3 / ES6+ SPA）。
- `frontend/css/styles.css` 顶部 `:root` 与主题块与 `docs/design-system/DESIGN-TOKENS.json` 一一对应。
- 每次改动静态资源同步递增 `frontend/index.html` 的 `?v=` 版本号与 `frontend/sw.js` 的 `CACHE_NAME`。

### Web 端强制实施细则
1. **视口缩放与响应式回流**：
   - 从 `frontend/index.html:5` 移除 `maximum-scale=1.0, user-scalable=no`，保留 `width=device-width, initial-scale=1.0, viewport-fit=cover`。
   - 在 `@media (max-width: 860px)` 下将所有输入控件与富文本编辑器设为 `font-size: 1rem`（16px），防止 iOS 聚焦自动缩放。
   - 全屏容器的 `100vh` 替换为 `100dvh`（保留 `100vh` 兜底）；`width: 100vw` 替换为 `width: 100%`。
   - 添加 `html { scroll-padding-block-start: 80px; }`，避免聚焦元素或锚点滚到固定 64px 顶导下方被遮挡。
2. **键盘与读屏无障碍**：
   - 全局配置 `:focus-visible` 高对比焦点环（`2px solid var(--focus-ring-solid); outline-offset: 2px`），清理无替代环的裸 `outline: none`。
   - 在 `openModal` / `closeModal` 中补齐 `role="dialog" aria-modal="true"`、背景 `#app-shell` 的 `inert`、Escape 关闭以及打开入焦/关闭还原焦点。
   - 为 `#toast-container` 添加 `role="status" aria-live="polite"`，错误类提示使用 `role="alert"`。
   - 将 Agent 侧栏 `.agent-sess-item` 改造为可键盘聚焦的原生 `<button>` + 同级删除按钮。
   - 在 `#app-shell` 顶部新增键盘聚焦可见的「跳到主内容」快捷链接。
3. **移动端触控与窄屏适配（`320px–430px`）**：
   - 指针悬停规则统一包裹 `@media (hover: hover) and (pointer: fine)`。
   - 所有可滚动弹窗、浮层与侧栏统一加 `overscroll-behavior: contain`。
   - 针对 `≤ 480px` 窄屏精简顶导控件间距与标签（保证 `320px` 宽下「传统/对话」开关与「AI 队列」不裁切、不重叠）。
   - 顶部导航、底部 Tabbar 与右下角悬浮球全面尊重 `env(safe-area-inset-top)` 与 `env(safe-area-inset-bottom)`。

---

## Track B：macOS 桌面端（`desktop/ClothoMac/`）

### 架构定位
- 原生 Swift + AppKit 桌面壳（`main.swift`），内部由 `WKWebView` 完整承载 Web SPA。
- **业务页面自动复用 Track A 的现代化成果**；AppKit 层专注打磨桌面窗口质感、菜单栏、生命周期与原生通知体验。

### macOS 原生打磨清单
1. **无边框透明标题栏与液态玻璃融合**：
   - 主窗口启用 `.fullSizeContentView` + `window.titlebarAppearsTransparent = true` + `window.titleVisibility = .hidden`，消除厚重实体标题栏，让 Clotho 的液态玻璃画布自然延展到红黄绿交通灯背后；同时向前端注入 `html.is-macos-desktop` 类（提供 `--mac-titlebar-inset: 28px` 安全留白），确保左上角交通灯与侧边栏顶部或收起悬浮球零重叠。
   - 保持 `window.minSize = NSSize(width: 860, height: 620)` 与窗口位置自动记忆（`ClothoMainWindow`）。
2. **启动加载页与断线恢复页令牌对齐（`loadSplashHTML`）**：
   - 严格同步 `DESIGN-TOKENS.json` 四套主题底色与 AA 文字对比度。
   - 将低对比白字蓝底（`#007aff` / `#0a84ff`）主按钮替换为 Clotho 单色高对比主按钮（`#1d1d1f` / `#f5f5f7` / `#1c2c42` / `#e6f0ff`，对比度 ≥ `13:1`）。
   - 接入统一品牌视觉与新 Slogan（`把想法，织进每一天的日程。`）。
3. **菜单栏文案与快捷体验统一**：
   - 将顶部状态栏 tooltip（`main.swift:599`）与「关于 Clotho」面板（`main.swift:713`）中的历史 `"SOP"` 文案统一更新为 `Clotho — 把想法，织进每一天的日程。`。
   - 保留完整 macOS HIG 快捷键（`⌘R`、`⇧⌘R`、`⌘+`/`⌘-`/`⌘0`、`⌘W` 最小化保活至菜单栏、`⌘Q` 彻底退出）。
4. **非阻塞反馈与原生桌面通知桥接**：
   - 将「复制访问地址」时的阻塞式 `NSAlert.runModal()` 替换为非阻塞菜单状态提示或系统通知，不再打断工作流。
   - 在 `clothoDesktop` 消息桥接中补齐 `localNotification` 支持（调用 `UNUserNotificationCenter`），与 iOS 端能力对齐。
5. **明暗与雪地主题零闪烁同步**：
   - 保持 `theme-boot.js` 与 `app.js` 向 `clothoDesktop` 同步 `mode`、`resolved`、`bgEffect`，启动瞬间窗口背景色即与用户主题完全一致。

---

## Track C：iOS 混合壳（`mobile/ios/ClothoIOS/` · 已确认方案 1）

### 架构定位
- SwiftUI 原生壳（`RootView`、`ServerSetupView`、`ClothoWebView`）承载响应式 Web SPA，并集成 Bonjour 局域网自动发现、`UNUserNotificationCenter` 未来 7 天离线系统提醒与原生触感反馈。
- **核心业务界面自动享受 Track A 移动端升级**；Track C 专注让原生 SwiftUI 壳层与 WebView 接缝达到与原生 iOS 18 应用无异的顺滑质感。

### iOS 原生打磨清单
1. **双向主题与背景色同步（扩展 `clothoNative` 桥接）**：
   - 扩展 `theme-boot.js` 与 `app.js`，同步向 `window.webkit.messageHandlers.clothoNative` 发送 `{ action: "theme", mode, resolved, bgEffect }`。
   - 在 `ClothoWebView.swift` 与 `RootView.swift` 中持久化 `themeMode` 与 `bgEffect`，联动 `.preferredColorScheme(...)` 及 `webView.backgroundColor` / `scrollView.backgroundColor` 为 `DESIGN-TOKENS.json` 对应画布色（`#ffffff` / `#191919` / `#f6faff` / `#151a24`），彻底解决下拉刷新与橡皮筋回弹时的白边/黑边色差。
2. **新增共享令牌映射文件（`ClothoTheme.swift`）**：
   - 创建轻量化 SwiftUI 主题文件 `ClothoTheme.swift`，1:1 映射 `DESIGN-TOKENS.json` 四套主题的画布色、表面色、单色主按钮色与同心圆角，供 `RootView` 断线页与 `ServerSetupView` 统一调用。
3. **SwiftUI 原生页面体验升级（`ServerSetupView.swift` & `RootView.swift`）**：
   - 全程使用 SwiftUI 语义 Dynamic Type 字阶（`.headline`、`.subheadline`、`.body`、`.caption`、`.footnote`），支持系统大字号无障碍缩放，不使用写死的 `.system(size:)` 正文字号。
   - 采用 `@Environment(\.dismiss)` 关闭 Sheet，并配置 `.presentationDetents([.large])`、`.presentationDragIndicator(.visible)` 与柔和圆角（iOS 16.4+）。
   - 将 `RootView` 断线页与 `ServerSetupView` 主操作按钮统一为 Clotho 单色高对比风格，仅保留语义 `.green`（已连接）与 `.red`（错误提示）。
   - 为服务器列表行、连接状态图标与断线重试按钮补齐清晰的 `.accessibilityLabel` 与 `.accessibilityHint`（VoiceOver 友好）。
   - 优化 `ClothoWebView.swift:180–191` 原生 `UIAlertController` 标题与动词优先按钮文案。
4. **安全区与手势和谐**：
   - 保留 `allowsBackForwardNavigationGestures = true` 与 `UIRefreshControl` 原生下拉刷新，确保顶部灵动岛/刘海、底部 Home Indicator 与 Web `.mobile-tabbar` 及右下角悬浮球完美错位不遮挡。
