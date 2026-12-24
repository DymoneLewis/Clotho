/* Clotho — Agent Conversational Workspace, Edge Folder TOC, 3D Page Flip & SSE Streaming */
window.ClothoAgentUI = function initClothoAgentUI(ctx) {
  const { request, requestStream, escapeHtml, renderMarkdown } = window.ClothoAPI;
  const {
    LEVEL_CN,
    PACING_MODE_META,
    showConfirmDialog,
    showDiscardReasonDialog,
    openModal,
    closeModal,
    toast,
    getTimeGreeting,
    defaultPeriodForAgentLevel,
    renderThreeModeTabsHtml,
    groupDraftTasksByGranularity,
    splitDraftTitleAndSubtitle,
    splitTaskTagAndTitle,
  } = window.ClothoUI;
  const {
    state,
    isNavStale,
    switchView,
    renderTodayView,
    renderDraftsView,
    renderGoalsView,
    renderReviewsView,
    renderScheduleTimelineHtml,
    renderTaskRow,
    bindTaskRowEvents,
    openProgressNoteModal,
    updateTimelineNowIndicator,
    openCreateTaskModal,
    renderDraftDetailHtml,
    bindDraftDetailEvents,
    renderOkrCard,
    bindGoalCardEvents,
    openGoalModal,
    reviewFloatBridge,
    syncStarfieldCompletion,
    todayStr,
    openFocusLauncher,
    launchFocusClockDirect,
    notifyGrowthEvents,
  } = ctx;

  const AGENT_MOD_META = {
    today: {
      railTitle: "日程对话",
      docLabel: "今日日程",
      defaultLevel: "day",
      levelOptions: ["day"],
      welcomeSub: "直接告诉我你刚起床、状态有变或临时插了事，我来帮你梳理今天的节奏；右侧边缘书签可随时翻页查看完整时间轴。",
      placeholder: "例如：我刚醒，帮我按现在的时间重新排一下今天（Enter 发送，Shift+Enter 换行）…",
      icebreakers: [
        { title: "我刚醒，重新排一下今天", text: "我刚起床，帮我按现在的时间把今天的日程重新理顺一下，别排太紧。" },
        { title: "今天状态一般，想轻装上阵", text: "今天精力不太够，帮我看看哪些是今天必须保底的，其余先温和往后挪一挪。" },
        { title: "下午临时多了个会", text: "下午 3 点临时插入一个 1 小时的会，帮我把冲突的安排重新顺一下。" },
        { title: "清理之前延期的任务", text: "帮我看看最近有哪些顺延没做完的事情，挑最紧要的穿插进今天吧。" },
      ],
    },
    drafts: {
      railTitle: "计划对话",
      docLabel: "计划草案",
      defaultLevel: "week",
      levelOptions: ["day", "week", "month", "year"],
      welcomeSub: "告诉我你最近想推的事或者哪天比较忙，我帮你结合现有目标出三档方案；右侧边缘书签可随时查阅最新计划。",
      placeholder: "说说这段时间想重点做什么、或者哪天比较忙（支持 Markdown，Enter 发送）…",
      icebreakersByLevel: {
        day: [
          { title: "按当前精力排好今天", text: "帮我结合活跃目标和今天实际状态，排一份节奏舒服的今日时间块清单。" },
          { title: "高能上午 + 轻松下午", text: "今天上午精力最好，把最重要的 P0 放上午深度推进，下午留给沟通和收尾。" },
          { title: "半天临时占满后的精简日计划", text: "今天有临时事务占了半天，帮我挑最核心的 1–2 件事出硬核、普通、休闲三档日计划。" },
          { title: "提前为明天打一份清爽草稿", text: "结合今天没做完的事项和本周 OKR，提前帮我排好明天的三档时间安排。" },
        ],
        week: [
          { title: "优先拉齐本周落后的 OKR", text: "帮我排一下这周的计划吧，优先把进度落后的目标往前推一推，每天别塞太满。" },
          { title: "留足缓冲的抗打断周计划", text: "最近总有突发状况插进来，帮我排一份留有空档、不容易崩的弹性周计划。" },
          { title: "工作日轻量 + 周末集中推进", text: "工作日每天只有 1–2 小时可自由支配，周末能投入半天，按这个节奏帮我拆解周计划。" },
          { title: "从拖延中温和重启本周", text: "前几天落下了不少任务，想先用最轻松的节奏把本周推进感找回来。" },
        ],
        month: [
          { title: "把本月里程碑拆到 4 周", text: "帮我把本月的几个核心目标拆成 4 周可验收的阶段交付物和清晰截止节点。" },
          { title: "兼顾主业忙碌与个人成长", text: "这个月工作项目比较忙，但不想丢下运动和个人学习，帮我做一份不焦虑的月度分配。" },
          { title: "本月冲刺与减法取舍", text: "帮我盘点本月各目标进度，标出必须保底冲刺的 P0 和可以主动延后的低优项。" },
          { title: "基于上月执行率做月度三档规划", text: "结合上个月的真实完成情况，给我出硬核、普通、休闲三档本月推进计划。" },
        ],
        year: [
          { title: "年度 Q1–Q4 四季度路线图", text: "帮我把今年的年度目标按四个季度拆成清晰里程碑，确保每个季度都有可见产出。" },
          { title: "工作 / 健康 / 个人技能全年平衡", text: "今年想同时兼顾职业跃迁、身体健康和长期技能积累，帮我规划全年的节奏重点。" },
          { title: "年度大方向做减法与聚焦", text: "今年想做的事情太多，帮我筛选出最值得押注的 3 条主线并排定年度推进顺序。" },
          { title: "长期技能一万小时年度蓄力", text: "我想在今年为核心领域打下扎实基础，帮我估算全年可投入小时数并拆出月度里程碑。" },
        ],
      },
      icebreakers: [
        { title: "先帮我把这周的节奏理一理", text: "帮我排一下这周的计划吧，优先把进度落后的目标往前推一推，每天别塞太满。" },
        { title: "最近老被临时事情打断", text: "最近总有突发状况插进来，帮我排一份留有空档、不容易崩的周计划。" },
        { title: "帮我排一下明天的安排", text: "明天想踏实搞定最重要的一两件事，帮我出硬核、普通、休闲三档让我挑一个。" },
        { title: "前几天拖延了，想轻松重启", text: "前几天落下了不少任务，有点焦虑，想先用最轻松的节奏把状态找回来。" },
      ],
    },
    goals: {
      railTitle: "目标对话",
      docLabel: "目标 OKR",
      defaultLevel: "year",
      levelOptions: ["year", "month", "week"],
      welcomeSub: "不用自己凑标准模板，随便说说你的想法，我用选择题帮你理清量化指标；右侧书签默认展示你的年度目标，随时查阅。",
      placeholder: "想到什么目标或方向随便聊聊就行（支持 Markdown，Enter 发送）…",
      icebreakersByLevel: {
        year: [
          { title: "工作、副业和健康都想顾上", text: "今年工作想再进一步，也想坚持运动和学点新东西，但老觉得时间不够分，帮我定一份靠谱的年度目标。" },
          { title: "把模糊愿景梳理成年度 OKR", text: "我脑子里有今年大概想做的方向，你问我几道选择题帮我梳理成可量化的年度 OKR 吧。" },
          { title: "年度想做的太多，帮我做减法", text: "每年列一堆目标最后都坚持不下来，帮我看看今年哪些必须聚焦、哪些先放放。" },
          { title: "下班后 1 小时的全年成长目标", text: "工作日只有晚上 1 小时，周末能抽半天，想稳稳拿下一门核心技能，帮我定年度指标。" },
        ],
        month: [
          { title: "从年度目标拆出本月核心 KR", text: "结合我现有的年度目标，帮我拆出这个月最值得推进的 2–3 个月度关键结果。" },
          { title: "这个月想集中突破一件事", text: "这个月不想摊子铺太大，想集中精力啃下一块硬骨头，帮我定清月度验收标准。" },
          { title: "忙碌月份的轻量保底目标", text: "这个月临时事务和出差比较多，帮我定一份不焦虑、能稳稳达成的月度保底目标。" },
          { title: "补齐上月落后的目标进度", text: "上个月有几个 KR 进度落后了，帮我看看这个月该怎么重新定目标权重。" },
        ],
        week: [
          { title: "把月度目标拆成本周小里程碑", text: "帮我承接当前月度目标，定出这周结束时能清晰验收的 2–3 个周度目标。" },
          { title: "本周先破零启动一个拖延项", text: "有一件事拖了好久一直没开张，帮我定一个门槛极低、这周必能迈出第一步的周目标。" },
          { title: "本周精力有限，只保最关键指标", text: "这周状态一般，帮我只保留 1–2 个高权重周度 KR，把其余指标先降档。" },
          { title: "给本周定一个清晰交付物", text: "我希望这周日复盘时能看到实实在在的产出，帮我把想法量化成明确的周度交付指标。" },
        ],
      },
      icebreakers: [
        { title: "工作、副业和健康都想顾上", text: "今年工作想再进一步，也想坚持运动和学点新东西，但老觉得时间不够分，不知道怎么定目标靠谱。" },
        { title: "心里有个模糊想法，帮我理清楚", text: "我脑子里有个大概想做的方向，但不知道怎么拆成每月能看得到进展的小目标，你问我几道题帮我梳理下吧。" },
        { title: "想做的太多，帮我做做减法", text: "我每次列一堆计划最后都坚持不下来，帮我看看哪些先做、哪些先放放，别排太满。" },
        { title: "每天只有下班后 1 小时", text: "工作日只有晚上大概 1 小时，周末能多抽半天，想稳稳学完一门新技能。" },
      ],
    },
    reviews: {
      railTitle: "复盘对话",
      docLabel: "周期复盘",
      defaultLevel: "week",
      levelOptions: ["week", "month", "year"],
      welcomeSub: "随口聊聊这阵子做得顺的地方和卡点，我结合真实完成数据帮你提炼改进动作；右侧书签可随时查看最新复盘报告。",
      placeholder: "聊聊这周哪些事推进得最顺、或者哪里老被拖延打断（Enter 发送）…",
      icebreakersByLevel: {
        week: [
          { title: "复盘一下这周的真实节奏", text: "结合我这周的完成情况，帮我总结一下哪些目标推得不错、哪些节奏偏紧了。" },
          { title: "找出老是顺延的卡点", text: "最近总有几项任务反复顺延，帮我一起分析一下是时间估少了还是排得太密？" },
          { title: "给下周提 3 条落地微调建议", text: "基于这周的执行体验，给下周的计划安排提 2–3 条最容易落地的微调建议吧。" },
          { title: "盘点本周专注投入与产出比", text: "看看这周我的专注时长主要花在了哪些标签上，有没有偏离高优 KR？" },
        ],
        month: [
          { title: "核对本月 OKR 达成全景", text: "帮我过一遍这个月各个核心目标的达成情况，看看哪些需要冲刺、哪些该做减法。" },
          { title: "复盘本月高频重排与打断规律", text: "汇总我这个月动态重排和顺延的原因，看看哪些规律可以沉淀为长期排程习惯。" },
          { title: "总结本月最顺手的工作节奏", text: "分析这个月完成率最高的几天有什么共同点，帮我把好节奏复制到下个月。" },
          { title: "为下月制定策略调整清单", text: "基于这个月的完成率和精力感受，帮我起草下个月的核心改进策略。" },
        ],
        year: [
          { title: "年度成长轨迹与核心成就盘点", text: "结合今年的 OKR 进度和专注时长，帮我梳理今年最有价值的突破与里程碑。" },
          { title: "复盘年度目标偏差与精力分配", text: "看看今年哪些领域投入最多、哪些目标长期停滞，帮我做一次诚实的年度复盘。" },
          { title: "提炼可延续到明年的个人 SOP", text: "从今年一年的执行与重排记录中，帮我总结 3–5 条最适合我的个人时间管理原则。" },
          { title: "为明年定调与优先级重排", text: "结合今年的执行体验，帮我聊聊明年哪些方向值得加码、哪些应该果断舍弃。" },
        ],
      },
      icebreakers: [
        { title: "复盘一下这周的真实节奏", text: "结合我这周的完成情况，帮我总结一下哪些目标推得不错、哪些节奏偏紧了。" },
        { title: "找出老是顺延的卡点", text: "最近总有几项任务反复顺延，帮我一起分析一下是时间估少了还是排得太密？" },
        { title: "聊聊下周该怎么调整", text: "基于这周的执行体验，给下周的计划安排提 2–3 条最容易落地的微调建议吧。" },
        { title: "核对一下本月 OKR 进展", text: "帮我过一遍这个月各个核心目标的达成情况，看看哪些需要冲刺、哪些该做减法。" },
      ],
    },
  };

  // =========================================================================
  //  Agent Conversational Workspace (Goals & Drafts in "对话模式")
  // =========================================================================

  const CUSTOM_PROMPTS_STORAGE_KEY = "clotho_agent_custom_prompts_v1";

  function _loadCustomQuickPromptsMap() {
    const fromSettings = (state.appSettings && state.appSettings.agent_quick_prompts) || null;
    if (fromSettings && typeof fromSettings === "object" && Object.keys(fromSettings).length) {
      return fromSettings;
    }
    try {
      const raw = localStorage.getItem(CUSTOM_PROMPTS_STORAGE_KEY);
      const parsed = raw ? JSON.parse(raw) : {};
      return parsed && typeof parsed === "object" ? parsed : {};
    } catch {
      return {};
    }
  }

  async function _saveCustomQuickPromptsMap(mapObj) {
    const clean = mapObj && typeof mapObj === "object" ? mapObj : {};
    try {
      localStorage.setItem(CUSTOM_PROMPTS_STORAGE_KEY, JSON.stringify(clean));
    } catch {}
    if (!state.appSettings) state.appSettings = {};
    state.appSettings.agent_quick_prompts = clean;
    try {
      await request("/api/settings", {
        method: "PUT",
        body: JSON.stringify({ agent_quick_prompts: clean }),
      });
    } catch {}
  }

  function _getDefaultIcebreakersFor(moduleName, level) {
    const modMeta = AGENT_MOD_META[moduleName] || AGENT_MOD_META.drafts;
    if (modMeta.icebreakersByLevel && modMeta.icebreakersByLevel[level]) {
      return modMeta.icebreakersByLevel[level];
    }
    return modMeta.icebreakers || [];
  }

  function _getIcebreakersFor(moduleName, level) {
    const key = `${moduleName}:${level}`;
    const customMap = _loadCustomQuickPromptsMap();
    const customList = customMap[key];
    if (Array.isArray(customList) && customList.length) {
      return customList;
    }
    return _getDefaultIcebreakersFor(moduleName, level);
  }

  function _renderIcebreakerGridInnerHtml(items) {
    return (items || [])
      .map(
        (item) => `
      <button type="button" class="agent-icebreaker-card" data-icebreaker="${escapeHtml(item.text || "")}">
        <span class="agent-icebreaker-title">${escapeHtml(item.title || "")}</span>
        <span class="agent-icebreaker-desc">${escapeHtml(item.text || "")}</span>
      </button>`
      )
      .join("");
  }

  function _renderMomentumChipsInnerHtml(items) {
    return (items || [])
      .map(
        (item) => `
      <button type="button" class="momentum-quick-chip" data-icebreaker="${escapeHtml(item.text || "")}" title="${escapeHtml(item.text || "")}">
        <span>${escapeHtml(item.title || "")}</span>
      </button>`
      )
      .join("");
  }

  let _momentumClockTimer = null;
  function _stopMomentumClock() {
    if (_momentumClockTimer) {
      clearInterval(_momentumClockTimer);
      _momentumClockTimer = null;
    }
  }
  function _formatMomentumTime(dt = new Date()) {
    return `${String(dt.getHours()).padStart(2, "0")}:${String(dt.getMinutes()).padStart(2, "0")}`;
  }
  function _startMomentumClock(mountEl, userName) {
    _stopMomentumClock();
    const tick = () => {
      const clockEl = mountEl && mountEl.querySelector("[data-momentum-clock]");
      const greetEl = mountEl && mountEl.querySelector("[data-momentum-greeting]");
      if (!clockEl || !document.body.contains(clockEl)) {
        _stopMomentumClock();
        return;
      }
      const nowText = _formatMomentumTime(new Date());
      clockEl.textContent = nowText;
      clockEl.setAttribute("data-ch", nowText);
      if (greetEl) {
        greetEl.textContent = `${getTimeGreeting()}，${userName}`;
      }
    };
    tick();
    _momentumClockTimer = setInterval(tick, 1000);
  }

  function _hideTopbarHistoryBtn() {
    const btn = document.getElementById("topbar-agent-history-btn");
    if (!btn) return;
    btn.classList.add("hidden");
    btn.classList.remove("is-active");
    btn.setAttribute("aria-expanded", "false");
    btn.onclick = null;
  }

  function _syncTopbarHistoryBtn(sessionsCount, isOpen, onToggle) {
    const btn = document.getElementById("topbar-agent-history-btn");
    const countEl = document.getElementById("topbar-agent-history-count");
    if (!btn) return;
    btn.classList.remove("hidden");
    btn.classList.toggle("is-active", Boolean(isOpen));
    btn.setAttribute("aria-expanded", isOpen ? "true" : "false");
    btn.setAttribute("title", `历史聊天记录 (${sessionsCount})`);
    btn.setAttribute("aria-label", `历史聊天记录 (${sessionsCount})`);
    if (countEl) {
      if (sessionsCount > 0) {
        countEl.textContent = sessionsCount > 99 ? "99+" : String(sessionsCount);
        countEl.classList.remove("hidden");
      } else {
        countEl.textContent = "0";
        countEl.classList.add("hidden");
      }
    }
    btn.onclick = typeof onToggle === "function" ? onToggle : null;
  }

  function openCustomizeQuickPromptsModal(moduleName, level, onSaved) {
    const modMeta = AGENT_MOD_META[moduleName] || AGENT_MOD_META.drafts;
    const scopeSuffix = moduleName === "goals" ? "目标" : moduleName === "reviews" ? "复盘" : moduleName === "today" ? "日程" : "计划";
    const scopeLabel = `${modMeta.railTitle} · ${LEVEL_CN[level] || ""}${scopeSuffix}`;
    const key = `${moduleName}:${level}`;
    const currentItems = _getIcebreakersFor(moduleName, level).map((x) => ({
      title: String(x.title || ""),
      text: String(x.text || ""),
    }));

    const renderRows = (list) =>
      list
        .map(
          (item, idx) => `
        <div class="agent-qp-edit-row" data-qp-idx="${idx}">
          <div class="agent-qp-edit-fields">
            <input type="text" class="input agent-qp-title" value="${escapeHtml(item.title)}" placeholder="快捷按钮标题（例如：按精力排好今天）" maxlength="32" />
            <textarea class="textarea agent-qp-text" rows="2" placeholder="点击后自动发送给 Clotho 的完整提示词…">${escapeHtml(item.text)}</textarea>
          </div>
          <button type="button" class="ghost-icon-btn agent-qp-del" data-qp-del="${idx}" title="删除这条快捷按钮" aria-label="删除">
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M3.5 4.5h9M6 4.5V3.2h4v1.3M4.8 4.5l.6 8.3h5.2l.6-8.3"/></svg>
          </button>
        </div>`
        )
        .join("");

    let draftList = currentItems.slice();

    const mountModalContent = () => {
      openModal(
        `
        <div class="card-header">
          <div>
            <h2 class="card-title">自定义快捷按钮</h2>
            <p class="page-sub" style="margin:3px 0 0">当前范围：${escapeHtml(scopeLabel)}（支持按日 / 周 / 月 / 年分别定制）</p>
          </div>
        </div>
        <div class="agent-qp-modal-list" id="agent-qp-modal-list">
          ${renderRows(draftList)}
        </div>
        <div class="form-row" style="justify-content:space-between;margin-top:14px;flex-wrap:wrap;gap:8px">
          <div class="form-row" style="gap:8px">
            <button type="button" class="btn btn-sm" id="btn-qp-add">+ 新增快捷按钮</button>
            <button type="button" class="btn btn-ghost btn-sm" id="btn-qp-reset">恢复默认推荐</button>
          </div>
          <div class="form-row" style="gap:8px">
            <button type="button" class="btn btn-sm" id="btn-qp-cancel">取消</button>
            <button type="button" class="btn btn-primary btn-sm" id="btn-qp-save">保存自定义</button>
          </div>
        </div>
      `,
        { wide: true }
      );

      const syncDraftFromDom = () => {
        const rows = Array.from(document.querySelectorAll("#agent-qp-modal-list .agent-qp-edit-row"));
        draftList = rows.map((r) => ({
          title: (r.querySelector(".agent-qp-title")?.value || "").trim(),
          text: (r.querySelector(".agent-qp-text")?.value || "").trim(),
        }));
      };

      document.querySelectorAll("#agent-qp-modal-list .agent-qp-del").forEach((btn) => {
        btn.onclick = () => {
          syncDraftFromDom();
          const i = Number(btn.dataset.qpDel);
          draftList.splice(i, 1);
          mountModalContent();
        };
      });

      document.getElementById("btn-qp-add").onclick = () => {
        syncDraftFromDom();
        if (draftList.length >= 8) {
          toast("单个维度最多保留 8 个快捷按钮", "error");
          return;
        }
        draftList.push({ title: "", text: "" });
        mountModalContent();
        const inputs = document.querySelectorAll("#agent-qp-modal-list .agent-qp-title");
        if (inputs.length) inputs[inputs.length - 1].focus();
      };

      document.getElementById("btn-qp-reset").onclick = async () => {
        const customMap = Object.assign({}, _loadCustomQuickPromptsMap());
        delete customMap[key];
        await _saveCustomQuickPromptsMap(customMap);
        closeModal();
        toast(`已恢复「${scopeLabel}」默认快捷按钮`, "success");
        if (typeof onSaved === "function") onSaved();
      };

      document.getElementById("btn-qp-cancel").onclick = () => closeModal();

      document.getElementById("btn-qp-save").onclick = async () => {
        syncDraftFromDom();
        const valid = draftList.filter((x) => x.title && x.text);
        if (!valid.length) {
          toast("请至少填写一条包含标题与内容的快捷按钮", "error");
          return;
        }
        const customMap = Object.assign({}, _loadCustomQuickPromptsMap());
        customMap[key] = valid;
        await _saveCustomQuickPromptsMap(customMap);
        closeModal();
        toast(`已保存「${scopeLabel}」的 ${valid.length} 条自定义快捷按钮`, "success");
        if (typeof onSaved === "function") onSaved();
      };
    };

    mountModalContent();
  }

  function getCurrentUserDisplayName() {
    const p = state.userProfile || {};
    return String(p.display_name || p.username || "朋友").trim() || "朋友";
  }

  function renderDetectedMemoriesHtml(meta) {
    const mems = Array.isArray(meta && meta.detected_memories) ? meta.detected_memories : [];
    if (!mems.length) return "";
    return `
      <div class="agent-memory-pills-wrap">
        ${mems
          .map(
            (mem) => `
          <div class="agent-memory-pill" data-mem-pill="${escapeHtml(mem.id)}">
            <span class="agent-memory-pill-text">✦ ${mem.action === "updated" ? "已更新长期习惯" : "已记住长期习惯"}：<strong>${escapeHtml(mem.rule_text || "")}</strong></span>
            <div class="agent-memory-pill-actions">
              <button type="button" class="btn btn-ghost btn-sm" data-mem-revoke="${escapeHtml(mem.id)}">仅本次生效</button>
            </div>
          </div>`
          )
          .join("")}
      </div>
    `;
  }

  function renderAgentCompanionCardHtml(meta, session, isLatestMsg) {
    const card = meta && meta.companion_card;
    if (!card || !card.type) return "";

    if (card.type === "reschedule_applied") {
      const kept = Array.isArray(card.kept_tasks) ? card.kept_tasks : [];
      const over = Array.isArray(card.overflow_tasks) ? card.overflow_tasks : [];
      const appMems = Array.isArray(card.applied_memories) ? card.applied_memories : [];
      const nextT = card.next_task || null;
      return `
        <div class="agent-draft-card companion-card">
          <div class="agent-draft-head">
            <div>
              <div class="agent-draft-kicker">日程已自动更新 · v${escapeHtml(String(card.version_num || 1))} (${escapeHtml(card.label || "动态重排")})</div>
              <h3 class="agent-draft-title">${escapeHtml(card.target_date || "今日")} 最新排期（${kept.length} 项）</h3>
            </div>
            <div class="form-row" style="gap:6px">
              ${
                card.prev_version_id
                  ? `<button type="button" class="btn btn-ghost btn-sm" data-comp-undo-ver="${escapeHtml(card.prev_version_id)}" data-comp-prev-num="${escapeHtml(String(card.prev_version_num || 1))}">撤销回 v${escapeHtml(String(card.prev_version_num || 1))}</button>`
                  : ""
              }
              <span class="badge badge-approved">已生效</span>
            </div>
          </div>
          ${
            appMems.length
              ? `<div class="companion-mem-strip">已自动套用 ${appMems.length} 条个人习惯：${appMems.map((m) => escapeHtml(m.rule_text)).join(" · ")}</div>`
              : ""
          }
          <div class="agent-tl-group-rows" style="margin-top:8px">
            ${kept
              .map((t) => {
                const slot = t.start_time && t.end_time ? `${t.start_time}–${t.end_time}` : `${t.duration_minutes || 30}m`;
                const p = String(t.priority || "P1").toUpperCase();
                return `
                  <div class="agent-tl-row">
                    <span class="agent-tl-time">${escapeHtml(slot)}</span>
                    <span class="badge badge-${p}">${escapeHtml(p)}</span>
                    <span class="agent-tl-title">${escapeHtml(t.title || "")}</span>
                    ${t.is_locked ? `<span class="badge badge-draft">已锁定</span>` : ""}
                  </div>`;
              })
              .join("")}
          </div>
          ${
            over.length
              ? `<div class="companion-overflow-note">温和顺延 ${over.length} 项：${over.map((o) => escapeHtml(o.title)).join("、")}</div>`
              : ""
          }
          ${
            nextT
              ? `<div class="agent-draft-footer">
                   <span class="agent-draft-hint">准备好先推「${escapeHtml(nextT.title)}」了吗？</span>
                   <button type="button" class="btn btn-primary btn-sm" data-comp-open-focus="${escapeHtml(nextT.id)}" data-comp-focus-title="${escapeHtml(nextT.title)}" data-comp-focus-dur="${escapeHtml(String(nextT.duration_minutes || 25))}">开启专注时钟</button>
                 </div>`
              : ""
          }
        </div>
      `;
    }

    if (card.type === "reschedule_confirm") {
      const reasons = Array.isArray(card.risk_reasons) ? card.risk_reasons : [];
      const kept = Array.isArray(card.kept_tasks) ? card.kept_tasks : [];
      return `
        <div class="agent-draft-card companion-card is-high-risk">
          <div class="agent-draft-head">
            <div>
              <div class="agent-draft-kicker">方案 C 风险拦截 · 需你确认</div>
              <h3 class="agent-draft-title">本次重排将影响关键日程，确认应用吗？</h3>
            </div>
            <span class="badge badge-P0">高影响变更</span>
          </div>
          <ul class="companion-risk-list">
            ${reasons.map((r) => `<li>${escapeHtml(r)}</li>`).join("")}
          </ul>
          <div class="agent-tl-group-rows" style="margin-top:8px">
            ${kept
              .map((t) => {
                const slot = t.start_time && t.end_time ? `${t.start_time}–${t.end_time}` : "待定";
                return `<div class="agent-tl-row"><span class="agent-tl-time">${escapeHtml(slot)}</span><span class="badge badge-${escapeHtml(String(t.priority || "P1").toUpperCase())}">${escapeHtml(t.priority || "P1")}</span><span class="agent-tl-title">${escapeHtml(t.title || "")}</span></div>`;
              })
              .join("")}
          </div>
          ${
            isLatestMsg && session
              ? `<div class="agent-draft-footer">
                   <span class="agent-draft-hint">确认后会存为新版本，随时仍可回滚</span>
                   <button type="button" class="btn btn-danger btn-sm" data-comp-discard-resched="${escapeHtml(session.id)}">废弃此方案</button>
                  <button type="button" class="btn btn-primary btn-sm" data-comp-confirm-resched="${escapeHtml(session.id)}">确认并应用重排</button>
                 </div>`
              : ""
          }
        </div>
      `;
    }

    if (card.type === "focus_started") {
      const t = card.task || {};
      const silk = card.silk || {};
      return `
        <div class="agent-draft-card companion-card">
          <div class="agent-draft-head">
            <div>
              <div class="agent-draft-kicker">专注时钟进行中</div>
              <h3 class="agent-draft-title">${escapeHtml(t.title || "专注时刻")}</h3>
            </div>
            <span class="badge badge-approved">${escapeHtml(silk.tier_name || "微光初丝")} · ${silk.total_silk_meters || 0}m</span>
          </div>
          <div class="agent-draft-footer" style="margin-top:8px;padding-top:10px">
            <span class="agent-draft-hint">完成后对我说「结束了」，或直接在专注时钟里点完成</span>
            <button type="button" class="btn btn-primary btn-sm" data-comp-open-focus="${escapeHtml(t.id || "")}" data-comp-focus-title="${escapeHtml(t.title || "")}" data-comp-focus-dur="${escapeHtml(String(t.duration_minutes || 25))}">展开专注时钟</button>
          </div>
        </div>
      `;
    }

    if (card.type === "ask_reflection") {
      const chips = Array.isArray(card.quick_chips) ? card.quick_chips : [];
      return `
        <div class="agent-draft-card companion-card">
          <div class="agent-draft-kicker">专注结算 · 记录感想（自动更新日程状态）</div>
          ${
            isLatestMsg && chips.length
              ? `<div class="companion-quick-chips">
                   ${chips.map((c) => `<button type="button" class="chip-btn" data-comp-quick-reply="${escapeHtml(c)}">${escapeHtml(c)}</button>`).join("")}
                 </div>`
              : ""
          }
        </div>
      `;
    }

    if (card.type === "reflection_settled") {
      const nextT = card.next_task || null;
      const curSt = card.inferred_status || "done";
      return `
        <div class="agent-draft-card companion-card">
          <div class="agent-draft-head">
            <div>
              <div class="agent-draft-kicker">已根据感想自动更新状态</div>
              <h3 class="agent-draft-title">${escapeHtml(card.task_title || "")}</h3>
            </div>
            <span class="badge badge-approved">${escapeHtml(card.status_label || "已完成")}</span>
          </div>
          ${card.reflection_note ? `<div class="companion-reflect-quote">“${escapeHtml(card.reflection_note)}”</div>` : ""}
          <div class="companion-status-adjust">
            <span>状态不对？一键切换：</span>
            ${[
              ["done", "已完成"],
              ["in_progress", "推进中"],
              ["interrupted", "被打断"],
              ["deferred", "已顺延"],
            ]
              .map(
                ([stVal, stLbl]) =>
                  `<button type="button" class="chip-btn ${curSt === stVal ? "active" : ""}" data-comp-set-status="${stVal}" data-comp-task-id="${escapeHtml(card.task_id || "")}">${stLbl}</button>`
              )
              .join("")}
          </div>
          ${
            nextT
              ? `<div class="agent-draft-footer">
                   <span class="agent-draft-hint">下一项：${escapeHtml(nextT.title)}</span>
                   <button type="button" class="btn btn-primary btn-sm" data-comp-open-focus="${escapeHtml(nextT.id)}" data-comp-focus-title="${escapeHtml(nextT.title)}" data-comp-focus-dur="${escapeHtml(String(nextT.duration_minutes || 25))}">✦ 开始下一项专注</button>
                 </div>`
              : ""
          }
        </div>
      `;
    }

    if (card.type === "execution_logged") {
      const created = Array.isArray(card.created) ? card.created : [];
      const sum = card.summary || {};
      const warns = Array.isArray(card.overlap_warnings) ? card.overlap_warnings : [];
      const fmtDur =
        window.ClothoExecutionLogsUI && window.ClothoExecutionLogsUI.formatDurationShort
          ? window.ClothoExecutionLogsUI.formatDurationShort
          : (m) => `${m}m`;
      return `
        <div class="agent-draft-card companion-card">
          <div class="agent-draft-head">
            <div>
              <div class="agent-draft-kicker">实际执行时间已落盘</div>
              <h3 class="agent-draft-title">${escapeHtml(card.task_title || "")}</h3>
            </div>
            <span class="badge badge-approved">累计 ${escapeHtml(fmtDur(sum.actual_duration_minutes || 0))} · ${escapeHtml(String(sum.execution_logs_count || created.length))} 段</span>
          </div>
          <div class="agent-tl-group-rows" style="margin-top:8px">
            ${created
              .map((seg) => {
                const slot = seg.start_time && seg.end_time ? `${seg.start_time}–${seg.end_time}` : `${seg.duration_minutes}m`;
                return `
                  <div class="agent-tl-row">
                    <span class="agent-tl-time">${escapeHtml(seg.execution_date || "")} ${escapeHtml(slot)}</span>
                    <span class="badge badge-done">${escapeHtml(fmtDur(seg.duration_minutes || 0))}</span>
                    <span class="badge exec-src-badge is-agent">对话记录</span>
                  </div>`;
              })
              .join("")}
          </div>
          ${
            warns.length
              ? `<div class="exec-overlap-warn" style="margin-top:8px">${escapeHtml(warns[0].message || "")}</div>`
              : ""
          }
        </div>
      `;
    }

    if (card.type === "life_state_captured" && window.ClothoLifeStateUI) {
      return window.ClothoLifeStateUI.renderCompanionLifeStateCardHtml(card);
    }
    return "";
  }

  function renderAgentWorkloadCardHtml(wc) {
    if (!wc || !wc.summary) return "";
    const status = String(wc.status || "ok").toLowerCase();
    const isOver = status === "overload" || status === "overloaded";
    const isTight = status === "warning" || status === "tight";
    const statusLabel = isOver ? "明显过载" : isTight ? "负载偏紧" : "节奏健康";
    const statusCls = isOver ? "is-overload" : isTight ? "is-tight" : "is-ok";
    const horizon = String(wc.horizon || "week").toLowerCase();
    const kpiCards = [];
    let cardTitle = "现实负载体检";

    if (horizon === "year") {
      cardTitle = "年度投入与可行性评估";
      const estAnnual = Number(wc.estimated_annual_hours || 0);
      const estDaily = Number(wc.estimated_daily_hours || 0);
      const refPeriod = String(wc.ref_period_label || "上一年");
      const refCompLabel = String(wc.ref_completion_label || `${refPeriod}达成情况`);
      const refRate = wc.ref_completion_rate;
      const refActual = Number(wc.ref_actual_hours || 0);
      const refAvgDaily = Number(wc.ref_avg_daily_hours || 0);
      const hasHistory = Boolean(wc.has_history);

      if (estAnnual > 0) {
        kpiCards.push(`
          <div class="agent-rc-kpi-card">
            <div class="agent-rc-kpi-label">年度预计投入</div>
            <div class="agent-rc-kpi-val">${estAnnual}<span class="agent-rc-kpi-unit">小时 / 年</span></div>
            ${estDaily > 0 ? `<div class="agent-rc-kpi-sub">折合日均约 ${estDaily} 小时</div>` : ""}
          </div>
        `);
      }
      if (hasHistory && refRate !== null && refRate !== undefined) {
        const clampedRate = Math.max(0, Math.min(100, Number(refRate) || 0));
        kpiCards.push(`
          <div class="agent-rc-kpi-card">
            <div class="agent-rc-kpi-label">${escapeHtml(refCompLabel)}</div>
            <div class="agent-rc-kpi-val">${clampedRate}<span class="agent-rc-kpi-unit">%</span></div>
            <div class="agent-rc-kpi-bar"><span style="width:${clampedRate}%"></span></div>
          </div>
        `);
      } else {
        kpiCards.push(`
          <div class="agent-rc-kpi-card">
            <div class="agent-rc-kpi-label">${escapeHtml(refCompLabel)}</div>
            <div class="agent-rc-kpi-val agent-rc-kpi-val-muted">暂无记录</div>
            <div class="agent-rc-kpi-sub">尚无${escapeHtml(refPeriod)}归档数据</div>
          </div>
        `);
      }
      if (refActual > 0) {
        kpiCards.push(`
          <div class="agent-rc-kpi-card">
            <div class="agent-rc-kpi-label">${escapeHtml(refPeriod)}实际投入</div>
            <div class="agent-rc-kpi-val">${refActual}<span class="agent-rc-kpi-unit">小时</span></div>
            ${refAvgDaily > 0 ? `<div class="agent-rc-kpi-sub">活跃日均 ${refAvgDaily} 小时</div>` : ""}
          </div>
        `);
      }
    } else if (horizon === "month") {
      cardTitle = "月度投入与负荷体检";
      const estMonthly = Number(wc.estimated_monthly_hours || 0);
      const estDaily = Number(wc.estimated_daily_hours || 0);
      const refPeriod = String(wc.ref_period_label || "上月");
      const refCompLabel = String(wc.ref_completion_label || `${refPeriod}达成情况`);
      const refRate = wc.ref_completion_rate;
      const refActual = Number(wc.ref_actual_hours || 0);
      const hasHistory = Boolean(wc.has_history);

      if (estMonthly > 0) {
        kpiCards.push(`
          <div class="agent-rc-kpi-card">
            <div class="agent-rc-kpi-label">月度预计投入</div>
            <div class="agent-rc-kpi-val">${estMonthly}<span class="agent-rc-kpi-unit">小时 / 月</span></div>
            ${estDaily > 0 ? `<div class="agent-rc-kpi-sub">折合日均约 ${estDaily} 小时</div>` : ""}
          </div>
        `);
      }
      if (hasHistory && refRate !== null && refRate !== undefined) {
        const clampedRate = Math.max(0, Math.min(100, Number(refRate) || 0));
        kpiCards.push(`
          <div class="agent-rc-kpi-card">
            <div class="agent-rc-kpi-label">${escapeHtml(refCompLabel)}</div>
            <div class="agent-rc-kpi-val">${clampedRate}<span class="agent-rc-kpi-unit">%</span></div>
            <div class="agent-rc-kpi-bar"><span style="width:${clampedRate}%"></span></div>
          </div>
        `);
      } else {
        kpiCards.push(`
          <div class="agent-rc-kpi-card">
            <div class="agent-rc-kpi-label">${escapeHtml(refCompLabel)}</div>
            <div class="agent-rc-kpi-val agent-rc-kpi-val-muted">暂无记录</div>
            <div class="agent-rc-kpi-sub">尚无${escapeHtml(refPeriod)}历史数据</div>
          </div>
        `);
      }
      if (refActual > 0) {
        kpiCards.push(`
          <div class="agent-rc-kpi-card">
            <div class="agent-rc-kpi-label">${escapeHtml(refPeriod)}实际投入</div>
            <div class="agent-rc-kpi-val">${refActual}<span class="agent-rc-kpi-unit">小时</span></div>
          </div>
        `);
      }
    } else {
      const estH = Number(wc.estimated_weekly_hours || 0);
      const recRate = wc.recent_completion_rate;
      const recFocus = Number(wc.recent_focus_hours || 0);
      if (estH > 0) {
        kpiCards.push(`
          <div class="agent-rc-kpi-card">
            <div class="agent-rc-kpi-label">估算投入</div>
            <div class="agent-rc-kpi-val">${estH}<span class="agent-rc-kpi-unit">小时 / 周</span></div>
          </div>
        `);
      }
      if (recRate !== null && recRate !== undefined) {
        const clampedRate = Math.max(0, Math.min(100, Number(recRate) || 0));
        kpiCards.push(`
          <div class="agent-rc-kpi-card">
            <div class="agent-rc-kpi-label">近 7 天完成率</div>
            <div class="agent-rc-kpi-val">${clampedRate}<span class="agent-rc-kpi-unit">%</span></div>
            <div class="agent-rc-kpi-bar"><span style="width:${clampedRate}%"></span></div>
          </div>
        `);
      }
      if (recFocus > 0) {
        kpiCards.push(`
          <div class="agent-rc-kpi-card">
            <div class="agent-rc-kpi-label">近 7 天专注</div>
            <div class="agent-rc-kpi-val">${recFocus}<span class="agent-rc-kpi-unit">小时</span></div>
          </div>
        `);
      }
    }

    return `
      <div class="agent-workload-card ${statusCls}">
        <div class="agent-workload-head">
          <span class="agent-workload-title">
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 10.5A6 6 0 1 1 14 10.5"/><path d="M8 10.5l2.6-3.2"/><circle cx="8" cy="10.5" r="1.1" fill="currentColor"/></svg>
            ${escapeHtml(cardTitle)}
          </span>
          <span class="agent-workload-pill ${statusCls}">${statusLabel}</span>
        </div>
        ${kpiCards.length ? `<div class="agent-rc-kpi-grid">${kpiCards.join("")}</div>` : ""}
        <div class="agent-workload-summary">${escapeHtml(wc.summary)}</div>
        ${wc.suggestion ? `<div class="agent-workload-tip">建议：${escapeHtml(wc.suggestion)}</div>` : ""}
      </div>
    `;
  }

  function renderAgentQuestionsHtml(msg, isInteractive) {
    const meta = msg.payload || msg.meta || {};
    const questions = Array.isArray(meta.questions) ? meta.questions : [];
    if (!questions.length) return "";
    return `
      <div class="agent-questions-wrap ${isInteractive ? "is-live" : "is-readonly"}" data-msg-id="${escapeHtml(msg.id)}">
        <div class="agent-questions-head">
          <span class="agent-questions-label">${isInteractive ? "随便点选最贴近你现在状态的选项（也可以直接打字补充）" : "刚才聊过的细化问题"}</span>
        </div>
        ${questions
          .map((q, qIdx) => {
            const opts = Array.isArray(q.options) ? q.options : [];
            const recOpt = String(q.recommended_option || "").trim();
            const qText = String(q.question || q.prompt || "").trim();
            const qPlaceholder = String(q.placeholder || "都不太像？直接写下你的想法就行…");
            return `
              <div class="agent-q-block" data-q-id="${escapeHtml(q.id || `q${qIdx + 1}`)}" data-q-text="${escapeHtml(qText)}">
                <div class="agent-q-prompt">
                  <span class="agent-q-index">Q${qIdx + 1}</span>
                  <span>${escapeHtml(qText)}</span>
                </div>
                ${q.hint ? `<div class="agent-draft-hint" style="margin-top:-2px">${escapeHtml(q.hint)}</div>` : ""}
                <div class="agent-q-options">
                  ${opts
                    .map((opt) => {
                      const label = typeof opt === "string" ? opt : String(opt.label || "");
                      const pace = typeof opt === "object" && opt ? String(opt.pace_hint || "") : "";
                      const isRec = recOpt && label === recOpt;
                      return `
                        <button type="button" class="agent-q-opt-btn ${isRec ? "is-recommended" : ""}" data-q-opt="${escapeHtml(label)}" ${isInteractive ? "" : "disabled"}>
                          <span class="agent-q-opt-main">
                            <span>${escapeHtml(label)}</span>
                            ${isRec ? `<span class="agent-rec-tag">AI 推荐</span>` : ""}
                          </span>
                          ${pace ? `<span class="agent-q-opt-pace">${escapeHtml(pace)}</span>` : ""}
                        </button>
                      `;
                    })
                    .join("")}
                </div>
                ${
                  isInteractive && q.allow_custom !== false
                    ? `<input type="text" class="input agent-q-custom-input" data-q-custom="${escapeHtml(q.id || `q${qIdx + 1}`)}" placeholder="${escapeHtml(qPlaceholder)}" />`
                    : ""
                }
              </div>
            `;
          })
          .join("")}
        ${
          isInteractive
            ? `
          <div class="agent-q-actions">
            <button type="button" class="btn btn-sm agent-btn-use-recommended" data-action="use-recommended">
              拿不准，按你推荐的继续
            </button>
            <button type="button" class="btn btn-primary btn-sm agent-btn-submit-choices" data-action="submit-choices">
              选好了，继续
            </button>
          </div>`
            : ""
        }
      </div>
    `;
  }

  function _renderKrListHtml(krs, objTag = "") {
    return (Array.isArray(krs) ? krs : [])
      .map((kr, idx) => {
        const targetPart = kr.target_value ? `${kr.target_value}${escapeHtml(kr.unit || "%")}` : "";
        const criteriaPart = kr.criteria ? escapeHtml(kr.criteria) : "";
        const targetTxt = [criteriaPart, targetPart ? `目标值 ${targetPart}` : ""].filter(Boolean).join(" · ") || "按期达成";
        const tagLabel = kr.tag || kr.tag_name || "";
        const showTag = tagLabel && tagLabel !== objTag;
        return `
          <div class="agent-kr-item">
            <div class="agent-kr-top">
              <span class="kr-prefix-highlight">KR${idx + 1}</span>
              <span class="agent-kr-title">${escapeHtml(kr.title || "")}</span>
              <span class="kr-weight-pill">权重 ${Number(kr.weight || 0)}%</span>
            </div>
            <div class="agent-kr-meta">
              <span>指标与验收：${targetTxt}</span>
              ${showTag ? `<span class="goal-tag-pill">${escapeHtml(tagLabel)}</span>` : ""}
            </div>
          </div>
        `;
      })
      .join("");
  }

  function renderAgentGoalDraftHtml(msg, session, isLatestDraft) {
    const meta = msg.payload || msg.meta || {};
    const draft = meta.draft || meta.draft_payload;
    if (!draft || typeof draft !== "object") return "";
    const objectives =
      Array.isArray(draft.objectives) && draft.objectives.length
        ? draft.objectives.filter((o) => o && typeof o === "object" && (o.title || (Array.isArray(o.key_results) && o.key_results.length)))
        : draft.title || (Array.isArray(draft.key_results) && draft.key_results.length)
        ? [draft]
        : [];
    if (!objectives.length) return "";

    const canAdopt = isLatestDraft && session && session.status === "active";
    const lvlCn = LEVEL_CN[draft.level || session.level] || "周期";
    const periodKey = draft.period_key || session.period_key || "";
    const isMulti = objectives.length > 1;
    const headerTitle = isMulti
      ? draft.title || `${periodKey} ${lvlCn}目标规划（${objectives.length} 个独立方向）`
      : objectives[0].title || draft.title || "目标草案";

    const bodyHtml = isMulti
      ? `
        ${draft.summary ? `<p class="agent-draft-sub">${escapeHtml(draft.summary)}</p>` : ""}
        <div class="agent-goal-obj-list">
          ${objectives
            .map((obj, oIdx) => {
              const objTag = obj.tag || obj.tag_name || "";
              const objKrs = Array.isArray(obj.key_results) ? obj.key_results : [];
              return `
                <div class="agent-goal-obj-block" data-obj-index="${oIdx + 1}">
                  <div class="agent-goal-obj-head">
                    <span class="agent-obj-index-pill">O${oIdx + 1}</span>
                    <h4 class="agent-goal-obj-title">${escapeHtml(obj.title || `目标 ${oIdx + 1}`)}</h4>
                    ${objTag ? `<span class="goal-tag-pill">${escapeHtml(objTag)}</span>` : ""}
                  </div>
                  ${obj.rationale ? `<p class="agent-draft-sub">${escapeHtml(obj.rationale)}</p>` : ""}
                  ${obj.description && obj.description !== obj.rationale ? `<p class="agent-draft-sub">${escapeHtml(obj.description)}</p>` : ""}
                  <div class="agent-kr-list">
                    ${_renderKrListHtml(objKrs, objTag)}
                  </div>
                </div>
              `;
            })
            .join("")}
        </div>
      `
      : (() => {
          const single = objectives[0];
          const singleTag = single.tag || single.tag_name || "";
          const krs = Array.isArray(single.key_results) ? single.key_results : [];
          return `
            ${singleTag ? `<div class="agent-goal-single-tag-row"><span class="goal-tag-pill">${escapeHtml(singleTag)}</span></div>` : ""}
            ${single.rationale ? `<p class="agent-draft-sub">${escapeHtml(single.rationale)}</p>` : ""}
            ${single.description && single.description !== single.rationale ? `<p class="agent-draft-sub">${escapeHtml(single.description)}</p>` : ""}
            <div class="agent-kr-list">
              ${_renderKrListHtml(krs, singleTag)}
            </div>
          `;
        })();

    return `
      <div class="agent-draft-card agent-goal-draft-card ${isMulti ? "is-multi-objective" : ""}">
        <div class="agent-draft-head">
          <div>
            <div class="agent-draft-kicker">${escapeHtml(lvlCn)} OKR 草案 · ${escapeHtml(periodKey)}${isMulti ? ` · 共 ${objectives.length} 个独立目标` : ""}</div>
            <h3 class="agent-draft-title">${escapeHtml(headerTitle)}</h3>
          </div>
          <span class="badge ${session && session.status === "archived" ? "badge-approved" : "badge-draft"}">
            ${session && session.status === "archived" ? "已采纳落盘" : "待审阅"}
          </span>
        </div>
        ${bodyHtml}
        ${
          canAdopt
            ? `
          <div class="agent-draft-footer">
            <span class="agent-draft-hint">觉得方向拆分、权重太满或想微调？直接在下面跟我说就行</span>
            <button type="button" class="btn btn-primary btn-sm agent-adopt-btn" data-adopt-session="${escapeHtml(session.id)}" data-adopt-obj-count="${objectives.length}">
              ${isMulti ? `就按这 ${objectives.length} 个目标定下来` : "就按这个定下来"}
            </button>
          </div>`
            : ""
        }
      </div>
    `;
  }

  function renderAgentPlanDraftHtml(msg, session, isLatestDraft) {
    const meta = msg.payload || msg.meta || {};
    const draft = meta.draft || meta.draft_payload;
    if (!draft) return "";
    const variants = draft.mode_variants || {};
    const modeKeys = ["hardcore", "normal", "relaxed"].filter((k) => variants[k]);
    const tabKey = `${session.id}:${msg.id}`;
    const activeMode = state.agentActiveDraftTab[tabKey] || draft.recommended_mode || "normal";
    const resolvedMode = modeKeys.includes(activeMode) ? activeMode : (modeKeys[0] || "normal");
    const activeVariant = variants[resolvedMode] || {};
    const tasks = Array.isArray(activeVariant.tasks) && activeVariant.tasks.length
      ? activeVariant.tasks
      : (Array.isArray(draft.tasks) ? draft.tasks : []);
    const canAdopt = isLatestDraft && session && session.status === "active";
    const modeLabel = activeVariant.label || (PACING_MODE_META[resolvedMode] || {}).label || "普通模式";

    const { title: mainTitle, subtitle: subTitle } = splitDraftTitleAndSubtitle(draft.title || "计划草案", draft.subtitle || "");

    return `
      <div class="agent-draft-card agent-plan-draft-card" data-plan-tab-key="${escapeHtml(tabKey)}">
        <div class="agent-draft-head">
          <div>
            <div class="agent-draft-kicker">${escapeHtml(LEVEL_CN[draft.level || session.level] || "周期")}计划草案 · ${escapeHtml(draft.period_key || session.period_key || "")}</div>
            <h3 class="agent-draft-title">${escapeHtml(mainTitle)}</h3>
            ${subTitle ? `<div class="agent-draft-subtitle">${escapeHtml(subTitle)}</div>` : ""}
          </div>
          <span class="badge ${session && session.status === "archived" ? "badge-approved" : "badge-draft"}">
            ${session && session.status === "archived" ? "已采纳落盘" : "三档方案可切换"}
          </span>
        </div>

        ${renderThreeModeTabsHtml({
          variants,
          activeMode: resolvedMode,
          fallbackTasksCount: tasks.length,
          modeAttr: "data-agent-plan-mode",
          extraBtnAttrs: `data-agent-tab-key="${escapeHtml(tabKey)}"`,
          countSuffix: " 项",
          marginTop: "8px",
          goalsList: state.goals || [],
        })}

        ${
          tasks.length
            ? (() => {
                const draftLevel = String(draft.level || session.level || "week").toLowerCase();
                const isDayLevel = draftLevel === "day";
                const taskGroups = groupDraftTasksByGranularity(tasks.slice(0, 36), draftLevel);
                return `
          <details class="agent-plan-tasks-details" open>
            <summary class="agent-plan-tasks-summary">展开查看「${escapeHtml(modeLabel)}」具体日程清单（${tasks.length} 项）</summary>
            <div class="agent-tl-list">
              ${taskGroups
                .map(
                  (grp) => `
                  <div class="agent-tl-group">
                    <div class="agent-tl-group-head">
                      <span class="agent-tl-group-dot" aria-hidden="true"></span>
                      <span class="agent-tl-group-title">${escapeHtml(grp.label)}</span>
                      ${grp.sublabel ? `<span class="agent-tl-group-sub">${escapeHtml(grp.sublabel)}</span>` : ""}
                      <span class="agent-tl-group-count">${grp.tasks.length} 项</span>
                    </div>
                    <div class="agent-tl-group-rows">
                      ${grp.tasks
                        .map((t) => {
                          const timeSlot = t.start_time && t.end_time ? `${t.start_time}–${t.end_time}` : `${t.duration_minutes || 60}m`;
                          const dateTimeText = isDayLevel
                            ? timeSlot
                            : [t.scheduled_date || "", timeSlot].filter(Boolean).join(" ");
                          const prioUpper = String(t.priority || "P1").toUpperCase();
                          const parsedT = splitTaskTagAndTitle(t.title || "", t.goal_tag || "");
                          return `
                            <div class="agent-tl-row">
                              <span class="agent-tl-time">${escapeHtml(dateTimeText)}</span>
                              <span class="badge badge-${prioUpper}">${escapeHtml(prioUpper)}</span>
                              <span class="agent-tl-title">${escapeHtml(parsedT.title)}</span>
                              ${parsedT.tag ? `<span class="task-goal-tag-pill">${escapeHtml(parsedT.tag)}</span>` : ""}
                            </div>
                          `;
                        })
                        .join("")}
                    </div>
                  </div>`
                )
                .join("")}
              ${tasks.length > 36 ? `<div class="agent-plan-task-more">其余 ${tasks.length - 36} 项任务将在采纳后一并写入日程表</div>` : ""}
            </div>
          </details>`;
              })()
            : ""
        }

        ${
          canAdopt
            ? `
          <div class="agent-draft-footer">
            <span class="agent-draft-hint">想调松一点、换个时间？直接在下面告诉我</span>
            <div class="form-row" style="gap:8px;flex-wrap:wrap">
              <button type="button" class="btn btn-danger btn-sm agent-discard-draft-btn" data-discard-session="${escapeHtml(session.id)}" data-discard-title="${escapeHtml(draft.title || session.title || "AI 计划草案")}" data-discard-period="${escapeHtml(draft.period_key || session.period_key || "")}">
                废弃草案
              </button>
              <button type="button" class="btn btn-primary btn-sm agent-adopt-btn" data-adopt-session="${escapeHtml(session.id)}" data-adopt-mode="${escapeHtml(resolvedMode)}">
                采用「${escapeHtml(modeLabel)}」写入日程
              </button>
            </div>
          </div>`
            : ""
        }
      </div>
    `;
  }

  function renderAgentReviewDraftHtml(msg, session, isLatest) {
    const meta = msg.payload || msg.meta || {};
    const draft = meta.draft || meta.draft_payload || null;
    if (!draft || typeof draft !== "object" || (!draft.title && !draft.markdown && !draft.summary && !draft.brief_30s)) return "";
    const isArchived = session && session.status === "archived";
    const canAdopt = Boolean(isLatest && !isArchived && session && session.id);
    const lvlLabel = LEVEL_CN[draft.level || session.level || "week"] || "周";
    const brief = draft.brief_30s && typeof draft.brief_30s === "object" ? draft.brief_30s : {};
    const hasBrief = Boolean(brief.best_win || brief.main_blocker || brief.next_tiny_action);
    const updates = []
      .concat(Array.isArray(draft.kr_updates) ? draft.kr_updates : [])
      .concat(Array.isArray(draft.goal_updates) ? draft.goal_updates : []);

    return `
      <div class="agent-draft-card agent-review-draft-card">
        <div class="agent-draft-head">
          <div>
            <div class="agent-draft-kicker">${escapeHtml(lvlLabel)}度复盘草案 · ${escapeHtml(draft.period_key || session.period_key || "")}</div>
            <div class="agent-draft-title">${escapeHtml(draft.title || "周期复盘总结")}</div>
            ${draft.summary ? `<div class="agent-draft-subtitle">${escapeHtml(draft.summary)}</div>` : ""}
          </div>
          ${isArchived ? `<span class="badge badge-approved">已保存为正式复盘</span>` : `<span class="badge badge-draft">待审阅</span>`}
        </div>

        ${
          hasBrief
            ? `
          <div class="agent-review-brief-grid" style="margin:10px 0 12px">
            ${brief.best_win ? `<div class="agent-review-brief-cell"><div class="agent-review-brief-label">做得最好的 1 件事</div><div class="agent-review-brief-val">${escapeHtml(brief.best_win)}</div></div>` : ""}
            ${brief.main_blocker ? `<div class="agent-review-brief-cell"><div class="agent-review-brief-label">最拖节奏的 1 个原因</div><div class="agent-review-brief-val">${escapeHtml(brief.main_blocker)}</div></div>` : ""}
            ${brief.next_tiny_action ? `<div class="agent-review-brief-cell is-action"><div class="agent-review-brief-label">下周期微调 1 个小动作</div><div class="agent-review-brief-val">${escapeHtml(brief.next_tiny_action)}</div></div>` : ""}
          </div>`
            : ""
        }

        ${
          draft.markdown
            ? `<div class="agent-review-draft-md md-body">${renderMarkdown(draft.markdown)}</div>`
            : ""
        }

        ${
          updates.length
            ? `
          <div class="agent-review-wb-preview">
            <div class="agent-draft-kicker" style="margin-bottom:6px">拟自动回写的 OKR 进度（${updates.length} 项）</div>
            <ul class="agent-review-wb-list">
              ${updates
                .map(
                  (u) => `
                <li>
                  <strong>${escapeHtml(u.title || u.kr_id || u.goal_id || "目标")}</strong> → <strong>${escapeHtml(String(u.new_progress ?? 0))}%</strong>
                  ${u.evidence ? `<span class="agent-review-wb-ev">· ${escapeHtml(u.evidence)}</span>` : ""}
                </li>`
                )
                .join("")}
            </ul>
          </div>`
            : ""
        }

        ${
          canAdopt
            ? `
          <div class="agent-draft-footer">
            <span class="agent-draft-hint">想补充感受或修正某条结论？直接在下面告诉我</span>
            <div class="form-row" style="gap:8px;flex-wrap:wrap">
              <button type="button" class="btn btn-primary btn-sm agent-adopt-btn" data-adopt-session="${escapeHtml(session.id)}" data-adopt-mode="normal">
                采纳并保存为正式复盘
              </button>
            </div>
          </div>`
            : ""
        }
      </div>
    `;
  }

  function _isAgentChallengeSkipped(sessionId) {
    if (!sessionId) return false;
    try {
      return sessionStorage.getItem(`clotho_agent_chl_skip_${sessionId}`) === "1";
    } catch {
      return false;
    }
  }

  function _setAgentChallengeSkipped(sessionId, skipped) {
    if (!sessionId) return;
    try {
      if (skipped) sessionStorage.setItem(`clotho_agent_chl_skip_${sessionId}`, "1");
      else sessionStorage.removeItem(`clotho_agent_chl_skip_${sessionId}`);
    } catch {}
  }

  function renderAgentChallengesPromptHtml(session) {
    if (!session || session.module !== "drafts") return "";
    if (session.stage !== "draft_ready" && session.stage !== "archived") return "";
    const list = Array.isArray(session.recommended_challenges) ? session.recommended_challenges : [];
    if (!list.length) return "";

    const skipped = _isAgentChallengeSkipped(session.id);
    if (skipped) {
      return `
        <div class="agent-challenge-prompt-wrap is-skipped" data-agent-chl-wrap>
          <div class="agent-challenge-skipped-bar">
            <span>已跳过本轮计划微挑战，随时可在左侧「成长档案」里领取。</span>
            <button type="button" class="btn btn-ghost btn-sm" data-agent-chl-unskip>再看看推荐</button>
          </div>
        </div>
      `;
    }

    const isArchived = session.status === "archived";
    const heading = isArchived ? "计划已经落盘啦，顺手领个小挑战热身吗？" : "顺手领个计划微挑战吗？";
    const claimedCnt = list.filter((c) => c.status === "completed" || c.is_claimed || c.linked_task_id).length;

    return `
      <div class="agent-msg agent-msg-assistant agent-challenge-prompt-wrap" data-agent-chl-wrap>
        <div class="agent-avatar-mark" aria-hidden="true">
          <img src="/icons/icon.svg?v=7" alt="" width="20" height="20" />
        </div>
        <div class="agent-msg-body">
          <div class="agent-draft-card agent-challenge-card">
            <div class="agent-challenge-head">
              <div class="agent-challenge-head-text">
                <div class="agent-draft-kicker">成长档案 · 同步微挑战推荐</div>
                <h3 class="agent-challenge-title">${heading}</h3>
                <p class="agent-challenge-sub">以下微挑战直接同步自「成长档案」，领取后自动加入今日日程，完成后自动结算 XP。</p>
              </div>
              <div class="agent-challenge-head-actions">
                <button type="button" class="btn btn-ghost btn-sm" data-agent-chl-goto-growth>成长档案 →</button>
                ${
                  claimedCnt === 0
                    ? `<button type="button" class="btn btn-ghost btn-sm" data-agent-chl-skip>暂不领取</button>`
                    : ""
                }
              </div>
            </div>
            <div class="agent-chl-list">
              ${list
                .map((c) => {
                  const isDone = c.status === "completed";
                  const isClaimed = Boolean(c.is_claimed || c.linked_task_id);
                  const xp = c.reward_xp || c.xp_reward || 20;
                  const dur = c.duration_minutes || 25;
                  return `
                    <div class="agent-chl-row ${isDone ? "is-done" : isClaimed ? "is-claimed" : ""}" data-chl-id="${escapeHtml(c.id)}">
                      <div class="agent-chl-main">
                        <div class="agent-chl-meta">
                          ${c.tag_name ? `<span class="task-goal-tag-pill">${escapeHtml(c.tag_name)}</span>` : ""}
                          <span class="challenge-xp-pill">+${xp} XP</span>
                          <span class="challenge-dur">${dur} 分钟</span>
                        </div>
                        <div class="agent-chl-name">${escapeHtml(c.title || "")}</div>
                        ${c.description ? `<div class="agent-chl-desc">${escapeHtml(c.description)}</div>` : ""}
                      </div>
                      <div class="agent-chl-actions">
                        ${
                          isDone
                            ? `<span class="badge badge-done">✦ 已结算 +${xp} XP</span>`
                            : isClaimed
                            ? `<span class="badge badge-approved">✓ 已入今日日程</span>`
                            : `
                              <button type="button" class="btn btn-primary btn-sm" data-agent-chl-claim="${escapeHtml(c.id)}">领取挑战</button>
                              <button type="button" class="btn btn-ghost btn-sm" data-agent-chl-swap="${escapeHtml(c.id)}">换一个</button>
                            `
                        }
                      </div>
                    </div>
                  `;
                })
                .join("")}
            </div>
          </div>
        </div>
      </div>
    `;
  }

  function setActiveAgentSession(moduleName, sessionId) {
    const val = sessionId ? String(sessionId) : null;
    state.activeAgentSessionByModule[moduleName] = val;
    const storageKey = `clotho_agent_sess_${moduleName}`;
    try {
      if (val) sessionStorage.setItem(storageKey, val);
      else sessionStorage.removeItem(storageKey);
    } catch {}
  }

  let _agentDrawerKeyHandler = null;
  let _agentMountSeq = 0;

  function unmountAgentDrawerDom() {
    const existing = document.getElementById("agent-drawer-root");
    if (existing) existing.remove();
    if (_agentDrawerKeyHandler) {
      document.removeEventListener("keydown", _agentDrawerKeyHandler);
      _agentDrawerKeyHandler = null;
    }
    document.body.classList.remove("agent-drawer-open");
  }

  function closeAgentDrawer({ moduleName = null, keepState = false } = {}) {
    unmountAgentDrawerDom();
    if (!keepState) {
      if (moduleName) state.agentDrawerOpen[moduleName] = false;
      else {
        state.agentDrawerOpen.goals = false;
        state.agentDrawerOpen.drafts = false;
      }
    }
  }

  function renderAgentResumeStripHtml(moduleName) {
    const sessions = Array.isArray(state.agentSessionsByModule[moduleName]) ? state.agentSessionsByModule[moduleName] : [];
    const unfinished = sessions.filter((s) => s.status !== "archived" || Boolean(state.agentInFlightSessions[s.id]));
    if (!unfinished.length) return "";
    const isGoals = moduleName === "goals";
    return `
      <div class="agent-resume-strip" data-resume-module="${moduleName}">
        <div class="agent-resume-strip-label">
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 8a5.5 5.5 0 1 1 1.6 3.9L2.5 13.5V9.8"/></svg>
          <span>聊到一半的${isGoals ? "目标" : "计划"}对话 (${unfinished.length})</span>
        </div>
        <div class="agent-resume-chips">
          ${unfinished
            .slice(0, 6)
            .map((s) => {
              const busy = Boolean(state.agentInFlightSessions[s.id]);
              return `
                <button type="button" class="agent-resume-chip ${busy ? "is-busy" : ""}" data-resume-sess-id="${escapeHtml(s.id)}">
                  ${busy ? `<span class="agent-live-dot" aria-hidden="true"></span>` : ""}
                  <span class="agent-resume-chip-title">${escapeHtml(s.title || "未命名对话")}</span>
                  <span class="agent-resume-chip-meta">${busy ? "生成中…" : escapeHtml(`${LEVEL_CN[s.level] || ""}${s.period_key ? " · " + s.period_key : ""}`)}</span>
                </button>
              `;
            })
            .join("")}
        </div>
      </div>
    `;
  }

  function bindAgentResumeStrip(scopeEl, moduleName) {
    if (!scopeEl) return;
    scopeEl.querySelectorAll(`[data-resume-module="${moduleName}"] [data-resume-sess-id]`).forEach((btn) => {
      btn.onclick = () => {
        const sid = btn.dataset.resumeSessId;
        if (sid) openAgentDrawer(moduleName, { sessionId: sid });
      };
    });
  }

  async function refreshAgentResumeStripInPlace(moduleName) {
    const expectedView = moduleName === "goals" ? "goals" : "drafts";
    if (state.view !== expectedView) return;
    const slot = document.getElementById(`agent-resume-slot-${moduleName}`);
    if (!slot) return;
    try {
      const sessRes = await request(`/api/agent/sessions?module=${encodeURIComponent(moduleName)}`).catch(() => null);
      if (sessRes && Array.isArray(sessRes.sessions)) {
        state.agentSessionsByModule[moduleName] = sessRes.sessions;
      }
      slot.innerHTML = renderAgentResumeStripHtml(moduleName);
      bindAgentResumeStrip(slot, moduleName);
      const histBtn = document.getElementById(moduleName === "goals" ? "btn-agent-history-goal" : "btn-agent-history-draft");
      if (histBtn) {
        const total = (state.agentSessionsByModule[moduleName] || []).length;
        histBtn.textContent = `对话记录 (${total})`;
      }
    } catch {}
  }

  async function openAgentDrawer(moduleName, { sessionId = undefined, newSession = false } = {}) {
    const isGoals = moduleName === "goals";
    if (newSession) {
      setActiveAgentSession(moduleName, null);
    } else if (sessionId !== undefined) {
      setActiveAgentSession(moduleName, sessionId);
    }
    state.agentDrawerOpen[moduleName] = true;

    let root = document.getElementById("agent-drawer-root");
    if (!root) {
      root = document.createElement("div");
      root.id = "agent-drawer-root";
      root.className = "agent-drawer-overlay";
      root.setAttribute("role", "dialog");
      root.setAttribute("aria-modal", "true");
      root.setAttribute("aria-label", isGoals ? "目标制定对话窗口" : "计划拟定对话窗口");
      root.innerHTML = `
        <div class="agent-drawer-backdrop" id="agent-drawer-backdrop"></div>
        <div class="agent-drawer-sheet" id="agent-drawer-sheet">
          <div class="agent-drawer-topbar">
            <div class="agent-drawer-topbar-title">
              <img src="/icons/icon.svg?v=7" alt="" width="18" height="18" aria-hidden="true" />
              <span>${isGoals ? "新建 / 继续目标对话" : "新建 / 继续计划对话"}</span>
            </div>
            <button type="button" class="modal-close-btn agent-drawer-close-btn" id="agent-drawer-close-btn" aria-label="收起对话窗口" title="收起对话窗口">
              <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M3.5 3.5l9 9M12.5 3.5l-9 9"/></svg>
            </button>
          </div>
          <div class="agent-drawer-body" id="agent-drawer-body">
            <div class="empty-state" style="padding:48px 20px">正在加载对话…</div>
          </div>
        </div>
      `;
      document.body.appendChild(root);
      document.body.classList.add("agent-drawer-open");
      requestAnimationFrame(() => root.classList.add("is-open"));
    }

    const doClose = () => {
      closeAgentDrawer({ moduleName, keepState: false });
      refreshAgentResumeStripInPlace(moduleName);
    };

    const backdrop = root.querySelector("#agent-drawer-backdrop");
    if (backdrop) backdrop.onclick = doClose;
    const closeBtn = root.querySelector("#agent-drawer-close-btn");
    if (closeBtn) closeBtn.onclick = doClose;

    if (_agentDrawerKeyHandler) {
      document.removeEventListener("keydown", _agentDrawerKeyHandler);
    }
    _agentDrawerKeyHandler = (e) => {
      if (e.key === "Escape") doClose();
    };
    document.addEventListener("keydown", _agentDrawerKeyHandler);

    const drawerBody = root.querySelector("#agent-drawer-body");
    await renderAgentWorkspaceInto(drawerBody, moduleName, {
      isDrawer: true,
      onCloseDrawer: doClose,
      onAdopted: async () => {
        // Refresh the underlying Goals or Drafts view silently while keeping drawer visible
        if (moduleName === "goals" && state.view === "goals") {
          await renderGoalsView(null, { keepDrawer: true });
        } else if (moduleName === "drafts" && state.view === "drafts") {
          await renderDraftsView(null, { keepDrawer: true });
        }
      },
    });
  }

  let _edgeReturnEscHandler = null;
  let _agentStopEscHandler = null;
  let _todayFloatEscHandler = null;
  let _todayFloatCloseTimer = null;

  function _isTodayFloatPanelOpen() {
    const panel = document.getElementById("agent-today-float-panel");
    return Boolean(panel && panel.classList.contains("is-open"));
  }

  function closeTodayFloatPanel({ immediate = false } = {}) {
    if (_todayFloatCloseTimer) {
      clearTimeout(_todayFloatCloseTimer);
      _todayFloatCloseTimer = null;
    }
    if (_todayFloatEscHandler) {
      document.removeEventListener("keydown", _todayFloatEscHandler);
      _todayFloatEscHandler = null;
    }
    const panel = document.getElementById("agent-today-float-panel");
    const backdrop = document.getElementById("agent-today-float-backdrop");
    document.body.classList.remove("has-today-float-open");
    if (!panel && !backdrop) return;
    if (immediate || _prefersReducedMotion()) {
      if (panel) panel.remove();
      if (backdrop) backdrop.remove();
      return;
    }
    if (panel) panel.classList.remove("is-open");
    if (backdrop) backdrop.classList.remove("is-open");
    _todayFloatCloseTimer = setTimeout(() => {
      if (panel && !panel.classList.contains("is-open")) panel.remove();
      if (backdrop && !backdrop.classList.contains("is-open")) backdrop.remove();
      _todayFloatCloseTimer = null;
    }, 300);
  }

  function _renderTodayFloatPanelBody(panelEl) {
    if (!panelEl) return;
    const tasks = Array.isArray(state.tasks) ? state.tasks : [];
    const activeTasks = tasks.filter((t) => t.status !== "cancelled");
    const doneCount = activeTasks.filter((t) => t.status === "done" || t.status === "deferred_done").length;
    const totalCount = activeTasks.length;
    const mode = state._todayFloatViewMode === "list" ? "list" : "timeline";

    const titleEl = panelEl.querySelector("#today-float-title");
    if (titleEl) {
      titleEl.textContent = `今日日程（${doneCount}/${totalCount}）`;
    }
    panelEl.querySelectorAll("[data-float-sched-mode]").forEach((b) => {
      const isAct = b.dataset.floatSchedMode === mode;
      b.classList.toggle("active", isAct);
      b.setAttribute("aria-pressed", isAct ? "true" : "false");
    });

    const bodyEl = panelEl.querySelector("#today-float-body");
    if (!bodyEl) return;
    const prevScroll = bodyEl.scrollTop;

    if (!tasks.length) {
      bodyEl.innerHTML = `
        <div class="today-float-empty">
          <div class="today-float-empty-title">今天还没有日程安排</div>
          <p class="today-float-empty-sub">可以在左侧直接和 Clotho 聊出今天的安排，或手动新建一条日程。</p>
          <button type="button" class="btn btn-primary btn-sm" id="btn-today-float-new-task">+ 新建日程</button>
        </div>
      `;
      const newBtn = bodyEl.querySelector("#btn-today-float-new-task");
      if (newBtn && typeof openCreateTaskModal === "function") {
        newBtn.onclick = () => openCreateTaskModal();
      }
      return;
    }

    if (mode === "timeline" && typeof renderScheduleTimelineHtml === "function") {
      bodyEl.innerHTML = `<div class="today-float-timeline-wrap">${renderScheduleTimelineHtml(tasks)}</div>`;
    } else if (typeof renderTaskRow === "function") {
      bodyEl.innerHTML = `<div class="task-list today-float-list-wrap">${tasks.map((t) => renderTaskRow(t)).join("")}</div>`;
    }

    if (typeof bindTaskRowEvents === "function") {
      bindTaskRowEvents();
    }
    bodyEl.querySelectorAll(".tl-gap-btn").forEach((btn) => {
      btn.onclick = (e) => {
        e.stopPropagation();
        if (typeof openCreateTaskModal === "function") {
          openCreateTaskModal({
            start_time: btn.dataset.start || "",
            end_time: btn.dataset.end || "",
            duration_minutes: Number(btn.dataset.dur || 60),
          });
        }
      };
    });

    bodyEl.scrollTop = prevScroll;
    if (mode === "timeline" && typeof updateTimelineNowIndicator === "function") {
      requestAnimationFrame(() => updateTimelineNowIndicator());
      setTimeout(() => updateTimelineNowIndicator(), 140);
    }
  }

  async function _fetchTodayTasksForFloatPanel() {
    const todayDate = typeof todayStr === "function" ? todayStr(0) : new Date().toISOString().slice(0, 10);
    state.selectedDate = todayDate;
    const needGoals = !state._goalsFetchedAt || Date.now() - state._goalsFetchedAt > 45000 || !state.goals.length;
    const [taskRes, goalRes] = await Promise.all([
      request(`/api/tasks?scheduled_date=${encodeURIComponent(todayDate)}`).catch(() => ({ tasks: state.tasks || [] })),
      needGoals ? request("/api/goals?status=active").catch(() => null) : Promise.resolve(null),
    ]);
    state.tasks = Array.isArray(taskRes && taskRes.tasks) ? taskRes.tasks : [];
    if (goalRes && Array.isArray(goalRes.goals)) {
      state.goals = goalRes.goals;
      state._goalsFetchedAt = Date.now();
    }
    if (typeof syncStarfieldCompletion === "function") {
      syncStarfieldCompletion(state.tasks);
    }
  }

  function _renderDraftsFloatPanelBody(panelEl) {
    if (!panelEl) return;
    const drafts = Array.isArray(state.drafts) ? state.drafts : [];
    const activeId = state.selectedDraftId || (drafts[0] && drafts[0].id) || null;
    const active = state.activeDraft && state.activeDraft.id === activeId ? state.activeDraft : drafts.find((d) => d.id === activeId) || drafts[0] || null;
    const subView = state.draftSubView === "structured" ? "structured" : "markdown";

    const titleEl = panelEl.querySelector("#today-float-title");
    if (titleEl) {
      titleEl.textContent = `计划草案（${drafts.length}）`;
    }
    panelEl.querySelectorAll("[data-float-draft-sub]").forEach((b) => {
      const isAct = b.dataset.floatDraftSub === subView;
      b.classList.toggle("active", isAct);
      b.setAttribute("aria-pressed", isAct ? "true" : "false");
    });

    const bodyEl = panelEl.querySelector("#today-float-body");
    if (!bodyEl) return;
    const prevScroll = bodyEl.scrollTop;

    if (!drafts.length || !active) {
      bodyEl.innerHTML = `
        <div class="today-float-empty">
          <div class="today-float-empty-title">还没有计划草案</div>
          <p class="today-float-empty-sub">可以在左侧直接和 Clotho 聊出你的日、周、月或年计划草案。</p>
        </div>
      `;
      return;
    }

    const switcherHtml =
      drafts.length > 1
        ? `
      <div class="float-doc-switcher" role="tablist" aria-label="切换计划草案">
        ${drafts
          .slice(0, 10)
          .map(
            (d) => `
          <button type="button" class="float-doc-pill ${d.id === active.id ? "active" : ""}" data-float-pick-draft="${escapeHtml(d.id)}" title="${escapeHtml(d.title || d.period_key || "计划草案")}">
            ${escapeHtml(d.title || d.period_key || "计划草案")}
          </button>`
          )
          .join("")}
      </div>`
        : "";

    const detailHtml = typeof renderDraftDetailHtml === "function" ? renderDraftDetailHtml(active) : "";
    bodyEl.innerHTML = `
      ${switcherHtml}
      <div id="draft-detail-pane" class="today-float-doc-pane">${detailHtml}</div>
    `;
    if (typeof bindDraftDetailEvents === "function") {
      bindDraftDetailEvents(active);
    }
    bodyEl.querySelectorAll("[data-float-pick-draft]").forEach((btn) => {
      btn.onclick = async () => {
        const nextId = btn.dataset.floatPickDraft;
        if (!nextId || nextId === state.selectedDraftId) return;
        state.selectedDraftId = nextId;
        state.selectedDraftVersion = null;
        state.selectedDraftViewMode = null;
        await _fetchModuleDataForFloatPanel("drafts", { id: nextId });
        _renderModuleFloatPanelBody(panelEl, "drafts");
      };
    });
    bodyEl.scrollTop = prevScroll;
  }

  function _renderGoalsFloatPanelBody(panelEl, highlightGoalId = null) {
    if (!panelEl) return;
    const allGoals = (Array.isArray(state.goals) ? state.goals : []).filter((g) => !g.is_draft);
    const filter = state._goalsFloatFilter || "all";
    const filtered = filter === "all" ? allGoals : allGoals.filter((g) => g.level === filter);
    const goalById = Object.fromEntries(allGoals.map((g) => [g.id, g]));

    const titleEl = panelEl.querySelector("#today-float-title");
    if (titleEl) {
      titleEl.textContent = `目标 OKR（${allGoals.length}）`;
    }
    panelEl.querySelectorAll("[data-float-goal-lvl]").forEach((b) => {
      const isAct = b.dataset.floatGoalLvl === filter;
      b.classList.toggle("active", isAct);
      b.setAttribute("aria-pressed", isAct ? "true" : "false");
    });

    const bodyEl = panelEl.querySelector("#today-float-body");
    if (!bodyEl) return;
    const prevScroll = bodyEl.scrollTop;

    if (!filtered.length) {
      bodyEl.innerHTML = `
        <div class="today-float-empty">
          <div class="today-float-empty-title">${allGoals.length ? "当前筛选维度下暂无目标" : "还没有活跃目标 OKR"}</div>
          <p class="today-float-empty-sub">可以在左侧直接和 Clotho 聊出你的年度、月度或周度目标，或手动新建。</p>
          <button type="button" class="btn btn-primary btn-sm" id="btn-float-new-goal">+ 新建 OKR</button>
        </div>
      `;
      const newBtn = bodyEl.querySelector("#btn-float-new-goal");
      if (newBtn && typeof openGoalModal === "function") {
        newBtn.onclick = () => openGoalModal(null, filter === "all" ? "year" : filter);
      }
      return;
    }

    const levelOrder = { year: 0, month: 1, week: 2 };
    const sorted = filtered
      .slice()
      .sort((a, b) => (levelOrder[a.level] ?? 9) - (levelOrder[b.level] ?? 9) || String(b.period_key || "").localeCompare(String(a.period_key || "")));

    bodyEl.innerHTML = `
      <div class="today-float-goals-wrap">
        ${typeof renderOkrCard === "function" ? sorted.map((g) => renderOkrCard(g, goalById)).join("") : ""}
      </div>
    `;
    if (typeof bindGoalCardEvents === "function") {
      bindGoalCardEvents();
    }
    if (highlightGoalId) {
      const targetEl = bodyEl.querySelector(`#okr-${CSS.escape(highlightGoalId)}, [data-goal-id="${CSS.escape(highlightGoalId)}"]`);
      if (targetEl) {
        requestAnimationFrame(() => targetEl.scrollIntoView({ behavior: "smooth", block: "nearest" }));
      }
    } else {
      bodyEl.scrollTop = prevScroll;
    }
  }

  function _renderReviewsFloatPanelBody(panelEl) {
    if (!panelEl) return;
    const reviews = Array.isArray(state.reviews) ? state.reviews : [];
    const activeId = state.activeReviewId || (reviews[0] && reviews[0].id) || null;
    const activeRev = reviews.find((r) => r.id === activeId) || reviews[0] || null;
    if (activeRev) state.activeReviewId = activeRev.id;
    const dispMode = state.reviewDisplayMode === "text" ? "text" : "chart";

    const titleEl = panelEl.querySelector("#today-float-title");
    if (titleEl) {
      titleEl.textContent = `周期复盘（${reviews.length}）`;
    }
    panelEl.querySelectorAll("[data-float-rev-mode]").forEach((b) => {
      const isAct = b.dataset.floatRevMode === dispMode;
      b.classList.toggle("active", isAct);
      b.setAttribute("aria-pressed", isAct ? "true" : "false");
    });

    const bodyEl = panelEl.querySelector("#today-float-body");
    if (!bodyEl) return;
    const prevScroll = bodyEl.scrollTop;

    if (!reviews.length || !activeRev) {
      bodyEl.innerHTML = `
        <div class="today-float-empty">
          <div class="today-float-empty-title">还没有周期复盘记录</div>
          <p class="today-float-empty-sub">可以在左侧和 Clotho 复盘这段时间的执行节奏，或切回传统模式一键生成复盘报告。</p>
        </div>
      `;
      return;
    }

    const switcherHtml =
      reviews.length > 1
        ? `
      <div class="float-doc-switcher" role="tablist" aria-label="切换历史复盘">
        ${reviews
          .slice(0, 10)
          .map(
            (r) => `
          <button type="button" class="float-doc-pill ${r.id === activeRev.id ? "active" : ""}" data-float-pick-rev="${escapeHtml(r.id)}" title="${escapeHtml(r.title || r.period_key || "周期复盘")}">
            ${escapeHtml(r.title || r.period_key || "周期复盘")}
          </button>`
          )
          .join("")}
      </div>`
        : "";

    const renderRevFn = reviewFloatBridge && reviewFloatBridge.renderReviewDetailHtml;
    const bindRevFn = reviewFloatBridge && reviewFloatBridge.bindReviewDetailEvents;
    bodyEl.innerHTML = `
      ${switcherHtml}
      <div id="review-detail-pane" class="today-float-doc-pane">${typeof renderRevFn === "function" ? renderRevFn(activeRev) : ""}</div>
    `;
    if (typeof bindRevFn === "function") {
      bindRevFn(activeRev);
    }
    bodyEl.querySelectorAll("[data-float-pick-rev]").forEach((btn) => {
      btn.onclick = () => {
        const nextId = btn.dataset.floatPickRev;
        if (!nextId || nextId === state.activeReviewId) return;
        state.activeReviewId = nextId;
        _renderReviewsFloatPanelBody(panelEl);
      };
    });
    bodyEl.scrollTop = prevScroll;
  }

  function _renderModuleFloatPanelBody(panelEl, moduleName, targetTab = null) {
    if (!panelEl) return;
    if (moduleName === "today") {
      _renderTodayFloatPanelBody(panelEl);
    } else if (moduleName === "drafts") {
      _renderDraftsFloatPanelBody(panelEl);
    } else if (moduleName === "goals") {
      _renderGoalsFloatPanelBody(panelEl, targetTab && targetTab.id && targetTab.id !== "__empty__" ? targetTab.id : null);
    } else if (moduleName === "reviews") {
      _renderReviewsFloatPanelBody(panelEl);
    }
  }

  async function _fetchModuleDataForFloatPanel(moduleName, targetTab = null) {
    if (moduleName === "today") {
      await _fetchTodayTasksForFloatPanel();
      return;
    }
    if (moduleName === "drafts") {
      const listRes = await request("/api/drafts").catch(() => ({ drafts: state.drafts || [] }));
      state.drafts = Array.isArray(listRes && listRes.drafts) ? listRes.drafts : [];
      const wantedId = (targetTab && targetTab.id && targetTab.id !== "__empty__" ? targetTab.id : null) || state.selectedDraftId || (state.drafts[0] && state.drafts[0].id) || null;
      if (wantedId) {
        state.selectedDraftId = wantedId;
        const det = await request(`/api/drafts/${encodeURIComponent(wantedId)}`).catch(() => null);
        if (det && det.draft) {
          state.activeDraft = det.draft;
          state.draftDetailCache = state.draftDetailCache || {};
          state.draftDetailCache[wantedId] = det.draft;
        }
      }
      return;
    }
    if (moduleName === "goals") {
      const res = await request("/api/goals?status=active").catch(() => ({ goals: state.goals || [] }));
      state.goals = Array.isArray(res && res.goals) ? res.goals : [];
      state._goalsFetchedAt = Date.now();
      return;
    }
    if (moduleName === "reviews") {
      const res = await request("/api/reviews").catch(() => ({ reviews: state.reviews || [] }));
      state.reviews = Array.isArray(res && res.reviews) ? res.reviews : [];
      if (targetTab && targetTab.id && targetTab.id !== "__empty__") {
        state.activeReviewId = targetTab.id;
      } else if (!state.activeReviewId && state.reviews.length) {
        state.activeReviewId = state.reviews[0].id;
      }
    }
  }

  async function refreshTodayFloatPanelIfOpen(onlyModule = null) {
    const panel = document.getElementById("agent-today-float-panel");
    if (!panel || !panel.classList.contains("is-open")) return;
    const activeMod = panel.dataset.floatModule || "today";
    if (onlyModule && activeMod !== onlyModule) return;
    await _fetchModuleDataForFloatPanel(activeMod);
    const livePanel = document.getElementById("agent-today-float-panel");
    if (!livePanel || !livePanel.classList.contains("is-open") || livePanel.dataset.floatModule !== activeMod) return;
    _renderModuleFloatPanelBody(livePanel, activeMod);
  }

  function _buildFloatPanelHeaderControlsHtml(moduleName) {
    if (moduleName === "today") {
      return `
        <div class="today-float-mode-switch" role="group" aria-label="切换日程展示方式">
          <button type="button" class="today-float-mode-btn active" data-float-sched-mode="timeline" aria-pressed="true" title="切换为时间轴视图">
            <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="4" cy="4" r="1.4"/><circle cx="4" cy="8" r="1.4"/><circle cx="4" cy="12" r="1.4"/><path d="M4 5.4v1.2M4 9.4v1.2M8 4h5.5M8 8h5.5M8 12h4"/></svg>
            <span>时间轴</span>
          </button>
          <button type="button" class="today-float-mode-btn" data-float-sched-mode="list" aria-pressed="false" title="切换为列表视图">
            <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><path d="M2.8 4.2h10.4M2.8 8h10.4M2.8 11.8h10.4"/></svg>
            <span>列表</span>
          </button>
        </div>`;
    }
    if (moduleName === "drafts") {
      return `
        <div class="today-float-mode-switch" role="group" aria-label="切换计划展示方式">
          <button type="button" class="today-float-mode-btn active" data-float-draft-sub="markdown" aria-pressed="true">文档</button>
          <button type="button" class="today-float-mode-btn" data-float-draft-sub="structured" aria-pressed="false">任务清单</button>
        </div>`;
    }
    if (moduleName === "goals") {
      return `
        <div class="today-float-mode-switch" role="group" aria-label="按层级筛选目标">
          <button type="button" class="today-float-mode-btn active" data-float-goal-lvl="all" aria-pressed="true">全部</button>
          <button type="button" class="today-float-mode-btn" data-float-goal-lvl="year" aria-pressed="false">年</button>
          <button type="button" class="today-float-mode-btn" data-float-goal-lvl="month" aria-pressed="false">月</button>
          <button type="button" class="today-float-mode-btn" data-float-goal-lvl="week" aria-pressed="false">周</button>
        </div>`;
    }
    return `
      <div class="today-float-mode-switch" role="group" aria-label="切换复盘展示方式">
        <button type="button" class="today-float-mode-btn active" data-float-rev-mode="chart" aria-pressed="true">图表</button>
        <button type="button" class="today-float-mode-btn" data-float-rev-mode="text" aria-pressed="false">纯文本</button>
      </div>`;
  }

  async function openModuleFloatPanel(moduleName = "today", targetTab = null) {
    const mod = AGENT_MOD_META[moduleName] ? moduleName : "today";
    const modMeta = AGENT_MOD_META[mod];
    if (_todayFloatCloseTimer) {
      clearTimeout(_todayFloatCloseTimer);
      _todayFloatCloseTimer = null;
    }
    if (mod === "today" && !state._todayFloatViewMode) {
      state._todayFloatViewMode = "timeline";
    }
    if (mod === "drafts" && targetTab && targetTab.id && targetTab.id !== "__empty__") {
      state.selectedDraftId = targetTab.id;
      state.selectedDraftVersion = null;
      state.selectedDraftViewMode = null;
    }
    if (mod === "reviews" && targetTab && targetTab.id && targetTab.id !== "__empty__") {
      state.activeReviewId = targetTab.id;
    }

    let backdrop = document.getElementById("agent-today-float-backdrop");
    if (!backdrop) {
      backdrop = document.createElement("div");
      backdrop.id = "agent-today-float-backdrop";
      backdrop.className = "today-float-backdrop";
      backdrop.setAttribute("aria-hidden", "true");
      backdrop.onclick = () => closeTodayFloatPanel();
      document.body.appendChild(backdrop);
    }

    let panel = document.getElementById("agent-today-float-panel");
    if (panel && panel.dataset.floatModule !== mod) {
      panel.remove();
      panel = null;
    }

    if (!panel) {
      panel = document.createElement("aside");
      panel.id = "agent-today-float-panel";
      panel.className = `today-float-panel is-mod-${mod}`;
      panel.dataset.floatModule = mod;
      panel.setAttribute("role", "dialog");
      panel.setAttribute("aria-modal", "false");
      panel.setAttribute("aria-labelledby", "today-float-title");
      panel.innerHTML = `
        <div class="today-float-header">
          <div class="today-float-title-group">
            <h2 class="today-float-title" id="today-float-title">${escapeHtml(mod === "today" ? "今日日程（0/0）" : modMeta.docLabel)}</h2>
          </div>
          <div class="today-float-header-actions">
            ${_buildFloatPanelHeaderControlsHtml(mod)}
            <button type="button" class="modal-close-btn today-float-close-btn" id="btn-today-float-close" aria-label="关闭${escapeHtml(modMeta.docLabel)}面板" title="关闭 (Esc)">
              <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M4 4l8 8M12 4l-8 8"/></svg>
            </button>
          </div>
        </div>
        <div class="today-float-body" id="today-float-body">
          <div class="today-float-loading">加载${escapeHtml(modMeta.docLabel)}中…</div>
        </div>
      `;
      document.body.appendChild(panel);

      panel.querySelectorAll("[data-float-sched-mode]").forEach((btn) => {
        btn.onclick = () => {
          const nextMode = btn.dataset.floatSchedMode === "list" ? "list" : "timeline";
          if (state._todayFloatViewMode === nextMode) return;
          state._todayFloatViewMode = nextMode;
          _renderTodayFloatPanelBody(panel);
        };
      });
      panel.querySelectorAll("[data-float-draft-sub]").forEach((btn) => {
        btn.onclick = () => {
          const nextSub = btn.dataset.floatDraftSub === "structured" ? "structured" : "markdown";
          if (state.draftSubView === nextSub) return;
          state.draftSubView = nextSub;
          _renderDraftsFloatPanelBody(panel);
        };
      });
      panel.querySelectorAll("[data-float-goal-lvl]").forEach((btn) => {
        btn.onclick = () => {
          state._goalsFloatFilter = btn.dataset.floatGoalLvl || "all";
          _renderGoalsFloatPanelBody(panel);
        };
      });
      panel.querySelectorAll("[data-float-rev-mode]").forEach((btn) => {
        btn.onclick = () => {
          const nextMode = btn.dataset.floatRevMode === "text" ? "text" : "chart";
          if (state.reviewDisplayMode === nextMode) return;
          state.reviewDisplayMode = nextMode;
          _renderReviewsFloatPanelBody(panel);
        };
      });
      const closeBtn = panel.querySelector("#btn-today-float-close");
      if (closeBtn) closeBtn.onclick = () => closeTodayFloatPanel();
    }

    if (_todayFloatEscHandler) {
      document.removeEventListener("keydown", _todayFloatEscHandler);
    }
    _todayFloatEscHandler = (e) => {
      if (e.key !== "Escape") return;
      if (document.querySelector(".modal-overlay:not(.hidden), .confirm-overlay, .np-popover")) return;
      closeTodayFloatPanel();
    };
    document.addEventListener("keydown", _todayFloatEscHandler);

    // Paint cached data immediately when available so expansion feels instant
    if (
      (mod === "today" && Array.isArray(state.tasks) && state.tasks.length) ||
      (mod === "drafts" && state.activeDraft && state.activeDraft.id === state.selectedDraftId) ||
      (mod === "goals" && Array.isArray(state.goals) && state.goals.length) ||
      (mod === "reviews" && Array.isArray(state.reviews) && state.reviews.length)
    ) {
      _renderModuleFloatPanelBody(panel, mod, targetTab);
    }

    document.body.classList.add("has-today-float-open");
    requestAnimationFrame(() => {
      backdrop.classList.add("is-open");
      panel.classList.add("is-open");
    });

    await _fetchModuleDataForFloatPanel(mod, targetTab);
    if (document.body.contains(panel) && panel.classList.contains("is-open") && panel.dataset.floatModule === mod) {
      _renderModuleFloatPanelBody(panel, mod, targetTab);
    }
  }

  function openTodayFloatPanel(targetTab = null) {
    return openModuleFloatPanel("today", targetTab);
  }

  function unmountAgentEdgeChrome() {
    _stopMomentumClock();
    _hideTopbarHistoryBtn();
    closeTodayFloatPanel({ immediate: true });
    if (state.agentRailOpenByModule) {
      Object.keys(state.agentRailOpenByModule).forEach((k) => {
        state.agentRailOpenByModule[k] = false;
      });
    }
    const toc = document.getElementById("agent-edge-toc");
    if (toc) toc.remove();
    const ret = document.getElementById("agent-edge-return");
    if (ret) ret.remove();
    document.body.classList.remove("has-agent-edge-toc", "has-agent-edge-return", "has-today-momentum");
    if (_edgeReturnEscHandler) {
      document.removeEventListener("keydown", _edgeReturnEscHandler);
      _edgeReturnEscHandler = null;
    }
    if (_agentStopEscHandler) {
      document.removeEventListener("keydown", _agentStopEscHandler);
      _agentStopEscHandler = null;
    }
  }

  function _prefersReducedMotion() {
    try {
      return Boolean(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
    } catch {
      return false;
    }
  }

  let _pushTransitionBusy = false;

  async function _runPushTransition(container, direction, renderNextFn) {
    if (!container || _prefersReducedMotion()) {
      await renderNextFn();
      return;
    }
    if (_pushTransitionBusy) return;
    _pushTransitionBusy = true;

    const pushLeft = direction === "left";
    const mainArea = container.closest(".main-area") || document.body;
    const rect = container.getBoundingClientRect();
    const cs = window.getComputedStyle(container);
    const origScroll = container.querySelector("[data-agent-chat-scroll]");
    const savedInnerScroll = origScroll ? origScroll.scrollTop : 0;

    // 1. Freeze outgoing view at exact pixel-for-pixel screen position & padding (ZERO upward lift / shift!)
    const overlay = document.createElement("div");
    overlay.className = "clotho-push-overlay";

    const ghost = document.createElement("div");
    ghost.className = "clotho-push-outgoing";
    ghost.style.top = `${rect.top}px`;
    ghost.style.left = `${rect.left}px`;
    ghost.style.width = `${rect.width}px`;
    ghost.style.height = `${rect.height}px`;
    ghost.style.paddingTop = cs.paddingTop;
    ghost.style.paddingRight = cs.paddingRight;
    ghost.style.paddingBottom = cs.paddingBottom;
    ghost.style.paddingLeft = cs.paddingLeft;
    ghost.innerHTML = container.innerHTML;
    // Strip duplicate IDs in visual ghost so real DOM queries inside renderNextFn never hit the ghost
    ghost.querySelectorAll("[id]").forEach((node) => node.removeAttribute("id"));
    if (savedInnerScroll > 0) {
      const ghostScroll = ghost.querySelector("[data-agent-chat-scroll]");
      if (ghostScroll) ghostScroll.scrollTop = savedInnerScroll;
    }
    overlay.appendChild(ghost);
    document.body.appendChild(overlay);

    // Hide live container while rendering incoming view beneath the solid ghost (zero flash!)
    document.body.classList.add("is-push-transitioning");
    if (mainArea && mainArea.classList) mainArea.classList.add("is-push-clip");
    container.style.transition = "none";
    container.style.opacity = "0";
    container.style.pointerEvents = "none";

    try {
      await renderNextFn();
      window.scrollTo({ top: 0, behavior: "instant" });

      // 2. Place incoming live container cleanly offscreen at opacity: 0 for synchronized push + fade
      const inStart = pushLeft ? "translate3d(42%, 0, 0)" : "translate3d(-42%, 0, 0)";
      const outEnd = pushLeft ? "translate3d(-42%, 0, 0)" : "translate3d(42%, 0, 0)";

      container.style.transition = "none";
      container.style.transform = inStart;
      container.style.opacity = "0";
      ghost.style.transition = "none";
      ghost.style.transform = "translate3d(0, 0, 0)";
      ghost.style.opacity = "1";
      void container.offsetWidth;

      // 3. Synchronized 60fps horizontal push/pull + smooth crossfade (渐隐渐显)
      const durMs = 340;
      const ease = "cubic-bezier(0.22, 1, 0.36, 1)";
      await new Promise((resolve) => {
        requestAnimationFrame(() => {
          ghost.style.transition = `transform ${durMs}ms ${ease}, opacity ${Math.round(durMs * 0.78)}ms ease`;
          container.style.transition = `transform ${durMs}ms ${ease}, opacity ${durMs}ms ease`;
          ghost.style.transform = outEnd;
          ghost.style.opacity = "0";
          container.style.transform = "translate3d(0, 0, 0)";
          container.style.opacity = "1";
          setTimeout(resolve, durMs + 25);
        });
      });
    } finally {
      overlay.remove();
      container.style.transition = "";
      container.style.transform = "";
      container.style.opacity = "";
      container.style.pointerEvents = "";
      document.body.classList.remove("is-push-transitioning");
      if (mainArea && mainArea.classList) mainArea.classList.remove("is-push-clip");
      _pushTransitionBusy = false;
    }
  }

  function mountEdgeReturnBookmark(moduleName) {
    unmountAgentEdgeChrome();
    const modMeta = AGENT_MOD_META[moduleName] || AGENT_MOD_META.drafts;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.id = "agent-edge-return";
    btn.className = "agent-edge-return-tab";
    btn.setAttribute("aria-label", `返回${modMeta.railTitle}`);
    btn.innerHTML = `
      <span class="agent-edge-return-arrow" aria-hidden="true">
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M10.5 3.5L5.5 8l5 4.5"/></svg>
      </span>
      <span class="agent-edge-return-label">返回会话</span>
    `;
    btn.onclick = () => flipToChatFace(moduleName);
    document.body.appendChild(btn);
    document.body.classList.add("has-agent-edge-return");
    document.body.classList.remove("has-agent-edge-toc");

    _edgeReturnEscHandler = (e) => {
      if (e.key !== "Escape") return;
      if (document.querySelector(".modal-overlay:not(.hidden), .confirm-overlay, .np-popover")) return;
      const tag = (document.activeElement && document.activeElement.tagName || "").toLowerCase();
      if (tag === "input" || tag === "textarea" || tag === "select") return;
      flipToChatFace(moduleName);
    };
    document.addEventListener("keydown", _edgeReturnEscHandler);
  }

  function mountEdgeTocDom(moduleName, tabs = [], { animate = false } = {}) {
    const modMeta = AGENT_MOD_META[moduleName] || AGENT_MOD_META.drafts;
    const items = Array.isArray(tabs) && tabs.length
      ? tabs
      : [
          {
            id: "__empty__",
            module: moduleName,
            title: `查看${modMeta.docLabel}详情页`,
            short_title: `查看${modMeta.docLabel}`,
            badge: modMeta.docLabel,
            period_key: "",
          },
        ];

    const tabSig = `${moduleName}|${items.map((t) => `${t.id || ""}:${t.title || ""}:${t.progress ?? ""}`).join(";")}`;
    const prevAside = document.getElementById("agent-edge-toc");
    if (!animate && prevAside && prevAside.dataset.edgeSig === tabSig) {
      return;
    }
    const hadEntering = Boolean(prevAside && prevAside.querySelector(".is-edge-entering"));
    if (prevAside) prevAside.remove();
    const ret = document.getElementById("agent-edge-return");
    if (ret) ret.remove();

    const shouldAnim = Boolean((animate || hadEntering) && !_prefersReducedMotion());
    const aside = document.createElement("aside");
    aside.id = "agent-edge-toc";
    aside.className = "agent-edge-toc";
    aside.dataset.edgeSig = tabSig;
    aside.setAttribute("aria-label", `${modMeta.docLabel}快速翻页书签`);
    aside.innerHTML = `
      <div class="agent-edge-toc-stack">
        ${items
          .map((t, idx) => {
            const z = 30 - idx;
            const isPrimary = idx === 0;
            const badgeText = t.badge || modMeta.docLabel;
            const metaLine = [t.period_key || "", typeof t.progress === "number" ? `${t.progress}%` : ""].filter(Boolean).join(" · ");
            return `
              <button
                type="button"
                class="agent-edge-tab ${isPrimary ? "is-primary" : ""} ${shouldAnim ? "is-edge-entering" : ""}"
                data-edge-idx="${idx}"
                data-edge-id="${escapeHtml(t.id || "")}"
                style="--edge-z:${z};--edge-i:${idx}"
                title="点击展开「${escapeHtml(t.title || modMeta.docLabel)}」悬浮面板"
              >
                <span class="agent-edge-tab-notch" aria-hidden="true"></span>
                <span class="agent-edge-tab-content">
                  <span class="agent-edge-tab-top">
                    <span class="agent-edge-tab-badge">${escapeHtml(badgeText)}</span>
                    ${metaLine ? `<span class="agent-edge-tab-period">${escapeHtml(metaLine)}</span>` : ""}
                  </span>
                  <span class="agent-edge-tab-title-line">
                    <span class="agent-edge-tab-label">${escapeHtml(t.title || t.short_title || modMeta.docLabel)}</span>
                    <span class="agent-edge-tab-arrow" aria-hidden="true">←</span>
                  </span>
                </span>
              </button>
            `;
          })
          .join("")}
      </div>
    `;
    aside.querySelectorAll(".agent-edge-tab").forEach((btn, idx) => {
      if (shouldAnim) {
        const clearEdge = () => btn.classList.remove("is-edge-entering");
        btn.addEventListener("animationend", clearEdge, { once: true });
        setTimeout(clearEdge, 580 + idx * 60);
      }
      btn.onclick = () => {
        const i = Number(btn.dataset.edgeIdx || 0);
        const targetTab = items[i] || items[0];
        openModuleFloatPanel(moduleName, targetTab);
      };
    });
    document.body.appendChild(aside);
    document.body.classList.add("has-agent-edge-toc");
    document.body.classList.remove("has-agent-edge-return");
  }

  async function refreshEdgeTabsForModule(moduleName, reqOpts = {}) {
    if (!AGENT_MOD_META[moduleName]) return;
    if (state.view !== moduleName || state.agentFlipFace[moduleName] === "doc") return;
    try {
      const res = await request(`/api/agent/edge-tabs?module=${encodeURIComponent(moduleName)}`, reqOpts);
      const tabs = Array.isArray(res && res.tabs) ? res.tabs : [];
      state.agentEdgeTabsByModule[moduleName] = tabs;
      if (state.view === moduleName && state.agentFlipFace[moduleName] !== "doc") {
        mountEdgeTocDom(moduleName, tabs);
      }
    } catch {
      if (state.view === moduleName && state.agentFlipFace[moduleName] !== "doc") {
        mountEdgeTocDom(moduleName, state.agentEdgeTabsByModule[moduleName] || []);
      }
    }
  }

  async function flipToDocFace(moduleName, tab = null) {
    const container = document.getElementById("view-container");
    if (!container || _pushTransitionBusy) return;

    // Preserve any unsent input text & scroll position of the chat face
    const chatInput = container.querySelector("[data-agent-chat-input]");
    if (chatInput) state.agentDraftInputs[moduleName] = chatInput.value || "";
    const chatScroll = container.querySelector("[data-agent-chat-scroll]");
    if (chatScroll) state.agentChatScrollTop[moduleName] = chatScroll.scrollTop;

    // Pre-select the exact document referenced by the clicked edge tab
    if (tab && tab.id && tab.id !== "__empty__") {
      if (moduleName === "drafts") {
        state.selectedDraftId = tab.id;
        state.selectedDraftVersion = null;
      } else if (moduleName === "reviews") {
        state.activeReviewId = tab.id;
      } else if (moduleName === "today" && tab.period_key) {
        state.selectedDate = tab.period_key;
      } else if (moduleName === "goals") {
        state.goalsFilter = tab.level || "all";
        state._focusGoalId = tab.id;
      }
    }

    state.agentFlipFace[moduleName] = "doc";

    await _runPushTransition(container, "left", async () => {
      unmountAgentEdgeChrome();
      const navCtx = { navSeq: state._navSeq };
      if (moduleName === "today" && typeof renderTodayView === "function") {
        await renderTodayView(navCtx, { forceDocFace: true });
      } else if (moduleName === "drafts" && typeof renderDraftsView === "function") {
        await renderDraftsView(navCtx, { forceDocFace: true });
      } else if (moduleName === "goals" && typeof renderGoalsView === "function") {
        await renderGoalsView(navCtx, { forceDocFace: true });
      } else if (moduleName === "reviews" && typeof renderReviewsView === "function") {
        await renderReviewsView(navCtx, { forceDocFace: true });
      }
      if (state.view === moduleName && state.agentFlipFace[moduleName] === "doc") {
        mountEdgeReturnBookmark(moduleName);
      }
      if (window.ClothoUI && typeof window.ClothoUI.applyViewBentoEffects === "function") {
        window.ClothoUI.applyViewBentoEffects(container, { stagger: true });
      }
    });
  }

  async function flipToChatFace(moduleName) {
    const container = document.getElementById("view-container");
    if (!container || _pushTransitionBusy) return;
    state.agentFlipFace[moduleName] = "chat";

    await _runPushTransition(container, "right", async () => {
      unmountAgentEdgeChrome();
      await renderAgentFlipWorkspace(moduleName, { navSeq: state._navSeq });
      if (window.ClothoUI && typeof window.ClothoUI.applyViewBentoEffects === "function") {
        window.ClothoUI.applyViewBentoEffects(container, { stagger: true });
      }
    });
  }

  async function renderAgentFlipWorkspace(moduleName, navCtx = null) {
    const container = document.getElementById("view-container");
    if (!container) return;
    state.agentFlipFace[moduleName] = "chat";
    const reqOpts = navCtx && navCtx.signal ? { signal: navCtx.signal } : {};
    // Paint cached edge tabs immediately with staggered slide-in while refreshing fresh tabs silently in background
    mountEdgeTocDom(moduleName, state.agentEdgeTabsByModule[moduleName] || [], { animate: true });
    refreshEdgeTabsForModule(moduleName, reqOpts);
    await renderAgentWorkspaceInto(container, moduleName, {
      navCtx,
      isDrawer: false,
      isChatFirst: true,
      onAdopted: async () => {
        await refreshEdgeTabsForModule(moduleName);
        await refreshTodayFloatPanelIfOpen(moduleName);
      },
    });
    if (window.ClothoUI && typeof window.ClothoUI.applyViewBentoEffects === "function") {
      window.ClothoUI.applyViewBentoEffects(container, { stagger: false });
    }
  }

  async function renderAgentWorkspaceView(moduleName, navCtx = null) {
    return renderAgentFlipWorkspace(moduleName, navCtx);
  }

  async function renderAgentWorkspaceInto(mountEl, moduleName, opts = {}) {
    if (!mountEl) return;
    const { navCtx = null, isDrawer = false, isChatFirst = false, onCloseDrawer = null, onAdopted = null } = opts;
    const mountSeq = ++_agentMountSeq;
    const seq = navCtx ? navCtx.navSeq : state._navSeq;
    const signal = navCtx ? navCtx.signal : undefined;
    const reqOpts = signal ? { signal } : {};
    const isGoals = moduleName === "goals";
    const isDrafts = moduleName === "drafts";
    const isReviews = moduleName === "reviews";
    const isTodayMomentum = Boolean(isChatFirst);
    const expectedView = moduleName;
    const modMeta = AGENT_MOD_META[moduleName] || AGENT_MOD_META.drafts;
    document.body.classList.toggle("has-today-momentum", isTodayMomentum);
    state.agentRailOpenByModule = state.agentRailOpenByModule || {};
    const isRailOpenInitial = Boolean(isTodayMomentum && state.agentRailOpenByModule[moduleName]);

    const isStaleMount = () => {
      if (mountSeq !== _agentMountSeq) return true;
      if (!document.body.contains(mountEl)) return true;
      if (isNavStale({ navSeq: seq }, expectedView)) return true;
      return false;
    };

    // Handle pending cross-module handoff (e.g. from Review 30s Brief or Annual Goal decomposition)
    const pendingSeed =
      state.agentPendingSeedPrompt && state.agentPendingSeedPrompt.module === moduleName
        ? state.agentPendingSeedPrompt
        : null;
    if (pendingSeed) {
      state.agentPendingSeedPrompt = null;
    }

    const [sessRes] = await Promise.all([
      request(`/api/agent/sessions?module=${encodeURIComponent(moduleName)}`, reqOpts).catch(() => ({ sessions: [] })),
    ]);
    if (isStaleMount()) return;

    const sessions = Array.isArray(sessRes.sessions) ? sessRes.sessions : [];
    state.agentSessionsByModule[moduleName] = sessions;

    let activeId = state.activeAgentSessionByModule[moduleName];
    if (pendingSeed) {
      activeId = null;
      setActiveAgentSession(moduleName, null);
    } else if (activeId && !sessions.some((s) => s.id === activeId)) {
      activeId = null;
      setActiveAgentSession(moduleName, null);
    }

    let activeSession = null;
    if (activeId) {
      const detailRes = await request(`/api/agent/sessions/${encodeURIComponent(activeId)}`, reqOpts).catch(() => null);
      if (isStaleMount()) return;
      activeSession = detailRes && detailRes.session ? detailRes.session : null;
    }

    const activeList = sessions.filter((s) => s.status !== "archived");
    const archivedList = sessions.filter((s) => s.status === "archived");
    const defaultLevel =
      moduleName === "goals"
        ? state._agentGoalLevel || "year"
        : moduleName === "drafts"
        ? state._agentDraftLevel || "week"
        : moduleName === "reviews"
        ? state._agentReviewLevel || "week"
        : "day";

    const userName = getCurrentUserDisplayName();
    const greeting = getTimeGreeting();
    const welcomeTitleMap = {
      today: `${greeting}，${userName}。今天打算怎么安排，或者刚起床需要重新排一下？`,
      drafts: `${greeting}，${userName}。这段时间想重点忙些什么？`,
      goals: `${greeting}，${userName}。最近心里有什么想达成的事？随口聊聊就行`,
      reviews: `${greeting}，${userName}。一起来复盘一下这段时间的执行节奏吧`,
    };
    const welcomeTitle = welcomeTitleMap[moduleName] || welcomeTitleMap.drafts;
    const welcomeSub = modMeta.welcomeSub;
    const icebreakers = _getIcebreakersFor(moduleName, defaultLevel);

    const msgs = activeSession && Array.isArray(activeSession.messages) ? activeSession.messages : [];
    const inFlight = activeSession ? state.agentInFlightSessions[activeSession.id] || null : null;
    const showWelcome = !activeSession || (msgs.length === 0 && !inFlight);
    const isArchived = Boolean(activeSession && activeSession.status === "archived");

    // Check if the last persisted message is an unanswered user message (e.g. previous request timed out or errored)
    const lastMsg = msgs.length ? msgs[msgs.length - 1] : null;
    const needsRetryReply = Boolean(!inFlight && !isArchived && activeSession && lastMsg && lastMsg.role === "user");

    // Identify latest assistant message with questions & latest message with draft
    let latestQuestionMsgId = null;
    let latestDraftMsgId = null;
    for (let i = msgs.length - 1; i >= 0; i -= 1) {
      const m = msgs[i];
      if (m.role !== "assistant") continue;
      const meta = m.payload || m.meta || {};
      if (!latestQuestionMsgId && Array.isArray(meta.questions) && meta.questions.length) {
        latestQuestionMsgId = m.id;
      }
      if (!latestDraftMsgId && (meta.draft || meta.draft_payload)) {
        latestDraftMsgId = m.id;
      }
    }

    const renderSessionRow = (s) => {
      const isAct = activeSession && activeSession.id === s.id;
      const isArch = s.status === "archived";
      const isBusy = Boolean(state.agentInFlightSessions[s.id]);
      return `
        <div class="agent-sess-item ${isAct ? "active" : ""} ${isArch ? "is-archived" : ""}">
          <button type="button" class="agent-sess-select-btn" data-sess-id="${escapeHtml(s.id)}" aria-current="${isAct ? "true" : "false"}">
            <span class="agent-sess-title">${isBusy ? `<span class="agent-live-dot" aria-hidden="true"></span>` : ""}${escapeHtml(s.title || "新对话")}</span>
            <span class="agent-sess-meta">
              <span>${escapeHtml(LEVEL_CN[s.level] || s.level || "")}</span>
              ${s.period_key ? `<span>· ${escapeHtml(s.period_key)}</span>` : ""}
              ${isBusy ? `<span class="agent-sess-busy">生成中…</span>` : isArch ? `<span class="agent-sess-lock">已归档</span>` : ""}
            </span>
          </button>
          <button type="button" class="ghost-icon-btn agent-sess-del-btn" data-del-sess="${escapeHtml(s.id)}" title="删除对话" aria-label="删除对话「${escapeHtml(s.title || "新对话")}」">
            <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 4.2h11M5.8 4.2V2.9a.7.7 0 0 1 .7-.7h3a.7.7 0 0 1 .7.7v1.3M3.8 4.2l.7 8.9a1.1 1.1 0 0 0 1.1 1h4.8a1.1 1.1 0 0 0 1.1-1l.7-8.9"/></svg>
          </button>
        </div>
      `;
    };

    const nextDecomposeMeta = (() => {
      if (!isArchived || !activeSession) return null;
      if (isGoals && activeSession.level === "year") {
        return {
          label: "接着拆成这个月的目标 →",
          targetModule: "goals",
          level: "month",
          periodKey: defaultPeriodForAgentLevel("month"),
          prompt: `我刚定下了年度目标「${activeSession.title}」，帮我顺手拆一下这个月（${defaultPeriodForAgentLevel("month")}）最该先抓的月度目标吧，别排太满。`,
        };
      }
      if (isGoals && activeSession.level === "month") {
        return {
          label: "接着拆成本周的小目标 →",
          targetModule: "goals",
          level: "week",
          periodKey: defaultPeriodForAgentLevel("week"),
          prompt: `我刚定下了月度目标「${activeSession.title}」，帮我拆一下这周（${defaultPeriodForAgentLevel("week")}）最关键的几个小里程碑吧。`,
        };
      }
      if (isGoals && activeSession.level === "week") {
        return {
          label: "顺手把这周日程也排了 →",
          targetModule: "drafts",
          level: "week",
          periodKey: activeSession.period_key || defaultPeriodForAgentLevel("week"),
          prompt: `我刚定下了这周的目标「${activeSession.title}」，帮我顺手出一版这周的日程安排吧（给我硬核、普通、休闲三档挑挑）。`,
        };
      }
      return null;
    })();

    const threadMessagesHtml = msgs
      .map((m) => {
        if (m.role === "system") {
          return `
            <div class="agent-system-notice">
              <span>${escapeHtml(m.content || "")}</span>
            </div>
          `;
        }
        if (m.role === "user") {
          const canEdit = !isArchived && !inFlight && Boolean(m.id);
          return `
            <div class="agent-msg agent-msg-user" data-user-msg-id="${escapeHtml(m.id || "")}">
              <div class="agent-user-bubble-wrap">
                ${
                  canEdit
                    ? `<button type="button" class="ghost-icon-btn agent-msg-edit-btn" data-edit-msg-id="${escapeHtml(m.id)}" title="编辑并重新生成" aria-label="编辑并重新生成">
                         <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M11.4 2.6a1.4 1.4 0 0 1 2 2L5.6 12.4l-2.8.8.8-2.8 7.8-7.8Z"/></svg>
                       </button>`
                    : ""
                }
                <div class="agent-msg-bubble user-bubble">
                  <div class="md-body">${renderMarkdown(m.content || "")}</div>
                </div>
              </div>
            </div>
          `;
        }
        const meta = m.payload || m.meta || {};
        const isOffTopic = meta.intent === "off_topic";
        let wcHtml = "";
        let qHtml = "";
        let draftHtml = "";
        let compHtml = "";
        let memHtml = "";
        const isLastAsst = m.id === (msgs.slice().reverse().find((x) => x.role === "assistant") || {}).id;
        try {
          wcHtml = renderAgentWorkloadCardHtml(meta.workload_check || meta.reality_check);
          qHtml = renderAgentQuestionsHtml(m, !isArchived && !inFlight && !needsRetryReply && m.id === latestQuestionMsgId);
          const rawDraftObj = meta.draft || meta.draft_payload;
          const hasDraftObj = Boolean(
            rawDraftObj &&
            typeof rawDraftObj === "object" &&
            (
              rawDraftObj.title ||
              rawDraftObj.markdown ||
              rawDraftObj.summary ||
              rawDraftObj.brief_30s ||
              (Array.isArray(rawDraftObj.objectives) && rawDraftObj.objectives.length) ||
              (Array.isArray(rawDraftObj.key_results) && rawDraftObj.key_results.length) ||
              (Array.isArray(rawDraftObj.tasks) && rawDraftObj.tasks.length)
            )
          );
          draftHtml = hasDraftObj
            ? isGoals
              ? renderAgentGoalDraftHtml(m, activeSession, m.id === latestDraftMsgId)
              : isReviews
              ? renderAgentReviewDraftHtml(m, activeSession, m.id === latestDraftMsgId)
              : isDrafts
              ? renderAgentPlanDraftHtml(m, activeSession, m.id === latestDraftMsgId)
              : ""
            : "";
          compHtml = renderAgentCompanionCardHtml(meta, activeSession, isLastAsst);
          memHtml = renderDetectedMemoriesHtml(meta);
        } catch (renderErr) {
          console.error("Agent message card render failed:", renderErr);
          draftHtml = `<div class="agent-retry-bar"><span>这条方案卡片渲染遇到了一点格式异常，已保留上方文字说明。</span></div>`;
        }
        const proseContent = String(m.content || "").trim();
        return `
          <div class="agent-msg agent-msg-assistant">
            <div class="agent-avatar-mark" aria-hidden="true">
              <img src="/icons/icon.svg?v=7" alt="" width="20" height="20" />
            </div>
            <div class="agent-msg-body">
              ${isOffTopic ? `<div class="agent-offtopic-pill">话题范围提示</div>` : ""}
              ${
                proseContent
                  ? `<div class="agent-msg-bubble assistant-bubble"><div class="agent-msg-prose md-body">${renderMarkdown(proseContent)}</div></div>`
                  : ""
              }
              ${wcHtml}
              ${qHtml}
              ${draftHtml}
              ${compHtml}
              ${memHtml}
            </div>
          </div>
        `;
      })
      .join("");

    // If an in-flight request's optimistic user message hasn't been persisted in `msgs` yet, append it visually
    const optimisticInFlightBubbleHtml =
      inFlight &&
      inFlight.optimisticText &&
      !(lastMsg && lastMsg.role === "user" && String(lastMsg.content || "").trim() === String(inFlight.optimisticText).trim())
        ? `
          <div class="agent-msg agent-msg-user">
            <div class="agent-msg-bubble user-bubble">
              <div class="md-body">${renderMarkdown(inFlight.optimisticText)}</div>
            </div>
          </div>
        `
        : "";

    const retryBarHtml = needsRetryReply
      ? `
        <div class="agent-retry-bar" id="agent-retry-bar">
          <div class="agent-retry-bar-text">
            <span>上一条还没收到回复（可能是网络波动或模型超时），可以直接重试，不用再输入一遍。</span>
          </div>
          <button type="button" class="btn btn-primary btn-sm" id="agent-retry-last-btn">
            重新生成回复
          </button>
        </div>
      `
      : "";

    const challengePromptHtml = isDrafts && !inFlight && !needsRetryReply ? renderAgentChallengesPromptHtml(activeSession) : "";

    const momentumQuestionMap = {
      today: "今天想先推进哪件事，或者有变化需要重排吗？",
      drafts: "这段时间想重点推进什么计划，或者哪几天比较忙？",
      goals: "最近心里有什么想达成的目标，随口聊聊就好？",
      reviews: "一起来复盘这段时间的节奏，哪里顺、哪里卡住了？",
    };
    const momentumQuestion = momentumQuestionMap[moduleName] || momentumQuestionMap.today;

    const levelOptions = modMeta.levelOptions || ["week"];
    const savedInputDraft = state.agentDraftInputs[moduleName] || "";
    const composerBoxHtml = `
      <div class="agent-composer-box ${inFlight ? "is-generating" : ""}">
        <textarea
          class="agent-chat-textarea"
          data-agent-chat-input
          rows="1"
          placeholder="${escapeHtml(modMeta.placeholder)}"
        >${escapeHtml(savedInputDraft)}</textarea>
        <div class="agent-composer-footer">
          <span class="agent-composer-hint" data-agent-composer-hint>${
            inFlight
              ? "正在生成中 · 点击右侧「停止」或按 Esc 可立即取消并回填修改"
              : "支持 Markdown · Enter 发送 · Shift+Enter 换行"
          }</span>
          <div class="agent-composer-btns">
            <button type="button" class="btn btn-sm agent-stop-btn ${inFlight ? "" : "hidden"}" data-agent-stop-btn aria-label="停止生成并取消" title="停止生成并撤回修改 (Esc)">
              <svg width="12" height="12" viewBox="0 0 12 12" fill="currentColor" aria-hidden="true"><rect x="1.5" y="1.5" width="9" height="9" rx="2"/></svg>
              <span>停止</span>
            </button>
            <button type="button" class="btn btn-primary btn-sm agent-send-btn ${inFlight ? "hidden" : ""}" data-agent-send-btn aria-label="发送">
              <span>发送</span>
              <svg width="14" height="14" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M17.5 2.5L9.2 10.8"/>
                <path d="M17.5 2.5L12.2 17.5L9.2 10.8L2.5 7.8L17.5 2.5Z"/>
              </svg>
            </button>
          </div>
        </div>
      </div>`;

    mountEl.innerHTML = `
      <div class="agent-workspace ${isDrawer ? "is-drawer" : ""} ${isChatFirst ? "is-chat-first" : ""} ${isTodayMomentum ? "is-today-momentum" : ""} ${isTodayMomentum && showWelcome ? "is-momentum-welcome" : ""} ${isRailOpenInitial ? "is-rail-open is-rail-instant" : ""}" data-agent-module="${moduleName}" data-agent-workspace>
        ${
          isChatFirst && !isTodayMomentum
            ? `
          <button type="button" class="agent-history-orb" data-agent-rail-open aria-label="展开历史会话 (${sessions.length})" title="历史会话 (${sessions.length})">
            <svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <circle cx="10" cy="10" r="7.2"/>
              <path d="M10 6.2V10l2.6 1.8"/>
            </svg>
            <span class="agent-history-orb-label">历史会话</span>
            ${sessions.length ? `<span class="agent-history-orb-count">${sessions.length > 99 ? "99+" : sessions.length}</span>` : ""}
          </button>`
            : ""
        }
        <div class="agent-rail-backdrop" data-agent-rail-backdrop></div>
        <aside class="agent-sessions-rail" id="agent-sessions-rail" data-agent-sessions-rail>
          <div class="agent-rail-head">
            <span class="agent-rail-title">${escapeHtml(modMeta.railTitle)}</span>
            <div class="agent-rail-head-actions">
              <button type="button" class="btn btn-sm agent-new-chat-btn" data-agent-new-btn>
                + 新对话
              </button>
              <button type="button" class="modal-close-btn agent-rail-mobile-close" data-agent-rail-close aria-label="收起历史对话" title="收起">
                <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M4 4l8 8M12 4l-8 8"/></svg>
              </button>
            </div>
          </div>

          <div class="agent-rail-scroll">
            <div class="agent-rail-group">
              <div class="agent-rail-group-label">进行中 (${activeList.length})</div>
              ${
                activeList.length
                  ? activeList.map(renderSessionRow).join("")
                  : `<div class="agent-rail-empty">还没有进行中的对话</div>`
              }
            </div>
            <div class="agent-rail-group">
              <div class="agent-rail-group-label">已定案归档 (${archivedList.length})</div>
              ${
                archivedList.length
                  ? archivedList.map(renderSessionRow).join("")
                  : `<div class="agent-rail-empty">定下来的方案会收在这里</div>`
              }
            </div>
          </div>

          <div class="agent-rail-footer">
            ${
              isDrawer
                ? `<button type="button" class="btn btn-sm agent-classic-link-btn" data-agent-close-drawer>收起对话，返回${escapeHtml(modMeta.docLabel)}</button>`
                : isTodayMomentum
                ? `<button type="button" class="btn btn-sm agent-classic-link-btn" data-agent-open-today-float>展开${escapeHtml(modMeta.docLabel)}面板 →</button>`
                : `<button type="button" class="btn btn-sm agent-classic-link-btn" data-agent-flip-doc>翻页查看${escapeHtml(modMeta.docLabel)} →</button>`
            }
          </div>
        </aside>

        <section class="agent-chat-stage">
          ${
            !showWelcome || isTodayMomentum
              ? `
            <div class="agent-stage-topbar ${showWelcome ? "is-welcome-hidden" : ""}" data-agent-stage-topbar>
              <div class="agent-stage-title-wrap">
                ${
                  !isChatFirst
                    ? `<button type="button" class="btn btn-sm agent-mobile-rail-trigger" data-agent-rail-open aria-label="展开历史对话">
                         <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M2.5 4h11M2.5 8h11M2.5 12h7.5"/></svg>
                         <span>历史 (${sessions.length})</span>
                       </button>`
                    : ""
                }
                <span class="agent-stage-title" data-agent-stage-title>${escapeHtml((activeSession && activeSession.title) || modMeta.railTitle)}</span>
                <span class="badge ${isArchived ? "badge-approved" : "badge-draft"}" data-agent-stage-badge>${isArchived ? "已采纳归档" : inFlight ? "生成中…" : "讨论中"}</span>
                <span class="agent-stage-scope" data-agent-stage-scope>${activeSession && activeSession.period_key ? `${escapeHtml(LEVEL_CN[activeSession.level] || "")} · ${escapeHtml(activeSession.period_key)}` : ""}</span>
              </div>
              <div class="agent-stage-actions">
                <button type="button" class="btn btn-sm" data-agent-new-btn>+ 新对话</button>
              </div>
            </div>`
              : !isChatFirst
              ? `
            <div class="agent-mobile-history-bar">
              <button type="button" class="btn btn-sm agent-mobile-rail-trigger" data-agent-rail-open aria-label="展开历史对话">
                <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M2.5 4h11M2.5 8h11M2.5 12h7.5"/></svg>
                <span>历史对话 (${sessions.length})</span>
              </button>
            </div>`
              : ""
          }

          <div class="agent-chat-scroll ${showWelcome ? "is-welcome" : ""} ${isTodayMomentum && showWelcome ? "is-momentum-scroll" : ""}" data-agent-chat-scroll>
            ${
              showWelcome && isTodayMomentum
                ? `
              <div class="momentum-hero" data-momentum-hero>
                <div class="momentum-time-block">
                  <div class="momentum-clock" data-momentum-clock data-ch="${escapeHtml(_formatMomentumTime())}">${escapeHtml(_formatMomentumTime())}</div>
                  <div class="momentum-greeting" data-momentum-greeting>${escapeHtml(greeting)}，${escapeHtml(userName)}</div>
                </div>
                <p class="momentum-question">${escapeHtml(momentumQuestion)}</p>
                ${
                  levelOptions.length > 1
                    ? `
                <div class="momentum-scope-bar" role="group" aria-label="规划维度">
                  ${levelOptions
                    .map(
                      (lvl) => `
                    <button type="button" class="momentum-scope-pill ${defaultLevel === lvl ? "active" : ""}" data-agent-lvl="${lvl}">
                      ${LEVEL_CN[lvl]}${moduleName === "goals" ? "目标" : moduleName === "reviews" ? "复盘" : "计划"}
                    </button>`
                    )
                    .join("")}
                </div>`
                    : ""
                }
                <div class="momentum-bottom-stack">
                  <div class="momentum-chips-bar">
                    <div class="momentum-chips-list" data-momentum-chips-list>
                      ${_renderMomentumChipsInnerHtml(icebreakers)}
                    </div>
                    <button type="button" class="momentum-customize-btn" data-customize-qp-btn title="自定义快捷指令" aria-label="自定义快捷指令">
                      <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11.5 2.5l2 2-7.5 7.5-2.8.8.8-2.8 7.5-7.5z"/></svg>
                      <span>自定义</span>
                    </button>
                  </div>
                </div>
              </div>`
                : showWelcome
                ? `
              <div class="agent-welcome-hero">
                <div class="agent-welcome-logo-wrap">
                  <img src="/icons/icon.svg?v=7" alt="Clotho" class="agent-welcome-logo" />
                </div>
                <h1 class="agent-welcome-title">${escapeHtml(welcomeTitle)}</h1>
                <p class="agent-welcome-sub">${escapeHtml(welcomeSub)}</p>

                ${
                  levelOptions.length > 1
                    ? `
                <div class="agent-scope-bar" aria-label="规划维度">
                  <span class="agent-scope-label">规划维度</span>
                  <div class="agent-scope-pills">
                    ${levelOptions
                      .map(
                        (lvl) => `
                      <button type="button" class="chip-btn ${defaultLevel === lvl ? "active" : ""}" data-agent-lvl="${lvl}">
                        ${LEVEL_CN[lvl]}${moduleName === "goals" ? "目标" : moduleName === "reviews" ? "复盘" : "计划"}
                      </button>`
                      )
                      .join("")}
                  </div>
                </div>`
                    : ""
                }

                <div class="agent-icebreaker-head">
                  <span class="agent-icebreaker-head-label">${escapeHtml(LEVEL_CN[defaultLevel] || "")}${moduleName === "goals" ? "目标" : moduleName === "reviews" ? "复盘" : moduleName === "today" ? "日程" : "计划"}快捷指令</span>
                  <button type="button" class="btn btn-ghost btn-sm agent-customize-qp-btn" data-customize-qp-btn>
                    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11.5 2.5l2 2-7.5 7.5-2.8.8.8-2.8 7.5-7.5z"/></svg>
                    <span>自定义快捷按钮</span>
                  </button>
                </div>

                <div class="agent-icebreaker-grid" data-agent-icebreaker-grid>
                  ${_renderIcebreakerGridInnerHtml(icebreakers)}
                </div>
              </div>`
                : `
              <div class="agent-thread" data-agent-thread>
                ${threadMessagesHtml}
                ${challengePromptHtml}
                ${optimisticInFlightBubbleHtml}
                ${retryBarHtml}
                <div class="agent-msg agent-msg-assistant agent-stream-row ${inFlight && inFlight.streamText ? "" : "hidden"}" data-agent-stream-row>
                  <div class="agent-avatar-mark" aria-hidden="true">
                    <img src="/icons/icon.svg?v=7" alt="" width="20" height="20" />
                  </div>
                  <div class="agent-msg-body">
                    <div class="agent-msg-prose md-body" data-agent-stream-body>${inFlight && inFlight.streamText ? renderMarkdown(inFlight.streamText) : ""}</div>
                  </div>
                </div>
                <div class="agent-thinking-row ${inFlight && !(inFlight.streamText) ? "" : "hidden"}" data-agent-thinking-row>
                  <div class="agent-avatar-mark" aria-hidden="true">
                    <img src="/icons/icon.svg?v=7" alt="" width="20" height="20" />
                  </div>
                  <div class="agent-thinking-bubble">
                    <span class="agent-thinking-dots"><i></i><i></i><i></i></span>
                    <span data-agent-thinking-text>${escapeHtml((inFlight && inFlight.statusText) || (isGoals && defaultLevel === "year" ? "Clotho 正在梳理独立目标方向，并核对上一年达成与年度投入基准…" : "Clotho 正在帮你理思路、顺便核对下历史节奏基准…"))}</span>
                  </div>
                </div>
              </div>`
            }
          </div>

          <div class="agent-composer-dock" data-agent-composer-dock>
            ${
              isArchived
                ? `
              <div class="agent-archived-banner">
                <div class="agent-archived-text">
                  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="7" width="10" height="7" rx="1.6"/><path d="M5.2 7V5a2.8 2.8 0 1 1 5.6 0v2"/></svg>
                  <span>这套方案已经定下来归档啦，这篇对话就先封存了。有新想法随时开一篇新对话。</span>
                </div>
                <div class="agent-archived-actions">
                  ${
                    nextDecomposeMeta
                      ? `<button type="button" class="btn btn-primary btn-sm" data-agent-next-chain>${escapeHtml(nextDecomposeMeta.label)}</button>`
                      : ""
                  }
                  <button type="button" class="btn btn-sm" data-agent-new-btn>+ 开一篇新对话</button>
                </div>
              </div>`
                : composerBoxHtml
            }
          </div>
        </section>
      </div>
    `;

    if (isRailOpenInitial) {
      requestAnimationFrame(() => {
        const ws = mountEl.querySelector("[data-agent-workspace]");
        if (ws) ws.classList.remove("is-rail-instant");
      });
    }

    if (isTodayMomentum && showWelcome) {
      _startMomentumClock(mountEl, userName);
    } else {
      _stopMomentumClock();
    }

    // Scroll thread to saved position (when flipping back) or bottom
    const chatScroll = mountEl.querySelector("[data-agent-chat-scroll]");
    if (chatScroll && !showWelcome) {
      const savedTop = state.agentChatScrollTop && state.agentChatScrollTop[moduleName];
      if (typeof savedTop === "number" && savedTop > 0) {
        chatScroll.scrollTop = savedTop;
        delete state.agentChatScrollTop[moduleName];
      } else {
        chatScroll.scrollTop = chatScroll.scrollHeight;
      }
    }

    const rerenderSelf = () => renderAgentWorkspaceInto(mountEl, moduleName, { isDrawer, isChatFirst, onCloseDrawer, onAdopted });

    const setComposerGeneratingUI = (generating) => {
      const box = mountEl.querySelector(".agent-composer-box");
      const sBtn = mountEl.querySelector("[data-agent-send-btn]");
      const stBtn = mountEl.querySelector("[data-agent-stop-btn]");
      const hint = mountEl.querySelector("[data-agent-composer-hint]");
      if (box) box.classList.toggle("is-generating", Boolean(generating));
      if (sBtn) sBtn.classList.toggle("hidden", Boolean(generating));
      if (stBtn) stBtn.classList.toggle("hidden", !generating);
      if (hint) {
        hint.textContent = generating
          ? "正在生成中 · 点击右侧「停止」或按 Esc 可立即取消并回填修改"
          : "支持 Markdown · Enter 发送 · Shift+Enter 换行";
      }
    };

    const finishInFlightRefresh = async (sessId, succeeded, { restoreText = "" } = {}) => {
      delete state.agentInFlightSessions[sessId];
      delete state.agentAbortControllers[sessId];
      refreshAgentResumeStripInPlace(moduleName);
      if (isChatFirst && succeeded) {
        refreshEdgeTabsForModule(moduleName);
        refreshTodayFloatPanelIfOpen(moduleName);
      }
      if (restoreText) {
        state.agentDraftInputs[moduleName] = restoreText;
      }

      const viewingSameModule = state.view === expectedView && (!isChatFirst || state.agentFlipFace[moduleName] !== "doc");
      const mountStillAlive = document.body.contains(mountEl);
      const stillOnThisSession = state.activeAgentSessionByModule[moduleName] === sessId;

      if (viewingSameModule && mountStillAlive && stillOnThisSession) {
        await rerenderSelf();
        if (restoreText) {
          const restoredInput = mountEl.querySelector("[data-agent-chat-input]");
          if (restoredInput) {
            restoredInput.focus();
            restoredInput.setSelectionRange(restoredInput.value.length, restoredInput.value.length);
          }
        }
      } else if (succeeded) {
        toast(`刚才的${modMeta.railTitle}回复已经生成好了，随时可以点开继续`, "success");
      }
    };

    const cancelAgentRun = async (sessId) => {
      if (!sessId) return;
      const runInfo = state.agentInFlightSessions[sessId];
      if (!runInfo || runInfo.cancelling) return;
      runInfo.cancelling = true;
      const runId = runInfo.runId || "";
      const ac = state.agentAbortControllers[sessId];
      if (ac) {
        try { ac.abort(); } catch {}
      }
      let restoreText = "";
      try {
        const res = await request(`/api/agent/sessions/${encodeURIComponent(sessId)}/cancel`, {
          method: "POST",
          body: JSON.stringify({ run_id: runId, rollback_if_empty: true }),
        });
        if (res && res.rolled_back && res.rolled_back_content) {
          restoreText = res.rolled_back_content;
        } else if (!runInfo.streamText && runInfo.optimisticText) {
          restoreText = runInfo.optimisticText;
        }
      } catch {
        if (!runInfo.streamText && runInfo.optimisticText) {
          restoreText = runInfo.optimisticText;
        }
      }
      toast(
        restoreText ? "已停止生成，刚才的消息已回填到输入框" : "已停止生成",
        "info"
      );
      await finishInFlightRefresh(sessId, false, { restoreText });
    };

    const runStreamingReply = async (sessId, payloadObj, optimisticText = "") => {
      const runId = `run_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      const ac = new AbortController();
      state.agentAbortControllers[sessId] = ac;
      const runInfo = {
        module: moduleName,
        optimisticText,
        runId,
        statusText: isGoals && (payloadObj.level === "year" || defaultLevel === "year")
          ? "Clotho 正在拆分独立目标方向并核对上一年达成与年度投入…"
          : "Clotho 正在核对日程、目标与对应周期的历史基准…",
        streamText: "",
        cancelling: false,
        startedAt: Date.now(),
      };
      state.agentInFlightSessions[sessId] = runInfo;
      setComposerGeneratingUI(true);

      let succeeded = false;
      let doneResult = null;
      try {
        doneResult = await requestStream(`/api/agent/sessions/${encodeURIComponent(sessId)}/message/stream`, {
          body: JSON.stringify(Object.assign({}, payloadObj, { run_id: runId })),
          signal: ac.signal,
          onEvent: (evName, data) => {
            if (runInfo.cancelling) return;
            if (evName === "ack" && data && data.run_id) {
              runInfo.runId = data.run_id;
            } else if (evName === "status" && data && data.text) {
              runInfo.statusText = data.text;
              const txtEl = mountEl.querySelector("[data-agent-thinking-text]");
              if (txtEl) txtEl.textContent = data.text;
            } else if (evName === "delta" && data && data.chunk) {
              runInfo.streamText += data.chunk;
              const thinkEl = mountEl.querySelector("[data-agent-thinking-row]");
              const streamRow = mountEl.querySelector("[data-agent-stream-row]");
              const streamBody = mountEl.querySelector("[data-agent-stream-body]");
              if (thinkEl) thinkEl.classList.add("hidden");
              if (streamRow) streamRow.classList.remove("hidden");
              if (streamBody) streamBody.innerHTML = renderMarkdown(runInfo.streamText);
              const sc = mountEl.querySelector("[data-agent-chat-scroll]");
              if (sc) sc.scrollTop = sc.scrollHeight;
            }
          },
        });
        succeeded = true;
      } catch (err) {
        if (runInfo.cancelling || (err && err.name === "AbortError")) {
          return;
        }
        toast((err && err.message) || "回复生成失败，可以点击「重新生成回复」重试", "error");
      } finally {
        if (!runInfo.cancelling) {
          await finishInFlightRefresh(sessId, succeeded);
          if (succeeded && doneResult && doneResult.session) {
            const dMsgs = doneResult.session.messages || [];
            const lastA = dMsgs.slice().reverse().find((x) => x.role === "assistant");
            const cCard = lastA && lastA.payload && lastA.payload.companion_card;
            if (cCard && cCard.type === "focus_started" && cCard.auto_open_clock && typeof launchFocusClockDirect === "function") {
              launchFocusClockDirect({
                focusSession: cCard.focus_session,
                silk: cCard.silk,
                onChatComplete: () => {
                  sendAgentMessage({ content: "结束了" });
                },
              });
            } else if (cCard && cCard.type === "reflection_settled" && cCard.growth_events && typeof notifyGrowthEvents === "function") {
              notifyGrowthEvents(cCard.growth_events);
            }
          }
        }
      }
    };

    // Helper: create session if needed, then send message via SSE stream (cancellable anytime!)
    const sendAgentMessage = async ({ content = "", selectedAnswers = null, useRecommended = false, seedLevel = null, seedPeriod = null, parentGoalId = null } = {}) => {
      if (activeSession && state.agentInFlightSessions[activeSession.id]) return;
      const trimmed = String(content || "").trim();
      if (!trimmed && !selectedAnswers && !useRecommended) return;

      state.agentDraftInputs[moduleName] = "";
      mountEl.querySelectorAll(".agent-questions-wrap.is-live button").forEach((b) => { b.disabled = true; });

      const displayUserText =
        trimmed ||
        (useRecommended
          ? "我拿不准，请按 AI 推荐的稳妥节奏帮我直接推进。"
          : Array.isArray(selectedAnswers) && selectedAnswers.length
          ? selectedAnswers
              .map((a, idx) => {
                const pick = [a.choice, a.custom].filter(Boolean).join(" / ");
                return `${idx + 1}. ${a.question ? `${a.question}：` : ""}${pick}`;
              })
              .join("\n")
          : "已提交细化选择，请帮我继续梳理。");

      let sessId = activeSession ? activeSession.id : null;
      try {
        if (!sessId) {
          const chosenLevel = seedLevel || defaultLevel || modMeta.defaultLevel;
          const chosenPeriod = seedPeriod || defaultPeriodForAgentLevel(chosenLevel);
          const created = await request("/api/agent/sessions", {
            method: "POST",
            body: JSON.stringify({
              module: moduleName,
              level: chosenLevel,
              period_key: chosenPeriod,
              source_goal_id: parentGoalId || "",
            }),
          });
          sessId = created.session.id;
          setActiveAgentSession(moduleName, sessId);
          activeSession = created.session;
        }

        // Optimistically show user message & thinking state immediately
        const threadEl = mountEl.querySelector("[data-agent-thread]");
        const retryBar = mountEl.querySelector("#agent-retry-bar");
        if (retryBar) retryBar.remove();

        if (threadEl) {
          const optBubble = document.createElement("div");
          optBubble.className = "agent-msg agent-msg-user";
          optBubble.innerHTML = `<div class="agent-user-bubble-wrap"><div class="agent-msg-bubble user-bubble"><div class="md-body">${renderMarkdown(displayUserText)}</div></div></div>`;
          const streamRow = mountEl.querySelector("[data-agent-stream-row]");
          const thinkRow = mountEl.querySelector("[data-agent-thinking-row]");
          const anchor = streamRow || thinkRow;
          if (anchor) {
            threadEl.insertBefore(optBubble, anchor);
          } else {
            threadEl.appendChild(optBubble);
          }
          if (thinkRow) thinkRow.classList.remove("hidden");
          if (chatScroll) chatScroll.scrollTop = chatScroll.scrollHeight;
        } else if (chatScroll) {
          _stopMomentumClock();
          const wsEl = mountEl.querySelector("[data-agent-workspace]");
          const dockEl = mountEl.querySelector("[data-agent-composer-dock]");
          const topbarEl = mountEl.querySelector("[data-agent-stage-topbar]");
          const heroEl = chatScroll.querySelector("[data-momentum-hero]");
          const dockBeforeTop = dockEl ? dockEl.getBoundingClientRect().top : null;
          const doAnim = Boolean(isTodayMomentum && !_prefersReducedMotion());

          if (heroEl && doAnim) {
            heroEl.classList.add("is-momentum-exiting");
            await new Promise((resolve) => setTimeout(resolve, 175));
          }

          if (wsEl) wsEl.classList.remove("is-momentum-welcome");
          if (topbarEl) {
            const tEl = topbarEl.querySelector("[data-agent-stage-title]");
            const bEl = topbarEl.querySelector("[data-agent-stage-badge]");
            const scEl = topbarEl.querySelector("[data-agent-stage-scope]");
            if (tEl) tEl.textContent = (activeSession && activeSession.title) || modMeta.railTitle;
            if (bEl) bEl.textContent = "生成中…";
            if (scEl && activeSession && activeSession.period_key) {
              scEl.textContent = `${LEVEL_CN[activeSession.level] || ""} · ${activeSession.period_key}`;
            }
            topbarEl.classList.remove("is-welcome-hidden");
            if (doAnim) topbarEl.classList.add("is-topbar-entering");
          }

          chatScroll.classList.remove("is-welcome", "is-momentum-scroll");
          chatScroll.innerHTML = `
            <div class="agent-thread" data-agent-thread>
              <div class="agent-msg agent-msg-user">
                <div class="agent-user-bubble-wrap">
                  <div class="agent-msg-bubble user-bubble"><div class="md-body">${renderMarkdown(displayUserText)}</div></div>
                </div>
              </div>
              <div class="agent-msg agent-msg-assistant agent-stream-row hidden" data-agent-stream-row>
                <div class="agent-avatar-mark" aria-hidden="true"><img src="/icons/icon.svg?v=7" alt="" width="20" height="20" /></div>
                <div class="agent-msg-body"><div class="agent-msg-prose md-body" data-agent-stream-body></div></div>
              </div>
              <div class="agent-thinking-row" data-agent-thinking-row>
                <div class="agent-avatar-mark" aria-hidden="true"><img src="/icons/icon.svg?v=7" alt="" width="20" height="20" /></div>
                <div class="agent-thinking-bubble">
                  <span class="agent-thinking-dots"><i></i><i></i><i></i></span>
                  <span data-agent-thinking-text>Clotho 正在核对日程、目标与近期负载…</span>
                </div>
              </div>
            </div>
          `;

          if (dockEl && doAnim && dockBeforeTop !== null) {
            const dockAfterTop = dockEl.getBoundingClientRect().top;
            const deltaY = dockBeforeTop - dockAfterTop;
            if (Math.abs(deltaY) > 2) {
              dockEl.style.transition = "none";
              dockEl.style.transform = `translate3d(0, ${deltaY.toFixed(1)}px, 0)`;
              void dockEl.offsetHeight;
              requestAnimationFrame(() => {
                dockEl.style.transition = "transform 0.38s cubic-bezier(0.22, 1, 0.36, 1)";
                dockEl.style.transform = "translate3d(0, 0, 0)";
                setTimeout(() => {
                  dockEl.style.transition = "";
                  dockEl.style.transform = "";
                }, 410);
              });
            }
          }
        }

        await runStreamingReply(
          sessId,
          {
            content: trimmed,
            answers: Array.isArray(selectedAnswers) ? selectedAnswers : [],
            use_recommended: useRecommended,
          },
          displayUserText
        );
      } catch (err) {
        toast((err && err.message) || "发送消息失败，请稍后重试", "error");
        setComposerGeneratingUI(false);
        mountEl.querySelectorAll(".agent-questions-wrap.is-live button").forEach((b) => { b.disabled = false; });
      }
    };

    const retryAgentMessage = async (sessId) => {
      if (!sessId || state.agentInFlightSessions[sessId]) return;
      const retryBar = mountEl.querySelector("#agent-retry-bar");
      if (retryBar) retryBar.remove();
      const thinkRow = mountEl.querySelector("[data-agent-thinking-row]");
      if (thinkRow) thinkRow.classList.remove("hidden");
      if (chatScroll) chatScroll.scrollTop = chatScroll.scrollHeight;
      await runStreamingReply(sessId, { retry_last: true }, "");
    };

    // Bind Stop button + Esc shortcut for instant cancellation
    const stopBtn = mountEl.querySelector("[data-agent-stop-btn]");
    if (stopBtn) {
      stopBtn.onclick = () => {
        const sid = activeSession && activeSession.id;
        if (sid) cancelAgentRun(sid);
      };
    }
    if (_agentStopEscHandler) {
      document.removeEventListener("keydown", _agentStopEscHandler);
      _agentStopEscHandler = null;
    }
    _agentStopEscHandler = (e) => {
      if (e.key !== "Escape") return;
      const sid = activeSession && activeSession.id;
      if (sid && state.agentInFlightSessions[sid]) {
        e.preventDefault();
        cancelAgentRun(sid);
      }
    };
    document.addEventListener("keydown", _agentStopEscHandler);

    // Bind inline Edit & Resend on any user message in an active session
    mountEl.querySelectorAll("[data-edit-msg-id]").forEach((btn) => {
      btn.onclick = () => {
        const msgId = btn.dataset.editMsgId;
        if (!msgId || !activeSession) return;
        const msgObj = msgs.find((m) => m.id === msgId);
        const msgRow = btn.closest(".agent-msg-user");
        if (!msgObj || !msgRow) return;
        const originalText = String(msgObj.content || "");
        msgRow.innerHTML = `
          <div class="agent-inline-edit-box">
            <textarea class="agent-inline-edit-ta" rows="2">${escapeHtml(originalText)}</textarea>
            <div class="agent-inline-edit-actions">
              <button type="button" class="btn btn-ghost btn-sm" data-inline-edit-cancel>取消</button>
              <button type="button" class="btn btn-primary btn-sm" data-inline-edit-save>保存并重新生成</button>
            </div>
          </div>
        `;
        const ta = msgRow.querySelector(".agent-inline-edit-ta");
        if (ta) {
          ta.focus();
          ta.setSelectionRange(ta.value.length, ta.value.length);
        }
        msgRow.querySelector("[data-inline-edit-cancel]").onclick = () => rerenderSelf();
        msgRow.querySelector("[data-inline-edit-save]").onclick = async () => {
          const nextText = (ta ? ta.value : "").trim();
          if (!nextText) {
            toast("消息内容不能为空", "error");
            return;
          }
          try {
            await request(`/api/agent/sessions/${encodeURIComponent(activeSession.id)}/messages/${encodeURIComponent(msgId)}`, {
              method: "PATCH",
              body: JSON.stringify({ content: nextText }),
            });
            await rerenderSelf();
            await retryAgentMessage(activeSession.id);
          } catch (err) {
            toast((err && err.message) || "修改消息失败", "error");
          }
        };
      };
    });

    // Bind retry last unanswered user message button
    const retryLastBtn = mountEl.querySelector("#agent-retry-last-btn");
    if (retryLastBtn && activeSession) {
      retryLastBtn.onclick = () => retryAgentMessage(activeSession.id);
    }

    // Bind collapsible floating history orb / topbar history button & rail drawer toggle
    const workspaceEl = mountEl.querySelector("[data-agent-workspace]");
    const setMobileRailOpen = (open) => {
      const next = Boolean(open);
      state.agentRailOpenByModule[moduleName] = next;
      if (workspaceEl) workspaceEl.classList.toggle("is-rail-open", next);
      if (isTodayMomentum) {
        const tbBtn = document.getElementById("topbar-agent-history-btn");
        if (tbBtn) {
          tbBtn.classList.toggle("is-active", next);
          tbBtn.setAttribute("aria-expanded", next ? "true" : "false");
        }
      }
    };
    const toggleRailOpen = () => {
      const willOpen = !(workspaceEl && workspaceEl.classList.contains("is-rail-open"));
      setMobileRailOpen(willOpen);
    };
    if (isTodayMomentum) {
      _syncTopbarHistoryBtn(sessions.length, isRailOpenInitial, toggleRailOpen);
    } else {
      _hideTopbarHistoryBtn();
    }
    mountEl.querySelectorAll("[data-agent-rail-open]").forEach((b) => {
      b.onclick = toggleRailOpen;
    });
    mountEl.querySelectorAll("[data-agent-rail-close], [data-agent-rail-backdrop]").forEach((el) => {
      el.onclick = () => setMobileRailOpen(false);
    });
    const openTodayFloatFooterBtn = mountEl.querySelector("[data-agent-open-today-float]");
    if (openTodayFloatFooterBtn) {
      openTodayFloatFooterBtn.onclick = () => {
        openModuleFloatPanel(moduleName);
      };
    }

    // Bind new session buttons (preserve open history rail if clicked inside rail; close on narrow mobile)
    const startNewSession = () => {
      if (window.innerWidth <= 900) setMobileRailOpen(false);
      setActiveAgentSession(moduleName, null);
      rerenderSelf();
    };
    mountEl.querySelectorAll("[data-agent-new-btn]").forEach((b) => {
      b.onclick = startNewSession;
    });

    // Bind drawer close / classic list overlay toggle
    const drawerCloseLink = mountEl.querySelector("[data-agent-close-drawer]");
    if (drawerCloseLink && onCloseDrawer) {
      drawerCloseLink.onclick = onCloseDrawer;
    }
    const flipDocBtn = mountEl.querySelector("[data-agent-flip-doc]");
    if (flipDocBtn) {
      flipDocBtn.onclick = () => {
        setMobileRailOpen(false);
        const tabs = state.agentEdgeTabsByModule[moduleName] || [];
        flipToDocFace(moduleName, tabs[0] || null);
      };
    }
    const classicBtn = mountEl.querySelector("[data-agent-open-classic]");
    if (classicBtn) {
      classicBtn.onclick = () => {
        const tabs = state.agentEdgeTabsByModule[moduleName] || [];
        flipToDocFace(moduleName, tabs[0] || null);
      };
    }

    // Bind session rail clicks & delete (keyboard-accessible native buttons)
    mountEl.querySelectorAll(".agent-sess-select-btn").forEach((btn) => {
      btn.onclick = () => {
        const sid = btn.dataset.sessId;
        if (sid) {
          setActiveAgentSession(moduleName, sid);
          rerenderSelf();
        }
      };
    });
    mountEl.querySelectorAll(".agent-sess-del-btn").forEach((btn) => {
      btn.onclick = async (e) => {
        e.stopPropagation();
        const sid = btn.dataset.delSess;
        const ok = await showConfirmDialog({
          title: "删除对话记录",
          message: "确定删除这条对话记录吗？已采纳落盘的目标或日程不会受影响。",
          confirmText: "确认删除",
          danger: true,
        });
        if (!ok) return;
        try {
          await request(`/api/agent/sessions/${encodeURIComponent(sid)}`, { method: "DELETE" });
          if (state.activeAgentSessionByModule[moduleName] === sid) {
            setActiveAgentSession(moduleName, null);
          }
          toast("对话已删除", "success");
          await rerenderSelf();
          refreshAgentResumeStripInPlace(moduleName);
        } catch (err) {
          toast(err.message, "error");
        }
      };
    });

    // Helper to bind cold-start icebreakers (reused on level switch & custom prompt save)
    const bindIcebreakerClicks = () => {
      mountEl.querySelectorAll("[data-icebreaker]").forEach((btn) => {
        btn.onclick = () => {
          const text = btn.dataset.icebreaker || "";
          if (text) sendAgentMessage({ content: text });
        };
      });
    };
    const refreshWelcomeIcebreakers = (lvl) => {
      const chipsList = mountEl.querySelector("[data-momentum-chips-list]");
      if (chipsList) {
        chipsList.innerHTML = _renderMomentumChipsInnerHtml(_getIcebreakersFor(moduleName, lvl));
        bindIcebreakerClicks();
      }
      const grid = mountEl.querySelector("[data-agent-icebreaker-grid]");
      if (grid) {
        grid.innerHTML = _renderIcebreakerGridInnerHtml(_getIcebreakersFor(moduleName, lvl));
        bindIcebreakerClicks();
      }
      const headLabel = mountEl.querySelector(".agent-icebreaker-head-label");
      if (headLabel) {
        const suffix = moduleName === "goals" ? "目标" : moduleName === "reviews" ? "复盘" : moduleName === "today" ? "日程" : "计划";
        headLabel.textContent = `${LEVEL_CN[lvl] || ""}${suffix}快捷指令`;
      }
    };

    // Bind welcome scope pills -> immediately swap day/week/month/year tailored quick buttons!
    mountEl.querySelectorAll("[data-agent-lvl]").forEach((btn) => {
      btn.onclick = () => {
        const lvl = btn.dataset.agentLvl;
        if (moduleName === "goals") state._agentGoalLevel = lvl;
        else if (moduleName === "reviews") state._agentReviewLevel = lvl;
        else state._agentDraftLevel = lvl;
        mountEl.querySelectorAll("[data-agent-lvl]").forEach((b) => b.classList.toggle("active", b.dataset.agentLvl === lvl));
        refreshWelcomeIcebreakers(lvl);
      };
    });

    const customQpBtn = mountEl.querySelector("[data-customize-qp-btn]");
    if (customQpBtn) {
      customQpBtn.onclick = () => {
        const activeLvl =
          moduleName === "goals"
            ? state._agentGoalLevel || "year"
            : moduleName === "drafts"
            ? state._agentDraftLevel || "week"
            : moduleName === "reviews"
            ? state._agentReviewLevel || "week"
            : "day";
        openCustomizeQuickPromptsModal(moduleName, activeLvl, () => refreshWelcomeIcebreakers(activeLvl));
      };
    }

    bindIcebreakerClicks();

    // Bind interactive open-choice questions
    const liveQWrap = mountEl.querySelector(".agent-questions-wrap.is-live");
    if (liveQWrap) {
      liveQWrap.querySelectorAll(".agent-q-block").forEach((block) => {
        block.querySelectorAll(".agent-q-opt-btn").forEach((btn) => {
          btn.onclick = () => {
            const already = btn.classList.contains("active");
            block.querySelectorAll(".agent-q-opt-btn").forEach((b) => b.classList.remove("active"));
            if (!already) btn.classList.add("active");
          };
        });
      });

      const recBtn = liveQWrap.querySelector("[data-action='use-recommended']");
      if (recBtn) {
        recBtn.onclick = () => sendAgentMessage({ useRecommended: true });
      }
      const subBtn = liveQWrap.querySelector("[data-action='submit-choices']");
      if (subBtn) {
        subBtn.onclick = () => {
          const answers = [];
          liveQWrap.querySelectorAll(".agent-q-block").forEach((block) => {
            const qText = block.dataset.qText || block.dataset.qId || "";
            const actOpt = block.querySelector(".agent-q-opt-btn.active");
            const customInput = block.querySelector(".agent-q-custom-input");
            const chosen = actOpt ? actOpt.dataset.qOpt : "";
            const custom = customInput ? customInput.value.trim() : "";
            if (chosen || custom) {
              answers.push({ question: qText, choice: chosen, custom });
            }
          });
          if (!answers.length) {
            toast("先随便点一个选项，或者直接点「拿不准，按你推荐的继续」就行", "info");
            return;
          }
          sendAgentMessage({ selectedAnswers: answers });
        };
      }
    }

    const bindAgentDraftCardEvents = (scopeEl) => {
      scopeEl.querySelectorAll("[data-agent-plan-mode]").forEach((btn) => {
        btn.onclick = () => {
          const mode = btn.dataset.agentPlanMode;
          const tabKey = btn.dataset.agentTabKey;
          if (!mode || !tabKey) return;
          state.agentActiveDraftTab[tabKey] = mode;
          const card = btn.closest(".agent-plan-draft-card");
          const msgObj = msgs.find((m) => `${activeSession.id}:${m.id}` === tabKey);
          if (card && msgObj) {
            const tmp = document.createElement("div");
            tmp.innerHTML = renderAgentPlanDraftHtml(msgObj, activeSession, msgObj.id === latestDraftMsgId);
            const nextCard = tmp.firstElementChild;
            if (nextCard) {
              card.replaceWith(nextCard);
              bindAgentDraftCardEvents(nextCard);
            }
          }
        };
      });
      scopeEl.querySelectorAll(".agent-adopt-btn").forEach((btn) => {
        btn.onclick = async () => {
          const sid = btn.dataset.adoptSession;
          const mode = btn.dataset.adoptMode || "normal";
          const objCount = Number(btn.dataset.adoptObjCount || 1);
          const ok = await showConfirmDialog({
            title: isGoals ? (objCount > 1 ? `采纳并发布 ${objCount} 个正式 OKR` : "采纳并发布正式 OKR") : isReviews ? "采纳并保存正式复盘" : "采纳方案并落盘日程",
            message: isGoals
              ? objCount > 1
                ? `采纳后将这 ${objCount} 个独立目标及各自 KR 一并写入正式 OKR 列表，且当前对话将立即归档锁定（不可再继续沟通）。确认采纳吗？`
                : "采纳后将写入正式 OKR 列表，且当前对话将立即归档锁定（不可再继续沟通）。确认采纳吗？"
              : isReviews
              ? "采纳后将保存为正式周期复盘（并自动回写已核实的 OKR 进度），且当前对话将归档锁定。确认保存吗？"
              : "采纳后将把当前选中节奏的任务写入正式计划与日程表，且当前对话将立即归档锁定。确认采纳吗？",
            confirmText: isReviews ? "确认保存复盘" : "确认采纳",
            danger: false,
          });
          if (!ok) return;
          btn.disabled = true;
          try {
            const res = await request(`/api/agent/sessions/${encodeURIComponent(sid)}/adopt`, {
              method: "POST",
              body: JSON.stringify({ selected_mode: mode }),
            });
            state._goalsFetchedAt = 0;
            const createdObjCnt = Number(res.objective_count || objCount || 1);
            toast(
              isGoals
                ? createdObjCnt > 1
                  ? `已采纳为 ${createdObjCnt} 个独立正式 OKR，本对话已归档锁定`
                  : "已采纳为正式 OKR，本对话已归档锁定"
                : isReviews
                ? `已保存为正式周期复盘${res.okr_writebacks_count ? `（并回写 ${res.okr_writebacks_count} 项 OKR 进度）` : ""}，本对话已归档锁定`
                : `已采纳落盘（写入 ${res.created_tasks_count ?? res.created_tasks ?? 0} 项日程），本对话已归档锁定`,
              "success"
            );
            await rerenderSelf();
            if (typeof onAdopted === "function") {
              await onAdopted(res);
            }
          } catch (err) {
            btn.disabled = false;
            toast(err.message, "error");
          }
        };
      });
    };

    bindAgentDraftCardEvents(mountEl);

    // Bind conversational micro-challenge prompt card events (claim / swap / skip / goto growth)
    const bindAgentChallengePromptEvents = (scopeEl) => {
      if (!scopeEl || !activeSession) return;
      const refreshChallengeCardInPlace = async () => {
        try {
          const detail = await request(`/api/agent/sessions/${encodeURIComponent(activeSession.id)}`);
          if (detail && detail.session) {
            activeSession.recommended_challenges = detail.session.recommended_challenges || [];
          }
        } catch {}
        const wrap = mountEl.querySelector("[data-agent-chl-wrap]");
        if (!wrap) return;
        const tmp = document.createElement("div");
        tmp.innerHTML = renderAgentChallengesPromptHtml(activeSession);
        const nextWrap = tmp.firstElementChild;
        if (nextWrap) {
          wrap.replaceWith(nextWrap);
          bindAgentChallengePromptEvents(nextWrap);
        }
      };

      scopeEl.querySelectorAll("[data-agent-chl-claim]").forEach((btn) => {
        btn.onclick = async () => {
          const cid = btn.dataset.agentChlClaim;
          if (!cid) return;
          btn.disabled = true;
          btn.textContent = "领取中…";
          try {
            await request(`/api/growth/challenges/${encodeURIComponent(cid)}/claim`, { method: "POST" });
            toast("已领取微挑战并加入今日日程！完成后自动结算 XP", "success");
            await refreshChallengeCardInPlace();
          } catch (err) {
            toast((err && err.message) || "领取挑战失败", "error");
            btn.disabled = false;
            btn.textContent = "领取挑战";
          }
        };
      });

      scopeEl.querySelectorAll("[data-agent-chl-swap]").forEach((btn) => {
        btn.onclick = async () => {
          const cid = btn.dataset.agentChlSwap;
          if (!cid) return;
          btn.disabled = true;
          btn.textContent = "更换中…";
          try {
            await request(`/api/growth/challenges/${encodeURIComponent(cid)}/swap`, { method: "POST" });
            toast("已为你换了一个新的微挑战", "success");
            await refreshChallengeCardInPlace();
          } catch (err) {
            toast((err && err.message) || "更换挑战失败", "error");
            btn.disabled = false;
            btn.textContent = "换一个";
          }
        };
      });

      const skipBtn = scopeEl.querySelector("[data-agent-chl-skip]");
      if (skipBtn) {
        skipBtn.onclick = () => {
          _setAgentChallengeSkipped(activeSession.id, true);
          const wrap = mountEl.querySelector("[data-agent-chl-wrap]");
          if (!wrap) return;
          const tmp = document.createElement("div");
          tmp.innerHTML = renderAgentChallengesPromptHtml(activeSession);
          const nextWrap = tmp.firstElementChild;
          if (nextWrap) {
            wrap.replaceWith(nextWrap);
            bindAgentChallengePromptEvents(nextWrap);
          }
        };
      }

      const unskipBtn = scopeEl.querySelector("[data-agent-chl-unskip]");
      if (unskipBtn) {
        unskipBtn.onclick = () => {
          _setAgentChallengeSkipped(activeSession.id, false);
          const wrap = mountEl.querySelector("[data-agent-chl-wrap]");
          if (!wrap) return;
          const tmp = document.createElement("div");
          tmp.innerHTML = renderAgentChallengesPromptHtml(activeSession);
          const nextWrap = tmp.firstElementChild;
          if (nextWrap) {
            wrap.replaceWith(nextWrap);
            bindAgentChallengePromptEvents(nextWrap);
          }
        };
      }

      const gotoGrowthBtn = scopeEl.querySelector("[data-agent-chl-goto-growth]");
      if (gotoGrowthBtn) {
        gotoGrowthBtn.onclick = () => {
          state.growthActiveTab = "challenges";
          if (isDrawer && typeof onCloseDrawer === "function") onCloseDrawer();
          switchView("growth");
        };
      }
    };
    bindAgentChallengePromptEvents(mountEl);

    // Bind Companion Agent Card & Detected Memory Pill actions
    mountEl.querySelectorAll("[data-comp-undo-ver]").forEach((btn) => {
      btn.onclick = async () => {
        const vid = btn.dataset.compUndoVer;
        const pnum = btn.dataset.compPrevNum || "1";
        if (!vid) return;
        btn.disabled = true;
        try {
          await request(`/api/schedule/versions/${encodeURIComponent(vid)}/restore`, { method: "POST" });
          toast(`已撤销并恢复到 v${pnum} 日程快照`, "success");
          refreshEdgeTabsForModule(moduleName);
          if (moduleName === "today") refreshTodayFloatPanelIfOpen();
        } catch (err) {
          toast((err && err.message) || "撤销失败", "error");
          btn.disabled = false;
        }
      };
    });

    mountEl.querySelectorAll(".agent-discard-draft-btn").forEach((btn) => {
      btn.onclick = async () => {
        const sid = btn.dataset.discardSession;
        const dtitle = btn.dataset.discardTitle || "AI 计划草案";
        const dperiod = btn.dataset.discardPeriod || "";
        const resDlg = await showDiscardReasonDialog({
          title: "废弃 AI 计划草案",
          message: `草案「${dtitle}」不会写入日程，你的原因将沉淀到 AI 参考数据集。`,
          quickReasons: [
            "计划密度太高、不够现实",
            "任务拆解太碎或太空泛",
            "偏离当前阶段重点目标",
            "三档节奏方案都不符合当下状态",
          ],
          confirmText: "确认废弃并记录原因",
        });
        if (!resDlg || !resDlg.confirmed) return;
        try {
          await request("/api/ai/discard-feedback", {
            method: "POST",
            body: JSON.stringify({
              target_type: "plan_draft",
              target_id: sid || "",
              target_title: dtitle,
              period_key: dperiod,
              reason: resDlg.reason,
            }),
          });
          toast("已废弃草案，废弃原因已记录供后续 AI 生成参考", "success");
          btn.disabled = true;
          btn.textContent = "已废弃";
        } catch (err) {
          toast((err && err.message) || "记录废弃原因失败", "error");
        }
      };
    });

    mountEl.querySelectorAll("[data-comp-discard-resched]").forEach((btn) => {
      btn.onclick = async () => {
        const sid = btn.dataset.compDiscardResched;
        const resDlg = await showDiscardReasonDialog({
          title: "废弃此重排建议",
          message: "废弃后不会写入日程，你的原因将沉淀到 AI 优化数据集。",
          quickReasons: [
            "时间排得太紧、缓冲不足",
            "误挪了我不想动的任务时段",
            "把重要任务错误顺延了",
            "维持现有安排即可",
          ],
          confirmText: "确认废弃并记录原因",
        });
        if (!resDlg || !resDlg.confirmed) return;
        try {
          await request("/api/reschedule/discard", {
            method: "POST",
            body: JSON.stringify({
              reason: resDlg.reason,
              job_id: "",
              target_date: state.selectedDate || "",
              situation: `伴随式对话重排 (${sid || ""})`,
            }),
          });
          toast("已废弃本次重排建议，原因已记录供后续 AI 参考", "success");
          btn.disabled = true;
          btn.textContent = "已废弃";
        } catch (err) {
          toast((err && err.message) || "废弃失败", "error");
        }
      };
    });

    mountEl.querySelectorAll("[data-comp-confirm-resched]").forEach((btn) => {
      btn.onclick = async () => {
        const sid = btn.dataset.compConfirmResched;
        if (!sid) return;
        btn.disabled = true;
        try {
          await request(`/api/agent/sessions/${encodeURIComponent(sid)}/confirm-reschedule`, { method: "POST" });
          toast("已确认应用本次重排，并存为新日程版本", "success");
          await rerenderSelf();
          refreshEdgeTabsForModule(moduleName);
          if (moduleName === "today") refreshTodayFloatPanelIfOpen();
        } catch (err) {
          toast((err && err.message) || "应用重排失败", "error");
          btn.disabled = false;
        }
      };
    });

    mountEl.querySelectorAll("[data-comp-open-focus]").forEach((btn) => {
      btn.onclick = () => {
        if (typeof openFocusLauncher !== "function") return;
        openFocusLauncher({
          taskId: btn.dataset.compOpenFocus || null,
          taskTitle: btn.dataset.compFocusTitle || "专注时刻",
          durationMinutes: Number(btn.dataset.compFocusDur || 25),
          sessionId: activeSession ? activeSession.id : "",
          onChatComplete: () => {
            sendAgentMessage({ content: "结束了" });
          },
        });
      };
    });

    mountEl.querySelectorAll("[data-ls-chat-edit]").forEach((btn) => {
      btn.onclick = async () => {
        if (!window.ClothoLifeStateUI) return;
        const lid = btn.dataset.lsChatEdit;
        try {
          const res = await request(`/api/life-state/logs/${encodeURIComponent(lid)}`);
          window.ClothoLifeStateUI.openQuickStateModal({
            editLog: res.log,
            onSaved: () => {
              if (moduleName === "today") refreshTodayFloatPanelIfOpen();
            },
          });
        } catch (err) {
          toast((err && err.message) || "加载状态记录失败", "error");
        }
      };
    });

    mountEl.querySelectorAll("[data-ls-chat-eval]").forEach((btn) => {
      btn.onclick = () => {
        if (!window.ClothoLifeStateUI) return;
        window.ClothoLifeStateUI.openStateProposalModal(btn.dataset.lsChatEval || "", {
          scene: "companion_chat",
          onApplied: () => {
            refreshEdgeTabsForModule(moduleName);
            if (moduleName === "today") refreshTodayFloatPanelIfOpen();
          },
        });
      };
    });

    mountEl.querySelectorAll("[data-comp-quick-reply]").forEach((btn) => {
      btn.onclick = () => {
        const txt = btn.dataset.compQuickReply;
        if (txt) sendAgentMessage({ content: txt });
      };
    });

    mountEl.querySelectorAll("[data-comp-set-status]").forEach((btn) => {
      btn.onclick = async () => {
        const st = btn.dataset.compSetStatus;
        const tid = btn.dataset.compTaskId;
        if (!st || !tid) return;
        const localTask = (state.tasks || []).find((x) => x.id === tid);
        if ((st === "interrupted" || st === "done") && localTask && typeof openProgressNoteModal === "function") {
          openProgressNoteModal(localTask, st, {
            onSaved: () => {
              btn.closest(".companion-status-adjust")?.querySelectorAll("[data-comp-set-status]").forEach((b) => {
                b.classList.toggle("active", b === btn);
              });
              refreshEdgeTabsForModule(moduleName);
              if (moduleName === "today") refreshTodayFloatPanelIfOpen();
            },
          });
          return;
        }
        try {
          const res = await request(`/api/tasks/${encodeURIComponent(tid)}`, {
            method: "PATCH",
            body: JSON.stringify({ status: st }),
          });
          btn.closest(".companion-status-adjust").querySelectorAll("[data-comp-set-status]").forEach((b) => {
            b.classList.toggle("active", b === btn);
          });
          toast("任务状态已更新", "success");
          if (res && res.growth_events && typeof notifyGrowthEvents === "function") {
            notifyGrowthEvents(res.growth_events);
          }
          refreshEdgeTabsForModule(moduleName);
          if (moduleName === "today") refreshTodayFloatPanelIfOpen();
        } catch (err) {
          toast((err && err.message) || "更新状态失败", "error");
        }
      };
    });

    mountEl.querySelectorAll("[data-mem-revoke]").forEach((btn) => {
      btn.onclick = async () => {
        const mid = btn.dataset.memRevoke;
        if (!mid) return;
        btn.disabled = true;
        try {
          await request(`/api/memories/${encodeURIComponent(mid)}`, { method: "DELETE" });
          const pill = btn.closest("[data-mem-pill]");
          if (pill) pill.remove();
          toast("已撤销该条长期记忆（仅本次生效）", "info");
        } catch (err) {
          toast((err && err.message) || "撤销失败", "error");
          btn.disabled = false;
        }
      };
    });

    // Bind archived next-chain decomposition CTA (年→月→周一键续聊)
    const chainBtn = mountEl.querySelector("[data-agent-next-chain]");
    if (chainBtn && nextDecomposeMeta) {
      chainBtn.onclick = () => {
        state.agentPendingSeedPrompt = {
          module: nextDecomposeMeta.targetModule,
          level: nextDecomposeMeta.level,
          periodKey: nextDecomposeMeta.periodKey,
          parentGoalId: activeSession && activeSession.adopted_entity_id ? activeSession.adopted_entity_id : "",
          prompt: nextDecomposeMeta.prompt,
        };
        if (nextDecomposeMeta.targetModule !== moduleName) {
          state.agentDrawerOpen[nextDecomposeMeta.targetModule] = true;
          switchView(nextDecomposeMeta.targetModule);
        } else {
          rerenderSelf();
        }
      };
    }

    // Bind bottom 1-line auto-grow Markdown textarea & right-aligned Send button
    const chatInput = mountEl.querySelector("[data-agent-chat-input]");
    const sendBtn = mountEl.querySelector("[data-agent-send-btn]");
    if (chatInput) {
      const autoResize = () => {
        chatInput.style.height = "auto";
        const maxH = 156;
        chatInput.style.height = `${Math.min(maxH, Math.max(24, chatInput.scrollHeight))}px`;
        chatInput.style.overflowY = chatInput.scrollHeight > maxH ? "auto" : "hidden";
      };
      autoResize();
      chatInput.addEventListener("input", () => {
        state.agentDraftInputs[moduleName] = chatInput.value || "";
        autoResize();
      });
      chatInput.addEventListener("keydown", (e) => {
        if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
          if (activeSession && state.agentInFlightSessions[activeSession.id]) return;
          e.preventDefault();
          const val = chatInput.value.trim();
          if (val) {
            chatInput.value = "";
            state.agentDraftInputs[moduleName] = "";
            autoResize();
            sendAgentMessage({ content: val });
          }
        }
      });
      if (sendBtn) {
        sendBtn.onclick = () => {
          if (activeSession && state.agentInFlightSessions[activeSession.id]) return;
          const val = chatInput.value.trim();
          if (!val) {
            chatInput.focus();
            return;
          }
          chatInput.value = "";
          state.agentDraftInputs[moduleName] = "";
          autoResize();
          sendAgentMessage({ content: val });
        };
      }
    }

    // Auto-dispatch pending seed prompt (from Review 30s Brief or Annual Goal chain)
    if (pendingSeed && pendingSeed.prompt) {
      if (moduleName === "goals" && pendingSeed.level) state._agentGoalLevel = pendingSeed.level;
      if (moduleName === "drafts" && pendingSeed.level) state._agentDraftLevel = pendingSeed.level;
      if (moduleName === "reviews" && pendingSeed.level) state._agentReviewLevel = pendingSeed.level;
      await sendAgentMessage({
        content: pendingSeed.prompt,
        seedLevel: pendingSeed.level,
        seedPeriod: pendingSeed.periodKey,
        parentGoalId: pendingSeed.parentGoalId,
      });
    }
  }



  return {
    getCurrentUserDisplayName,
    setActiveAgentSession,
    unmountAgentDrawerDom,
    unmountAgentEdgeChrome,
    closeAgentDrawer,
    renderAgentResumeStripHtml,
    bindAgentResumeStrip,
    refreshAgentResumeStripInPlace,
    refreshEdgeTabsForModule,
    refreshTodayFloatPanelIfOpen,
    openTodayFloatPanel,
    closeTodayFloatPanel,
    mountEdgeReturnBookmark,
    flipToDocFace,
    flipToChatFace,
    openAgentDrawer,
    renderAgentFlipWorkspace,
    renderAgentWorkspaceView,
    renderAgentWorkspaceInto,
  };
};
