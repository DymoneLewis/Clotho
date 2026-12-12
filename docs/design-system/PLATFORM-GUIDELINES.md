# Clotho Platform Implementation Guidelines (`PLATFORM-GUIDELINES.md`)

> One shared Core Design System (`DESIGN-TOKENS.json`), three tailored platform tracks respecting native conventions and approved **iOS Hybrid Shell Path 1**.

---

## Track A: Web / PWA (`frontend/`)

### Architecture & Constraints
- Zero frontend frameworks, zero build tools. Vanilla HTML5 / CSS3 / ES6+ SPA.
- Single CSS token source at the top of `frontend/css/styles.css` mapped 1:1 from `docs/design-system/DESIGN-TOKENS.json`.
- Always bump `?v=` query strings in `frontend/index.html` and `CACHE_NAME` in `frontend/sw.js` on static asset changes.

### Mandatory Web Implementation Rules
1. **Viewport & Reflow**:
   - Remove `maximum-scale=1.0, user-scalable=no` from `frontend/index.html:5`; keep `width=device-width, initial-scale=1.0, viewport-fit=cover`.
   - Enforce `font-size: 1rem` (`16px`) on all inputs/textareas/RTE under `@media (max-width: 860px)` to prevent iOS Safari focus zoom.
   - Replace `100vh` with `100dvh` (with `100vh` fallback) on full-height workspace containers; replace `width: 100vw` with `width: 100%`.
   - Add `html { scroll-padding-block-start: 80px; }` so focused controls and anchor jumps never hide under the fixed 64px topbar.
2. **Accessibility & Keyboard**:
   - Global `:focus-visible` ring (`2px solid var(--focus-ring-solid)`, `outline-offset: 2px`) across all buttons, links, tabs, chips, and inputs.
   - Modal focus management in `openModal` / `closeModal`: `role="dialog" aria-modal="true"`, `inert` on `#app-shell`, Escape close, focus trap/restore.
   - Live region on `#toast-container` (`role="status" aria-live="polite"`) and `role="alert"` on error toasts.
   - Native `<button>` for `.agent-sess-item` selection (sibling to delete button, never nested `<button>` inside clickable `<div>`).
   - Add a visually-hidden-until-focused `"跳到主内容"` skip link at top of `#app-shell`.
3. **Touch & Mobile Responsiveness (`320px–430px`)**:
   - Gate pointer hover styles behind `@media (hover: hover) and (pointer: fine)`.
   - Add `overscroll-behavior: contain` to all scrollable dialogs, drawers, side rails, and popovers.
   - On narrow viewports (`≤ 480px`), compact the topbar cleanly (icon-only or condensed labels where needed, keeping `传统/对话` switch and `AI 队列` crisp and unclipped at `320px` width).
   - Respect `env(safe-area-inset-top)` and `env(safe-area-inset-bottom)` on mobile topbar, bottom tabbar, and floating Schedule Assistant Orb.

---

## Track B: macOS Desktop (`desktop/ClothoMac/`)

### Architecture & Role
- AppKit shell (`main.swift`) hosting the Web SPA inside `WKWebView`.
- **Reuses Track A** for all interior application UI; AppKit independently elevates the native macOS desktop experience.

### Native macOS Guidelines
1. **Window Chrome & Liquid Glass Integration**:
   - Enable `.fullSizeContentView` style mask with `window.titlebarAppearsTransparent = true` and `window.titleVisibility = .hidden` so Clotho's floating Liquid Glass backdrop flows seamlessly behind traffic lights (matching macOS Sequoia/Sonoma native apps), while sending a CSS class (`html.is-macos-desktop`) or inset token (`--mac-titlebar-inset: 28px`) so the top-left traffic lights never collide with the sidebar header or collapsed nav orb.
   - Keep `window.minSize = NSSize(width: 860, height: 620)` and frame autosave (`ClothoMainWindow`).
2. **Splash & Connection Error Screen Alignment (`loadSplashHTML`)**:
   - Pull exact colors from `DESIGN-TOKENS.json` for all 4 matrices (`Stars Light/Dark`, `Snow Light/Dark`).
   - Replace failing white-on-blue (`#007aff` / `#0a84ff`) primary buttons with Clotho's monochrome primary button (`#1d1d1f` / `#f5f5f7` / `#1c2c42` / `#e6f0ff`) matching AA ≥ `13:1`.
   - Use Clotho's SVG brand mark and updated slogan (`把想法，织进每一天的日程。`).
3. **Menu Bar & Brand Copy Consistency**:
   - Replace legacy `"Clotho 个人 SOP 工作区"` tooltip (`main.swift:599`) and About panel copy (`main.swift:713`) with `"Clotho — 把想法，织进每一天的日程。"`.
   - Add quick menu bar items for **切换传统/对话模式** (optional via JS bridge) and ensure all menu shortcuts follow macOS HIG (`⌘R`, `⇧⌘R`, `⌘+`/`⌘-`/`⌘0`, `⌘W` hide to menu bar, `⌘Q` quit).
4. **Native Feedback & Notifications**:
   - Replace blocking `NSAlert.runModal()` in `copyLANURL` with non-blocking feedback (or native `UNUserNotificationCenter` toast / brief menu status update) so copying a URL never hijacks focus.
   - Add `localNotification` handling in `clothoDesktop` `WKScriptMessageHandler` using `UNUserNotificationCenter` (matching iOS `clothoNative` bridge parity).
5. **Theme Synchronization**:
   - Continue syncing `mode` + `resolved` + `bgEffect` from `theme-boot.js` & `app.js` to `clothoDesktop` so `window.appearance` and `window.backgroundColor` update instantly on launch with zero flash.

---

## Track C: iOS Hybrid Shell (`mobile/ios/ClothoIOS/` — Approved Path 1)

### Architecture & Role
- SwiftUI native shell (`RootView`, `ServerSetupView`, `ClothoWebView`) hosting the responsive Web SPA in `WKWebView` + native Bonjour discovery + `UNUserNotificationCenter` 7-day offline local reminders + haptics.
- **Business views** benefit automatically from Track A's mobile modernization; Track C focuses on making the native SwiftUI shell and WebView seam completely indistinguishable from a first-class iOS 18 app.

### Native iOS Guidelines
1. **Bi-Directional Theme Sync (`clothoNative` Bridge)**:
   - Extend `theme-boot.js` & `app.js` to post `{ action: "theme", mode, resolved, bgEffect }` to `window.webkit.messageHandlers.clothoNative` (in addition to `clothoDesktop`).
   - In `ClothoWebView.swift` & `RootView.swift`: persist `themeMode` & `bgEffect` in `UserDefaults`, apply `.preferredColorScheme(...)` on `RootView`, and update `webView.backgroundColor` & `scrollView.backgroundColor` to the exact `DESIGN-TOKENS.json` `--bg` hex (`#ffffff` / `#191919` / `#f6faff` / `#151a24`) so pull-to-refresh and overscroll rubber-banding match the active theme seamlessly!
2. **Shared Design Token Helper (`ClothoTheme.swift`)**:
   - Introduce a lightweight SwiftUI theme struct (`ClothoTheme.swift`) mirroring `DESIGN-TOKENS.json`'s 4 theme matrices (canvas, surface, monochrome primary fill, AA text/border colors, concentric radii) for `RootView` offline overlay and `ServerSetupView`.
3. **Native SwiftUI Polish (`ServerSetupView.swift` & `RootView.swift`)**:
   - Use SwiftUI semantic Dynamic Type fonts exclusively (`.headline`, `.subheadline`, `.body`, `.caption`, `.footnote`) — never fixed `.system(size:)` for text.
   - Use `@Environment(\.dismiss)` for clean sheet dismissal and `.presentationDetents([.large])` + `.presentationDragIndicator(.visible)` + `.presentationCornerRadius(24)` on iOS 16.4+.
   - Replace hardcoded `.blue` / `.orange` accents in `RootView` offline overlay and `ServerSetupView` primary CTA with Clotho's monochrome primary style (`ClothoTheme.primaryFill` / `primaryInk`) while retaining semantic `.green` (connected checkmark) and `.red` (error).
   - Provide descriptive `.accessibilityLabel` / `.accessibilityHint` on server rows, connection status indicators, and offline retry actions.
   - Update `UIAlertController` confirm titles/buttons (`ClothoWebView.swift:180–191`) to concise verb-first copy consistent with `better-writing`.
4. **Safe Area & Gesture Hygiene**:
   - Keep `allowsBackForwardNavigationGestures = true` and `UIRefreshControl`, ensure top/bottom safe areas coordinate cleanly with Web `viewport-fit=cover` and `.mobile-tabbar` so no button ever hides behind the Dynamic Island or Home Indicator.
