# Clotho — 把想法，织进每一天的日程。（Weave your ideas into every day.）

一款专为个人效率打造的跨平台 AI 目标与日程编织工作区，支持 **传统工作台模式** 与 **对话引导模式（Agent）** 一键切换，覆盖 Web / PWA、原生 macOS 桌面应用（`Clotho.app`）、原生 iOS 应用与 Docker 云端部署。

> 完整架构设计、数据模型、API 列表与运维说明请查阅：[项目说明文档（docs/PROJECT_GUIDE.md）](docs/PROJECT_GUIDE.md)

---

## 核心亮点

- **双交互模式自由切换**：
  - **传统工作台模式**：完整的表单、层级 OKR 卡片、标签云图与精细排程视图；
  - **对话引导模式（Agent）**：居中欢迎语与破冰胶囊、1 行自适应 Markdown 输入框、AI 意图识别、近 7 天现实负载体检、附节奏代价提示的开放性选择题、一键「按推荐继续」、采纳后归档锁定与年→月→周一键续聊；日程页聚合为默认时间轴 + 顶部焦点条 + 右下角口语化轻问候悬浮球；复盘页提炼「30 秒速览」并一键带入下周计划对话。
- **年度目标标签与方形云图**：年度 OKR 自动提炼标签（上限 12 个/年），按各标签目标达成进度生成面积成反比的交互式方形云图，点选即可表达本周期推进优先级。
- **三档节奏计划同屏对比**：每次生成计划草案同步输出 **硬核 / 普通 / 休闲** 三档连接式卡片方案，量化展示目标推进预测、预计达成时长与方案节奏说明。
- **突发动态重排与打卡闭环**：一句话新建或重排今日时间轴，保护 P0 高优与已锁定日程；打卡内置零思考快捷短语，进展记录自动回写周期复盘与 OKR 进度。
- **多模型热切换与 503 自动回退**：支持 OpenAI、Claude、Gemini、DeepSeek、OpenRouter、自定义兼容站及本地 Ollama，内置各厂商配置指南与 API Key 申请直达链接。
- **生态联动、安全与数据主权**：
  - 支持 **Notion & Notion Calendar、Obsidian、Apple Calendar（ICS / CalDAV）** 联动与一键导出；
  - 支持防网络攻击限流、自定义口令端到端加密传输/落盘存储、数据库定期自动备份、14 天可还原**废弃箱**与管理员分级运行日志；
  - 内置 **星星主题 / 下雪主题** 物理堆叠交互背景与 Liquid Glass 液态玻璃界面。

---

## 快速开始

### 1. 本地启动（Web / Mac 桌面端）
```bash
# 首次运行可先安装依赖
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt

# 启动后端与前端（默认 http://127.0.0.1:8000）
chmod +x start.sh
./start.sh
```
- 默认初始密码为 `tempo1234`（可在 `.env` 中通过 `APP_PASSWORD` 修改，或在登录页注册个人账号）。
- **Mac 原生桌面端**：直接双击项目根目录的 `Clotho.app`（支持菜单栏保活与局域网地址复制）；修改桌面端代码后运行 `./desktop/build_mac_app.sh` 重新打包。

### 2. 云端部署（Docker & 一键同步脚本）
```bash
# 首次在服务器部署
cp .env.example .env
docker compose up -d --build

# 后续在本地一键同步代码并在云服务器自动重建启动（支持运行时输入服务器 IP）
./deploy.sh
```
亦支持通过内置 `Dockerfile` 与 `railway.json` 部署至 Railway / Render。

### 3. 移动端使用（iOS 原生 / PWA）
- **原生 SwiftUI iOS App**：用 Xcode 打开 `mobile/ios/ClothoIOS.xcodeproj` 安装到真机，支持局域网 Bonjour 自动发现与系统本地日程提醒（详见 [mobile/ARCHITECTURE.md](mobile/ARCHITECTURE.md)）。
- **iPhone Safari PWA**：Safari 打开网址 → 分享 → 「添加到主屏幕」；可按需开启 Bark / Web Push 提醒。

---

## 运行自动化测试

```bash
.venv/bin/pytest -q
```

---

## 相关文档
- [Clotho 项目说明文档（完整功能、架构、API 与运维手册）](docs/PROJECT_GUIDE.md)
- [移动端跨平台架构说明](mobile/ARCHITECTURE.md)
