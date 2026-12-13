/* Clotho — User-Centric Modular Handbook & First-Run Welcome */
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
        badge: "核心上手",
        title: "双交互模式与 AI 模型引擎",
        subtitle: "先选顺手的交互方式、配好模型，Clotho 就能陪你把想法织进每一天",
        ctaLabel: "前往配置 AI 模型",
        ctaAction: () => {
          state.settingsTab = "models";
          switchView("settings");
        },
        icon: `<svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"><path d="M10 2.5l1.6 4.4 4.4 1.6-4.4 1.6L10 14.5l-1.6-4.4L4 8.5l4.4-1.6L10 2.5Z"/><path d="M15.4 13.4l.7 1.9 1.9.7-1.9.7-.7 1.9-.7-1.9-1.9-.7 1.9-.7.7-1.9Z"/></svg>`,
        sections: [
          {
            heading: "传统模式 vs 对话模式：随时按状态切换",
            points: [
              "顶栏左上角的「传统 / 对话」开关支持随时秒切，数据完全互通。",
              "传统模式：表单与信息密度高，适合目标清晰、想快速手动编辑与纵览全局时使用。",
              "对话模式（Agent）：低思考负担设计——目标和计划页支持 AI 提问与选择题细化，自动做现实负载体检；日程页聚焦「当前这一件」票据卡片与右下角水池悬浮球。",
            ],
          },
          {
            heading: "1 分钟接入 AI 模型 + 503 自动兜底",
            points: [
              "前往「系统设置 → AI 模型管理 → + 添加模型」，支持 OpenAI、Google Gemini、DeepSeek、Claude、OpenRouter 与本地 Ollama，弹窗内置各厂商申请指南与直达链接。",
              "建议配置 2 个模型（如主力 Gemini + 备用 DeepSeek）并开启自动回退；遇上游高峰 503 拥堵时自动无感切换，平时也可在右上角模型栏一键热切。",
            ],
          },
        ],
      },
      {
        id: "today",
        badge: "每日执行",
        title: "日程安排与动态重排",
        subtitle: "从精确时刻到松散时段，突发打断也能一键重排不慌乱",
        ctaLabel: "打开日程安排",
        ctaAction: () => switchView("today"),
        icon: `<svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="14" height="13" rx="2.5"/><path d="M3 8h14M6.8 2.2v2.6M13.2 2.2v2.6"/></svg>`,
        sections: [
          {
            heading: "三种排布方式 + AI 一句话建日程",
            points: [
              "精确时段：指定具体起止时刻与提醒；时间轴视图自动多列排布，重叠日程互不遮挡。",
              "松散时段：不想精确到分钟？选「上午 / 下午 / 晚间」并列出几件想做的事，时段结束点「快速结算」勾选完成项，未完自动顺延明天。",
              "AI 一句话填表：在「新建日程任务」顶部输入自然语言（如“明天下午2点到4点评审会，P0高优，锁定时段，每周重复”），点击「AI 填充」自动填好所有字段。",
            ],
          },
          {
            heading: "周期性定点日程、动态重排与悬浮球",
            points: [
              "重复周期支持按钮直选「不重复 / 每天 / 工作日 / 每周末 / 每周」，固定习惯自动定时出现在日程清单中。",
              "突发起晚、临时插队或状态不佳时，使用动态重排（传统模式展开助手，对话模式点右下角液态玻璃水池悬浮球）重新编排；已开启「锁定时间块」开关的会议不会被挪动。",
              "悬浮球内水位线随今日完成率实时上升；对话模式顶部的票据式聚焦卡片在点击「做完了」后会以检票撕开动效清爽收尾。",
            ],
          },
        ],
      },
      {
        id: "goals",
        badge: "方向锚定",
        title: "目标制定与标签云图（OKR）",
        subtitle: "把模糊想法拆成可量化的年 / 月 / 周 OKR，并用标签串联所有执行",
        ctaLabel: "前往目标制定",
        ctaAction: () => switchView("goals"),
        icon: `<svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"><circle cx="10" cy="10" r="7.2"/><circle cx="10" cy="10" r="3.4"/><circle cx="10" cy="10" r="0.9" fill="currentColor" stroke="none"/></svg>`,
        sections: [
          {
            heading: "年 → 月 → 周三级拆解与 AI 辅助梳理",
            points: [
              "只需写下你的模糊想法，AI 会通过开放式选择题帮你明确衡量标准与权重，生成年度目标后支持一键拆解为月度目标。",
              "若先定了周目标后补月目标，可在目标页使用「一键关联月度 KR」自动归类对齐，保证进度层层汇总不掉链。",
            ],
          },
          {
            heading: "目标标签体系与关键词云图",
            points: [
              "每个年度最多维护 12 个精炼标签（如「画画」「身体健康」），新建年目标自动提炼，月/周目标自动复用；老数据也可在「目标标签」弹窗中一键 AI 补全。",
              "在新建计划或排今日日程时，系统会根据标签达成率生成方形关键词云图——进度越落后方块越大，按优先顺序点选即可告诉 AI 这次重点推进什么。",
            ],
          },
        ],
      },
      {
        id: "drafts",
        badge: "节奏规划",
        title: "计划拟定与三档推进方案",
        subtitle: "硬核 / 普通 / 休闲三档透明对比，先看预期进展与风险再落盘",
        ctaLabel: "前往计划拟定",
        ctaAction: () => switchView("drafts"),
        icon: `<svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"><path d="M4.5 2.8h7.5l3.5 3.5V16a1.2 1.2 0 0 1-1.2 1.2h-9.8A1.2 1.2 0 0 1 3.3 16V4a1.2 1.2 0 0 1 1.2-1.2Z"/><path d="M11.6 2.8v3.8h3.8M6.5 10.2h7M6.5 13.4h4.5"/></svg>`,
        sections: [
          {
            heading: "三档方案对比与风险评估",
            points: [
              "每次起草计划，AI 会同步给出「硬核模式」「普通模式」「休闲模式」三档方案，一目了然对比每档的方案说明、预计达成时长（含按期达成风险评估）与目标推进预测 XP 进度条。",
              "结构化日程清单按计划周期自动分组展示（日计划按上午/下午/晚上，周计划按周一~周日，月计划按周，年计划按月），点击正文右上角图标可在计划文档与任务清单间无缝切换。",
            ],
          },
          {
            heading: "多轮审阅修订与异步 AI 队列",
            points: [
              "对草案有调整意见时，传统模式可在底部留言让 AI 修订为下一版本（v2 / v3），对话模式直接继续发消息即可迭代；满意后再点击「采纳并落盘」写入日程。",
              "所有 AI 耗时生成（计划草案、复盘、动态重排、OKR 提炼）均在后台异步运行，随时点顶栏「AI 队列」查看实时进度或重试失败任务。",
            ],
          },
        ],
      },
      {
        id: "analytics",
        badge: "复盘闭环",
        title: "执行看板与周期复盘",
        subtitle: "用客观执行数据照见真实节奏，让每一周都比上一周更顺手",
        ctaLabel: "查看执行看板",
        ctaAction: () => switchView("dashboard"),
        icon: `<svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"><path d="M3.5 16.5V10.5M7.8 16.5V6.5M12.2 16.5V8.8M16.5 16.5V4"/></svg>`,
        sections: [
          {
            heading: "执行看板：多周期趋势与重排归因",
            points: [
              "支持按日 / 周 / 月 / 年自由切换周期，实时统计总完成率、P0 守护率、专注时长、状态构成与延期原因分布。",
              "清晰量化每一次动态重排的触发场景、紧急插队次数与拆分续做记录，帮你定位真正的效率瓶颈。",
            ],
          },
          {
            heading: "周期复盘：30 秒速览 + OKR 自动回写",
            points: [
              "复盘支持「图表模式 / 纯文本」双视图，顶部提供 30 秒速览（做得最好 / 最大卡点 / 下周微调），点击按钮可直接将复盘洞察带入下周计划起草。",
              "系统基于客观完成记录自动评估每条 KR 并回写目标进度，以两列折叠卡片和双段进度条直观呈现回写前后变化。",
            ],
          },
        ],
      },
      {
        id: "eco",
        badge: "联动与安全",
        title: "生态联动、主题外观与数据安全",
        subtitle: "打通你常用的笔记与日历工具，私有数据加密留痕不怕误删",
        ctaLabel: "打开系统设置",
        ctaAction: () => {
          state.settingsTab = "notion";
          switchView("settings");
        },
        icon: `<svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"><rect x="3.5" y="8.5" width="13" height="8.5" rx="2"/><path d="M6.5 8.5V6a3.5 3.5 0 1 1 7 0v2.5"/></svg>`,
        sections: [
          {
            heading: "Notion / Obsidian / 苹果日历多端联动",
            points: [
              "在「系统设置 → 生态联动」中按需开启 Notion（一键建 5 库 + Calendar）、Obsidian（URI 直写 / 目录直写 / Vault 包导出）与苹果日历（iCalendar 实时订阅 / CalDAV）。",
              "新建或编辑日程时，直接在弹窗底部点选要同步的第三方应用按钮即可，未配置的应用会自动置灰提示。",
            ],
          },
          {
            heading: "外观定制、废弃箱与加密热备份",
            points: [
              "支持浅色 / 深色主题、星空 / 下雪 / 关闭动态背景、Liquid Glass 开关与透明度微调，以及简中 / 繁中 / 英语 / 日语四语言切换。",
              "全系统删除均进入左侧导航「废弃箱」（默认保留 14 天，支持随时查看详情并一键还原）；在「安全与数据」中可配置自定义密文加密、每日定时热备份、ZIP 数据导出及查看后台活跃定时任务。",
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
            <p class="page-sub">把想法，织进每一天的日程 · 按功能模块整理的完整手册，随时查阅、随点直达</p>
          </div>
        </div>
      </div>

      <div class="guide-quickstart-strip">
        <button type="button" class="guide-qs-pill" data-qs-action="models">
          <span class="guide-qs-num">01</span>
          <span class="guide-qs-copy"><strong>接入 AI 模型</strong><small>支持多厂商 + 503 自动回退</small></span>
        </button>
        <button type="button" class="guide-qs-pill" data-qs-action="goals">
          <span class="guide-qs-num">02</span>
          <span class="guide-qs-copy"><strong>定下核心 OKR</strong><small>AI 帮拆指标并提炼目标标签</small></span>
        </button>
        <button type="button" class="guide-qs-pill" data-qs-action="today">
          <span class="guide-qs-num">03</span>
          <span class="guide-qs-copy"><strong>编织今日日程</strong><small>精确 / 松散排布 + 一键动态重排</small></span>
        </button>
      </div>

      <div class="guide-filter-bar" id="guide-filter-bar" role="tablist" aria-label="按模块筛选使用指南">
        <button type="button" class="chip-btn active" data-guide-filter="all" role="tab" aria-selected="true">全部模块 (${modules.length})</button>
        ${modules
          .map(
            (m) =>
              `<button type="button" class="chip-btn" data-guide-filter="${escapeHtml(m.id)}" role="tab" aria-selected="false">${escapeHtml(m.badge)} · ${escapeHtml(m.title.split("与")[0])}</button>`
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
          <p class="guide-card-desc">在「系统设置 → AI 模型管理」填入你的 API Key（支持 Gemini / OpenAI / DeepSeek / Claude / Ollama），推荐配双模型自动兜底。</p>
        </div>
        <div class="guide-sec-box">
          <div class="guide-sec-heading">2. 写下目标并生成三档计划草案</div>
          <p class="guide-card-desc">支持「传统模式」直接填表，或切换顶栏「对话模式」由 AI 用选择题帮你细化目标、评估现实负载并对比硬核 / 普通 / 休闲三档方案。</p>
        </div>
        <div class="guide-sec-box">
          <div class="guide-sec-heading">3. 灵活执行、动态重排与周期复盘</div>
          <p class="guide-card-desc">日程支持精确与松散时段、AI 一句话填表、多端联动（Notion / Obsidian / 苹果日历）以及周期客观复盘自动回写 OKR。</p>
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
