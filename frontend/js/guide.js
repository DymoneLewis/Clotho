/* Clotho — Diataxis & Plain-Language Modular Handbook & First-Run Welcome (v114) */
window.ClothoGuide = function initClothoGuide(ctx) {
  const { escapeHtml } = window.ClothoAPI;
  const { openModal, closeModal } = window.ClothoUI;
  const { state, switchView } = ctx;

  function renderRichText(text) {
    return escapeHtml(String(text || "")).replace(
      /\*\*([^*]+)\*\*/g,
      '<strong class="guide-ui-term">$1</strong>'
    );
  }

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
        title: "选对交互模式，接通 AI 模型",
        subtitle: "先选顺手的操作方式，再接上 AI 模型，就能用 Clotho 规划每一天",
        ctaLabel: "去配置 AI 模型",
        ctaAction: () => {
          state.settingsTab = "models";
          switchView("settings");
        },
        icon: `<svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"><path d="M10 2.5l1.6 4.4 4.4 1.6-4.4 1.6L10 14.5l-1.6-4.4L4 8.5l4.4-1.6L10 2.5Z"/><path d="M15.4 13.4l.7 1.9 1.9.7-1.9.7-.7 1.9-.7-1.9-1.9-.7 1.9-.7.7-1.9Z"/></svg>`,
        sections: [
          {
            heading: "两种模式怎么选",
            lead: "顶栏左上角有 **传统** 与 **对话** 切换开关，系统默认进入 **传统** 模式，两种模式数据完全互通：",
            ordered: false,
            items: [
              {
                term: "对话模式",
                desc: "像聊天一样说出想法。当你还没理清思路时，Clotho 用选择题帮你拆目标、定计划、调日程。页面右侧的书签悬停看完整标题，点一下向左翻出详情页，点 **返回会话** 或按 Esc 回到对话。",
              },
              {
                term: "传统模式",
                desc: "所有表单、时间轴、看板与文档直接展开。当你目标已经清楚、习惯自己动手细调时，这种模式信息更直观。",
              },
            ],
          },
          {
            heading: "3 步接通 AI 模型",
            lead: "使用 AI 规划和动态重排前，先按下面步骤完成配置：",
            ordered: true,
            items: [
              "打开 **系统设置**，在 **AI 模型管理** 点右上角 **+ 添加模型**。",
              "选一家常用厂商，例如 OpenAI、Google Gemini、DeepSeek、Anthropic Claude、OpenRouter，或自定义 OpenAI 兼容接口与本地 Ollama，按弹窗指引获取并填入 API 密钥后保存。",
              "点卡片上的 **测试连通**，看到连通成功提示即可开始使用。担心单家服务拥堵时，再添一个备用模型，勾选允许自动回退并点 **保存路由配置**；就算上游 AI 暂时不可用，日程重排也会切到本地规则引擎，照样排出不撞时间的日程。",
            ],
          },
        ],
      },
      {
        id: "today",
        badge: "模块一",
        shortLabel: "日程安排",
        title: "日程安排",
        subtitle: "管理今天的每一项任务，临时有变化时随时重排",
        ctaLabel: "打开日程安排",
        ctaAction: () => switchView("today"),
        icon: `<svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="14" height="13" rx="2.5"/><path d="M3 8h14M6.8 2.2v2.6M13.2 2.2v2.6"/></svg>`,
        sections: [
          {
            heading: "它能帮你做什么",
            lead: "这一页汇总今天的执行清单、计时工具与重排对比：",
            ordered: false,
            items: [
              {
                term: "列表与多列时间轴",
                desc: "列表与时间轴视图随时切换。同一时段有两件事时，时间轴自动并排显示不遮挡，并标出当前时间线。",
              },
              {
                term: "三种排布方式",
                desc: "支持精确到分钟的时间块与锁定防挪动、只定上午下午晚间的松散时段，以及按每天、工作日、每周末、每周自动重复的固定日程。",
              },
              {
                term: "一句话建任务与双栏重排",
                desc: "新建任务弹窗顶部输入一句话，AI 自动帮你填好标题、时间与时长。重排时日程区一分为二，左旧右新，你可以整套选，也可以两边挑着混搭。",
              },
              {
                term: "系统自检与习惯转正",
                desc: "双栏对比顶部有可折叠的 **系统自检与记忆生效** 提示条，列出本次生效的个人习惯与冲突修正。同类废弃原因填写 2 次以上时，系统弹出卡片询问是否记成长期习惯。",
              },
              {
                term: "粒子专注时钟与版本回退",
                desc: "顶部票据卡点 **✦ 粒子专注** 可开正计时、倒计时或番茄钟，结束写一句感想自动更新进度；点 **做完了** 会撕开票据收尾。每次重排留存历史版本随时可退回，右下角悬浮球水位随今日完成度上升。",
              },
            ],
          },
          {
            heading: "日常怎么用",
            lead: "按一天的执行节奏，参考以下做法：",
            ordered: true,
            items: [
              "早上醒来还没排日程时，在 **对话** 模式说一句今天想先做什么、几点有会，或在 **传统** 模式点选标签云图并输入变化提交，对比双栏方案后采纳。",
              "准备开工时，点顶部票据卡的 **✦ 粒子专注** 进入计时。半路有急事插队，直接告诉 Clotho，系统会截断当前任务并把剩余部分拆分续做。",
              "晚上收尾时，松散时段任务点 **快速结算** 勾选完成项，未完成事项点延期图标顺延到明天。",
            ],
          },
        ],
      },
      {
        id: "drafts",
        badge: "模块二",
        shortLabel: "计划拟定",
        title: "计划拟定",
        subtitle: "把年、月、周、日的计划串成一条线，一次对比三种节奏",
        ctaLabel: "打开计划拟定",
        ctaAction: () => switchView("drafts"),
        icon: `<svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"><path d="M4.5 2.8h7.5l3.5 3.5V16a1.2 1.2 0 0 1-1.2 1.2h-9.8A1.2 1.2 0 0 1 3.3 16V4a1.2 1.2 0 0 1 1.2-1.2Z"/><path d="M11.6 2.8v3.8h3.8M6.5 10.2h7M6.5 13.4h4.5"/></svg>`,
        sections: [
          {
            heading: "它能帮你做什么",
            lead: "生成计划前，Clotho 会先读取上级已采纳计划、活跃目标缺口、近 7 天重排记录与长期习惯：",
            ordered: false,
            items: [
              {
                term: "目标标签云图",
                desc: "把对应周期的目标浓缩成方形标签块。进度越落后的标签块越大，按你想优先推进的顺序点选就能定调，补充输入框支持加粗、高亮与列表排版。",
              },
              {
                term: "三档推进方案对比",
                desc: "一次产出硬核、普通、休闲三套方案。点开任意一档，可查看方案节奏、预计达成时长、按期完成风险，以及用色段标出当前进度与预计增量的目标进度条。",
              },
              {
                term: "文档与清单互切",
                desc: "正文右上角点 **切换成结构化任务清单** 或 **切换成计划文档**，清单按上午下午晚间、周一到周日或按周按月自动分组。",
              },
              {
                term: "现实负载体检与微挑战",
                desc: "在 **对话** 模式拟定计划时，系统先给出近 7 天真实投入体检，防止排得过满；采纳后还能顺手领一个来自 **成长档案** 的微挑战热身。",
              },
            ],
          },
          {
            heading: "怎么制定下一周期计划",
            lead: "以周日晚制定下周计划为例：",
            ordered: true,
            items: [
              "进入 **计划拟定**，先将计划周期选为周计划。",
              "在 **对话** 模式直接说出下周重点并回答选择题，或在 **传统** 模式点选标签云图、填好特别要求后提交。",
              "等待右上角 **AI 队列** 生成完成，横向对比硬核、普通、休闲三档的预期推进，选中最贴合状态的一档采纳。",
              "如果方案不符合预期，点废弃并写下原因，后续生成会自动避开这类安排。",
            ],
          },
        ],
      },
      {
        id: "goals",
        badge: "模块三",
        shortLabel: "目标制定",
        title: "目标制定",
        subtitle: "把模糊想法拆成看得见进度的年、月、周目标",
        ctaLabel: "打开目标制定",
        ctaAction: () => switchView("goals"),
        icon: `<svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"><circle cx="10" cy="10" r="7.2"/><circle cx="10" cy="10" r="3.4"/><circle cx="10" cy="10" r="0.9" fill="currentColor" stroke="none"/></svg>`,
        sections: [
          {
            heading: "它能帮你做什么",
            lead: "Clotho 用目标与关键结果管理长期方向，界面上写作 OKR 与 KR：",
            ordered: false,
            items: [
              {
                term: "对话共创目标",
                desc: "不知道怎么量化时，用大白话说出愿望，例如今年想系统学画画或坚持健身，AI 会用选择题帮你明确衡量标准与每条关键结果的权重。",
              },
              {
                term: "年度拆月度与周度归类",
                desc: "定好年度目标后可直接拆出月度目标与关键结果。如果先写了周目标、后面才补月目标，点周目标卡片上的 **关联月度 OKR** 再点 **一键关联**，进度会自动向上汇总。",
              },
              {
                term: "年度目标标签",
                desc: "每年最多维护 12 个精炼标签，建年目标时自动提炼，月与周目标自动复用。点顶部 **目标标签** 可改名、管理或让 AI 为历史目标补全标签，同时驱动计划云图与成长档案技能树。",
              },
            ],
          },
          {
            heading: "怎么搭建你的目标体系",
            lead: "第一次梳理目标时，按从大到小的顺序操作最清晰：",
            ordered: true,
            items: [
              "进入 **目标制定**，在 **对话** 模式点 **+ 新建目标对话**，或在 **传统** 模式点 **AI 生成年度目标**，聊出 2 到 4 个年度核心目标与具体验收标准。",
              "采纳年度目标后，在卡片上拆解出本月的重点目标，把长期方向落到这个月。",
              "如果有尚未归类的周目标，点卡片上的 **关联月度 OKR** 把它归入对应的月度目标。",
            ],
          },
        ],
      },
      {
        id: "dashboard",
        badge: "模块四",
        shortLabel: "执行看板",
        title: "执行看板",
        subtitle: "用直观图表汇总执行情况，看清自己真实的完成节奏",
        ctaLabel: "打开执行看板",
        ctaAction: () => switchView("dashboard"),
        icon: `<svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"><path d="M3.5 16.5V10.5M7.8 16.5V6.5M12.2 16.5V8.8M16.5 16.5V4"/></svg>`,
        sections: [
          {
            heading: "它能帮你做什么",
            lead: "看板中的每项数字都来自你真实的任务打卡与重排记录：",
            ordered: false,
            items: [
              {
                term: "按日、周、月、年切换",
                desc: "顶部可切换到任意历史周期，也能直接回到当前周期。",
              },
              {
                term: "核心执行指标",
                desc: "集中展示总完成率、最高优先级任务也就是界面上标为 P0 的达成率、顺延率，以及累计专注时长。",
              },
              {
                term: "趋势与重排归因",
                desc: "每日趋势图同时展示完成件数与完成率曲线；下方汇总活跃目标进度，并列出本周期每一次延期、紧急插队、拆分与取消的原因。",
              },
            ],
          },
          {
            heading: "什么时候来看看板",
            lead: "不用每天花大量时间分析，抓准这两个节点即可：",
            ordered: false,
            items: [
              {
                term: "每晚睡前",
                desc: "看一眼今日完成率与 P0 达成率，确认今天的核心推进是否到位。",
              },
              {
                term: "周末复盘前",
                desc: "切到周或月视图，留意哪些时段最常延期或被打断，下一周期排计划时提前留出空档。",
              },
            ],
          },
        ],
      },
      {
        id: "reviews",
        badge: "模块五",
        shortLabel: "周期复盘",
        title: "周期复盘",
        subtitle: "用真实执行数据生成周、月、年复盘，并自动更新目标进度",
        ctaLabel: "打开周期复盘",
        ctaAction: () => switchView("reviews"),
        icon: `<svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"><rect x="3.5" y="2.8" width="13" height="14.4" rx="2"/><path d="M6.6 6.8h6.8M6.6 10h6.8M6.6 13.2h4.2"/></svg>`,
        sections: [
          {
            heading: "它能帮你做什么",
            lead: "复盘基于本周期已完成任务、专注记录与重排事件客观生成：",
            ordered: false,
            items: [
              {
                term: "图表与纯文本双视图",
                desc: "默认以图表模式呈现核心数据、目标评估与自动回写折叠卡；展开卡片能看到完整标题、进度条变化与回写依据，也可随时切到纯文本阅读。",
              },
              {
                term: "自动回写目标进度",
                desc: "复盘完成后，系统按真实成果把最新进度同步回对应的关键结果，减少手动核对。",
              },
              {
                term: "30 秒速览衔接下周",
                desc: "在 **对话** 模式下，复盘顶部额外展示 **30 秒速览**，提炼做得最好的 1 件事、最拖节奏的 1 个原因和下周期 1 个小动作；点 **带着这条去聊下周计划** 直接开启下一轮规划。",
              },
              {
                term: "后台定时复盘",
                desc: "可在 **系统设置** 的 **定时规划与复盘** 里设好自动生成周期，到点自动出报告。",
              },
            ],
          },
          {
            heading: "怎么完成一次周期复盘",
            lead: "每周末或月末按下面 3 步收尾：",
            ordered: true,
            items: [
              "进入 **周期复盘**，选好要总结的周、月或年周期并提交生成，右上角 **AI 队列** 会在后台运行。",
              "报告生成后，在图表模式下核对目标评估卡片里的自动回写进度是否符合实际情况。",
              "如正在使用 **对话** 模式，点顶部 **带着这条去聊下周计划**，把复盘结论直接带去排下一周期。",
            ],
          },
        ],
      },
      {
        id: "growth",
        badge: "模块六",
        shortLabel: "成长档案",
        title: "成长档案",
        subtitle: "按一万小时定律记录你在每个领域的真实积累，没有断签惩罚",
        ctaLabel: "打开成长档案",
        ctaAction: () => switchView("growth"),
        icon: `<svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"><path d="M10 2.6l2 4.6 5 .5-3.8 3.4 1.1 4.9L10 13.4 5.7 16l1.1-4.9L3 7.7l5-.5 2-4.6Z"/></svg>`,
        sections: [
          {
            heading: "它能帮你做什么",
            lead: "这里只奖励真实的专注时长与目标推进，全部记录仅保存在你的本地工作区：",
            ordered: false,
            items: [
              {
                term: "一万小时 6 阶技能树",
                desc: "按你的年度目标标签生成技能分支，依次跨越 2 小时、15 小时、200 小时、1000 小时、3500 小时与 10000 小时六个阶段。点 **AI 校准全部现实阶段** 可查看对应行业阶段与下一阶段差值。",
              },
              {
                term: "个人成就与传奇契约",
                desc: "本地成就图鉴按由易到难排列。点 **+ 立下传奇契约** 可自定义长期大挑战，最多同时进行 3 个，兑现后点亮专属纪念徽章。",
              },
              {
                term: "计划配套微挑战",
                desc: "每次生成计划后配套 3 个贴合当下目标的轻量小挑战，可按需领取、换一个或跳过，领取后自动加入今日日程。",
              },
            ],
          },
          {
            heading: "什么时候打开成长档案",
            lead: "把它当成长期积累的进度相册：",
            ordered: false,
            items: [
              {
                term: "感觉推进变慢时",
                desc: "进来查看各条分支已经累计的真实小时数与现实阶段定位，确认自己一直在稳步向前。",
              },
              {
                term: "想找一点小动力时",
                desc: "随手领一个微挑战热身，或立下一份属于自己的年度传奇契约。",
              },
            ],
          },
        ],
      },
      {
        id: "trash",
        badge: "模块七",
        shortLabel: "废弃箱",
        title: "废弃箱",
        subtitle: "删掉的内容先在这里暂存，默认保留 14 天，随时无损找回",
        ctaLabel: "打开废弃箱",
        ctaAction: () => switchView("trash"),
        icon: `<svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"><path d="M3.5 5.5h13M7.5 5.5V4a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1v1.5M5.2 5.5l.8 10.4a1.3 1.3 0 0 0 1.3 1.1h5.4a1.3 1.3 0 0 0 1.3-1.1l.8-10.4"/></svg>`,
        sections: [
          {
            heading: "它能帮你做什么",
            lead: "删除操作都会先移入这里，不会立刻丢失数据：",
            ordered: false,
            items: [
              {
                term: "覆盖 5 类核心数据",
                desc: "日程任务、目标 OKR、计划草案、复盘报告与目标标签删除后统一暂存在废弃箱。",
              },
              {
                term: "自定义保留时长",
                desc: "默认保留 14 天，可在页面顶部调整为 1 至 90 天；到期自动清理，也支持手动彻底清空。",
              },
              {
                term: "沉淀 AI 废弃原因",
                desc: "废弃 AI 计划草案或重排方案时填写的原因会被记录下来，后续排程时自动参考，少踩重复的坑。",
              },
            ],
          },
          {
            heading: "怎么找回误删内容",
            lead: "发现误删后，按下面两步还原：",
            ordered: true,
            items: [
              "从左侧导航进入 **废弃箱**，按数据类型筛选找到对应记录。",
              "点开预览确认内容无误，点还原按钮即可无损放回原处。",
            ],
          },
        ],
      },
      {
        id: "settings",
        badge: "模块八",
        shortLabel: "系统设置",
        title: "系统设置",
        subtitle: "按系统设置、用户信息、安全与数据三大分区整理，右侧配有目录可快速跳转",
        ctaLabel: "打开系统设置",
        ctaAction: () => {
          state.settingsTab = "system";
          switchView("settings");
        },
        icon: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/></svg>`,
        sections: [
          {
            heading: "系统设置",
            lead: "管理 AI 引擎、界面外观与外部联动：",
            ordered: false,
            items: [
              {
                term: "AI 模型管理",
                desc: "添加多家大模型、测试连通、指定主力模型与分场景路由回退。",
              },
              {
                term: "主题与外观",
                desc: "切换浅色、深色或跟随系统，选择星空、落雪或关闭动态背景，调节液态玻璃开关与透明度，切换简中、繁中、英语、日语。",
              },
              {
                term: "生态联动",
                desc: "接入 Notion、Obsidian 与苹果日历，每项联动内置折叠教程，左侧栏底部实时显示已联动的系统。",
              },
              {
                term: "定时规划与复盘",
                desc: "设置每周自动生成计划草案和自动复盘的固定时间。",
              },
              {
                term: "双端推送提醒",
                desc: "开启浏览器系统推送或填写 Bark 推送地址，并发送测试提醒验证。",
              },
            ],
          },
          {
            heading: "用户信息",
            lead: "管理个人账号、日常作息与长期偏好：",
            ordered: false,
            items: [
              {
                term: "个人信息与账号",
                desc: "修改头像、显示昵称与登录密码，自定义 Clotho 的沟通风格与规划原则。",
              },
              {
                term: "作息、时区与同步",
                desc: "设置所在时区、每天开工与收工时间、午休与晚休时段，以及自动拉取最新数据的频率。",
              },
              {
                term: "个人规划记忆",
                desc: "管理 Clotho 记住的路程缓冲、精力时段、最小时间块与作息禁忌。对话中提过一次的长期规则会自动记入，也支持从历史记录归纳或手动增删启停。",
              },
            ],
          },
          {
            heading: "安全与数据",
            lead: "掌控本地存储、端到端加密与数据备份：",
            ordered: false,
            items: [
              {
                term: "数据存储与云同步",
                desc: "默认纯本地存储，数据保存在本机浏览器与本地数据库中，需要多端同步时可按需开启云端增量同步。",
              },
              {
                term: "安全与加密",
                desc: "配置个人密钥，独立开关网络传输加密与数据库落盘加密。",
              },
              {
                term: "备份与导出",
                desc: "开启定时自动备份，或导出可直接导入 Notion 与 Obsidian 的标准化数据包。",
              },
              {
                term: "定时任务与日志",
                desc: "查看后台活跃定时任务的运行状态；管理员账号可额外查看系统运行日志。",
              },
            ],
          },
        ],
      },
      {
        id: "tips",
        badge: "效率技巧",
        shortLabel: "效率技巧",
        title: "全局效率小技巧",
        subtitle: "四个平时很顺手的小操作，帮你省下反复点选的时间",
        ctaLabel: "回到日程安排",
        ctaAction: () => switchView("today"),
        icon: `<svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"><path d="M11.2 2.5L4.8 11h5l-1 6.5L15.2 9h-5l1-6.5Z"/></svg>`,
        sections: [
          {
            heading: "顺手技巧",
            lead: "这些快捷入口在各个页面都能随时用：",
            ordered: false,
            items: [
              {
                term: "右上角 AI 队列",
                desc: "计划生成、目标提炼、日程重排和周期复盘都在后台运行，切到别的页面不会中断。点右上角 **AI 队列** 随时查看进展、采纳结果或重试失败任务。",
              },
              {
                term: "自定义对话快捷按钮",
                desc: "在 **对话** 模式欢迎页点 **自定义快捷按钮**，按日、周、月、年存好最常说的话，下次点一下直接发送。",
              },
              {
                term: "按 Esc 回到会话",
                desc: "在 **对话** 模式翻到右侧详情页看文档时，按键盘 Esc 键直接滑回聊天区。",
              },
              {
                term: "收起左侧栏腾出画布",
                desc: "点左侧导航顶部的收起图标，侧栏会缩成左上角悬浮图标，再点一次随时展开。",
              },
            ],
          },
        ],
      },
    ];
  }

  function renderSectionItems(sec) {
    const tag = sec.ordered ? "ol" : "ul";
    const cls = sec.ordered ? "guide-sec-steps" : "guide-sec-list";
    const rows = (sec.items || [])
      .map((item) => {
        if (typeof item === "string") {
          return `<li>${renderRichText(item)}</li>`;
        }
        return `<li><strong class="guide-sec-item-term">${escapeHtml(item.term)}</strong>：${renderRichText(item.desc)}</li>`;
      })
      .join("");
    return `<${tag} class="${cls}">${rows}</${tag}>`;
  }

  function renderGuideView() {
    const modules = buildGuideModules();
    const container = document.getElementById("view-container");
    if (!container) return;

    const renderModulesHtml = (filterId) => {
      const list = filterId === "all" ? modules : modules.filter((m) => m.id === filterId);
      return list
        .map((mod) => {
          const secCount = (mod.sections || []).length;
          const colClass = secCount === 1 ? " cols-1" : secCount === 3 ? " cols-3" : "";
          return `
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
          <div class="guide-mod-sections${colClass}">
            ${mod.sections
              .map(
                (sec) => `
              <div class="guide-sec-box">
                <h3 class="guide-sec-heading">${escapeHtml(sec.heading)}</h3>
                ${sec.lead ? `<p class="guide-sec-lead">${renderRichText(sec.lead)}</p>` : ""}
                ${renderSectionItems(sec)}
              </div>`
              )
              .join("")}
          </div>
        </section>`;
        })
        .join("");
    };

    container.innerHTML = `
      <div class="notion-page-header">
        <div class="notion-page-title-row">
          <div>
            <h1 class="page-title">Clotho 使用指南</h1>
            <p class="page-sub">面向日常使用 Clotho 规划目标与日程的你。第一次打开，先按顶部 3 步完成初始配置；平时遇到具体操作，按下方模块直接查阅。</p>
          </div>
        </div>
      </div>

      <div class="guide-quickstart-strip" aria-label="新手三步上手">
        <button type="button" class="guide-qs-pill" data-qs-action="models">
          <span class="guide-qs-num">01</span>
          <span class="guide-qs-copy"><strong>接通 AI 模型</strong><small>填好密钥并测试连通，一个连不上时可自动切备用</small></span>
        </button>
        <button type="button" class="guide-qs-pill" data-qs-action="goals">
          <span class="guide-qs-num">02</span>
          <span class="guide-qs-copy"><strong>定下今年目标</strong><small>用大白话说出想做的事，拆成能衡量进度的关键结果</small></span>
        </button>
        <button type="button" class="guide-qs-pill" data-qs-action="today">
          <span class="guide-qs-num">03</span>
          <span class="guide-qs-copy"><strong>排好今天日程</strong><small>选好今日安排，临时有变随时双栏对比重排</small></span>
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
      <p class="page-sub" style="margin:0 0 14px">把想法，织进每一天的日程。按下面 3 步完成初始配置，就能开始安排今天：</p>
      <div class="guide-welcome-list">
        <div class="guide-sec-box">
          <div class="guide-sec-heading">1. 接通一个 AI 模型</div>
          <p class="guide-card-desc">${renderRichText("打开 **系统设置** 的 **AI 模型管理**，点 **+ 添加模型** 填入厂商密钥并点 **测试连通**，看到连通成功提示即可开始。")}</p>
        </div>
        <div class="guide-sec-box">
          <div class="guide-sec-heading">2. 写下大目标并定好计划</div>
          <p class="guide-card-desc">${renderRichText("在 **目标制定** 用大白话说出想做的事，拆成可衡量的关键结果；再去 **计划拟定** 对比硬核、普通、休闲三档方案，挑一套采纳。")}</p>
        </div>
        <div class="guide-sec-box">
          <div class="guide-sec-heading">3. 排好今天并随时微调</div>
          <p class="guide-card-desc">${renderRichText("进入 **日程安排** 开始第一项任务，临时有变随时让 Clotho 双栏重排；周末打开 **周期复盘**，系统按真实完成情况自动更新目标进度。")}</p>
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
