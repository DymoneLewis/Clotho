/* Clotho — Interactive Onboarding & Feature Guide Modal */
window.ClothoGuide = function initClothoGuide(ctx) {
  const { escapeHtml } = window.ClothoAPI;
  const { openModal, closeModal } = window.ClothoUI;
  const { state, switchView } = ctx;

  function getGuideUserKey() {
    const p = state.userProfile;
    const raw = (p && (p.id || p.username)) || "default";
    return String(raw).trim().toLowerCase();
  }

  function getCompletedGuideSteps() {
    try {
      const raw = localStorage.getItem(`clotho_guide_steps_${getGuideUserKey()}`);
      const arr = raw ? JSON.parse(raw) : [];
      return Array.isArray(arr) ? arr : [];
    } catch {
      return [];
    }
  }

  function markGuideStepDone(stepId) {
    if (!stepId) return;
    const done = new Set(getCompletedGuideSteps());
    done.add(stepId);
    try {
      localStorage.setItem(`clotho_guide_steps_${getGuideUserKey()}`, JSON.stringify(Array.from(done)));
    } catch {}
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

  function buildGuideChapters() {
    return [
      {
        id: "models",
        shortLabel: "配置模型",
        title: "第一步：配置你的 AI 模型与自动回退",
        ctaLabel: "前往配置 AI 模型 →",
        animCaption: "模型调用链路：配密钥 → 跑主力 → 异常切备用",
        animHtml: `
          <div class="ga-box" style="align-items:center">
            <svg class="guide-flow-svg" viewBox="0 0 250 176" aria-hidden="true">
              <defs>
                <marker id="ga-arr" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse">
                  <path d="M 0 1 L 10 5 L 0 9 z" fill="var(--blue)" />
                </marker>
              </defs>
              <!-- Node 1 -->
              <rect x="26" y="8" width="198" height="36" rx="10" class="ga-node-seq3" style="animation-delay:0s" />
              <text x="125" y="24" text-anchor="middle" font-size="11.5" font-weight="600" fill="var(--text-strong)">① 选厂商并填入 API Key</text>
              <text x="125" y="38" text-anchor="middle" font-size="9.5" fill="var(--text)">弹窗内附各厂商指南与申请链接</text>

              <line x1="125" y1="44" x2="125" y2="68" stroke="var(--blue)" stroke-width="1.5" class="ga-sync-line" marker-end="url(#ga-arr)" />

              <!-- Node 2 -->
              <rect x="22" y="72" width="206" height="36" rx="10" class="ga-node-seq3" style="animation-delay:1.6s" />
              <text x="125" y="88" text-anchor="middle" font-size="11.5" font-weight="600" fill="var(--text-strong)">② 主力模型稳定响应</text>
              <text x="125" y="102" text-anchor="middle" font-size="9.5" fill="var(--text)">支持随时在顶栏热切换默认模型</text>

              <line x1="125" y1="108" x2="125" y2="132" stroke="var(--blue)" stroke-width="1.5" class="ga-sync-line" marker-end="url(#ga-arr)" />
              <rect x="78" y="113" width="94" height="14" rx="7" fill="var(--bg)" />
              <text x="125" y="123" text-anchor="middle" font-size="9.5" fill="var(--text-strong)">遇 503 自动回退</text>

              <!-- Node 3 -->
              <rect x="30" y="136" width="190" height="34" rx="10" class="ga-node-seq3" style="animation-delay:3.2s" />
              <text x="125" y="152" text-anchor="middle" font-size="11.5" font-weight="600" fill="var(--text-strong)">③ 备用模型无感接管</text>
              <text x="125" y="164" text-anchor="middle" font-size="9.5" fill="var(--text)">保障规划、排程与复盘持续不中断</text>
            </svg>
          </div>
        `,
        ctaAction: () => {
          state.settingsTab = "models";
          switchView("settings");
        },
        cards: [
          {
            title: "① 1 分钟接入主力 AI 模型",
            list: [
              "前往「设置 → AI 模型 → + 添加模型」，选择 OpenAI / Google Gemini / DeepSeek / Claude / OpenRouter 或本地 Ollama。",
              "弹窗内已集成对应厂商的配置指南（可折叠展开）与官方 API Key 申请直达链接，填完后点「测试连通」确认畅通。",
            ],
          },
          {
            title: "② 双交互模式随时切换（传统模式 / 对话模式）",
            list: [
              "点击顶部导航栏「传统 / 对话」开关或「设置 → 主题与外观」可一键切换交互模式。",
              "对话模式（Agent）专为低思考负担设计：目标与计划页转为 AI 对话选择题细化 + 现实负载体检，日程页聚合为时间轴 + 右下角悬浮球助手，复盘页提炼 30 秒简报并一键带入下周计划。",
            ],
          },
          {
            title: "③ 多模型热切换 + 故障自动兜底",
            list: [
              "建议配置 2 个模型（例如 Gemini + DeepSeek），并在模型路由中勾选「自动回退」，遇 503 高峰拥堵时自动无感切换。",
              "平时可随时点击右上角模型切换器秒切当前默认模型。",
            ],
          },
        ],
      },
      {
        id: "goals",
        shortLabel: "目标与草案",
        title: "第二步：制定 OKR 并由 AI 拆解计划草案",
        ctaLabel: "前往目标制定 →",
        animCaption: "目标落地闭环：定目标 → 拆 KR → 拟草案 → 落日程",
        animHtml: `
          <div class="ga-box" style="align-items:center">
            <svg class="guide-flow-svg" viewBox="0 0 250 178" aria-hidden="true">
              <defs>
                <marker id="ga-arr2" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse">
                  <path d="M 0 1 L 10 5 L 0 9 z" fill="var(--blue)" />
                </marker>
              </defs>
              <!-- Step 1: Objective -->
              <rect x="40" y="6" width="170" height="28" rx="9" class="ga-node-seq4" style="animation-delay:0s" />
              <text x="125" y="24" text-anchor="middle" font-size="11.5" font-weight="600" fill="var(--text-strong)">① Objective 核心目标</text>

              <path d="M100 34 L66 52 M150 34 L184 52" stroke="var(--blue)" stroke-width="1.35" class="ga-sync-line" fill="none" />

              <!-- Step 2: KR1 & KR2 -->
              <rect x="14" y="54" width="104" height="26" rx="8" class="ga-node-seq4" style="animation-delay:1.5s" />
              <text x="66" y="71" text-anchor="middle" font-size="10.5" font-weight="600" fill="var(--text-strong)">② KR 1 定量指标</text>
              <rect x="132" y="54" width="104" height="26" rx="8" class="ga-node-seq4" style="animation-delay:1.5s" />
              <text x="184" y="71" text-anchor="middle" font-size="10.5" font-weight="600" fill="var(--text-strong)">② KR 2 权重拆解</text>

              <path d="M66 80 L114 100 M184 80 L136 100" stroke="var(--blue)" stroke-width="1.35" class="ga-sync-line" fill="none" />

              <!-- Step 3: Plan Draft -->
              <rect x="26" y="102" width="198" height="28" rx="9" class="ga-node-seq4" style="animation-delay:3s" />
              <text x="125" y="120" text-anchor="middle" font-size="11" font-weight="600" fill="var(--text-strong)">③ AI 起草计划草案（审阅迭代）</text>

              <line x1="125" y1="130" x2="125" y2="146" stroke="var(--blue)" stroke-width="1.5" class="ga-sync-line" marker-end="url(#ga-arr2)" />

              <!-- Step 4: Daily Schedule -->
              <rect x="30" y="148" width="190" height="26" rx="9" class="ga-node-seq4" style="animation-delay:4.5s" />
              <text x="125" y="165" text-anchor="middle" font-size="11" font-weight="600" fill="var(--text-strong)">④ 采纳落盘 → 排入每日日程</text>
            </svg>
          </div>
        `,
        ctaAction: () => switchView("goals"),
        cards: [
          {
            title: "① AI 对话生成年度目标 + 一键逐层拆解 & 标签体系",
            list: [
              "在「目标制定」点击「AI 生成年度目标」，说一段话即可通过开放性选择题与 AI 迭代打磨年度 OKR，确定后支持一键拆解月度 OKR，月度也可一键拆解周度 OKR。",
              "若先建了周度 OKR 再补月度 OKR，可在未归类周度 OKR 上点击「关联月度 OKR」一键归类。",
              "系统为年度目标维护精简的「目标标签」（每年度上限 12 个，支持 AI 自动打标与补全历史标签、按关联 KR 数降序管理），月/周目标自动复用同年度标签。",
            ],
          },
          {
            title: "② 计划拟定：标签方形云图 + 三档推进方案卡片 Tab 对比",
            list: [
              "进入「计划拟定」，在「这次计划主要打算做什么呢？」方形云图中按重要度依次点选目标标签（标签下目标达成进度越低面积越大），并在下方 Markdown 富文本输入框补充约束。",
              "AI 每次自动产出「硬核 / 普通 / 休闲」三档对比方案，点选卡片 Tab 即可展开查看结构化的目标推进预测、预计达成时长与节奏说明，满意后按档采纳落盘。",
            ],
          },
        ],
      },
      {
        id: "schedule",
        shortLabel: "日程与重排",
        title: "第三步：高效打卡执行与突发动态重排",
        ctaLabel: "打开今日日程 →",
        animCaption: "突发插会/起晚时，保护 P0 任务并智能顺延其余事项",
        animHtml: `
          <div class="ga-box">
            <div class="ga-pill-row ga-urgent-drop">
              <span>突发：临时紧急插会 30m</span>
              <span>插入</span>
            </div>
            <div class="ga-pill-row ga-task-shift">
              <span>P0 核心开发任务</span>
              <span class="badge badge-approved">优先保护</span>
            </div>
            <div class="ga-pill-row ga-task-shift" style="opacity:0.78">
              <span>P2 常规整理任务</span>
              <span class="badge badge-P2">智能顺延</span>
            </div>
          </div>
        `,
        ctaAction: () => switchView("today"),
        cards: [
          {
            title: "① 完成打卡时顺手写 1 句「进展记录」",
            desc: "每项任务完成、中断或顺延时，简短记录客观产出（如“完成 3/5 接口联调”）。这些一手事实将直接驱动周/月/年复盘和 OKR 自动回写。",
          },
          {
            title: "② 空日程云图生成 & 突发动态重排 & 全量未完成队列",
            list: [
              "今日日程为空时，直接点选目标标签云图或用富文本/Markdown 输入想法，一键生成今日时间块；已有日程遇到突发变化时，智能重排自动保护进行中与 P0 任务。",
              "各模块页面顶部会实时展示当前模块全部未完成 AI 任务，历史生成结果可随时在右上角「AI 队列」查看与重试。",
            ],
          },
        ],
      },
      {
        id: "review",
        shortLabel: "复盘与生态",
        title: "第四步：图表化周期复盘 & 外部生态留痕",
        ctaLabel: "前往周期复盘 →",
        animCaption: "复盘自动回写 OKR，并一键留痕至 Notion / Obsidian / 日历",
        animHtml: `
          <div class="ga-box" style="align-items:center">
            <svg width="240" height="132" viewBox="0 0 240 132" aria-hidden="true">
              <line x1="120" y1="66" x2="46" y2="28" stroke="var(--blue)" stroke-width="2" class="ga-sync-line" />
              <line x1="120" y1="66" x2="196" y2="28" stroke="#30d158" stroke-width="2" class="ga-sync-line" />
              <line x1="120" y1="66" x2="120" y2="112" stroke="#ff9f0a" stroke-width="2" class="ga-sync-line" />
              <rect x="86" y="48" width="68" height="36" rx="10" fill="var(--callout-blue-bg)" stroke="var(--blue)" stroke-width="1.5" />
              <text x="120" y="70" text-anchor="middle" font-size="12" font-weight="700" fill="var(--text-strong)">Clotho</text>
              <rect x="12" y="10" width="68" height="28" rx="8" fill="var(--surface)" stroke="var(--border)" />
              <text x="46" y="28" text-anchor="middle" font-size="11" fill="var(--text-strong)">Notion</text>
              <rect x="158" y="10" width="74" height="28" rx="8" fill="var(--surface)" stroke="var(--border)" />
              <text x="195" y="28" text-anchor="middle" font-size="11" fill="var(--text-strong)">Obsidian</text>
              <rect x="76" y="98" width="88" height="28" rx="8" fill="var(--surface)" stroke="var(--border)" />
              <text x="120" y="116" text-anchor="middle" font-size="11" fill="var(--text-strong)">苹果日历</text>
            </svg>
          </div>
        `,
        ctaAction: () => switchView("reviews"),
        cards: [
          {
            title: "① 异步周期复盘：图表 / 纯文本双模式 + 吸底收起",
            list: [
              "点击生成周/月/年复盘后自动在后台运行并回写 OKR 进度；左侧历史复盘列表支持吸顶与无感切换。",
              "图表模式下提供两列 OKR 总览与两列 KR 评估手风琴卡片（KR 权重前置展示），展开较多记录时收起按钮自动吸附在页面底部方便随时收起。",
            ],
          },
          {
            title: "② Notion / Obsidian / 苹果日历三端留痕",
            desc: "进入「设置 → 生态联动」，每个系统卡片内都附有可折叠的详细留痕教程，按需启用即可打通个人知识库与日历。",
          },
        ],
      },
      {
        id: "theme",
        shortLabel: "主题与安全",
        title: "第五步：动态主题彩蛋、推送提醒与隐私加密",
        ctaLabel: "前往外观与安全设置 →",
        animCaption: "雪花/星星会落在卡片边缘堆叠，打字时欢快跃起抖落",
        animHtml: `
          <div class="ga-box" style="align-items:center">
            <svg width="240" height="130" viewBox="0 0 240 130" aria-hidden="true">
              <circle cx="52" cy="18" r="2.6" fill="var(--blue)" class="ga-flake" style="animation-delay:0s" />
              <circle cx="96" cy="12" r="2.2" fill="#e8d19b" class="ga-flake" style="animation-delay:0.6s" />
              <circle cx="144" cy="16" r="2.8" fill="var(--blue)" class="ga-flake" style="animation-delay:1.1s" />
              <circle cx="186" cy="10" r="2.0" fill="#e8d19b" class="ga-flake" style="animation-delay:1.7s" />
              <path d="M36 74 Q82 65 120 70 T204 74 L204 78 L36 78 Z" fill="var(--callout-blue-border)" />
              <rect x="34" y="76" width="172" height="44" rx="11" fill="var(--surface)" stroke="var(--border)" stroke-width="1.4" />
              <text x="120" y="96" text-anchor="middle" font-size="11.5" font-weight="600" fill="var(--text-strong)">星星 / 下雪液态玻璃</text>
              <text x="120" y="112" text-anchor="middle" font-size="10.5" fill="var(--text-muted)">AES-256 加密 · 定时热备份</text>
            </svg>
          </div>
        `,
        ctaAction: () => {
          state.settingsTab = "appearance";
          switchView("settings");
        },
        cards: [
          {
            title: "① 星星 / 下雪双动态主题（专属冰霜配色）",
            list: [
              "在「设置 → 主题与外观」可自由切换深浅色、液态玻璃透明度，以及「星星主题 / 下雪主题」（下雪主题配备专属冰霜浅蓝/深冬冰蓝配色）。",
              "雪花与星星会温柔地落在卡片上沿堆积，随着你打字输入会带位移跳起并逐渐抖落。",
            ],
          },
          {
            title: "② 全系统「废弃箱」防误删（默认保留 14 天）+ 加密热备份",
            list: [
              "日程、OKR 目标、计划草案、周期复盘与目标标签的删除操作均为「废弃」软删除，默认在「废弃箱」保留 14 天（支持自定义 1–90 天），期间随时可一键还原，超期自动清理。",
              "每个账号拥有独立 SQLite 数据库，支持自定义密文加密、每日定时热备份，以及一键导出 Notion / Obsidian 兼容 ZIP 包。",
            ],
          },
        ],
      },
    ];
  }

  function mountGuideInteractive(root, chapters, { isModal = false, initialIdx = 0 } = {}) {
    if (!root) return;
    let activeIdx = Math.max(0, Math.min(chapters.length - 1, initialIdx));

    const renderStep = (idx) => {
      activeIdx = Math.max(0, Math.min(chapters.length - 1, idx));
      const ch = chapters[activeIdx];
      const doneSet = new Set(getCompletedGuideSteps());
      const doneCount = chapters.filter((c) => doneSet.has(c.id)).length;

      const progPill = root.querySelector("#guide-progress-pill");
      if (progPill) {
        progPill.textContent =
          doneCount >= chapters.length
            ? `已全部完成 ${doneCount} / ${chapters.length} 步`
            : `引导进度：已完成 ${doneCount} / ${chapters.length} 步`;
      }

      const stepper = root.querySelector("#guide-stepper");
      if (stepper) {
        stepper.innerHTML = chapters
          .map((item, i) => {
            const isDone = doneSet.has(item.id);
            const isActive = i === activeIdx;
            return `
              <button type="button" class="guide-step-node ${isActive ? "is-active" : ""} ${isDone ? "is-done" : ""}" data-step-idx="${i}" role="tab" aria-selected="${isActive}">
                <span class="guide-step-circle">${isDone ? "✓" : i + 1}</span>
                <span class="guide-step-label">${escapeHtml(item.shortLabel)}</span>
              </button>
            `;
          })
          .join("");
        stepper.querySelectorAll("[data-step-idx]").forEach((btn) => {
          btn.onclick = () => renderStep(Number(btn.dataset.stepIdx));
        });
      }

      const animStage = root.querySelector("#guide-anim-stage");
      if (animStage) {
        animStage.innerHTML = `
          <div class="guide-anim-caption">${escapeHtml(ch.animCaption)}</div>
          ${ch.animHtml}
        `;
      }

      const panel = root.querySelector("#guide-chapter-panel");
      if (panel) {
        const isStepDone = doneSet.has(ch.id);
        panel.innerHTML = `
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-bottom:4px">
            <strong style="font-size:16px;color:var(--text-strong)">${escapeHtml(ch.title)}</strong>
            ${isStepDone ? `<span class="badge badge-done">✓ 已跟随执行</span>` : `<span class="badge badge-draft">待体验</span>`}
          </div>
          ${ch.cards
            .map(
              (card) => `
            <div class="guide-card">
              <div class="guide-card-title">${escapeHtml(card.title)}</div>
              ${card.desc ? `<p class="guide-card-desc">${escapeHtml(card.desc)}</p>` : ""}
              ${
                card.list
                  ? `<ul class="guide-card-list">${card.list.map((li) => `<li>${escapeHtml(li)}</li>`).join("")}</ul>`
                  : ""
              }
            </div>`
            )
            .join("")}
        `;
        panel.scrollTop = 0;
      }

      const prevBtn = root.querySelector("#btn-guide-prev");
      const nextBtn = root.querySelector("#btn-guide-next");
      if (prevBtn) {
        prevBtn.disabled = activeIdx === 0;
        prevBtn.onclick = () => renderStep(activeIdx - 1);
      }
      if (nextBtn) {
        nextBtn.disabled = activeIdx === chapters.length - 1;
        nextBtn.onclick = () => renderStep(activeIdx + 1);
      }

      const ctaBtn = root.querySelector("#btn-guide-cta");
      if (ctaBtn) {
        const isStepDone = doneSet.has(ch.id);
        ctaBtn.textContent = isStepDone ? `${ch.ctaLabel}（再次前往）` : ch.ctaLabel;
        ctaBtn.onclick = () => {
          markGuideStepDone(ch.id);
          if (isModal) closeModal();
          if (window.ClothoUI && window.ClothoUI.toast) {
            window.ClothoUI.toast(`✓ 已记录完成指南第 ${activeIdx + 1} 步「${ch.shortLabel}」`, "success");
          }
          ch.ctaAction();
        };
      }
    };

    renderStep(activeIdx);
  }

  function renderGuideView() {
    const chapters = buildGuideChapters();
    const completedInit = new Set(getCompletedGuideSteps());
    const firstUndone = chapters.find((c) => !completedInit.has(c.id));
    const initialIdx = firstUndone ? chapters.indexOf(firstUndone) : 0;

    const container = document.getElementById("view-container");
    if (!container) return;
    container.innerHTML = `
      <div class="notion-page-header">
        <div class="notion-page-title-row">
          <div>
            <h1 class="page-title">Clotho 使用指南</h1>
            <p class="page-sub">把想法，织进每一天的日程 · 按下面 5 步快速打通 AI 模型、OKR 计划、动态排程、周期复盘与生态安全全流程</p>
          </div>
          <span class="guide-progress-pill" id="guide-progress-pill">引导进度：已完成 0 / ${chapters.length} 步</span>
        </div>
      </div>
      <div class="glass-panel guide-page-panel" id="guide-page-root">
        <div class="guide-stepper" id="guide-stepper" role="tablist"></div>
        <div class="guide-body-grid is-full-page">
          <div class="guide-anim-stage" id="guide-anim-stage"></div>
          <div class="guide-chapter-panel is-full-page" id="guide-chapter-panel"></div>
        </div>
        <div class="guide-footer-bar">
          <div class="form-row">
            <button type="button" class="btn btn-sm" id="btn-guide-prev">← 上一步</button>
            <button type="button" class="btn btn-sm" id="btn-guide-next">下一步 →</button>
          </div>
          <div class="form-row">
            <button type="button" class="btn btn-primary btn-sm" id="btn-guide-cta"></button>
          </div>
        </div>
      </div>
    `;
    mountGuideInteractive(container, chapters, { isModal: false, initialIdx });
  }

  function openClothoGuideModal({ isFirstLogin = false } = {}) {
    const chapters = buildGuideChapters();
    const completedInit = new Set(getCompletedGuideSteps());
    const firstUndone = chapters.find((c) => !completedInit.has(c.id));
    const initialIdx = firstUndone ? chapters.indexOf(firstUndone) : 0;

    openModal(`
      <div class="card-header">
        <h2 class="card-title">Clotho食用指南${isFirstLogin ? ` <span class="badge badge-approved" style="margin-left:6px">欢迎首次使用</span>` : ""}</h2>
      </div>
      <div class="guide-modal-top-meta">
        <p class="guide-modal-intro">按下面 5 步快速打通 <strong>AI 模型 → OKR 计划 → 日程重排 → 周期复盘 → 生态与安全</strong> 全流程，点击每步底部按钮前往配置时将自动记录你的完成进度：</p>
        <span class="guide-progress-pill" id="guide-progress-pill">已完成 0 / ${chapters.length} 步</span>
      </div>
      <div class="guide-stepper" id="guide-stepper" role="tablist"></div>
      <div class="guide-body-grid">
        <div class="guide-anim-stage" id="guide-anim-stage"></div>
        <div class="guide-chapter-panel" id="guide-chapter-panel"></div>
      </div>
      <div class="guide-footer-bar">
        <div class="form-row">
          <button type="button" class="btn btn-sm" id="btn-guide-prev">← 上一步</button>
          <button type="button" class="btn btn-sm" id="btn-guide-next">下一步 →</button>
        </div>
        <div class="form-row">
          <button type="button" class="btn btn-primary btn-sm" id="btn-guide-cta"></button>
          <button type="button" class="btn btn-ghost btn-sm" id="btn-guide-close">稍后再看</button>
        </div>
      </div>
    `, { closeOnBackdrop: true, xl: true });

    const dialog = document.getElementById("modal-dialog");
    mountGuideInteractive(dialog, chapters, { isModal: true, initialIdx });
    const gClose = document.getElementById("btn-guide-close");
    if (gClose) gClose.onclick = closeModal;
  }

  return {
    maybeShowFirstLoginGuide,
    openClothoGuideModal,
    renderGuideView,
    markGuideStepDone,
  };
};
