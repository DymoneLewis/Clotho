# Clotho — 把想法，织进每一天的日程。（Weave your ideas into every day.）

一款专为个人效率打造的跨平台 AI 目标与日程编织工作区，支持 **传统工作台模式** 与 **低认知负担对话（Agent）模式** 一键切换，完整覆盖：
1. **Mac + iPhone 双端互通**（响应式 PWA：Mac 可直接添加到程序坞成为独立桌面应用，iPhone 可通过 Safari 添加到主屏幕全屏使用）。
2. **可自由替换内置 AI 模型**：支持在界面热切换 **OpenAI / Anthropic Claude / Google Gemini / DeepSeek / OpenRouter / 任意 OpenAI 兼容中转站或本地 Ollama**，还支持按「规划复盘」和「动态重排」分场景指定不同模型。
3. **Notion 留痕 + Notion Calendar 日程联动**：一键在 Notion 自动初始化 4 张关联数据库（`SOP Goals` / `SOP Tasks & Schedule` / `SOP Plan Drafts` / `SOP Reviews`），带时段的任务直接同步到 Notion Calendar 显示和提醒。
4. **年/月/周/日四级定时目标共创**：默认每年 12 月 1 日、每月 25 日、每周日 20:00、每晚 21:30 自动起草下一周期计划并推送双端提醒。
5. **草案审阅 → 评论迭代 → 批准落盘**：AI 先出草案（v1），你发表修改评论，AI 结合评论修订出 v2/v3 并给出变更说明，定稿后一键拆解入库并同步 Notion。
6. **突发情况动态重排**：如次日起晚、临时加会，AI 在保护 P0 高优任务与已锁定事件的前提下输出 Before/After 重排方案，确认后同步更新 Notion Calendar。
7. **进度跟踪与周/月/年复盘看板**：实时统计任务完成率、P0 达成率、专注时长与延期归因，支持一键生成周期 AI 复盘并存档至 Notion。

---

## 一、Mac 原生桌面端 + 网页端同时使用

### 1. 直接打开原生 Mac 桌面 App（推荐）
项目已内置原生 macOS 桌面应用 **`Clotho.app`**（Swift + AppKit + WKWebView，无 Electron 臃肿依赖）：
- 直接在访达双击项目目录下的 **`Clotho.app`**，或拖入 `/Applications`（应用程序）文件夹即可像普通 Mac App 一样从启动台/程序坞打开。
- **桌面端与网页端实时互通**：
  - 打开 `Clotho.app` 时若后台未运行，应用会自动在后台拉起本地服务（监听 `0.0.0.0:8000`）；若已通过 `./start.sh` 启动则直接复用，不会冲突。
  - 运行期间可随时在 Mac 浏览器打开 `http://127.0.0.1:8000`（快捷键 `⌘B`），或在顶部菜单栏点击 Clotho 图标复制局域网地址供 iPhone Safari 访问，多端共用同一份数据库实时同步。
  - 关闭桌面窗口（`⌘W`）默认最小化保活到顶部菜单栏与程序坞，保障日程定时推送持续触发；彻底退出请按 `⌘Q`。
- **重新打包桌面端**（修改桌面壳代码后）：
  ```bash
  ./desktop/build_mac_app.sh
  ```

### 2. 仅启动网页端服务
```bash
cd /Users/dymone/.gemini/antigravity/scratch/sop-assistant
chmod +x start.sh
./start.sh
```

浏览器打开 `http://127.0.0.1:8000`，默认密码为 **`tempo1234`**（可在 `.env` 中修改 `APP_PASSWORD`）。

---

## 二、云端 24 小时部署（让 Mac 和 iPhone 随时随地互通 + 准时推送）

### 方式 A：Docker / VPS 一键部署
```bash
cp .env.example .env
# 编辑 .env 修改 APP_PASSWORD 为你的强密码
docker compose up -d --build
```
建议前置 Nginx / Caddy 配置 HTTPS 域名，以便 iPhone PWA 和 Web Push 正常工作。

### 方式 B：Railway / Render 一键托管
1. 将本目录推送到你的私有 GitHub 仓库；
2. 在 Railway 或 Render 中新建 Web Service 并连接仓库（已内置 `Dockerfile` 与 `railway.json`）；
3. 配置环境变量：`APP_PASSWORD=你的密码`、`DEFAULT_TIMEZONE=Asia/Shanghai`；
4. 挂载持久化卷到 `/app/data` 保存 SQLite 数据库与加密密钥。

---

## 三、原生 iOS App & 双端互联

### 1. 原生 iOS App（`mobile/ios/ClothoIOS.xcodeproj`）
项目已提供完整的原生 SwiftUI iOS 工程，内置：
- **局域网零配置自动发现（Bonjour）**：Mac 打开 `Clotho.app` 或 `./start.sh` 后，同 Wi-Fi 下打开 iPhone App 自动发现 Mac 服务一键连接，也支持手动填入/保存云端域名随时切换；
- **iPhone 原生系统本地日程提醒**：自动同步未来 7 天日程提醒至 `UNUserNotificationCenter`，离开 Wi-Fi 或不装 Bark 也能准点系统弹窗提醒；
- **原生体验**：下拉刷新、触感反馈、原生确认弹窗、外链跳 Safari、1024px 高分 AppIcon。
- **真机安装**：用 Xcode 打开 `mobile/ios/ClothoIOS.xcodeproj` → 在 `Signing & Capabilities` 选择个人 Apple ID → 连接 iPhone 点击 **▶ Run** 即可安装（完整跨平台协议与 Android 扩展蓝图见 `mobile/ARCHITECTURE.md`）。

### 2. 无需编译的 PWA 快捷方式（备选）
- **iPhone Safari PWA**：使用 Safari 打开局域网或云端网址 → 点击底部分享按钮 → 选择「添加到主屏幕」。
- **iPhone 强提醒（Bark）**：在 App Store 安装免费的 **Bark**，将推送 URL 填入 Clotho 的「设置 → 双端推送提醒 → Bark URL」即可在云端/Mac 侧实时推送。

---

## 四、3 步接入 Notion 留痕 & Notion Calendar

1. 前往 [Notion Integrations](https://www.notion.so/profile/integrations) 创建一个 Internal Integration，复制 Token（`ntn_...` 或 `secret_...`）。
2. 在 Notion 中新建一个空白页面（如「我的 SOP 中心」），点击右上角 `••• → Connections` 将刚才的 Integration 添加到该页面，并从页面链接末尾复制 32 位页面 ID。
3. 在 Clotho 中打开「设置 → Notion & Calendar 留痕」，填入 Token 和父页面 ID，点击 **「🚀 一键初始化 4 张 Notion 数据库」**。
4. 打开 **Notion Calendar**（Mac & iPhone），在左侧边栏点击 `Add Notion database`，勾选 `SOP Tasks & Schedule（任务与日程库）`，此后所有定稿或动态重排的任务都会自动出现在你的日程时间轴中！

---

## 五、运行自动化测试

```bash
.venv/bin/pytest -v
```
