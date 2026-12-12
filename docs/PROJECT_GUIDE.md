# Clotho 项目说明文档

> **把想法，织进每一天的日程。**
> *Weave your ideas into every day.*

---

## 1. 项目概览

**Clotho** 是一套跨平台个人 AI 目标与日程编织工作区，覆盖 **Web / PWA、原生 macOS 桌面应用（`Clotho.app`）、原生 iOS 应用（SwiftUI）** 与 **Docker 24 小时云端部署**，核心解决个人规划中「目标难量化、计划排太满、突发易崩盘、复盘无闭环」四大痛点。

### 1.1 双交互模式（随时一键切换）

Clotho 在同一套数据底座上提供两种交互范式，可在顶部导航栏「传统 / 对话」开关或「系统设置 → 主题与外观」中实时切换：

| 维度 | 传统工作台模式 | 对话引导模式（Agent） |
| :--- | :--- | :--- |
| **适用人群与场景** | 习惯直观表单与精细化手动编辑 OKR、草案、时间块的用户 | 总结梳理负担重、希望低思考成本快速定目标与排日程的用户 |
| **目标制定 & 计划拟定** | OKR 分层卡片、目标标签管理、AI 年度目标向导、标签云图 + 富文本草案编辑器 | 类 Agent 对话工作台：居中 Logo 与定制欢迎语、破冰胶囊、1 行自适应 Markdown 输入框、意图识别、现实负载体检、附节奏提示的开放性选择题、一键「按推荐继续」、采纳后归档锁定与年→月→周续聊 |
| **日程安排** | 顶部内联 AI 日程助手 + 列表 / 时间轴切换 | 默认时间轴 + 顶部「此刻唯一焦点」条 + 打卡零思考快捷短语 + 右下角液态玻璃悬浮球（悬停口语化轻问候、顺延/下班主动提醒、点开含标签云图与诉求输入） |
| **周期复盘** | 图表模式（OKR 评估与手风琴 KR 卡片） / 纯文本模式 | 顶部新增「30 秒速览」三要点简报，支持一键「带着这条去聊下周计划 →」直达计划对话 |

---

## 2. 核心功能体系

### 2.1 目标制定（OKR）与年度目标标签
- **四级时间视角**：支持 **年度 → 月度 → 周度** 阶梯式 OKR 管理与进度加权汇总，支持年度目标一键拆解月度目标、月度拆解周度目标，以及未归类周度 OKR 一键关联月度目标。
- **年度目标标签（上限 12 个/年）**：提交年度 OKR 时自动提炼高概括度标签（如「画画」「身体健康」）；制定月/周目标时复用已有标签池自动回填；支持标签二次管理与历史老数据 AI 一键补全。
- **目标标签方形云图**：在计划拟定与日程安排的「这次计划主要打算做什么呢？」互动区，依据各标签下目标的综合达成率生成面积成反比（进度越低面积越大，单块上限 30%）的方形云图，引导按重要度依次点选。

### 2.2 计划拟定与三档节奏方案
- **三档推进方案同屏对比**：每次生成计划草案同步输出 **硬核模式 / 普通模式 / 休闲模式** 三套方案，采用连接式卡片 Tab 展示，直观对比「目标推进预测」「预计达成所需时长」「方案节奏说明」及结构化任务清单。
- **多版本迭代审阅**：支持发表修订意见生成 v2/v3 草案、折叠式结构化版本说明（默认 5 行可展开收起）、异步队列实时展示与失败重试。
- **按层级落盘策略**：每日计划写入具体日程时间轴，年/月计划沉淀阶段里程碑 DDL，周度计划作为每日编排的上级节奏参考。

### 2.3 日程安排与突发动态重排
- **时间轴与列表双视图**：实时「此刻」进度指针、空白时段一键新建任务、批量设置日程提醒、打卡进展记录（`progress_note` 自动作为周期复盘和 OKR 回写的一手依据）。
- **新建 + 动态重排合一**：当天日程为空时直接生成今日时间轴；已有日程时根据突发变化（起晚、紧急插队、提前结束、状态不佳等）生成 Before/After 对比重排方案，严格保护 P0 高优与已锁定日程，并保留用户手动微调的时间。

### 2.4 执行看板与周期复盘
- **执行看板**：按周/月/年统计总任务完成率、P0 达成率、专注时长、顺延归因与动态重排分析，支持自定义周期选择器。
- **周期复盘（异步生成 + OKR 自动回写）**：基于任务实际完成状态与 `progress_note` 生成纯客观复盘报告，自动回写 KR 与 Objective 进度；支持 **图表模式 / 纯文本模式** 切换与「30 秒速览」简报联动下周计划。

### 2.5 废弃箱（软删除与可还原机制）
- 全系统删除操作（任务、OKR、目标标签、计划草案、周期复盘）统一改为**废弃态（`deleted_at`）**，所有废弃确认均采用系统内弹窗。
- 左侧导航提供独立**废弃箱**入口，支持点击查看完整详情、一键还原、立即彻底清理，默认保留 **14 天**（可在设置中自定义天数），超期自动清理。

### 2.6 多 AI 模型路由与故障自动回退
- 支持热切换 **OpenAI、Anthropic Claude、Google Gemini、DeepSeek、OpenRouter、自定义 OpenAI 兼容接口及本地 Ollama**，弹窗内集成各厂商配置指南与官方 API Key 申请直达链接。
- 支持按「规划复盘」与「动态重排」分场景路由不同模型；开启自动回退后，遇上游 503/超时等异常自动无缝切换至备用模型。

### 2.7 视觉美学与动态主题
- **Liquid Glass 液态玻璃界面**：支持浅色 / 深色 / 跟随系统，液态玻璃透明度 15%–95% 实时调节，顶部导航随页面滚动渐显 35% 磨砂背景，左侧导航收起/展开时平滑联动。
- **动态物理交互背景（星星主题 / 下雪主题）**：粒子会在模块容器顶部轻柔堆叠（雪堆随落雪数量分 9 阶渐显），堆满后滑落（星星带流光拖尾、雪花缓飘）；用户打字输入时触发容器表面粒子位移跳跃。
- **云端自动拉取与多端同步**：默认每 3 分钟自动拉取最新数据（可自定义间隔或手动刷新），支持多用户注册登录与独立隔离空间。

---

## 3. 生态联动、安全与运维

### 3.1 外部生态联动与数据导出
- **Notion & Notion Calendar**：一键自动创建 4 张关联数据库（`SOP Goals` / `SOP Tasks & Schedule` / `SOP Plan Drafts` / `SOP Reviews`），带时段日程实时同步至 Notion Calendar。
- **Obsidian**：支持配置本地 Vault 路径自动写入每日笔记与复盘 Markdown，也支持 `obsidian://` URI 快捷打开。
- **Apple Calendar（苹果日历）**：支持生成带独立安全令牌的 `.ics` 订阅链接，以及配置 CalDAV 双向同步与连通测试。
- **一键打包导出**：支持导出可直接导入 Notion 与 Obsidian 的标准化 Markdown / JSON 压缩包。
- **双端消息提醒**：支持 Web Push、iOS 原生本地通知、Webhook 及 Bark 推送（Bark 开关默认关闭，按需启用）。

### 3.2 安全防护与运维能力
- **前后端防攻击机制**：请求速率限制、登录爆破防护、安全响应头（CSP / X-Frame-Options / Referrer-Policy）、输入净化与 CSRF/异常负载拦截。
- **自定义密文端到端加密**：支持用户自定义加密口令，对敏感数据执行加密传输与落盘加密存储（`crypto_vault.py` + 前端 Web Crypto）。
- **数据库定期自动备份**：支持按用户设定时间定期备份 SQLite 数据库，支持手动触发、历史备份列表下载与删除。
- **分级运行日志**：全链路 HTTP 请求与业务事件日志（`runtime_logger.py`），严格权限控制，仅管理员账号（默认 `Dymone` / `owner`）可查看、下载和清空。

---

## 4. 技术架构与目录结构

### 4.1 技术栈
- **后端**：Python 3.9+ / FastAPI / Uvicorn / SQLite（WAL 模式）/ APScheduler / Pydantic v2 / HTTPX / Cryptography / PyJWT / PyWebPush
- **前端**：原生 ES6+ SPA（零构建依赖）/ CSS Variables + Liquid Glass / HTML5 Canvas 物理粒子引擎 / PWA Service Worker
- **桌面端**：macOS 原生 Swift + AppKit + WKWebView（`Clotho.app`，菜单栏保活与内嵌本地服务拉起）
- **移动端**：iOS 原生 SwiftUI + Bonjour 局域网自动发现 + `UNUserNotificationCenter` 本地日程提醒

### 4.2 项目目录结构

```text
sop-assistant/
├── backend/
│   ├── main.py                      # FastAPI 入口、安全中间件、路由挂载与生命周期调度
│   ├── config.py                    # 环境变量与路径配置
│   ├── auth.py                      # 多用户鉴权、JWT 令牌与管理员权限校验
│   ├── database.py                  # SQLite 连接管理、表结构初始化与平滑迁移
│   ├── routers/
│   │   ├── auth_router.py           # 登录、注册、个人信息与密码管理
│   │   ├── providers_router.py      # AI 模型厂商配置、预设指南、路由与连通测试
│   │   ├── planning_router.py       # OKR、目标标签、任务日程、计划草案、动态重排、废弃箱
│   │   ├── agent_router.py          # Agent 对话式规划会话、消息状态机与采纳归档
│   │   ├── analytics_router.py      # 执行看板统计、周期复盘异步生成、设置、推送与 Notion
│   │   └── security_ops_router.py   # 加解密配置、自动备份、数据导出、Obsidian/Apple 日历、运行日志
│   └── services/
│       ├── sop_engine.py            # 核心规划引擎（OKR 提炼/拆解、三档草案、重排、复盘回写）
│       ├── agent_chat_service.py    # 对话引导状态机、近 7 天现实负载体检与草案采纳锁
│       ├── llm_router.py            # 多厂商 LLM 适配、重试与故障自动回退
│       ├── scheduler.py             # APScheduler 定时规划、日程提醒、自动备份与过期清理
│       ├── notion_sync.py           # Notion 4 库初始化与双向/增量同步
│       ├── integrations_service.py  # Obsidian 笔记写入与 Apple Calendar ICS/CalDAV 联动
│       ├── trash_service.py         # 软删除废弃箱、详情查询、还原与超期自动清理
│       ├── crypto_vault.py          # 自定义密钥加解密保险库
│       ├── backup_service.py        # SQLite 定期备份管理
│       ├── export_service.py        # Notion / Obsidian 兼容数据打包导出
│       ├── notifier.py              # Bark / Webhook / Web Push 提醒分发
│       ├── security.py              # 限流、防爆破与安全审计中间件
│       └── runtime_logger.py        # 结构化运行日志与脱敏输出
├── frontend/
│   ├── index.html                   # SPA 宿主页面、顶导双模式开关与资源版本控制
│   ├── manifest.json / sw.js        # PWA 清单与离线缓存策略
│   ├── css/styles.css               # 全站 Liquid Glass、双主题、对话工作台与响应式样式
│   ├── js/
│   │   ├── theme-boot.js            # 首屏防闪烁主题与背景同步脚本
│   │   ├── api.js                   # 统一请求封装、加密传输拦截与 Markdown 渲染
│   │   ├── pickers.js               # 定制日期/时间/周期选择器组件
│   │   ├── starfield.js             # 星星与下雪物理堆叠、滑落与输入跃起 Canvas 引擎
│   │   └── app.js                   # 完整前端视图逻辑（传统模式 + 对话引导模式 + 食用指南）
│   └── icons/                       # Clotho SVG / PNG 应用图标
├── desktop/                         # macOS 原生 Clotho.app 构建源码与脚本
├── mobile/                          # iOS 原生 SwiftUI 工程与跨端架构文档
├── tests/test_sop_assistant.py      # 49 项端到端自动化测试套件
├── Dockerfile / docker-compose.yml  # 容器化部署配置
├── railway.json                     # Railway 云端托管配置
├── start.sh                         # 本地一键启动脚本
└── deploy.sh                        # 交互式云服务器 rsync + Docker 自动构建部署脚本
```

### 4.3 核心数据表（SQLite）

| 模块 | 数据表 |
| :--- | :--- |
| **账号与配置** | `users`、`settings`、`llm_providers` |
| **目标与标签** | `goals`、`key_results`、`goal_tags` |
| **计划与日程** | `plan_drafts`、`draft_versions`、`draft_comments`、`tasks` |
| **对话引导（Agent）** | `agent_sessions`、`agent_messages` |
| **重排与复盘** | `reschedule_jobs`、`reschedule_events`、`reviews`、`review_jobs` |
| **提醒推送** | `push_subscriptions`、`notifications_log` |

### 4.4 核心 REST API 概览

| 路由前缀 | 核心能力 |
| :--- | :--- |
| `/api/auth/*` | 登录、注册、退出、个人信息及头像更新 |
| `/api/providers/*` | 模型厂商预设、增删改查、连通测试与场景路由配置 |
| `/api/goals/*`、`/api/tags/*` | OKR 增删改查、年度向导、月/周拆解、标签池管理与历史补全 |
| `/api/drafts/*` | 同步/异步生成三档计划草案、版本修订、评论、重试与采纳落盘 |
| `/api/tasks/*` | 日程增删改查、打卡进展记录、批量提醒与移动端 7 日提醒拉取 |
| `/api/reschedule/*` | 今日日程新建/动态重排异步任务、方案审阅与一键应用 |
| `/api/agent/sessions/*` | Agent 对话会话创建、意图与选择题交互、方案采纳并归档锁定 |
| `/api/dashboard`、`/api/reviews/*` | 执行看板指标、异步复盘生成（含 30 秒速览与 OKR 回写） |
| `/api/trash/*` | 废弃箱列表、单条完整详情、一键还原、彻底清理与保留天数设置 |
| `/api/security/*`、`/api/backups/*`、`/api/export/*`、`/api/integrations/*`、`/api/system/logs*` | 加密配置、定期备份、数据导出、Obsidian / Apple Calendar 联动、管理员运行日志 |

---

## 5. 快速启动与部署指南

### 5.1 本地运行（Web + Mac 桌面端）
```bash
# 1. 创建虚拟环境并安装依赖（首次）
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt

# 2. 启动本地服务（默认监听 http://127.0.0.1:8000）
chmod +x start.sh
./start.sh
```
- 默认初始登录密码为 `tempo1234`（建议通过 `.env` 中的 `APP_PASSWORD` 修改，或在登录页注册个人账号）。
- Mac 原生桌面端可直接双击 `Clotho.app` 启动；修改桌面壳源码后可执行 `./desktop/build_mac_app.sh` 重新打包。

### 5.2 Docker 云端部署与自动同步脚本
1. **首次在云服务器部署**：
   ```bash
   cp .env.example .env
   # 修改 .env 中的 APP_PASSWORD、DEFAULT_TIMEZONE 等配置
   docker compose up -d --build
   ```
2. **日常代码更新一键同步并重启服务**：
   项目内置 [deploy.sh](file:///Users/dymone/.gemini/antigravity/scratch/sop-assistant/deploy.sh)，支持运行时输入服务器 IP（自动记忆上次目标），通过单次 SSH 复用完成 `rsync` 同步、远程执行 `cd /opt/clotho && docker compose up -d --build clotho` 与健康检查：
   ```bash
   ./deploy.sh
   # 或直接传入 IP：./deploy.sh 47.xx.xx.xx
   ```

### 5.3 iOS 移动端使用
- **原生 SwiftUI App**：用 Xcode 打开 `mobile/ios/ClothoIOS.xcodeproj`，选择个人签名证书后真机运行，支持局域网 Bonjour 自动发现与云端域名切换（架构细节见 [mobile/ARCHITECTURE.md](file:///Users/dymone/.gemini/antigravity/scratch/sop-assistant/mobile/ARCHITECTURE.md)）。
- **PWA 免编译安装**：iPhone Safari 访问部署域名 → 底部「分享」→「添加到主屏幕」。

---

## 6. 开发与测试规范

### 6.1 运行自动化测试与前端校验
```bash
# 后端全量测试（当前共 49 项用例）
.venv/bin/pytest -q

# 前端 JS 语法检查（macOS）
/System/Library/Frameworks/JavaScriptCore.framework/Versions/A/Helpers/jsc -e "load('frontend/js/app.js')"
```

### 6.2 变更提交流程
1. 完成功能改动并运行 `.venv/bin/pytest -q` 与前端静态检查确认通过；
2. 若修改了前端静态资源（`app.js` / `styles.css` 等），同步递增 `frontend/index.html` 的 `?v=` 查询参数与 `frontend/sw.js` 的 `CACHE_NAME`；
3. **先提交 Git Commit 再部署**：
   ```bash
   git add -A
   git commit -m "feat/fix/polish: 简要描述改动内容"
   git push origin main
   ./deploy.sh
   ```
