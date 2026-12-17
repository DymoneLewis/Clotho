/* Clotho — User-Centric Modular Handbook & First-Run Welcome (v113) */
window.ClothoGuide = function initClothoGuide(ctx) {
  const { escapeHtml } = window.ClothoAPI;
  const { openModal, closeModal } = window.ClothoUI;
  const { state, switchView } = ctx;

  function getGuideUserKey() {
    const p = state.userProfile;
    const raw = (p && (p.id || p.username)) || "default";
    return String(raw).trim().toLowerCase();
  }

  function maybeShowFirstLoginGuide() {
    if (!state.userProfile) return;
    const seenKey = `clotho_guide_seen_${getGuideUserKey()}`;
    if (localStorage.getItem(seenKey) === "1") return;
    try {
      localStorage.setItem(seenKey, "1");
    } catch {}
    setTimeout(() => {
      const overlay = document.getElementById("modal-overlay");
      if (overlay && overlay.classList.contains("hidden")) {
        openClothoGuideModal({ isFirstLogin: true });
      }
    }, 360);
  }

  function buildGuideModules() {
    return [
      {
        id: "start",
        badge: "快速上手",
        shortLabel: "快速上手",
        title: "双交互模式与 AI 模型引擎",
        subtitle: "先选顺手的交互方式，再接上 AI 模型，一分钟即可开始使用",
        ctaLabel: "前往配置 AI 模型",
        ctaAction: () => {
          state.settingsTab = "models";
          switchView("settings");
        },
        icon: `<svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"><path d="M10 2.5l1.6 4.4 4.4 1.6-4.4 1.6L10 14.5l-1.6-4.4L4 8.5l4.4-1.6L10 2.5Z"/><path d="M15.4 13.4l.7 1.9 1.9.7-1.9.7-.7 1.9-.7-1.9-1.9-.7 1.9-.7.7-1.9Z"/></svg>`,
        sections: [
          {
            heading: "两种交互模式",
            points: [
              "顶栏左上角提供「传统 / 对话」开关，可随时自由切换，数据完全互通。",
              "对话模式默认推荐，主打低思考负担：居中与 Clotho 像聊天一样梳理想法、完成开放选择题与重排日程；右侧边缘书签悬停可预览完整标题，点击向左推拉查看详情页，点击「返回会话」或按 Esc 键向右推拉回到对话。",
              "传统模式信息密度更高，直接呈现完整的表单、时间轴、看板与双栏文档，适合目标明确、需要高频手动微调时使用。",
            ],
          },
          {
            heading: "接入 AI 模型与本地兜底",
            points: [
              "前往「系统设置 → AI 模型管理」，支持接入 OpenAI、Google Gemini、DeepSeek、Claude、OpenRouter 与本地 Ollama，弹窗内置各厂商的 API Key 申请指引与直达入口。",
              "建议配置 1 个主力模型和 1 个备用模型并开启自动回退；即使偶遇上游全部高负载或暂不可用，日程重排也会自动降级到本地确定性排程内核，保障零冲突输出。",
            ],
          },
        ],
      },
      {
        id: "today",
        badge: "模块一",
        shortLabel: "日程安排",
        title: "日程安排",
        subtitle: "每日执行与伴随式动态重排中心，从精确时刻到松散时段灵活适配",
        ctaLabel: "打开日程安排",
        ctaAction: () => switchView("today"),
        icon: `<svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="14" height="13" rx="2.5"/><path d="M3 8h14M6.8 2.2v2.6M13.2 2.2v2.6"/></svg>`,
        sections: [
          {
            heading: "核心功能",
            points: [
              "双视图与三种排布方式：列表视图与多列时间轴视图一键切换，重叠日程自动并列排布不遮挡，并带实时当前时间线；支持精确时间块与锁定防挪动、松散时段快速结算，以及按每天、工作日、每周末、每周自动生成的周期性定点日程。",
              "AI 一句话建任务与动态重排：新建任务弹窗顶部输入自然语言即可一键自动填表；对话模式直接告诉 Clotho“我醒了”“下午 3 点临时加了个会”或“今天状态一般”即可生成重排方案，传统模式可在 AI 日程助手卡片点选标签云图或输入变化，空日程直接新建，已有日程智能重排。",
              "双栏对比审阅与系统自检：重排结果将日程区一分为二，左旧右新支持整栏勾选或单条混搭；顶部可折叠的「系统自检与记忆生效」提示条透明列出已生效习惯与内核修正项；同类废弃原因触发 2 次以上时会弹出轻量卡片询问是否转为长期习惯规则。",
              "专注时钟与日程版本时光机：顶部票据式聚焦卡支持启动粒子专注时钟，可选正计时、倒计时或番茄钟，结束记录感想自动更新任务进展，点「做完了」呈现检票撕开收尾动效；每次重排留存版本快照支持随时回退，右下角水池悬浮球水位随今日完成率实时增长。",
            ],
          },
          {
            heading: "日常怎么用",
            points: [
              "早上醒来：打开日程安排，在对话里说一句“刚醒，今天想优先推进画画，下午 3 点有个会”，审阅双栏方案后一键采纳。",
              "执行途中：点开第一项任务的专注时钟进入沉浸状态；若突然插队，直接告知 Clotho 截断当前任务并把剩余部分拆分续做。",
              "晚间收尾：松散时段任务点击「快速结算」勾选完成项，未完成事项一键顺延至明天。",
            ],
          },
        ],
      },
      {
        id: "drafts",
        badge: "模块二",
        shortLabel: "计划拟定",
        title: "计划拟定",
        subtitle: "覆盖日、周、月、年四个维度的节奏编织工坊",
        ctaLabel: "打开计划拟定",
        ctaAction: () => switchView("drafts"),
        icon: `<svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"><path d="M4.5 2.8h7.5l3.5 3.5V16a1.2 1.2 0 0 1-1.2 1.2h-9.8A1.2 1.2 0 0 1 3.3 16V4a1.2 1.2 0 0 1 1.2-1.2Z"/><path d="M11.6 2.8v3.8h3.8M6.5 10.2h7M6.5 13.4h4.5"/></svg>`,
        sections: [
          {
            heading: "核心功能",
            points: [
              "四维级联规划：遵循年、月、周、日逐级承接，生成低维度计划时自动读取上级已采纳计划、活跃 OKR 缺口、本周期已过天数的真实进度、近 7 天动态重排数据与长期偏好记忆，避免重复安排已完成事项并避开历史废弃雷区。",
              "目标标签云图与富文本诉求：按对应周期目标达成率生成方形关键词云图，进度越落后的标签方块越大，按优先顺序点选即可定调；补充诉求框支持 Markdown 加粗、高亮与列表排版。",
              "三档推进方案对比：同步产出硬核、普通、休闲三档方案，展开对比卡片可查看方案节奏说明、预计达成时长、按期达成风险评估以及带当前进度与预计增量的目标推进经验条。",
              "文档与清单一键切换：正文右上角可在计划文档与按粒度分组的结构化任务清单之间自由切换；对话式规划额外提供近 7 天现实负载体检与顺手领微挑战环节，后台异步生成可在右上角 AI 队列查看。",
            ],
          },
          {
            heading: "日常怎么用",
            points: [
              "每周日晚：切到计划拟定，花三分钟在对话里聊聊下周重点，回答两三道选择题后横向对比三档预期进度，挑最贴合状态的一档采纳落盘。",
              "每天早上：如果当日日程为空，直接生成一份日计划，自动承接本周尚未闭环的高优交付物并排入具体时间块。",
            ],
          },
        ],
      },
      {
        id: "goals",
        badge: "模块三",
        shortLabel: "目标制定",
        title: "目标制定",
        subtitle: "把模糊愿望梳理为可量化的年、月、周 OKR，并用标签串联全部执行",
        ctaLabel: "打开目标制定",
        ctaAction: () => switchView("goals"),
        icon: `<svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"><circle cx="10" cy="10" r="7.2"/><circle cx="10" cy="10" r="3.4"/><circle cx="10" cy="10" r="0.9" fill="currentColor" stroke="none"/></svg>`,
        sections: [
          {
            heading: "核心功能",
            points: [
              "AI 对话式 OKR 共创：只需用口语说出模糊想法，例如今年想系统学画画、坚持健身，AI 会通过可交互的开放选择题帮你明确衡量指标、验收标准与 KR 权重。",
              "年度拆月度与周度一键归类：年度目标确定后支持一键拆解为月度目标与 KR；若先制定了周度目标再补月度目标，点击「一键关联月度 KR」即可自动对齐归类，保证进度层层汇总。",
              "年度目标标签体系：每个年度最多维护 12 个精炼标签，制定年目标时自动提炼，月度与周度目标自动复用；支持在「目标标签」弹窗二次管理并对老数据一键 AI 补全，驱动计划云图与成长档案技能树。",
            ],
          },
          {
            heading: "日常怎么用",
            points: [
              "年初或季度初：用对话模式聊出 2 至 4 个年度核心 Objective 与量化 KR，顺带建好年度标签体系。",
              "月初或周初：从年度目标一键拆出本月重点，每周复盘后微调进度，让每天的琐碎执行始终对齐长期方向。",
            ],
          },
        ],
      },
      {
        id: "dashboard",
        badge: "模块四",
        shortLabel: "执行看板",
        title: "执行看板",
        subtitle: "12 列便当盒式数据总览，一眼看清真实执行节奏与负荷规律",
        ctaLabel: "打开执行看板",
        ctaAction: () => switchView("dashboard"),
        icon: `<svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"><path d="M3.5 16.5V10.5M7.8 16.5V6.5M12.2 16.5V8.8M16.5 16.5V4"/></svg>`,
        sections: [
          {
            heading: "核心功能",
            points: [
              "多周期自由切换：支持按日、周、月、年四个维度查看任意历史周期，并可一键回到当前周期。",
              "核心指标便当盒矩阵：集中呈现任务总完成率环形进度、P0 高优达成率、顺延率与专注投入时长；配套每日执行趋势组合图，同时展示完成任务量与完成率走势。",
              "目标进度与重排归因：下方汇总当前周期活跃目标进度，并列出本周期全部动态重排事件的调整、顺延、紧急插队、拆分与取消原因明细。",
            ],
          },
          {
            heading: "日常怎么用",
            points: [
              "每晚睡前：花十秒扫一眼今日完成率与 P0 达成率，直观感受当天的真实推进。",
              "周末复盘前：切到周或月维度，观察哪些时段最容易顺延或触发重排，为下周期留出更贴合现实的缓冲。",
            ],
          },
        ],
      },
      {
        id: "reviews",
        badge: "模块五",
        shortLabel: "周期复盘",
        title: "周期复盘",
        subtitle: "用客观执行数据沉淀复盘结论，并自动将真实成果回写至 OKR",
        ctaLabel: "打开周期复盘",
        ctaAction: () => switchView("reviews"),
        icon: `<svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"><rect x="3.5" y="2.8" width="13" height="14.4" rx="2"/><path d="M6.6 6.8h6.8M6.6 10h6.8M6.6 13.2h4.2"/></svg>`,
        sections: [
          {
            heading: "核心功能",
            points: [
              "异步复盘生成与定时复盘：基于本周期真实完成任务、专注记录、顺延与重排事件生成周、月、年复盘报告，杜绝空泛说教；支持配置周期性自动复盘。",
              "图表与纯文本双模式：默认图表模式，直观呈现核心数据可视化图表、OKR 评估与自动回写手风琴卡片，以及未完成与动态重排归因表；点击手风琴卡片可展开完整标题、进度经验条与回写依据，也可随时切回纯文本阅读。",
              "30 秒极速行动简报：复盘总结支持一键带入下周期的对话规划中，打通执行、复盘与下周期校准的完整闭环。",
            ],
          },
          {
            heading: "日常怎么用",
            points: [
              "每周末或月末：点击生成本周期复盘，待右上角 AI 队列完成后切到图表模式审阅，核对自动回写的 KR 进度，再直接从底部入口顺手开启下周期计划。",
            ],
          },
        ],
      },
      {
        id: "growth",
        badge: "模块六",
        shortLabel: "成长档案",
        title: "成长档案",
        subtitle: "基于一万小时定律的个人长期成长记录，只奖励真实推进，不制造打卡焦虑",
        ctaLabel: "打开成长档案",
        ctaAction: () => switchView("growth"),
        icon: `<svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"><path d="M10 2.6l2 4.6 5 .5-3.8 3.4 1.1 4.9L10 13.4 5.7 16l1.1-4.9L3 7.7l5-.5 2-4.6Z"/></svg>`,
        sections: [
          {
            heading: "核心功能",
            points: [
              "一万小时 6 阶技能树：自动按你的年度目标标签生成专属技能分支，每条分支按真实累计投入与 OKR 推进分 6 阶点亮，依次跨越 2 小时、15 小时、200 小时、1000 小时、3500 小时与 10000 小时里程碑；支持「AI 校准现实阶段」查看真实行业定位与下一阶段差值。",
              "个人成就图鉴与传奇契约：按由易到难排列的纯本地个人成就图鉴，全部记录归属本地个人空间；支持自定义立下「传奇契约」，达成高难度长期挑战后点亮专属纪念徽章。",
              "周期微挑战：每次生成计划后自动配套 3 个贴合当下目标的轻量小挑战，支持按需领取、换一换或主动跳过。",
            ],
          },
          {
            heading: "日常怎么用",
            points: [
              "当日常推进略感疲惫时，打开成长档案看看自己在各个分支已经累计的真实小时数与行业阶段，或随手领一个轻量微挑战找回掌控感。",
            ],
          },
        ],
      },
      {
        id: "trash",
        badge: "模块七",
        shortLabel: "废弃箱",
        title: "废弃箱",
        subtitle: "为所有删除操作提供 14 天后悔药，让整理毫无心理负担",
        ctaLabel: "打开废弃箱",
        ctaAction: () => switchView("trash"),
        icon: `<svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"><path d="M3.5 5.5h13M7.5 5.5V4a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1v1.5M5.2 5.5l.8 10.4a1.3 1.3 0 0 0 1.3 1.1h5.4a1.3 1.3 0 0 0 1.3-1.1l.8-10.4"/></svg>`,
        sections: [
          {
            heading: "核心功能",
            points: [
              "全类型软废弃保护：日程任务、目标 OKR、计划草案、复盘报告与目标标签删除后均先进入废弃箱，默认安全保留 14 天，支持在页面顶部自定义 1 至 90 天的保留时长。",
              "详情查看与无损还原：支持按类型筛选、点开查看完整内容详情、一键无损还原或手动彻底清空。",
              "AI 废弃原因沉淀：废弃 AI 计划草案与重排方案时填写的原因会自动记入避坑数据集，帮助后续生成越用越贴合你的习惯。",
            ],
          },
          {
            heading: "日常怎么用",
            points: [
              "误删了日程、目标或还想翻回旧版草案对照时，随时进入废弃箱一键找回。",
            ],
          },
        ],
      },
      {
        id: "settings",
        badge: "模块八",
        shortLabel: "系统设置",
        title: "系统设置",
        subtitle: "整合为系统设置、用户信息、安全与数据三大分区，右侧配有快速跳转目录",
        ctaLabel: "打开系统设置",
        ctaAction: () => {
          state.settingsTab = "system";
          switchView("settings");
        },
        icon: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/></svg>`,
        sections: [
          {
            heading: "系统设置",
            points: [
              "AI 模型管理：统一配置多家大模型与角色路由回退策略。",
              "作息与同步：设置所在时区、开工与收工时间、午休与晚休时段，以及自动拉取最新数据的频率。",
              "主题与外观：自由切换浅色、深色或跟随系统，选择星空、落雪或关闭动态背景，调节 Liquid Glass 开关与透明度，支持简体中文、繁体中文、英语与日语。",
              "生态联动与通知：按需接入 Notion、Obsidian 与苹果日历，每项联动均内置折叠式教程，左侧导航底部实时展示已联动的三方系统；同时支持配置浏览器推送与 Bark 提醒开关。",
            ],
          },
          {
            heading: "用户信息",
            points: [
              "个人资料与 SOP 助理人设：维护头像、显示昵称与登录密码，自定义 Clotho 的沟通风格与规划原则，也可随时恢复系统推荐人设。",
              "个人规划记忆：集中管理 Clotho 记住的路程缓冲、精力时段、最小连续时间块与作息禁忌。你在对话中提过一次的长期习惯会自动记住并由代码内核硬执行，也支持从历史记录一键归纳或手动增删启停。",
            ],
          },
          {
            heading: "安全与数据",
            points: [
              "本地优先存储与端到端加密：默认纯本地存储，数据保存在浏览器 IndexedDB 与本地数据库中，也可按需开启云端增量同步；支持自定义个人密钥独立开关传输加密与落盘加密。",
              "备份、导出与监控：可设定时自动备份，一键导出可直接导入 Notion 与 Obsidian 的标准化数据包；同时提供后台活跃定时任务状态与管理员运行日志。",
            ],
          },
        ],
      },
      {
        id: "tips",
        badge: "效率技巧",
        shortLabel: "效率技巧",
        title: "全局效率小技巧",
        subtitle: "三个顺手细节，让日常编织节奏更丝滑",
        ctaLabel: "回到日程安排",
        ctaAction: () => switchView("today"),
        icon: `<svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"><path d="M11.2 2.5L4.8 11h5l-1 6.5L15.2 9h-5l1-6.5Z"/></svg>`,
        sections: [
          {
            heading: "顺手技巧",
            points: [
              "右上角 AI 队列：计划生成、OKR 提炼、日程重排与周期复盘全部在后台异步运行，切换页面不中断，随时点右上角查看进展、采纳或重试失败任务。",
              "自定义对话快捷指令：在对话模式欢迎页点击「自定义快捷按钮」，可按日、周、月、年维度保存最常用的开场指令，下次一键发送。",
              "沉浸画布与快捷返回：在文档详情页按 Esc 键即可推拉返回会话；点击左侧导航顶部折叠按钮可将侧栏收为左上角悬浮图标，获得更宽阔的工作画布。",
            ],
          },
        ],
      },
    ];
  }

  function renderGuideView() {
    const modules = buildGuideModules();
    const container = document.getElementById("view-container");
    if (!container) return;

    const renderModulesHtml = (filterId) => {
      const list = filterId === "all" ? modules : modules.filter((m) => m.id === filterId);
      return list
        .map(
          (mod) => `
        <section class="guide-mod-card glass-panel" id="guide-mod-${escapeHtml(mod.id)}">
          <div class="guide-mod-head">
            <div class="guide-mod-head-left">
              <span class="guide-mod-icon" aria-hidden="true">${mod.icon}</span>
              <div>
                <div class="guide-mod-title-row">
                  <h2 class="guide-mod-title">${escapeHtml(mod.title)}</h2>
                  <span class="badge badge-draft">${escapeHtml(mod.badge)}</span>
                </div>
                <p class="guide-mod-sub">${escapeHtml(mod.subtitle)}</p>
              </div>
            </div>
            <button type="button" class="btn btn-sm guide-mod-cta" data-guide-cta="${escapeHtml(mod.id)}">${escapeHtml(mod.ctaLabel)} →</button>
          </div>
          <div class="guide-mod-sections">
            ${mod.sections
              .map(
                (sec) => `
              <div class="guide-sec-box">
                <h3 class="guide-sec-heading">${escapeHtml(sec.heading)}</h3>
                <ul class="guide-sec-list">
                  ${sec.points.map((pt) => `<li>${escapeHtml(pt)}</li>`).join("")}
                </ul>
              </div>`
              )
              .join("")}
          </div>
        </section>`
        )
        .join("");
    };

    container.innerHTML = `
      <div class="notion-page-header">
        <div class="notion-page-title-row">
          <div>
            <h1 class="page-title">Clotho 使用指南</h1>
            <p class="page-sub">把想法，织进每一天的日程 · 按 8 大功能模块整理的完整手册，随时查阅、随点直达</p>
          </div>
        </div>
      </div>

      <div class="guide-quickstart-strip">
        <button type="button" class="guide-qs-pill" data-qs-action="models">
          <span class="guide-qs-num">01</span>
          <span class="guide-qs-copy"><strong>接入 AI 模型</strong><small>支持多厂商接入与 503 自动回退</small></span>
        </button>
        <button type="button" class="guide-qs-pill" data-qs-action="goals">
          <span class="guide-qs-num">02</span>
          <span class="guide-qs-copy"><strong>定下核心 OKR</strong><small>AI 协助拆解指标并提炼目标标签</small></span>
        </button>
        <button type="button" class="guide-qs-pill" data-qs-action="today">
          <span class="guide-qs-num">03</span>
          <span class="guide-qs-copy"><strong>编织今日日程</strong><small>精确与松散排布加上一键动态重排</small></span>
        </button>
      </div>

      <div class="guide-filter-bar" id="guide-filter-bar" role="tablist" aria-label="按模块筛选使用指南">
        <button type="button" class="chip-btn active" data-guide-filter="all" role="tab" aria-selected="true">全部模块</button>
        ${modules
          .map(
            (m) =>
              `<button type="button" class="chip-btn" data-guide-filter="${escapeHtml(m.id)}" role="tab" aria-selected="false">${escapeHtml(m.shortLabel || m.title)}</button>`
          )
          .join("")}
      </div>

      <div class="guide-handbook-list" id="guide-handbook-list">
        ${renderModulesHtml("all")}
      </div>
    `;

    const bindCtas = () => {
      const byId = Object.fromEntries(modules.map((m) => [m.id, m]));
      container.querySelectorAll("[data-guide-cta]").forEach((btn) => {
        btn.onclick = () => {
          const target = byId[btn.dataset.guideCta];
          if (target && typeof target.ctaAction === "function") target.ctaAction();
        };
      });
    };
    bindCtas();

    container.querySelectorAll("[data-qs-action]").forEach((btn) => {
      btn.onclick = () => {
        const act = btn.dataset.qsAction;
        if (act === "models") {
          state.settingsTab = "models";
          switchView("settings");
        } else if (act === "goals") {
          switchView("goals");
        } else {
          switchView("today");
        }
      };
    });

    container.querySelectorAll("#guide-filter-bar [data-guide-filter]").forEach((btn) => {
      btn.onclick = () => {
        const fid = btn.dataset.guideFilter || "all";
        container.querySelectorAll("#guide-filter-bar [data-guide-filter]").forEach((b) => {
          const isAct = b === btn;
          b.classList.toggle("active", isAct);
          b.setAttribute("aria-selected", isAct ? "true" : "false");
        });
        const listEl = document.getElementById("guide-handbook-list");
        if (listEl) {
          listEl.innerHTML = renderModulesHtml(fid);
          bindCtas();
          if (window.ClothoUI && typeof window.ClothoUI.applyViewBentoEffects === "function") {
            window.ClothoUI.applyViewBentoEffects(listEl, { stagger: true });
          }
        }
      };
    });
  }

  function openClothoGuideModal({ isFirstLogin = false } = {}) {
    openModal(`
      <div class="card-header">
        <h2 class="card-title">欢迎来到 Clotho ${isFirstLogin ? `<span class="badge badge-approved" style="margin-left:6px">首次使用</span>` : ""}</h2>
      </div>
      <p class="page-sub" style="margin:0 0 14px">把想法，织进每一天的日程。只需 3 步就能跑通属于你的 AI 个人规划工作流：</p>
      <div class="guide-welcome-list">
        <div class="guide-sec-box">
          <div class="guide-sec-heading">1. 接入主力 AI 模型</div>
          <p class="guide-card-desc">在「系统设置 → AI 模型管理」填入你的 API Key，支持 Gemini、OpenAI、DeepSeek、Claude 与本地 Ollama，推荐配置双模型自动兜底。</p>
        </div>
        <div class="guide-sec-box">
          <div class="guide-sec-heading">2. 写下目标并生成三档计划草案</div>
          <p class="guide-card-desc">支持传统模式直接填表，也可切换顶栏对话模式由 AI 用选择题帮你细化目标、评估现实负载并对比硬核、普通与休闲三档方案。</p>
        </div>
        <div class="guide-sec-box">
          <div class="guide-sec-heading">3. 灵活执行、动态重排与周期复盘</div>
          <p class="guide-card-desc">日程支持精确与松散时段、AI 一句话填表、双栏对比重排，打通 Notion、Obsidian 与苹果日历联动，并通过周期复盘自动回写 OKR。</p>
        </div>
      </div>
      <div class="guide-footer-bar">
        <button type="button" class="btn btn-sm" id="btn-welcome-full-guide">阅读完整使用指南</button>
        <div class="form-row">
          <button type="button" class="btn btn-primary btn-sm" id="btn-welcome-go-models">去配置 AI 模型 →</button>
          <button type="button" class="btn btn-ghost btn-sm" id="btn-guide-close">先逛逛</button>
        </div>
      </div>
    `, { closeOnBackdrop: true, wide: true });

    const fullBtn = document.getElementById("btn-welcome-full-guide");
    if (fullBtn) {
      fullBtn.onclick = () => {
        closeModal();
        switchView("guide");
      };
    }
    const goModels = document.getElementById("btn-welcome-go-models");
    if (goModels) {
      goModels.onclick = () => {
        closeModal();
        state.settingsTab = "models";
        switchView("settings");
      };
    }
    const gClose = document.getElementById("btn-guide-close");
    if (gClose) gClose.onclick = closeModal;
  }

  return {
    maybeShowFirstLoginGuide,
    openClothoGuideModal,
    renderGuideView,
  };
};
