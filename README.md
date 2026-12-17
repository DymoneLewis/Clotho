<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="frontend/icons/ClothoLogo-text-white.png" />
    <source media="(prefers-color-scheme: light)" srcset="frontend/icons/ClothoLogo-text-black.png" />
    <img alt="Clotho" src="frontend/icons/ClothoLogo-text-black.png" height="68" />
  </picture>
</p>

<h3 align="center">把想法，织进每一天的日程。（Weave your ideas into every day.）</h3>

<p align="center">
  <strong>在线访问：</strong><a href="https://clotho-server.top">https://clotho-server.top</a>
</p>

---

**Clotho** 是一款专为个人长期目标与日常执行打造的跨平台 AI 日程编织工作区，支持 **对话引导模式（Momentum Agent）** 与 **传统工作台模式** 一键切换，覆盖 **Web / PWA**、**macOS 原生桌面端（`Clotho.app`）**、**iOS 原生应用** 与 **Docker 云端自托管部署**。

> 在线体验地址：**https://clotho-server.top**
> 完整架构设计、数据模型、API 列表与运维说明请查阅：[项目说明文档（docs/PROJECT_GUIDE.md）](docs/PROJECT_GUIDE.md)

---

## 核心特性

### 1. 双交互模式自由切换
- **对话引导模式（Momentum Agent）**：无边框居中时间、问候语与快捷指令，支持随时发送/停止；点击右侧书签平滑左推展开悬浮日程/草案/目标/复盘面板（默认时间轴 + 列表切换，实时勾选进展），历史会话收起在顶栏按钮中按需展开。
- **传统工作台模式**：完整的表单、层级 OKR 卡片、标签方形云图、精细排程列表/多列时间轴与双栏重排对比视图。

### 2. 伴随式日程重排与个人规划记忆（SOP Memory）
- **一句话起床 / 突发重排**：支持精确时间块、松散时段排布与周期重复日程；重排时将当前日程与新方案一分为二对比展示，可整套采纳或逐条混搭，并留存版本快照支持一键回退。
- **个人规划记忆与质量门禁**：自动记住路程缓冲、精力时段与作息禁忌（可在「设置 → 用户信息」查看与编辑），由确定性排程内核硬校验执行；连续因相似原因废弃建议时自动弹出轻量卡片确认是否转为长期习惯。

### 3. 专注时钟（主题自适应粒子 + 悬浮球常驻）
- **全站统一入口**：页面右下角常驻 Liquid Glass 悬浮球，传统模式与对话模式随时一键开启（支持番茄钟 / 倒计时 / 正计时）。
- **沉浸动效与主题粒子**：开启时页面平滑缩小为粒子进入 Momentum 居中专注时钟（无边框主题色半透明毛玻璃数字 + 主题色纯外发光）。星空主题下星辰环绕旋转、落雪主题下雪花飘落附着于数字笔画且粒子数量随专注时长递增、静态主题保持纯粹时间变化。
- **收起续跑与感想回写**：点击「收起」立即退回原页面，悬浮球切换为实时计时与进度环形态；专注结束随手记录感想，自动更新任务状态与成长值。

### 4. 四级目标 OKR、三档节奏计划与可视化复盘
- **年度目标标签与方形云图**：AI 自动为年度/月度/周度 OKR 提炼与回填标签（每年上限 12 个），按达成进度生成面积成反比的交互式方形云图。
- **三档推进方案同屏对比**：计划草案自动给出 **硬核 / 普通 / 休闲** 三档连接式卡片方案，结构化呈现方案说明、预计达成时长、风险提示与经验条式目标推进预测。
- **周期复盘与成长档案**：图表化呈现周期执行、延期/动态重排分析并自动回写 OKR；成长档案内置技能树、阶段称号与随计划派发的微挑战。

### 5. 多用户安全、应用内反馈与数据主权
- **本地优先 + 可选云同步**：默认纯本地存储（浏览器 IndexedDB / 本地 SQLite），可按需开启云端增量同步、端到端加密传输/落盘与定时自动备份，支持 14 天可还原**废弃箱**。
- **登录页自主密码重置**：支持**账号恢复密钥（`CLTH-XXXX-XXXX-XXXX`，无 SMTP 亦可离线重置）**与**邮箱 / Bark 6 位验证码**双通道自主重置密码；支持管理员通过用户名下拉多选器动态维护管理员名单。
- **应用内意见反馈闭环**：左侧栏内置「意见反馈」模块，用户提交的问题自动同步为 GitHub Issues，并可直接在 Clotho 应用内查看处理进度、处理结论与开发者回复、发起双向补充沟通。
- **生态联动与多模型路由**：支持 OpenAI、Claude、Gemini、DeepSeek、OpenRouter、自定义兼容接口与 Ollama，支持 **Notion / Obsidian / Apple Calendar** 联动，内置 **星空 / 落雪 / 静态 × 深浅 6 套主题**、可调透明度 Liquid Glass 与 **简中 / 繁中 / English / 日本語** 多语言。

---

## 技术栈

| 层级 | 技术选型 |
| --- | --- |
| 后端 | Python 3.9+ / FastAPI / SQLite (WAL) / APScheduler / Pydantic v2 / httpx |
| Web / PWA | 原生 HTML5 / CSS3 / ES6+ SPA（零前端构建依赖）、CSS Variables、Liquid Glass、HTML5 Canvas 粒子引擎、IndexedDB、Service Worker |
| macOS 桌面端 | Swift + AppKit 桌面壳（菜单栏保活 + 本地后端拉起）+ WKWebView |
| iOS 移动端 | 原生 SwiftUI + Bonjour 局域网自动发现 + 本地通知 |

---

## 快速开始

### 1. 直接在线使用
访问 **[https://clotho-server.top](https://clotho-server.top)** 即可注册独立账号开始使用（每位用户拥有完全隔离的独立数据空间）。

### 2. 本地启动（Web / macOS 桌面端）
```bash
# 首次运行安装依赖
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt

# 启动后端与前端（默认 http://127.0.0.1:8000）
chmod +x start.sh
./start.sh
```
- 默认管理员账号 `owner`，初始密码 `tempo1234`（可在 `.env` 通过 `APP_PASSWORD` 修改，或在登录页直接注册个人账号）。
- **macOS 原生桌面端**：双击项目根目录 `Clotho.app` 启动；修改原生壳后可运行 `./desktop/build_mac_app.sh` 重新打包。

### 3. 云端部署（Docker & 一键同步脚本）
```bash
# 首次在服务器部署
cp .env.example .env
docker compose up -d --build

# 本地一键同步代码并在云服务器重建重启
./deploy.sh <服务器IP>
```

常用可选 `.env` 配置项：
- `APP_PASSWORD`：默认 `owner` 初始密码
- `ADMIN_USERNAMES`：初始管理员用户名列表（逗号分隔；亦可在系统设置内动态多选配置）
- `GITHUB_FEEDBACK_REPO` / `GITHUB_FEEDBACK_TOKEN`：意见反馈同步目标仓库（默认 `DymoneLewis/Clotho`）与 Fine-grained PAT（亦可由管理员在应用内加密配置）
- `SMTP_HOST` / `SMTP_PORT` / `SMTP_USER` / `SMTP_PASSWORD` / `SMTP_FROM`：可选邮箱验证码发信服务（未配置时支持恢复密钥或 Bark 推送验证码）

### 4. 移动端使用（iOS 原生 / PWA）
- **原生 SwiftUI iOS App**：用 Xcode 打开 `mobile/ios/ClothoIOS.xcodeproj` 编译安装（详见 [mobile/ARCHITECTURE.md](mobile/ARCHITECTURE.md)）。
- **手机 PWA**：Safari / Chrome 打开 **[https://clotho-server.top](https://clotho-server.top)** → 添加到主屏幕即可获得类原生体验。

---

## 运行自动化测试

```bash
.venv/bin/pytest -q
```

---

## 相关文档
- [Clotho 项目说明文档（完整架构、数据模型、API 与运维手册）](docs/PROJECT_GUIDE.md)
- [移动端跨平台架构说明](mobile/ARCHITECTURE.md)
