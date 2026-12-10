# Clotho 移动端架构与跨平台规划（iOS 现网版 + Android 扩展蓝图）

Clotho 移动端采用 **「统一后端 + 响应式 Web 核心 + 原生系统能力壳」** 架构，确保所有新功能（OKR 拆解、计划拟定、状态感知动态重排、执行看板、周期复盘、Notion 联动）在 **Web / Mac 桌面端 / iPhone / 未来 Android** 四端零延迟同步。

---

## 一、iOS 原生 App（已交付：`mobile/ios/ClothoIOS.xcodeproj`）

### 目录结构
- `mobile/ios/ClothoIOS/ClothoIOSApp.swift` — App 生命周期与前后台自动同步本地日程提醒
- `mobile/ios/ClothoIOS/Models/ServerStore.swift` — 多服务器配置持久化（Mac 局域网 / 云端域名）、健康检查与快速切换
- `mobile/ios/ClothoIOS/Services/BonjourDiscovery.swift` — 基于 Bonjour (`_clotho._tcp`) 自动发现同 Wi-Fi 下的 Mac Clotho 服务
- `mobile/ios/ClothoIOS/Services/NotificationManager.swift` — 拉取 `/api/mobile/upcoming-reminders` 并注册 iPhone 原生 `UNUserNotificationCenter` 本地通知
- `mobile/ios/ClothoIOS/Views/ClothoWebView.swift` — `WKWebView` 深度封装（下拉刷新、原生弹窗、外链跳 Safari、触感反馈、`ClothoNativeBridge` 双向通信）
- `mobile/ios/ClothoIOS/Views/ServerSetupView.swift` — 局域网自动发现 + 手动输入 + 历史服务器切换 + 一键同步 iPhone 提醒
- `mobile/ios/ClothoIOS/Views/RootView.swift` — 全屏容器与断线重试/切换服务器覆盖层

### 真机安装到 iPhone（3 步）
1. 用数据线将 iPhone 连到 Mac（若首次打开 Xcode，先在终端执行一次 `sudo xcodebuild -runFirstLaunch` 或直接打开 Xcode 完成首次组件安装）。
2. 双击打开 `mobile/ios/ClothoIOS.xcodeproj`：
   - 选中左侧 `ClothoIOS` 工程 → `Signing & Capabilities` → `Team` 选择你的 Apple ID（免费个人 Apple ID 即可真机运行）；
   - 如提示 Bundle Identifier 已被占用，将 `com.clotho.ios` 改为如 `com.你的名字.clotho.ios`。
3. 顶部设备栏选择你的 iPhone，点击 **▶ Run** 即可安装到手机桌面（首次打开需在 iPhone `设置 → 通用 → VPN 与设备管理` 信任开发者证书）。

---

## 二、统一跨端原生桥接协议（iOS & Android 共用）

前端 `frontend/js/api.js` 已内置 `window.ClothoNativeBridge`，iOS 与未来 Android 只需实现同一套消息契约即可零改动复用全部前端能力：

| 方向 | 通道 | `action` | 参数与行为 |
|---|---|---|---|
| JS → Native | iOS: `window.webkit.messageHandlers.clothoNative.postMessage(obj)`<br>Android: `window.ClothoAndroidBridge.postMessage(jsonStr)` | `authToken` | `{ token: string }` — 登录/登出后同步 JWT 给原生层用于拉取提醒 |
| JS → Native | 同上 | `syncReminders` | 增删改日程、重排采纳或批量设提醒后，立即触发原生层同步本地系统通知 |
| JS → Native | 同上 | `haptic` | `{ style: "light" \| "medium" \| "success" }` — 触发原生震动触感反馈 |
| JS → Native | 同上 | `openServerSettings` | 点击顶栏服务器图标时弹出原生服务器切换与提醒同步面板 |

### 后端移动端专用接口
- `GET /api/health` — 返回 `{ ok, app, version, bonjour_service: "_clotho._tcp" }`，用于连接探测与服务识别。
- `GET /api/mobile/upcoming-reminders?days=7` — 返回未来 N 天内未完成且已设定 `remind_at` 的日程清单、时区与服务器时间，供原生端注册离线也能准点触发的系统本地提醒。
- **局域网 mDNS 广播**：Mac 运行后端时自动广播 `_clotho._tcp`（通过 `dns-sd`），iOS 使用 `NetServiceBrowser`，Android 使用 `NsdManager` 即可零配置发现同一 Wi-Fi 下的 Mac。

---

## 三、Android 端预留实现蓝图（`mobile/android/`）

后续扩展 Android App 时，只需在 `mobile/android/` 创建 Kotlin + Jetpack Compose 工程并映射以下 4 个对等模块（约 400 行 Kotlin，无需改动任何后端或前端代码）：

| 能力模块 | iOS 现有实现 | Android 对等实现 |
|---|---|---|
| 服务器持久化 | `ServerStore.swift` (`UserDefaults`) | `ServerStore.kt` (`DataStore` / `SharedPreferences`) |
| 局域网自动发现 | `BonjourDiscovery.swift` (`NetServiceBrowser` `_clotho._tcp`) | `NsdDiscovery.kt` (`android.net.nsd.NsdManager` `_clotho._tcp.`) |
| 原生本地定时提醒 | `NotificationManager.swift` (`UNUserNotificationCenter`) | `ReminderSyncWorker.kt` (`WorkManager` + `AlarmManager.setExactAndAllowWhileIdle` + `NotificationChannel`) |
| WebView 与桥接 | `ClothoWebView.swift` (`WKWebView` + `clothoNative`) | `ClothoWebView.kt` (`WebView` + `@JavascriptInterface` 注入 `ClothoAndroidBridge` + `SwipeRefreshLayout`) |
