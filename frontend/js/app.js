/* Clotho — Notion-style Frontend SPA */
(() => {
  const { request, downloadAuthenticated, escapeHtml, renderMarkdown, todayStr, nowHHMM, setToken } = window.ClothoAPI;
  const {
    VIEW_TITLES,
    LEVEL_CN,
    TASK_STATUS_CN,
    PACING_MODE_META,
    ICONS,
    CLOSE_ICON_BTN,
    renderInfoTip,
    splitDraftTitleAndSubtitle,
    splitTaskTagAndTitle,
    swapPanePreservingScroll,
    showConfirmDialog,
    showDiscardReasonDialog,
    copyText,
    toast,
    openModal,
    closeModal,
    onModalClose,
    renderRichTextBoxHtml,
    bindRichTextBox,
    setRichTextContent,
    getRichTextAsMarkdown,
    renderForecastUlHtml,
    renderStructuredPointsHtml,
    renderThreeModeTabsHtml,
    groupDraftTasksByGranularity,
    buildWeekOptions,
    buildMonthOptions,
    buildYearOptions,
    getTimeGreeting,
    getIsoWeekKey,
    defaultPeriodForAgentLevel,
    isoWeekInfo,
    formatMonthTitle,
    formatLocalHHMM,
  } = window.ClothoUI;

  const VALID_VIEWS = new Set([
    "today",
    "weekly_planner",
    "life_state",
    "drafts",
    "goals",
    "dashboard",
    "reviews",
    "growth",
    "trash",
    "guide",
    "feedback",
    "settings",
  ]);
  const VALID_SETTINGS_TABS = new Set(["system", "user", "security_ops"]);

  function resolvePersistedView() {
    try {
      const rawHash = (window.location.hash || "").replace(/^#\/?/, "").split("?")[0].trim();
      const hashView = rawHash.startsWith("view=") ? rawHash.slice(5) : rawHash;
      if (hashView && VALID_VIEWS.has(hashView)) return hashView;
      const ssView = (sessionStorage.getItem("clotho_active_view") || "").trim();
      if (ssView && VALID_VIEWS.has(ssView)) return ssView;
      const lsView = (localStorage.getItem("clotho_active_view") || "").trim();
      if (lsView && VALID_VIEWS.has(lsView)) return lsView;
    } catch {}
    return "today";
  }

  function resolvePersistedSettingsTab() {
    try {
      const ssTab = (sessionStorage.getItem("clotho_settings_tab") || "").trim();
      if (ssTab && VALID_SETTINGS_TABS.has(ssTab)) return ssTab;
      const lsTab = (localStorage.getItem("clotho_settings_tab") || "").trim();
      if (lsTab && VALID_SETTINGS_TABS.has(lsTab)) return lsTab;
    } catch {}
    return "system";
  }

  const state = {
    view: resolvePersistedView(),
    selectedDate: todayStr(0),
    dashboardLevel: "week",
    settingsTab: resolvePersistedSettingsTab(),
    selectedDraftId: null,
    selectedDraftVersion: null,
    draftSubView: "markdown",
    providers: [],
    presets: {},
    routing: {},
    notionConfig: {},
    appSettings: {},
    schedulerJobs: [],
    goals: [],
    tasks: [],
    dayExecutions: [],
    showActualTrack: localStorage.getItem("clotho_show_actual_track") === "1",
    drafts: [],
    activeDraft: null,
    dashboardData: null,
    reviews: [],
    activeReviewId: null,
    reviewDisplayMode: "chart",
    goalsFilter: "all",
    collapsedGoals: {},
    draftComposerLevel: "day",
    draftPacingMode: "normal",
    selectedDraftViewMode: null,
    draftSelectedKeywords: [],
    todaySelectedKeywords: [],
    goalTagsByYear: {},
    _draftDetailCache: {},
    extractionJobs: [],
    draftJobs: [],
    rescheduleJobs: [],
    reviewJobs: [],
    extractionPollTimer: null,
    prevJobStatusMap: {},
    prevDraftStatusMap: {},
    prevRescheduleStatusMap: {},
    prevReviewJobStatusMap: {},
    draftCommentCache: {},
    jobsModalOpen: false,
    jobsModalTab: null,
    dismissedLatestJobs: {},
    userProfile: null,
    themeMode: "system",
    glassOpacity: 0.58,
    liquidGlassEnabled: localStorage.getItem("clotho_liquid_glass_enabled") !== "0",
    bgEffect: ["snow", "off"].includes(localStorage.getItem("clotho_bg_effect")) ? localStorage.getItem("clotho_bg_effect") : "stars",
    interactionMode: localStorage.getItem("clotho_interaction_mode") === "agent" ? "agent" : "traditional",
    agentSessionsByModule: { today: [], drafts: [], goals: [], reviews: [] },
    activeAgentSessionByModule: {
      today: sessionStorage.getItem("clotho_agent_sess_today") || null,
      drafts: sessionStorage.getItem("clotho_agent_sess_drafts") || null,
      goals: sessionStorage.getItem("clotho_agent_sess_goals") || null,
      reviews: sessionStorage.getItem("clotho_agent_sess_reviews") || null,
    },
    agentFlipFace: { today: "chat", drafts: "chat", goals: "chat", reviews: "chat" },
    agentEdgeTabsByModule: { today: [], drafts: [], goals: [], reviews: [] },
    agentAbortControllers: {},
    agentDraftInputs: {},
    agentChatScrollTop: {},
    agentActiveDraftTab: {},
    agentInFlightSessions: {},
    agentDrawerOpen: { goals: false, drafts: false },
    agentShowClassicSubView: { goals: false, drafts: false },
    agentTodayOrbOpen: false,
    agentPendingSeedPrompt: null,
    syncConfig: { auto_sync_enabled: true, interval_minutes: 3 },
    lastDataSyncAt: "",
    _navSeq: 0,
    _globalStatusLoaded: false,
    _goalsFetchedAt: 0,
    _viewCache: {},
  };

  let _navAbortController = null;

  function isNavStale(navCtx, expectedView) {
    if (expectedView && state.view !== expectedView) return true;
    if (navCtx && typeof navCtx.navSeq === "number" && navCtx.navSeq !== state._navSeq) return true;
    return false;
  }

  onModalClose(() => { state.jobsModalOpen = false; });

  function cleanGoalKeywordText(rawText) {
    let s = String(rawText || "")
      .replace(/^(?:KR\s*\d+|O\d+|\d+)[.:：\s、)）-]+/i, "")
      .replace(/[【】\[\]「」『』]/g, "")
      .trim();
    if (!s) return "";
    // Prefer the leading clause before punctuation if very long
    if (s.length > 18) {
      const clause = s.split(/[，,。；;（(]/)[0].trim();
      if (clause.length >= 4 && clause.length <= 18) return clause;
      return s.slice(0, 16) + "…";
    }
    return s;
  }

  function extractGoalKeywordsForLevel(targetLevel) {
    const activeGoals = (state.goals || []).filter((g) => !g.is_draft && g.status !== "archived");
    const preferOrder =
      targetLevel === "year"
        ? ["year", "month", "week"]
        : targetLevel === "month"
        ? ["month", "year", "week"]
        : ["week", "month", "year"];

    // Try levels in priority order to find tagged goals/KRs first
    let chosenLevel = preferOrder[0];
    let bucketMap = {};
    let hasUntaggedLegacy = false;

    const collectTaggedFromGoals = (goalsList) => {
      const map = {};
      for (const g of goalsList) {
        const krs = Array.isArray(g.key_results) ? g.key_results : [];
        if (krs.length) {
          for (const kr of krs) {
            const t = String(kr.tag || g.tag || "").trim();
            if (!t) continue;
            if (!map[t]) map[t] = { keyword: t, weightedPct: 0, weightSum: 0, count: 0, titles: [] };
            const w = Math.max(1, Number(kr.weight || 0) || 25);
            map[t].weightedPct += Math.max(0, Math.min(100, Number(kr.progress || 0))) * w;
            map[t].weightSum += w;
            map[t].count += 1;
            if (kr.title && map[t].titles.length < 4) map[t].titles.push(kr.title);
          }
        } else {
          const t = String(g.tag || "").trim();
          if (!t) continue;
          if (!map[t]) map[t] = { keyword: t, weightedPct: 0, weightSum: 0, count: 0, titles: [] };
          map[t].weightedPct += Math.max(0, Math.min(100, Number(g.progress || 0))) * 100;
          map[t].weightSum += 100;
          map[t].count += 1;
          if (g.title && map[t].titles.length < 4) map[t].titles.push(g.title);
        }
      }
      return map;
    };

    for (const lvl of preferOrder) {
      const scoped = activeGoals.filter((g) => g.level === lvl);
      if (!scoped.length) continue;
      const m = collectTaggedFromGoals(scoped);
      if (Object.keys(m).length > 0) {
        chosenLevel = lvl;
        bucketMap = m;
        break;
      }
    }

    // Check if there are untagged legacy goals across active goals
    const anyUntagged = activeGoals.some((g) => {
      const krs = Array.isArray(g.key_results) ? g.key_results : [];
      if (krs.length) return krs.some((kr) => !String(kr.tag || g.tag || "").trim());
      return !String(g.tag || "").trim();
    });
    hasUntaggedLegacy = anyUntagged;

    let items = Object.values(bucketMap).map((b) => ({
      keyword: b.keyword,
      fullTitle: `${b.keyword}（关联 ${b.count} 项：${b.titles.join("、")}）`,
      progress: b.weightSum > 0 ? Math.round(b.weightedPct / b.weightSum) : 0,
      count: b.count,
      isTag: true,
    }));

    // Graceful fallback if user hasn't run tag backfill on legacy data yet
    if (!items.length && activeGoals.length) {
      let scoped = [];
      for (const lvl of preferOrder) {
        const matched = activeGoals.filter((g) => g.level === lvl);
        if (matched.length) {
          chosenLevel = lvl;
          scoped = matched;
          break;
        }
      }
      const seen = new Set();
      for (const g of scoped) {
        const krs = Array.isArray(g.key_results) ? g.key_results : [];
        if (krs.length) {
          for (const kr of krs) {
            const kw = cleanGoalKeywordText(kr.title || g.title);
            if (!kw || seen.has(kw)) continue;
            seen.add(kw);
            items.push({
              keyword: kw,
              fullTitle: kr.title || g.title,
              progress: Math.max(0, Math.min(100, Math.round(Number(kr.progress || 0)))),
              count: 1,
              isTag: false,
            });
          }
        } else {
          const kw = cleanGoalKeywordText(g.title);
          if (!kw || seen.has(kw)) continue;
          seen.add(kw);
          items.push({
            keyword: kw,
            fullTitle: g.title,
            progress: Math.max(0, Math.min(100, Math.round(Number(g.progress || 0)))),
            count: 1,
            isTag: false,
          });
        }
      }
    }

    // Sort by aggregated progress ASC (lowest achievement first -> largest tile)
    items.sort((a, b) => a.progress - b.progress);
    return {
      sourceLevel: chosenLevel,
      hasUntaggedLegacy,
      usingTags: items.some((x) => x.isTag),
      items: items.slice(0, 12),
    };
  }

  function layoutGoalKeywordRows(items) {
    if (!items.length) return [];
    const rawWeights = items.map((it) => Math.max(12, 100 - it.progress + 14));
    let total = rawWeights.reduce((a, b) => a + b, 0) || 1;
    let shares = rawWeights.map((w) => (w / total) * 100);

    if (items.length >= 4) {
      for (let iter = 0; iter < 5; iter++) {
        let excess = 0;
        let uncappedSum = 0;
        const capped = shares.map((s) => s > 30);
        shares.forEach((s, i) => {
          if (capped[i]) excess += s - 30;
          else uncappedSum += s;
        });
        if (excess <= 0.01 || uncappedSum <= 0.01) break;
        shares = shares.map((s, i) => (capped[i] ? 30 : s + (s / uncappedSum) * excess));
      }
    } else {
      shares = shares.map((s) => Math.min(30, s));
    }

    const enriched = items.map((it, i) => ({
      ...it,
      share: Math.max(7, Math.min(30, Number(shares[i].toFixed(1)))),
    }));

    const rowCount = enriched.length <= 3 ? 1 : enriched.length <= 7 ? 2 : 3;
    const rows = Array.from({ length: rowCount }, () => ({ items: [], sum: 0 }));
    for (const item of enriched) {
      let targetRow = rows[0];
      for (const r of rows) {
        if (r.sum < targetRow.sum) targetRow = r;
      }
      targetRow.items.push(item);
      targetRow.sum += item.share;
    }
    return rows.filter((r) => r.items.length > 0);
  }

  function renderGoalKeywordCloudHtml(prefix, targetLevel, selectedKeywords) {
    const { sourceLevel, hasUntaggedLegacy, usingTags, items } = extractGoalKeywordsForLevel(targetLevel);
    const refLabel = LEVEL_CN[sourceLevel] || "当期";
    if (!items.length) {
      return `
        <div class="kw-cloud-section" id="${prefix}-kw-cloud">
          <div class="kw-cloud-head">
            <span class="kw-cloud-title">这次计划主要打算做什么呢？</span>
            <span class="kw-cloud-hint">还没有进行中的目标，去「目标制定」建几个，这里就会自动冒出标签云图啦</span>
          </div>
        </div>`;
    }

    const rows = layoutGoalKeywordRows(items);
    const selectedArr = Array.isArray(selectedKeywords) ? selectedKeywords : [];
    const maxShare = Math.max(...items.map((it) => 100 - it.progress + 14), 1);

    const rowsHtml = rows
      .map((row) => {
        const rowTotal = row.sum || 1;
        const avgShare = row.sum / row.items.length;
        const rowMinH = Math.round(54 + Math.min(34, avgShare * 1.35));
        const tilesHtml = row.items
          .map((it) => {
            const selIdx = selectedArr.indexOf(it.keyword);
            const isSel = selIdx !== -1;
            const pctWidth = Math.max(14, (it.share / rowTotal) * 100);
            const minPx = Math.min(176, Math.max(84, it.keyword.length * 14 + 34));
            const urgencyRatio = (100 - it.progress + 14) / maxShare;
            const fontSize = (12.5 + urgencyRatio * 2.4).toFixed(1);
            return `
              <button
                type="button"
                class="kw-tile ${isSel ? "is-selected" : ""}"
                data-kw-prefix="${prefix}"
                data-kw-val="${escapeHtml(it.keyword)}"
                style="flex:${pctWidth.toFixed(1)} 1 ${minPx}px;min-height:${rowMinH}px"
                title="${escapeHtml(it.fullTitle)}（综合进度 ${it.progress}%）"
              >
                ${isSel ? `<span class="kw-order-badge">${selIdx + 1}</span>` : ""}
                <span class="kw-tile-text" style="font-size:${fontSize}px">${escapeHtml(it.keyword)}</span>
                <span class="kw-tile-meta">达成 ${it.progress}%${it.isTag && it.count > 1 ? ` · ${it.count} 项` : ""}</span>
              </button>`;
          })
          .join("");
        return `<div class="kw-cloud-row" style="flex-wrap:wrap">${tilesHtml}</div>`;
      })
      .join("");

    const selectedStripHtml = selectedArr.length
      ? `
        <div class="kw-selected-strip">
          <span>已按重要度选择：</span>
          ${selectedArr
            .map((kw, i) => `<span class="kw-selected-tag"><strong>${i + 1}.</strong> ${escapeHtml(kw)}</span>`)
            .join("")}
          <button type="button" class="btn btn-ghost btn-sm" data-kw-clear="${prefix}" style="height:22px;padding:0 8px;font-size:11.5px">清空</button>
        </div>`
      : `<div class="kw-selected-strip"><span>按照你想优先推进的目标顺序点选标签吧！</span></div>`;

    const kwTipText = usingTags
      ? `基于${refLabel}目标标签聚合；目标进度越落后，对应标签块越大`
      : `参考${refLabel}目标生成（待补全标签）；目标进度越落后，对应标签块越大`;

    return `
      <div class="kw-cloud-section" id="${prefix}-kw-cloud">
        <div class="kw-cloud-head">
          <span class="kw-cloud-title" style="display:inline-flex;align-items:center;gap:5px">
            <span>这次计划主要打算做什么呢？</span>
            ${renderInfoTip(kwTipText)}
          </span>
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
            ${hasUntaggedLegacy ? `<button type="button" class="btn btn-sm" data-kw-backfill="${prefix}" style="height:24px;padding:0 9px;font-size:11.5px">AI 补全历史目标标签</button>` : ""}
          </div>
        </div>
        <div class="kw-cloud-board">${rowsHtml}</div>
        ${selectedStripHtml}
      </div>`;
  }

  function bindGoalKeywordCloud(prefix, targetLevel, getList, setList) {
    const root = document.getElementById(`${prefix}-kw-cloud`);
    if (!root) return;
    const rerender = () => {
      const parent = root.parentNode;
      if (!parent) return;
      const tmp = document.createElement("div");
      tmp.innerHTML = renderGoalKeywordCloudHtml(prefix, targetLevel, getList());
      const nextNode = tmp.firstElementChild;
      parent.replaceChild(nextNode, root);
      bindGoalKeywordCloud(prefix, targetLevel, getList, setList);
    };
    root.querySelectorAll(`[data-kw-prefix="${prefix}"]`).forEach((btn) => {
      btn.onclick = () => {
        const kw = btn.dataset.kwVal || "";
        if (!kw) return;
        const cur = [...getList()];
        const idx = cur.indexOf(kw);
        if (idx >= 0) cur.splice(idx, 1);
        else cur.push(kw);
        setList(cur);
        rerender();
      };
    });
    const clearBtn = root.querySelector(`[data-kw-clear="${prefix}"]`);
    if (clearBtn) {
      clearBtn.onclick = () => {
        setList([]);
        rerender();
      };
    }
    const backfillBtn = root.querySelector(`[data-kw-backfill="${prefix}"]`);
    if (backfillBtn) {
      backfillBtn.onclick = async () => {
        backfillBtn.disabled = true;
        backfillBtn.textContent = "生成标签中…";
        try {
          const yearKey = todayStr(0).slice(0, 4);
          const res = await request("/api/tags/backfill", {
            method: "POST",
            body: JSON.stringify({ year_key: yearKey, force: false }),
          });
          const gRes = await request("/api/goals?status=active");
          state.goals = gRes.goals || [];
          state._goalsFetchedAt = Date.now();
          toast(`已为历史目标补全标签（${(res.tags || []).length} 个年度标签，更新 ${res.updated_krs || 0} 条 KR）`, "success");
          rerender();
        } catch (err) {
          toast(err.message, "error");
          backfillBtn.disabled = false;
          backfillBtn.textContent = "AI 补全历史目标标签";
        }
      };
    }
  }

  // ---------- Theme & Liquid Glass Appearance ----------
  const _sysDarkMq = window.matchMedia ? window.matchMedia("(prefers-color-scheme: dark)") : null;

  function applyLiquidGlassEnabled(enabled = true) {
    state.liquidGlassEnabled = enabled !== false;
    localStorage.setItem("clotho_liquid_glass_enabled", state.liquidGlassEnabled ? "1" : "0");
    document.documentElement.setAttribute("data-liquid-glass", state.liquidGlassEnabled ? "on" : "off");
  }

  function applyLiquidGlassOpacity(opacity) {
    const clamped = Math.max(0.15, Math.min(0.95, Number(opacity) || 0.58));
    state.glassOpacity = Number(clamped.toFixed(2));
    // Dynamically scale blur from crystal-clear 2px (at 15%) up to soft frosted 16px (at 95%)
    const blurPx = Number((2 + ((clamped - 0.15) / 0.8) * 14).toFixed(1));
    const blurStrongPx = Number((blurPx + 4).toFixed(1));
    const root = document.documentElement.style;
    root.setProperty("--glass-alpha", String(state.glassOpacity));
    root.setProperty("--glass-alpha-strong", String(Math.min(0.96, state.glassOpacity + 0.18).toFixed(2)));
    root.setProperty("--glass-blur-px", `${blurPx}px`);
    root.setProperty("--glass-blur-strong-px", `${blurStrongPx}px`);
    localStorage.setItem("clotho_glass_opacity", String(state.glassOpacity));
  }

  function postNativeThemeMessage(payload) {
    try {
      const handlers = window.webkit && window.webkit.messageHandlers;
      if (handlers && handlers.clothoDesktop) {
        handlers.clothoDesktop.postMessage(payload);
      }
      if (handlers && handlers.clothoNative) {
        handlers.clothoNative.postMessage(payload);
      }
    } catch {}
  }

  function applyThemeMode(mode = "system", { animate = false } = {}) {
    const normalized = mode === "light" || mode === "dark" || mode === "system" ? mode : "system";
    state.themeMode = normalized;
    localStorage.setItem("clotho_theme_mode", normalized);
    const resolved = normalized === "system" ? (_sysDarkMq && _sysDarkMq.matches ? "dark" : "light") : normalized;
    const html = document.documentElement;
    const prevResolved = html.getAttribute("data-theme");
    const reducedMotion = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const shouldAnimate = Boolean(animate && !reducedMotion && prevResolved && prevResolved !== resolved);

    if (shouldAnimate) {
      html.classList.remove("theme-switching");
      html.classList.add("theme-transitioning");
      window.clearTimeout(applyThemeMode._t);
      applyThemeMode._t = window.setTimeout(() => html.classList.remove("theme-transitioning"), 420);
    } else {
      html.classList.remove("theme-transitioning");
      html.classList.add("theme-switching");
    }

    html.setAttribute("data-theme", resolved);
    html.style.colorScheme = resolved;
    const canvasColor =
      resolved === "dark" ? (state.bgEffect === "snow" ? "#151a24" : "#191919") : state.bgEffect === "snow" ? "#f6faff" : "#ffffff";
    html.style.backgroundColor = canvasColor;
    const metaTheme = document.getElementById("meta-theme-color") || document.querySelector('meta[name="theme-color"]');
    if (metaTheme) metaTheme.setAttribute("content", canvasColor);

    if (!shouldAnimate) {
      void html.offsetHeight;
      requestAnimationFrame(() => html.classList.remove("theme-switching"));
    }

    localStorage.setItem("clotho_theme", resolved);
    postNativeThemeMessage({
      action: "theme",
      mode: normalized,
      resolved,
      bgEffect: state.bgEffect || "stars",
    });
    const btn = document.getElementById("theme-toggle-btn");
    if (btn) {
      const bgLabel = state.bgEffect === "snow" ? "落雪" : state.bgEffect === "off" ? "静态" : "星空";
      const modeLabel = resolved === "dark" ? "深色" : "浅色";
      btn.title = `当前：${bgLabel} · ${modeLabel}（点击展开主题选择卡片）`;
    }
    syncThemePickerCardState();
  }

  function applyBackgroundEffect(effect = "stars", { animate = false } = {}) {
    const normalized = effect === "snow" || effect === "off" ? effect : "stars";
    state.bgEffect = normalized;
    localStorage.setItem("clotho_bg_effect", normalized);
    const html = document.documentElement;
    if (!animate) {
      html.classList.add("theme-switching");
    }
    html.setAttribute("data-bg-effect", normalized);
    const resolved = html.getAttribute("data-theme") === "dark" ? "dark" : "light";
    const canvasColor =
      resolved === "dark" ? (normalized === "snow" ? "#151a24" : "#191919") : normalized === "snow" ? "#f6faff" : "#ffffff";
    html.style.backgroundColor = canvasColor;
    const metaTheme = document.getElementById("meta-theme-color") || document.querySelector('meta[name="theme-color"]');
    if (metaTheme) metaTheme.setAttribute("content", canvasColor);
    if (!animate) {
      void html.offsetHeight;
      requestAnimationFrame(() => html.classList.remove("theme-switching"));
    }
    postNativeThemeMessage({
      action: "theme",
      mode: state.themeMode || "system",
      resolved,
      bgEffect: normalized,
    });
    if (window.ClothoStarfield && typeof window.ClothoStarfield.setMode === "function") {
      window.ClothoStarfield.setMode(normalized);
    }
    syncTimelineThemeIcons();
    const btn = document.getElementById("theme-toggle-btn");
    if (btn) {
      const bgLabel = normalized === "snow" ? "落雪" : normalized === "off" ? "静态" : "星空";
      const modeLabel = resolved === "dark" ? "深色" : "浅色";
      btn.title = `当前：${bgLabel} · ${modeLabel}（点击展开主题选择卡片）`;
    }
    syncThemePickerCardState();
  }

  function applyInteractionMode(mode = "traditional") {
    const normalized = mode === "agent" ? "agent" : "traditional";
    state.interactionMode = normalized;
    localStorage.setItem("clotho_interaction_mode", normalized);
    document.documentElement.setAttribute("data-interaction-mode", normalized);
    document.querySelectorAll("#topbar-mode-switch [data-interaction-mode]").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.interactionMode === normalized);
    });
  }

  async function setInteractionMode(mode, { persist = true, rerender = true } = {}) {
    const normalized = mode === "agent" ? "agent" : "traditional";
    const changed = state.interactionMode !== normalized;
    applyInteractionMode(normalized);
    // Reset temporary classic overlay & flip faces when switching interaction mode
    unmountAgentEdgeChrome();
    if (normalized === "agent") {
      state.agentShowClassicSubView = { goals: false, drafts: false };
      state.agentFlipFace = { today: "chat", drafts: "chat", goals: "chat", reviews: "chat" };
      state.agentTodayOrbOpen = false;
    } else {
      closeAgentDrawer({ keepState: false });
    }
    if (persist && state.userProfile) {
      if (!state.appSettings) state.appSettings = {};
      const mergedCfg = Object.assign({}, state.appSettings.appearance_config || {}, {
        theme_mode: state.themeMode || "system",
        liquid_glass_opacity: state.glassOpacity ?? 0.58,
        bg_effect: state.bgEffect || "stars",
        interaction_mode: normalized,
      });
      state.appSettings.appearance_config = mergedCfg;
      request("/api/settings", {
        method: "PUT",
        body: JSON.stringify({ appearance_config: mergedCfg }),
      }).catch(() => null);
    }
    if (changed) {
      toast(normalized === "agent" ? "已切到对话模式，聊聊天就能理清目标和日程" : "已切回传统工作台模式", "info");
    }
    if (rerender) {
      if (state.view === "settings" && state.settingsTab === "appearance") {
        renderAppearanceSettingsTab();
      } else {
        await switchView(state.view);
      }
    }
  }

  function isCurrentUserAdmin() {
    const p = state.userProfile;
    if (!p) return false;
    if (typeof p.is_admin === "boolean") return p.is_admin;
    const uname = String(p.username || "").trim().toLowerCase();
    return Boolean(String(p.role || "").trim().toLowerCase() === "admin" || uname === "owner");
  }

  function initTheme() {
    const savedMode = localStorage.getItem("clotho_theme_mode");
    const legacySaved = localStorage.getItem("clotho_theme") || localStorage.getItem("temposop_theme");
    const initMode = savedMode || (legacySaved === "dark" || legacySaved === "light" ? legacySaved : "system");
    applyThemeMode(initMode, { animate: false });

    const savedOpacity = parseFloat(localStorage.getItem("clotho_glass_opacity") || "0.58");
    applyLiquidGlassOpacity(Number.isFinite(savedOpacity) ? savedOpacity : 0.58);

    const rawBgEffect = localStorage.getItem("clotho_bg_effect");
    const savedBgEffect = rawBgEffect === "snow" || rawBgEffect === "off" ? rawBgEffect : "stars";
    applyBackgroundEffect(savedBgEffect);

    const savedInteractionMode = localStorage.getItem("clotho_interaction_mode") === "agent" ? "agent" : "traditional";
    applyInteractionMode(savedInteractionMode);

    if (_sysDarkMq && _sysDarkMq.addEventListener) {
      _sysDarkMq.addEventListener("change", () => {
        if (state.themeMode === "system") applyThemeMode("system", { animate: true });
      });
    }
  }

  function selectThemeAndBackground(nextBg, nextMode) {
    const bgNorm = nextBg === "snow" || nextBg === "off" ? nextBg : "stars";
    const modeNorm = nextMode === "dark" ? "dark" : "light";
    const html = document.documentElement;
    const prevResolved = html.getAttribute("data-theme");
    const prevBg = html.getAttribute("data-bg-effect") || state.bgEffect || "stars";
    const reducedMotion = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (!reducedMotion && (prevResolved !== modeNorm || prevBg !== bgNorm)) {
      html.classList.remove("theme-switching");
      html.classList.add("theme-transitioning");
      window.clearTimeout(applyThemeMode._t);
      applyThemeMode._t = window.setTimeout(() => html.classList.remove("theme-transitioning"), 420);
    }
    applyBackgroundEffect(bgNorm, { animate: true });
    applyThemeMode(modeNorm, { animate: true });
    if (state.userProfile) {
      if (!state.appSettings) state.appSettings = {};
      const mergedCfg = Object.assign({}, state.appSettings.appearance_config || {}, {
        theme_mode: modeNorm,
        liquid_glass_opacity: state.glassOpacity,
        bg_effect: bgNorm,
        interaction_mode: state.interactionMode || "traditional",
      });
      state.appSettings.appearance_config = mergedCfg;
      request("/api/settings", {
        method: "PUT",
        body: JSON.stringify({ appearance_config: mergedCfg }),
      }).catch(() => null);
    }
    if (state.view === "settings" && state.settingsTab === "system") {
      renderAppearanceSettingsTab();
    }
  }

  let _themePickerCloseTimer = null;

  function syncThemePickerCardState() {
    const card = document.getElementById("theme-picker-card");
    if (!card) return;
    const resolvedTheme = document.documentElement.getAttribute("data-theme") === "dark" ? "dark" : "light";
    const resolvedBg = state.bgEffect || document.documentElement.getAttribute("data-bg-effect") || "stars";
    card.querySelectorAll("[data-theme-pick-bg][data-theme-pick-mode]").forEach((btn) => {
      const isAct = btn.dataset.themePickBg === resolvedBg && btn.dataset.themePickMode === resolvedTheme;
      btn.classList.toggle("is-active", isAct);
      btn.setAttribute("aria-pressed", isAct ? "true" : "false");
    });
  }

  function closeThemePickerCard({ immediate = false } = {}) {
    if (_themePickerCloseTimer) {
      clearTimeout(_themePickerCloseTimer);
      _themePickerCloseTimer = null;
    }
    const trigger = document.getElementById("theme-toggle-btn");
    const card = document.getElementById("theme-picker-card");
    const backdrop = document.getElementById("theme-picker-backdrop");
    if (trigger) {
      trigger.classList.remove("is-morph-open");
      trigger.setAttribute("aria-expanded", "false");
    }
    if (!card && !backdrop) return;
    if (immediate || (window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches)) {
      if (card) card.remove();
      if (backdrop) backdrop.remove();
      return;
    }
    if (card) card.classList.remove("is-open");
    if (backdrop) backdrop.classList.remove("is-open");
    _themePickerCloseTimer = setTimeout(() => {
      if (card && !card.classList.contains("is-open")) card.remove();
      if (backdrop && !backdrop.classList.contains("is-open")) backdrop.remove();
      _themePickerCloseTimer = null;
    }, 300);
  }

  function openThemePickerCard() {
    const existing = document.getElementById("theme-picker-card");
    if (existing && existing.classList.contains("is-open")) {
      closeThemePickerCard();
      return;
    }
    if (_themePickerCloseTimer) {
      clearTimeout(_themePickerCloseTimer);
      _themePickerCloseTimer = null;
    }
    const trigger = document.getElementById("theme-toggle-btn");
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    const isCollapsed = document.body.classList.contains("sidebar-collapsed");
    const vw = window.innerWidth || 1280;
    const vh = window.innerHeight || 800;
    const cardW = Math.min(332, vw - 24);
    const openDownward = isCollapsed && rect.top < vh * 0.48;

    let backdrop = document.getElementById("theme-picker-backdrop");
    if (!backdrop) {
      backdrop = document.createElement("div");
      backdrop.id = "theme-picker-backdrop";
      backdrop.className = "theme-picker-backdrop";
      backdrop.setAttribute("aria-hidden", "true");
      backdrop.onclick = () => closeThemePickerCard();
      document.body.appendChild(backdrop);
    }

    let card = document.getElementById("theme-picker-card");
    if (card) card.remove();

    const moonSvg = `<svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M13 9.7A5.3 5.3 0 0 1 6.3 3a5.3 5.3 0 1 0 6.7 6.7Z"/></svg>`;
    const sunSvg = `<svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><circle cx="8" cy="8" r="2.8"/><path d="M8 1.8v1.5M8 12.7v1.5M1.8 8h1.5M12.7 8h1.5M3.6 3.6l1.1 1.1M11.3 11.3l1.1 1.1M12.4 3.6l-1.1 1.1M4.7 11.3l-1.1 1.1"/></svg>`;
    const options = [
      { bg: "stars", mode: "dark", title: "星空 · 深色", icon: FOUR_POINT_STAR_SVG(14), modeIcon: moonSvg, swatch: "swatch-stars-dark" },
      { bg: "stars", mode: "light", title: "星空 · 浅色", icon: FOUR_POINT_STAR_SVG(14), modeIcon: sunSvg, swatch: "swatch-stars-light" },
      { bg: "snow", mode: "dark", title: "落雪 · 深色", icon: SNOWFLAKE_NODE_SVG(14), modeIcon: moonSvg, swatch: "swatch-snow-dark" },
      { bg: "snow", mode: "light", title: "落雪 · 浅色", icon: SNOWFLAKE_NODE_SVG(14), modeIcon: sunSvg, swatch: "swatch-snow-light" },
      { bg: "off", mode: "dark", title: "静态 · 深色", icon: MINIMAL_NODE_SVG(14), modeIcon: moonSvg, swatch: "swatch-off-dark" },
      { bg: "off", mode: "light", title: "静态 · 浅色", icon: MINIMAL_NODE_SVG(14), modeIcon: sunSvg, swatch: "swatch-off-light" },
    ];

    card = document.createElement("div");
    card.id = "theme-picker-card";
    card.className = `theme-picker-card ${openDownward ? "origin-top-left" : "origin-bottom-left"}`;
    card.setAttribute("role", "dialog");
    card.setAttribute("aria-label", "选择主题与深浅模式");
    card.style.width = `${cardW}px`;

    const clampedLeft = Math.max(12, Math.min(rect.left, vw - cardW - 12));
    card.style.left = `${Math.round(clampedLeft)}px`;
    if (openDownward) {
      card.style.top = `${Math.round(rect.top)}px`;
      card.style.bottom = "auto";
    } else {
      card.style.bottom = `${Math.max(12, Math.round(vh - rect.bottom))}px`;
      card.style.top = "auto";
    }

    card.innerHTML = `
      <div class="theme-picker-head">
        <span class="theme-picker-title">外观主题</span>
        <button type="button" class="modal-close-btn theme-picker-close" id="btn-theme-picker-close" aria-label="收起主题选择卡片" title="收起">
          <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M4 4l8 8M12 4l-8 8"/></svg>
        </button>
      </div>
      <div class="theme-picker-grid" role="group" aria-label="星空、落雪与静态主题的深浅色模式">
        ${options
          .map(
            (opt) => `
          <button
            type="button"
            class="theme-picker-opt"
            data-theme-pick-bg="${opt.bg}"
            data-theme-pick-mode="${opt.mode}"
            aria-pressed="false"
          >
            <span class="theme-picker-swatch ${opt.swatch}" aria-hidden="true">${opt.icon}</span>
            <span class="theme-picker-opt-copy">
              <span class="theme-picker-opt-label">${opt.title}</span>
            </span>
            <span class="theme-picker-mode-glyph" aria-hidden="true">${opt.modeIcon}</span>
          </button>`
          )
          .join("")}
      </div>
    `;
    document.body.appendChild(card);
    syncThemePickerCardState();

    card.querySelectorAll("[data-theme-pick-bg][data-theme-pick-mode]").forEach((btn) => {
      btn.onclick = () => {
        selectThemeAndBackground(btn.dataset.themePickBg, btn.dataset.themePickMode);
      };
    });
    const closeBtn = card.querySelector("#btn-theme-picker-close");
    if (closeBtn) closeBtn.onclick = () => closeThemePickerCard();

    trigger.classList.add("is-morph-open");
    trigger.setAttribute("aria-expanded", "true");
    requestAnimationFrame(() => {
      backdrop.classList.add("is-open");
      card.classList.add("is-open");
    });
  }

  function toggleTheme() {
    openThemePickerCard();
  }

  const FOUR_POINT_STAR_SVG = (px) =>
    `<svg width="${px}" height="${px}" viewBox="0 0 24 24" fill="currentColor" style="display:block;flex-shrink:0" aria-hidden="true"><path d="M12 2.2C12.85 7.45 16.55 11.15 21.8 12C16.55 12.85 12.85 16.55 12 21.8C11.15 16.55 7.45 12.85 2.2 12C7.45 11.15 11.15 7.45 12 2.2Z"/></svg>`;

  const SNOWFLAKE_NODE_SVG = (px) =>
    `<svg width="${px}" height="${px}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" style="display:block;flex-shrink:0" aria-hidden="true"><path d="M12 2.5v19M3.8 7.25l16.4 9.5M20.2 7.25l-16.4 9.5"/><path d="M9.6 4.8L12 7l2.4-2.2M9.6 19.2L12 17l2.4 2.2M5.2 10.6L7.6 9.5l-.6-2.7M18.8 13.4L16.4 14.5l.6 2.7M18.8 10.6L16.4 9.5l.6-2.7M5.2 13.4L7.6 14.5l-.6 2.7"/></svg>`;

  const SNOW_CRYSTAL_SVG = (px) =>
    `<svg width="${px}" height="${px}" viewBox="0 0 16 16" fill="currentColor" style="display:block;flex-shrink:0" aria-hidden="true"><path d="M8 1.5L13.5 8L8 14.5L2.5 8Z"/></svg>`;

  const MINIMAL_NODE_SVG = (px) =>
    `<svg width="${px}" height="${px}" viewBox="0 0 16 16" fill="none" style="display:block;flex-shrink:0" aria-hidden="true"><circle cx="8" cy="8" r="5.5" stroke="currentColor" stroke-width="1.8" fill="var(--bg)"/><circle cx="8" cy="8" r="2.6" fill="currentColor"/></svg>`;

  const MINIMAL_GAP_SVG = (px) =>
    `<svg width="${px}" height="${px}" viewBox="0 0 12 12" fill="none" style="display:block;flex-shrink:0" aria-hidden="true"><circle cx="6" cy="6" r="2.6" fill="currentColor"/></svg>`;

  function renderTimelineMarkerSvg(px, variant = "node") {
    const mode = state.bgEffect || document.documentElement.getAttribute("data-bg-effect") || "stars";
    if (mode === "snow") {
      return variant === "gap" ? SNOW_CRYSTAL_SVG(px) : SNOWFLAKE_NODE_SVG(px);
    }
    if (mode === "off") {
      return variant === "gap" ? MINIMAL_GAP_SVG(px) : MINIMAL_NODE_SVG(px);
    }
    return FOUR_POINT_STAR_SVG(px);
  }

  function syncTimelineThemeIcons() {
    document.querySelectorAll(".tl-node").forEach((el) => {
      el.innerHTML = renderTimelineMarkerSvg(16, "node");
    });
    document.querySelectorAll(".tl-now-axis-dot").forEach((el) => {
      el.innerHTML = renderTimelineMarkerSvg(14, "now");
    });
    document.querySelectorAll(".tl-gap-dot").forEach((el) => {
      el.innerHTML = renderTimelineMarkerSvg(10, "gap");
    });
  }

  function isOnAgentChatFace(viewName) {
    return (
      state.interactionMode === "agent" &&
      ["today", "drafts", "goals", "reviews"].includes(viewName) &&
      state.agentFlipFace[viewName] !== "doc"
    );
  }

  function ensureAgentDocReturnBookmark(viewName) {
    if (
      state.interactionMode === "agent" &&
      state.view === viewName &&
      state.agentFlipFace[viewName] === "doc" &&
      !document.getElementById("agent-edge-return") &&
      typeof mountEdgeReturnBookmark === "function"
    ) {
      mountEdgeReturnBookmark(viewName);
    }
  }

  // ---------- Modular Feature Views & UI Registration ----------
  const _focusClockApi = window.ClothoFocusClock
    ? window.ClothoFocusClock({
        state,
        onFocusFinished: (res) => {
          if (res && res.growth_events) notifyGrowthEvents(res.growth_events);
          if (state.view === "today") {
            if (isOnAgentChatFace("today")) {
              refreshEdgeTabsForModule("today");
            } else {
              renderTodayView();
            }
          }
        },
      })
    : {
        openFocusLauncher: () => {},
        launchDirect: () => {},
        restoreActiveFocusClockIfRunning: () => {},
        mountFocusOrb: () => {},
        unmountFocusOrb: () => {},
      };

  const _appCtx = {
    state,
    isNavStale,
    switchView,
    renderTodayView,
    renderDraftsView,
    renderGoalsView,
    renderReviewsView: (...args) => renderReviewsView(...args),
    isOnAgentChatFace,
    ensureAgentDocReturnBookmark,
    refreshEdgeTabsForModule: (...args) => refreshEdgeTabsForModule(...args),
    renderScheduleTimelineHtml: (...args) => renderScheduleTimelineHtml(...args),
    renderTaskRow: (...args) => renderTaskRow(...args),
    bindTaskRowEvents: (...args) => bindTaskRowEvents(...args),
    openProgressNoteModal: (...args) => openProgressNoteModal(...args),
    updateTimelineNowIndicator: (...args) => updateTimelineNowIndicator(...args),
    openCreateTaskModal: (...args) => openCreateTaskModal(...args),
    renderDraftDetailHtml: (...args) => renderDraftDetailHtml(...args),
    bindDraftDetailEvents: (...args) => bindDraftDetailEvents(...args),
    renderOkrCard: (...args) => renderOkrCard(...args),
    bindGoalCardEvents: (...args) => bindGoalCardEvents(...args),
    openGoalModal: (...args) => openGoalModal(...args),
    reviewFloatBridge: {
      renderReviewDetailHtml: null,
      bindReviewDetailEvents: null,
    },
    syncStarfieldCompletion: (...args) => syncStarfieldCompletion(...args),
    todayStr,
    openFocusLauncher: _focusClockApi.openFocusLauncher,
    launchFocusClockDirect: _focusClockApi.launchDirect,
    notifyGrowthEvents,
    pollExtractionJobs,
    startExtractionPolling,
    renderLatestAiJobBanner,
    isCurrentUserAdmin,
    applyThemeMode,
    applyLiquidGlassOpacity,
    applyLiquidGlassEnabled,
    applyBackgroundEffect,
    setInteractionMode,
    renderAvatarInnerHtml,
    renderTopbarUserPill,
    refreshGlobalStatus,
    showLogin,
    startAutoDataSyncTimer,
    syncLatestDataNow,
    FOUR_POINT_STAR_SVG,
    _sysDarkMq,
  };
  const {
    getCurrentUserDisplayName,
    unmountAgentDrawerDom,
    unmountAgentEdgeChrome,
    closeAgentDrawer,
    renderAgentResumeStripHtml,
    bindAgentResumeStrip,
    mountEdgeReturnBookmark,
    refreshEdgeTabsForModule,
    refreshTodayFloatPanelIfOpen,
    openAgentDrawer,
    renderAgentFlipWorkspace,
    renderAgentWorkspaceView,
  } = window.ClothoAgentUI(_appCtx);
  _appCtx.refreshTodayFloatPanelIfOpen = refreshTodayFloatPanelIfOpen;
  const { renderDashboardView, renderReviewsView } = window.ClothoAnalyticsUI(_appCtx);
  const { renderGrowthView } = window.ClothoGrowthUI(_appCtx);
  const {
    renderSettingsView,
    renderModelsSettingsTab,
    renderAppearanceSettingsTab,
    renderTrashView,
    openNotificationsModal,
    syncExistingWebPushSubscriptionSilently,
  } = window.ClothoSettingsUI(_appCtx);
  const { maybeShowFirstLoginGuide, openClothoGuideModal, renderGuideView } = window.ClothoGuide(_appCtx);
  const { renderFeedbackView } = window.ClothoFeedbackUI
    ? window.ClothoFeedbackUI(_appCtx)
    : { renderFeedbackView: () => {} };

  function renderAvatarInnerHtml(profile, sizePx = 26) {
    const p = profile || {};
    const avatar = (p.avatar_url || "").trim();
    const label = (p.display_name || p.username || "C").trim();
    const initial = label ? label.slice(0, 1).toUpperCase() : "C";
    if (avatar && (avatar.startsWith("data:image/") || /^https?:\/\//i.test(avatar) || avatar.startsWith("/"))) {
      return `<img src="${escapeHtml(avatar)}" alt="${escapeHtml(label)}" style="width:${sizePx}px;height:${sizePx}px;border-radius:50%;object-fit:cover;display:block" />`;
    }
    if (avatar === "✦") {
      return `<span class="avatar-glyph">${FOUR_POINT_STAR_SVG(Math.round(sizePx * 0.56))}</span>`;
    }
    if (avatar && avatar.length <= 4) {
      return `<span class="avatar-glyph" style="font-size:${Math.round(sizePx * 0.54)}px">${escapeHtml(avatar)}</span>`;
    }
    return `<span class="avatar-glyph" style="font-size:${Math.round(sizePx * 0.44)}px">${escapeHtml(initial)}</span>`;
  }

  function renderTopbarUserPill() {
    const p = state.userProfile || { username: "owner", display_name: "Clotho Owner", avatar_color: "#007AFF", avatar_url: "" };
    const avEl = document.getElementById("topbar-user-avatar");
    const nameEl = document.getElementById("topbar-user-name");
    if (avEl) {
      const hasImg = (p.avatar_url || "").trim().startsWith("data:image/") || /^https?:\/\//i.test((p.avatar_url || "").trim());
      avEl.style.background = hasImg ? "transparent" : (p.avatar_color || "#007AFF");
      avEl.innerHTML = renderAvatarInnerHtml(p, 24);
    }
    if (nameEl) {
      nameEl.textContent = p.display_name || p.username || "Owner";
    }
  }

  function closeModelSwitcher() {
    const mod = document.getElementById("topbar-model-module");
    const trig = document.getElementById("topbar-model-btn");
    if (mod) mod.classList.remove("is-open");
    if (trig) trig.setAttribute("aria-expanded", "false");
  }

  function renderModelSwitcherDropdown() {
    const dd = document.getElementById("topbar-model-dropdown");
    if (!dd) return;
    const providers = state.providers || [];
    if (!providers.length) {
      dd.innerHTML = `
        <div class="ms-empty">尚未配置 AI 模型</div>
        <button type="button" class="ms-footer-btn" id="ms-open-settings">前往添加模型</button>
      `;
    } else {
      const activeId = (providers.find((p) => p.is_default) || providers[0]).id;
      dd.innerHTML = `
        <div class="ms-list-header">切换当前默认模型</div>
        <div class="ms-items">
          ${providers
            .map((p) => {
              const isAct = p.id === activeId;
              return `
                <button type="button" class="ms-item ${isAct ? "active" : ""}" data-ms-pid="${p.id}" role="option" aria-selected="${isAct ? "true" : "false"}">
                  <div class="ms-item-main">
                    <div class="ms-item-name">${escapeHtml(p.name)}</div>
                    <div class="ms-item-sub">${escapeHtml(p.model_name)} · ${escapeHtml(p.provider_type)}</div>
                  </div>
                  <span class="ms-item-check">${isAct ? "✓" : ""}</span>
                </button>`;
            })
            .join("")}
        </div>
        <button type="button" class="ms-footer-btn" id="ms-open-settings">管理与配置模型</button>
      `;
    }

    dd.querySelectorAll("[data-ms-pid]").forEach((btn) => {
      btn.onclick = async (e) => {
        e.stopPropagation();
        const pid = btn.dataset.msPid;
        const target = (state.providers || []).find((p) => p.id === pid);
        closeModelSwitcher();
        if (!target || target.is_default) return;
        try {
          await request(`/api/providers/${pid}`, {
            method: "PUT",
            body: JSON.stringify({ is_default: true }),
          });
          toast(`已切换默认模型为 ${target.name} (${target.model_name})`, "success");
          await refreshGlobalStatus();
          if (state.view === "settings" && state.settingsTab === "models") renderModelsSettingsTab();
          else if (state.view === "drafts") renderDraftsView();
        } catch (err) {
          toast(err.message, "error");
        }
      };
    });
    const openSetBtn = dd.querySelector("#ms-open-settings");
    if (openSetBtn) {
      openSetBtn.onclick = (e) => {
        e.stopPropagation();
        closeModelSwitcher();
        state.settingsTab = "models";
        switchView("settings");
      };
    }
  }

  function toggleModelSwitcher() {
    const mod = document.getElementById("topbar-model-module");
    const trig = document.getElementById("topbar-model-btn");
    if (!mod) return;
    const willOpen = !mod.classList.contains("is-open");
    if (willOpen) {
      renderModelSwitcherDropdown();
      mod.classList.add("is-open");
      if (trig) trig.setAttribute("aria-expanded", "true");
    } else {
      closeModelSwitcher();
    }
  }

  function isMobileViewport() {
    return window.innerWidth <= 860;
  }

  function updateNavOrbAria() {
    const orb = document.getElementById("sidebar-expand-btn");
    if (!orb) return;
    const expanded = isMobileViewport()
      ? document.body.classList.contains("mobile-nav-open")
      : !document.body.classList.contains("sidebar-collapsed");
    orb.setAttribute("aria-expanded", expanded ? "true" : "false");
    orb.title = expanded ? "收起导航菜单" : "展开导航菜单";
  }

  function initSidebarState() {
    if (localStorage.getItem("clotho_sidebar_collapsed") === "1") {
      document.body.classList.add("sidebar-collapsed");
    }
    updateNavOrbAria();
  }

  function setMobileNavOpen(open) {
    const isOpen = Boolean(open);
    document.body.classList.toggle("mobile-nav-open", isOpen);
    const moreBtn = document.getElementById("mobile-more-tab");
    if (moreBtn) moreBtn.setAttribute("aria-expanded", isOpen ? "true" : "false");
    if (window.ClothoNativeBridge && typeof window.ClothoNativeBridge.setModalOpen === "function") {
      window.ClothoNativeBridge.setModalOpen(isOpen);
    }
    updateNavOrbAria();
  }

  function setSidebarCollapsed(collapsed) {
    if (isMobileViewport()) {
      setMobileNavOpen(!collapsed);
      return;
    }
    document.body.classList.toggle("sidebar-collapsed", Boolean(collapsed));
    localStorage.setItem("clotho_sidebar_collapsed", collapsed ? "1" : "0");
    updateNavOrbAria();
  }

  // ---------- Auth & Boot ----------
  function resetClientUserState() {
    if (_lanHeartbeatTimer) {
      clearInterval(_lanHeartbeatTimer);
      _lanHeartbeatTimer = null;
    }
    if (_inAppPushTimer) {
      clearInterval(_inAppPushTimer);
      _inAppPushTimer = null;
    }
    if (state.extractionPollTimer) {
      clearInterval(state.extractionPollTimer);
      state.extractionPollTimer = null;
    }
    if (_dayRolloverTimer) {
      clearInterval(_dayRolloverTimer);
      _dayRolloverTimer = null;
    }
    if (_autoSyncTimer) {
      clearInterval(_autoSyncTimer);
      _autoSyncTimer = null;
    }
    _lastSeenNotifId = null;

    state.view = "today";
    state.settingsTab = "system";
    try {
      sessionStorage.removeItem("clotho_active_view");
      localStorage.removeItem("clotho_active_view");
      sessionStorage.removeItem("clotho_settings_tab");
      localStorage.removeItem("clotho_settings_tab");
    } catch {}
    state.selectedDate = todayStr(0);
    state.selectedDraftId = null;
    state.selectedDraftVersion = null;
    state.providers = [];
    state.presets = {};
    state.routing = {};
    state.notionConfig = {};
    state.appSettings = {};
    state.schedulerJobs = [];
    state.goals = [];
    state.tasks = [];
    state.drafts = [];
    state.activeDraft = null;
    state.dashboardData = null;
    state.reviews = [];
    state.activeReviewId = null;
    state.collapsedGoals = {};
    state.extractionJobs = [];
    state.draftJobs = [];
    state.rescheduleJobs = [];
    state.reviewJobs = [];
    state.prevJobStatusMap = {};
    state.prevDraftStatusMap = {};
    state.prevRescheduleStatusMap = {};
    state.prevReviewJobStatusMap = {};
    state.draftCommentCache = {};
    state.jobsModalOpen = false;
    state.jobsModalTab = null;
    state.dismissedLatestJobs = {};
    state.userProfile = null;
    state._navSeq += 1;
    if (_navAbortController) {
      try { _navAbortController.abort(); } catch {}
      _navAbortController = null;
    }
    state._globalStatusLoaded = false;
    state._goalsFetchedAt = 0;
    state._viewCache = {};
    if (window.ClothoAPI && window.ClothoAPI.crypto) {
      window.ClothoAPI.crypto.clearTransportCrypto();
    }

    closeModal();
    closeModelSwitcher();
    const vc = document.getElementById("view-container");
    if (vc) vc.innerHTML = "";
    const badge = document.getElementById("drafts-badge");
    if (badge) {
      badge.textContent = "0";
      badge.classList.add("hidden");
    }
    const orbDot = document.getElementById("orb-drafts-dot");
    if (orbDot) orbDot.classList.add("hidden");
  }

  function showLogin(errText = "") {
    if (typeof _clearActiveViewPush === "function") _clearActiveViewPush();
    if (typeof unmountAgentEdgeChrome === "function") unmountAgentEdgeChrome();
    if (_focusClockApi && typeof _focusClockApi.unmountFocusOrb === "function") {
      _focusClockApi.unmountFocusOrb();
    }
    resetClientUserState();
    document.getElementById("app-shell").classList.add("hidden");
    document.getElementById("login-screen").classList.remove("hidden");
    const errEl = document.getElementById("login-error");
    if (errText) {
      errEl.textContent = errText;
      errEl.classList.remove("hidden");
    } else {
      errEl.classList.add("hidden");
    }
  }

  let _lanHeartbeatTimer = null;
  let _inAppPushTimer = null;
  let _lastSeenNotifId = null;

  function isMobileClientDevice() {
    if (window.ClothoNativeBridge && window.ClothoNativeBridge.isNativeApp()) return true;
    return /iPhone|iPad|iPod|Android|Mobile/i.test(navigator.userAgent || "");
  }

  function startMobileLanHeartbeatAndInAppPush() {
    if (_lanHeartbeatTimer) clearInterval(_lanHeartbeatTimer);
    if (_inAppPushTimer) clearInterval(_inAppPushTimer);

    const sendHeartbeat = () => {
      if (!isMobileClientDevice()) return;
      const clientType =
        window.ClothoNativeBridge && window.ClothoNativeBridge.isIOSNative()
          ? "ios_app"
          : window.ClothoNativeBridge && window.ClothoNativeBridge.isAndroidNative()
          ? "android_app"
          : "mobile_web";
      request("/api/mobile/heartbeat", {
        method: "POST",
        body: JSON.stringify({
          device_name: navigator.platform || "Mobile",
          client_type: clientType,
        }),
      }).catch(() => null);
    };
    sendHeartbeat();
    _lanHeartbeatTimer = setInterval(sendHeartbeat, 30000);

    const pollInAppPush = async (isInitial) => {
      try {
        const res = await request("/api/notifications");
        const list = res.notifications || [];
        if (!list.length) return;
        const latest = list[0];
        if (isInitial || !_lastSeenNotifId) {
          _lastSeenNotifId = latest.id;
          return;
        }
        if (latest.id !== _lastSeenNotifId) {
          const fresh = [];
          for (const item of list) {
            if (item.id === _lastSeenNotifId) break;
            fresh.push(item);
          }
          _lastSeenNotifId = latest.id;
          fresh.reverse().forEach((n) => {
            toast(`${n.title}：${n.body}`, "success");
            if (window.ClothoNativeBridge && window.ClothoNativeBridge.isNativeApp()) {
              window.ClothoNativeBridge.showLocalNotification(n.title, n.body, "/");
            }
          });
        }
      } catch {
        // Ignore transient offline errors
      }
    };
    pollInAppPush(true);
    _inAppPushTimer = setInterval(() => pollInAppPush(false), 15000);
  }

  async function syncStarfieldCompletion(tasksForToday = null) {
    if (!window.ClothoStarfield) return;
    try {
      let list = tasksForToday;
      if (!list) {
        const res = await request(`/api/tasks?scheduled_date=${encodeURIComponent(todayStr(0))}`);
        list = res.tasks || [];
      }
      const active = list.filter((t) => t.status !== "cancelled");
      const done = active.filter((t) => t.status === "done" || t.status === "deferred_done").length;
      window.ClothoStarfield.setCompletionRatio(done, active.length);
    } catch {
      // Non-fatal
    }
  }

  let _dayRolloverTimer = null;
  let _midnightTimeout = null;
  let _dayRolloverBound = false;

  function scheduleNextMidnightCheck() {
    if (_midnightTimeout) clearTimeout(_midnightTimeout);
    const now = new Date();
    const nextMidnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 2);
    const delay = Math.max(1000, nextMidnight.getTime() - now.getTime());
    _midnightTimeout = setTimeout(() => {
      checkDayRollover();
      scheduleNextMidnightCheck();
    }, delay);
  }

  function updateTimelineNowIndicator() {
    const track = document.querySelector(".tl-track[data-is-today='1']");
    const pointer = document.getElementById("tl-now-floating");
    if (!track || !pointer) return;

    const now = new Date();
    const hhmm = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
    const nowMinsExact = now.getHours() * 60 + now.getMinutes() + now.getSeconds() / 60;
    const badge = pointer.querySelector(".tl-now-badge");
    const trackRect = track.getBoundingClientRect();
    if (!trackRect.height) return;

    // Reset active slot markers before recalculating
    track.querySelectorAll(".tl-item").forEach((item) => {
      item.classList.remove("is-now-slot");
      const taskCard = item.querySelector(".task-item");
      if (taskCard) taskCard.style.removeProperty("--now-pct");
      const node = item.querySelector(".tl-node");
      if (node && !node.classList.contains("status-in_progress")) {
        node.classList.remove("is-pulsing");
      }
    });

    const slots = Array.from(track.querySelectorAll(":scope > [data-start-min][data-end-min]")).map((el) => {
      const sMin = Number(el.dataset.startMin);
      const eMin = Number(el.dataset.endMin);
      const card = el.querySelector(".task-item") || el.querySelector(".tl-gap-card") || el;
      const r = card.getBoundingClientRect();
      return {
        el,
        card,
        isTask: el.classList.contains("tl-item"),
        sMin,
        eMin,
        top: r.top - trackRect.top,
        bottom: r.bottom - trackRect.top,
        height: r.height,
      };
    });

    if (!slots.length) {
      pointer.style.top = "12px";
      if (badge) badge.textContent = `现在 ${hhmm}`;
      pointer.classList.add("is-ready");
      return;
    }

    let targetY = 0;
    let labelText = `现在 ${hhmm}`;
    let matched = false;

    for (let i = 0; i < slots.length; i += 1) {
      const s = slots[i];
      if (nowMinsExact >= s.sMin && nowMinsExact <= s.eMin) {
        const ratio = Math.max(0, Math.min(1, (nowMinsExact - s.sMin) / Math.max(1, s.eMin - s.sMin)));
        const pct = Math.round(ratio * 100);
        targetY = s.top + s.height * ratio;
        if (s.isTask) {
          s.el.classList.add("is-now-slot");
          s.card.style.setProperty("--now-pct", `${pct}%`);
          const node = s.el.querySelector(".tl-node");
          if (node) node.classList.add("is-pulsing");
          labelText = `现在 ${hhmm} · ${pct}%`;
        }
        matched = true;
        break;
      }
      if (i > 0 && nowMinsExact > slots[i - 1].eMin && nowMinsExact < s.sMin) {
        const prev = slots[i - 1];
        const ratio = Math.max(0, Math.min(1, (nowMinsExact - prev.eMin) / Math.max(1, s.sMin - prev.eMin)));
        targetY = prev.bottom + (s.top - prev.bottom) * ratio;
        matched = true;
        break;
      }
    }

    if (!matched) {
      if (nowMinsExact < slots[0].sMin) {
        targetY = Math.max(4, slots[0].top - 6);
      } else {
        targetY = slots[slots.length - 1].bottom + 6;
      }
    }

    pointer.style.top = `${targetY.toFixed(1)}px`;
    if (badge) badge.textContent = labelText;
    pointer.classList.add("is-ready");
  }

  async function checkDayRollover() {
    const nowToday = todayStr(0);
    if (!state.lastKnownToday) {
      state.lastKnownToday = nowToday;
      return;
    }
    if (nowToday !== state.lastKnownToday) {
      const prevToday = state.lastKnownToday;
      state.lastKnownToday = nowToday;
      const shouldAdvanceSchedule = state.selectedDate === prevToday;
      if (shouldAdvanceSchedule) {
        state.selectedDate = nowToday;
      }
      if (state.dashboardPeriods && state.dashboardPeriods.day === prevToday) {
        state.dashboardPeriods.day = nowToday;
      }
      await refreshGlobalStatus();
      syncStarfieldCompletion();
      const hasOpenModal = !document.getElementById("modal-overlay")?.classList.contains("hidden");
      if (!hasOpenModal) {
        if (state.view === "today") {
          if (isOnAgentChatFace("today")) {
            refreshEdgeTabsForModule("today");
          } else {
            await renderTodayView();
          }
        } else if (state.view === "dashboard") {
          await renderDashboardView();
        }
      }
      if (shouldAdvanceSchedule) {
        toast(`已过 00:00，自动切换展示今日日程（${nowToday}）`, "success");
      }
      return;
    }
    // Same day: keep Timeline's live "now" marker fresh
    if (state.view === "today" && state.selectedDate === nowToday && state.scheduleViewMode === "timeline") {
      updateTimelineNowIndicator();
    }
  }

  let _lastResumeSyncAt = 0;
  let _resumeSyncBusy = false;
  let _autoSyncTimer = null;
  let _autoSyncSig = "";
  let _manualSyncBusy = false;

  function updateSyncButtonTooltip() {
    const btn = document.getElementById("topbar-sync-btn");
    if (!btn) return;
    const cfg = state.syncConfig || { auto_sync_enabled: true, interval_minutes: 3 };
    const autoText = cfg.auto_sync_enabled ? `自动拉取：每 ${cfg.interval_minutes} 分钟` : "自动拉取：已关闭";
    const lastText = state.lastDataSyncAt ? ` · 上次：${state.lastDataSyncAt}` : "";
    btn.title = `点击立即拉取最新云端数据（${autoText}${lastText}）`;
  }

  async function syncLatestDataNow({ manual = false } = {}) {
    if (_manualSyncBusy || !state.userProfile) return;
    const appShell = document.getElementById("app-shell");
    if (!appShell || appShell.classList.contains("hidden")) return;

    if (!manual) {
      const hasOpenModal = !document.getElementById("modal-overlay")?.classList.contains("hidden");
      if (hasOpenModal || isUserTypingInView()) return;
    }

    _manualSyncBusy = true;
    const syncBtn = document.getElementById("topbar-sync-btn");
    if (syncBtn) syncBtn.classList.add("is-syncing");

    const curNavSeq = state._navSeq;
    const curView = state.view;
    const navCtx = { navSeq: curNavSeq };
    try {
      const tasks = [refreshGlobalStatus({ skipMe: false, deferJobs: true })];
      if (isOnAgentChatFace(curView)) {
        tasks.push(refreshEdgeTabsForModule(curView));
      } else if (curView === "today") tasks.push(renderTodayView(navCtx));
      else if (curView === "drafts") tasks.push(renderDraftsView(navCtx));
      else if (curView === "goals") tasks.push(renderGoalsView(navCtx));
      else if (curView === "dashboard") tasks.push(renderDashboardView(navCtx));
      else if (curView === "reviews") tasks.push(renderReviewsView(navCtx));
      else if (curView === "settings" && manual) tasks.push(renderSettingsView(navCtx));
      await Promise.all(tasks);

      const d = new Date();
      const pad = (n) => String(n).padStart(2, "0");
      state.lastDataSyncAt = `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
      updateSyncButtonTooltip();
      if (curNavSeq === state._navSeq) {
        syncStarfieldCompletion();
      }
      if (manual) {
        toast(`已拉取最新云端数据（${state.lastDataSyncAt}）`, "success");
      }
    } catch (err) {
      if (manual) toast(`拉取数据失败：${err.message}`, "error");
    } finally {
      _manualSyncBusy = false;
      if (syncBtn) syncBtn.classList.remove("is-syncing");
    }
  }

  function startAutoDataSyncTimer() {
    const cfg = state.syncConfig || { auto_sync_enabled: true, interval_minutes: 3 };
    const enabled = cfg.auto_sync_enabled !== false;
    const mins = Math.max(1, Math.min(120, Number(cfg.interval_minutes) || 3));
    const sig = `${enabled}|${mins}`;
    updateSyncButtonTooltip();
    if (sig === _autoSyncSig && ((enabled && _autoSyncTimer) || (!enabled && !_autoSyncTimer))) {
      return;
    }
    _autoSyncSig = sig;
    if (_autoSyncTimer) {
      clearInterval(_autoSyncTimer);
      _autoSyncTimer = null;
    }
    if (enabled) {
      _autoSyncTimer = setInterval(() => {
        if (!document.hidden) {
          syncLatestDataNow({ manual: false });
        }
      }, mins * 60 * 1000);
    }
  }

  async function syncActiveViewOnResume() {
    if (_resumeSyncBusy || !state.userProfile) return;
    const appShell = document.getElementById("app-shell");
    if (!appShell || appShell.classList.contains("hidden")) return;
    const now = Date.now();
    if (now - _lastResumeSyncAt < 4000) return;

    const hasOpenModal = !document.getElementById("modal-overlay")?.classList.contains("hidden");
    if (hasOpenModal) return;

    const ae = document.activeElement;
    if (ae && (ae.tagName === "INPUT" || ae.tagName === "TEXTAREA" || ae.tagName === "SELECT" || ae.isContentEditable)) {
      return;
    }

    _lastResumeSyncAt = now;
    _resumeSyncBusy = true;
    const resumeNavSeq = state._navSeq;
    const resumeView = state.view;
    const navCtx = { navSeq: resumeNavSeq };
    try {
      const promises = [refreshGlobalStatus({ skipMe: Boolean(state.userProfile), deferJobs: true })];
      if (isOnAgentChatFace(resumeView)) {
        promises.push(refreshEdgeTabsForModule(resumeView));
      } else if (resumeView === "today") {
        promises.push(renderTodayView(navCtx));
      } else if (resumeView === "goals") {
        promises.push(renderGoalsView(navCtx));
      } else if (resumeView === "dashboard") {
        promises.push(renderDashboardView(navCtx));
      } else if (resumeView === "reviews") {
        promises.push(renderReviewsView(navCtx));
      }
      await Promise.all(promises);
      if (resumeNavSeq === state._navSeq) {
        syncStarfieldCompletion();
      }
    } catch {
      // Ignore transient network errors on background resume
    } finally {
      _resumeSyncBusy = false;
    }
  }

  function startDayRolloverWatcher() {
    state.lastKnownToday = todayStr(0);
    if (_dayRolloverTimer) clearInterval(_dayRolloverTimer);
    _dayRolloverTimer = setInterval(checkDayRollover, 15000);
    scheduleNextMidnightCheck();
    if (!_dayRolloverBound) {
      _dayRolloverBound = true;
      window.addEventListener("focus", () => {
        checkDayRollover();
        syncActiveViewOnResume();
      });
      window.addEventListener("resize", () => {
        if (state.view === "today" && state.scheduleViewMode === "timeline") {
          requestAnimationFrame(updateTimelineNowIndicator);
        } else if (state.view === "dashboard" && typeof state._repackDashMasonry === "function") {
          requestAnimationFrame(state._repackDashMasonry);
        }
      });
      document.addEventListener("visibilitychange", () => {
        if (!document.hidden) {
          checkDayRollover();
          syncActiveViewOnResume();
        }
      });
    }
  }

  async function bootApp() {
    document.getElementById("login-screen").classList.add("hidden");
    document.getElementById("app-shell").classList.remove("hidden");
    if (!state.scheduleViewMode) {
      state.scheduleViewMode = localStorage.getItem("clotho_schedule_view_mode") === "timeline" ? "timeline" : "list";
    }
    startMobileLanHeartbeatAndInAppPush();
    syncExistingWebPushSubscriptionSilently();
    _focusClockApi.restoreActiveFocusClockIfRunning();
    if (window.ClothoLocalStore && typeof window.ClothoLocalStore.hydrateIfEmpty === "function") {
      window.ClothoLocalStore
        .hydrateIfEmpty(request)
        .then(async () => {
          if (window.ClothoLocalStore.getStorageMode() === "cloud_sync") {
            const hostLower = (window.location.hostname || "").toLowerCase();
            const isLocal = hostLower === "127.0.0.1" || hostLower === "localhost" || hostLower === "::1";
            if (isLocal) {
              const cfg = await request("/api/sync/remote/config").catch(() => null);
              if (cfg && cfg.connected) {
                const syncRes = await request("/api/sync/remote/sync", { method: "POST" }).catch(() => null);
                await window.ClothoLocalStore.pullFullSnapshotFromCloud(request).catch(() => null);
                if (syncRes && syncRes.pulled && syncRes.pulled.applied > 0) {
                  refreshGlobalStatus({ deferJobs: true }).catch(() => null);
                  switchView(state.view).catch(() => null);
                }
              }
            } else {
              await window.ClothoLocalStore.pushOutboxToCloud(request).catch(() => null);
              await window.ClothoLocalStore.pullDeltaFromCloud(request).catch(() => null);
            }
          }
        })
        .catch(() => null);
    }
    startDayRolloverWatcher();
    // Run global status & initial view fetch IN PARALLEL instead of blocking first paint on 2 serial rounds
    await Promise.all([
      refreshGlobalStatus({ skipMe: Boolean(state.userProfile), deferJobs: true }),
      switchView(state.view),
    ]);
    syncStarfieldCompletion();
    maybeShowFirstLoginGuide();
  }

  async function refreshGlobalStatus({ skipMe = false, deferJobs = false } = {}) {
    try {
      const [meRes, provRes, setRes, draftsRes] = await Promise.all([
        skipMe ? Promise.resolve(null) : request("/api/auth/me").catch(() => null),
        request("/api/providers"),
        request("/api/settings"),
        request("/api/drafts?status=draft"),
      ]);
      if (meRes && meRes.profile) {
        state.userProfile = meRes.profile;
        renderTopbarUserPill();
      }
      state.providers = provRes.providers || [];
      state.presets = provRes.presets || {};
      state.routing = provRes.routing || {};
      state.appSettings = setRes.settings || {};
      state.defaultSopPersona = setRes.default_sop_persona || "";
      state.schedulerJobs = setRes.scheduler_jobs || [];
      state.notionConfig = state.appSettings.notion_config || {};
      state._globalStatusLoaded = true;
      if (state.appSettings.security_config && window.ClothoAPI && window.ClothoAPI.crypto) {
        window.ClothoAPI.crypto.configureTransportCrypto(state.appSettings.security_config);
      }

      // Sync persisted appearance & auto-sync settings if present
      const appCfg = state.appSettings.appearance_config;
      if (appCfg && typeof appCfg === "object") {
        if (appCfg.theme_mode) applyThemeMode(appCfg.theme_mode, { animate: false });
        if (appCfg.liquid_glass_enabled !== undefined) applyLiquidGlassEnabled(appCfg.liquid_glass_enabled);
        if (appCfg.liquid_glass_opacity !== undefined) applyLiquidGlassOpacity(appCfg.liquid_glass_opacity);
        if (appCfg.bg_effect) applyBackgroundEffect(appCfg.bg_effect);
        if (appCfg.interaction_mode) applyInteractionMode(appCfg.interaction_mode);
        if (appCfg.language && window.ClothoI18n && !state._langSyncedOnce) {
          state._langSyncedOnce = true;
          window.ClothoI18n.setLang(appCfg.language);
        }
      }
      const scfg = state.appSettings.sync_config;
      if (scfg && typeof scfg === "object") {
        state.syncConfig = {
          auto_sync_enabled: scfg.auto_sync_enabled !== false,
          interval_minutes: Math.max(1, Math.min(120, Number(scfg.interval_minutes) || 3)),
        };
      }
      startAutoDataSyncTimer();

      const def = state.providers.find((p) => p.is_default) || state.providers[0];
      const modelPill = document.getElementById("active-model-pill");
      const modelText = document.getElementById("active-model-text");
      const topModelLabel = document.getElementById("topbar-model-label");
      const topModelDot = document.getElementById("topbar-model-dot");

      if (def) {
        modelPill.classList.add("ok");
        modelPill.classList.remove("warn");
        modelText.textContent = `${def.name} · ${def.model_name}`;
        topModelLabel.textContent = def.model_name;
        topModelDot.className = "status-dot-inline ok";
      } else {
        modelPill.classList.remove("ok");
        modelPill.classList.add("warn");
        modelText.textContent = "未配置 AI 模型";
        topModelLabel.textContent = "配置模型";
        topModelDot.className = "status-dot-inline warn";
      }
      renderModelSwitcherDropdown();

      const notionPill = document.getElementById("notion-status-pill");
      const notionText = document.getElementById("notion-status-text");
      if (notionPill && notionText) {
        const s = state.appSettings || {};
        const nc = s.notion_config || state.notionConfig || {};
        const oc = s.obsidian_config || {};
        const ac = s.apple_calendar_config || {};
        const linkedNames = [];
        if (nc.enabled && nc.has_token && (nc.tasks_db_id || nc.parent_page_id)) linkedNames.push("Notion");
        if (oc.enabled && (oc.vault_path || oc.vault_name)) linkedNames.push("Obsidian");
        if (ac.enabled && (ac.mode === "ics_feed" || ac.mode === "both" || (ac.caldav_username && ac.has_caldav_password))) {
          linkedNames.push("苹果日历");
        }
        if (linkedNames.length > 0) {
          notionPill.classList.add("ok");
          notionPill.classList.remove("warn");
          notionText.textContent = `已联动：${linkedNames.join(" · ")}`;
          notionPill.title = `三方生态已联动：${linkedNames.join("、")}（点击管理生态联动）`;
        } else {
          notionPill.classList.remove("ok");
          notionPill.classList.add("warn");
          notionText.textContent = "三方联动未开启";
          notionPill.title = "点击配置 Notion / Obsidian / 苹果日历三方联动";
        }
      }

      const pendingCount = (draftsRes.drafts || []).length;
      const badge = document.getElementById("drafts-badge");
      const orbDot = document.getElementById("orb-drafts-dot");
      if (pendingCount > 0) {
        badge.textContent = String(pendingCount);
        badge.classList.remove("hidden");
        if (orbDot) orbDot.classList.remove("hidden");
      } else {
        badge.classList.add("hidden");
        if (orbDot) orbDot.classList.add("hidden");
      }

      if (deferJobs) {
        pollExtractionJobs(true).catch(() => null);
      } else {
        await pollExtractionJobs(true);
      }
    } catch (err) {
      console.error(err);
    }
  }

  function syncTopbarJobsIndicator(okrJobs, draftJobs, reschedJobs, reviewJobs, totalActive) {
    const btn = document.getElementById("topbar-jobs-btn");
    const spin = document.getElementById("topbar-jobs-spin");
    const idleIcon = document.getElementById("topbar-jobs-idle-icon");
    const label = document.getElementById("topbar-jobs-label");
    if (!btn) return;
    btn.classList.remove("hidden");
    if (totalActive > 0) {
      btn.classList.add("jobs-active");
      spin.classList.remove("hidden");
      if (idleIcon) idleIcon.classList.add("hidden");
      label.textContent = `AI 生成中 (${totalActive})`;
    } else {
      btn.classList.remove("jobs-active");
      spin.classList.add("hidden");
      if (idleIcon) idleIcon.classList.remove("hidden");
      const pendingRsc = (reschedJobs || []).filter((j) => j.status === "done").length;
      const pendingCount = (okrJobs || []).filter((j) => j.is_draft).length + pendingRsc;
      label.textContent = pendingCount > 0 ? `AI 队列 (${pendingCount})` : "AI 队列";
    }
  }

  function isUserTypingInView() {
    const el = document.activeElement;
    if (!el) return false;
    const viewEl = document.getElementById("view-container");
    if (!viewEl || !viewEl.contains(el)) return false;
    const tag = el.tagName;
    return tag === "INPUT" || tag === "TEXTAREA" || el.isContentEditable;
  }

  function renderDraftCardBadgeHtml(d) {
    const isBusy = d.gen_status === "pending" || d.gen_status === "running";
    const isFail = d.gen_status === "failed";
    if (isBusy) return `<span class="badge badge-draft">生成中 ${d.gen_progress || 10}%</span>`;
    if (isFail) return `<span class="badge badge-P0">失败</span>`;
    return `<span class="badge badge-${d.status}">${d.status === "approved" ? "已采纳" : "待审阅"} v${d.current_version || 1}</span>`;
  }

  async function patchDraftsViewFromPoll(draftJobs, changedDraftIds) {
    // 1. Update ONLY sidebar badges & titles in-place (never touches detail pane or inputs)
    for (const d of draftJobs) {
      const idx = state.drafts.findIndex((x) => x.id === d.id);
      if (idx >= 0) {
        state.drafts[idx] = { ...state.drafts[idx], ...d };
      }
      const card = document.querySelector(`.draft-card-item[data-draft-id="${d.id}"]`);
      if (card) {
        const titleEl = card.querySelector(".draft-card-title");
        if (titleEl && d.title) titleEl.textContent = d.title;
        const badgeWrap = card.querySelector(".draft-card-badge");
        if (badgeWrap) badgeWrap.innerHTML = renderDraftCardBadgeHtml(d);
      }
    }

    // 2. Only inspect the CURRENTLY selected draft — completely ignore other drafts!
    const selectedId = state.selectedDraftId;
    if (!selectedId) return;
    const selectedJob = draftJobs.find((d) => d.id === selectedId);
    if (!selectedJob) return;

    const detailPane = document.getElementById("draft-detail-pane");
    if (!detailPane) return;

    const isBusy = selectedJob.gen_status === "pending" || selectedJob.gen_status === "running";

    // 2a. If the selected draft itself just finished or failed -> refresh ONLY detailPane, preserving any unsent comment
    if (changedDraftIds.has(selectedId)) {
      try {
        const detail = await request(`/api/drafts/${selectedId}`);
        // User may have switched away while awaiting fetch
        if (state.view !== "drafts" || state.selectedDraftId !== selectedId) return;
        const existingInput = document.getElementById("draft-comment-input");
        const hadFocus = existingInput && document.activeElement === existingInput;
        const savedText = existingInput ? existingInput.value : (state.draftCommentCache[selectedId] || "");
        const selStart = hadFocus ? existingInput.selectionStart : null;
        const selEnd = hadFocus ? existingInput.selectionEnd : null;

        state.activeDraft = detail.draft;
        detailPane.innerHTML = renderDraftDetailHtml(state.activeDraft);
        bindDraftDetailEvents(state.activeDraft);

        const newInput = document.getElementById("draft-comment-input");
        if (newInput && savedText) {
          newInput.value = savedText;
          state.draftCommentCache[selectedId] = savedText;
        }
        if (newInput && hadFocus) {
          newInput.focus();
          if (selStart !== null && selEnd !== null) {
            newInput.setSelectionRange(selStart, selEnd);
          }
        }
      } catch (err) {
        console.error(err);
      }
      return;
    }

    // 2b. If the selected draft itself is currently running -> update progress text/bar in-place (zero DOM teardown!)
    if (isBusy) {
      const banner = document.getElementById("draft-progress-banner");
      if (banner) {
        const titleEl = document.getElementById("draft-progress-title");
        const stepEl = document.getElementById("draft-progress-step");
        const fillEl = document.getElementById("draft-progress-fill");
        const pct = selectedJob.gen_progress || 10;
        if (titleEl) titleEl.textContent = `AI 正在后台处理中（${pct}%）`;
        if (stepEl) stepEl.textContent = selectedJob.gen_step || "正在汇总 OKR 并起草计划…";
        if (fillEl) fillEl.style.width = `${pct}%`;
      }
    }
  }

  async function pollExtractionJobs(isInitial = false) {
    try {
      const [okrRes, draftRes, reschedRes, revRes] = await Promise.all([
        request("/api/goals/extraction-jobs"),
        request("/api/drafts/jobs"),
        request("/api/reschedule/jobs"),
        request("/api/reviews/jobs").catch(() => ({ jobs: [], active_count: 0 })),
      ]);
      const okrJobs = okrRes.jobs || [];
      const draftJobs = draftRes.jobs || [];
      const reschedJobs = reschedRes.jobs || [];
      const reviewJobs = revRes.jobs || [];
      const totalActive =
        Number(okrRes.active_count || 0) +
        Number(draftRes.active_count || 0) +
        Number(reschedRes.active_count || 0) +
        Number(revRes.active_count || 0);
      state.extractionJobs = okrJobs;
      state.draftJobs = draftJobs;
      state.rescheduleJobs = reschedJobs;
      state.reviewJobs = reviewJobs;
      syncTopbarJobsIndicator(okrJobs, draftJobs, reschedJobs, reviewJobs, totalActive);

      const changedOkrIds = new Set();
      for (const j of okrJobs) {
        const prev = state.prevJobStatusMap[j.id];
        if (!isInitial && prev && prev !== j.extraction_status) {
          changedOkrIds.add(j.id);
          if (j.extraction_status === "done") {
            toast(`OKR《${j.title}》AI 提炼完成（${(j.key_results || []).length} 条 KR），已更新数据！`, "success");
          } else if (j.extraction_status === "failed") {
            toast(`OKR《${j.title}》后台提炼失败：${j.extraction_error || j.extraction_step}`, "error");
          }
        }
        state.prevJobStatusMap[j.id] = j.extraction_status;
      }

      const changedDraftIds = new Set();
      for (const d of draftJobs) {
        const prev = state.prevDraftStatusMap[d.id];
        if (!isInitial && prev && prev !== d.gen_status) {
          changedDraftIds.add(d.id);
          if (d.gen_status === "done") {
            toast(`计划草案《${d.title}》已就绪（v${d.current_version}），请审阅！`, "success");
          } else if (d.gen_status === "failed") {
            toast(`计划草案《${d.title}》处理失败：${d.gen_error || d.gen_step}`, "error");
          }
        }
        state.prevDraftStatusMap[d.id] = d.gen_status;
      }

      const changedReschedIds = new Set();
      for (const r of reschedJobs) {
        const prev = state.prevRescheduleStatusMap[r.id];
        if (!isInitial && prev && prev !== r.status) {
          changedReschedIds.add(r.id);
          const snippet = r.situation.length > 20 ? `${r.situation.slice(0, 20)}…` : r.situation;
          if (r.status === "done") {
            toast(`重排方案（${formatLocalHHMM(r.created_at)} · ${snippet}）已生成，可在右上角「AI 队列」查看采纳！`, "success");
          } else if (r.status === "failed") {
            toast(`重排方案生成失败（${snippet}）：${r.error || r.step}`, "error");
          }
        }
        state.prevRescheduleStatusMap[r.id] = r.status;
      }

      const changedReviewIds = new Set();
      let latestDoneReviewId = null;
      for (const rv of reviewJobs) {
        const prev = state.prevReviewJobStatusMap[rv.id];
        if (!isInitial && prev && prev !== rv.status) {
          changedReviewIds.add(rv.id);
          if (rv.status === "done") {
            latestDoneReviewId = rv.review_id || null;
            const wbCnt = Number(rv.writeback_count || 0);
            toast(
              wbCnt > 0
                ? `复盘《${rv.title}》已生成，并自动回写 ${wbCnt} 条 OKR/KR 进度！`
                : `复盘《${rv.title}》已生成，可在右上角「AI 队列」或复盘页查看！`,
              "success"
            );
          } else if (rv.status === "failed") {
            toast(`复盘《${rv.title}》生成失败：${rv.error || rv.step}`, "error");
          }
        }
        state.prevReviewJobStatusMap[rv.id] = rv.status;
      }

      if (totalActive > 0) {
        startExtractionPolling();
      } else if (state.extractionPollTimer) {
        clearInterval(state.extractionPollTimer);
        state.extractionPollTimer = null;
      }

      if (!isInitial && (totalActive > 0 || changedOkrIds.size > 0 || changedDraftIds.size > 0 || changedReschedIds.size > 0 || changedReviewIds.size > 0)) {
        const modalClosed = document.getElementById("modal-overlay").classList.contains("hidden");
        if (state.view === "goals" && modalClosed && !isUserTypingInView() && (okrRes.active_count > 0 || changedOkrIds.size > 0)) {
          await renderGoalsView();
        }
        if (state.view === "drafts" && (draftRes.active_count > 0 || changedDraftIds.size > 0)) {
          await patchDraftsViewFromPoll(draftJobs, changedDraftIds);
        }
        if (state.view === "reviews" && modalClosed && changedReviewIds.size > 0) {
          if (latestDoneReviewId) state.activeReviewId = latestDoneReviewId;
          await renderReviewsView();
        }
        renderLatestAiJobBanner(state.view);
        if (state.jobsModalOpen) {
          renderExtractionJobsModalContent();
        }
      }
    } catch (err) {
      console.error(err);
    }
  }

  async function retryRescheduleJob(job) {
    if (!job) return;
    try {
      const res = await request("/api/reschedule/propose-async", {
        method: "POST",
        body: JSON.stringify({
          situation: job.situation || "",
          target_date: job.target_date || state.selectedDate,
          new_start_time: job.new_start_time || undefined,
          work_end_time: job.work_end_time || undefined,
        }),
      });
      if (res.job) {
        state.prevRescheduleStatusMap[res.job.id] = res.job.status || "pending";
        state.rescheduleJobs = [res.job, ...(state.rescheduleJobs || []).filter((x) => x.id !== res.job.id)];
      }
      toast("已重新提交后台排程计算", "success");
      renderLatestAiJobBanner("today");
      await pollExtractionJobs(true);
      startExtractionPolling();
      if (state.jobsModalOpen) renderExtractionJobsModalContent();
    } catch (err) {
      toast(err.message, "error");
    }
  }

  async function retryReviewJob(job) {
    if (!job) return;
    try {
      const res = await request("/api/reviews/generate-async", {
        method: "POST",
        body: JSON.stringify({
          level: job.level || "week",
          period_key: job.period_key || null,
        }),
      });
      if (res.job) {
        state.prevReviewJobStatusMap[res.job.id] = res.job.status || "pending";
        state.reviewJobs = [res.job, ...(state.reviewJobs || []).filter((x) => x.id !== res.job.id)];
      }
      toast("已重新提交后台复盘生成", "success");
      renderLatestAiJobBanner("reviews");
      await pollExtractionJobs(true);
      startExtractionPolling();
      if (state.jobsModalOpen) renderExtractionJobsModalContent();
    } catch (err) {
      toast(err.message, "error");
    }
  }

  async function retryDraftJob(job) {
    if (!job || !job.id) return;
    try {
      await request(`/api/drafts/${job.id}/retry`, { method: "POST" });
      state.prevDraftStatusMap[job.id] = "pending";
      toast("已重新启动后台草案生成", "success");
      await pollExtractionJobs(true);
      startExtractionPolling();
      renderLatestAiJobBanner("drafts");
      if (state.view === "drafts" && state.selectedDraftId === job.id) {
        await renderDraftsView();
      }
      if (state.jobsModalOpen) renderExtractionJobsModalContent();
    } catch (err) {
      toast(err.message, "error");
    }
  }

  function renderLatestAiJobBanner(viewName) {
    const slotMap = {
      today: "today-latest-job-slot",
      reviews: "reviews-latest-job-slot",
      drafts: "drafts-latest-job-slot",
      goals: "goals-latest-job-slot",
    };
    const slotId = slotMap[viewName];
    if (!slotId) return;
    const slot = document.getElementById(slotId);
    if (!slot) return;

    const isBusySt = (s) => s === "pending" || s === "running";
    const dismissed = state.dismissedLatestJobs || {};

    let tabId = "review";
    const items = [];

    if (viewName === "today") {
      const dayJobs = (state.rescheduleJobs || []).filter((j) => j.target_date === state.selectedDate);
      tabId = "reschedule";
      for (const cand of dayJobs) {
        if (cand.status === "applied") continue;
        const dismissKey = `today_${cand.id}_${cand.status}`;
        if (!isBusySt(cand.status) && dismissed[dismissKey]) continue;
        const status = cand.status;
        const progress = cand.progress || 10;
        items.push({
          status,
          progress,
          step: cand.step || "正在计算日程安排…",
          error: cand.error || "",
          title: cand.situation || "AI 日程方案",
          model: cand.model_used || "",
          badgeText: isBusySt(status) ? `计算中 ${progress}%` : status === "failed" ? "执行失败" : "待查看采纳",
          dismissKey,
          primaryLabel: status === "done" && cand.proposal ? (cand.proposal.mode === "create" ? "预览并写入日程" : "查看与采纳") : "",
          onPrimary: status === "done" && cand.proposal ? () => showRescheduleProposalModal(cand.proposal, cand) : null,
          discardLabel: status === "done" && cand.proposal ? "废弃方案" : "",
          onDiscard: status === "done" && cand.proposal ? () => discardRescheduleWithReason(cand.proposal, cand) : null,
          onRetry: status === "failed" ? () => retryRescheduleJob(cand) : null,
        });
      }
    } else if (viewName === "reviews") {
      const jobs = state.reviewJobs || [];
      tabId = "review";
      for (const cand of jobs) {
        if (!isBusySt(cand.status) && cand.status !== "failed") continue;
        const dismissKey = `rev_${cand.id}_${cand.status}`;
        if (!isBusySt(cand.status) && dismissed[dismissKey]) continue;
        const status = cand.status;
        const progress = cand.progress || 10;
        items.push({
          status,
          progress,
          step: cand.step || "正在生成周期复盘…",
          error: cand.error || "",
          title: cand.title || `${cand.period_key || ""} 复盘`,
          model: cand.model_used || "",
          badgeText: isBusySt(status) ? `生成中 ${progress}%` : "执行失败",
          dismissKey,
          primaryLabel: "",
          onPrimary: null,
          onRetry: status === "failed" ? () => retryReviewJob(cand) : null,
        });
      }
    } else if (viewName === "drafts") {
      const jobs = state.draftJobs || [];
      tabId = "draft";
      for (const cand of jobs) {
        if (!isBusySt(cand.gen_status) && cand.gen_status !== "failed") continue;
        const alreadyInDetail = state.selectedDraftId === cand.id && Boolean(document.getElementById("draft-progress-banner"));
        const dismissKey = `draft_${cand.id}_${cand.gen_status}`;
        if (alreadyInDetail || (!isBusySt(cand.gen_status) && dismissed[dismissKey])) continue;
        const status = cand.gen_status;
        const progress = cand.gen_progress || 10;
        items.push({
          status,
          progress,
          step: cand.gen_step || "正在起草计划草案…",
          error: cand.gen_error || "",
          title: cand.title || "计划草案",
          model: "",
          badgeText: isBusySt(status) ? `生成中 ${progress}%` : "执行失败",
          dismissKey,
          primaryLabel: "切换到此草案",
          onPrimary: () => {
            state.selectedDraftId = cand.id;
            state.selectedDraftVersion = null;
            renderDraftsView();
          },
          onRetry: status === "failed" ? () => retryDraftJob(cand) : null,
        });
      }
    } else if (viewName === "goals") {
      const jobs = state.extractionJobs || [];
      tabId = "okr";
      for (const cand of jobs) {
        const isUnfinished = isBusySt(cand.extraction_status) || cand.extraction_status === "failed" || (cand.extraction_status === "done" && cand.is_draft);
        if (!isUnfinished) continue;
        const dismissKey = `okr_${cand.id}_${cand.extraction_status}`;
        if (!isBusySt(cand.extraction_status) && dismissed[dismissKey]) continue;
        const status = cand.extraction_status;
        const progress = cand.extraction_progress || 10;
        items.push({
          status,
          progress,
          step: cand.extraction_step || "正在提炼 OKR 指标…",
          error: cand.extraction_error || "",
          title: cand.title || "OKR 提炼",
          model: cand.extraction_model || "",
          badgeText: isBusySt(status) ? `提炼中 ${progress}%` : status === "failed" ? "执行失败" : "待审阅发布",
          dismissKey,
          primaryLabel: status === "done" ? "审阅与发布" : "",
          onPrimary: status === "done" ? () => openGoalModal(cand) : null,
          onRetry: status === "failed" ? () => triggerRetryExtraction(cand) : null,
        });
      }
    }

    if (!items.length) {
      slot.innerHTML = "";
      return;
    }

    slot.innerHTML = items
      .map((item, idx) => {
        const isBusy = isBusySt(item.status);
        const isFail = item.status === "failed";
        const isDone = item.status === "done";
        const toneClass = isFail ? "is-failed" : isDone ? "is-done" : "";
        const badgeClass = isFail ? "badge-P0" : isDone ? "badge-approved" : "badge-draft";
        return `
          <div class="latest-job-banner ${toneClass}" data-job-card-idx="${idx}">
            ${
              idx === 0
                ? `<div class="latest-job-hint-bar">
                    <span>当前模块未完成任务（${items.length} 项），历史生成结果请点击右上角 <button type="button" class="latest-job-hint-link" data-open-queue="${tabId}">AI 队列</button> 查看</span>
                    ${!isBusy ? `<button type="button" class="latest-job-dismiss" data-dismiss-key="${escapeHtml(item.dismissKey)}" title="收起卡片" aria-label="收起">✕</button>` : ""}
                  </div>`
                : !isBusy
                ? `<div class="latest-job-hint-bar">
                    <span>未完成任务 #${idx + 1}</span>
                    <button type="button" class="latest-job-dismiss" data-dismiss-key="${escapeHtml(item.dismissKey)}" title="收起卡片" aria-label="收起">✕</button>
                  </div>`
                : ""
            }
            <div class="latest-job-head">
              <div class="latest-job-title-row">
                ${isBusy ? `<span class="mini-spinner"></span>` : ""}
                <span class="badge ${badgeClass}">${escapeHtml(item.badgeText)}</span>
                <span class="latest-job-title">${escapeHtml(item.title)}</span>
                ${item.model ? `<span style="font-size:11px;color:var(--text-faint)">${escapeHtml(item.model)}</span>` : ""}
              </div>
            </div>
            <div style="font-size:12px;color:var(--text-muted);margin-top:5px">${escapeHtml(item.step)}</div>
            <div class="progress-track" style="margin-top:7px">
              <div class="progress-fill" style="width:${item.progress}%;${isFail ? "background:var(--danger)" : isDone ? "background:#30d158" : ""}"></div>
            </div>
            ${item.error ? `<div class="toast-error-msg" style="margin-top:8px;margin-bottom:6px">${escapeHtml(item.error)}</div>` : ""}
            ${
              item.error || item.primaryLabel || item.onRetry || item.onDiscard
                ? `
              <div class="form-row" style="justify-content:flex-end;margin-top:8px">
                ${item.error ? `<button type="button" class="btn btn-sm latest-copy-err" data-card-idx="${idx}">复制报错</button>` : ""}
                ${item.onDiscard ? `<button type="button" class="btn btn-danger btn-sm latest-discard-btn" data-card-idx="${idx}">${escapeHtml(item.discardLabel || "废弃")}</button>` : ""}
                ${item.onRetry ? `<button type="button" class="btn btn-primary btn-sm latest-retry-btn" data-card-idx="${idx}">↻ 重试任务</button>` : ""}
                ${item.primaryLabel && item.onPrimary ? `<button type="button" class="btn ${item.onRetry ? "" : "btn-primary"} btn-sm latest-primary-btn" data-card-idx="${idx}">${escapeHtml(item.primaryLabel)}</button>` : ""}
              </div>`
                : ""
            }
          </div>`;
      })
      .join("");

    slot.querySelectorAll("[data-open-queue]").forEach((qBtn) => {
      qBtn.onclick = () => openExtractionJobsModal(qBtn.dataset.openQueue);
    });

    slot.querySelectorAll("[data-dismiss-key]").forEach((disBtn) => {
      disBtn.onclick = () => {
        state.dismissedLatestJobs[disBtn.dataset.dismissKey] = true;
        renderLatestAiJobBanner(viewName);
      };
    });

    slot.querySelectorAll(".latest-copy-err").forEach((cpBtn) => {
      const it = items[Number(cpBtn.dataset.cardIdx)];
      if (!it) return;
      cpBtn.onclick = async () => {
        await copyText(it.error);
        cpBtn.textContent = "已复制 ✓";
        setTimeout(() => { cpBtn.textContent = "复制报错"; }, 1600);
      };
    });

    slot.querySelectorAll(".latest-retry-btn").forEach((rBtn) => {
      const it = items[Number(rBtn.dataset.cardIdx)];
      if (!it || !it.onRetry) return;
      rBtn.onclick = async () => {
        rBtn.disabled = true;
        rBtn.textContent = "重试中…";
        await it.onRetry();
      };
    });

    slot.querySelectorAll(".latest-primary-btn").forEach((pBtn) => {
      const it = items[Number(pBtn.dataset.cardIdx)];
      if (!it || !it.onPrimary) return;
      pBtn.onclick = it.onPrimary;
    });

    slot.querySelectorAll(".latest-discard-btn").forEach((dBtn) => {
      const it = items[Number(dBtn.dataset.cardIdx)];
      if (!it || !it.onDiscard) return;
      dBtn.onclick = it.onDiscard;
    });
  }

  function startExtractionPolling() {
    if (state.extractionPollTimer) return;
    state.extractionPollTimer = setInterval(() => {
      pollExtractionJobs(false);
    }, 2200);
  }

  function renderExtractionJobsModalContent() {
    const okrJobs = state.extractionJobs || [];
    const draftJobs = state.draftJobs || [];
    const reschedJobs = state.rescheduleJobs || [];
    const reviewJobs = state.reviewJobs || [];

    const isActiveStatus = (s) => s === "pending" || s === "running";
    const statusBadge = (s, doneLabel = "待审阅") => {
      if (isActiveStatus(s)) return `<span class="badge badge-draft">生成中</span>`;
      if (s === "applied") return `<span class="badge badge-done">已采纳</span>`;
      if (s === "done") return `<span class="badge badge-approved">${doneLabel}</span>`;
      if (s === "failed") return `<span class="badge badge-P0">失败</span>`;
      return `<span class="badge badge-P2">草稿</span>`;
    };

    const tabs = [
      {
        id: "review",
        label: "周期复盘",
        count: reviewJobs.length,
        active: reviewJobs.filter((j) => isActiveStatus(j.status)).length,
      },
      {
        id: "draft",
        label: "计划草案",
        count: draftJobs.length,
        active: draftJobs.filter((j) => isActiveStatus(j.gen_status)).length,
      },
      {
        id: "reschedule",
        label: "动态重排",
        count: reschedJobs.length,
        active: reschedJobs.filter((j) => isActiveStatus(j.status)).length,
      },
      {
        id: "okr",
        label: "OKR 提炼",
        count: okrJobs.length,
        active: okrJobs.filter((j) => isActiveStatus(j.extraction_status)).length,
      },
    ];

    if (!state.jobsModalTab || !tabs.some((t) => t.id === state.jobsModalTab)) {
      const runningTab = tabs.find((t) => t.active > 0);
      const nonEmptyTab = tabs.find((t) => t.count > 0);
      state.jobsModalTab = (runningTab || nonEmptyTab || tabs[0]).id;
    }

    const activeTab = state.jobsModalTab;
    let listHtml = "";

    if (activeTab === "review") {
      listHtml = reviewJobs.length
        ? reviewJobs
            .map(
              (rv) => `
          <div class="okr-card ${rv.status === "done" ? "is-draft" : ""}" style="padding:12px 14px;margin-bottom:8px">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap">
              <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
                ${statusBadge(rv.status, "已完成")}
                <strong style="font-size:13.5px;color:var(--text-strong)">${escapeHtml(rv.title || `${rv.period_key} 复盘`)}</strong>
                ${rv.writeback_count > 0 ? `<span class="badge badge-done">回写 ${rv.writeback_count} 项 OKR</span>` : ""}
              </div>
              <span style="font-size:11.5px;color:var(--text-faint)">${LEVEL_CN[rv.level] || rv.level} · ${escapeHtml(formatLocalHHMM(rv.created_at))} 触发</span>
            </div>
            <div class="extract-progress-bar">
              ${isActiveStatus(rv.status) ? `<span class="mini-spinner"></span>` : ""}
              <span>${escapeHtml(rv.step || "等待生成")}</span>
              ${rv.model_used ? `<span style="margin-left:auto;font-size:11px">模型：${escapeHtml(rv.model_used)}</span>` : ""}
            </div>
            <div class="progress-track" style="margin-top:6px">
              <div class="progress-fill" style="width:${rv.progress || 0}%;${rv.status === "failed" ? "background:var(--danger)" : ""}"></div>
            </div>
            ${rv.error ? `<div class="toast-error-msg" style="margin-top:8px;margin-bottom:6px">${escapeHtml(rv.error)}</div>` : ""}
            ${rv.notion_warning ? `<div style="font-size:11.5px;color:var(--pill-amber-text);margin-top:6px">Notion 同步提示：${escapeHtml(rv.notion_warning)}</div>` : ""}
            <div class="form-row" style="justify-content:flex-end;margin-top:8px">
              ${rv.error ? `<button class="btn btn-sm job-copy-err" data-err="${escapeHtml(rv.error)}">复制报错</button>` : ""}
              ${rv.status === "failed" ? `<button class="btn btn-sm job-retry-rev-btn" data-rev-lvl="${escapeHtml(rv.level)}" data-rev-period="${escapeHtml(rv.period_key || "")}">重试生成</button>` : ""}
              ${!isActiveStatus(rv.status) ? `<button class="btn btn-ghost btn-sm job-del-rev-btn" data-rvjid="${rv.id}">移除记录</button>` : ""}
              ${rv.status === "done" && rv.review_id ? `<button class="btn btn-primary btn-sm job-open-rev-btn" data-revid="${rv.review_id}">查看复盘</button>` : ""}
            </div>
          </div>`
            )
            .join("")
        : `<div class="empty-state">暂无周期复盘生成任务</div>`;
    } else if (activeTab === "draft") {
      listHtml = draftJobs.length
        ? draftJobs
            .map(
              (d) => `
          <div class="okr-card ${d.status === "draft" ? "is-draft" : ""}" style="padding:12px 14px;margin-bottom:8px">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap">
              <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
                ${statusBadge(d.gen_status)}
                <strong style="font-size:13.5px;color:var(--text-strong)">${escapeHtml(d.title)}</strong>
              </div>
              <span style="font-size:11.5px;color:var(--text-faint)">${LEVEL_CN[d.level]} · ${escapeHtml(d.period_key)}</span>
            </div>
            <div class="extract-progress-bar">
              ${isActiveStatus(d.gen_status) ? `<span class="mini-spinner"></span>` : ""}
              <span>${escapeHtml(d.gen_step || (d.current_version ? `已生成 v${d.current_version}` : "等待处理"))}</span>
            </div>
            <div class="progress-track" style="margin-top:6px">
              <div class="progress-fill" style="width:${d.gen_progress || 0}%;${d.gen_status === "failed" ? "background:var(--danger)" : ""}"></div>
            </div>
            ${d.gen_error ? `<div class="toast-error-msg" style="margin-top:8px;margin-bottom:6px">${escapeHtml(d.gen_error)}</div>` : ""}
            <div class="form-row" style="justify-content:flex-end;margin-top:8px">
              ${d.gen_error ? `<button class="btn btn-sm job-copy-err" data-err="${escapeHtml(d.gen_error)}">复制报错</button>` : ""}
              ${d.gen_status === "failed" ? `<button class="btn btn-sm job-retry-draft-btn" data-did="${d.id}">↻ 重试生成</button>` : ""}
              <button class="btn btn-primary btn-sm job-open-draft-btn" data-did="${d.id}">前往审阅</button>
            </div>
          </div>`
            )
            .join("")
        : `<div class="empty-state">暂无计划草案生成任务</div>`;
    } else if (activeTab === "reschedule") {
      listHtml = reschedJobs.length
        ? reschedJobs
            .map(
              (r) => `
          <div class="okr-card ${r.status === "done" ? "is-draft" : ""}" style="padding:12px 14px;margin-bottom:8px">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap">
              <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
                ${statusBadge(r.status, "待采纳")}
                <strong style="font-size:13.5px;color:var(--text-strong)">${escapeHtml(r.situation)}</strong>
              </div>
              <span style="font-size:11.5px;color:var(--text-faint)">${escapeHtml(r.target_date)} · ${escapeHtml(formatLocalHHMM(r.created_at))} 触发</span>
            </div>
            <div class="extract-progress-bar">
              ${isActiveStatus(r.status) ? `<span class="mini-spinner"></span>` : ""}
              <span>${escapeHtml(r.step || "等待计算")}</span>
              ${r.model_used ? `<span style="margin-left:auto;font-size:11px">模型：${escapeHtml(r.model_used)}</span>` : ""}
            </div>
            <div class="progress-track" style="margin-top:6px">
              <div class="progress-fill" style="width:${r.progress || 0}%;${r.status === "failed" ? "background:var(--danger)" : ""}"></div>
            </div>
            ${r.error ? `<div class="toast-error-msg" style="margin-top:8px;margin-bottom:6px">${escapeHtml(r.error)}</div>` : ""}
            <div class="form-row" style="justify-content:flex-end;margin-top:8px">
              ${r.error ? `<button class="btn btn-sm job-copy-err" data-err="${escapeHtml(r.error)}">复制报错</button>` : ""}
              ${r.status === "failed" ? `<button class="btn btn-sm job-retry-rsc-btn" data-rid="${r.id}">↻ 重试排程</button>` : ""}
              ${!isActiveStatus(r.status) ? `<button class="btn btn-ghost btn-sm job-del-rsc-btn" data-rid="${r.id}">移除记录</button>` : ""}
              ${(r.status === "done" || r.status === "applied") && r.proposal ? `<button class="btn btn-primary btn-sm job-open-rsc-btn" data-rid="${r.id}">${r.status === "applied" ? "查看已采纳方案" : "查看与采纳"}</button>` : ""}
            </div>
          </div>`
            )
            .join("")
        : `<div class="empty-state">暂无动态重排计算任务</div>`;
    } else {
      listHtml = okrJobs.length
        ? okrJobs
            .map(
              (j) => `
          <div class="okr-card ${j.is_draft ? "is-draft" : ""}" style="padding:12px 14px;margin-bottom:8px">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap">
              <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
                ${statusBadge(j.extraction_status)}
                ${j.is_draft ? `<span class="badge badge-P1">草稿</span>` : `<span class="badge badge-done">已发布</span>`}
                <strong style="font-size:13.5px;color:var(--text-strong)">${escapeHtml(j.title)}</strong>
              </div>
              <span style="font-size:11.5px;color:var(--text-faint)">${LEVEL_CN[j.level]} · ${escapeHtml(j.period_key)}</span>
            </div>
            <div class="extract-progress-bar">
              ${isActiveStatus(j.extraction_status) ? `<span class="mini-spinner"></span>` : ""}
              <span>${escapeHtml(j.extraction_step || "等待处理")}</span>
              ${j.extraction_model ? `<span style="margin-left:auto;font-size:11px">模型：${escapeHtml(j.extraction_model)}</span>` : ""}
            </div>
            <div class="progress-track" style="margin-top:6px">
              <div class="progress-fill" style="width:${j.extraction_progress || 0}%;${j.extraction_status === "failed" ? "background:var(--danger)" : ""}"></div>
            </div>
            ${j.extraction_error ? `<div class="toast-error-msg" style="margin-top:8px;margin-bottom:6px">${escapeHtml(j.extraction_error)}</div>` : ""}
            <div class="form-row" style="justify-content:flex-end;margin-top:8px">
              ${j.extraction_error ? `<button class="btn btn-sm job-copy-err" data-err="${escapeHtml(j.extraction_error)}">复制报错</button>` : ""}
              ${j.extraction_status === "failed" || j.extraction_status === "done" ? `<button class="btn btn-sm job-retry-btn" data-gid="${j.id}">重新提炼</button>` : ""}
              ${!isActiveStatus(j.extraction_status) ? `<button class="btn btn-primary btn-sm job-review-btn" data-gid="${j.id}">审阅与调整</button>` : ""}
            </div>
          </div>`
            )
            .join("")
        : `<div class="empty-state">暂无 OKR 指标提炼任务</div>`;
    }

    openModal(`
      <div class="card-header">
        <h2 class="card-title">AI 异步生成中心</h2>
        <div class="form-row">
          <button class="btn btn-sm" id="btn-refresh-jobs">刷新</button>
          ${CLOSE_ICON_BTN}
        </div>
      </div>
      <div class="jobs-tab-bar" id="jobs-tab-bar" role="tablist">
        ${tabs
          .map(
            (t) => `
          <button type="button" class="jobs-tab-btn ${t.id === activeTab ? "active" : ""}" data-jobs-tab="${t.id}" role="tab">
            ${t.active > 0 ? `<span class="jobs-tab-dot" title="有进行中的任务"></span>` : ""}
            <span>${t.label}</span>
            <span class="jobs-tab-count">${t.count}</span>
          </button>`
          )
          .join("")}
      </div>
      <div class="jobs-list-scroll">${listHtml}</div>
    `, { wide: true });

    state.jobsModalOpen = true;
    document.getElementById("m-close").onclick = closeModal;
    document.getElementById("btn-refresh-jobs").onclick = async () => {
      await pollExtractionJobs(true);
      renderExtractionJobsModalContent();
    };
    document.querySelectorAll("#jobs-tab-bar [data-jobs-tab]").forEach((btn) => {
      btn.onclick = () => {
        state.jobsModalTab = btn.dataset.jobsTab;
        renderExtractionJobsModalContent();
      };
    });
    document.querySelectorAll(".job-open-rev-btn").forEach((btn) => {
      btn.onclick = () => {
        state.activeReviewId = btn.dataset.revid;
        closeModal();
        switchView("reviews");
      };
    });
    document.querySelectorAll(".job-del-rev-btn").forEach((btn) => {
      btn.onclick = async () => {
        try {
          await request(`/api/reviews/jobs/${btn.dataset.rvjid}`, { method: "DELETE" });
          await pollExtractionJobs(true);
          renderExtractionJobsModalContent();
        } catch (err) { toast(err.message, "error"); }
      };
    });
    document.querySelectorAll(".job-retry-rev-btn").forEach((btn) => {
      btn.onclick = async () => {
        await retryReviewJob({ level: btn.dataset.revLvl, period_key: btn.dataset.revPeriod || null });
      };
    });
    document.querySelectorAll(".job-retry-draft-btn").forEach((btn) => {
      btn.onclick = async () => {
        const job = (state.draftJobs || []).find((x) => x.id === btn.dataset.did);
        if (job) await retryDraftJob(job);
      };
    });
    document.querySelectorAll(".job-retry-rsc-btn").forEach((btn) => {
      btn.onclick = async () => {
        const job = (state.rescheduleJobs || []).find((x) => x.id === btn.dataset.rid);
        if (job) await retryRescheduleJob(job);
      };
    });
    document.querySelectorAll(".job-del-rsc-btn").forEach((btn) => {
      btn.onclick = async () => {
        const job = (state.rescheduleJobs || []).find((x) => x.id === btn.dataset.rid);
        if (job && job.status === "done" && job.proposal) {
          const ok = await discardRescheduleWithReason(job.proposal, job);
          if (ok && state.jobsModalOpen) renderExtractionJobsModalContent();
          return;
        }
        try {
          await request(`/api/reschedule/jobs/${btn.dataset.rid}`, { method: "DELETE" });
          await pollExtractionJobs(true);
          renderExtractionJobsModalContent();
        } catch (err) { toast(err.message, "error"); }
      };
    });
    document.querySelectorAll(".job-open-rsc-btn").forEach((btn) => {
      btn.onclick = () => {
        const job = state.rescheduleJobs.find((x) => x.id === btn.dataset.rid);
        if (!job || !job.proposal) return;
        state.jobsModalOpen = false;
        showRescheduleProposalModal(job.proposal, job);
      };
    });
    document.querySelectorAll(".job-copy-err").forEach((btn) => {
      btn.onclick = async () => {
        await copyText(btn.dataset.err || "");
        btn.textContent = "已复制 ✓";
        setTimeout(() => { btn.textContent = "复制报错"; }, 1600);
      };
    });
    document.querySelectorAll(".job-retry-btn").forEach((btn) => {
      btn.onclick = async () => {
        const job = state.extractionJobs.find((x) => x.id === btn.dataset.gid);
        if (!job) return;
        await triggerRetryExtraction(job);
        renderExtractionJobsModalContent();
      };
    });
    document.querySelectorAll(".job-review-btn").forEach((btn) => {
      btn.onclick = () => {
        const job = state.extractionJobs.find((x) => x.id === btn.dataset.gid);
        if (!job) return;
        state.jobsModalOpen = false;
        openGoalModal(job);
      };
    });
    document.querySelectorAll(".job-open-draft-btn").forEach((btn) => {
      btn.onclick = () => {
        state.selectedDraftId = btn.dataset.did;
        state.selectedDraftVersion = null;
        closeModal();
        switchView("drafts");
      };
    });
  }

  async function openExtractionJobsModal(preferredTab = null) {
    if (preferredTab) state.jobsModalTab = preferredTab;
    else state.jobsModalTab = null;
    await pollExtractionJobs(true);
    renderExtractionJobsModalContent();
  }

  async function triggerRetryExtraction(goal) {
    try {
      await request("/api/goals/extract-krs-async", {
        method: "POST",
        body: JSON.stringify({
          goal_id: goal.id,
          raw_text: goal.description || goal.title,
          objective_title: goal.title,
          level: goal.level,
          period_key: goal.period_key,
        }),
      });
      state.prevJobStatusMap[goal.id] = "pending";
      toast("已重新提交后台 AI 提炼，请稍候查看进度", "success");
      await pollExtractionJobs(true);
      startExtractionPolling();
      if (state.view === "goals" && !state.jobsModalOpen) await renderGoalsView();
    } catch (err) {
      toast(err.message, "error");
    }
  }

  // ---------- Navigation ----------
  const VIEW_NAV_ORDER = ["today", "weekly_planner", "life_state", "drafts", "goals", "dashboard", "reviews", "growth", "trash", "guide", "feedback", "settings"];
  let _activeViewPushCleanup = null;

  function _clearActiveViewPush() {
    if (typeof _activeViewPushCleanup === "function") {
      try { _activeViewPushCleanup(); } catch {}
      _activeViewPushCleanup = null;
    }
  }

  async function switchView(viewName) {
    if (viewName === "profile") {
      state.settingsTab = "profile";
      viewName = "settings";
    }
    const prevView = state.view;
    const navSeq = ++state._navSeq;
    if (_navAbortController) {
      try { _navAbortController.abort(); } catch {}
    }
    const ac = new AbortController();
    _navAbortController = ac;
    const navCtx = { navSeq, signal: ac.signal };

    const container = document.getElementById("view-container");
    const reducedMotion = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const hasRenderablePrev = Boolean(
      container &&
      prevView &&
      prevView !== viewName &&
      container.children.length > 0 &&
      !container.querySelector(":scope > .glass-panel > .empty-state")
    );
    const shouldVerticalPush = Boolean(hasRenderablePrev && !reducedMotion);

    // Interrupt any in-flight vertical push cleanly before capturing fresh snapshot
    _clearActiveViewPush();

    let pushOverlay = null;
    let pushGhost = null;
    let pushUp = true;
    const mainArea = container ? (container.closest(".main-area") || document.body) : null;

    if (shouldVerticalPush) {
      const prevIdx = VIEW_NAV_ORDER.indexOf(prevView);
      const nextIdx = VIEW_NAV_ORDER.indexOf(viewName);
      pushUp = nextIdx === -1 || prevIdx === -1 ? true : nextIdx >= prevIdx;

      const rect = container.getBoundingClientRect();
      const cs = window.getComputedStyle(container);
      const origScroll = container.querySelector("[data-agent-chat-scroll]");
      const savedInnerScroll = origScroll ? origScroll.scrollTop : 0;

      pushOverlay = document.createElement("div");
      pushOverlay.className = "clotho-push-overlay is-vertical";
      pushGhost = document.createElement("div");
      pushGhost.className = "clotho-push-outgoing";
      pushGhost.style.top = `${rect.top}px`;
      pushGhost.style.left = `${rect.left}px`;
      pushGhost.style.width = `${rect.width}px`;
      pushGhost.style.height = `${rect.height}px`;
      pushGhost.style.paddingTop = cs.paddingTop;
      pushGhost.style.paddingRight = cs.paddingRight;
      pushGhost.style.paddingBottom = cs.paddingBottom;
      pushGhost.style.paddingLeft = cs.paddingLeft;
      pushGhost.innerHTML = container.innerHTML;
      pushGhost.querySelectorAll("[id]").forEach((node) => node.removeAttribute("id"));
      if (savedInnerScroll > 0) {
        const ghostScroll = pushGhost.querySelector("[data-agent-chat-scroll]");
        if (ghostScroll) ghostScroll.scrollTop = savedInnerScroll;
      }
      pushOverlay.appendChild(pushGhost);
      document.body.appendChild(pushOverlay);

      document.body.classList.add("is-push-transitioning");
      if (mainArea && mainArea.classList) mainArea.classList.add("is-push-clip");
      container.style.transition = "none";
      container.style.opacity = "0";
      container.style.pointerEvents = "none";

      let cleanupTimer = null;
      const cleanup = () => {
        if (cleanupTimer) {
          clearTimeout(cleanupTimer);
          cleanupTimer = null;
        }
        if (pushOverlay && pushOverlay.parentNode) pushOverlay.remove();
        container.style.transition = "";
        container.style.transform = "";
        container.style.opacity = "";
        container.style.pointerEvents = "";
        document.body.classList.remove("is-push-transitioning");
        if (mainArea && mainArea.classList) mainArea.classList.remove("is-push-clip");
      };
      _activeViewPushCleanup = cleanup;
      pushOverlay._setTimer = (t) => { cleanupTimer = t; };
    }

    state.view = viewName;
    if (VALID_VIEWS.has(viewName)) {
      try {
        sessionStorage.setItem("clotho_active_view", viewName);
        localStorage.setItem("clotho_active_view", viewName);
        const targetHash = `#${viewName}`;
        if (window.location.hash !== targetHash && typeof history !== "undefined" && history.replaceState) {
          history.replaceState(null, "", `${window.location.pathname}${window.location.search}${targetHash}`);
        }
      } catch {}
    }
    // Unmount visible agent drawer & edge folder bookmark chrome when switching views
    unmountAgentDrawerDom();
    unmountAgentEdgeChrome();
    if (isMobileViewport()) setMobileNavOpen(false);
    const primaryMobileTabs = new Set(["today", "life_state", "drafts", "dashboard"]);
    document.querySelectorAll(".sidebar .nav-item, #left-quick-dock [data-view], #mobile-nav .tab-item").forEach((el) => {
      if (el.dataset.mobileMore === "1") {
        el.classList.toggle("active", !primaryMobileTabs.has(viewName));
      } else {
        el.classList.toggle("active", el.dataset.view === viewName);
      }
    });
    const tbTitle = document.getElementById("topbar-title");
    if (tbTitle) tbTitle.textContent = VIEW_TITLES[viewName] || "Clotho";
    updateTopbarScrollBackdrop();

    container.classList.add("wide");
    if (!shouldVerticalPush) {
      container.innerHTML = `<div class="glass-panel"><div class="empty-state">加载中…</div></div>`;
    }

    const isAgentChatModule = state.interactionMode === "agent" && ["today", "drafts", "goals", "reviews"].includes(viewName);

    try {
      if (isAgentChatModule && state.agentFlipFace[viewName] !== "doc") {
        await renderAgentFlipWorkspace(viewName, navCtx);
      } else if (viewName === "today") {
        await renderTodayView(navCtx);
        if (isAgentChatModule) mountEdgeReturnBookmark("today");
      } else if (viewName === "weekly_planner") {
        if (window.ClothoWeeklyPlannerUI) {
          await window.ClothoWeeklyPlannerUI.renderWeeklyPlannerView(container, {
            onNavigate: switchView,
          });
        }
      } else if (viewName === "life_state") {
        if (window.ClothoLifeStateUI) {
          await window.ClothoLifeStateUI.renderLifeStateView(container, {
            date: state.selectedDate,
            onNavigate: switchView,
          });
        }
      } else if (viewName === "drafts") {
        await renderDraftsView(navCtx);
        if (isAgentChatModule) mountEdgeReturnBookmark("drafts");
      } else if (viewName === "goals") {
        await renderGoalsView(navCtx);
        if (isAgentChatModule) mountEdgeReturnBookmark("goals");
      } else if (viewName === "dashboard") {
        await renderDashboardView(navCtx);
      } else if (viewName === "reviews") {
        await renderReviewsView(navCtx);
        if (isAgentChatModule) mountEdgeReturnBookmark("reviews");
      } else if (viewName === "growth") {
        await renderGrowthView(navCtx);
      } else if (viewName === "trash") {
        await renderTrashView(navCtx);
      } else if (viewName === "guide") {
        await renderGuideView(navCtx);
      } else if (viewName === "feedback") {
        await renderFeedbackView(navCtx);
      } else if (viewName === "settings") {
        await renderSettingsView(navCtx);
      }

      if (!isNavStale(navCtx, viewName) && window.ClothoUI && typeof window.ClothoUI.applyViewBentoEffects === "function") {
        window.ClothoUI.applyViewBentoEffects(container, { stagger: true, baseDelayMs: shouldVerticalPush ? 90 : 0 });
      }

      if (shouldVerticalPush && pushOverlay && pushGhost) {
        if (isNavStale(navCtx, viewName)) {
          _clearActiveViewPush();
          return;
        }
        window.scrollTo({ top: 0, behavior: "instant" });
        const inStartY = pushUp ? "22vh" : "-22vh";
        const outEndY = pushUp ? "-22vh" : "22vh";
        const durMs = 340;
        const ease = "cubic-bezier(0.22, 1, 0.36, 1)";

        container.style.transition = "none";
        container.style.transform = `translate3d(0, ${inStartY}, 0)`;
        container.style.opacity = "0";
        pushGhost.style.transition = "none";
        pushGhost.style.transform = "translate3d(0, 0, 0)";
        pushGhost.style.opacity = "1";
        void container.offsetWidth;

        requestAnimationFrame(() => {
          if (isNavStale(navCtx, viewName)) {
            _clearActiveViewPush();
            return;
          }
          pushGhost.style.transition = `transform ${durMs}ms ${ease}, opacity ${Math.round(durMs * 0.76)}ms ease`;
          container.style.transition = `transform ${durMs}ms ${ease}, opacity ${durMs}ms ease`;
          pushGhost.style.transform = `translate3d(0, ${outEndY}, 0)`;
          pushGhost.style.opacity = "0";
          container.style.transform = "translate3d(0, 0, 0)";
          container.style.opacity = "1";
          const t = setTimeout(() => {
            if (_activeViewPushCleanup) _clearActiveViewPush();
          }, durMs + 25);
          if (pushOverlay._setTimer) pushOverlay._setTimer(t);
        });
      }
    } catch (err) {
      if (shouldVerticalPush) _clearActiveViewPush();
      if ((err && err.name === "AbortError") || isNavStale(navCtx, viewName)) return;
      container.innerHTML = `
        <div class="notion-callout yellow">
          <div class="callout-content">
            <div style="font-weight:600;margin-bottom:6px">页面加载遇到问题</div>
            <div style="margin-bottom:12px">${escapeHtml(err.message || "未知错误")}</div>
            <div class="form-row">
              <button type="button" class="btn btn-primary btn-sm" id="btn-view-err-home">返回日程主页</button>
              <button type="button" class="btn btn-sm" id="btn-view-err-retry">重试加载</button>
            </div>
          </div>
        </div>`;
      const homeBtn = document.getElementById("btn-view-err-home");
      const retryBtn = document.getElementById("btn-view-err-retry");
      if (homeBtn) homeBtn.onclick = () => switchView("today");
      if (retryBtn) retryBtn.onclick = () => switchView(viewName);
    }
  }

  // =========================================================================
  // VIEW 1: TODAY & DYNAMIC RESCHEDULE (Notion Page + Database List)
  // =========================================================================
  async function renderTodayView(navCtx = null, opts = {}) {
    if (isOnAgentChatFace("today") && !(opts && opts.forceDocFace)) {
      refreshEdgeTabsForModule("today");
      if (typeof refreshTodayFloatPanelIfOpen === "function") {
        refreshTodayFloatPanelIfOpen();
      }
      return;
    }
    const seq = navCtx ? navCtx.navSeq : state._navSeq;
    const signal = navCtx ? navCtx.signal : undefined;
    const targetDate = state.selectedDate;
    const reqOpts = signal ? { signal } : {};
    const needGoals = !state._goalsFetchedAt || Date.now() - state._goalsFetchedAt > 45000 || !state.goals.length;

    const [taskRes, goalRes, reschedRes, verRes, execRes, lifeStateRes] = await Promise.all([
      request(`/api/tasks?scheduled_date=${encodeURIComponent(targetDate)}`, reqOpts),
      needGoals ? request("/api/goals?status=active", reqOpts) : Promise.resolve(null),
      request("/api/reschedule/jobs", reqOpts),
      request(`/api/schedule/versions?date=${encodeURIComponent(targetDate)}`, reqOpts).catch(() => ({ versions: [] })),
      request(`/api/executions?date=${encodeURIComponent(targetDate)}`, reqOpts).catch(() => ({ executions: [] })),
      request(`/api/life-state/overview?date=${encodeURIComponent(targetDate)}&days=7`, reqOpts).catch(() => null),
    ]);
    if (isNavStale({ navSeq: seq }, "today") || state.selectedDate !== targetDate) return;
    if (isOnAgentChatFace("today") && !(opts && opts.forceDocFace)) return;

    state.tasks = taskRes.tasks || [];
    state.dayExecutions = Array.isArray(execRes && execRes.executions) ? execRes.executions : [];
    state.lifeStateOverview = lifeStateRes || null;
    state.scheduleVersions = Array.isArray(verRes && verRes.versions) ? verRes.versions : [];
    if (state.previewScheduleVersionDate !== targetDate) {
      state.previewScheduleVersionId = null;
      state.previewScheduleVersionDate = targetDate;
    }
    const previewVer = state.previewScheduleVersionId
      ? state.scheduleVersions.find((v) => v.id === state.previewScheduleVersionId) || null
      : null;
    const displayedTasks = previewVer ? (previewVer.tasks || []) : state.tasks;
    if (goalRes) {
      state.goals = goalRes.goals || [];
      state._goalsFetchedAt = Date.now();
    }
    state.rescheduleJobs = reschedRes.jobs || [];
    if ((reschedRes.active_count || 0) > 0) startExtractionPolling();

    const doneCount = state.tasks.filter((t) => t.status === "done" || t.status === "deferred_done").length;
    const inProgCount = state.tasks.filter((t) => t.status === "in_progress").length;
    const p0All = state.tasks.filter((t) => t.priority === "P0" && t.status !== "cancelled");
    const p0Done = p0All.filter((t) => t.status === "done" || t.status === "deferred_done").length;
    if (state.selectedDate === todayStr(0)) {
      syncStarfieldCompletion(state.tasks);
    }

    const isAgentMode = state.interactionMode === "agent";
    const effectiveSchedMode = isAgentMode
      ? (state._agentTodayExplicitMode || "timeline")
      : (state.scheduleViewMode || "list");
    const deferredCount = state.tasks.filter((t) => t.status === "deferred" || t.status === "interrupted").length;

    // Pick "Now Focus" single task for Agent Mode
    const focusTask = (() => {
      if (!state.tasks.length) return null;
      const inProg = state.tasks.find((t) => t.status === "in_progress");
      if (inProg) return inProg;
      const nowM = new Date().getHours() * 60 + new Date().getMinutes();
      const todos = state.tasks.filter((t) => t.status === "todo");
      if (!todos.length) return null;
      if (state.selectedDate === todayStr(0)) {
        const parseMin = (hhmm) => {
          const m = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm || ""));
          return m ? Number(m[1]) * 60 + Number(m[2]) : 9999;
        };
        const upcoming = todos.find((t) => parseMin(t.end_time) >= nowM);
        if (upcoming) return upcoming;
      }
      return todos[0];
    })();

    const nowHour = new Date().getHours();
    const orbGreeting = (() => {
      const g = getTimeGreeting();
      if (deferredCount >= 2) {
        return `今天有 ${deferredCount} 项任务顺延了，要不要帮你排到明天？`;
      }
      if (nowHour >= 17 && state.tasks.length > 0 && doneCount < state.tasks.length) {
        return `快到下班点了，今天还剩 ${state.tasks.length - doneCount} 项没做完，要不要帮你收个尾或挪到明天？`;
      }
      if (!state.tasks.length) {
        return `${g}，今天的时间轴还空着呢，要不要一起排一下？`;
      }
      return `${g}，今天的日程需要调一调吗？`;
    })();
    const hasProactiveNudge = deferredCount >= 2 || (nowHour >= 17 && state.tasks.length > 0 && doneCount < state.tasks.length);

    const scheduleAssistantInnerHtml = `
          ${(isAgentMode || !state.tasks.length) ? renderGoalKeywordCloudHtml("today", "day", state.todaySelectedKeywords) : ""}
          <div class="quick-chips">
            ${
              state.tasks.length
                ? `
              <button class="chip-btn resched-preset" data-text="当前进行中的任务刚刚提前结束了，请只修改该进行中任务的结束时间并标记为已完成，其他未来任务保持原时间不变" data-offset="1">当前任务提前结束</button>
              <button class="chip-btn resched-preset" data-text="现在临时插入了一项 1 小时的紧急事务，请将当前进行中任务截断为被打断，把未完成部分拆成新任务排在紧急事务之后继续推进" data-offset="1">插入紧急事务（拆续当前）</button>
              <button class="chip-btn resched-preset" data-text="未来某项日程时间需要调整，请保持当前进行中任务不变，只调整受影响的未来日程" data-offset="0">调整未来日程时间</button>
              <button class="chip-btn resched-preset" data-text="今天起晚了 1 小时，请顺延非关键任务，务必保住所有 P0 高优任务" data-offset="60">起晚 1 小时</button>
              <button class="chip-btn resched-preset" data-text="今天精力状态不佳，只保留最重要的 P0 任务，其余尽量顺延或拆轻" data-offset="0">状态不佳只保 P0</button>`
                : `
              <button class="chip-btn resched-preset" data-text="帮我结合当前活跃 OKR 规划今天的高效日程，上午专注核心 P0 任务，下午安排沟通与收尾" data-offset="0">按 OKR 生成今日日程</button>
              <button class="chip-btn resched-preset" data-text="今天精力一般，节奏放轻松些，只安排 2-3 项最重要的核心推进任务，留出充足休息缓冲" data-offset="0">轻量专注日程</button>
              <button class="chip-btn resched-preset" data-text="下午 15:00-16:30 有固定外出/会议，其余时段帮我安排核心深度工作与复盘" data-offset="0">含固定外出安排</button>`
            }
          </div>
          ${renderRichTextBoxHtml(
            "today-situation-rte",
            state.tasks.length
              ? "跟助手说说今天有什么变化，例如：上午 11 点才能开工、下午 4 点得出去一趟…"
              : "跟助手说说今天想重点忙什么，例如：上午 11 点开始写方案、下午 4 点要出门…"
          )}
          <div class="rte-submit-row">
            <button type="button" class="btn btn-primary resched-icon-submit-btn" id="btn-run-reschedule" title="${state.tasks.length ? "AI 生成重排方案" : "AI 生成今日日程"}" aria-label="${state.tasks.length ? "AI 生成重排方案" : "AI 生成今日日程"}">
              <svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M17.5 2.5L9.2 10.8"/>
                <path d="M17.5 2.5L12.2 17.5L9.2 10.8L2.5 7.8L17.5 2.5Z"/>
              </svg>
            </button>
          </div>
    `;

    const completionPct = state.tasks.length ? Math.round((doneCount / state.tasks.length) * 100) : 0;
    // Map completionPct (0..100) to crisp waterline offset (100% = empty below sphere, 0% = full)
    const waterOffsetPct = completionPct <= 0 ? 104 : completionPct >= 100 ? -4 : Math.round(92 - completionPct * 0.88);
    const waterStateCls = [
      completionPct <= 0 ? "is-water-empty" : "",
      completionPct >= 52 ? "is-water-high" : "",
      completionPct >= 100 ? "is-water-full" : "",
    ]
      .filter(Boolean)
      .join(" ");

    const focusStartStr = focusTask && focusTask.start_time ? focusTask.start_time : "全天";
    const focusEndStr =
      focusTask && focusTask.end_time
        ? focusTask.end_time
        : focusTask && focusTask.start_time
        ? window.NotionPickers.addMinutesHM(focusTask.start_time, Math.max(15, Number(focusTask.duration_minutes || 45)))
        : focusTask
        ? `${Math.max(15, Number(focusTask.duration_minutes || 45))}m`
        : "";

    const nowFocusBarHtml = focusTask
      ? `
          <div class="agent-now-focus-bar" data-focus-task-id="${escapeHtml(focusTask.id)}">
            <div class="agent-focus-time-col">
              <div class="agent-focus-t-start">${escapeHtml(focusStartStr)}</div>
              <div class="agent-focus-t-sep" aria-hidden="true">
                <svg width="10" height="14" viewBox="0 0 10 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M5 1.5 C1.6 4.8, 8.4 11.2, 5 14.5"/></svg>
              </div>
              <div class="agent-focus-t-end">${escapeHtml(focusEndStr)}</div>
            </div>
            <div class="agent-ticket-perf" aria-hidden="true">
              <span class="agent-ticket-notch-top"></span>
              <span class="agent-ticket-notch-bot"></span>
            </div>
            <div class="agent-focus-main-col">
              <div class="agent-focus-info">
                <div class="agent-now-focus-kicker">
                  <span class="agent-focus-dot ${focusTask.status === "in_progress" ? "is-live" : ""}"></span>
                  <span>${focusTask.status === "in_progress" ? "正在做的这一件" : "接下来先做这件"}</span>
                  <span class="badge badge-${String(focusTask.priority || "P1").toUpperCase()}">${escapeHtml(focusTask.priority || "P1")}</span>
                </div>
                <div class="agent-now-focus-title">${escapeHtml(splitTaskTagAndTitle(focusTask.title || "").title)}</div>
              </div>
              <div class="agent-focus-btns">
                <button type="button" class="btn btn-sm" id="agent-focus-clock-btn" title="开启专注时钟">专注时钟</button>
                ${
                  focusTask.status !== "in_progress"
                    ? `<button type="button" class="btn btn-sm" id="agent-focus-start">开始做</button>`
                    : ""
                }
                <button type="button" class="btn btn-primary btn-sm" id="agent-focus-done">做完了</button>
                <button type="button" class="btn btn-sm" id="agent-focus-stuck">卡住了</button>
              </div>
            </div>
          </div>`
      : `
          <div class="agent-now-focus-bar is-calm">
            <div class="agent-now-focus-left">
              <div class="agent-now-focus-kicker">今天的状态</div>
              <div class="agent-now-focus-title">${
                state.tasks.length
                  ? `今天的 ${doneCount} 件事都收尾啦，好好休息，或者提前把明天的排好？`
                  : isAgentMode
                  ? "今天还没排任务呢，点右下角小圆球，挑几个标签就能帮你排好"
                  : "今天还没排任务呢，在下方日程助手挑几个标签，或者点右上角新建一条吧"
              }</div>
            </div>
            ${
              state.tasks.length
                ? `<div class="agent-now-focus-actions">
                     <button type="button" class="btn btn-primary btn-sm" id="agent-focus-open-orb">排一下明天</button>
                   </div>`
                : ""
            }
          </div>`;

    const container = document.getElementById("view-container");
    container.innerHTML = `
      <div class="notion-page-header no-divider">
        <div class="notion-page-top">
          <div>
            <div class="notion-page-title-wrap">
              <h1 class="page-title">日程安排</h1>
            </div>
            <p class="page-sub">
              ${escapeHtml(state.selectedDate)} &nbsp;·&nbsp; 完成 ${doneCount}/${state.tasks.length} 项${inProgCount ? ` &nbsp;·&nbsp; 进行中 ${inProgCount}` : ""} &nbsp;·&nbsp; P0 高优 ${p0Done}/${p0All.length}
            </p>
          </div>
          <div class="form-row">
            <button class="chip-btn ${state.selectedDate === todayStr(0) ? "active" : ""}" id="btn-date-today">今天</button>
            <button class="chip-btn ${state.selectedDate === todayStr(1) ? "active" : ""}" id="btn-date-tomorrow">明天</button>
            <div id="date-picker-slot" style="min-width:154px"></div>
            <button class="btn btn-primary btn-sm" id="btn-add-task">新建任务</button>
          </div>
        </div>
      </div>

      ${window.ClothoLifeStateUI ? window.ClothoLifeStateUI.renderTodayStateStripHtml(state.lifeStateOverview) : ""}
      ${nowFocusBarHtml}
      ${
        !isAgentMode
          ? `
      <!-- Notion Callout: AI Daily Schedule Assistant (Create + Dynamic Reschedule) -->
      <div class="notion-callout">
        <div class="callout-content">
          <div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;margin-bottom:10px">
            <strong style="font-size:13.5px;color:var(--text-strong);line-height:1.4">AI 日程助手 · ${state.tasks.length ? "一句话调整今日安排" : "一句话生成今日安排"}</strong>
            <span class="badge badge-draft">新建 / 重排</span>
          </div>
          ${scheduleAssistantInnerHtml}
        </div>
      </div>`
          : ""
      }

      <!-- Latest AI Schedule Job Inline Status -->
      <div id="today-latest-job-slot" class="latest-job-slot"></div>

      <!-- Schedule List / Timeline View -->
      <div class="section-block">
        <div class="section-header">
          <div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap">
            <h2 class="section-title">日程清单 <span style="font-weight:400;color:var(--text-faint);font-size:13px">${displayedTasks.length}</span></h2>
            <div class="apple-segmented" role="tablist" aria-label="日程展示模式">
              <button type="button" class="apple-seg-btn ${effectiveSchedMode !== "timeline" ? "active" : ""}" data-sched-mode="list">列表</button>
              <button type="button" class="apple-seg-btn ${effectiveSchedMode === "timeline" ? "active" : ""}" data-sched-mode="timeline">时间轴</button>
            </div>
            ${
              effectiveSchedMode === "timeline"
                ? `<button type="button" class="chip-btn ${state.showActualTrack ? "active" : ""}" id="btn-toggle-actual-track" title="显示当日实际执行时间段（按实际发生日期归属）">实际执行轨${state.dayExecutions.length ? ` (${state.dayExecutions.length})` : ""}</button>`
                : ""
            }
            ${
              state.scheduleVersions.length
                ? `<div class="sched-ver-select-wrap">
                     <select id="today-version-select" class="sched-ver-select" aria-label="查看日程历史版本">
                       <option value="" ${!previewVer ? "selected" : ""}>当前最新 (v${state.scheduleVersions[0].version_num} · ${escapeHtml(state.scheduleVersions[0].label || "最新")})</option>
                       ${state.scheduleVersions
                         .map(
                           (v) =>
                             `<option value="${escapeHtml(v.id)}" ${previewVer && previewVer.id === v.id ? "selected" : ""}>v${v.version_num} · ${escapeHtml(v.label || "排期")} (${v.task_count}项)</option>`
                         )
                         .join("")}
                     </select>
                   </div>`
                : ""
            }
          </div>
          <div class="form-row">
            ${!previewVer && state.tasks.length ? `<button class="btn btn-ghost btn-sm" id="btn-batch-reminder">批量设提醒</button>` : ""}
            <button class="btn btn-ghost btn-sm" id="btn-gen-tomorrow-draft">起草明日计划</button>
          </div>
        </div>

        ${
          previewVer
            ? `<div class="sched-ver-preview-banner">
                 <div>
                   <strong>正在回看历史版本 v${previewVer.version_num} · ${escapeHtml(previewVer.label || "历史排期")}</strong>
                   <span>（只读快照 · ${escapeHtml(previewVer.change_summary || "")}）</span>
                 </div>
                 <div class="form-row" style="gap:6px">
                   <button type="button" class="btn btn-primary btn-sm" id="btn-restore-sched-ver" data-ver-id="${escapeHtml(previewVer.id)}">恢复为此版本</button>
                   <button type="button" class="btn btn-sm" id="btn-exit-sched-ver">返回最新</button>
                 </div>
               </div>`
            : ""
        }

        <div id="today-schedule-stage" class="today-schedule-stage ${state.activeRescheduleReview ? "is-split-active" : ""}">
        ${
          state.activeRescheduleReview
            ? `<div id="today-split-review-slot"></div>`
            : effectiveSchedMode === "timeline"
            ? `<div class="timeline-shell ${previewVer ? "is-ver-readonly" : ""}" id="today-task-list">
                ${
                  state.showActualTrack && window.ClothoExecutionLogsUI
                    ? window.ClothoExecutionLogsUI.renderActualExecutionTrackHtml(state.selectedDate, state.dayExecutions)
                    : ""
                }
                ${displayedTasks.length === 0 ? `<div class="empty-state">${isAgentMode ? "今天的时间轴还是空的。点右下角的小圆球，或者点下面「+ 新建一条任务」开始吧。" : "今天还没排任务呢。点下面「+ 新建一条任务」，或者去「计划拟定」让助手帮你起草一份。"}</div>` : renderScheduleTimelineHtml(displayedTasks)}
                ${previewVer ? "" : `<button class="db-add-row tl-add-row" id="btn-db-add-row">+ 新建一条任务</button>`}
              </div>`
            : `<div class="db-table ${previewVer ? "is-ver-readonly" : ""}" id="today-task-list">
                ${displayedTasks.length === 0 ? `<div class="empty-state">${isAgentMode ? "今天还没排任务呢。点右下角的小圆球，或者点下面「+ 新建一条任务」开始吧。" : "今天还没排任务呢。点下面「+ 新建一条任务」，或者去「计划拟定」让助手帮你起草一份。"}</div>` : displayedTasks.map(renderTaskRow).join("")}
                ${previewVer ? "" : `<button class="db-add-row" id="btn-db-add-row">+ 新建一条任务</button>`}
              </div>`
        }
        </div>
      </div>

      ${
        isAgentMode
          ? `
        <div class="agent-sched-fab-wrap ${state.agentTodayOrbOpen ? "is-open" : ""}" id="agent-sched-fab-wrap">
          <div class="agent-sched-popover ${state.agentTodayOrbOpen ? "" : "hidden"}" id="agent-sched-popover" role="dialog" aria-label="Clotho 日程助手">
            <div class="agent-sched-popover-head">
              <div style="display:flex;align-items:center;gap:8px;min-width:0">
                <img src="/icons/icon.svg?v=7" alt="" width="18" height="18" style="flex-shrink:0" />
                <strong style="font-size:13.5px;color:var(--text-strong)">日程助手</strong>
                <span class="badge badge-draft">新建 / 重排</span>
              </div>
              <button type="button" class="modal-close-btn agent-sched-close-btn" id="agent-sched-popover-close" aria-label="收起日程助手" title="收起">
                <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M4 4l8 8M12 4l-8 8"/></svg>
              </button>
            </div>
            <div class="agent-sched-popover-body">
              ${scheduleAssistantInnerHtml}
            </div>
          </div>

          <div class="agent-sched-orb-row">
            <div class="agent-sched-hover-bubble ${hasProactiveNudge ? "is-nudge" : ""}" id="agent-sched-hover-bubble">
              ${escapeHtml(orbGreeting)}
            </div>
            <button type="button" class="agent-sched-orb-btn ${waterStateCls}" id="agent-sched-orb-btn" data-completion-pct="${completionPct}" title="今日完成率 ${completionPct}% · 点击打开日程助手" aria-label="打开日程助手（今日完成率 ${completionPct}%）" aria-controls="agent-sched-popover" aria-expanded="${state.agentTodayOrbOpen ? "true" : "false"}">
              <span class="orb-water-layer" style="transform:translateY(${waterOffsetPct}%)" aria-hidden="true">
                <svg class="orb-wave orb-wave-back" viewBox="0 0 120 18" preserveAspectRatio="none"><path d="M0 9 Q 15 1, 30 9 T 60 9 T 90 9 T 120 9 V 18 H 0 Z" fill="currentColor"/></svg>
                <svg class="orb-wave orb-wave-front" viewBox="0 0 120 18" preserveAspectRatio="none"><path d="M0 9 Q 15 17, 30 9 T 60 9 T 90 9 T 120 9 V 18 H 0 Z" fill="currentColor"/><path class="orb-wave-rim" d="M0 9 Q 15 17, 30 9 T 60 9 T 90 9 T 120 9"/></svg>
                <span class="orb-water-body"></span>
              </span>
              <span class="agent-orb-icon" aria-hidden="true">
                <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M12 3.2c1 4.8 4 7.8 8.8 8.8-4.8 1-7.8 4-8.8 8.8-1-4.8-4-7.8-8.8-8.8 4.8-1 7.8-4 8.8-8.8Z"/>
                  <circle cx="18.2" cy="5.8" r="1.2" fill="currentColor" stroke="none"/>
                </svg>
              </span>
            </button>
          </div>
        </div>`
          : ""
      }
    `;

    window.NotionPickers.mountDatePicker("date-picker-slot", {
      id: "date-picker",
      value: state.selectedDate,
      compact: true,
      onChange: (val) => {
        state.selectedDate = val;
        renderTodayView();
      },
    });
    document.getElementById("btn-date-today").onclick = () => { state.selectedDate = todayStr(0); renderTodayView(); };
    document.getElementById("btn-date-tomorrow").onclick = () => { state.selectedDate = todayStr(1); renderTodayView(); };
    document.getElementById("btn-add-task").onclick = () => openCreateTaskModal();
    if (window.ClothoLifeStateUI) {
      window.ClothoLifeStateUI.bindTodayStateStrip(state.selectedDate, {
        onChanged: () => renderTodayView(),
        onNavigate: (v) => switchView(v),
      });
    }
    const dbAddRowBtn = document.getElementById("btn-db-add-row");
    if (dbAddRowBtn) dbAddRowBtn.onclick = () => openCreateTaskModal();
    const verSel = document.getElementById("today-version-select");
    if (verSel) {
      verSel.onchange = () => {
        state.previewScheduleVersionId = verSel.value || null;
        renderTodayView();
      };
    }
    const exitVerBtn = document.getElementById("btn-exit-sched-ver");
    if (exitVerBtn) {
      exitVerBtn.onclick = () => {
        state.previewScheduleVersionId = null;
        renderTodayView();
      };
    }
    const restoreVerBtn = document.getElementById("btn-restore-sched-ver");
    if (restoreVerBtn) {
      restoreVerBtn.onclick = async () => {
        const vid = restoreVerBtn.dataset.verId;
        if (!vid) return;
        const ok = await showConfirmDialog({
          title: "恢复历史日程版本",
          message: "将把当日日程恢复为该历史版本，并生成一条新的版本记录（原有历史不会丢失）。确认恢复吗？",
          confirmText: "确认恢复",
        });
        if (!ok) return;
        try {
          await request(`/api/schedule/versions/${encodeURIComponent(vid)}/restore`, { method: "POST" });
          state.previewScheduleVersionId = null;
          toast("已恢复至该历史日程版本", "success");
          renderTodayView();
        } catch (err) {
          toast((err && err.message) || "恢复版本失败", "error");
        }
      };
    }
    document.querySelectorAll("[data-sched-mode]").forEach((btn) => {
      btn.onclick = () => {
        const mode = btn.dataset.schedMode === "timeline" ? "timeline" : "list";
        if (isAgentMode) {
          if (effectiveSchedMode === mode) return;
          state._agentTodayExplicitMode = mode;
        } else {
          if (state.scheduleViewMode === mode) return;
          state.scheduleViewMode = mode;
          localStorage.setItem("clotho_schedule_view_mode", mode);
        }
        renderTodayView();
      };
    });
    const toggleActualTrackBtn = document.getElementById("btn-toggle-actual-track");
    if (toggleActualTrackBtn) {
      toggleActualTrackBtn.onclick = () => {
        state.showActualTrack = !state.showActualTrack;
        localStorage.setItem("clotho_show_actual_track", state.showActualTrack ? "1" : "0");
        renderTodayView();
      };
    }
    document.querySelectorAll(".tl-actual-row[data-actual-task-id]").forEach((row) => {
      row.onclick = () => {
        const tid = row.dataset.actualTaskId;
        const found = state.tasks.find((x) => x.id === tid);
        if (found && window.ClothoExecutionLogsUI) {
          window.ClothoExecutionLogsUI.openExecutionLogModal(found, { onChanged: () => renderTodayView() });
        }
      };
    });
    document.querySelectorAll(".tl-gap-btn").forEach((btn) => {
      btn.onclick = () => {
        openCreateTaskModal({
          start_time: btn.dataset.start || "",
          end_time: btn.dataset.end || "",
          duration_minutes: Number(btn.dataset.dur || 60),
        });
      };
    });
    document.getElementById("btn-gen-tomorrow-draft").onclick = () => {
      switchView("drafts").then(() => openGenerateDraftModal("day"));
    };
    const batchRemBtn = document.getElementById("btn-batch-reminder");
    if (batchRemBtn) {
      batchRemBtn.onclick = () => {
        openModal(`
          <div class="card-header">
            <h2 class="card-title">批量设置 ${escapeHtml(state.selectedDate)} 日程提醒</h2>
            ${CLOSE_ICON_BTN}
          </div>
          <p class="page-sub" style="margin:0 0 14px">将为当天所有未完成日程统一设置提前提醒时间，到点自动通过 Bark / Webhook 推送。</p>
          <div class="quick-chips" style="margin-bottom:16px">
            <button type="button" class="btn btn-sm batch-rem-opt" data-mins="15">提前 15m</button>
            <button type="button" class="btn btn-sm batch-rem-opt" data-mins="30">提前 30m</button>
            <button type="button" class="btn btn-sm batch-rem-opt" data-mins="60">提前 60m</button>
            <button type="button" class="btn btn-sm batch-rem-opt" data-mins="720">提前半天</button>
            <button type="button" class="btn btn-sm batch-rem-opt" data-mins="1440">提前 1 天</button>
            <button type="button" class="btn btn-sm batch-rem-opt" data-mins="4320">提前 3 天</button>
            <button type="button" class="btn btn-danger btn-sm batch-rem-opt" data-mins="clear">关闭当日提醒</button>
          </div>
        `, { closeOnBackdrop: false });
        document.getElementById("m-close").onclick = closeModal;
        document.querySelectorAll(".batch-rem-opt").forEach((opt) => {
          opt.onclick = async () => {
            const val = opt.dataset.mins;
            try {
              const res = await request("/api/tasks/batch-reminder", {
                method: "POST",
                body: JSON.stringify(
                  val === "clear"
                    ? { scheduled_date: state.selectedDate, clear_reminder: true }
                    : { scheduled_date: state.selectedDate, remind_before_minutes: Number(val), clear_reminder: false }
                ),
              });
              closeModal();
              toast(
                val === "clear"
                  ? `已关闭当日 ${res.updated_count} 项未完成日程的提醒`
                  : `已为当日 ${res.updated_count} 项未完成日程开启「${opt.textContent}」提醒`,
                "success"
              );
              renderTodayView();
            } catch (err) { toast(err.message, "error"); }
          };
        });
      };
    }

    bindRichTextBox("today-situation-rte");
    if (isAgentMode || !state.tasks.length) {
      bindGoalKeywordCloud(
        "today",
        "day",
        () => state.todaySelectedKeywords,
        (next) => { state.todaySelectedKeywords = next; }
      );
    }

    // Bind Agent Mode Floating Schedule Assistant Orb
    let setOrbOpen = () => {};
    if (isAgentMode) {
      const fabWrap = document.getElementById("agent-sched-fab-wrap");
      const popoverEl = document.getElementById("agent-sched-popover");
      const orbBtn = document.getElementById("agent-sched-orb-btn");
      const closePopBtn = document.getElementById("agent-sched-popover-close");
      setOrbOpen = (open) => {
        state.agentTodayOrbOpen = Boolean(open);
        if (fabWrap) fabWrap.classList.toggle("is-open", state.agentTodayOrbOpen);
        if (popoverEl) popoverEl.classList.toggle("hidden", !state.agentTodayOrbOpen);
        if (orbBtn) orbBtn.setAttribute("aria-expanded", state.agentTodayOrbOpen ? "true" : "false");
      };
      if (orbBtn) orbBtn.onclick = () => setOrbOpen(!state.agentTodayOrbOpen);
      if (closePopBtn) closePopBtn.onclick = () => setOrbOpen(false);

      // Blur-to-close: close Schedule Assistant popover when clicking outside or pressing Escape
      if (window._clothoSchedOutsideHandler) {
        document.removeEventListener("pointerdown", window._clothoSchedOutsideHandler);
      }
      if (window._clothoSchedEscHandler) {
        document.removeEventListener("keydown", window._clothoSchedEscHandler);
      }
      window._clothoSchedOutsideHandler = (e) => {
        if (!state.agentTodayOrbOpen || state.view !== "today") return;
        const wrap = document.getElementById("agent-sched-fab-wrap");
        if (!wrap || wrap.contains(e.target)) return;
        if (e.target && e.target.closest && (e.target.closest(".np-popover") || e.target.closest(".modal-overlay") || e.target.closest(".confirm-overlay"))) return;
        setOrbOpen(false);
      };
      window._clothoSchedEscHandler = (e) => {
        if (e.key === "Escape" && state.agentTodayOrbOpen && state.view === "today") {
          setOrbOpen(false);
        }
      };
      document.addEventListener("pointerdown", window._clothoSchedOutsideHandler);
      document.addEventListener("keydown", window._clothoSchedEscHandler);
    }

    // Bind Top Now-Focus Ticket Bar (available in both Classic & Agent modes)
    const openOrbBtn = document.getElementById("agent-focus-open-orb");
    if (openOrbBtn) {
      openOrbBtn.onclick = () => {
        if (state.tasks.length) {
          state.selectedDate = todayStr(1);
          if (isAgentMode) state.agentTodayOrbOpen = true;
          renderTodayView();
        } else if (isAgentMode) {
          setOrbOpen(true);
        } else {
          const rte = document.getElementById("today-situation-rte");
          if (rte) {
            rte.scrollIntoView({ behavior: "smooth", block: "center" });
            rte.focus();
          }
        }
      };
    }

    if (focusTask) {
      const clockBtn = document.getElementById("agent-focus-clock-btn");
      if (clockBtn) {
        clockBtn.onclick = () => {
          _focusClockApi.openFocusLauncher({
            taskId: focusTask.id,
            taskTitle: splitTaskTagAndTitle(focusTask.title || "").title,
            durationMinutes: Number(focusTask.duration_minutes || 25),
          });
        };
      }
      const startBtn = document.getElementById("agent-focus-start");
      if (startBtn) {
        startBtn.onclick = async () => {
          try {
            await request(`/api/tasks/${focusTask.id}`, {
              method: "PATCH",
              body: JSON.stringify({ status: "in_progress", sync_notion: true }),
            });
            toast(`已开始推进「${focusTask.title}」`, "success");
            renderTodayView();
          } catch (err) { toast(err.message, "error"); }
        };
      }
      const doneBtn = document.getElementById("agent-focus-done");
      if (doneBtn) {
        doneBtn.onclick = () => openProgressNoteModal(focusTask, "done");
      }
      const stuckBtn = document.getElementById("agent-focus-stuck");
      if (stuckBtn) {
        stuckBtn.onclick = () => {
          const stuckText = `我在「${focusTask.title}」这里有点卡住了，帮我拆小一点，或者把后面的安排调松些。`;
          if (isAgentMode) {
            setOrbOpen(true);
          } else {
            const rte = document.getElementById("today-situation-rte");
            if (rte) {
              rte.scrollIntoView({ behavior: "smooth", block: "center" });
              rte.focus();
            }
          }
          setRichTextContent("today-situation-rte", stuckText);
        };
      }
    }

    document.querySelectorAll(".resched-preset").forEach((btn) => {
      btn.onclick = () => {
        setRichTextContent("today-situation-rte", btn.dataset.text);
      };
    });

    document.getElementById("btn-run-reschedule").onclick = handleProposeReschedule;
    if (state.activeRescheduleReview) {
      renderInlineSplitRescheduleReview();
    }
    renderLatestAiJobBanner("today");
    ensureAgentDocReturnBookmark("today");
    if (window.ClothoUI && typeof window.ClothoUI.applyViewBentoEffects === "function") {
      window.ClothoUI.applyViewBentoEffects(document.getElementById("view-container"), { stagger: false });
    }
    bindTaskRowEvents();
    if (effectiveSchedMode === "timeline") {
      requestAnimationFrame(() => updateTimelineNowIndicator());
      setTimeout(() => updateTimelineNowIndicator(), 140);
    }
  }

  function renderRescheduleJobsPanel() {
    const mount = document.getElementById("reschedule-jobs-section");
    if (!mount) return;
    const dayJobs = (state.rescheduleJobs || []).filter((j) => j.target_date === state.selectedDate);
    if (!dayJobs.length) {
      mount.innerHTML = "";
      return;
    }

    const pendingJobs = dayJobs.filter((j) => j.status !== "applied");
    const appliedJobs = dayJobs.filter((j) => j.status === "applied");
    const activeCnt = pendingJobs.filter((j) => j.status === "pending" || j.status === "running").length;
    const showApplied = Boolean(state.showAppliedReschedJobs);

    const renderJobCard = (j) => {
      const seqNum = dayJobs.length - dayJobs.indexOf(j);
      const isBusy = j.status === "pending" || j.status === "running";
      const isDone = j.status === "done";
      const isApplied = j.status === "applied";
      const isFail = j.status === "failed";
      const badgeHtml = isBusy
        ? `<span class="badge badge-draft">计算中 ${j.progress || 10}%</span>`
        : isApplied
        ? `<span class="badge badge-done">✓ 已采纳</span>`
        : isDone
        ? `<span class="badge badge-approved">待审阅采纳</span>`
        : `<span class="badge badge-P0">失败</span>`;
      const afterCnt = j.proposal && j.proposal.after_tasks ? j.proposal.after_tasks.length : 0;
      const newCnt = j.proposal && j.proposal.new_tasks ? j.proposal.new_tasks.length : 0;
      const deferCnt = j.proposal && j.proposal.deferred_tasks ? j.proposal.deferred_tasks.length : 0;
      const rationale = (j.proposal && j.proposal.rationale) || "";
      return `
        <div class="okr-card ${isDone ? "is-draft" : ""}" style="padding:12px 14px;margin-bottom:8px">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap">
            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;min-width:0">
              <span class="badge badge-P2">#${seqNum}</span>
              ${badgeHtml}
              <strong style="font-size:13.5px;color:var(--text-strong);word-break:break-word">${escapeHtml(j.situation)}</strong>
            </div>
            <div style="font-size:11.5px;color:var(--text-faint);flex-shrink:0">
              ${escapeHtml(formatLocalHHMM(j.created_at))} 触发${j.new_start_time ? ` · 开工 ${escapeHtml(j.new_start_time)}` : ""}${j.model_used ? ` · ${escapeHtml(j.model_used)}` : ""}
            </div>
          </div>
          ${
            isBusy
              ? `
                <div class="extract-progress-bar">
                  <span class="mini-spinner"></span>
                  <span>${escapeHtml(j.step || "正在后台计算重排方案…")}</span>
                </div>
                <div class="progress-track" style="margin-top:6px"><div class="progress-fill" style="width:${j.progress || 15}%"></div></div>`
              : isFail
              ? `
                <div class="toast-error-msg" style="margin-top:8px;margin-bottom:6px">${escapeHtml(j.error || j.step)}</div>
                <div class="form-row" style="justify-content:flex-end;margin-top:6px">
                  <button class="btn btn-sm rsc-copy-err" data-err="${escapeHtml(j.error || j.step)}">复制报错</button>
                  <button class="btn btn-danger btn-sm rsc-del-job" data-rid="${j.id}">删除</button>
                </div>`
              : `
                <div style="font-size:12.5px;color:var(--text-muted);margin-top:6px;line-height:1.5">
                  ${rationale ? escapeHtml(rationale) : escapeHtml(j.step)}
                </div>
                <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-top:8px">
                  <span style="font-size:12px;color:var(--text-faint)">调整/保留 ${afterCnt} 项${newCnt ? ` · 新增/拆分 ${newCnt} 项` : ""} · 顺延 ${deferCnt} 项${isApplied && j.applied_at ? ` · 采纳于 ${escapeHtml(formatLocalHHMM(j.applied_at))}` : ""}</span>
                  <div class="form-row">
                    <button class="btn ${isApplied ? "btn-sm" : "btn-primary btn-sm"} rsc-open-job" data-rid="${j.id}">${isApplied ? "查看已采纳方案" : "查看并选择采纳"}</button>
                    <button class="btn btn-ghost btn-sm rsc-del-job" data-rid="${j.id}">删除</button>
                  </div>
                </div>`
          }
        </div>`;
    };

    const appliedToggleHtml = appliedJobs.length
      ? `
        <div class="resched-applied-wrap">
          <button type="button" class="resched-applied-toggle" id="btn-toggle-applied-rsc">
            <span>${showApplied ? "▾ 收起" : "▸ 展开"}已采纳的重排方案（${appliedJobs.length}）</span>
            <span style="font-size:11.5px;color:var(--text-faint)">默认折叠，避免阻塞日程列表</span>
          </button>
          ${showApplied ? `<div class="resched-applied-list">${appliedJobs.map(renderJobCard).join("")}</div>` : ""}
        </div>`
      : "";

    if (!pendingJobs.length) {
      mount.innerHTML = `<div style="margin-bottom:14px">${appliedToggleHtml}</div>`;
    } else {
      mount.innerHTML = `
        <div class="section-block" style="margin-bottom:18px">
          <div class="section-header">
            <h2 class="section-title">
              待采纳的重排方案
              <span style="font-weight:400;color:var(--text-faint);font-size:13px">${pendingJobs.length} 条待处理${activeCnt ? ` · ${activeCnt} 条计算中` : ""}</span>
            </h2>
            <span style="font-size:12px;color:var(--text-faint)">对比后点击「查看并选择采纳」即可生效</span>
          </div>
          ${pendingJobs.map(renderJobCard).join("")}
          ${appliedToggleHtml}
        </div>
      `;
    }

    const toggleAppliedBtn = document.getElementById("btn-toggle-applied-rsc");
    if (toggleAppliedBtn) {
      toggleAppliedBtn.onclick = () => {
        state.showAppliedReschedJobs = !state.showAppliedReschedJobs;
        renderRescheduleJobsPanel();
      };
    }

    mount.querySelectorAll(".rsc-open-job").forEach((btn) => {
      btn.onclick = () => {
        const job = state.rescheduleJobs.find((x) => x.id === btn.dataset.rid);
        if (job && job.proposal) showRescheduleProposalModal(job.proposal, job);
      };
    });
    mount.querySelectorAll(".rsc-copy-err").forEach((btn) => {
      btn.onclick = async () => {
        await copyText(btn.dataset.err || "");
        btn.textContent = "已复制 ✓";
        setTimeout(() => { btn.textContent = "复制报错"; }, 1600);
      };
    });
    mount.querySelectorAll(".rsc-del-job").forEach((btn) => {
      btn.onclick = async () => {
        try {
          await request(`/api/reschedule/jobs/${btn.dataset.rid}`, { method: "DELETE" });
          state.rescheduleJobs = state.rescheduleJobs.filter((x) => x.id !== btn.dataset.rid);
          renderRescheduleJobsPanel();
          syncTopbarJobsIndicator(state.extractionJobs, state.draftJobs, state.rescheduleJobs, 0);
        } catch (err) { toast(err.message, "error"); }
      };
    });
  }

  const PROGRESS_REQUIRED_STATUSES = new Set(["done", "deferred_done", "interrupted", "deferred"]);
  const USER_SELECTABLE_TASK_STATUSES = ["todo", "in_progress", "interrupted", "deferred", "done"];

  function buildTaskStatusOptions(currentStatus) {
    const opts = [];
    if (currentStatus && !USER_SELECTABLE_TASK_STATUSES.includes(currentStatus)) {
      opts.push({ value: currentStatus, label: TASK_STATUS_CN[currentStatus] || currentStatus, disabled: true });
    }
    USER_SELECTABLE_TASK_STATUSES.forEach((s) => {
      opts.push({ value: s, label: TASK_STATUS_CN[s] || s, disabled: false });
    });
    return opts;
  }

  function renderTaskStatusOptionsHtml(currentStatus) {
    return buildTaskStatusOptions(currentStatus)
      .map(
        (o) =>
          `<option value="${escapeHtml(o.value)}" ${currentStatus === o.value ? "selected" : ""} ${o.disabled ? "disabled" : ""}>${escapeHtml(o.label)}</option>`
      )
      .join("");
  }

  function _parseHmMinutes(hm) {
    const raw = String(hm || "").trim();
    if (!raw || !raw.includes(":")) return null;
    const [h, m] = raw.split(":").map(Number);
    if (Number.isNaN(h) || Number.isNaN(m) || h < 0 || h > 23 || m < 0 || m > 59) return null;
    return h * 60 + m;
  }

  function _formatHmMinutes(totalMin) {
    const clamped = Math.max(0, Math.min(23 * 60 + 59, Math.round(totalMin)));
    const h = Math.floor(clamped / 60);
    const m = clamped % 60;
    return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
  }

  /**
   * Check whether completing `task` right now deviates from its planned completion time.
   * Mirrors backend `is_completion_mismatched_with_plan`:
   * - Different date than scheduled_date -> mismatched
   * - Same date & past planned_end + 5m OR before planned_start -> mismatched
   */
  function checkCompletionTimingMismatch(task, graceMinutes = 5) {
    const schedDate = String((task && task.scheduled_date) || "").trim().slice(0, 10);
    const nowDate = todayStr(0);
    const nowHm = nowHHMM();
    const nowMin = _parseHmMinutes(nowHm);
    if (!schedDate || nowMin == null) {
      return { mismatched: false, reason: "", plannedLabel: "", nowLabel: `${nowDate} ${nowHm}` };
    }
    const startStr = String((task && task.start_time) || "").trim();
    const endStr = String((task && task.end_time) || "").trim();
    const sMin = _parseHmMinutes(startStr);
    let eMin = _parseHmMinutes(endStr);
    if (eMin == null && sMin != null) {
      eMin = Math.min(23 * 60 + 59, sMin + Math.max(5, Number((task && task.duration_minutes) || 30)));
    }
    const plannedLabel = eMin != null
      ? `${schedDate} ${sMin != null ? `${_formatHmMinutes(sMin)}–` : ""}${_formatHmMinutes(eMin)}`
      : schedDate;
    const nowLabel = `${nowDate} ${nowHm}`;

    if (nowDate > schedDate) {
      return { mismatched: true, reason: `原计划日期为 ${schedDate}，当前已跨日`, plannedLabel, nowLabel };
    }
    if (nowDate < schedDate) {
      return { mismatched: true, reason: `原计划日期为 ${schedDate}，当前早于计划日期`, plannedLabel, nowLabel };
    }
    if (eMin != null && nowMin > eMin + graceMinutes) {
      return { mismatched: true, reason: `晚于计划完成时刻 ${_formatHmMinutes(eMin)}`, plannedLabel, nowLabel };
    }
    if (sMin != null && nowMin < sMin) {
      return { mismatched: true, reason: `早于计划开始时刻 ${_formatHmMinutes(sMin)}`, plannedLabel, nowLabel };
    }
    return { mismatched: false, reason: "", plannedLabel, nowLabel };
  }

  function computeDefaultContinuationSlot(task) {
    const nowHm = nowHHMM();
    const nowMin = _parseHmMinutes(nowHm) ?? 10 * 60;
    const dur = Math.max(15, Math.min(240, Number((task && task.duration_minutes) || 45)));
    // Round up to next 5-minute mark; if already late (>= 21:00), default to tomorrow 09:30
    const rounded = Math.ceil((nowMin + 5) / 5) * 5;
    if (rounded + dur <= 22 * 60 + 30 && nowMin < 21 * 60) {
      return {
        date: todayStr(0),
        start: _formatHmMinutes(rounded),
        end: _formatHmMinutes(rounded + dur),
        duration: dur,
      };
    }
    return {
      date: todayStr(1),
      start: "09:30",
      end: _formatHmMinutes(9 * 60 + 30 + dur),
      duration: dur,
    };
  }

  function computeDefaultActualExecSegment(task) {
    const nowDate = todayStr(0);
    const nowHm = nowHHMM();
    const nowMin = _parseHmMinutes(nowHm) ?? 10 * 60;
    const dur = Math.max(10, Math.min(240, Number((task && task.duration_minutes) || 45)));
    const endMin = Math.max(15, nowMin);
    const startMin = Math.max(0, endMin - dur);
    return {
      date: nowDate,
      start: _formatHmMinutes(startMin < endMin ? startMin : Math.max(0, endMin - 15)),
      end: _formatHmMinutes(endMin),
    };
  }

  function playFocusTicketTearAnimation(taskId) {
    const card = document.querySelector(`.agent-now-focus-bar[data-focus-task-id="${CSS.escape(String(taskId || ""))}"]`);
    if (!card) return Promise.resolve();
    const reduce = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    card.classList.add("is-tearing");
    return new Promise((resolve) => setTimeout(resolve, reduce ? 170 : 450));
  }

  function openProgressNoteModal(task, targetStatus, opts = {}) {
    const isBackfill = Boolean(opts.isBackfill);
    const withDeferDate = Boolean(opts.withDeferDate);
    const hasExisting = Boolean((task.progress_note || "").trim());

    // Requirement 3: When clicking "已完成" (done), auto-detect timing mismatch -> auto-classify as "延期完成" & require actual execution time!
    const completionMismatch =
      !isBackfill && targetStatus === "done" ? checkCompletionTimingMismatch(task) : { mismatched: false, reason: "", plannedLabel: "", nowLabel: "" };
    const effectiveStatus = completionMismatch.mismatched ? "deferred_done" : targetStatus;
    const requireActualExec = !isBackfill && effectiveStatus === "deferred_done";
    const isInterruptedTransition = !isBackfill && effectiveStatus === "interrupted";
    const isDeferTransition = !isBackfill && effectiveStatus === "deferred";

    const stLabel = TASK_STATUS_CN[effectiveStatus] || effectiveStatus;
    const modalTitle = isBackfill
      ? `${hasExisting ? "编辑" : "补录"}日程进展`
      : effectiveStatus === "done"
      ? "完成日程 · 填写进展"
      : effectiveStatus === "deferred_done"
      ? "完成日程 · 填写实际执行时间与进展"
      : effectiveStatus === "interrupted"
      ? "日程被打断 · 选择继续执行时间"
      : "日程延期 · 填写进展";
    const placeholderMap = {
      done: "例：已完成接口联调并通过 3 个核心用例，文档已同步更新…",
      deferred_done: "例：虽较原计划时段有出入，但已完成全部交付并通过验收…",
      interrupted: "例：已完成前 60%（初稿写完），因突发急事中断，已安排后续时段续做…",
      deferred: "例：已梳理完需求清单，因外部依赖未就绪顺延至明日继续…",
    };
    const defaultDeferDate = withDeferDate ? todayStr(1) : task.scheduled_date || state.selectedDate || todayStr(1);
    const defaultCont = isInterruptedTransition ? computeDefaultContinuationSlot(task) : null;
    const existingExecCount = Number(task.execution_logs_count || 0);
    const existingExecMins = Number(task.actual_duration_minutes || 0);
    const confirmLabel = isBackfill
      ? "保存进展"
      : effectiveStatus === "done"
      ? "确认完成并保存进展"
      : effectiveStatus === "deferred_done"
      ? "保存实际时间并记为延期完成"
      : effectiveStatus === "interrupted"
      ? "确认打断并安排续做日程"
      : "确认延期并保存进展";

    const cancelAndClose = () => {
      closeModal();
      if (typeof opts.onCancel === "function") opts.onCancel();
    };

    openModal(`
      <div class="card-header">
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
          <h2 class="card-title">${escapeHtml(modalTitle)}</h2>
          <span class="badge badge-${escapeHtml(effectiveStatus)}">${escapeHtml(stLabel)}</span>
        </div>
        ${CLOSE_ICON_BTN}
      </div>
      <div style="font-size:13.5px;font-weight:500;color:var(--text-strong);margin-bottom:10px">
        ${escapeHtml(task.title)}
      </div>
      ${
        requireActualExec
          ? `
        <div class="notion-callout yellow" style="margin-bottom:14px;padding:10px 12px">
          <div class="callout-content" style="font-size:12.5px;line-height:1.55">
            <strong>系统自动判定为「延期完成」</strong>：当前完成时间（${escapeHtml(completionMismatch.nowLabel)}）与原计划完成时间（${escapeHtml(completionMismatch.plannedLabel)}）存在出入，请填写本次<strong>实际执行时间</strong>（必填，支持添加多段）。
          </div>
        </div>
        <div class="pn-subpanel" id="pn-exec-wrap">
          <div class="pn-subpanel-head">
            <span class="pn-subpanel-title">实际执行时间 <span style="color:var(--accent-red, #e11d48)">*</span></span>
            <button type="button" class="btn btn-ghost btn-sm" id="pn-add-exec-seg">+ 添加时间段</button>
          </div>
          ${
            existingExecCount > 0
              ? `<div style="font-size:12px;color:var(--text-muted);margin-bottom:8px">该日程已有 <strong>${existingExecCount}</strong> 段实际执行记录（累计 ${existingExecMins} 分钟）；如需补充新时段可直接在下方填写，无需补充可清空保留既有记录。</div>`
              : ""
          }
          <div id="pn-exec-seg-list" class="pn-exec-seg-list"></div>
        </div>
      `
          : `
        <div class="notion-callout blue" style="margin-bottom:14px;padding:10px 12px">
          <div class="callout-content" style="font-size:12.5px;color:var(--text-muted)">
            ${
              isInterruptedTransition
                ? `确认后原日程将标记为「被打断」，并在你选定的时间自动生成一条续做日程「${escapeHtml(task.title.endsWith("（续）") ? task.title : `${task.title}（续）`)}」。`
                : "进展记录将用于周期复盘与 OKR / KR 进度评估，并同步至已配置的第三方应用。"
            }
          </div>
        </div>
      `
      }
      ${
        isInterruptedTransition
          ? `
        <div class="pn-subpanel" id="pn-cont-wrap">
          <div class="pn-subpanel-head">
            <span class="pn-subpanel-title">选择继续执行日程的时间 <span style="color:var(--accent-red, #e11d48)">*</span></span>
          </div>
          <div class="form-row form-row-fields" style="margin-bottom:8px">
            <div class="form-group">
              <label class="field-label">继续执行日期</label>
              <div id="pn-cont-date-slot"></div>
            </div>
            <div class="form-group">
              <label class="field-label">开始时间</label>
              <div id="pn-cont-start-slot"></div>
            </div>
            <div class="form-group">
              <label class="field-label">结束时间</label>
              <div id="pn-cont-end-slot"></div>
            </div>
          </div>
          <div class="quick-chips" style="margin-top:2px">
            <span style="font-size:11.5px;color:var(--text-faint);align-self:center;margin-right:2px">续做时长：</span>
            ${[30, 45, 60, 90]
              .map(
                (m) =>
                  `<button type="button" class="chip-btn pn-cont-dur-chip ${defaultCont && defaultCont.duration === m ? "active" : ""}" data-dur="${m}">${m >= 60 ? `${m / 60}h` : `${m}m`}</button>`
              )
              .join("")}
            <input type="hidden" id="pn-cont-dur" value="${defaultCont ? defaultCont.duration : 45}" />
          </div>
        </div>
      `
          : ""
      }
      ${
        isDeferTransition
          ? `
        <div class="form-row">
          <div class="form-group" style="flex:1;min-width:160px">
            <label class="field-label">${withDeferDate ? "顺延至日期" : "目标日期（如需顺延可调整）"}</label>
            <div id="pn-defer-date-slot"></div>
          </div>
          <div class="form-group" style="flex:1.4;min-width:180px">
            <label class="field-label">延期原因（将计入周期复盘归因）</label>
            <input type="text" id="pn-defer-reason" class="input" value="${escapeHtml(task.defer_reason || "")}" placeholder="如：临时加会 / 依赖阻塞 / 评估耗时不足" />
          </div>
        </div>
      `
          : ""
      }
      <div class="form-group">
        <label class="field-label">进展内容 <span style="color:var(--accent-red, #e11d48)">*</span></label>
        <div class="quick-chips pn-preset-chips" style="margin-bottom:8px">
          ${(
            effectiveStatus === "deferred"
              ? [
                  "做了一半左右，剩下的挪到后面继续",
                  "被临时事情打断了，还没来得及开始",
                  "卡在前置配合上了，先往后放放",
                ]
              : effectiveStatus === "interrupted"
                ? [
                    "做到一半被临时急事叫停了",
                    "前半段做完了，剩下的待会儿接上",
                    "临时插进来一件事，先记个进度回头续上",
                  ]
                : [
                    "按计划都做完了",
                    "核心部分搞定了，收了个尾",
                    "比预期顺利，顺手推进了不少",
                  ]
          )
            .map((phrase) => `<button type="button" class="chip-btn pn-quick-phrase" data-phrase="${escapeHtml(phrase)}">${escapeHtml(phrase)}</button>`)
            .join("")}
        </div>
        <textarea id="pn-note" class="textarea" rows="3" placeholder="${escapeHtml(placeholderMap[effectiveStatus] || placeholderMap.done)}">${escapeHtml(task.progress_note || "")}</textarea>
      </div>
      <div class="form-row" style="justify-content:flex-end;margin-top:16px">
        <button type="button" class="btn" id="pn-cancel">取消</button>
        <button type="button" class="btn btn-primary" id="pn-confirm">${escapeHtml(confirmLabel)}</button>
      </div>
    `, { closeOnBackdrop: false });

    // Mount Actual Execution Time segments for auto-classified deferred_done
    const execSegRows = [];
    const renderExecSegRow = (segInit) => {
      const listEl = document.getElementById("pn-exec-seg-list");
      if (!listEl) return;
      const idx = execSegRows.length;
      const rowEl = document.createElement("div");
      rowEl.className = "pn-exec-seg-row";
      rowEl.innerHTML = `
        <input type="date" class="input pn-exec-date" value="${escapeHtml(segInit.date)}" aria-label="实际执行日期" />
        <input type="time" class="input pn-exec-start" value="${escapeHtml(segInit.start)}" aria-label="实际开始时间" />
        <input type="time" class="input pn-exec-end" value="${escapeHtml(segInit.end)}" aria-label="实际结束时间" />
        <button type="button" class="btn btn-ghost btn-sm pn-exec-rm" title="移除此时间段" ${idx === 0 && existingExecCount === 0 ? 'style="visibility:hidden"' : ""}>✕</button>
      `;
      listEl.appendChild(rowEl);
      execSegRows.push(rowEl);
      const rmBtn = rowEl.querySelector(".pn-exec-rm");
      if (rmBtn) {
        rmBtn.onclick = () => {
          const i = execSegRows.indexOf(rowEl);
          if (i >= 0) execSegRows.splice(i, 1);
          rowEl.remove();
        };
      }
    };

    if (requireActualExec) {
      if (existingExecCount === 0) {
        renderExecSegRow(computeDefaultActualExecSegment(task));
      }
      const addSegBtn = document.getElementById("pn-add-exec-seg");
      if (addSegBtn) {
        addSegBtn.onclick = () => renderExecSegRow(computeDefaultActualExecSegment(task));
      }
    }

    // Mount Continuation Date + Time Range Picker for interrupted transition
    let contDatePicker = null;
    let contStartPicker = null;
    let contEndPicker = null;
    if (isInterruptedTransition && defaultCont) {
      contDatePicker = (window.ClothoComponents || window.NotionPickers).mountDatePicker("pn-cont-date-slot", {
        id: "pn-cont-date",
        value: defaultCont.date,
      });
      const contDurEl = document.getElementById("pn-cont-dur");
      const contRange = window.ClothoComponents
        ? window.ClothoComponents.mountTimeRangePicker({
            startSlot: "pn-cont-start-slot",
            endSlot: "pn-cont-end-slot",
            startId: "pn-cont-start",
            endId: "pn-cont-end",
            startValue: defaultCont.start,
            endValue: defaultCont.end,
            durationInput: contDurEl,
            durationChipsSelector: ".pn-cont-dur-chip",
          })
        : null;
      contStartPicker = contRange ? contRange.startPicker : null;
      contEndPicker = contRange ? contRange.endPicker : null;
      document.querySelectorAll(".pn-cont-dur-chip").forEach((chip) => {
        chip.onclick = () => {
          const mins = Math.max(15, Number(chip.dataset.dur || 45));
          if (contDurEl) contDurEl.value = String(mins);
          document.querySelectorAll(".pn-cont-dur-chip").forEach((c) => c.classList.toggle("active", c === chip));
          if (contStartPicker && contEndPicker) {
            contEndPicker.setValue(window.NotionPickers.addMinutesHM(contStartPicker.getValue(), mins), true);
          }
        };
      });
    }

    if (isDeferTransition) {
      window.NotionPickers.mountDatePicker("pn-defer-date-slot", {
        id: "pn-defer-date",
        value: defaultDeferDate,
      });
    }

    const noteEl = document.getElementById("pn-note");
    document.querySelectorAll(".pn-quick-phrase").forEach((btn) => {
      btn.onclick = () => {
        if (!noteEl) return;
        const phrase = btn.dataset.phrase || "";
        const cur = noteEl.value.trim();
        noteEl.value = cur ? `${cur}；${phrase}` : phrase;
        noteEl.focus();
      };
    });
    if (noteEl && !requireActualExec && !isInterruptedTransition) {
      setTimeout(() => {
        noteEl.focus();
        noteEl.setSelectionRange(noteEl.value.length, noteEl.value.length);
      }, 30);
    }

    document.getElementById("m-close").onclick = cancelAndClose;
    document.getElementById("pn-cancel").onclick = cancelAndClose;

    const confirmBtn = document.getElementById("pn-confirm");
    confirmBtn.onclick = async () => {
      const progressNote = (noteEl?.value || "").trim();
      if (!progressNote) {
        toast("请填写日程进展内容（将用于复盘与 OKR 评估）", "error");
        if (noteEl) noteEl.focus();
        return;
      }

      // Collect & validate actual execution segments when auto-classified as deferred_done
      const newExecSegments = [];
      if (requireActualExec) {
        for (const rEl of execSegRows) {
          const dVal = (rEl.querySelector(".pn-exec-date")?.value || "").trim();
          const sVal = (rEl.querySelector(".pn-exec-start")?.value || "").trim();
          const eVal = (rEl.querySelector(".pn-exec-end")?.value || "").trim();
          if (!dVal && !sVal && !eVal) continue;
          if (!dVal || !sVal || !eVal) {
            toast("请完整填写实际执行的日期、开始时间与结束时间", "error");
            return;
          }
          const sM = _parseHmMinutes(sVal);
          const eM = _parseHmMinutes(eVal);
          if (sM == null || eM == null || eM <= sM) {
            toast("实际执行的结束时间必须晚于开始时间", "error");
            return;
          }
          newExecSegments.push({
            execution_date: dVal,
            start_time: sVal,
            end_time: eVal,
            duration_minutes: eM - sM,
            source: "manual",
            note: progressNote.slice(0, 160),
          });
        }
        if (newExecSegments.length === 0 && existingExecCount === 0) {
          toast("完成时间与原计划有出入，请至少填写一条实际执行时间段", "error");
          return;
        }
      }

      const payload = {
        progress_note: progressNote,
        sync_notion: true,
      };
      if (!isBackfill) {
        payload.status = effectiveStatus;
      }
      if (requireActualExec) {
        const lastSeg = newExecSegments[newExecSegments.length - 1];
        payload.completed_at = lastSeg ? `${lastSeg.execution_date} ${lastSeg.end_time}` : `${todayStr(0)} ${nowHHMM()}`;
      }
      if (isInterruptedTransition) {
        const cDate = (contDatePicker ? contDatePicker.getValue() : document.getElementById("pn-cont-date")?.value || "").trim();
        const cStart = (contStartPicker ? contStartPicker.getValue() : document.getElementById("pn-cont-start")?.value || "").trim();
        const cEnd = (contEndPicker ? contEndPicker.getValue() : document.getElementById("pn-cont-end")?.value || "").trim();
        const csM = _parseHmMinutes(cStart);
        const ceM = _parseHmMinutes(cEnd);
        if (!cDate || csM == null || ceM == null || ceM <= csM) {
          toast("请选择有效的继续执行日期与起止时间（结束时间需晚于开始时间）", "error");
          return;
        }
        payload.continue_date = cDate;
        payload.continue_start_time = cStart;
        payload.continue_end_time = cEnd;
      }
      if (isDeferTransition) {
        const deferDate = document.getElementById("pn-defer-date")?.value || "";
        const deferReason = (document.getElementById("pn-defer-reason")?.value || "").trim();
        if (withDeferDate || (deferDate && deferDate !== task.scheduled_date)) {
          payload.scheduled_date = deferDate || todayStr(1);
          payload.start_time = "";
          payload.end_time = "";
        }
        payload.defer_reason = deferReason || task.defer_reason || "手动顺延";
      }

      confirmBtn.disabled = true;
      confirmBtn.textContent = "保存中…";
      try {
        if (newExecSegments.length > 0) {
          await request(`/api/tasks/${task.id}/executions`, {
            method: "POST",
            body: JSON.stringify({ entries: newExecSegments, source: "manual" }),
          });
        }
        const res = await request(`/api/tasks/${task.id}`, {
          method: "PATCH",
          body: JSON.stringify(payload),
        });
        closeModal();
        const contTask = res && res.continuation_task;
        const actionMsg = isBackfill
          ? "日程进展已保存"
          : effectiveStatus === "done"
          ? "已标记完成并记录进展"
          : effectiveStatus === "deferred_done"
          ? "已记录实际执行时间并自动归类为「延期完成」"
          : effectiveStatus === "interrupted"
          ? contTask
            ? `已标记被打断，并安排续做：${contTask.scheduled_date} ${contTask.start_time}–${contTask.end_time}`
            : "已标记被打断并记录进展"
          : "日程已延期并记录进展";
        if (res.notion_warning) {
          toast(`${actionMsg}，但 Notion 同步失败：${res.notion_warning}`, "error");
        } else {
          toast(`${actionMsg}${res.notion_synced ? "并同步 Notion" : ""}`, "success");
        }
        notifyGrowthEvents(res && res.growth_events);
        if ((effectiveStatus === "done" || effectiveStatus === "deferred_done") && !isBackfill) {
          await playFocusTicketTearAnimation(task.id);
        }
        if (typeof opts.onSaved === "function") opts.onSaved(res);
        renderTodayView();
      } catch (err) {
        toast(err.message, "error");
        confirmBtn.disabled = false;
        confirmBtn.textContent = confirmLabel;
      }
    };
  }

  const TASK_ICONS = {
    progress: `<svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M3.5 2.5h9a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1Z"/><path d="M5.2 6h5.6M5.2 8.8h5.6M5.2 11.4h3.2"/></svg>`,
    execLog: `<svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="8" cy="8" r="5.6"/><path d="M8 4.8V8l2.2 1.4"/></svg>`,
    undefer: `<svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M6.2 4.2 3 7.2l3.2 3"/><path d="M3.4 7.2H10a3 3 0 0 1 0 6H7.8"/></svg>`,
    edit: `<svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M11.4 2.6a1.4 1.4 0 0 1 2 2L5.6 12.4l-2.8.8.8-2.8 7.8-7.8Z"/></svg>`,
    lockClosed: `<svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="3.2" y="7.2" width="9.6" height="6.4" rx="1.5"/><path d="M5.4 7.2V5.3a2.6 2.6 0 1 1 5.2 0v1.9"/></svg>`,
    lockOpen: `<svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="3.2" y="7.2" width="9.6" height="6.4" rx="1.5"/><path d="M5.4 7.2V5.2a2.6 2.6 0 0 1 4.9-1.2"/></svg>`,
    defer: `<svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round"><rect x="2.2" y="3.2" width="11.6" height="10.4" rx="2"/><path d="M2.2 6.6h11.6M5.2 2v2.2M10.8 2v2.2"/><path d="M6 10h4M8.5 8.5L10.1 10l-1.6 1.5"/></svg>`,
    del: `<svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M2.8 4.2h10.4M6.2 4.2V2.8h3.6v1.4M4.5 4.2l.6 8.8a1 1 0 0 0 1 .9h3.8a1 1 0 0 0 1-.9l.6-8.8"/></svg>`,
  };

  const RECURRENCE_LABELS = {
    "": "不重复",
    daily: "每天",
    weekdays: "工作日",
    weekends: "每周末",
    weekly: "每周",
  };

  const LOOSE_SLOT_PRESETS = [
    { key: "上午", label: "上午 09:00–12:00", start: "09:00", end: "12:00" },
    { key: "下午", label: "下午 14:00–18:00", start: "14:00", end: "18:00" },
    { key: "晚间", label: "晚间 19:00–22:00", start: "19:00", end: "22:00" },
  ];

  function mountSubItemsEditor(slotId, initialItems = []) {
    const slot = document.getElementById(slotId);
    if (!slot) return { getItems: () => [] };
    let items = (Array.isArray(initialItems) ? initialItems : [])
      .map((x, idx) =>
        typeof x === "string"
          ? { id: `si_${Date.now()}_${idx}`, title: x.trim(), done: false }
          : { id: x.id || `si_${Date.now()}_${idx}`, title: String(x.title || "").trim(), done: Boolean(x.done) }
      )
      .filter((x) => x.title);

    const render = () => {
      slot.innerHTML = `
        <div class="subitems-editor">
          <div class="subitems-list">
            ${
              items.length
                ? items
                    .map(
                      (it, idx) => `
                  <div class="subitem-edit-row" data-si-idx="${idx}">
                    <input type="checkbox" class="subitem-edit-chk" ${it.done ? "checked" : ""} />
                    <input type="text" class="input subitem-edit-input" value="${escapeHtml(it.title)}" placeholder="输入待办事项…" />
                    <button type="button" class="task-icon-btn danger subitem-edit-del" title="移除" aria-label="移除">${TASK_ICONS.del}</button>
                  </div>`
                    )
                    .join("")
                : `<div class="subitems-empty">添加这个时段打算推进的几件事，时段结束后点选勾选即可低成本更新进展</div>`
            }
          </div>
          <div class="subitems-add-row">
            <input type="text" class="input subitem-new-input" placeholder="输入一件事项，回车或点「+ 添加」…" />
            <button type="button" class="btn btn-sm subitem-add-btn">+ 添加</button>
          </div>
        </div>
      `;

      slot.querySelectorAll(".subitem-edit-row").forEach((row) => {
        const idx = Number(row.dataset.siIdx);
        row.querySelector(".subitem-edit-chk").onchange = (e) => {
          if (items[idx]) items[idx].done = e.target.checked;
        };
        row.querySelector(".subitem-edit-input").oninput = (e) => {
          if (items[idx]) items[idx].title = e.target.value;
        };
        row.querySelector(".subitem-edit-del").onclick = () => {
          items.splice(idx, 1);
          render();
        };
      });

      const addInput = slot.querySelector(".subitem-new-input");
      const addAction = () => {
        const val = (addInput.value || "").trim();
        if (!val) return;
        items.push({ id: `si_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`, title: val, done: false });
        render();
        slot.querySelector(".subitem-new-input")?.focus();
      };
      slot.querySelector(".subitem-add-btn").onclick = addAction;
      addInput.onkeydown = (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          addAction();
        }
      };
    };

    render();
    return {
      getItems: () =>
        items
          .map((it) => ({ id: it.id, title: String(it.title || "").trim(), done: Boolean(it.done) }))
          .filter((it) => it.title),
    };
  }

  function openLooseCheckinModal(task) {
    const subs = Array.isArray(task.sub_items)
      ? task.sub_items.map((x) => ({ ...x }))
      : [];
    const slotText = `${task.time_slot_label ? task.time_slot_label + " · " : ""}${task.start_time || ""}${task.end_time ? "–" + task.end_time : ""}`;
    const quickTags = ["全部搞定", "推进大半", "临时被打断", "精力不足"];
    let selectedTag = "";

    openModal(`
      <div class="card-header">
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
          <h2 class="card-title">快速结算进展</h2>
          <span class="badge badge-loose">${escapeHtml(slotText || "松散时段")}</span>
        </div>
        ${CLOSE_ICON_BTN}
      </div>
      <div style="font-size:14px;font-weight:650;color:var(--text-strong);margin-bottom:10px">${escapeHtml(task.title)}</div>

      ${
        subs.length
          ? `
        <div class="field-label">勾选本时段已完成的事项（零打字，自动汇总进展）</div>
        <div class="loose-checkin-list" id="lc-sub-list">
          ${subs
            .map(
              (s, idx) => `
            <label class="loose-checkin-item ${s.done ? "is-done" : ""}" data-lc-idx="${idx}">
              <input type="checkbox" class="lc-chk" ${s.done ? "checked" : ""} />
              <span class="loose-checkin-text">${escapeHtml(s.title)}</span>
            </label>`
            )
            .join("")}
        </div>`
          : `<div class="subitems-empty" style="margin-bottom:12px">该松散时段未拆分子事项，直接点选下方状态标签即可快速结算。</div>`
      }

      <div class="form-group" style="margin-top:12px">
        <label class="field-label">一句话状态（点选即可）</label>
        <div class="quick-chips" id="lc-tag-row">
          ${quickTags.map((tg) => `<button type="button" class="chip-btn lc-tag-btn" data-lc-tag="${escapeHtml(tg)}">${escapeHtml(tg)}</button>`).join("")}
        </div>
      </div>

      <div class="form-group">
        <label class="field-label">补充备注（可选）</label>
        <input id="lc-note" class="input" placeholder="留空也可以，系统会根据勾选自动生成进展记录…" />
      </div>

      <label id="lc-carry-row" style="display:flex;align-items:center;gap:8px;font-size:13px;color:var(--text-strong);margin-bottom:16px;cursor:pointer">
        <input type="checkbox" id="lc-carry" ${subs.some((s) => !s.done) ? "checked" : ""} />
        <span>未完成项自动顺延到明天同一时段</span>
      </label>

      <div class="form-row" style="justify-content:flex-end">
        <button type="button" class="btn" id="lc-cancel">稍后</button>
        <button type="button" class="btn btn-primary" id="lc-submit">完成结算</button>
      </div>
    `);

    const carryRow = document.getElementById("lc-carry-row");
    const carryChk = document.getElementById("lc-carry");
    const syncCarryVisibility = () => {
      const hasUnfinished = subs.some((s) => !s.done);
      if (carryRow) carryRow.style.display = subs.length && hasUnfinished ? "flex" : "none";
      if (!hasUnfinished && carryChk) carryChk.checked = false;
    };
    syncCarryVisibility();

    document.querySelectorAll("#lc-sub-list .loose-checkin-item").forEach((row) => {
      const idx = Number(row.dataset.lcIdx);
      const chk = row.querySelector(".lc-chk");
      chk.onchange = () => {
        subs[idx].done = chk.checked;
        row.classList.toggle("is-done", chk.checked);
        syncCarryVisibility();
      };
    });

    document.querySelectorAll(".lc-tag-btn").forEach((btn) => {
      btn.onclick = () => {
        const tg = btn.dataset.lcTag;
        selectedTag = selectedTag === tg ? "" : tg;
        document.querySelectorAll(".lc-tag-btn").forEach((b) => b.classList.toggle("active", b.dataset.lcTag === selectedTag));
        if (selectedTag === "全部搞定" && subs.length) {
          subs.forEach((s) => { s.done = true; });
          document.querySelectorAll("#lc-sub-list .loose-checkin-item").forEach((r) => {
            r.classList.add("is-done");
            const c = r.querySelector(".lc-chk");
            if (c) c.checked = true;
          });
          syncCarryVisibility();
        }
      };
    });

    document.getElementById("m-close").onclick = closeModal;
    document.getElementById("lc-cancel").onclick = closeModal;
    document.getElementById("lc-submit").onclick = async () => {
      const submitBtn = document.getElementById("lc-submit");
      submitBtn.disabled = true;
      submitBtn.textContent = "结算中…";
      try {
        const res = await request(`/api/tasks/${task.id}/loose-checkin`, {
          method: "POST",
          body: JSON.stringify({
            sub_items: subs,
            quick_tag: selectedTag,
            note: (document.getElementById("lc-note")?.value || "").trim(),
            carry_over_unfinished: Boolean(carryChk && carryChk.checked && subs.some((s) => !s.done)),
          }),
        });
        closeModal();
        toast(
          res && res.carried_task
            ? "进展已结算，未完成项已自动排到明天同一时段"
            : "本时段进展已结算",
          "success"
        );
        if (res && res.task && (res.task.status === "done" || res.task.status === "deferred_done")) {
          await playFocusTicketTearAnimation(task.id);
        }
        renderTodayView();
      } catch (err) {
        toast(err.message, "error");
        submitBtn.disabled = false;
        submitBtn.textContent = "完成结算";
      }
    };
  }

  function packTimelineClusters(timed, toMins) {
    const enriched = timed
      .map((t) => {
        const sMin = toMins(t.start_time) ?? 0;
        const dur = Math.max(15, Number(t.duration_minutes || 45));
        const rawEnd = toMins(t.end_time);
        const eMin = rawEnd !== null && rawEnd > sMin ? rawEnd : sMin + dur;
        return { task: t, sMin, eMin, dur: Math.max(15, eMin - sMin) };
      })
      .sort((a, b) => a.sMin - b.sMin || b.eMin - a.eMin);

    const clusters = [];
    for (const item of enriched) {
      const last = clusters[clusters.length - 1];
      if (!last || item.sMin >= last.end) {
        clusters.push({ start: item.sMin, end: item.eMin, items: [item] });
      } else {
        last.items.push(item);
        last.end = Math.max(last.end, item.eMin);
      }
    }

    // Greedy interval column packing inside each overlapping cluster
    clusters.forEach((cluster) => {
      const colEnds = [];
      const columns = [];
      cluster.items.forEach((item) => {
        let placedCol = -1;
        for (let c = 0; c < colEnds.length; c++) {
          if (colEnds[c] <= item.sMin) {
            placedCol = c;
            break;
          }
        }
        if (placedCol === -1) {
          placedCol = colEnds.length;
          colEnds.push(item.eMin);
          columns.push([]);
        } else {
          colEnds[placedCol] = item.eMin;
        }
        item.col = placedCol;
        columns[placedCol].push(item);
      });
      cluster.totalCols = Math.max(1, columns.length);
      cluster.columns = columns;
    });

    return clusters;
  }

  function renderScheduleTimelineHtml(tasks) {
    const toMins = (hhmm) => {
      if (!hhmm || !hhmm.includes(":")) return null;
      const [h, m] = hhmm.split(":").map(Number);
      return Number.isNaN(h) || Number.isNaN(m) ? null : h * 60 + m;
    };
    const minsToHHMM = (mins) => {
      const clamped = Math.max(0, Math.min(1439, Math.round(mins)));
      return `${String(Math.floor(clamped / 60)).padStart(2, "0")}:${String(clamped % 60).padStart(2, "0")}`;
    };
    const untimed = tasks.filter((t) => !t.start_time || t.plan_level === "month" || t.plan_level === "year");
    const timed = tasks
      .filter((t) => t.start_time && t.plan_level !== "month" && t.plan_level !== "year")
      .slice()
      .sort((a, b) => (toMins(a.start_time) ?? 9999) - (toMins(b.start_time) ?? 9999));

    const isToday = state.selectedDate === todayStr(0);
    const nowDt = new Date();
    const nowMins = nowDt.getHours() * 60 + nowDt.getMinutes();
    const nowLabel = `${String(nowDt.getHours()).padStart(2, "0")}:${String(nowDt.getMinutes()).padStart(2, "0")}`;
    const lunchStartM = toMins((state.appSettings && state.appSettings.lunch_start) || "12:00") ?? 720;
    const lunchEndM = toMins((state.appSettings && state.appSettings.lunch_end) || "13:30") ?? 810;
    const eveStartM = toMins((state.appSettings && state.appSettings.evening_break_start) || "18:00") ?? 1080;
    const eveEndM = toMins((state.appSettings && state.appSettings.evening_break_end) || "19:30") ?? 1170;

    const nowFloatingHtml = isToday
      ? `
      <div class="tl-now-floating" id="tl-now-floating" aria-label="当前时间指示线">
        <div class="tl-now-axis-dot">${renderTimelineMarkerSvg(14, "now")}</div>
        <div class="tl-now-hairline"></div>
        <div class="tl-now-right-tag">
          <span class="tl-now-arrow" aria-hidden="true"></span>
          <span class="tl-now-badge">现在 ${nowLabel}</span>
        </div>
      </div>`
      : "";

    let html = "";
    if (untimed.length) {
      html += `
        <div class="tl-allday-group">
          <div class="tl-section-label">全天待办 / 截止事项 (${untimed.length})</div>
          <div class="tl-allday-list">${untimed.map((t) => renderTaskRow(t)).join("")}</div>
        </div>`;
    }

    if (!timed.length) {
      return html + (isToday ? `<div class="tl-track has-now-rail" data-is-today="1" style="min-height:36px">${nowFloatingHtml}</div>` : "");
    }

    const clusters = packTimelineClusters(timed, toMins);
    const itemsHtml = [];

    clusters.forEach((cluster, cIdx) => {
      // Insert free-gap divider between consecutive clusters when gap >= 30m
      if (cIdx > 0) {
        const prev = clusters[cIdx - 1];
        const gap = cluster.start - prev.end;
        if (gap >= 30) {
          const isLunch = prev.end <= lunchEndM && cluster.start >= lunchStartM && Math.min(cluster.start, lunchEndM) - Math.max(prev.end, lunchStartM) >= 30;
          const isEveningBreak = !isLunch && prev.end <= eveEndM && cluster.start >= eveStartM && Math.min(cluster.start, eveEndM) - Math.max(prev.end, eveStartM) >= 30;
          const prevEndStr = minsToHHMM(prev.end);
          const nextStartStr = minsToHHMM(cluster.start);
          const durText = gap >= 60 ? `${(gap / 60).toFixed(gap % 60 === 0 ? 0 : 1)}h` : `${gap}m`;
          const suggestDur = Math.min(60, gap);
          const suggestEnd = window.NotionPickers.addMinutesHM(prevEndStr, suggestDur);
          itemsHtml.push(`
            <div class="tl-gap-row" data-start-min="${prev.end}" data-end-min="${cluster.start}">
              <div class="tl-time-col tl-gap-time">${escapeHtml(prevEndStr)}–${escapeHtml(nextStartStr)}</div>
              <div class="tl-axis-col"><span class="tl-gap-dot">${renderTimelineMarkerSvg(10, "gap")}</span></div>
              <div class="tl-gap-card">
                <span>${isLunch ? "午休 / 空闲时段" : isEveningBreak ? "晚休 / 空闲时段" : "空闲时段"} · ${durText}</span>
                <button type="button" class="tl-gap-btn" data-start="${escapeHtml(prevEndStr)}" data-end="${escapeHtml(suggestEnd)}" data-dur="${suggestDur}">+ 在此安排</button>
              </div>
            </div>
          `);
        }
      }

      if (cluster.totalCols === 1) {
        const entry = cluster.items[0];
        const t = entry.task;
        const durLabel = entry.dur >= 60 ? `${(entry.dur / 60).toFixed(entry.dur % 60 === 0 ? 0 : 1)}h` : `${entry.dur}m`;
        const isActiveNow = isToday && nowMins >= entry.sMin && nowMins <= entry.eMin && t.status !== "done" && t.status !== "deferred_done";
        itemsHtml.push(`
          <div class="tl-item ${isActiveNow ? "is-now-slot" : ""} status-${t.status}" data-start-min="${entry.sMin}" data-end-min="${entry.eMin}">
            <div class="tl-time-col">
              <span class="tl-start">${escapeHtml(t.start_time)}</span>
              <span class="tl-end">${escapeHtml(t.end_time || "")}</span>
              <span class="tl-dur">${durLabel}</span>
            </div>
            <div class="tl-axis-col">
              <span class="tl-node status-${t.status} ${isActiveNow ? "is-pulsing" : ""}">${renderTimelineMarkerSvg(16, "node")}</span>
            </div>
            <div class="tl-card-col">
              ${renderTaskRow(t)}
            </div>
          </div>
        `);
      } else {
        // Multi-column concurrent time-block cluster
        const cStartStr = minsToHHMM(cluster.start);
        const cEndStr = minsToHHMM(cluster.end);
        const cDur = Math.max(15, cluster.end - cluster.start);
        const cDurLabel = cDur >= 60 ? `${(cDur / 60).toFixed(cDur % 60 === 0 ? 0 : 1)}h` : `${cDur}m`;
        const isClusterNow =
          isToday &&
          nowMins >= cluster.start &&
          nowMins <= cluster.end &&
          cluster.items.some((x) => x.task.status !== "done" && x.task.status !== "deferred_done");

        const pxPerMin = 0.85;
        const lanesHtml = cluster.columns
          .map((colItems) => {
            let cursorMin = cluster.start;
            const colCards = colItems
              .map((entry) => {
                const gapAbove = Math.max(0, entry.sMin - cursorMin);
                const marginTopPx = Math.min(72, Math.round(gapAbove * pxPerMin));
                cursorMin = entry.eMin;
                return `<div class="tl-col-card-wrap" style="${marginTopPx > 0 ? `margin-top:${marginTopPx}px` : ""}">${renderTaskRow(entry.task, { compact: true })}</div>`;
              })
              .join("");
            return `<div class="tl-col-lane">${colCards}</div>`;
          })
          .join("");

        itemsHtml.push(`
          <div class="tl-item is-multi-col ${isClusterNow ? "is-now-slot" : ""}" data-start-min="${cluster.start}" data-end-min="${cluster.end}">
            <div class="tl-time-col">
              <span class="tl-start">${escapeHtml(cStartStr)}</span>
              <span class="tl-end">${escapeHtml(cEndStr)}</span>
              <span class="tl-dur">${cDurLabel}</span>
              <span class="tl-overlap-pill">并行 ${cluster.items.length} 项</span>
            </div>
            <div class="tl-axis-col">
              <span class="tl-node status-in_progress ${isClusterNow ? "is-pulsing" : ""}">${renderTimelineMarkerSvg(16, "node")}</span>
            </div>
            <div class="tl-card-col">
              <div class="tl-overlap-grid" style="--tl-cols:${cluster.totalCols}">${lanesHtml}</div>
            </div>
          </div>
        `);
      }
    });

    html += `<div class="tl-track ${isToday ? "has-now-rail" : ""}" data-is-today="${isToday ? "1" : "0"}">${itemsHtml.join("")}${nowFloatingHtml}</div>`;
    return html;
  }

  function renderTaskRow(t, opts = {}) {
    const isCompact = Boolean(opts && opts.compact);
    const isLoose = t.schedule_mode === "loose";
    const subItems = Array.isArray(t.sub_items) ? t.sub_items : [];
    const isDdl = t.plan_level === "year" || t.plan_level === "month";
    const timeLabel = isDdl
      ? `截止 ${t.scheduled_date ? t.scheduled_date.slice(5) : "待定"}`
      : t.start_time
      ? `${isLoose && t.time_slot_label ? t.time_slot_label + " " : ""}${t.start_time}${t.end_time ? "–" + t.end_time : ""}`
      : isLoose && t.time_slot_label
      ? `${t.time_slot_label} · 松散时段`
      : `全天 · ${t.duration_minutes}m`;
    const ddlTag =
      t.plan_level === "year"
        ? `<span class="badge badge-draft">年度 DDL</span>`
        : t.plan_level === "month"
        ? `<span class="badge badge-draft">月度 DDL</span>`
        : "";
    const recurTag = t.recurrence_rule
      ? `<span class="badge badge-recur" title="周期性日程：${escapeHtml(RECURRENCE_LABELS[t.recurrence_rule] || t.recurrence_rule)}">↻ ${escapeHtml(RECURRENCE_LABELS[t.recurrence_rule] || t.recurrence_rule)}</span>`
      : "";
    const looseTag = isLoose
      ? `<span class="badge badge-loose">松散时段</span>`
      : "";
    let remindTag = "";
    if (t.remind_at) {
      if (t.reminder_sent_at) {
        remindTag = `<span class="badge badge-P2" title="已于 ${escapeHtml(t.remind_at)} 推送提醒">已提醒</span>`;
      } else {
        const shortRemind =
          t.scheduled_date && t.remind_at.startsWith(t.scheduled_date)
            ? t.remind_at.slice(11, 16)
            : t.remind_at.slice(5, 16);
        remindTag = `<span class="badge badge-draft" title="将于 ${escapeHtml(t.remind_at)} 推送提醒">${escapeHtml(shortRemind)}</span>`;
      }
    }
    const lockTag = t.is_locked ? `<span class="badge badge-P2">已锁定</span>` : "";
    let statusTag = "";
    if (t.status === "deferred" && t.defer_reason) {
      statusTag = `<span class="badge badge-deferred">顺延: ${escapeHtml(t.defer_reason)}</span>`;
    } else if (t.status === "deferred_done" && t.completed_at) {
      const shortComp =
        t.scheduled_date && t.completed_at.startsWith(t.scheduled_date)
          ? t.completed_at.slice(11, 16)
          : t.completed_at.slice(5, 16);
      statusTag = `<span class="badge badge-deferred_done" title="实际完成时间：${escapeHtml(t.completed_at)}">✓ 完成于 ${escapeHtml(shortComp)}</span>`;
    }
    const notionTag = t.notion_page_id
      ? `<span class="badge badge-done" title="${isDdl ? "已同步 Notion 年月 DDL 库" : "已同步 Notion Calendar"}">${isDdl ? "Notion DDL" : "Notion"}</span>`
      : "";
    const needsProgress = PROGRESS_REQUIRED_STATUSES.has(t.status);
    const hasProgress = Boolean((t.progress_note || "").trim());
    const backfillChip =
      needsProgress && !hasProgress
        ? `<button type="button" class="btn-backfill-progress" title="该日程尚未记录进展，点击补录以用于复盘与 OKR 评估">补录进展</button>`
        : "";
    const isLooseEndPassed = (() => {
      if (!isLoose || t.status === "done" || t.status === "deferred_done") return false;
      if (t.scheduled_date !== todayStr(0) || !t.end_time) return false;
      const [eh, em] = t.end_time.split(":").map(Number);
      if (Number.isNaN(eh) || Number.isNaN(em)) return false;
      const now = new Date();
      return now.getHours() * 60 + now.getMinutes() >= eh * 60 + em;
    })();
    const looseCheckinBtn = isLoose
      ? `<button type="button" class="btn-loose-checkin ${isLooseEndPassed ? "is-due" : ""}" title="低思考成本快速勾选更新本时段进展">${isLooseEndPassed ? "时段结束 · 快速结算" : "快速结算"}</button>`
      : "";
    const looseSubBlock =
      isLoose && subItems.length
        ? (() => {
            const doneCnt = subItems.filter((s) => s.done).length;
            return `
              <div class="loose-sub-box">
                <div class="loose-sub-head">
                  <span>本时段待办 (${doneCnt}/${subItems.length})</span>
                </div>
                <div class="loose-sub-list">
                  ${subItems
                    .map(
                      (s) => `
                    <label class="loose-sub-row ${s.done ? "is-done" : ""}" data-sub-id="${escapeHtml(s.id)}">
                      <input type="checkbox" class="loose-sub-chk" ${s.done ? "checked" : ""} />
                      <span>${escapeHtml(s.title)}</span>
                    </label>`
                    )
                    .join("")}
                </div>
              </div>`;
          })()
        : "";
    const descBlock = t.description
      ? `<div class="task-clamp-box task-desc-box">
          <div class="task-desc-inline clamp-3">${escapeHtml(t.description)}</div>
          <button type="button" class="btn-toggle-clamp hidden">展开全文 ▾</button>
        </div>`
      : "";
    const progressNoteBlock = hasProgress
      ? `<div class="task-progress-note">
          <div class="task-progress-note-head">
            <span class="task-progress-note-label">进展</span>
            <button type="button" class="task-progress-edit-btn btn-progress-note" title="编辑进展记录" aria-label="编辑进展记录">${TASK_ICONS.edit}</button>
          </div>
          <div class="task-clamp-box">
            <div class="task-progress-note-text clamp-3">${escapeHtml(t.progress_note)}</div>
            <button type="button" class="btn-toggle-clamp hidden">展开全文 ▾</button>
          </div>
        </div>`
      : "";
    const isCompletedStatus = t.status === "done" || t.status === "deferred_done";
    const progressActionBtn =
      needsProgress && !isCompletedStatus
        ? `<button type="button" class="task-icon-btn ${!hasProgress ? "is-highlight" : ""} btn-progress-note-action" title="${hasProgress ? "编辑日程进展" : "补录日程进展"}" aria-label="${hasProgress ? "编辑日程进展" : "补录日程进展"}">${TASK_ICONS.progress}</button>`
        : "";
    const statusOpts = renderTaskStatusOptionsHtml(t.status);
    const rowStateCls =
      t.status === "done" || t.status === "deferred_done"
        ? "done"
        : t.status === "in_progress"
        ? "is-in-progress"
        : t.status === "interrupted"
        ? "is-interrupted"
        : t.status === "expired"
        ? "is-expired"
        : "";
    const linkedGoal = t.goal_id ? state.goals.find((g) => g.id === t.goal_id) : null;
    const { tag: parsedGoalTag, title: displayTitle } = splitTaskTagAndTitle(t.title, (linkedGoal && linkedGoal.tag) || t.goal_tag || "");
    const actualTimePill = window.ClothoExecutionLogsUI ? window.ClothoExecutionLogsUI.renderTaskActualBadge(t) : "";
    const goalTagPill = parsedGoalTag
      ? `<span class="task-goal-tag-pill" title="关联目标标签：${escapeHtml(parsedGoalTag)}">${escapeHtml(parsedGoalTag)}</span>`
      : "";
    return `
      <div class="task-item ${rowStateCls} ${isCompact ? "is-compact-col" : ""} ${isLoose ? "is-loose-task" : ""}" data-task-id="${t.id}">
        <button type="button" class="task-time task-time-btn btn-edit-task-time" title="点击手动修改时间与提醒">
          <span>${escapeHtml(timeLabel)}</span>
          <span class="time-edit-hint">✎</span>
        </button>
        <div class="task-body btn-edit-task-body" title="点击编辑日程标题、状态、优先级、描述、时间与提醒">
          <div class="task-head-line">
            <span class="task-title">${escapeHtml(displayTitle)}</span>
            <div class="task-props">
              <span class="badge badge-${t.priority}">${t.priority}</span>
              ${actualTimePill}
              ${recurTag}
              ${looseTag}
              ${looseCheckinBtn}
              ${backfillChip}
              ${ddlTag}
              ${remindTag}
              ${lockTag}
              ${statusTag}
              ${notionTag}
            </div>
          </div>
          ${looseSubBlock}
          ${descBlock}
          ${progressNoteBlock}
        </div>
        <div class="task-actions">
          ${goalTagPill}
          <select class="task-status-select status-${t.status}" title="切换日程状态（完成 / 被打断 / 延期时需记录进展）" aria-label="日程状态">${statusOpts}</select>
          <div class="task-icon-row">
            ${progressActionBtn}
            <button type="button" class="task-icon-btn ${Number(t.execution_logs_count || 0) > 0 ? "is-active" : ""} btn-exec-log-task" title="记录实际执行时间（支持多时间段与补录过去时间）" aria-label="记录实际执行时间">${TASK_ICONS.execLog}</button>
            ${t.status === "deferred" ? `<button type="button" class="task-icon-btn btn-undefer-task" title="取消顺延，恢复为待办日程" aria-label="取消顺延">${TASK_ICONS.undefer}</button>` : ""}
            <button type="button" class="task-icon-btn btn-edit-task" title="编辑日程" aria-label="编辑日程">${TASK_ICONS.edit}</button>
            <button type="button" class="task-icon-btn ${t.is_locked ? "is-active" : ""} btn-lock-task" title="${t.is_locked ? "解锁时段" : "锁定时段（重排不移动）"}" aria-label="${t.is_locked ? "解锁时段" : "锁定时段"}">${t.is_locked ? TASK_ICONS.lockClosed : TASK_ICONS.lockOpen}</button>
            <button type="button" class="task-icon-btn btn-defer-task" title="顺延并记录进展" aria-label="顺延">${TASK_ICONS.defer}</button>
            <button type="button" class="task-icon-btn danger btn-del-task" title="废弃日程" aria-label="废弃日程">${TASK_ICONS.del}</button>
          </div>
        </div>
      </div>
    `;
  }

  function bindTaskRowEvents() {
    document.querySelectorAll(".task-item").forEach((row) => {
      const id = row.dataset.taskId;
      const task = state.tasks.find((x) => x.id === id);
      if (!task) return;

      row.querySelector(".btn-edit-task-time").onclick = () => openEditTaskModal(task);
      row.querySelector(".btn-edit-task-body").onclick = () => openEditTaskModal(task);
      row.querySelector(".btn-edit-task").onclick = () => openEditTaskModal(task);
      row.querySelectorAll(".btn-exec-log-task").forEach((execBtn) => {
        execBtn.onclick = (e) => {
          e.stopPropagation();
          if (window.ClothoExecutionLogsUI) {
            window.ClothoExecutionLogsUI.openExecutionLogModal(task, {
              onChanged: () => renderTodayView(),
            });
          }
        };
      });

      const backfillBtn = row.querySelector(".btn-backfill-progress");
      if (backfillBtn) {
        backfillBtn.onclick = (e) => {
          e.stopPropagation();
          openProgressNoteModal(task, task.status, { isBackfill: true });
        };
      }
      const looseCheckinBtn = row.querySelector(".btn-loose-checkin");
      if (looseCheckinBtn) {
        looseCheckinBtn.onclick = (e) => {
          e.stopPropagation();
          openLooseCheckinModal(task);
        };
      }
      const looseSubBox = row.querySelector(".loose-sub-box");
      if (looseSubBox) {
        looseSubBox.onclick = (e) => e.stopPropagation();
        looseSubBox.querySelectorAll(".loose-sub-row").forEach((sRow) => {
          const chk = sRow.querySelector(".loose-sub-chk");
          const subId = sRow.dataset.subId;
          if (!chk || !subId) return;
          chk.onchange = async (e) => {
            e.stopPropagation();
            const nextSubs = (Array.isArray(task.sub_items) ? task.sub_items : []).map((s) =>
              s.id === subId ? { ...s, done: chk.checked } : s
            );
            sRow.classList.toggle("is-done", chk.checked);
            try {
              const allDone = nextSubs.length > 0 && nextSubs.every((s) => s.done);
              const doneCnt = nextSubs.filter((s) => s.done).length;
              const autoNote = `完成 ${doneCnt}/${nextSubs.length} 项` + (doneCnt ? `：${nextSubs.filter((s) => s.done).map((s) => s.title).join("、")}` : "");
              await request(`/api/tasks/${id}`, {
                method: "PATCH",
                body: JSON.stringify({
                  sub_items: nextSubs,
                  progress_note: autoNote,
                  status: allDone ? "done" : doneCnt > 0 && task.status === "todo" ? "in_progress" : task.status,
                }),
              });
              renderTodayView();
            } catch (err) {
              toast(err.message, "error");
            }
          };
        });
      }
      const progressEditBtn = row.querySelector(".btn-progress-note");
      if (progressEditBtn) {
        progressEditBtn.onclick = (e) => {
          e.stopPropagation();
          openProgressNoteModal(task, task.status, { isBackfill: true });
        };
      }
      const progressContainer = row.querySelector(".task-progress-note");
      if (progressContainer) {
        progressContainer.onclick = (e) => e.stopPropagation();
      }
      const progressAction = row.querySelector(".btn-progress-note-action");
      if (progressAction) {
        progressAction.onclick = (e) => {
          e.stopPropagation();
          openProgressNoteModal(task, task.status, { isBackfill: true });
        };
      }

      // 3-line auto-collapse toggle for long description & progress note
      row.querySelectorAll(".task-clamp-box").forEach((box) => {
        const textEl = box.querySelector(".clamp-3");
        const toggleBtn = box.querySelector(".btn-toggle-clamp");
        if (!textEl || !toggleBtn) return;
        toggleBtn.onclick = (e) => {
          e.stopPropagation();
          const expanded = textEl.classList.toggle("is-expanded");
          toggleBtn.textContent = expanded ? "收起 ▴" : "展开全文 ▾";
          if (state.scheduleViewMode === "timeline") {
            requestAnimationFrame(updateTimelineNowIndicator);
          }
        };
      });

      const statusSel = row.querySelector(".task-status-select");
      if (statusSel) {
        statusSel.onclick = (e) => e.stopPropagation();
        statusSel.onchange = async (e) => {
          e.stopPropagation();
          const newStatus = e.target.value;
          if (PROGRESS_REQUIRED_STATUSES.has(newStatus) && newStatus !== task.status) {
            openProgressNoteModal(task, newStatus, {
              onCancel: () => {
                statusSel.value = task.status;
              },
            });
            return;
          }
          try {
            const res = await request(`/api/tasks/${id}`, {
              method: "PATCH",
              body: JSON.stringify({ status: newStatus, sync_notion: true }),
            });
            if (res.notion_warning) {
              toast(`状态已切换为「${TASK_STATUS_CN[newStatus] || newStatus}」，但 Notion 同步失败：${res.notion_warning}`, "error");
            } else {
              toast(`状态已切换为「${TASK_STATUS_CN[newStatus] || newStatus}」${res.notion_synced ? "并同步 Notion" : ""}`, "success");
            }
            renderTodayView();
          } catch (err) {
            statusSel.value = task.status;
            toast(err.message, "error");
          }
        };
      }

      row.querySelector(".btn-lock-task").onclick = async () => {
        try {
          await request(`/api/tasks/${id}`, {
            method: "PATCH",
            body: JSON.stringify({ is_locked: !task.is_locked }),
          });
          toast(task.is_locked ? "已解锁该时间块" : "已锁定该时间块，重排不会移动");
          renderTodayView();
        } catch (err) { toast(err.message, "error"); }
      };

      row.querySelector(".btn-defer-task").onclick = () => {
        openProgressNoteModal(task, "deferred", { withDeferDate: true });
      };

      const undeferBtn = row.querySelector(".btn-undefer-task");
      if (undeferBtn) {
        undeferBtn.onclick = async () => {
          try {
            const res = await request(`/api/tasks/${id}`, {
              method: "PATCH",
              body: JSON.stringify({
                status: "todo",
                defer_reason: "",
                scheduled_date: state.selectedDate || task.scheduled_date,
                sync_notion: true,
              }),
            });
            if (res.notion_warning) {
              toast(`已取消顺延，但 Notion 同步失败：${res.notion_warning}`, "error");
            } else {
              toast(`已取消顺延，恢复为待办${res.notion_synced ? "并同步 Notion" : ""}`, "success");
            }
            renderTodayView();
          } catch (err) {
            toast(err.message, "error");
          }
        };
      }

      row.querySelector(".btn-del-task").onclick = async () => {
        const isRecurring = Boolean(task.recurrence_rule && task.recurrence_series_id);
        const ok = await showConfirmDialog({
          title: isRecurring ? "确认废弃该周期性日程？" : "确认废弃该日程任务？",
          message: isRecurring
            ? `任务「${task.title}」属于周期性日程（${RECURRENCE_LABELS[task.recurrence_rule] || task.recurrence_rule}），确认将同时停止后续重复生成并移入废弃箱？`
            : `任务「${task.title}」将被移入废弃箱。`,
          detail: "废弃数据默认保留 14 天，期间可前往「废弃箱」随时一键还原，超期后系统将自动清理。",
          confirmText: isRecurring ? "停止重复并废弃" : "确认废弃",
          danger: true,
        });
        if (!ok) return;
        try {
          const url = isRecurring ? `/api/tasks/${id}?delete_series=true` : `/api/tasks/${id}`;
          const res = await request(url, { method: "DELETE" });
          const days = (res && res.retention_days) || 14;
          toast(`任务已废弃（可在「废弃箱」还原，${days} 天后自动清理）`, "success");
          renderTodayView();
        } catch (err) { toast(err.message, "error"); }
      };
    });

    // Measure after layout paint so only genuinely >3-line texts show "展开全文"
    requestAnimationFrame(() => {
      document.querySelectorAll(".task-clamp-box").forEach((box) => {
        const textEl = box.querySelector(".clamp-3");
        const toggleBtn = box.querySelector(".btn-toggle-clamp");
        if (!textEl || !toggleBtn) return;
        if (textEl.scrollHeight > textEl.clientHeight + 2) {
          toggleBtn.classList.remove("hidden");
        } else {
          toggleBtn.classList.add("hidden");
        }
      });
    });
  }

  function mountReminderWidget(containerId, opts) {
    const wrap = document.getElementById(containerId);
    if (!wrap) return { refreshPreview: () => {}, getPayload: () => ({}) };

    const PRESETS = [
      { key: "none", label: "不提醒" },
      { key: "15", label: "提前 15m" },
      { key: "30", label: "提前 30m" },
      { key: "60", label: "提前 60m" },
      { key: "720", label: "提前半天" },
      { key: "1440", label: "提前 1 天" },
      { key: "4320", label: "提前 3 天" },
      { key: "custom", label: "自定义时间" },
    ];
    const presetKeys = new Set(["15", "30", "60", "720", "1440", "4320"]);

    let mode = "none";
    if (opts.initialRemindBefore !== null && opts.initialRemindBefore !== undefined && opts.initialRemindBefore !== "") {
      const k = String(opts.initialRemindBefore);
      mode = presetKeys.has(k) ? k : "custom";
    } else if (opts.initialRemindAt) {
      mode = "custom";
    }

    const initCustomDate = opts.initialRemindAt ? opts.initialRemindAt.slice(0, 10) : (opts.getDate() || todayStr(0));
    const initCustomTime = opts.initialRemindAt && opts.initialRemindAt.length >= 16 ? opts.initialRemindAt.slice(11, 16) : "09:00";

    const prefix = opts.prefix || "rem";
    wrap.innerHTML = `
      <div class="form-group">
        <label class="field-label">推送提醒（到点通过 Bark / Webhook / 应用内通知推送）</label>
        <div class="quick-chips" id="${prefix}-chips" style="margin-bottom:8px">
          ${PRESETS.map((p) => `<button type="button" class="chip-btn ${mode === p.key ? "active" : ""}" data-rem="${p.key}">${p.label}</button>`).join("")}
        </div>
        <div id="${prefix}-custom-row" class="form-row" style="${mode === "custom" ? "" : "display:none"};margin-bottom:6px">
          <div style="flex:1;min-width:150px" id="${prefix}-cdate-slot"></div>
          <div style="width:120px" id="${prefix}-ctime-slot"></div>
        </div>
        <div id="${prefix}-preview" style="font-size:12px;color:var(--text-muted)"></div>
      </div>
    `;

    const cDatePicker = window.NotionPickers.mountDatePicker(`${prefix}-cdate-slot`, {
      id: `${prefix}-cdate`,
      value: initCustomDate,
      compact: true,
      onChange: () => refreshPreview(),
    });
    const cTimePicker = window.NotionPickers.mountTimePicker(`${prefix}-ctime-slot`, {
      id: `${prefix}-ctime`,
      value: initCustomTime,
      compact: true,
      quickTimes: ["08:30", "09:00", "12:00", "14:00", "18:00", "21:00"],
      onChange: () => refreshPreview(),
    });

    const computePreviewStr = (mins) => {
      const dStr = opts.getDate();
      if (!dStr) return "";
      const tStr = opts.getStartTime() || "09:00";
      const [y, m, d] = dStr.split("-").map(Number);
      const [hh, mm] = tStr.split(":").map(Number);
      const dt = new Date(y, (m || 1) - 1, d || 1, hh || 0, mm || 0, 0);
      dt.setMinutes(dt.getMinutes() - mins);
      const pad = (n) => String(n).padStart(2, "0");
      return `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())} ${pad(dt.getHours())}:${pad(dt.getMinutes())}`;
    };

    const previewEl = document.getElementById(`${prefix}-preview`);
    const customRow = document.getElementById(`${prefix}-custom-row`);

    const refreshPreview = () => {
      if (mode === "none") {
        previewEl.textContent = "未开启推送提醒";
      } else if (mode === "custom") {
        previewEl.textContent = `将于 ${cDatePicker.getValue()} ${cTimePicker.getValue()} 推送提醒`;
      } else {
        const atStr = computePreviewStr(Number(mode));
        const baseHint = opts.getStartTime() ? "" : "（全天/DDL 默认以当日 09:00 为基准）";
        previewEl.textContent = atStr ? `预计于 ${atStr} 推送提醒${baseHint}` : "请先选择日程日期";
      }
    };

    wrap.querySelectorAll(`[data-rem]`).forEach((btn) => {
      btn.onclick = () => {
        mode = btn.dataset.rem;
        wrap.querySelectorAll(`[data-rem]`).forEach((b) => b.classList.toggle("active", b.dataset.rem === mode));
        customRow.style.display = mode === "custom" ? "" : "none";
        refreshPreview();
      };
    });

    refreshPreview();

    return {
      refreshPreview,
      getPayload: () => {
        if (mode === "none") {
          return { clear_reminder: true, remind_before_minutes: null, remind_at: "" };
        }
        if (mode === "custom") {
          return {
            clear_reminder: false,
            remind_before_minutes: null,
            remind_at: `${cDatePicker.getValue()} ${cTimePicker.getValue()}`,
          };
        }
        return {
          clear_reminder: false,
          remind_before_minutes: Number(mode),
          remind_at: "",
        };
      },
    };
  }

  const RECURRENCE_BTN_OPTIONS = [
    { value: "", label: "不重复" },
    { value: "daily", label: "每天" },
    { value: "weekdays", label: "工作日" },
    { value: "weekends", label: "每周末" },
    { value: "weekly", label: "每周" },
  ];

  function buildThirdPartySyncItems(task = null) {
    const s = state.appSettings || {};
    const nc = s.notion_config || state.notionConfig || {};
    const oc = s.obsidian_config || {};
    const ac = s.apple_calendar_config || {};

    const notionReady = Boolean(nc.enabled && nc.has_token && (nc.tasks_db_id || nc.parent_page_id));
    const obsidianReady = Boolean(oc.enabled && (oc.vault_path || oc.vault_name));
    const appleReady = Boolean(
      ac.enabled &&
        (ac.mode === "ics_feed" || ac.mode === "both" || (ac.caldav_username && ac.has_caldav_password))
    );

    const needTip =
      (window.ClothoI18n && window.ClothoI18n.t("task.syncNeedConfig")) ||
      "未配置：请先前往「系统设置 → 生态联动」完成连接配置";
    const okBadge = (window.ClothoI18n && window.ClothoI18n.t("common.configured")) || "已配置";
    const offBadge = (window.ClothoI18n && window.ClothoI18n.t("common.unconfigured")) || "未配置";

    return [
      {
        value: "notion",
        label: "Notion",
        checked: notionReady && (nc.auto_sync !== false || Boolean(task && task.notion_page_id)),
        disabled: !notionReady,
        badge: notionReady ? okBadge : offBadge,
        hint: notionReady ? "保存后同步更新至 Notion 日程库" : needTip,
      },
      {
        value: "obsidian",
        label: "Obsidian",
        checked: obsidianReady && Boolean(oc.auto_sync),
        disabled: !obsidianReady,
        badge: obsidianReady ? okBadge : offBadge,
        hint: obsidianReady ? "保存后同步写入 Obsidian 每日笔记" : needTip,
      },
      {
        value: "apple_calendar",
        label: "苹果日历",
        checked: appleReady,
        disabled: !appleReady,
        badge: appleReady ? okBadge : offBadge,
        hint: appleReady ? "保存后立即同步更新苹果日历订阅源" : needTip,
      },
    ];
  }

  function notifyGrowthEvents(ev) {
    if (!ev || typeof ev !== "object") return;
    const settled = Array.isArray(ev.auto_settled_challenges) ? ev.auto_settled_challenges : [];
    const minted = Array.isArray(ev.newly_minted_achievements) ? ev.newly_minted_achievements : [];
    const unlocked = Array.isArray(ev.newly_unlocked_achievements) ? ev.newly_unlocked_achievements : [];
    settled.forEach((ch) => {
      toast(`✦ 微挑战「${ch.title}」已自动结算！+${ch.xp_reward || 20} XP`, "success");
    });
    if (minted.length) {
      minted.forEach((a) => {
        toast(`✦ 达成个人里程碑成就「${a.title}」！+${a.xp_reward || 30} XP`, "success");
      });
    } else if (unlocked.length) {
      unlocked.forEach((a) => {
        toast(`✦ 解锁个人成就「${a.title}」+${a.xp_reward || 20} XP`, "success");
      });
    }
  }

  function showTaskSyncResultToast(prefixText, res) {
    const sr = (res && res.sync_results) || {};
    const appNames = { notion: "Notion", obsidian: "Obsidian", apple_calendar: "苹果日历" };
    const syncedLabels = [];
    const warnLabels = [];
    Object.entries(sr).forEach(([k, info]) => {
      const nm = appNames[k] || k;
      if (info && info.synced) {
        syncedLabels.push(nm);
        if (k === "obsidian" && info.mode === "uri" && info.uri && /^obsidian:\/\//i.test(info.uri)) {
          try {
            window.location.href = info.uri;
          } catch {}
        }
      } else if (info && info.warning) {
        warnLabels.push(`${nm}：${info.warning}`);
      }
    });
    if (warnLabels.length) {
      toast(`${prefixText}，部分同步提示：${warnLabels.join("；")}`, "error");
    } else if (syncedLabels.length) {
      toast(`${prefixText}，并同步至 ${syncedLabels.join("、")}`, "success");
    } else if (res && res.notion_warning) {
      toast(`${prefixText}，但 Notion 同步失败：${res.notion_warning}`, "error");
    } else if (res && res.notion_synced) {
      toast(`${prefixText}并同步至 Notion`, "success");
    } else {
      toast(prefixText, "success");
    }
  }

  function openEditTaskModal(task) {
    const goalOptions = [`<option value="">不关联目标</option>`]
      .concat(
        state.goals.map(
          (g) =>
            `<option value="${g.id}" ${task.goal_id === g.id ? "selected" : ""}>[${LEVEL_CN[g.level]}] ${escapeHtml(g.title)}</option>`
        )
      )
      .join("");
    const hasSpecificTime = Boolean(task.start_time);
    const initDur = Math.max(5, Number(task.duration_minutes || 60));
    const initStart = task.start_time || "09:30";
    const initEnd = task.end_time || window.NotionPickers.addMinutesHM(initStart, initDur);

    const syncItems = buildThirdPartySyncItems(task);
    const etStatusOptions = buildTaskStatusOptions(task.status);
    const statusSelectHtml = window.ClothoComponents
      ? window.ClothoComponents.renderSelect({
          id: "et-status",
          value: task.status,
          options: etStatusOptions,
        })
      : `<select id="et-status" class="select">${renderTaskStatusOptionsHtml(task.status)}</select>`;

    const prioSelectHtml = window.ClothoComponents
      ? window.ClothoComponents.renderSelect({
          id: "et-prio",
          value: task.priority,
          options: [
            { value: "P0", label: "P0（最高优，重排保护）" },
            { value: "P1", label: "P1（常规重要）" },
            { value: "P2", label: "P2（可顺延）" },
          ],
        })
      : `<select id="et-prio" class="select"><option value="P0">P0</option><option value="P1">P1</option><option value="P2">P2</option></select>`;

    const initMode =
      task.schedule_mode === "loose"
        ? "loose"
        : hasSpecificTime
        ? "timed"
        : "allday";
    const alldaySelectHtml = window.ClothoComponents
      ? window.ClothoComponents.renderSelect({
          id: "et-allday",
          value: initMode,
          options: [
            { value: "timed", label: "精确时段（指定起止时刻）" },
            { value: "loose", label: "松散时段（选大块时段批量推进多件事）" },
            { value: "allday", label: "全天待办（不占具体时间块）" },
          ],
        })
      : `<select id="et-allday" class="select"><option value="timed">精确时段</option><option value="loose">松散时段</option><option value="allday">全天待办</option></select>`;

    const recurButtonsHtml = window.ClothoComponents
      ? window.ClothoComponents.renderButtonGroup({
          id: "et-recur-group",
          value: task.recurrence_rule || "",
          ariaLabel: "重复周期",
          options: RECURRENCE_BTN_OPTIONS,
        })
      : "";

    const lockSwitchHtml = window.ClothoComponents
      ? window.ClothoComponents.renderSwitch({
          id: "et-locked",
          label: "锁定该时间块",
          hint: "AI 动态重排时不移动，适合固定会议或课表",
          checked: Boolean(task.is_locked),
        })
      : `<label><input type="checkbox" id="et-locked" ${task.is_locked ? "checked" : ""} /> 锁定该时间块</label>`;

    const goalSelectHtml = window.ClothoComponents
      ? window.ClothoComponents.renderSelect({
          id: "et-goal",
          value: task.goal_id || "",
          options: [{ value: "", label: "不关联目标" }].concat(
            state.goals.map((g) => ({ value: g.id, label: `[${LEVEL_CN[g.level]}] ${g.title}` }))
          ),
        })
      : `<select id="et-goal" class="select">${goalOptions}</select>`;

    const thirdPartySyncFieldHtml = window.ClothoComponents
      ? window.ClothoComponents.renderChipMultiSelect({
          id: "et-sync-targets",
          items: syncItems,
        })
      : "";

    openModal(`
      <div class="card-header">
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
          <h2 class="card-title">编辑日程 ${renderInfoTip("可调整标题、优先级、任务描述与起止时间")}</h2>
          ${task.notion_page_id ? `<span class="badge badge-done">已关联 Notion</span>` : ""}
        </div>
        ${CLOSE_ICON_BTN}
      </div>

      <div class="form-row">
        <div class="form-group" style="flex:2;min-width:180px">
          <label class="field-label">日程标题</label>
          <input id="et-title" class="input" value="${escapeHtml(task.title)}" />
        </div>
        <div class="form-group" style="flex:1;min-width:120px">
          <label class="field-label">当前状态</label>
          ${statusSelectHtml}
        </div>
        <div class="form-group" style="flex:1;min-width:130px">
          <label class="field-label">优先级</label>
          ${prioSelectHtml}
        </div>
        <div class="form-group" style="flex:1;min-width:120px">
          <label class="field-label">认知负荷</label>
          <select id="et-cog-load" class="select cc-select">
            <option value="" ${!task.cognitive_load ? "selected" : ""}>自动推断</option>
            <option value="low" ${task.cognitive_load === "low" ? "selected" : ""}>轻量</option>
            <option value="medium" ${task.cognitive_load === "medium" ? "selected" : ""}>中等</option>
            <option value="high" ${task.cognitive_load === "high" ? "selected" : ""}>高耗脑</option>
          </select>
        </div>
      </div>

      <div class="form-group">
        <label class="field-label">日程描述 ${renderInfoTip("同步为第三方日历/笔记的日程正文或 Description 属性")}</label>
        <textarea id="et-desc" class="textarea" rows="2" placeholder="填写执行要点、会议议程或交付标准…">${escapeHtml(task.description || "")}</textarea>
      </div>

      <div class="form-group">
        <label class="field-label" id="et-progress-label">进展记录 ${renderInfoTip("完成 / 被打断 / 延期时必填，将作为复盘输入与 OKR 进度评估依据")}<span id="et-progress-req" style="color:var(--accent-red, #e11d48);${PROGRESS_REQUIRED_STATUSES.has(task.status) ? "" : "display:none"}"> *</span></label>
        <textarea id="et-progress-note" class="textarea" rows="2" placeholder="记录实际产出、阶段进度、中断或延期情况…">${escapeHtml(task.progress_note || "")}</textarea>
      </div>

      <div id="et-delayed-exec-block" class="pn-subpanel" style="display:none">
        <div class="pn-subpanel-head">
          <span class="pn-subpanel-title">完成时间与计划有出入（将自动记为「延期完成」）· 填写实际执行时间 <span style="color:var(--accent-red, #e11d48)">*</span></span>
        </div>
        <div class="pn-exec-seg-row">
          <input type="date" id="et-delayed-exec-date" class="input" value="${escapeHtml(computeDefaultActualExecSegment(task).date)}" aria-label="实际执行日期" />
          <input type="time" id="et-delayed-exec-start" class="input" value="${escapeHtml(computeDefaultActualExecSegment(task).start)}" aria-label="实际开始时间" />
          <input type="time" id="et-delayed-exec-end" class="input" value="${escapeHtml(computeDefaultActualExecSegment(task).end)}" aria-label="实际结束时间" />
        </div>
      </div>

      <div id="et-interrupted-cont-block" class="pn-subpanel" style="display:none">
        <div class="pn-subpanel-head">
          <span class="pn-subpanel-title">选择继续执行日程的时间（自动创建续做日程） <span style="color:var(--accent-red, #e11d48)">*</span></span>
        </div>
        <div class="form-row form-row-fields">
          <div class="form-group">
            <label class="field-label">继续执行日期</label>
            <div id="et-cont-date-slot"></div>
          </div>
          <div class="form-group">
            <label class="field-label">开始时间</label>
            <div id="et-cont-start-slot"></div>
          </div>
          <div class="form-group">
            <label class="field-label">结束时间</label>
            <div id="et-cont-end-slot"></div>
          </div>
        </div>
      </div>

      <div class="form-row">
        <div class="form-group">
          <label class="field-label">日程日期</label>
          <div id="et-date-slot"></div>
        </div>
        <div class="form-group">
          <label class="field-label">时段模式</label>
          ${alldaySelectHtml}
        </div>
      </div>

      <div id="et-loose-block" style="${initMode === "loose" ? "" : "display:none"}">
        <div class="form-group">
          <label class="field-label">快捷大块时段 ${renderInfoTip("无需精确到几点几分，选一个时间段，把这段时间想做的几件事列在下面即可")}</label>
          <div class="quick-chips" style="margin-bottom:8px">
            ${LOOSE_SLOT_PRESETS.map(
              (p) => `<button type="button" class="chip-btn et-loose-preset ${task.time_slot_label === p.key ? "active" : ""}" data-slot-label="${p.key}" data-slot-start="${p.start}" data-slot-end="${p.end}">${p.label}</button>`
            ).join("")}
          </div>
          <input id="et-slot-label" class="input" value="${escapeHtml(task.time_slot_label || "")}" placeholder="时段名称，例如：上午 / 下午 / 晚间专注" style="margin-bottom:10px" />
          <label class="field-label">本时段待推进事项清单</label>
          <div id="et-subitems-slot"></div>
        </div>
      </div>

      <div id="et-time-block" style="${initMode !== "allday" ? "" : "display:none"}">
        <div class="form-row">
          <div class="form-group">
            <label class="field-label">开始时间</label>
            <div id="et-start-slot"></div>
          </div>
          <div class="form-group">
            <label class="field-label">结束时间</label>
            <div id="et-end-slot"></div>
          </div>
          <div class="form-group" style="max-width:110px">
            <label class="field-label">时长(分钟)</label>
            <input id="et-dur" type="number" min="5" step="5" class="input" value="${initDur}" />
          </div>
        </div>
        <div class="quick-chips" style="margin-top:-4px;margin-bottom:14px">
          <span style="font-size:11.5px;color:var(--text-faint);align-self:center;margin-right:2px">快捷时长：</span>
          ${[30, 45, 60, 90, 120]
            .map((m) => `<button type="button" class="chip-btn et-dur-chip ${initDur === m ? "active" : ""}" data-dur="${m}">${m >= 60 ? `${m / 60}h` : `${m}m`}</button>`)
            .join("")}
        </div>
      </div>

      <div class="form-group" id="et-exec-logs-slot" style="margin-bottom:14px"></div>

      <div class="form-group">
        <label class="field-label">重复周期 ${renderInfoTip("设为周期性日程后，系统会在对应日期自动定点生成该日程")}</label>
        ${recurButtonsHtml}
      </div>
      <div class="form-group" id="et-recur-end-wrap" style="${task.recurrence_rule ? "" : "display:none"}">
        <label class="field-label">重复截止日期（留空持续生效）</label>
        <input id="et-recur-end" type="date" class="input" value="${escapeHtml(task.recurrence_end_date || "")}" />
      </div>
      ${
        task.recurrence_series_id
          ? `<label style="display:flex;align-items:center;gap:8px;font-size:12.5px;color:var(--text-muted);margin:-4px 0 12px;cursor:pointer">
               <input type="checkbox" id="et-apply-series" checked /> 同步更新本周期后续尚未开始的日程
             </label>`
          : ""
      }

      <div class="form-group">
        <label class="field-label">关联目标</label>
        ${goalSelectHtml}
      </div>

      <div id="et-reminder-slot"></div>

      ${lockSwitchHtml}

      <div class="form-group" style="margin-bottom:16px">
        <label class="field-label" style="display:inline-flex;align-items:center;gap:5px">
          <span>保存后同步到第三方应用</span>
          ${renderInfoTip("可点选已配置的第三方应用；灰色选项表示尚未在「系统设置 → 生态联动」中完成配置")}
        </label>
        ${thirdPartySyncFieldHtml}
      </div>

      <div class="form-row" style="justify-content:flex-end">
        <button class="btn btn-primary" id="et-save">保存</button>
      </div>
    `, { closeOnBackdrop: false });

    const durInput = document.getElementById("et-dur");
    const modeSel = document.getElementById("et-allday");
    const timeBlock = document.getElementById("et-time-block");
    const looseBlock = document.getElementById("et-loose-block");
    const recurEndWrap = document.getElementById("et-recur-end-wrap");
    const etRecurWidget = window.ClothoComponents
      ? window.ClothoComponents.bindButtonGroup("et-recur-group", (val) => {
          if (recurEndWrap) recurEndWrap.style.display = val ? "" : "none";
        })
      : null;
    const saveBtn = document.getElementById("et-save");
    const subItemsEditor = mountSubItemsEditor("et-subitems-slot", task.sub_items || []);
    const syncTargetsWidget = window.ClothoComponents
      ? window.ClothoComponents.bindChipMultiSelect("et-sync-targets")
      : null;
    if (window.ClothoExecutionLogsUI) {
      window.ClothoExecutionLogsUI.mountExecutionLogsPanel("et-exec-logs-slot", task, {
        compact: true,
        onChanged: () => {
          if (state.view === "today") renderTodayView();
        },
      });
    }

    let remWidget = null;
    (window.ClothoComponents || window.NotionPickers).mountDatePicker("et-date-slot", {
      id: "et-date",
      value: task.scheduled_date || state.selectedDate,
      onChange: () => remWidget && remWidget.refreshPreview(),
    });

    const timeRange = window.ClothoComponents
      ? window.ClothoComponents.mountTimeRangePicker({
          startSlot: "et-start-slot",
          endSlot: "et-end-slot",
          startId: "et-start",
          endId: "et-end",
          startValue: initStart,
          endValue: initEnd,
          durationInput: durInput,
          durationChipsSelector: ".et-dur-chip",
          onChange: () => {
            if (remWidget) remWidget.refreshPreview();
          },
        })
      : null;
    const startPicker = timeRange ? timeRange.startPicker : null;
    const endPicker = timeRange ? timeRange.endPicker : null;

    remWidget = mountReminderWidget("et-reminder-slot", {
      prefix: "etrem",
      initialRemindBefore: task.remind_before_minutes,
      initialRemindAt: task.remind_at || "",
      getDate: () => document.getElementById("et-date")?.value || "",
      getStartTime: () => (modeSel.value === "timed" && startPicker ? startPicker.getValue() : ""),
    });

    modeSel.onchange = () => {
      const m = modeSel.value;
      timeBlock.style.display = m !== "allday" ? "" : "none";
      if (looseBlock) looseBlock.style.display = m === "loose" ? "" : "none";
      if (remWidget) remWidget.refreshPreview();
    };
    document.querySelectorAll(".et-loose-preset").forEach((btn) => {
      btn.onclick = () => {
        document.querySelectorAll(".et-loose-preset").forEach((b) => b.classList.toggle("active", b === btn));
        const lblEl = document.getElementById("et-slot-label");
        if (lblEl) lblEl.value = btn.dataset.slotLabel || "";
        if (startPicker && endPicker && btn.dataset.slotStart && btn.dataset.slotEnd) {
          startPicker.setValue(btn.dataset.slotStart, true);
          endPicker.setValue(btn.dataset.slotEnd, true);
          const diff = window.NotionPickers.diffMinutesHM(btn.dataset.slotStart, btn.dataset.slotEnd);
          if (diff > 0 && durInput) durInput.value = String(diff);
        }
      };
    });

    const etDefaultCont = computeDefaultContinuationSlot(task);
    const etContDatePicker = (window.ClothoComponents || window.NotionPickers).mountDatePicker("et-cont-date-slot", {
      id: "et-cont-date",
      value: etDefaultCont.date,
    });
    const etContRange = window.ClothoComponents
      ? window.ClothoComponents.mountTimeRangePicker({
          startSlot: "et-cont-start-slot",
          endSlot: "et-cont-end-slot",
          startId: "et-cont-start",
          endId: "et-cont-end",
          startValue: etDefaultCont.start,
          endValue: etDefaultCont.end,
        })
      : null;

    const statusSelModal = document.getElementById("et-status");
    const progressReqEl = document.getElementById("et-progress-req");
    const delayedExecBlock = document.getElementById("et-delayed-exec-block");
    const interruptedContBlock = document.getElementById("et-interrupted-cont-block");
    const syncEditStatusBlocks = () => {
      if (!statusSelModal) return;
      const st = statusSelModal.value;
      if (progressReqEl) progressReqEl.style.display = PROGRESS_REQUIRED_STATUSES.has(st) ? "" : "none";
      const isNewDoneMismatch =
        st === "done" &&
        task.status !== "done" &&
        task.status !== "deferred_done" &&
        checkCompletionTimingMismatch(task).mismatched &&
        Number(task.execution_logs_count || 0) === 0;
      if (delayedExecBlock) delayedExecBlock.style.display = isNewDoneMismatch ? "" : "none";
      const isNewInterrupted = st === "interrupted" && task.status !== "interrupted";
      if (interruptedContBlock) interruptedContBlock.style.display = isNewInterrupted ? "" : "none";
    };
    if (statusSelModal) {
      statusSelModal.onchange = syncEditStatusBlocks;
      syncEditStatusBlocks();
    }

    document.getElementById("m-close").onclick = closeModal;
    saveBtn.onclick = async () => {
      const title = document.getElementById("et-title").value.trim();
      if (!title) return toast("请输入任务名称", "error");

      let nextStatus = document.getElementById("et-status").value;
      const progressNoteVal = (document.getElementById("et-progress-note")?.value || "").trim();
      if (PROGRESS_REQUIRED_STATUSES.has(nextStatus) && nextStatus !== task.status && !progressNoteVal) {
        toast(`将日程设为「${TASK_STATUS_CN[nextStatus] || nextStatus}」时必须填写进展记录`, "error");
        document.getElementById("et-progress-note")?.focus();
        return;
      }

      const modeVal = modeSel.value;
      const isTimed = modeVal !== "allday";
      const isLooseMode = modeVal === "loose";
      const newDate = document.getElementById("et-date").value;
      const newStart = isTimed && startPicker ? startPicker.getValue() : "";
      const newEnd = isTimed && endPicker ? endPicker.getValue() : "";
      let newDur = Math.max(5, Number(durInput.value || initDur));

      if (isTimed) {
        const diff = window.NotionPickers.diffMinutesHM(newStart, newEnd);
        if (diff <= 0) {
          return toast("结束时间必须晚于开始时间，请重新选择时段", "error");
        }
        newDur = diff;
      }

      // Requirement 3: auto-check timing mismatch when transitioning to "done" inside Edit Task modal
      let completedAtVal = undefined;
      let etExecSegToCreate = null;
      if (nextStatus === "done" && task.status !== "done" && task.status !== "deferred_done") {
        const mm = checkCompletionTimingMismatch({
          scheduled_date: newDate,
          start_time: newStart,
          end_time: newEnd,
          duration_minutes: newDur,
        });
        if (mm.mismatched) {
          nextStatus = "deferred_done";
          const dDate = (document.getElementById("et-delayed-exec-date")?.value || "").trim();
          const dStart = (document.getElementById("et-delayed-exec-start")?.value || "").trim();
          const dEnd = (document.getElementById("et-delayed-exec-end")?.value || "").trim();
          const dsM = _parseHmMinutes(dStart);
          const deM = _parseHmMinutes(dEnd);
          if (Number(task.execution_logs_count || 0) === 0) {
            if (!dDate || dsM == null || deM == null || deM <= dsM) {
              if (delayedExecBlock) delayedExecBlock.style.display = "";
              return toast("完成时间与计划有出入，请填写有效的实际执行时间段", "error");
            }
            etExecSegToCreate = {
              execution_date: dDate,
              start_time: dStart,
              end_time: dEnd,
              duration_minutes: deM - dsM,
              source: "manual",
              note: progressNoteVal.slice(0, 160),
            };
            completedAtVal = `${dDate} ${dEnd}`;
          } else {
            completedAtVal = `${todayStr(0)} ${nowHHMM()}`;
          }
        }
      }

      // Requirement 4: require continuation slot when transitioning to "interrupted" inside Edit Task modal
      let continuePayload = {};
      if (nextStatus === "interrupted" && task.status !== "interrupted") {
        const cDate = (etContDatePicker ? etContDatePicker.getValue() : document.getElementById("et-cont-date")?.value || "").trim();
        const cStart = (etContRange && etContRange.startPicker ? etContRange.startPicker.getValue() : document.getElementById("et-cont-start")?.value || "").trim();
        const cEnd = (etContRange && etContRange.endPicker ? etContRange.endPicker.getValue() : document.getElementById("et-cont-end")?.value || "").trim();
        const csM = _parseHmMinutes(cStart);
        const ceM = _parseHmMinutes(cEnd);
        if (!cDate || csM == null || ceM == null || ceM <= csM) {
          if (interruptedContBlock) interruptedContBlock.style.display = "";
          return toast("日程被打断时请选择有效的继续执行日期与起止时间", "error");
        }
        continuePayload = {
          continue_date: cDate,
          continue_start_time: cStart,
          continue_end_time: cEnd,
        };
      }

      const selectedSyncTargets = syncTargetsWidget ? syncTargetsWidget.getValues() : [];
      saveBtn.disabled = true;
      saveBtn.textContent = (window.ClothoI18n && window.ClothoI18n.t("common.saving")) || "保存中…";
      try {
        if (etExecSegToCreate) {
          await request(`/api/tasks/${task.id}/executions`, {
            method: "POST",
            body: JSON.stringify({ entries: [etExecSegToCreate], source: "manual" }),
          });
        }
        const remPayload = remWidget ? remWidget.getPayload() : {};
        const patchBody = {
          title,
          status: nextStatus,
          description: document.getElementById("et-desc").value,
          progress_note: progressNoteVal,
          priority: document.getElementById("et-prio").value,
          scheduled_date: newDate,
          start_time: newStart,
          end_time: newEnd,
          duration_minutes: newDur,
          is_locked: document.getElementById("et-locked").checked,
          goal_id: document.getElementById("et-goal").value || null,
          recurrence_rule: etRecurWidget ? etRecurWidget.getValue() : "",
          recurrence_end_date: document.getElementById("et-recur-end")?.value || "",
          apply_to_series: Boolean(document.getElementById("et-apply-series")?.checked),
          schedule_mode: isLooseMode ? "loose" : "exact",
          time_slot_label: isLooseMode ? (document.getElementById("et-slot-label")?.value || "").trim() : "",
          sub_items: isLooseMode ? subItemsEditor.getItems() : [],
          cognitive_load: document.getElementById("et-cog-load")?.value ?? "",
          sync_notion: selectedSyncTargets.includes("notion"),
          sync_targets: selectedSyncTargets,
          ...remPayload,
          ...continuePayload,
        };
        if (completedAtVal !== undefined) patchBody.completed_at = completedAtVal;
        const res = await request(`/api/tasks/${task.id}`, {
          method: "PATCH",
          body: JSON.stringify(patchBody),
        });
        closeModal();
        const movedNote = newDate !== state.selectedDate ? `（已移至 ${newDate}）` : "";
        const contNote = res && res.continuation_task ? `，已安排续做 ${res.continuation_task.scheduled_date} ${res.continuation_task.start_time}–${res.continuation_task.end_time}` : "";
        showTaskSyncResultToast(`日程已保存${movedNote}${contNote}`, res);
        notifyGrowthEvents(res && res.growth_events);
        renderTodayView();
      } catch (err) {
        toast(err.message, "error");
      } finally {
        saveBtn.disabled = false;
        saveBtn.textContent = (window.ClothoI18n && window.ClothoI18n.t("common.save")) || "保存";
      }
    };
  }

  function openCreateTaskModal(preset = null) {
    const pStart = (preset && preset.start_time) || "09:30";
    const pDur = Math.max(5, Number((preset && preset.duration_minutes) || 60));
    const pEnd = (preset && preset.end_time) || window.NotionPickers.addMinutesHM(pStart, pDur);
    const goalSelectHtml = window.ClothoComponents
      ? window.ClothoComponents.renderSelect({
          id: "t-goal",
          value: "",
          options: [{ value: "", label: "不关联目标" }].concat(
            state.goals.map((g) => ({ value: g.id, label: `[${LEVEL_CN[g.level]}] ${g.title}` }))
          ),
        })
      : `<select id="t-goal" class="select"><option value="">不关联目标</option></select>`;
    const modeSelectHtml = window.ClothoComponents
      ? window.ClothoComponents.renderSelect({
          id: "t-sched-mode",
          value: "exact",
          options: [
            { value: "exact", label: "精确时段（指定起止时刻）" },
            { value: "loose", label: "松散时段（选大块时段批量做几件事）" },
            { value: "allday", label: "全天待办" },
          ],
        })
      : `<select id="t-sched-mode" class="select"><option value="exact">精确时段</option><option value="loose">松散时段</option><option value="allday">全天待办</option></select>`;
    const recurButtonsHtml = window.ClothoComponents
      ? window.ClothoComponents.renderButtonGroup({
          id: "t-recur-group",
          value: "",
          ariaLabel: "重复周期",
          options: RECURRENCE_BTN_OPTIONS,
        })
      : "";
    const createLockSwitchHtml = window.ClothoComponents
      ? window.ClothoComponents.renderSwitch({
          id: "t-locked",
          label: "锁定该时间块",
          hint: "AI 动态重排时不移动，适合固定会议或课表",
          checked: false,
        })
      : `<label><input type="checkbox" id="t-locked" /> 锁定该时间块</label>`;
    const createSyncHtml = window.ClothoComponents
      ? window.ClothoComponents.renderChipMultiSelect({
          id: "t-sync-targets",
          items: buildThirdPartySyncItems(null),
        })
      : "";

    openModal(`
      <div class="card-header"><h2 class="card-title">新建日程任务</h2>${CLOSE_ICON_BTN}</div>

      <div class="task-ai-nl-box">
        <div class="task-ai-nl-head">
          <span class="task-ai-nl-title">
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 1.8l1.3 3.7 3.7 1.3-3.7 1.3L8 11.8 6.7 8.1 3 6.8l3.7-1.3L8 1.8Z"/><path d="M12.5 10.8l.6 1.5 1.5.6-1.5.6-.6 1.5-.6-1.5-1.5-.6 1.5-.6.6-1.5Z"/></svg>
            AI 一句话智能填表
          </span>
          <span class="task-ai-nl-status" id="t-ai-nl-status">输入自然语言，自动识别标题、时段、重复与优先级</span>
        </div>
        <div class="task-ai-nl-row">
          <textarea id="t-ai-nl-input" class="textarea" rows="2" placeholder="例如：明天下午 2 点到 4 点开季度产品评审会，P0 高优，锁定时段，每周重复"></textarea>
          <button type="button" class="btn btn-primary btn-sm" id="t-ai-nl-btn" style="flex-shrink:0;height:36px">AI 填充</button>
        </div>
      </div>

      <div class="form-group"><label class="field-label">任务标题</label><input id="t-title" class="input" placeholder="例如：完成季度核心方案评审 / 下午创作与运动时段" /></div>
      <div class="form-row">
        <div class="form-group"><label class="field-label">优先级</label>
          <select id="t-prio" class="select"><option value="P0">P0（最高优，重排优先保护）</option><option value="P1" selected>P1（常规重要）</option><option value="P2">P2（可顺延）</option></select>
        </div>
        <div class="form-group"><label class="field-label">日期</label><div id="t-date-slot"></div></div>
        <div class="form-group"><label class="field-label">排布模式</label>${modeSelectHtml}</div>
      </div>

      <div id="t-loose-block" style="display:none">
        <div class="form-group">
          <label class="field-label">快捷大块时段 ${renderInfoTip("选择上午/下午/晚间或自定义时间窗，把要做的几件事列在下面，结束后一键勾选结算")}</label>
          <div class="quick-chips" style="margin-bottom:8px">
            ${LOOSE_SLOT_PRESETS.map(
              (p) => `<button type="button" class="chip-btn t-loose-preset" data-slot-label="${p.key}" data-slot-start="${p.start}" data-slot-end="${p.end}">${p.label}</button>`
            ).join("")}
          </div>
          <input id="t-slot-label" class="input" placeholder="时段名称，例如：下午 / 晚间专注" style="margin-bottom:10px" />
          <label class="field-label">本时段待推进事项清单</label>
          <div id="t-subitems-slot"></div>
        </div>
      </div>

      <div id="t-time-block">
        <div class="form-row form-row-fields">
          <div class="form-group"><label class="field-label">开始时间</label><div id="t-start-slot"></div></div>
          <div class="form-group"><label class="field-label">结束时间</label><div id="t-end-slot"></div></div>
          <div class="form-group" style="max-width:112px;min-width:96px"><label class="field-label">时长(分钟)</label><input id="t-dur" type="number" min="5" step="5" class="input" value="${pDur}" /></div>
        </div>
        <div class="quick-chips" style="margin-top:-4px;margin-bottom:12px;align-items:center">
          <span style="font-size:11.5px;color:var(--text-faint);align-self:center;margin-right:2px">快捷时长：</span>
          ${[30, 45, 60, 90, 120]
            .map((m) => `<button type="button" class="chip-btn dur-chip ${pDur === m ? "active" : ""}" data-dur="${m}">${m >= 60 ? `${m / 60}h` : `${m}m`}</button>`)
            .join("")}
        </div>
      </div>

      <div class="form-group">
        <label class="field-label">重复周期 ${renderInfoTip("设置后每天或每周定点自动出现在日程清单中")}</label>
        ${recurButtonsHtml}
      </div>
      <div class="form-group" id="t-recur-end-wrap" style="display:none">
        <label class="field-label">重复截止日期（留空持续生效）</label>
        <input id="t-recur-end" type="date" class="input" />
      </div>

      <div class="form-group"><label class="field-label">关联目标</label>${goalSelectHtml}</div>
      <div class="form-group"><label class="field-label">日程描述</label><textarea id="t-desc" class="textarea" placeholder="可选：填写执行要点、会议议程或交付标准"></textarea></div>
      <div id="t-reminder-slot"></div>
      ${createLockSwitchHtml}
      <div class="form-group" style="margin-bottom:16px">
        <label class="field-label" style="display:inline-flex;align-items:center;gap:5px">
          <span>保存后同步到第三方应用</span>
          ${renderInfoTip("可点选已配置的第三方应用；灰色选项表示尚未在「系统设置 → 生态联动」中完成配置")}
        </label>
        ${createSyncHtml}
      </div>
      <div class="form-row" style="justify-content:flex-end">
        <button class="btn btn-primary" id="t-save">保存</button>
      </div>
    `, { closeOnBackdrop: false });

    const durInput = document.getElementById("t-dur");
    const modeSel = document.getElementById("t-sched-mode");
    const timeBlock = document.getElementById("t-time-block");
    const looseBlock = document.getElementById("t-loose-block");
    const recurEndWrap = document.getElementById("t-recur-end-wrap");
    const createRecurWidget = window.ClothoComponents
      ? window.ClothoComponents.bindButtonGroup("t-recur-group", (val) => {
          if (recurEndWrap) recurEndWrap.style.display = val ? "" : "none";
        })
      : null;
    const createSyncWidget = window.ClothoComponents
      ? window.ClothoComponents.bindChipMultiSelect("t-sync-targets")
      : null;
    let createSubEditor = mountSubItemsEditor("t-subitems-slot", []);

    let createRemWidget = null;
    const createDatePicker = (window.ClothoComponents || window.NotionPickers).mountDatePicker("t-date-slot", {
      id: "t-date",
      value: state.selectedDate,
      onChange: () => createRemWidget && createRemWidget.refreshPreview(),
    });
    const trp = window.ClothoComponents.mountTimeRangePicker({
      startSlot: "t-start-slot",
      endSlot: "t-end-slot",
      startId: "t-start",
      endId: "t-end",
      startValue: pStart,
      endValue: pEnd,
      durationInput: durInput,
      durationChipsSelector: ".dur-chip",
      onChange: () => {
        if (createRemWidget) createRemWidget.refreshPreview();
      },
    });
    const startPicker = trp ? trp.startPicker : null;
    const endPicker = trp ? trp.endPicker : null;

    createRemWidget = mountReminderWidget("t-reminder-slot", {
      prefix: "ctrem",
      initialRemindBefore: 15,
      initialRemindAt: "",
      getDate: () => document.getElementById("t-date")?.value || "",
      getStartTime: () => (modeSel && modeSel.value !== "allday" && startPicker ? startPicker.getValue() : ""),
    });

    const applyModeUi = (m) => {
      if (modeSel) modeSel.value = m;
      if (timeBlock) timeBlock.style.display = m !== "allday" ? "" : "none";
      if (looseBlock) looseBlock.style.display = m === "loose" ? "" : "none";
      if (m === "loose" && startPicker && endPicker) {
        const curDiff = window.NotionPickers.diffMinutesHM(startPicker.getValue(), endPicker.getValue());
        if (curDiff <= 90) {
          startPicker.setValue("14:00", true);
          endPicker.setValue("18:00", true);
          if (durInput) durInput.value = "240";
          const sl = document.getElementById("t-slot-label");
          if (sl && !sl.value) sl.value = "下午";
          document.querySelectorAll(".t-loose-preset").forEach((b) => b.classList.toggle("active", b.dataset.slotLabel === "下午"));
        }
      }
      if (createRemWidget) createRemWidget.refreshPreview();
    };

    if (modeSel) {
      modeSel.onchange = () => applyModeUi(modeSel.value);
    }

    // AI Natural-Language Auto-Fill handler
    const aiBtn = document.getElementById("t-ai-nl-btn");
    const aiInput = document.getElementById("t-ai-nl-input");
    const aiStatus = document.getElementById("t-ai-nl-status");
    const runAiAutoFill = async () => {
      const nlText = (aiInput && aiInput.value || "").trim();
      if (!nlText) {
        toast("请先输入一段日程描述", "error");
        if (aiInput) aiInput.focus();
        return;
      }
      if (aiBtn) {
        aiBtn.disabled = true;
        aiBtn.textContent = "解析中…";
      }
      if (aiStatus) {
        aiStatus.classList.remove("is-ok");
        aiStatus.textContent = "正在分析语义并填充表单…";
      }
      try {
        const res = await request("/api/tasks/parse-natural", {
          method: "POST",
          body: JSON.stringify({
            text: nlText,
            reference_date: document.getElementById("t-date")?.value || state.selectedDate,
          }),
        });
        const p = (res && res.parsed) || {};
        if (p.title) {
          const tEl = document.getElementById("t-title");
          if (tEl) tEl.value = p.title;
        }
        if (p.priority) {
          const pEl = document.getElementById("t-prio");
          if (pEl) pEl.value = p.priority;
        }
        if (p.scheduled_date && createDatePicker && typeof createDatePicker.setValue === "function") {
          createDatePicker.setValue(p.scheduled_date, true);
        }
        const nextMode = p.schedule_mode === "loose" ? "loose" : (!p.start_time && p.schedule_mode === "allday" ? "allday" : "exact");
        applyModeUi(nextMode);
        if (p.start_time && startPicker) startPicker.setValue(p.start_time, true);
        if (p.end_time && endPicker) endPicker.setValue(p.end_time, true);
        if (p.duration_minutes && durInput) durInput.value = String(p.duration_minutes);
        if (nextMode === "loose") {
          const slEl = document.getElementById("t-slot-label");
          if (slEl && p.time_slot_label) slEl.value = p.time_slot_label;
          if (Array.isArray(p.sub_items) && p.sub_items.length) {
            createSubEditor = mountSubItemsEditor("t-subitems-slot", p.sub_items);
          }
        }
        if (createRecurWidget) {
          createRecurWidget.setValue(p.recurrence_rule || "", false);
        }
        if (p.goal_id) {
          const gEl = document.getElementById("t-goal");
          if (gEl) gEl.value = p.goal_id;
        }
        if (p.description) {
          const dEl = document.getElementById("t-desc");
          if (dEl) dEl.value = p.description;
        }
        if (typeof p.is_locked === "boolean") {
          const lEl = document.getElementById("t-locked");
          if (lEl) lEl.checked = p.is_locked;
        }
        if (createRemWidget) createRemWidget.refreshPreview();
        const engineTag = res.engine === "llm" ? "AI 模型解析完成" : "本地智能规则解析完成";
        if (aiStatus) {
          aiStatus.classList.add("is-ok");
          aiStatus.textContent = `✓ ${engineTag}，已自动填充下方表单，可微调后保存`;
        }
        toast(`${engineTag}，已自动填充表单`, "success");
      } catch (err) {
        if (aiStatus) aiStatus.textContent = `解析失败：${err.message || "请重试"}`;
        toast(err.message || "AI 解析失败", "error");
      } finally {
        if (aiBtn) {
          aiBtn.disabled = false;
          aiBtn.textContent = "AI 填充";
        }
      }
    };
    if (aiBtn) aiBtn.onclick = runAiAutoFill;
    if (aiInput) {
      aiInput.addEventListener("keydown", (e) => {
        if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
          e.preventDefault();
          runAiAutoFill();
        }
      });
    }

    document.querySelectorAll(".t-loose-preset").forEach((btn) => {
      btn.onclick = () => {
        document.querySelectorAll(".t-loose-preset").forEach((b) => b.classList.toggle("active", b === btn));
        const lblEl = document.getElementById("t-slot-label");
        if (lblEl) lblEl.value = btn.dataset.slotLabel || "";
        if (startPicker && endPicker && btn.dataset.slotStart && btn.dataset.slotEnd) {
          startPicker.setValue(btn.dataset.slotStart, true);
          endPicker.setValue(btn.dataset.slotEnd, true);
          const diff = window.NotionPickers.diffMinutesHM(btn.dataset.slotStart, btn.dataset.slotEnd);
          if (diff > 0 && durInput) durInput.value = String(diff);
        }
      };
    });

    document.getElementById("m-close").onclick = closeModal;
    document.getElementById("t-save").onclick = async () => {
      const title = document.getElementById("t-title").value.trim();
      if (!title) return toast("请输入任务名称", "error");
      const m = modeSel ? modeSel.value : "exact";
      const isTimed = m !== "allday";
      const isLooseMode = m === "loose";
      const startVal = isTimed && startPicker ? startPicker.getValue() : "";
      const endVal = isTimed && endPicker ? endPicker.getValue() : "";
      let diff = Math.max(5, Number(durInput.value || 60));
      if (isTimed) {
        diff = window.NotionPickers.diffMinutesHM(startVal, endVal);
        if (diff <= 0) return toast("结束时间必须晚于开始时间", "error");
      }
      try {
        const remPayload = createRemWidget ? createRemWidget.getPayload() : {};
        const selectedSyncTargets = createSyncWidget ? createSyncWidget.getValues() : [];
        const res = await request("/api/tasks", {
          method: "POST",
          body: JSON.stringify({
            title,
            description: document.getElementById("t-desc").value,
            priority: document.getElementById("t-prio").value,
            scheduled_date: document.getElementById("t-date").value,
            start_time: startVal,
            end_time: endVal,
            duration_minutes: diff,
            is_locked: Boolean(document.getElementById("t-locked")?.checked),
            goal_id: document.getElementById("t-goal").value || null,
            recurrence_rule: createRecurWidget ? createRecurWidget.getValue() : "",
            recurrence_end_date: document.getElementById("t-recur-end")?.value || "",
            schedule_mode: isLooseMode ? "loose" : "exact",
            time_slot_label: isLooseMode ? (document.getElementById("t-slot-label")?.value || "").trim() : "",
            sub_items: isLooseMode ? createSubEditor.getItems() : [],
            sync_targets: selectedSyncTargets,
            remind_before_minutes: remPayload.remind_before_minutes,
            remind_at: remPayload.remind_at || "",
          }),
        });
        closeModal();
        showTaskSyncResultToast("任务已创建", res);
        renderTodayView();
      } catch (err) { toast(err.message, "error"); }
    };
  }

  async function handleProposeReschedule() {
    const richText = getRichTextAsMarkdown("today-situation-rte");
    const pickedKws = state.todaySelectedKeywords || [];
    const kwPrefix = pickedKws.length
      ? `按重要度优先推进以下目标方向：${pickedKws.map((k, i) => `${i + 1}. ${k}`).join("；")}`
      : "";
    const situation = [kwPrefix, richText].filter(Boolean).join("\n").trim();
    if (!situation) return toast(state.tasks.length ? "请先点选目标标签、快捷场景或输入当前变化" : "请先点选上方目标标签或输入今日安排", "error");
    const btn = document.getElementById("btn-run-reschedule");
    const origIconHtml = btn.innerHTML;
    btn.disabled = true;
    btn.innerHTML = `<span class="mini-spinner" style="border-top-color:currentColor"></span>`;
    try {
      const res = await request("/api/reschedule/propose-async", {
        method: "POST",
        body: JSON.stringify({
          situation,
          target_date: state.selectedDate,
        }),
      });
      const job = res.job;
      if (job) {
        state.prevRescheduleStatusMap[job.id] = job.status || "pending";
        state.rescheduleJobs = [job, ...state.rescheduleJobs.filter((x) => x.id !== job.id)];
      }
      setRichTextContent("today-situation-rte", "");
      state.todaySelectedKeywords = [];
      // Collapse floating popover smoothly in Agent Mode after submission
      if (state.interactionMode === "agent" && state.agentTodayOrbOpen) {
        state.agentTodayOrbOpen = false;
        const fabWrap = document.getElementById("agent-sched-fab-wrap");
        const pop = document.getElementById("agent-sched-popover");
        if (fabWrap) fabWrap.classList.remove("is-open");
        if (pop) pop.classList.add("hidden");
      }
      toast(
        state.tasks.length
          ? "已提交后台调整今日安排，下方实时展示最新进度，历史可在「AI 队列」查看"
          : "已提交后台生成今日日程，下方实时展示最新进度，历史可在「AI 队列」查看",
        "success"
      );
      renderLatestAiJobBanner("today");
      await pollExtractionJobs(true);
      startExtractionPolling();
    } catch (err) {
      toast(err.message, "error");
    } finally {
      btn.disabled = false;
      btn.innerHTML = origIconHtml;
    }
  }

  async function discardRescheduleWithReason(proposal, job = null) {
    const resDlg = await showDiscardReasonDialog({
      title: "废弃此重排日程方案",
      message: "废弃后该方案不会写入日程，你的原因会沉淀到优化数据集，后续 AI 重排时将参考避坑。",
      quickReasons: [
        "时间排得太紧、缓冲不足",
        "误挪了我不想动的任务时段",
        "把重要任务错误顺延了",
        "任务拆分或描述不符合预期",
        "突发情况取消，维持原日程",
      ],
      confirmText: "确认废弃方案",
    });
    if (!resDlg || !resDlg.confirmed) return false;
    try {
      let discardRes = null;
      if (job && job.id) {
        discardRes = await request(`/api/reschedule/jobs/${job.id}/discard`, {
          method: "POST",
          body: JSON.stringify({ reason: resDlg.reason }),
        });
      } else {
        discardRes = await request("/api/reschedule/discard", {
          method: "POST",
          body: JSON.stringify({
            reason: resDlg.reason,
            target_date: (proposal && proposal.target_date) || state.selectedDate,
            situation: (proposal && (proposal.situation || proposal.summary)) || "",
            model_used: (proposal && proposal.model_used) || "",
          }),
        });
      }
      if (state.activeRescheduleReview) {
        state.activeRescheduleReview = null;
      }
      if (job && job.id) {
        state.rescheduleJobs = (state.rescheduleJobs || []).filter((x) => x.id !== job.id);
      }
      toast("重排方案已废弃，原因已记录至 AI 参考数据集", "success");
      if (discardRes && discardRes.promotion_suggestion) {
        showDiscardPromotionCard(discardRes.promotion_suggestion);
      }
      await pollExtractionJobs(true);
      if (state.view === "today") await renderTodayView();
      return true;
    } catch (err) {
      toast(err.message || "废弃失败", "error");
      return false;
    }
  }

  function showDiscardPromotionCard(suggestion) {
    if (!suggestion || !suggestion.rule_text) return;
    const existing = document.getElementById("discard-promote-card");
    if (existing) existing.remove();

    const catLabels = {
      buffer: "路程缓冲",
      energy_window: "精力时段",
      block_rule: "时间块粒度",
      habit_constraint: "作息禁忌",
      general: "规划偏好",
    };
    const catLabel = catLabels[suggestion.category] || "长期习惯";
    const hits = Number(suggestion.hit_count || 2);

    const card = document.createElement("aside");
    card.id = "discard-promote-card";
    card.className = "discard-promote-card";
    card.setAttribute("role", "status");
    card.innerHTML = `
      <div class="discard-promote-head">
        <div class="discard-promote-title">
          <span class="discard-promote-spark" aria-hidden="true">✦</span>
          <span>发现高频排程偏好（已出现 ${hits} 次）</span>
        </div>
        <button type="button" class="discard-promote-close" id="btn-promote-close" aria-label="关闭">×</button>
      </div>
      <div class="discard-promote-body">
        <div class="discard-promote-meta">
          <span class="badge badge-draft">${escapeHtml(catLabel)}</span>
          <span class="discard-promote-hint">是否固化为长期规则，后续排程自动执行？</span>
        </div>
        <div class="discard-promote-rule">${escapeHtml(suggestion.rule_text)}</div>
      </div>
      <div class="discard-promote-actions">
        <button type="button" class="btn btn-sm" id="btn-promote-dismiss">暂不</button>
        <button type="button" class="btn btn-primary btn-sm" id="btn-promote-confirm">转为长期习惯规则</button>
      </div>
    `;
    document.body.appendChild(card);
    requestAnimationFrame(() => card.classList.add("is-visible"));

    const dismiss = () => {
      card.classList.remove("is-visible");
      setTimeout(() => card.remove(), 220);
    };
    const closeBtn = card.querySelector("#btn-promote-close");
    const disBtn = card.querySelector("#btn-promote-dismiss");
    const okBtn = card.querySelector("#btn-promote-confirm");
    if (closeBtn) closeBtn.onclick = dismiss;
    if (disBtn) disBtn.onclick = dismiss;
    if (okBtn) {
      okBtn.onclick = async () => {
        okBtn.disabled = true;
        okBtn.textContent = "保存中…";
        try {
          await request("/api/memories", {
            method: "POST",
            body: JSON.stringify({
              rule_text: suggestion.rule_text,
              category: suggestion.category || "general",
              scope: suggestion.scope || "all",
              trigger_tags: Array.isArray(suggestion.trigger_tags) ? suggestion.trigger_tags : [],
              structured_rule: suggestion.structured_rule || {},
              source_type: "discard_promoted",
              source_text: (suggestion.sample_reasons || []).join(" / ").slice(0, 200),
            }),
          });
          toast("已转为长期习惯规则，后续排程将自动生效", "success");
          dismiss();
        } catch (err) {
          toast(err.message || "保存规则失败", "error");
          okBtn.disabled = false;
          okBtn.textContent = "转为长期习惯规则";
        }
      };
    }
  }

  function showRescheduleProposalModal(proposal, job = null) {
    // Open inline Split-Pane Schedule Review (Left = Current Schedule, Right = Proposed New Schedule)
    const parseMin = (hhmm) => {
      if (!hhmm || !hhmm.includes(":")) return null;
      const [h, m] = hhmm.split(":").map(Number);
      if (Number.isNaN(h) || Number.isNaN(m)) return null;
      return h * 60 + m;
    };
    const oldTasks = (Array.isArray(proposal.before_tasks) && proposal.before_tasks.length
      ? proposal.before_tasks
      : state.tasks || []
    )
      .filter((t) => t.status !== "cancelled")
      .map((t) => ({ ...t }))
      .sort((a, b) => (parseMin(a.start_time) ?? 9999) - (parseMin(b.start_time) ?? 9999));

    const newSchedule = [
      ...(proposal.after_tasks || []).map((t) => ({ ...t, _kind: "after", _key: `after:${t.id}` })),
      ...(proposal.new_tasks || []).map((t, idx) => ({ ...t, _kind: "new", _key: `new:${idx}` })),
    ].sort((a, b) => (parseMin(a.start_time) ?? 9999) - (parseMin(b.start_time) ?? 9999));

    const deferredTasks = (proposal.deferred_tasks || []).map((t) => ({ ...t }));

    // Default selection: select all proposed items on Right + any already-done tasks on Left
    const selectedOldIds = new Set();
    const selectedNewKeys = new Set(newSchedule.map((item) => item._key));
    const selectedDeferIds = new Set(deferredTasks.map((t) => t.id).filter(Boolean));
    oldTasks.forEach((t) => {
      const isDone = t.status === "done" || t.status === "deferred_done";
      const inRight = newSchedule.some((n) => n._kind === "after" && n.id === t.id) || selectedDeferIds.has(t.id);
      if (isDone && !inRight) selectedOldIds.add(t.id);
    });

    state.activeRescheduleReview = {
      proposal,
      job,
      oldTasks,
      newSchedule,
      deferredTasks,
      selectedOldIds,
      selectedNewKeys,
      selectedDeferIds,
      entering: true,
    };

    // Close any open jobs modal / orb popover and bring Today's schedule stage into view cleanly
    closeModal();
    state.agentTodayOrbOpen = false;
    if (proposal.target_date) state.selectedDate = proposal.target_date;
    state.previewScheduleVersionId = null;

    if (state.view !== "today" || (state.interactionMode === "agent" && state.agentFlipFace.today !== "doc")) {
      state.agentFlipFace.today = "doc";
      switchView("today").then(() => {
        const stg = document.getElementById("today-schedule-stage");
        if (stg) stg.scrollIntoView({ behavior: "smooth", block: "start" });
      });
    } else {
      renderTodayView().then(() => {
        const stg = document.getElementById("today-schedule-stage");
        if (stg) stg.scrollIntoView({ behavior: "smooth", block: "start" });
      });
    }
  }

  function renderInlineSplitRescheduleReview() {
    const rev = state.activeRescheduleReview;
    const slot = document.getElementById("today-split-review-slot");
    if (!rev || !slot) return;

    const { proposal, job, oldTasks, newSchedule, deferredTasks, selectedOldIds, selectedNewKeys, selectedDeferIds } = rev;
    const oldMap = Object.fromEntries(oldTasks.map((t) => [t.id, t]));
    const newAfterIds = new Set(newSchedule.filter((n) => n._kind === "after" && selectedNewKeys.has(n._key)).map((n) => n.id));
    const isAllOld = oldTasks.length > 0 && oldTasks.every((t) => selectedOldIds.has(t.id)) && selectedNewKeys.size === 0 && selectedDeferIds.size === 0;
    const isAllNew = newSchedule.every((n) => selectedNewKeys.has(n._key)) && deferredTasks.every((d) => !d.id || selectedDeferIds.has(d.id));

    const fmtSlot = (t) => (t.start_time && t.end_time ? `${t.start_time}–${t.end_time}` : `${t.duration_minutes || 30}m`);
    const parseMinLocal = (hhmm) => {
      if (!hhmm || !String(hhmm).includes(":")) return null;
      const [h, m] = String(hhmm).split(":").map(Number);
      return Number.isNaN(h) || Number.isNaN(m) ? null : h * 60 + m;
    };
    const appliedMems = Array.isArray(proposal.applied_memories) ? proposal.applied_memories : [];
    const qualityChecks = Array.isArray(proposal.quality_checks) ? proposal.quality_checks.filter(Boolean) : [];
    const totalPicked = selectedOldIds.size + selectedNewKeys.size;
    const totalAuditCount = qualityChecks.length + appliedMems.length;

    // Compute concise stability summary badge (unchanged vs gently shifted vs adjusted)
    const stSum = proposal.stability_summary || null;
    let unchangedCnt = stSum ? Number(stSum.unchanged_count || 0) : 0;
    let adjustedCnt = stSum ? Number((stSum.gentle_compact_count || 0) + (stSum.adjusted_count || 0)) : 0;
    if (!stSum && oldTasks.length) {
      newSchedule.forEach((n) => {
        if (n._kind !== "after") return;
        const o = oldMap[n.id];
        if (!o) return;
        if (o.start_time === n.start_time && o.end_time === n.end_time) unchangedCnt += 1;
        else adjustedCnt += 1;
      });
    }
    const stabilityPillParts = [];
    if (unchangedCnt > 0) stabilityPillParts.push(`保持原时段 ${unchangedCnt} 项`);
    if (adjustedCnt > 0) stabilityPillParts.push(`局部微调 ${adjustedCnt} 项`);
    if (proposal.new_tasks && proposal.new_tasks.length) stabilityPillParts.push(`新增 ${proposal.new_tasks.length} 项`);
    if (deferredTasks.length) stabilityPillParts.push(`顺延 ${deferredTasks.length} 项`);
    const stabilityPillText = stabilityPillParts.join(" · ");

    slot.innerHTML = `
      <div class="resched-split-stage ${rev.entering ? "is-entering" : ""}" id="resched-split-stage">
        <div class="resched-split-topbar">
          <div class="resched-split-strategy">
            <div class="resched-split-kicker">
              <strong>日程重排对比审阅</strong>
              <span class="badge">${escapeHtml(proposal.window_start || "")}–${escapeHtml(proposal.window_end || "")}</span>
              ${stabilityPillText ? `<span class="badge badge-done">${escapeHtml(stabilityPillText)}</span>` : ""}
              ${proposal.model_used ? `<span class="badge badge-draft">${escapeHtml(proposal.model_used)}</span>` : ""}
              ${proposal.fallback_used ? `<span class="badge badge-P1">本地内核兜底</span>` : ""}
            </div>
            <div class="resched-split-rationale">${escapeHtml(proposal.rationale || "可整栏一键选旧/选新，也可在左右两栏中自由点选单条任务混搭生成新日程。")}</div>
            ${
              totalAuditCount > 0
                ? `<details class="resched-quality-banner" id="resched-quality-banner">
                    <summary class="resched-quality-summary">
                      <span class="resched-quality-spark" aria-hidden="true">✦</span>
                      <span class="resched-quality-label">系统自检与记忆生效（${totalAuditCount} 项）</span>
                      <span class="resched-quality-preview">${escapeHtml((qualityChecks[0] || (appliedMems[0] && appliedMems[0].rule_text) || "").slice(0, 44))}</span>
                      <span class="resched-quality-chev" aria-hidden="true">▾</span>
                    </summary>
                    <div class="resched-quality-body">
                      ${
                        qualityChecks.length
                          ? `<ul class="resched-quality-list">${qualityChecks
                              .map((q) => `<li>${escapeHtml(q)}</li>`)
                              .join("")}</ul>`
                          : ""
                      }
                      ${
                        appliedMems.length
                          ? `<div class="resched-quality-mems">
                              <span class="resched-quality-mems-lbl">已套用长期记忆：</span>
                              ${appliedMems
                                .map((m) => `<span class="resched-mem-pill">${escapeHtml(m.rule_text)}</span>`)
                                .join("")}
                            </div>`
                          : ""
                      }
                    </div>
                  </details>`
                : ""
            }
          </div>
          <div class="resched-split-quick-modes">
            <button type="button" class="chip-btn ${isAllOld ? "active" : ""}" id="btn-split-pick-all-old">全部用旧日程</button>
            <button type="button" class="chip-btn ${isAllNew ? "active" : ""}" id="btn-split-pick-all-new">全部用新日程</button>
          </div>
        </div>

        <div class="resched-split-grid">
          <!-- LEFT PANE: Current / Old Schedule -->
          <div class="resched-split-pane is-old">
            <div class="resched-pane-head">
              <div class="resched-pane-title-wrap">
                <span class="resched-pane-dot is-old"></span>
                <strong>当前日程（旧版）</strong>
                <span class="resched-pane-count">已选 ${selectedOldIds.size} / ${oldTasks.length}</span>
              </div>
              <label class="resched-pane-bulk-check">
                <input type="checkbox" id="chk-split-all-old" ${isAllOld ? "checked" : ""} />
                <span>使用旧日程</span>
              </label>
            </div>
            <div class="resched-pane-list">
              ${
                oldTasks.length
                  ? oldTasks
                      .map((t) => {
                        const checked = selectedOldIds.has(t.id);
                        const replacedByNew = newAfterIds.has(t.id);
                        const willDefer = selectedDeferIds.has(t.id);
                        const prio = String(t.priority || "P1").toUpperCase();
                        return `
                          <label class="resched-pick-card ${checked ? "is-selected" : ""} ${replacedByNew ? "is-replaced" : ""}" data-old-task-id="${escapeHtml(t.id)}">
                            <input type="checkbox" class="resched-pick-chk" data-pick-old="${escapeHtml(t.id)}" ${checked ? "checked" : ""} />
                            <div class="resched-pick-main">
                              <div class="resched-pick-top">
                                <span class="resched-pick-time">${escapeHtml(fmtSlot(t))}</span>
                                <span class="badge badge-${prio}">${escapeHtml(prio)}</span>
                                ${t.is_locked ? `<span class="badge badge-draft">已锁定</span>` : ""}
                                ${
                                  checked
                                    ? `<span class="resched-pick-state is-kept">保留旧版</span>`
                                    : replacedByNew
                                    ? `<span class="resched-pick-state">将用右侧新版</span>`
                                    : willDefer
                                    ? `<span class="resched-pick-state">将顺延</span>`
                                    : ""
                                }
                              </div>
                              <div class="resched-pick-title">${escapeHtml(splitTaskTagAndTitle(t.title || "").title)}</div>
                            </div>
                          </label>`;
                      })
                      .join("")
                  : `<div class="empty-state" style="padding:20px">当前无旧日程（全新生成模式）</div>`
              }
            </div>
          </div>

          <!-- RIGHT PANE: Proposed New Schedule -->
          <div class="resched-split-pane is-new">
            <div class="resched-pane-head">
              <div class="resched-pane-title-wrap">
                <span class="resched-pane-dot is-new"></span>
                <strong>建议新日程（重排方案）</strong>
                <span class="resched-pane-count">已选 ${selectedNewKeys.size} / ${newSchedule.length}</span>
              </div>
              <label class="resched-pane-bulk-check">
                <input type="checkbox" id="chk-split-all-new" ${isAllNew ? "checked" : ""} />
                <span>使用新日程</span>
              </label>
            </div>
            <div class="resched-pane-list">
              ${
                newSchedule.length
                  ? newSchedule
                      .map((t) => {
                        const checked = selectedNewKeys.has(t._key);
                        const orig = t._kind === "after" ? oldMap[t.id] : null;
                        const timeChanged = Boolean(orig && (orig.start_time !== t.start_time || orig.end_time !== t.end_time));
                        let shiftBadgeHtml = "";
                        if (t._kind === "new") {
                          shiftBadgeHtml = `<span class="badge badge-approved">新增</span>`;
                        } else if (orig && !timeChanged) {
                          shiftBadgeHtml = `<span class="badge badge-P2">原时段保持</span>`;
                        } else if (orig && timeChanged) {
                          const osMin = parseMinLocal(orig.start_time);
                          const nsMin = parseMinLocal(t.start_time);
                          const delta = osMin != null && nsMin != null ? nsMin - osMin : null;
                          const deltaText =
                            delta == null
                              ? "时段微调"
                              : delta < 0
                              ? `原 ${orig.start_time} · 前移 ${Math.abs(delta)}m`
                              : delta > 0
                              ? `原 ${orig.start_time} · 顺延 +${delta}m`
                              : "时长微调";
                          shiftBadgeHtml = `<span class="badge badge-draft">${escapeHtml(deltaText)}</span>`;
                        }
                        const prio = String(t.priority || "P1").toUpperCase();
                        return `
                          <label class="resched-pick-card ${checked ? "is-selected is-selected-new" : ""}" data-new-key="${escapeHtml(t._key)}">
                            <input type="checkbox" class="resched-pick-chk" data-pick-new="${escapeHtml(t._key)}" ${checked ? "checked" : ""} />
                            <div class="resched-pick-main">
                              <div class="resched-pick-top">
                                <span class="resched-pick-time ${timeChanged ? "is-changed" : ""}">${escapeHtml(fmtSlot(t))}</span>
                                <span class="badge badge-${prio}">${escapeHtml(prio)}</span>
                                ${shiftBadgeHtml}
                                ${checked ? `<span class="resched-pick-state is-kept">采纳新版</span>` : ""}
                              </div>
                              <div class="resched-pick-title">${escapeHtml(splitTaskTagAndTitle(t.title || "").title)}</div>
                              ${t.note ? `<div class="resched-pick-note">${escapeHtml(t.note)}</div>` : ""}
                            </div>
                          </label>`;
                      })
                      .join("")
                  : `<div class="empty-state" style="padding:20px">暂无新增或保留时段安排</div>`
              }
              ${
                deferredTasks.length
                  ? `<div class="resched-defer-box">
                       <div class="resched-defer-head">建议顺延至明日（${selectedDeferIds.size}/${deferredTasks.length}）</div>
                       ${deferredTasks
                         .map((d) => {
                           const dChecked = d.id && selectedDeferIds.has(d.id);
                           return `
                             <label class="resched-defer-row">
                               <input type="checkbox" class="resched-pick-chk" data-pick-defer="${escapeHtml(d.id || "")}" ${dChecked ? "checked" : ""} />
                               <span>${escapeHtml(d.title || "")}</span>
                               <small>→ ${escapeHtml(d.defer_to_date || d.new_date || "明日")}</small>
                             </label>`;
                         })
                         .join("")}
                     </div>`
                  : ""
              }
            </div>
          </div>
        </div>

        <div class="resched-split-footer">
          <div class="resched-split-summary">
            已混搭勾选：保留旧日程 <strong>${selectedOldIds.size}</strong> 项 + 采纳新日程 <strong>${selectedNewKeys.size}</strong> 项（共 <strong>${totalPicked}</strong> 项${selectedDeferIds.size ? `，顺延 ${selectedDeferIds.size} 项` : ""}）
          </div>
          <div class="form-row" style="gap:8px;flex-wrap:wrap">
            <button type="button" class="btn btn-danger btn-sm" id="btn-split-discard">废弃此方案</button>
            <button type="button" class="btn btn-sm" id="btn-split-cancel">暂不调整</button>
            <button type="button" class="btn btn-primary btn-sm" id="btn-split-apply" ${totalPicked === 0 && selectedDeferIds.size === 0 ? "disabled" : ""}>✦ 采纳已选日程生成新版本</button>
          </div>
        </div>
      </div>
    `;
    rev.entering = false;

    const selectAllOld = () => {
      rev.selectedOldIds = new Set(oldTasks.map((t) => t.id));
      rev.selectedNewKeys = new Set();
      rev.selectedDeferIds = new Set();
      renderInlineSplitRescheduleReview();
    };
    const selectAllNew = () => {
      rev.selectedOldIds = new Set();
      rev.selectedNewKeys = new Set(newSchedule.map((n) => n._key));
      rev.selectedDeferIds = new Set(deferredTasks.map((d) => d.id).filter(Boolean));
      oldTasks.forEach((t) => {
        const isDone = t.status === "done" || t.status === "deferred_done";
        const inRight = newSchedule.some((n) => n._kind === "after" && n.id === t.id) || rev.selectedDeferIds.has(t.id);
        if (isDone && !inRight) rev.selectedOldIds.add(t.id);
      });
      renderInlineSplitRescheduleReview();
    };

    document.getElementById("btn-split-pick-all-old").onclick = selectAllOld;
    document.getElementById("btn-split-pick-all-new").onclick = selectAllNew;
    document.getElementById("chk-split-all-old").onchange = (e) => {
      if (e.target.checked) selectAllOld();
      else {
        rev.selectedOldIds.clear();
        renderInlineSplitRescheduleReview();
      }
    };
    document.getElementById("chk-split-all-new").onchange = (e) => {
      if (e.target.checked) selectAllNew();
      else {
        rev.selectedNewKeys.clear();
        rev.selectedDeferIds.clear();
        renderInlineSplitRescheduleReview();
      }
    };

    // Mutually-exclusive per-task cherry-pick bindings
    slot.querySelectorAll("[data-pick-old]").forEach((chk) => {
      chk.onchange = () => {
        const tid = chk.dataset.pickOld;
        if (chk.checked) {
          rev.selectedOldIds.add(tid);
          rev.selectedNewKeys.delete(`after:${tid}`);
          rev.selectedDeferIds.delete(tid);
        } else {
          rev.selectedOldIds.delete(tid);
        }
        renderInlineSplitRescheduleReview();
      };
    });
    slot.querySelectorAll("[data-pick-new]").forEach((chk) => {
      chk.onchange = () => {
        const key = chk.dataset.pickNew;
        const item = newSchedule.find((n) => n._key === key);
        if (chk.checked) {
          rev.selectedNewKeys.add(key);
          if (item && item._kind === "after" && item.id) {
            rev.selectedOldIds.delete(item.id);
            rev.selectedDeferIds.delete(item.id);
          }
        } else {
          rev.selectedNewKeys.delete(key);
        }
        renderInlineSplitRescheduleReview();
      };
    });
    slot.querySelectorAll("[data-pick-defer]").forEach((chk) => {
      chk.onchange = () => {
        const did = chk.dataset.pickDefer;
        if (!did) return;
        if (chk.checked) {
          rev.selectedDeferIds.add(did);
          rev.selectedOldIds.delete(did);
          rev.selectedNewKeys.delete(`after:${did}`);
        } else {
          rev.selectedDeferIds.delete(did);
        }
        renderInlineSplitRescheduleReview();
      };
    });

    document.getElementById("btn-split-cancel").onclick = () => {
      state.activeRescheduleReview = null;
      renderTodayView();
    };

    const splitDiscardBtn = document.getElementById("btn-split-discard");
    if (splitDiscardBtn) {
      splitDiscardBtn.onclick = async () => {
        await discardRescheduleWithReason(proposal, job);
      };
    }

    document.getElementById("btn-split-apply").onclick = async () => {
      const btn = document.getElementById("btn-split-apply");
      btn.disabled = true;
      btn.textContent = "正在生成新版本…";
      const mergedAfter = [];
      oldTasks.forEach((t) => {
        if (rev.selectedOldIds.has(t.id)) {
          mergedAfter.push({
            id: t.id,
            title: t.title,
            description: t.description || "",
            scheduled_date: t.scheduled_date || proposal.target_date || state.selectedDate,
            start_time: t.start_time || "",
            end_time: t.end_time || "",
            duration_minutes: Number(t.duration_minutes || 30),
            status: t.status || "todo",
          });
        }
      });
      const mergedNew = [];
      newSchedule.forEach((n) => {
        if (!rev.selectedNewKeys.has(n._key)) return;
        if (n._kind === "after") {
          mergedAfter.push({
            id: n.id,
            title: n.title,
            description: n.description || "",
            scheduled_date: n.scheduled_date || proposal.target_date || state.selectedDate,
            start_time: n.start_time || "",
            end_time: n.end_time || "",
            duration_minutes: Number(n.duration_minutes || 30),
            status: n.new_status || n.status || "todo",
          });
        } else {
          mergedNew.push(n);
        }
      });
      const mergedDefer = deferredTasks.filter((d) => d.id && rev.selectedDeferIds.has(d.id));

      try {
        const res = await request("/api/reschedule/apply", {
          method: "POST",
          body: JSON.stringify({
            after_tasks: mergedAfter,
            new_tasks: mergedNew,
            deferred_tasks: mergedDefer,
            deleted_tasks: [],
            job_id: job ? job.id : null,
            target_date: proposal.target_date || state.selectedDate,
            situation: (job && job.situation) || proposal.situation || "分栏对比混搭采纳",
            window_start: proposal.window_start || "",
            window_end: proposal.window_end || "",
            model_used: proposal.model_used || "",
          }),
        });
        state.activeRescheduleReview = null;
        toast(`✦ 已采纳混搭日程并生成新版本（共更新 ${(res.affected_ids || []).length + mergedNew.length} 项）`, "success");
        await renderTodayView();
      } catch (err) {
        toast((err && err.message) || "采纳日程失败", "error");
        btn.disabled = false;
        btn.textContent = "✦ 采纳已选日程生成新版本";
      }
    };
  }

  // =========================================================================
  // VIEW 2: PLAN DRAFTS REVIEW (Select Time -> Async OKR Summary -> Review Loop)
  // =========================================================================
  async function renderDraftsView(navCtx = null, opts = {}) {
    if (isOnAgentChatFace("drafts") && !(opts && opts.forceDocFace)) {
      refreshEdgeTabsForModule("drafts");
      if (typeof refreshTodayFloatPanelIfOpen === "function") {
        refreshTodayFloatPanelIfOpen("drafts");
      }
      return;
    }
    const seq = navCtx ? navCtx.navSeq : state._navSeq;
    const signal = navCtx ? navCtx.signal : undefined;
    const reqOpts = signal ? { signal } : {};
    const preSelectedId = state.selectedDraftId;
    const isAgentMode = state.interactionMode === "agent";

    // Fetch draft list, active goals (for keyword cloud), currently selected draft detail, and agent sessions IN PARALLEL
    const needGoals = !state._goalsFetchedAt || Date.now() - state._goalsFetchedAt > 45000 || !state.goals.length;
    const [res, preDetail, goalRes, agentSessRes] = await Promise.all([
      request("/api/drafts", reqOpts),
      preSelectedId ? request(`/api/drafts/${preSelectedId}`, reqOpts).catch(() => null) : Promise.resolve(null),
      needGoals ? request("/api/goals?status=active", reqOpts).catch(() => null) : Promise.resolve(null),
      isAgentMode ? request("/api/agent/sessions?module=drafts", reqOpts).catch(() => ({ sessions: [] })) : Promise.resolve(null),
    ]);
    if (isNavStale({ navSeq: seq }, "drafts")) return;
    if (isOnAgentChatFace("drafts") && !(opts && opts.forceDocFace)) return;
    if (goalRes && Array.isArray(goalRes.goals)) {
      state.goals = goalRes.goals;
      state._goalsFetchedAt = Date.now();
    }
    if (agentSessRes && Array.isArray(agentSessRes.sessions)) {
      state.agentSessionsByModule.drafts = agentSessRes.sessions;
    }

    state.drafts = res.drafts || [];

    // Cold start in Agent Mode (zero existing drafts): show full-page welcoming Agent Workspace unless explicitly viewing doc face
    if (isAgentMode && state.drafts.length === 0 && !state.agentShowClassicSubView.drafts && !(opts && opts.forceDocFace)) {
      return await renderAgentWorkspaceView("drafts", navCtx);
    }

    if (!state.selectedDraftId && state.drafts.length > 0) {
      state.selectedDraftId = state.drafts[0].id;
    }
    if (state.selectedDraftId) {
      if (preDetail && preDetail.draft && preDetail.draft.id === state.selectedDraftId) {
        state.activeDraft = preDetail.draft;
      } else {
        try {
          const detail = await request(`/api/drafts/${state.selectedDraftId}`, reqOpts);
          if (isNavStale({ navSeq: seq }, "drafts")) return;
    if (isOnAgentChatFace("drafts") && !(opts && opts.forceDocFace)) return;
          state.activeDraft = detail.draft;
        } catch (err) {
          if (err && err.name === "AbortError") return;
          state.activeDraft = null;
          state.selectedDraftId = null;
        }
      }
    } else {
      state.activeDraft = null;
    }
    if (isNavStale({ navSeq: seq }, "drafts")) return;
    if (isOnAgentChatFace("drafts") && !(opts && opts.forceDocFace)) return;

    const hasRunning = state.drafts.some((d) => d.gen_status === "pending" || d.gen_status === "running");
    if (hasRunning) startExtractionPolling();

    const planningProv =
      state.providers.find((p) => p.id === state.routing.planning_provider_id) ||
      state.providers.find((p) => p.id === state.routing.default_provider_id) ||
      state.providers.find((p) => p.is_default) ||
      state.providers[0];
    const planningModelLabel = planningProv ? `${planningProv.name} (${planningProv.model_name})` : "未配置模型";
    const draftAgentSessions = state.agentSessionsByModule.drafts || [];

    const container = document.getElementById("view-container");
    container.innerHTML = `
      <div class="notion-page-header no-divider">
        <div class="notion-page-top">
          <div>
            <div class="notion-page-title-wrap">
              <h1 class="page-title">计划拟定</h1>
            </div>
            <p class="page-sub">${
              isAgentMode
                ? "当前已落盘的计划草案都在这里；想排一份新计划，点右上角「+ 新建计划对话」就能展开 AI 对话窗口"
                : "参考上级高维度计划、已度过日期进展与 OKR 进度生成草案；每次同步输出硬核 / 普通 / 休闲三档推进方案"
            }</p>
          </div>
          <div class="form-row drafts-header-actions">
            <button type="button" class="btn btn-sm" id="btn-drafts-import-md">导入 MD</button>
            ${
              isAgentMode
                ? `
                  ${draftAgentSessions.length ? `<button type="button" class="btn btn-sm" id="btn-agent-history-draft">对话记录 (${draftAgentSessions.length})</button>` : ""}
                  <button type="button" class="btn btn-primary btn-sm" id="btn-agent-new-draft">+ 新建计划对话</button>
                `
                : `<span class="badge badge-draft" title="当前用于拟定与修订计划草案的模型">模型：${escapeHtml(planningModelLabel)}</span>`
            }
          </div>
        </div>
      </div>

      ${isAgentMode ? `<div id="agent-resume-slot-drafts">${renderAgentResumeStripHtml("drafts")}</div>` : ""}

      ${
        !isAgentMode
          ? `
      <!-- Inline Step-by-Step Draft Composer (Traditional Mode) -->
      <div class="draft-composer-bar">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:10px;flex-wrap:wrap">
          <strong style="font-size:13.5px;color:var(--text-strong);white-space:nowrap">新建计划草案</strong>
          <div class="form-row" style="gap:4px">
            ${["day", "week", "month", "year"]
              .map((lvl) => `<button type="button" class="chip-btn ${state.draftComposerLevel === lvl ? "active" : ""}" data-comp-lvl="${lvl}">${LEVEL_CN[lvl]}计划</button>`)
              .join("")}
          </div>
        </div>

        <div class="composer-period-row" style="margin-bottom:12px">
          <span class="composer-period-label">计划周期</span>
          <div id="draft-period-picker-slot" style="min-width:220px;max-width:280px"></div>
        </div>

        ${renderGoalKeywordCloudHtml("draft", state.draftComposerLevel, state.draftSelectedKeywords)}

        ${renderRichTextBoxHtml("draft-focus-rte", "补充你的特别诉求或约束（可选，支持 Markdown / 右下角加粗、高亮、列表，如：周三下午外出、重点推进 KR1…）")}
        <div class="rte-submit-row">
          <button type="button" class="btn btn-primary resched-icon-submit-btn" id="btn-composer-generate" title="生成硬核 / 普通 / 休闲三档计划草案" aria-label="生成三档计划草案">
            <svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M17.5 2.5L9.2 10.8"/>
              <path d="M17.5 2.5L12.2 17.5L9.2 10.8L2.5 7.8L17.5 2.5Z"/>
            </svg>
          </button>
        </div>
      </div>`
          : ""
      }

      <!-- Latest Draft Job Inline Status -->
      <div id="drafts-latest-job-slot" class="latest-job-slot"></div>

      <div class="split-layout">
        <div class="draft-list-pane drafts-drawer-pane has-scroll-body glass-panel" id="draft-list-drawer">
          <div class="field-label draft-drawer-desktop-head">所有草案 (${state.drafts.length})</div>
          <div class="draft-drawer-mobile-head">
            <span class="field-label" style="margin:0">所有草案 (${state.drafts.length})</span>
            <button type="button" class="modal-close-btn" id="btn-close-draft-drawer" aria-label="收起草案列表" title="收起">
              <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path d="M4 4l8 8M12 4l-8 8"/></svg>
            </button>
          </div>
          <div class="draft-list-scroll">
            ${
              state.drafts.length === 0
                ? `<div class="empty-state" style="padding:24px 8px">暂无计划草案，点击上方「+ 新建计划对话」即可开始</div>`
                : state.drafts
                    .map((d) => {
                      const dtParts = splitDraftTitleAndSubtitle(d.title);
                      return `
                    <div class="draft-card-item ${d.id === state.selectedDraftId ? "active" : ""}" data-draft-id="${d.id}">
                      <div class="draft-card-title" style="font-weight:500;font-size:13.5px;color:var(--text-strong);margin-bottom:2px">${escapeHtml(dtParts.title)}</div>
                      ${dtParts.subtitle ? `<div class="draft-card-subtitle">${escapeHtml(dtParts.subtitle)}</div>` : ""}
                      <div style="display:flex;align-items:center;gap:6px;font-size:11.5px;color:var(--text-muted);margin-top:4px">
                        <span class="draft-card-badge">${renderDraftCardBadgeHtml(d)}</span>
                        <span>${LEVEL_CN[d.level]} · ${escapeHtml(d.period_key)}</span>
                      </div>
                    </div>`;
                    })
                    .join("")
            }
          </div>
        </div>

        <div class="doc-with-toc">
          <div id="draft-detail-pane" class="doc-main-col">
            ${state.activeDraft ? renderDraftDetailHtml(state.activeDraft) : `<div class="glass-panel"><div class="empty-state">点击草案列表查看进度与审阅正文，或新建一份计划草案。</div></div>`}
          </div>
          <div id="draft-toc-mount" class="cc-toc-mount"></div>
        </div>
      </div>

      <div class="mobile-drafts-backdrop" id="mobile-drafts-backdrop"></div>
      <button type="button" class="mobile-drafts-fab" id="mobile-drafts-fab" aria-label="展开计划草案列表" aria-expanded="false" title="切换计划草案">
        <svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M6.8 5.5h9.7M6.8 10h9.7M6.8 14.5h9.7"/><circle cx="3.5" cy="5.5" r="1" fill="currentColor" stroke="none"/><circle cx="3.5" cy="10" r="1" fill="currentColor" stroke="none"/><circle cx="3.5" cy="14.5" r="1" fill="currentColor" stroke="none"/></svg>
        ${state.drafts.length ? `<span class="mobile-drafts-fab-badge">${state.drafts.length}</span>` : ""}
      </button>
    `;

    const btnDraftsImportMd = document.getElementById("btn-drafts-import-md");
    if (btnDraftsImportMd && window.ClothoMdImportUI) {
      btnDraftsImportMd.onclick = () =>
        window.ClothoMdImportUI.openMdImportStudio({
          defaultScope: "all",
          onCommitted: () => renderDraftsView(),
          onNavigate: (v) => switchView(v),
        });
    }

    // Bind Agent Drawer entry points when in Agent Mode
    if (isAgentMode) {
      bindAgentResumeStrip(container, "drafts");
      const btnNewAgentDraft = document.getElementById("btn-agent-new-draft");
      if (btnNewAgentDraft) {
        btnNewAgentDraft.onclick = () => openAgentDrawer("drafts", { newSession: true });
      }
      const btnHistAgentDraft = document.getElementById("btn-agent-history-draft");
      if (btnHistAgentDraft) {
        btnHistAgentDraft.onclick = () => {
          const preferred =
            state.activeAgentSessionByModule.drafts ||
            (draftAgentSessions.find((s) => s.status !== "archived") || draftAgentSessions[0] || {}).id ||
            null;
          openAgentDrawer("drafts", { sessionId: preferred });
        };
      }
      const hasPendingSeed = Boolean(state.agentPendingSeedPrompt && state.agentPendingSeedPrompt.module === "drafts");
      if (!opts.keepDrawer && (state.agentDrawerOpen.drafts || hasPendingSeed)) {
        openAgentDrawer("drafts", {
          sessionId: hasPendingSeed ? null : state.activeAgentSessionByModule.drafts,
          newSession: hasPendingSeed,
        });
      }
    }

    // Mount intuitive period picker based on selected level (Traditional Mode only)
    const periodSlot = document.getElementById("draft-period-picker-slot");
    let getSelectedPeriod = () => "";
    if (periodSlot) {
      if (state.draftComposerLevel === "day") {
        const dp = window.NotionPickers.mountDatePicker(periodSlot, {
          id: "draft-comp-date",
          value: todayStr(1),
        });
        getSelectedPeriod = () => dp.getValue();
      } else if (state.draftComposerLevel === "week") {
        const opts = buildWeekOptions(8);
        periodSlot.innerHTML = `<select id="draft-comp-select" class="select">${opts.map((o, i) => `<option value="${o.key}" ${i === 1 ? "selected" : ""}>${escapeHtml(o.label)}</option>`).join("")}</select>`;
        getSelectedPeriod = () => document.getElementById("draft-comp-select").value;
      } else if (state.draftComposerLevel === "month") {
        const opts = buildMonthOptions(12);
        periodSlot.innerHTML = `<select id="draft-comp-select" class="select">${opts.map((o, i) => `<option value="${o.key}" ${i === 1 ? "selected" : ""}>${escapeHtml(o.label)}</option>`).join("")}</select>`;
        getSelectedPeriod = () => document.getElementById("draft-comp-select").value;
      } else {
        const opts = buildYearOptions();
        periodSlot.innerHTML = `<select id="draft-comp-select" class="select">${opts.map((o, i) => `<option value="${o.key}" ${i === 1 ? "selected" : ""}>${escapeHtml(o.label)}</option>`).join("")}</select>`;
        getSelectedPeriod = () => document.getElementById("draft-comp-select").value;
      }

      document.querySelectorAll("[data-comp-lvl]").forEach((btn) => {
        btn.onclick = () => {
          state.draftComposerLevel = btn.dataset.compLvl;
          state.draftSelectedKeywords = [];
          renderDraftsView();
        };
      });
      document.querySelectorAll("[data-pacing-mode]").forEach((btn) => {
        btn.onclick = () => {
          state.draftPacingMode = btn.dataset.pacingMode || "normal";
          document.querySelectorAll("[data-pacing-mode]").forEach((el) => {
            const active = el.dataset.pacingMode === state.draftPacingMode;
            el.classList.toggle("active", active);
            el.setAttribute("aria-pressed", active ? "true" : "false");
          });
        };
      });
      bindRichTextBox("draft-focus-rte");
      bindGoalKeywordCloud(
        "draft",
        state.draftComposerLevel,
        () => state.draftSelectedKeywords,
        (next) => { state.draftSelectedKeywords = next; }
      );
    }

    renderLatestAiJobBanner("drafts");
    ensureAgentDocReturnBookmark("drafts");
    if (window.ClothoUI && typeof window.ClothoUI.applyViewBentoEffects === "function") {
      window.ClothoUI.applyViewBentoEffects(document.getElementById("view-container"), { stagger: false });
    }

    const genBtn = document.getElementById("btn-composer-generate");
    if (genBtn) {
      genBtn.onclick = async () => {
        const btn = genBtn;
        const origIconHtml = btn.innerHTML;
        btn.disabled = true;
        btn.innerHTML = `<span class="mini-spinner" style="border-top-color:currentColor"></span>`;
        try {
          const res = await request("/api/drafts/generate-async", {
            method: "POST",
            body: JSON.stringify({
              level: state.draftComposerLevel,
              period_key: getSelectedPeriod(),
              pacing_mode: state.draftPacingMode || "normal",
              priority_keywords: state.draftSelectedKeywords || [],
              user_focus: getRichTextAsMarkdown("draft-focus-rte"),
            }),
          });
          state.selectedDraftId = res.draft.id;
          state.selectedDraftVersion = null;
          state.selectedDraftViewMode = state.draftPacingMode || "normal";
          state.draftSelectedKeywords = [];
          state.prevDraftStatusMap[res.draft.id] = "pending";
          toast("已启动后台生成，AI 正在同步规划硬核 / 普通 / 休闲三档方案…", "success");
          await pollExtractionJobs(true);
          startExtractionPolling();
          await renderDraftsView();
        } catch (err) {
          toast(err.message, "error");
          btn.disabled = false;
          btn.innerHTML = origIconHtml;
        }
      };
    }

    const draftDrawer = document.getElementById("draft-list-drawer");
    const draftFab = document.getElementById("mobile-drafts-fab");
    const draftBackdrop = document.getElementById("mobile-drafts-backdrop");
    const closeDraftDrawerBtn = document.getElementById("btn-close-draft-drawer");
    const setDraftDrawerOpen = (open) => {
      const isOpen = Boolean(open);
      if (draftDrawer) draftDrawer.classList.toggle("is-open", isOpen);
      if (draftBackdrop) draftBackdrop.classList.toggle("is-open", isOpen);
      if (draftFab) {
        draftFab.classList.toggle("is-open", isOpen);
        draftFab.setAttribute("aria-expanded", isOpen ? "true" : "false");
        draftFab.setAttribute("aria-label", isOpen ? "收起计划草案列表" : "展开计划草案列表");
      }
    };
    if (draftFab) {
      draftFab.onclick = () => {
        const nextOpen = !(draftDrawer && draftDrawer.classList.contains("is-open"));
        setDraftDrawerOpen(nextOpen);
      };
    }
    if (draftBackdrop) draftBackdrop.onclick = () => setDraftDrawerOpen(false);
    if (closeDraftDrawerBtn) closeDraftDrawerBtn.onclick = () => setDraftDrawerOpen(false);

    if (state.activeDraft && state.activeDraft.id) {
      state._draftDetailCache[state.activeDraft.id] = state.activeDraft;
    }

    document.querySelectorAll(".draft-card-item").forEach((el) => {
      el.onclick = async () => {
        const targetId = el.dataset.draftId;
        setDraftDrawerOpen(false);
        if (targetId === state.selectedDraftId) return;
        state.selectedDraftId = targetId;
        state.selectedDraftVersion = null;
        state.selectedDraftViewMode = null;
        document.querySelectorAll(".draft-card-item").forEach((item) => {
          item.classList.toggle("active", item.dataset.draftId === targetId);
        });
        const detailPane = document.getElementById("draft-detail-pane");
        const cached = state._draftDetailCache[targetId];
        if (cached && detailPane) {
          state.activeDraft = cached;
          swapPanePreservingScroll(detailPane, () => {
            detailPane.innerHTML = renderDraftDetailHtml(cached);
            bindDraftDetailEvents(cached);
          });
        } else if (detailPane) {
          detailPane.classList.add("is-loading");
        }

        try {
          const detail = await request(`/api/drafts/${targetId}`);
          if (state.view !== "drafts" || state.selectedDraftId !== targetId) return;
          const prevJson = cached ? JSON.stringify(cached) : "";
          const nextJson = JSON.stringify(detail.draft);
          state.activeDraft = detail.draft;
          state._draftDetailCache[targetId] = detail.draft;
          if (detailPane) {
            detailPane.classList.remove("is-loading");
            if (!cached || prevJson !== nextJson) {
              swapPanePreservingScroll(detailPane, () => {
                detailPane.innerHTML = renderDraftDetailHtml(state.activeDraft);
                bindDraftDetailEvents(state.activeDraft);
              });
            }
          }
        } catch (err) {
          if (detailPane) detailPane.classList.remove("is-loading");
          toast(err.message, "error");
        }
      };
    });

    if (state.activeDraft) bindDraftDetailEvents(state.activeDraft);
  }

  function renderStructuredDiffNotes(curVer) {
    const raw = String((curVer && curVer.diff_notes) || "").trim();
    if (!raw) return "";
    // Clean split: strictly split by newlines first; only split single dense paragraph by Chinese semicolons (never inside decimals/times/numbers)
    let lines = raw
      .split(/\r?\n+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (lines.length === 1 && raw.length > 64 && raw.includes("；")) {
      const semiSplit = raw
        .split(/；+/)
        .map((s) => s.trim())
        .filter(Boolean);
      if (semiSplit.length > 1) lines = semiSplit;
    }
    const cleanedLines = lines
      .map((line) => line.replace(/^(?:[-*•·]|\d+[.、)）]|[①②③④⑤⑥⑦⑧⑨⑩])\s*/, "").trim())
      .filter(Boolean);
    if (!cleanedLines.length) return "";

    const DEFAULT_VISIBLE = 5;
    const hasMore = cleanedLines.length > DEFAULT_VISIBLE;
    const itemsHtml = cleanedLines
      .map((cleaned, idx) => {
        const isExtra = idx >= DEFAULT_VISIBLE;
        // Only bold clean short Chinese/English labels without digits or broken punctuation
        const kvMatch = cleaned.match(/^([\u4e00-\u9fa5A-Za-z][\u4e00-\u9fa5A-Za-z\s/_-]{1,12})[：:]\s*(.+)$/);
        const contentHtml = kvMatch
          ? `<span class="draft-ver-note-key">${escapeHtml(kvMatch[1])}：</span><span>${escapeHtml(kvMatch[2])}</span>`
          : `<span>${escapeHtml(cleaned)}</span>`;
        return `
          <li class="draft-ver-note-item ${isExtra ? "is-extra hidden" : ""}">
            <span class="draft-ver-note-idx">${idx + 1}</span>
            <div style="min-width:0;flex:1">${contentHtml}</div>
          </li>`;
      })
      .join("");

    return `
      <div class="draft-ver-notes-card">
        <div class="draft-ver-notes-head">
          <span class="draft-ver-notes-title">v${curVer.version} 版本说明</span>
          <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
            ${curVer.model_used ? `<span class="badge badge-draft">${escapeHtml(curVer.model_used)}</span>` : ""}
            <span style="font-size:11.5px;color:var(--text-muted)">共 ${cleanedLines.length} 条要点</span>
          </div>
        </div>
        <ul class="draft-ver-notes-list" id="draft-ver-notes-list">${itemsHtml}</ul>
        ${
          hasMore
            ? `
          <div class="draft-ver-notes-toggle-wrap">
            <button type="button" class="draft-ver-notes-toggle-btn" id="btn-toggle-diff-notes" data-expanded="0">
              展开全部说明（共 ${cleanedLines.length} 条） ▾
            </button>
          </div>`
            : ""
        }
      </div>
    `;
  }

  function renderDraftDetailHtml(d) {
    const isBusy = d.gen_status === "pending" || d.gen_status === "running";
    const isFailed = d.gen_status === "failed";
    const versions = d.versions || [];
    const curVer =
      versions.find((v) => v.version === state.selectedDraftVersion) || d.latest_version || versions[0];

    const progressBanner = isBusy
      ? `
        <div class="notion-callout blue" id="draft-progress-banner" style="margin-bottom:16px">
          <span class="mini-spinner" style="margin-top:3px"></span>
          <div class="callout-content">
            <div id="draft-progress-title" style="font-size:13.5px;font-weight:600;color:var(--text-strong)">AI 正在后台处理中（${d.gen_progress || 10}%）</div>
            <div id="draft-progress-step" style="font-size:12.5px;color:var(--text-muted);margin-top:3px">${escapeHtml(d.gen_step || "正在汇总 OKR 并起草计划…")}</div>
            <div class="progress-track" style="margin-top:8px"><div id="draft-progress-fill" class="progress-fill" style="width:${d.gen_progress || 10}%"></div></div>
          </div>
        </div>`
      : isFailed
      ? `
        <div class="notion-callout yellow" id="draft-progress-banner" style="margin-bottom:16px">
          <div class="callout-content">
            <div style="font-size:13.5px;font-weight:600;color:var(--danger)">草案生成 / 修订失败</div>
            <div class="toast-error-msg" style="margin-top:6px;margin-bottom:8px">${escapeHtml(d.gen_error || d.gen_step)}</div>
            <div class="form-row">
              <button class="btn btn-sm" id="btn-copy-draft-err">复制报错</button>
              <button class="btn btn-primary btn-sm" id="btn-retry-draft">重新生成</button>
            </div>
          </div>
        </div>`
      : "";

    if (!curVer) {
      return `
        <div class="glass-panel draft-doc-panel">
          <div class="draft-header-stack">
            <h2 class="draft-detail-title">${escapeHtml(d.title)}</h2>
            <div class="draft-meta-row">
              <span class="badge badge-draft">${LEVEL_CN[d.level]}计划 · ${escapeHtml(d.period_key)}</span>
              ${d.status === "approved" ? `<span class="badge badge-approved">已采纳入库</span>` : `<span class="badge badge-P2">待审阅</span>`}
            </div>
            <div class="draft-actions-row">
              <span></span>
              <button type="button" class="task-icon-btn danger" id="btn-del-draft" title="废弃草案" aria-label="废弃草案">${TASK_ICONS.del}</button>
            </div>
          </div>
          ${progressBanner || `<div class="empty-state">暂无版本内容</div>`}
        </div>`;
    }

    const structured = curVer.structured || {};
    const modeVariants = structured.mode_variants && typeof structured.mode_variants === "object" ? structured.mode_variants : null;
    const defaultMode = structured.default_pacing_mode || "normal";
    const activeMode =
      modeVariants && state.selectedDraftViewMode && modeVariants[state.selectedDraftViewMode]
        ? state.selectedDraftViewMode
        : modeVariants && modeVariants[defaultMode]
        ? defaultMode
        : null;
    const activeVariant = activeMode && modeVariants ? modeVariants[activeMode] : null;
    const displayMarkdown = (activeVariant && activeVariant.markdown) || curVer.markdown_content;
    const goals = (activeVariant && Array.isArray(activeVariant.goals) && activeVariant.goals.length ? activeVariant.goals : structured.goals) || [];
    const tasks = (activeVariant && Array.isArray(activeVariant.tasks) && activeVariant.tasks.length ? activeVariant.tasks : structured.tasks) || [];

    const modeSwitcherHtml = renderThreeModeTabsHtml({
      variants: modeVariants,
      activeMode,
      fallbackTasksCount: Array.isArray(structured.tasks) ? structured.tasks.length : 0,
      modeAttr: "data-draft-view-mode",
      countSuffix: " 项任务",
      headerText: "三档推进方案对比",
      headerTip: "点选卡片 Tab 查看各档推进预测、周期预估与节奏说明，满意后点击右上角采纳落盘",
      goalsList: state.goals || [],
    });

    const isAgentSource = structured.source === "agent_chat" || curVer.model_used === "agent-chat";
    const resolvedModelName =
      curVer.model_used && curVer.model_used !== "agent-chat" ? curVer.model_used : "";

    const versionOptions = versions
      .map((v) => {
        const mLabel = v.model_used && v.model_used !== "agent-chat" ? v.model_used : "AI";
        return `<option value="${v.version}" ${v.version === curVer.version ? "selected" : ""}>v${v.version} · ${escapeHtml(mLabel)}</option>`;
      })
      .join("");

    const { title: mainDraftTitle, subtitle: draftSubtitle } = splitDraftTitleAndSubtitle(d.title, structured.subtitle || "");

    const bodyContent =
      state.draftSubView === "markdown"
        ? `<div class="md-body">${renderMarkdown(displayMarkdown)}</div>`
        : `
          ${
            goals.length
              ? `<div id="draft-sec-goals" class="field-label">拟写入目标 (${goals.length})</div>
                 ${goals.map((g) => `<div class="comment-item"><span class="badge badge-draft">${escapeHtml(g.level || d.level)}</span> <strong>${escapeHtml(g.title)}</strong><div style="color:var(--text-muted);margin-top:3px">${escapeHtml(g.description || "")}</div></div>`).join("")}`
              : ""
          }
          <div id="draft-sec-tasks" class="field-label" ${goals.length ? `style="margin-top:16px"` : ""}>拟写入任务 (${tasks.length})</div>
          ${
            tasks.length
              ? groupDraftTasksByGranularity(tasks, d.level)
                  .map(
                    (grp) => `
                    <div class="draft-task-group">
                      <div class="draft-task-group-head">
                        <span class="draft-task-group-title">${escapeHtml(grp.label)}</span>
                        ${grp.sublabel ? `<span class="draft-task-group-sub">${escapeHtml(grp.sublabel)}</span>` : ""}
                        <span class="draft-task-group-count">${grp.tasks.length} 项</span>
                      </div>
                      <div class="draft-task-group-body">
                        ${grp.tasks
                          .map((t) => {
                            const dueVal = t.due_date || t.scheduled_date || "";
                            const parsedT = splitTaskTagAndTitle(t.title || "", t.goal_tag || "");
                            const timeInfo =
                              d.level === "day"
                                ? `<span style="font-size:12px;color:var(--text-muted);white-space:nowrap">${escapeHtml(t.scheduled_date || "")} ${escapeHtml(t.start_time || "")}${t.end_time ? "–" + escapeHtml(t.end_time) : ""}</span>`
                                : dueVal
                                ? `<span class="badge badge-draft">${d.level === "week" ? escapeHtml(dueVal) : `截止 ${escapeHtml(dueVal)}`}</span>`
                                : "";
                            return `<div class="comment-item"><div style="display:flex;flex-wrap:wrap;align-items:center;gap:6px"><span class="badge badge-${t.priority || "P1"}">${t.priority || "P1"}</span><strong>${escapeHtml(parsedT.title)}</strong>${parsedT.tag ? `<span class="task-goal-tag-pill">${escapeHtml(parsedT.tag)}</span>` : ""}${timeInfo}</div>${t.description ? `<div style="font-size:12.5px;color:var(--text-muted);margin-top:4px;line-height:1.5">${escapeHtml(t.description)}</div>` : ""}</div>`;
                          })
                          .join("")}
                      </div>
                    </div>`
                  )
                  .join("")
              : `<p class="page-sub">无任务条目</p>`
          }
        `;

    const nextSubViewLabel = state.draftSubView === "markdown" ? "切换成结构化任务清单" : "切换成计划文档";
    const subViewIcon = state.draftSubView === "markdown" ? ICONS.listView(15) : ICONS.docView(15);

    const commentsHtml = (d.comments || [])
      .map(
        (c) => `
        <div class="comment-item ${c.resolved ? "resolved" : ""}">
          <div style="display:flex;flex-wrap:wrap;justify-content:space-between;gap:6px;font-size:11.5px;color:var(--text-muted);margin-bottom:4px">
            <span>针对 v${c.version} 的调整建议</span>
            <span>${c.resolved ? "已纳入新版" : "待 AI 修订"}</span>
          </div>
          <div>${escapeHtml(c.content)}</div>
        </div>`
      )
      .join("");

    return `
      <div class="glass-panel draft-doc-panel">
        <div class="draft-header-stack" id="draft-sec-header">
          <div class="draft-title-group">
            <h2 class="draft-detail-title">${escapeHtml(mainDraftTitle)}</h2>
            ${draftSubtitle ? `<p class="draft-detail-subtitle">${escapeHtml(draftSubtitle)}</p>` : ""}
          </div>
          <div class="draft-meta-row">
            <span class="badge badge-draft">${LEVEL_CN[d.level]}计划 · ${escapeHtml(d.period_key)}</span>
            ${
              d.status === "approved"
                ? `<span class="badge badge-approved">✓ 已采纳入库</span>`
                : `<span class="badge badge-P1">待审阅采纳</span>`
            }
            ${isAgentSource ? `<span class="badge badge-draft">对话生成</span>` : ""}
            ${resolvedModelName ? `<span class="badge badge-P2">模型：${escapeHtml(resolvedModelName)}</span>` : ""}
            ${d.notion_page_id ? `<span class="badge badge-done">已留痕 Notion</span>` : ""}
          </div>
          <div class="draft-actions-row">
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
              <span style="font-size:12px;color:var(--text-muted)">历史版本</span>
              <select id="draft-ver-select" class="select" style="width:auto;min-width:170px;height:32px">${versionOptions}</select>
            </div>
            <div class="form-row">
              ${
                d.status !== "approved"
                  ? `<button class="btn btn-primary btn-sm" id="btn-approve-draft" data-approve-mode="${escapeHtml(activeMode || "")}" ${isBusy ? "disabled" : ""}>${activeMode ? `采纳${escapeHtml((PACING_MODE_META[activeMode] || {}).label || "")}并落盘` : "采纳并落盘"}</button>`
                  : ""
              }
              <button type="button" class="task-icon-btn danger" id="btn-del-draft" title="废弃草案" aria-label="废弃草案">${TASK_ICONS.del}</button>
            </div>
          </div>
        </div>

        ${progressBanner}
        ${modeSwitcherHtml ? `<div id="draft-sec-modes">${modeSwitcherHtml}</div>` : ""}
        ${renderStructuredDiffNotes(curVer) ? `<div id="draft-sec-notes">${renderStructuredDiffNotes(curVer)}</div>` : ""}

        <div class="draft-content-section" id="draft-sec-body">
          <div class="draft-content-head">
            <span class="draft-content-label">${state.draftSubView === "markdown" ? "计划文档" : `结构化任务清单 (${tasks.length} 项)`}</span>
            <button type="button" class="draft-view-switch-btn info-tip-trigger is-align-right" id="btn-toggle-draft-subview" aria-label="${nextSubViewLabel}">
              ${subViewIcon}
              <span class="info-tip-popover" role="tooltip">${nextSubViewLabel}</span>
            </button>
          </div>
          ${bodyContent}
        </div>
      </div>

      <div class="card" id="draft-sec-comments" style="margin-top:24px">
        <div class="card-header">
          <h3 class="card-title">审阅评论与迭代调整</h3>
          ${d.status === "approved" ? `<span class="badge badge-approved">已采纳 · 已锁定</span>` : ""}
        </div>
        ${
          d.status === "approved"
            ? `
              ${commentsHtml || `<p class="page-sub" style="margin:0 0 10px">历史审阅无额外评论记录。</p>`}
              <div class="notion-callout" style="margin:10px 0 0;padding:10px 12px">
                <div class="callout-content" style="font-size:12.5px;color:var(--text-muted)">该计划草案已采纳入库，不再支持新增评论或 AI 修订。如需调整具体日程，请前往「日程安排」页面修改。</div>
              </div>`
            : `
              ${commentsHtml || `<p class="page-sub" style="margin:0 0 10px">在下方留下你的调整建议，AI 将异步修订为 v${d.current_version + 1}，直到你满意并点击「采纳并落盘」。</p>`}
              <textarea id="draft-comment-input" class="textarea" placeholder="写下你的调整意见，例如：周三下午有外出请空出来；优先补齐 KR1 的滞后进度…">${escapeHtml(state.draftCommentCache[d.id] || "")}</textarea>
              <div class="form-row" style="justify-content:flex-end;margin-top:10px">
                <button class="btn btn-sm" id="btn-add-comment-only" ${isBusy ? "disabled" : ""}>仅保存建议</button>
                <button class="btn btn-primary btn-sm" id="btn-revise-draft" ${isBusy ? "disabled" : ""}>提交建议并让 AI 修订为 v${d.current_version + 1}</button>
              </div>`
        }
      </div>
    `;
  }

  function mountDraftToc(d) {
    const tocMount = document.getElementById("draft-toc-mount");
    const detailPane = document.getElementById("draft-detail-pane");
    if (!tocMount || !detailPane || !window.ClothoComponents) return;
    if (!d) {
      window.ClothoComponents.destroyToc("draft-toc");
      tocMount.innerHTML = "";
      return;
    }
    const items = [];
    if (document.getElementById("draft-sec-header")) items.push({ id: "draft-sec-header", label: "草案概览", level: 1 });
    if (document.getElementById("draft-sec-modes")) items.push({ id: "draft-sec-modes", label: "三档推进方案", level: 1 });
    if (document.getElementById("draft-sec-notes")) items.push({ id: "draft-sec-notes", label: "版本说明", level: 1 });
    if (document.getElementById("draft-sec-body")) {
      const isMd = state.draftSubView === "markdown";
      items.push({ id: "draft-sec-body", label: isMd ? "计划文档" : "结构化任务清单", level: 1 });
      if (isMd) {
        const mdEl = detailPane.querySelector(".md-body");
        const mdHeadings = window.ClothoComponents.collectHeadingsFromContainer(mdEl, {
          prefix: "draft-md-h",
          selector: "h1, h2, h3",
        });
        mdHeadings.forEach((h) => items.push({ id: h.id, label: h.label, level: 2 }));
      } else {
        if (document.getElementById("draft-sec-goals")) items.push({ id: "draft-sec-goals", label: "拟写入目标", level: 2 });
        if (document.getElementById("draft-sec-tasks")) items.push({ id: "draft-sec-tasks", label: "拟写入任务", level: 2 });
      }
    }
    if (document.getElementById("draft-sec-comments")) items.push({ id: "draft-sec-comments", label: "审阅评论与迭代", level: 1 });
    window.ClothoComponents.mountTocRail(tocMount, {
      key: "draft-toc",
      title: (window.ClothoI18n && window.ClothoI18n.t("toc.drafts")) || "草案目录",
      offsetTop: 88,
      isActiveView: () => state.view === "drafts",
      items,
    });
  }

  function bindDraftDetailEvents(d) {
    mountDraftToc(d);
    const delBtn = document.getElementById("btn-del-draft");
    if (delBtn) {
      delBtn.onclick = async () => {
        const resDlg = await showDiscardReasonDialog({
          title: "废弃计划草案并记录原因",
          message: `草案「${d.title}」将被移入废弃箱，原因将记录到你的 AI 优化数据集。`,
          quickReasons: [
            "计划密度太高、不够现实",
            "任务拆解太碎或太空泛",
            "偏离当前阶段重点目标",
            "三档节奏方案都不符合当下状态",
          ],
          confirmText: "确认废弃草案",
        });
        if (!resDlg || !resDlg.confirmed) return;
        const res = await request(`/api/drafts/${d.id}/discard`, {
          method: "POST",
          body: JSON.stringify({ reason: resDlg.reason }),
        });
        const days = (res && res.retention_days) || 14;
        toast(`草案已废弃并记入 AI 参考数据集（可在废弃箱还原，${days} 天后自动清理）`, "success");
        if (res && res.promotion_suggestion) {
          showDiscardPromotionCard(res.promotion_suggestion);
        }
        state.selectedDraftId = null;
        delete state._draftDetailCache[d.id];
        await refreshGlobalStatus();
        await renderDraftsView();
      };
    }

    const copyErrBtn = document.getElementById("btn-copy-draft-err");
    if (copyErrBtn) {
      copyErrBtn.onclick = async () => {
        await copyText(d.gen_error || "");
        copyErrBtn.textContent = "已复制 ✓";
        setTimeout(() => { copyErrBtn.textContent = "复制报错"; }, 1600);
      };
    }

    const retryBtn = document.getElementById("btn-retry-draft");
    if (retryBtn) {
      retryBtn.onclick = async () => {
        try {
          await request(`/api/drafts/${d.id}/retry`, { method: "POST" });
          state.prevDraftStatusMap[d.id] = "pending";
          toast("已重新启动后台生成", "success");
          await pollExtractionJobs(true);
          startExtractionPolling();
          await renderDraftsView();
        } catch (err) { toast(err.message, "error"); }
      };
    }

    const verSel = document.getElementById("draft-ver-select");
    if (!verSel) return;

    verSel.onchange = (e) => {
      state.selectedDraftVersion = Number(e.target.value);
      state.selectedDraftViewMode = null;
      const pane = document.getElementById("draft-detail-pane");
      swapPanePreservingScroll(pane, () => {
        pane.innerHTML = renderDraftDetailHtml(d);
        bindDraftDetailEvents(d);
      });
    };
    document.querySelectorAll("[data-draft-view-mode]").forEach((btn) => {
      btn.onclick = () => {
        state.selectedDraftViewMode = btn.dataset.draftViewMode;
        const pane = document.getElementById("draft-detail-pane");
        swapPanePreservingScroll(pane, () => {
          pane.innerHTML = renderDraftDetailHtml(d);
          bindDraftDetailEvents(d);
        });
      };
    });
    const toggleNotesBtn = document.getElementById("btn-toggle-diff-notes");
    if (toggleNotesBtn) {
      toggleNotesBtn.onclick = () => {
        const expanded = toggleNotesBtn.dataset.expanded === "1";
        const nextExp = !expanded;
        toggleNotesBtn.dataset.expanded = nextExp ? "1" : "0";
        const listEl = document.getElementById("draft-ver-notes-list");
        if (listEl) {
          listEl.querySelectorAll(".draft-ver-note-item.is-extra").forEach((li) => {
            li.classList.toggle("hidden", !nextExp);
          });
          const totalCnt = listEl.querySelectorAll(".draft-ver-note-item").length;
          toggleNotesBtn.textContent = nextExp ? "收起版本说明 ▴" : `展开全部说明（共 ${totalCnt} 条） ▾`;
        }
      };
    }
    const toggleSubViewBtn = document.getElementById("btn-toggle-draft-subview");
    if (toggleSubViewBtn) {
      toggleSubViewBtn.onclick = () => {
        state.draftSubView = state.draftSubView === "markdown" ? "structured" : "markdown";
        const pane = document.getElementById("draft-detail-pane");
        swapPanePreservingScroll(pane, () => {
          pane.innerHTML = renderDraftDetailHtml(d);
          bindDraftDetailEvents(d);
        });
      };
    }

    const approveBtn = document.getElementById("btn-approve-draft");
    if (approveBtn) {
      approveBtn.onclick = async () => {
        const chosenMode = approveBtn.dataset.approveMode || "";
        approveBtn.disabled = true;
        approveBtn.textContent = "同步落盘中…";
        try {
          const res = await request(`/api/drafts/${d.id}/approve`, {
            method: "POST",
            body: JSON.stringify(chosenMode ? { selected_mode: chosenMode } : {}),
          });
          if (d.level === "week") {
            toast("周计划已采纳（仅作为日计划参考，不写入 Notion Calendar）", "success");
          } else if (d.level === "month" || d.level === "year") {
            toast(`已采纳入库：新增 ${res.created_goals.length} 个目标、${res.created_tasks.length} 项 DDL（同步至 Notion 年月 DDL 库）`, "success");
          } else {
            toast(`已采纳入库：新增 ${res.created_goals.length} 个目标、${res.created_tasks.length} 项日程`, "success");
          }
          await refreshGlobalStatus();
          await renderDraftsView();
        } catch (err) {
          toast(err.message, "error");
          approveBtn.disabled = false;
          approveBtn.textContent = chosenMode ? `采纳${(PACING_MODE_META[chosenMode] || {}).label || ""}并落盘` : "采纳并落盘";
        }
      };
    }

    const commentInput = document.getElementById("draft-comment-input");
    if (commentInput) {
      commentInput.oninput = () => {
        state.draftCommentCache[d.id] = commentInput.value;
      };
    }

    const addCommentBtn = document.getElementById("btn-add-comment-only");
    if (addCommentBtn) {
      addCommentBtn.onclick = async () => {
        const content = document.getElementById("draft-comment-input").value.trim();
        if (!content) return toast("请输入调整建议", "error");
        try {
          const res = await request(`/api/drafts/${d.id}/comments`, {
            method: "POST",
            body: JSON.stringify({ content }),
          });
          delete state.draftCommentCache[d.id];
          state.activeDraft = res.draft;
          toast("建议已保存", "success");
          const detailPane = document.getElementById("draft-detail-pane");
          if (detailPane) {
            detailPane.innerHTML = renderDraftDetailHtml(state.activeDraft);
            bindDraftDetailEvents(state.activeDraft);
          }
        } catch (err) { toast(err.message, "error"); }
      };
    }

    const reviseBtn = document.getElementById("btn-revise-draft");
    if (reviseBtn) {
      reviseBtn.onclick = async () => {
        const comment = document.getElementById("draft-comment-input").value.trim();
        const btn = reviseBtn;
        btn.disabled = true;
        btn.textContent = "提交中…";
        try {
          const res = await request(`/api/drafts/${d.id}/revise-async`, {
            method: "POST",
            body: JSON.stringify({ comment: comment || null }),
          });
          delete state.draftCommentCache[d.id];
          state.selectedDraftVersion = null;
          state.prevDraftStatusMap[d.id] = "pending";
          state.activeDraft = res.draft;
          toast("已提交你的调整建议，AI 正在后台修订新版…", "success");
          const detailPane = document.getElementById("draft-detail-pane");
          if (detailPane) {
            detailPane.innerHTML = renderDraftDetailHtml(state.activeDraft);
            bindDraftDetailEvents(state.activeDraft);
          }
          const cardBadge = document.querySelector(`.draft-card-item[data-draft-id="${d.id}"] .draft-card-badge`);
          if (cardBadge) cardBadge.innerHTML = renderDraftCardBadgeHtml(state.activeDraft);
          await pollExtractionJobs(true);
          startExtractionPolling();
        } catch (err) {
          toast(err.message, "error");
          btn.disabled = false;
          btn.textContent = `提交建议并让 AI 修订为 v${d.current_version + 1}`;
        }
      };
    }
  }

  function openGenerateDraftModal(level) {
    state.draftComposerLevel = level || "day";
    if (state.view !== "drafts") {
      switchView("drafts");
    } else {
      renderDraftsView();
    }
  }

  // =========================================================================
  // VIEW 3: OKR MANAGEMENT (MONTH/WEEK DIMENSION GROUPING + DECOMPOSE WEEKLY)
  // =========================================================================
  async function renderGoalsView(navCtx = null, opts = {}) {
    if (isOnAgentChatFace("goals") && !(opts && opts.forceDocFace)) {
      refreshEdgeTabsForModule("goals");
      if (typeof refreshTodayFloatPanelIfOpen === "function") {
        refreshTodayFloatPanelIfOpen("goals");
      }
      return;
    }
    const seq = navCtx ? navCtx.navSeq : state._navSeq;
    const signal = navCtx ? navCtx.signal : undefined;
    const reqOpts = signal ? { signal } : {};
    const curYear = todayStr(0).slice(0, 4);
    const isAgentMode = state.interactionMode === "agent";
    const [res, tagRes, agentSessRes] = await Promise.all([
      request("/api/goals", reqOpts),
      request(`/api/tags?year_key=${encodeURIComponent(curYear)}`, reqOpts).catch(() => null),
      isAgentMode ? request("/api/agent/sessions?module=goals", reqOpts).catch(() => ({ sessions: [] })) : Promise.resolve(null),
    ]);
    if (isNavStale({ navSeq: seq }, "goals")) return;
    if (isOnAgentChatFace("goals") && !(opts && opts.forceDocFace)) return;
    state.goals = res.goals || [];
    state._goalsFetchedAt = Date.now();
    if (tagRes && Array.isArray(tagRes.tags)) {
      state.goalTagsByYear[curYear] = tagRes.tags;
    }
    if (agentSessRes && Array.isArray(agentSessRes.sessions)) {
      state.agentSessionsByModule.goals = agentSessRes.sessions;
    }

    // Cold start in Agent Mode (zero existing goals): show full-page welcoming Agent Workspace unless explicitly viewing doc face
    if (isAgentMode && state.goals.length === 0 && !state.agentShowClassicSubView.goals && !(opts && opts.forceDocFace)) {
      return await renderAgentWorkspaceView("goals", navCtx);
    }
    const curYearTags = state.goalTagsByYear[curYear] || [];
    const goalById = Object.fromEntries(state.goals.map((g) => [g.id, g]));
    const draftGoals = state.goals.filter(
      (g) => g.is_draft || g.extraction_status === "pending" || g.extraction_status === "running" || g.extraction_status === "failed"
    );
    const formalGoals = state.goals.filter((g) => !draftGoals.includes(g));
    const counts = {
      all: formalGoals.length,
      year: formalGoals.filter((g) => g.level === "year").length,
      month: formalGoals.filter((g) => g.level === "month").length,
      week: formalGoals.filter((g) => g.level === "week").length,
    };

    const hasActive = draftGoals.some((g) => g.extraction_status === "pending" || g.extraction_status === "running");
    if (hasActive) startExtractionPolling();

    // Build period-grouped body HTML according to active tab
    let groupedHtml = "";
    if (state.goalsFilter === "year") {
      const years = {};
      for (const g of formalGoals.filter((x) => x.level === "year")) {
        years[g.period_key] = years[g.period_key] || [];
        years[g.period_key].push(g);
      }
      const keys = Object.keys(years).sort().reverse();
      groupedHtml = keys.length
        ? keys
            .map(
              (yk) => `
              <div class="period-group">
                <div class="period-group-header">
                  <span class="period-group-title">${escapeHtml(yk)} 年年度 OKR <span style="font-weight:400;color:var(--text-faint);font-size:12.5px">${years[yk].length}</span></span>
                </div>
                ${years[yk].map((g) => renderOkrCard(g, goalById)).join("")}
              </div>`
            )
            .join("")
        : `<div class="glass-panel"><div class="empty-state">还没有年度目标呢，点右上角「AI 生成年度目标」聊几句就能出草案，或者点「+ 新建 OKR」自己写</div></div>`;
    } else if (state.goalsFilter === "week") {
      const weeks = {};
      for (const g of formalGoals.filter((x) => x.level === "week")) {
        weeks[g.period_key] = weeks[g.period_key] || [];
        weeks[g.period_key].push(g);
      }
      const keys = Object.keys(weeks).sort().reverse();
      groupedHtml = keys.length
        ? keys
            .map((wk) => {
              const info = isoWeekInfo(wk);
              return `
              <div class="period-group">
                <div class="period-group-header">
                  <span class="period-group-title">${escapeHtml(info.label)} <span style="font-weight:400;color:var(--text-faint);font-size:12.5px">${weeks[wk].length}</span></span>
                  <span style="font-size:12px;color:var(--text-muted)">归属 ${escapeHtml(formatMonthTitle(info.monthKey))}</span>
                </div>
                ${weeks[wk].map((g) => renderOkrCard(g, goalById)).join("")}
              </div>`;
            })
            .join("")
        : `<div class="glass-panel"><div class="empty-state">还没有周度目标呢，去月度目标卡片上点一下「拆解周 OKR」就能直接拆出来</div></div>`;
    } else {
      // "all" or "month": group cleanly by Month Dimension (Monthly OKRs + nested Weekly OKRs of that month!)
      const yearList = state.goalsFilter === "all" ? formalGoals.filter((g) => g.level === "year") : [];
      const monthBuckets = {};
      const ensureBucket = (mk) => {
        if (!monthBuckets[mk]) monthBuckets[mk] = { months: [], weeksByKey: {} };
        return monthBuckets[mk];
      };

      for (const g of formalGoals.filter((x) => x.level === "month")) {
        ensureBucket(g.period_key).months.push(g);
      }
      if (state.goalsFilter === "all") {
        for (const g of formalGoals.filter((x) => x.level === "week")) {
          const parentM = g.parent_id && goalById[g.parent_id] && goalById[g.parent_id].level === "month"
            ? goalById[g.parent_id].period_key
            : isoWeekInfo(g.period_key).monthKey;
          const bucket = ensureBucket(parentM);
          bucket.weeksByKey[g.period_key] = bucket.weeksByKey[g.period_key] || [];
          bucket.weeksByKey[g.period_key].push(g);
        }
      }

      const monthKeys = Object.keys(monthBuckets).sort().reverse();
      const yearsSection = yearList.length
        ? `
          <div class="period-group" id="goal-sec-year">
            <div class="period-group-header">
              <span class="period-group-title">年度 OKR 总览 <span style="font-weight:400;color:var(--text-faint);font-size:12.5px">${yearList.length}</span></span>
            </div>
            ${yearList.map((g) => renderOkrCard(g, goalById)).join("")}
          </div>`
        : "";

      const monthsSection = monthKeys.length
        ? monthKeys
            .map((mk) => {
              const b = monthBuckets[mk];
              const wKeys = Object.keys(b.weeksByKey).sort();
              const weekBlocks = wKeys.length
                ? `
                  <div class="period-sub-weeks">
                    ${wKeys
                      .map((wk) => {
                        const info = isoWeekInfo(wk);
                        return `
                        <div class="period-sub-label">↳ ${escapeHtml(info.label)}（周度 OKR）</div>
                        ${b.weeksByKey[wk].map((wg) => renderOkrCard(wg, goalById)).join("")}`;
                      })
                      .join("")}
                  </div>`
                : "";
              return `
              <div class="period-group" id="goal-sec-month-${escapeHtml(mk)}">
                <div class="period-group-header">
                  <span class="period-group-title">${escapeHtml(formatMonthTitle(mk))} <span style="font-weight:400;color:var(--text-faint);font-size:12.5px">${b.months.length} 月度${wKeys.length ? ` · ${wKeys.length} 周` : ""}</span></span>
                  <button class="btn btn-ghost btn-sm" data-new-okr-month="${escapeHtml(mk)}">+ 新建本月 OKR</button>
                </div>
                ${b.months.length ? b.months.map((g) => renderOkrCard(g, goalById)).join("") : `<div style="font-size:12.5px;color:var(--text-faint);padding:4px 0 8px">本月暂无月度 OKR</div>`}
                ${weekBlocks}
              </div>`;
            })
            .join("")
        : !yearsSection
        ? `<div class="glass-panel"><div class="empty-state">暂无已发布的 OKR，点击右上角「AI 生成年度目标」或「+ 新建 OKR」开始制定</div></div>`
        : "";

      groupedHtml = yearsSection + monthsSection;
    }

    const goalAgentSessions = state.agentSessionsByModule.goals || [];
    const container = document.getElementById("view-container");
    container.innerHTML = `
      <div class="notion-page-header no-divider">
        <div class="notion-page-top">
          <div>
            <div class="notion-page-title-wrap">
              <h1 class="page-title">目标制定</h1>
            </div>
            <p class="page-sub">${
              isAgentMode
                ? "当前已制定的 OKR 目标都在这里；想立新目标或拆解新周期，点右上角「+ 新建目标对话」展开对话窗口"
                : "支持 AI 对话式生成年度目标并一键拆解月度 / 周度 OKR；未归类周度 OKR 支持一键关联月度目标"
            }</p>
          </div>
          <div class="form-row">
            <button class="btn btn-sm" id="btn-manage-tags">
              <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 8.5V3.5a1 1 0 0 1 1-1h5l5.3 5.3a1.4 1.4 0 0 1 0 2l-3.5 3.5a1.4 1.4 0 0 1-2 0L2.5 8.5z"/><circle cx="5.5" cy="5.5" r="0.9" fill="currentColor" stroke="none"/></svg>
              <span>目标标签 (${curYearTags.length}/12)</span>
            </button>
            <button class="btn btn-sm" id="btn-goals-import-md">导入 Markdown</button>
            ${
              isAgentMode
                ? `
                  ${goalAgentSessions.length ? `<button class="btn btn-sm" id="btn-agent-history-goal">对话记录 (${goalAgentSessions.length})</button>` : ""}
                  <button class="btn btn-sm" id="btn-go-review">复盘回写进度</button>
                  <button class="btn btn-sm" id="btn-new-goal">+ 手动新建</button>
                  <button class="btn btn-primary btn-sm" id="btn-agent-new-goal">+ 新建目标对话</button>
                `
                : `
                  <button class="btn btn-sm" id="btn-annual-wizard">AI 生成年度目标</button>
                  <button class="btn btn-sm" id="btn-go-review">复盘回写进度</button>
                  <button class="btn btn-primary btn-sm" id="btn-new-goal">+ 新建 OKR</button>
                `
            }
          </div>
        </div>
      </div>

      ${isAgentMode ? `<div id="agent-resume-slot-goals">${renderAgentResumeStripHtml("goals")}</div>` : ""}

      <div id="goals-latest-job-slot" class="latest-job-slot"></div>

      <div class="doc-with-toc">
        <div id="goals-main-col" class="doc-main-col">
          ${
            draftGoals.length
              ? `
            <div class="section-block" id="goal-sec-drafts">
              <div class="section-header">
                <h2 class="section-title">待审阅草稿与后台提炼 <span style="font-weight:400;color:var(--text-faint);font-size:13px">${draftGoals.length}</span></h2>
              </div>
              ${draftGoals.map((g) => renderOkrCard(g, goalById)).join("")}
            </div>`
              : ""
          }

          <div class="notion-tabs">
            <button class="notion-tab ${state.goalsFilter === "all" ? "active" : ""}" data-gfilter="all">按月全景 (${counts.all})</button>
            <button class="notion-tab ${state.goalsFilter === "month" ? "active" : ""}" data-gfilter="month">月度 (${counts.month})</button>
            <button class="notion-tab ${state.goalsFilter === "week" ? "active" : ""}" data-gfilter="week">周度 (${counts.week})</button>
            <button class="notion-tab ${state.goalsFilter === "year" ? "active" : ""}" data-gfilter="year">年度 (${counts.year})</button>
          </div>

          ${groupedHtml}
        </div>
        <div id="goals-toc-mount" class="cc-toc-mount"></div>
      </div>
    `;

    document.getElementById("btn-new-goal").onclick = () =>
      openGoalModal(null, state.goalsFilter === "all" ? "month" : state.goalsFilter);
    document.getElementById("btn-manage-tags").onclick = () => openGoalTagsModal(curYear);
    const goalsImportMdBtn = document.getElementById("btn-goals-import-md");
    if (goalsImportMdBtn && window.ClothoMdImportUI) {
      goalsImportMdBtn.onclick = () =>
        window.ClothoMdImportUI.openMdImportStudio({
          defaultScope: "all",
          onCommitted: () => {
            state._goalsFetchedAt = 0;
            renderGoalsView();
          },
          onNavigate: (v) => switchView(v),
        });
    }
    const annualWizBtn = document.getElementById("btn-annual-wizard");
    if (annualWizBtn) annualWizBtn.onclick = () => openAnnualGoalWizardModal();
    document.getElementById("btn-go-review").onclick = () => switchView("reviews");

    if (isAgentMode) {
      bindAgentResumeStrip(container, "goals");
      const btnNewAgentGoal = document.getElementById("btn-agent-new-goal");
      if (btnNewAgentGoal) {
        btnNewAgentGoal.onclick = () => openAgentDrawer("goals", { newSession: true });
      }
      const btnHistAgentGoal = document.getElementById("btn-agent-history-goal");
      if (btnHistAgentGoal) {
        btnHistAgentGoal.onclick = () => {
          const preferred =
            state.activeAgentSessionByModule.goals ||
            (goalAgentSessions.find((s) => s.status !== "archived") || goalAgentSessions[0] || {}).id ||
            null;
          openAgentDrawer("goals", { sessionId: preferred });
        };
      }
      const hasPendingSeed = Boolean(state.agentPendingSeedPrompt && state.agentPendingSeedPrompt.module === "goals");
      if (!opts.keepDrawer && (state.agentDrawerOpen.goals || hasPendingSeed)) {
        openAgentDrawer("goals", {
          sessionId: hasPendingSeed ? null : state.activeAgentSessionByModule.goals,
          newSession: hasPendingSeed,
        });
      }
    }
    renderLatestAiJobBanner("goals");
    ensureAgentDocReturnBookmark("goals");
    if (window.ClothoUI && typeof window.ClothoUI.applyViewBentoEffects === "function") {
      window.ClothoUI.applyViewBentoEffects(document.getElementById("view-container"), { stagger: false });
    }

    // Mount OKR Goals sticky TOC rail
    const goalsTocMount = document.getElementById("goals-toc-mount");
    const goalsMainCol = document.getElementById("goals-main-col");
    if (goalsTocMount && goalsMainCol && window.ClothoComponents) {
      const tocItems = [];
      if (document.getElementById("goal-sec-drafts")) {
        tocItems.push({ id: "goal-sec-drafts", label: "待审阅草稿", level: 1, meta: String(draftGoals.length) });
      }
      const periodGroups = goalsMainCol.querySelectorAll(".period-group");
      if (periodGroups.length) {
        periodGroups.forEach((grp, idx) => {
          if (!grp.id) grp.id = `goal-grp-${idx + 1}`;
          const grpTitleEl = grp.querySelector(".period-group-title");
          const rawGrp = grpTitleEl ? (grpTitleEl.childNodes[0]?.textContent || grpTitleEl.textContent || "").trim() : `分组 ${idx + 1}`;
          tocItems.push({ id: grp.id, label: rawGrp, level: 1 });
          grp.querySelectorAll(".okr-card[id]").forEach((card) => {
            const tEl = card.querySelector(".okr-title");
            const pctEl = card.querySelector(".okr-pct-btn > span:last-child");
            if (tEl) {
              tocItems.push({
                id: card.id,
                label: (tEl.textContent || "").trim(),
                level: 2,
                meta: pctEl ? (pctEl.textContent || "").trim() : "",
              });
            }
          });
        });
      } else {
        goalsMainCol.querySelectorAll(".okr-card[id]").forEach((card) => {
          const tEl = card.querySelector(".okr-title");
          const pctEl = card.querySelector(".okr-pct-btn > span:last-child");
          if (tEl) {
            tocItems.push({
              id: card.id,
              label: (tEl.textContent || "").trim(),
              level: 1,
              meta: pctEl ? (pctEl.textContent || "").trim() : "",
            });
          }
        });
      }
      window.ClothoComponents.mountTocRail(goalsTocMount, {
        key: "goals-toc",
        title: (window.ClothoI18n && window.ClothoI18n.t("toc.goals")) || "OKR 目录",
        offsetTop: 88,
        isActiveView: () => state.view === "goals",
        items: tocItems,
      });
    }

    document.querySelectorAll("[data-gfilter]").forEach((btn) => {
      btn.onclick = () => {
        state.goalsFilter = btn.dataset.gfilter;
        renderGoalsView();
      };
    });
    document.querySelectorAll("[data-new-okr-month]").forEach((btn) => {
      btn.onclick = () => openGoalModal(null, "month", btn.dataset.newOkrMonth);
    });

    bindGoalCardEvents();
  }

  function bindGoalCardEvents() {
    document.querySelectorAll(".btn-decompose-monthly").forEach((btn) => {
      btn.onclick = () => {
        const yg = state.goals.find((x) => x.id === btn.dataset.goalId);
        if (yg) openDecomposeMonthlyModal(yg);
      };
    });

    document.querySelectorAll(".btn-decompose-weekly").forEach((btn) => {
      btn.onclick = () => {
        const mg = state.goals.find((x) => x.id === btn.dataset.goalId);
        if (mg) openDecomposeWeeklyModal(mg);
      };
    });

    document.querySelectorAll(".btn-link-monthly").forEach((btn) => {
      btn.onclick = () => {
        const wg = state.goals.find((x) => x.id === btn.dataset.goalId);
        if (wg) openLinkWeeklyToMonthlyModal(wg);
      };
    });

    document.querySelectorAll(".okr-toggle-btn").forEach((btn) => {
      btn.onclick = () => {
        const gid = btn.dataset.goalId;
        state.collapsedGoals[gid] = !state.collapsedGoals[gid];
        renderGoalsView();
      };
    });

    document.querySelectorAll(".btn-publish-goal").forEach((btn) => {
      btn.onclick = async () => {
        try {
          await request(`/api/goals/${btn.dataset.goalId}/publish`, { method: "POST" });
          toast("已发布为正式 OKR 并同步 Notion", "success");
          await pollExtractionJobs(true);
          await renderGoalsView();
        } catch (err) { toast(err.message, "error"); }
      };
    });

    document.querySelectorAll(".btn-retry-goal").forEach((btn) => {
      btn.onclick = () => {
        const g = state.goals.find((x) => x.id === btn.dataset.goalId);
        if (g) triggerRetryExtraction(g);
      };
    });

    document.querySelectorAll(".btn-copy-goal-err").forEach((btn) => {
      btn.onclick = async () => {
        await copyText(btn.dataset.err || "");
        btn.textContent = "已复制 ✓";
        setTimeout(() => { btn.textContent = "复制报错"; }, 1600);
      };
    });

    document.querySelectorAll(".btn-edit-goal").forEach((btn) => {
      btn.onclick = () => {
        const g = state.goals.find((x) => x.id === btn.dataset.goalId);
        if (g) openGoalModal(g);
      };
    });

    document.querySelectorAll(".btn-del-goal").forEach((btn) => {
      btn.onclick = async () => {
        const gObj = state.goals.find((x) => x.id === btn.dataset.goalId);
        const ok = await showConfirmDialog({
          title: "确认废弃该 OKR 目标？",
          message: gObj ? `目标「${gObj.title}」及其全部 KR 将被移入废弃箱。` : "该 Objective 及其全部 KR 将被移入废弃箱。",
          detail: "废弃数据默认保留 14 天，期间可前往「系统设置 → 废弃箱」随时一键还原，超期后系统将自动清理。",
          confirmText: "确认废弃",
          danger: true,
        });
        if (!ok) return;
        const res = await request(`/api/goals/${btn.dataset.goalId}`, { method: "DELETE" });
        const days = (res && res.retention_days) || 14;
        toast(`目标已废弃（可在「设置 → 废弃箱」还原，${days} 天后自动清理）`, "success");
        await pollExtractionJobs(true);
        renderGoalsView();
      };
    });
  }

  function renderOkrCard(g, goalById = {}) {
    const krs = g.key_results || [];
    const isExtracting = g.extraction_status === "pending" || g.extraction_status === "running";
    const isFailed = g.extraction_status === "failed";
    const isCollapsed = Boolean(state.collapsedGoals[g.id]);
    const parentGoal = g.parent_id ? goalById[g.parent_id] : null;
    const periodLabel = g.level === "week" ? isoWeekInfo(g.period_key).label : g.period_key;

    const extractionBanner = isExtracting
      ? `
        <div class="notion-callout blue" style="margin-top:12px;margin-bottom:0;padding:10px 12px">
          <span class="mini-spinner" style="margin-top:3px"></span>
          <div class="callout-content">
            <div style="font-size:12.5px;font-weight:600;color:var(--text-strong)">后台 AI 处理中（${g.extraction_progress || 10}%）</div>
            <div style="font-size:12px;color:var(--text-muted);margin-top:2px">${escapeHtml(g.extraction_step || "正在处理…")}</div>
            <div class="progress-track" style="margin-top:6px"><div class="progress-fill" style="width:${g.extraction_progress || 10}%"></div></div>
          </div>
        </div>`
      : isFailed
      ? `
        <div class="notion-callout yellow" style="margin-top:12px;margin-bottom:0;padding:10px 12px">
          <div class="callout-content">
            <div style="font-size:12.5px;font-weight:600;color:var(--danger)">后台提炼失败</div>
            <div class="toast-error-msg" style="margin-top:6px;margin-bottom:6px">${escapeHtml(g.extraction_error || g.extraction_step)}</div>
            <div class="form-row">
              <button class="btn btn-sm btn-copy-goal-err" data-err="${escapeHtml(g.extraction_error || "")}">复制报错</button>
              <button class="btn btn-primary btn-sm btn-retry-goal" data-goal-id="${g.id}">重新提炼</button>
            </div>
          </div>
        </div>`
      : "";

    const krSection = isExtracting || isFailed
      ? ""
      : krs.length
      ? `
        ${g.ai_rationale && g.is_draft ? `<div class="diff-box" style="margin-top:12px;margin-bottom:0"><strong>AI 权重与拆解说明：</strong>${escapeHtml(g.ai_rationale)}</div>` : ""}
        <button type="button" class="okr-toggle-btn" data-goal-id="${g.id}">
          <span>${isCollapsed ? "▸" : "▾"}</span>
          <span>${krs.length} 个关键结果</span>
        </button>
        ${
          isCollapsed
            ? ""
            : `<div class="kr-list">
              ${krs
                .map((kr, idx) => {
                  const hasCustomUnit = kr.unit && kr.unit !== "%";
                  const progressLabel = hasCustomUnit
                    ? `${kr.current_value || 0}/${kr.target_value}${escapeHtml(kr.unit)} · ${kr.progress}%`
                    : `${kr.progress}%`;
                  const metaLines = [];
                  if (kr.metric_name) {
                    metaLines.push(`<div class="kr-meta-line"><span class="kr-meta-label">指标：</span><span>${escapeHtml(kr.metric_name)}</span></div>`);
                  }
                  if (kr.criteria) {
                    metaLines.push(`<div class="kr-meta-line"><span class="kr-meta-label">标准：</span><span>${escapeHtml(kr.criteria)}</span></div>`);
                  }
                  return `
                  <div class="kr-row">
                    <div class="kr-row-main">
                      <div class="kr-row-title">
                        <span class="kr-index">KR${idx + 1}</span>
                        <span>${escapeHtml(kr.title)}</span>
                        <span class="kr-weight-tag">权重 ${kr.weight}%</span>
                        ${kr.tag ? `<span class="kr-tag-chip">${escapeHtml(kr.tag)}</span>` : ""}
                      </div>
                      ${metaLines.length ? `<div class="kr-row-meta">${metaLines.join("")}</div>` : ""}
                    </div>
                    <span class="kr-progress-pill" title="进度由复盘报告自动评估回写，不可手动修改">
                      <span class="kr-mini-bar"><span style="width:${kr.progress}%"></span></span>
                      <span>${progressLabel}</span>
                    </span>
                  </div>`;
                })
                .join("")}
            </div>`
        }`
      : `<div style="font-size:12px;color:var(--text-faint);margin-top:10px">尚未拆解关键结果 · 点击编辑图标可由 AI 自动提炼 KR</div>`;

    return `
      <div class="okr-card ${g.is_draft ? "is-draft" : ""}" id="goal-card-${escapeHtml(g.id)}">
        <div class="okr-header">
          <div style="flex:1;min-width:220px">
            <div class="okr-title-row">
              <span class="okr-o-badge">O</span>
              <div>
                <div class="okr-title">${escapeHtml(g.title)}</div>
                <div class="okr-meta-line">
                  <span>${LEVEL_CN[g.level]} · ${escapeHtml(periodLabel)}</span>
                  ${parentGoal ? `<span>· 承接${LEVEL_CN[parentGoal.level] || "上级"}「${escapeHtml(parentGoal.title)}」</span>` : g.level === "week" && !g.is_draft ? `<span>· 未关联月度 OKR</span>` : ""}
                  ${g.is_draft ? `<span class="badge badge-P1">草稿</span>` : ""}
                  ${g.source === "agent_chat" ? `<span class="badge badge-draft">对话生成</span>` : ""}
                  ${g.extraction_model && g.extraction_model !== "agent-chat" ? `<span class="badge badge-P2">模型：${escapeHtml(g.extraction_model)}</span>` : ""}
                  ${g.notion_page_id ? `<span>· Notion 已同步</span>` : ""}
                </div>
              </div>
            </div>
          </div>
          <div class="okr-progress-summary">
            ${
              !g.is_draft
                ? `<span class="okr-pct-btn" title="由复盘报告回写并按 KR 权重自动汇总">
                    <span class="kr-mini-bar"><span style="width:${g.progress}%"></span></span>
                    <span>${g.progress}%</span>
                  </span>`
                : ""
            }
            ${!g.is_draft && g.level === "year" ? `<button class="btn btn-sm btn-decompose-monthly" data-goal-id="${g.id}">拆解月度 OKR</button>` : ""}
            ${!g.is_draft && g.level === "month" ? `<button class="btn btn-sm btn-decompose-weekly" data-goal-id="${g.id}">拆解周 OKR</button>` : ""}
            ${!g.is_draft && g.level === "week" && !g.parent_id ? `<button class="btn btn-sm btn-link-monthly" data-goal-id="${g.id}">关联月度 OKR</button>` : ""}
            ${g.is_draft && !isExtracting && !isFailed ? `<button class="btn btn-primary btn-sm btn-publish-goal" data-goal-id="${g.id}">发布</button>` : ""}
            ${!isExtracting ? `<button type="button" class="task-icon-btn btn-edit-goal" data-goal-id="${g.id}" title="${g.is_draft ? "审阅调整" : "编辑 OKR"}" aria-label="${g.is_draft ? "审阅调整" : "编辑 OKR"}">${TASK_ICONS.edit}</button>` : ""}
            <button type="button" class="task-icon-btn danger btn-del-goal" data-goal-id="${g.id}" title="删除 OKR" aria-label="删除 OKR">${TASK_ICONS.del}</button>
          </div>
        </div>
        ${extractionBanner}
        ${krSection}
      </div>
    `;
  }

  function openGoalTagsModal(initialYearKey) {
    const yearOpts = buildYearOptions();
    let activeYear = initialYearKey || todayStr(0).slice(0, 4);
    let tagsList = [];
    let maxTags = 12;
    let loading = true;

    async function loadTags() {
      loading = true;
      renderBody();
      try {
        const res = await request(`/api/tags?year_key=${encodeURIComponent(activeYear)}`);
        tagsList = (res.tags || []).slice().sort((a, b) => (Number(b.kr_count || 0) - Number(a.kr_count || 0)) || String(a.name || "").localeCompare(String(b.name || "")));
        maxTags = res.max_tags || 12;
        state.goalTagsByYear[activeYear] = tagsList;
      } catch (err) {
        toast(err.message, "error");
      } finally {
        loading = false;
        renderBody();
      }
    }

    function renderBody() {
      const root = document.getElementById("goal-tags-modal-root");
      if (!root) return;
      const atLimit = tagsList.length >= maxTags;
      const activeYearOpt = yearOpts.find((o) => o.key === activeYear) || { key: activeYear, label: `${activeYear}年` };
      root.innerHTML = `
        <div class="form-row" style="justify-content:space-between;margin-bottom:12px">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
            <div class="dash-period-stepper">
              <div class="dash-period-dropdown-wrap" id="tm-year-dropdown">
                <button type="button" class="dash-period-trigger" id="tm-year-trigger" style="min-width:118px" aria-haspopup="listbox" aria-expanded="false">
                  <span class="dash-period-trigger-left">
                    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="3" width="12" height="11" rx="2"/><path d="M2 6.5h12M5.2 1.8v2.2M10.8 1.8v2.2"/></svg>
                    <span>${escapeHtml(activeYearOpt.label)}</span>
                  </span>
                  <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4.5 6.2L8 9.8l3.5-3.6"/></svg>
                </button>
                <div class="dash-period-popover is-left-aligned" id="tm-year-popover" role="listbox" aria-label="选择年份">
                  <div class="dash-period-grid is-single">
                    ${yearOpts
                      .map(
                        (o) => `
                      <button type="button" class="dash-period-opt ${o.key === activeYear ? "active" : ""}" data-tm-year-val="${escapeHtml(o.key)}" role="option" aria-selected="${o.key === activeYear ? "true" : "false"}">
                        <span>${escapeHtml(o.label)}</span>
                        ${o.key === activeYear ? `<span>✓</span>` : ""}
                      </button>`
                      )
                      .join("")}
                  </div>
                </div>
              </div>
            </div>
            <span class="badge ${atLimit ? "badge-P1" : "badge-draft"}">已用 ${tagsList.length} / ${maxTags}</span>
          </div>
          <button type="button" class="btn btn-sm" id="tm-btn-backfill">
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 2l1.2 3.3L12.5 6.5 9.2 7.7 8 11 6.8 7.7 3.5 6.5l3.3-1.2L8 2z"/><path d="M12.6 10.5l.5 1.3 1.3.5-1.3.5-.5 1.3-.5-1.3-1.3-.5 1.3-.5.5-1.3z"/></svg>
            <span>AI 补全标签</span>
          </button>
        </div>

        <p class="page-sub" style="margin:0 0 12px">年度目标提交时自动新增标签，月/周目标自动复用当年度标签；每个年度最多 ${maxTags} 个标签，按关联 KR 数降序排列。</p>

        <div class="form-row" style="margin-bottom:14px">
          <input id="tm-new-input" class="input" style="flex:1;min-width:160px" maxlength="16" placeholder="${atLimit ? "已达本年度 12 个标签上限，请先删减或修改" : "输入新标签（2-6 字，如：画画、身体健康、职业发展）"}" ${atLimit ? "disabled" : ""} />
          <button type="button" class="btn btn-primary btn-sm" id="tm-btn-add" ${atLimit ? "disabled" : ""}>+ 新增标签</button>
        </div>

        ${
          loading
            ? `<div class="empty-state" style="padding:20px">加载标签中…</div>`
            : !tagsList.length
            ? `<div class="empty-state" style="padding:20px">${escapeHtml(activeYear)} 年暂无标签。可手动新增，或点击上方「AI 补全标签」一键生成。</div>`
            : `<div class="tag-mgr-list">
                ${tagsList
                  .map(
                    (t) => `
                  <div class="tag-mgr-row" data-tag-id="${t.id}">
                    <input class="input tm-edit-input" value="${escapeHtml(t.name)}" maxlength="16" style="height:30px;flex:1;min-width:110px" />
                    <span class="tag-mgr-meta">${t.kr_count || 0} 条 KR · 均进度 ${t.avg_progress || 0}%</span>
                    <button type="button" class="btn btn-sm tm-btn-save" data-tag-id="${t.id}">保存</button>
                    <button type="button" class="btn btn-danger btn-sm tm-btn-del" data-tag-id="${t.id}">废弃</button>
                  </div>`
                  )
                  .join("")}
              </div>`
        }
      `;

      const yDd = document.getElementById("tm-year-dropdown");
      const yTrig = document.getElementById("tm-year-trigger");
      if (yDd && yTrig) {
        const closeY = () => {
          yDd.classList.remove("is-open");
          yTrig.setAttribute("aria-expanded", "false");
        };
        yTrig.onclick = (e) => {
          e.stopPropagation();
          const willOpen = !yDd.classList.contains("is-open");
          yDd.classList.toggle("is-open", willOpen);
          yTrig.setAttribute("aria-expanded", willOpen ? "true" : "false");
        };
        yDd.querySelectorAll("[data-tm-year-val]").forEach((optBtn) => {
          optBtn.onclick = (e) => {
            e.stopPropagation();
            const val = optBtn.dataset.tmYearVal;
            closeY();
            if (!val || val === activeYear) return;
            activeYear = val;
            loadTags();
          };
        });
        if (state._tmYearDocClick) document.removeEventListener("click", state._tmYearDocClick);
        state._tmYearDocClick = (e) => { if (!yDd.contains(e.target)) closeY(); };
        document.addEventListener("click", state._tmYearDocClick);
      }

      const addBtn = document.getElementById("tm-btn-add");
      if (addBtn) {
        addBtn.onclick = async () => {
          const inp = document.getElementById("tm-new-input");
          const name = (inp ? inp.value : "").trim();
          if (!name) return toast("请输入标签名称", "error");
          addBtn.disabled = true;
          try {
            await request("/api/tags", {
              method: "POST",
              body: JSON.stringify({ year_key: activeYear, name }),
            });
            toast(`已新增标签「${name}」`, "success");
            await loadTags();
          } catch (err) {
            toast(err.message, "error");
            addBtn.disabled = false;
          }
        };
      }

      const bfBtn = document.getElementById("tm-btn-backfill");
      if (bfBtn) {
        bfBtn.onclick = async () => {
          bfBtn.disabled = true;
          bfBtn.textContent = "AI 梳理中…";
          try {
            const res = await request("/api/tags/backfill", {
              method: "POST",
              body: JSON.stringify({ year_key: activeYear, force: false }),
            });
            toast(`已为 ${activeYear} 年历史目标补全标签（共 ${(res.tags || []).length} 个标签，更新 ${res.updated_krs || 0} 条 KR）`, "success");
            await loadTags();
            if (state.view === "goals") renderGoalsView();
          } catch (err) {
            toast(err.message, "error");
            bfBtn.disabled = false;
            bfBtn.innerHTML = `<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 2l1.2 3.3L12.5 6.5 9.2 7.7 8 11 6.8 7.7 3.5 6.5l3.3-1.2L8 2z"/><path d="M12.6 10.5l.5 1.3 1.3.5-1.3.5-.5 1.3-.5-1.3-1.3-.5 1.3-.5.5-1.3z"/></svg><span>AI 补全标签</span>`;
          }
        };
      }

      root.querySelectorAll(".tm-btn-save").forEach((btn) => {
        btn.onclick = async () => {
          const row = btn.closest(".tag-mgr-row");
          const val = (row.querySelector(".tm-edit-input").value || "").trim();
          if (!val) return toast("标签名不能为空", "error");
          btn.disabled = true;
          try {
            await request(`/api/tags/${btn.dataset.tagId}`, {
              method: "PATCH",
              body: JSON.stringify({ name: val }),
            });
            toast("标签已更新并同步至关联目标", "success");
            await loadTags();
            if (state.view === "goals") renderGoalsView();
          } catch (err) {
            toast(err.message, "error");
            btn.disabled = false;
          }
        };
      });

      root.querySelectorAll(".tm-btn-del").forEach((btn) => {
        btn.onclick = async () => {
          const row = btn.closest(".tag-mgr-row");
          const tagName = row ? (row.querySelector(".tm-edit-input").value || "").trim() : "";
          const ok = await showConfirmDialog({
            title: "确认废弃该目标标签？",
            message: tagName ? `标签「${tagName}」将被移入废弃箱。` : "该目标标签将被移入废弃箱。",
            detail: "废弃后默认保留 14 天；在保留期内还原可完整保留原有目标关联，超期自动清理时才会解除关联。",
            confirmText: "确认废弃",
            danger: true,
          });
          if (!ok) return;
          try {
            const res = await request(`/api/tags/${btn.dataset.tagId}`, { method: "DELETE" });
            const days = (res && res.retention_days) || 14;
            toast(`标签已废弃（可在「设置 → 废弃箱」还原，${days} 天后自动清理）`, "success");
            await loadTags();
            if (state.view === "goals") renderGoalsView();
          } catch (err) {
            toast(err.message, "error");
          }
        };
      });
    }

    openModal(`
      <div class="card-header">
        <h2 class="card-title">年度目标标签管理</h2>
        ${CLOSE_ICON_BTN}
      </div>
      <div id="goal-tags-modal-root"></div>
    `, { closeOnBackdrop: true, wide: true });
    document.getElementById("m-close").onclick = () => {
      closeModal();
      if (state.view === "goals") renderGoalsView();
    };
    loadTags();
  }

  function openAnnualGoalWizardModal() {
    const yearOpts = buildYearOptions();
    const wizardState = {
      periodKey: yearOpts[0] ? yearOpts[0].key : todayStr(0).slice(0, 4),
      userInput: "",
      roundNum: 0,
      draft: null,
      questions: [],
      selectedAnswers: {},
      customAnswers: {},
      extraNote: "",
      modelUsed: "",
      loading: false,
      createdGoal: null,
    };

    function renderWizardBody() {
      const root = document.getElementById("annual-wizard-root");
      if (!root) return;

      if (wizardState.createdGoal) {
        const g = wizardState.createdGoal;
        root.innerHTML = `
          <div class="wizard-draft-preview">
            <div style="font-size:12px;color:var(--text-muted);margin-bottom:4px">年度目标已确认创建（${escapeHtml(g.period_key)}）</div>
            <div class="wizard-draft-obj">${escapeHtml(g.title)}</div>
            <div class="wizard-kr-list">
              ${(g.key_results || [])
                .map((kr, idx) => `
                  <div class="wizard-kr-item">
                    <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
                      <span class="kr-index">KR${idx + 1}</span>
                      <strong>${escapeHtml(kr.title)}</strong>
                      <span class="kr-weight-tag">权重 ${kr.weight}%</span>
                    </div>
                    ${kr.metric_name ? `<div style="font-size:12px;color:var(--text-muted);margin-top:4px">指标：${escapeHtml(kr.metric_name)}</div>` : ""}
                    ${kr.criteria ? `<div style="font-size:12px;color:var(--text-muted);margin-top:2px">标准：${escapeHtml(kr.criteria)}</div>` : ""}
                  </div>`)
                .join("")}
            </div>
          </div>
          <div class="form-row" style="justify-content:flex-end;margin-top:16px">
            <button type="button" class="btn" id="wiz-done-close">完成返回</button>
            <button type="button" class="btn btn-primary" id="wiz-go-decompose">立即一键拆解月度目标</button>
          </div>`;
        document.getElementById("wiz-done-close").onclick = () => {
          closeModal();
          renderGoalsView();
        };
        document.getElementById("wiz-go-decompose").onclick = () => {
          closeModal();
          renderGoalsView().then(() => openDecomposeMonthlyModal(g));
        };
        return;
      }

      if (!wizardState.draft) {
        root.innerHTML = `
          <div class="form-group">
            <label class="field-label">目标年份</label>
            <select id="wiz-year-select" class="select">
              ${yearOpts.map((o) => `<option value="${o.key}" ${o.key === wizardState.periodKey ? "selected" : ""}>${escapeHtml(o.label)}</option>`).join("")}
            </select>
          </div>
          <div class="form-group">
            <label class="field-label">说说你今年最想达成的目标、现状和期待</label>
            <textarea id="wiz-init-input" class="textarea" style="min-height:118px" placeholder="例如：今年想在职业上从执行转向独立负责核心项目，同时考过一个专业证书，并保持每周运动习惯、控制体脂率…">${escapeHtml(wizardState.userInput)}</textarea>
          </div>
          <div class="form-row" style="justify-content:flex-end;margin-top:12px">
            <button type="button" class="btn" id="wiz-cancel">取消</button>
            <button type="button" class="btn btn-primary" id="wiz-gen-first" ${wizardState.loading ? "disabled" : ""}>${wizardState.loading ? "AI 构思年度目标中…" : "生成初版年度目标"}</button>
          </div>`;
        document.getElementById("wiz-cancel").onclick = closeModal;
        document.getElementById("wiz-gen-first").onclick = async () => {
          const text = document.getElementById("wiz-init-input").value.trim();
          if (!text) return toast("请先输入你的年度想法", "error");
          wizardState.periodKey = document.getElementById("wiz-year-select").value;
          wizardState.userInput = text;
          wizardState.loading = true;
          renderWizardBody();
          try {
            const res = await request("/api/goals/annual-wizard/step", {
              method: "POST",
              body: JSON.stringify({
                period_key: wizardState.periodKey,
                user_input: wizardState.userInput,
                round_num: 1,
              }),
            });
            wizardState.draft = res.draft;
            wizardState.questions = res.questions || [];
            wizardState.roundNum = res.round_num || 1;
            wizardState.modelUsed = res.model_used || "";
            wizardState.selectedAnswers = {};
            wizardState.customAnswers = {};
            wizardState.extraNote = "";
          } catch (err) {
            toast(err.message, "error");
          } finally {
            wizardState.loading = false;
            renderWizardBody();
          }
        };
        return;
      }

      const d = wizardState.draft;
      const krs = Array.isArray(d.key_results) ? d.key_results : [];
      const qs = Array.isArray(wizardState.questions) ? wizardState.questions : [];
      root.innerHTML = `
        <div class="wizard-draft-preview">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-bottom:6px">
            <span style="font-size:12px;font-weight:600;color:var(--text-muted)">第 ${wizardState.roundNum} 轮年度目标草案 · ${escapeHtml(wizardState.periodKey)}年</span>
            ${wizardState.modelUsed ? `<span class="badge badge-draft">${escapeHtml(wizardState.modelUsed)}</span>` : ""}
          </div>
          <div class="wizard-draft-obj">${escapeHtml(d.title || d.objective_title || "")}</div>
          ${d.description ? `<div style="font-size:12.5px;color:var(--text-muted);margin-top:4px;line-height:1.5">${escapeHtml(d.description)}</div>` : ""}
          <div class="wizard-kr-list">
            ${krs
              .map((kr, idx) => `
                <div class="wizard-kr-item">
                  <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
                    <span class="kr-index">KR${idx + 1}</span>
                    <strong>${escapeHtml(kr.title)}</strong>
                    <span class="kr-weight-tag">权重 ${kr.weight}%</span>
                    ${kr.tag ? `<span class="kr-tag-chip">${escapeHtml(kr.tag)}</span>` : ""}
                  </div>
                  ${kr.metric_name ? `<div style="font-size:12px;color:var(--text-muted);margin-top:4px">指标：${escapeHtml(kr.metric_name)}</div>` : ""}
                  ${kr.criteria ? `<div style="font-size:12px;color:var(--text-muted);margin-top:2px">标准：${escapeHtml(kr.criteria)}</div>` : ""}
                </div>`)
              .join("")}
          </div>
          ${d.rationale ? `<div style="font-size:12px;color:var(--text-muted);margin-top:10px;padding-top:8px;border-top:1px dashed var(--border)">设计说明：${escapeHtml(d.rationale)}</div>` : ""}
        </div>

        ${
          qs.length
            ? `
          <div style="font-size:13px;font-weight:650;color:var(--text-strong);margin-bottom:8px">需要你拍板的开放性问题（可点选 AI 建议选项，也可自行输入）</div>
          ${qs
            .map((q, qIdx) => {
              const qid = q.id || `q${qIdx + 1}`;
              const chosen = wizardState.selectedAnswers[qid] || "";
              const customVal = wizardState.customAnswers[qid] || "";
              return `
                <div class="wizard-q-card">
                  <div class="wizard-q-title">${qIdx + 1}. ${escapeHtml(q.question || "")}</div>
                  ${q.hint ? `<div style="font-size:12px;color:var(--text-muted);margin:-4px 0 8px">${escapeHtml(q.hint)}</div>` : ""}
                  <div class="wizard-opt-grid">
                    ${(q.options || [])
                      .map((opt) => `<button type="button" class="wizard-opt-chip ${chosen === opt ? "selected" : ""}" data-wiz-qid="${escapeHtml(qid)}" data-wiz-opt="${escapeHtml(opt)}">${escapeHtml(opt)}</button>`)
                      .join("")}
                  </div>
                  <input class="input wiz-custom-input" data-wiz-custom="${escapeHtml(qid)}" value="${escapeHtml(customVal)}" placeholder="${escapeHtml(q.placeholder || "或者直接输入你自己的想法…")}" />
                </div>`;
            })
            .join("")}`
            : ""
        }

        <div class="form-group" style="margin-top:10px;margin-bottom:8px">
          <label class="field-label">其他补充修改意见（可选）</label>
          <input id="wiz-extra-note" class="input" value="${escapeHtml(wizardState.extraNote)}" placeholder="例如：把 KR2 的权重提高到 40%，去掉学习类 KR…" />
        </div>

        <div class="form-row" style="justify-content:space-between;margin-top:14px">
          <button type="button" class="btn btn-ghost btn-sm" id="wiz-restart" ${wizardState.loading ? "disabled" : ""}>重新输入想法</button>
          <div class="form-row">
            <button type="button" class="btn" id="wiz-refine" ${wizardState.loading ? "disabled" : ""}>${wizardState.loading ? "优化生成中…" : "根据选择继续优化"}</button>
            <button type="button" class="btn btn-primary" id="wiz-confirm" ${wizardState.loading ? "disabled" : ""}>确认创建年度目标</button>
          </div>
        </div>`;

      root.querySelectorAll("[data-wiz-qid]").forEach((chip) => {
        chip.onclick = () => {
          const qid = chip.dataset.wizQid;
          const opt = chip.dataset.wizOpt;
          wizardState.selectedAnswers[qid] = wizardState.selectedAnswers[qid] === opt ? "" : opt;
          renderWizardBody();
        };
      });
      root.querySelectorAll(".wiz-custom-input").forEach((inp) => {
        inp.oninput = () => {
          wizardState.customAnswers[inp.dataset.wizCustom] = inp.value;
        };
      });
      const extraInp = document.getElementById("wiz-extra-note");
      if (extraInp) {
        extraInp.oninput = () => { wizardState.extraNote = extraInp.value; };
      }
      document.getElementById("wiz-restart").onclick = () => {
        wizardState.draft = null;
        wizardState.questions = [];
        wizardState.roundNum = 0;
        renderWizardBody();
      };
      document.getElementById("wiz-refine").onclick = async () => {
        const answers = qs
          .map((q, idx) => {
            const qid = q.id || `q${idx + 1}`;
            const sel = (wizardState.selectedAnswers[qid] || "").trim();
            const cust = (wizardState.customAnswers[qid] || "").trim();
            const merged = [sel, cust].filter(Boolean).join("；");
            return merged ? { question: q.question, answer: merged } : null;
          })
          .filter(Boolean);
        const extra = (wizardState.extraNote || "").trim();
        if (!answers.length && !extra) {
          return toast("请至少选择/输入一个问题的决策，或填写补充意见", "error");
        }
        wizardState.loading = true;
        renderWizardBody();
        try {
          const res = await request("/api/goals/annual-wizard/step", {
            method: "POST",
            body: JSON.stringify({
              period_key: wizardState.periodKey,
              user_input: extra || wizardState.userInput,
              current_draft: wizardState.draft,
              answers,
              round_num: wizardState.roundNum + 1,
            }),
          });
          wizardState.draft = res.draft;
          wizardState.questions = res.questions || [];
          wizardState.roundNum = res.round_num || wizardState.roundNum + 1;
          wizardState.modelUsed = res.model_used || wizardState.modelUsed;
          wizardState.selectedAnswers = {};
          wizardState.customAnswers = {};
          wizardState.extraNote = "";
        } catch (err) {
          toast(err.message, "error");
        } finally {
          wizardState.loading = false;
          renderWizardBody();
        }
      };
      document.getElementById("wiz-confirm").onclick = async () => {
        wizardState.loading = true;
        renderWizardBody();
        try {
          const res = await request("/api/goals", {
            method: "POST",
            body: JSON.stringify({
              level: "year",
              period_key: wizardState.periodKey,
              title: wizardState.draft.title || wizardState.draft.objective_title || `${wizardState.periodKey} 年度目标`,
              tag: wizardState.draft.tag || "",
              description: wizardState.draft.description || "",
              is_draft: false,
              ai_rationale: wizardState.draft.rationale || "",
              key_results: (wizardState.draft.key_results || []).map((kr) => ({
                title: kr.title,
                tag: kr.tag || wizardState.draft.tag || "",
                metric_name: kr.metric_name || "",
                target_value: Number(kr.target_value || 100),
                unit: kr.unit || "%",
                weight: Number(kr.weight || 0),
                criteria: kr.criteria || "",
              })),
            }),
          });
          wizardState.createdGoal = res.goal;
          toast("年度 OKR 已创建，可直接一键拆解月度目标", "success");
        } catch (err) {
          toast(err.message, "error");
        } finally {
          wizardState.loading = false;
          renderWizardBody();
        }
      };
    }

    openModal(`
      <div class="card-header">
        <h2 class="card-title">AI 对话式生成年度目标</h2>
        ${CLOSE_ICON_BTN}
      </div>
      <div id="annual-wizard-root"></div>
    `, { closeOnBackdrop: false, wide: true });
    document.getElementById("m-close").onclick = closeModal;
    renderWizardBody();
  }

  function openDecomposeMonthlyModal(yearGoal) {
    const monthOpts = buildMonthOptions(12).filter((o) => o.key.startsWith(String(yearGoal.period_key || "").slice(0, 4)));
    const displayOpts = monthOpts.length ? monthOpts : buildMonthOptions(12);
    const curMonthKey = todayStr(0).slice(0, 7);
    const selectedMonths = new Set([
      displayOpts.some((o) => o.key === curMonthKey) ? curMonthKey : displayOpts[0].key,
    ]);

    openModal(`
      <div class="card-header">
        <h2 class="card-title">从年度 OKR 一键拆解月度 OKR</h2>
        ${CLOSE_ICON_BTN}
      </div>
      <div class="notion-callout" style="margin-bottom:14px">
        <div class="callout-content">
          <div style="font-size:13.5px;font-weight:600;color:var(--text-strong)">${escapeHtml(yearGoal.title)}</div>
          <div style="font-size:12px;color:var(--text-muted);margin-top:3px">
            ${escapeHtml(yearGoal.period_key)}年 · 当前进度 ${yearGoal.progress}% · 共 ${(yearGoal.key_results || []).length} 条年度 KR
          </div>
        </div>
      </div>
      <div class="form-group">
        <label class="field-label">选择要拆解的目标月份（可多选，一次批量拆解）</label>
        <div class="wizard-opt-grid" id="dec-month-chips">
          ${displayOpts
            .map((o) => `<button type="button" class="wizard-opt-chip ${selectedMonths.has(o.key) ? "selected" : ""}" data-dec-month="${escapeHtml(o.key)}">${escapeHtml(o.label)}</button>`)
            .join("")}
        </div>
      </div>
      <div class="form-group">
        <label class="field-label">本月关注重点或节奏说明（可选）</label>
        <textarea id="dec-month-focus" class="textarea" style="min-height:70px" placeholder="例如：本月优先启动 KR1 的基础架构搭建，节奏保持稳健…"></textarea>
      </div>
      <div class="form-row" style="justify-content:flex-end;margin-top:14px">
        <button type="button" class="btn" id="dec-m-cancel">取消</button>
        <button type="button" class="btn btn-primary" id="dec-m-submit">后台拆解月度 OKR（创建草稿）</button>
      </div>
    `, { closeOnBackdrop: false });

    document.getElementById("m-close").onclick = closeModal;
    document.getElementById("dec-m-cancel").onclick = closeModal;
    document.querySelectorAll("[data-dec-month]").forEach((btn) => {
      btn.onclick = () => {
        const mk = btn.dataset.decMonth;
        if (selectedMonths.has(mk)) {
          if (selectedMonths.size > 1) {
            selectedMonths.delete(mk);
            btn.classList.remove("selected");
          }
        } else {
          selectedMonths.add(mk);
          btn.classList.add("selected");
        }
      };
    });
    document.getElementById("dec-m-submit").onclick = async () => {
      const months = Array.from(selectedMonths).sort();
      if (!months.length) return toast("请至少选择一个月份", "error");
      const btn = document.getElementById("dec-m-submit");
      btn.disabled = true;
      btn.textContent = "创建中…";
      try {
        const focus = document.getElementById("dec-month-focus").value.trim();
        for (const mk of months) {
          const res = await request(`/api/goals/${yearGoal.id}/decompose-monthly-async`, {
            method: "POST",
            body: JSON.stringify({ month_period_key: mk, user_focus: focus }),
          });
          if (res.goal) state.prevJobStatusMap[res.goal.id] = "pending";
        }
        closeModal();
        toast(`已为 ${months.length} 个月份启动月度 OKR 后台拆解`, "success");
        await pollExtractionJobs(true);
        startExtractionPolling();
        await renderGoalsView();
      } catch (err) {
        toast(err.message, "error");
        btn.disabled = false;
        btn.textContent = "后台拆解月度 OKR（创建草稿）";
      }
    };
  }

  function openLinkWeeklyToMonthlyModal(weekGoal) {
    const monthGoals = (state.goals || []).filter((g) => g.level === "month" && !g.is_draft);
    const weekInfo = isoWeekInfo(weekGoal.period_key);
    // Sort matching month first
    const sortedMonths = [...monthGoals].sort((a, b) => {
      const aMatch = a.period_key === weekInfo.monthKey ? 0 : 1;
      const bMatch = b.period_key === weekInfo.monthKey ? 0 : 1;
      if (aMatch !== bMatch) return aMatch - bMatch;
      return String(b.period_key || "").localeCompare(String(a.period_key || ""));
    });

    openModal(`
      <div class="card-header">
        <h2 class="card-title">周度 OKR 关联月度 OKR</h2>
        ${CLOSE_ICON_BTN}
      </div>
      <div class="notion-callout" style="margin-bottom:14px">
        <div class="callout-content">
          <div style="font-size:13.5px;font-weight:600;color:var(--text-strong)">${escapeHtml(weekGoal.title)}</div>
          <div style="font-size:12px;color:var(--text-muted);margin-top:3px">
            ${escapeHtml(weekInfo.label)} · 当前未归类到任何月度 OKR
          </div>
        </div>
      </div>
      ${
        sortedMonths.length
          ? `
        <div class="field-label" style="margin-bottom:8px">点击下方月度 OKR 即可一键完成关联</div>
        <div class="modal-flat-scroll" style="display:flex;flex-direction:column;gap:8px">
          ${sortedMonths
            .map((mg) => {
              const isSameMonth = mg.period_key === weekInfo.monthKey;
              const krsPreview = (mg.key_results || [])
                .slice(0, 3)
                .map((kr, idx) => `KR${idx + 1}: ${escapeHtml(kr.title)}`)
                .join(" · ");
              return `
                <div class="wizard-kr-item" style="display:flex;align-items:center;justify-content:space-between;gap:12px">
                  <div style="min-width:0;flex:1">
                    <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
                      <span class="badge ${isSameMonth ? "badge-draft" : "badge-P2"}">${escapeHtml(formatMonthTitle(mg.period_key))}${isSameMonth ? " · 同月推荐" : ""}</span>
                      <strong style="font-size:13.5px;color:var(--text-strong)">${escapeHtml(mg.title)}</strong>
                    </div>
                    ${krsPreview ? `<div style="font-size:12px;color:var(--text-muted);margin-top:4px;line-height:1.45">${krsPreview}</div>` : ""}
                  </div>
                  <button type="button" class="btn btn-primary btn-sm btn-confirm-link-month" data-month-id="${mg.id}">一键关联</button>
                </div>`;
            })
            .join("")}
        </div>`
          : `<div class="empty-state" style="padding:24px 8px">当前暂无已发布的月度 OKR，请先创建或发布月度 OKR 后再关联。</div>`
      }
      <div class="form-row" style="justify-content:flex-end;margin-top:14px">
        <button type="button" class="btn" id="link-m-cancel">关闭</button>
      </div>
    `, { closeOnBackdrop: true, wide: true });

    document.getElementById("m-close").onclick = closeModal;
    document.getElementById("link-m-cancel").onclick = closeModal;
    document.querySelectorAll(".btn-confirm-link-month").forEach((btn) => {
      btn.onclick = async () => {
        const monthId = btn.dataset.monthId;
        btn.disabled = true;
        btn.textContent = "关联中…";
        try {
          await request(`/api/goals/${weekGoal.id}`, {
            method: "PATCH",
            body: JSON.stringify({ parent_id: monthId }),
          });
          closeModal();
          toast("已成功关联至月度 OKR", "success");
          await renderGoalsView();
        } catch (err) {
          toast(err.message, "error");
          btn.disabled = false;
          btn.textContent = "一键关联";
        }
      };
    });
  }

  function openDecomposeWeeklyModal(monthGoal) {
    const weekOpts = buildWeekOptions(8);
    openModal(`
      <div class="card-header">
        <h2 class="card-title">根据月度 OKR 拆解周度 OKR</h2>
        ${CLOSE_ICON_BTN}
      </div>
      <div class="notion-callout" style="margin-bottom:14px">
        <div class="callout-content">
          <div style="font-size:13.5px;font-weight:600;color:var(--text-strong)">${escapeHtml(monthGoal.title)}</div>
          <div style="font-size:12px;color:var(--text-muted);margin-top:3px">
            ${escapeHtml(formatMonthTitle(monthGoal.period_key))} · 当前进度 ${monthGoal.progress}% · 共 ${(monthGoal.key_results || []).length} 条月度 KR
          </div>
        </div>
      </div>
      <div class="form-group">
        <label class="field-label">选择要拆解的目标周</label>
        <select id="dec-week-select" class="select">
          ${weekOpts.map((o, i) => `<option value="${o.key}" ${i === 0 ? "selected" : ""}>${escapeHtml(o.label)}</option>`).join("")}
        </select>
      </div>
      <div class="form-group">
        <label class="field-label">本周关注重点或时间约束（可选）</label>
        <textarea id="dec-week-focus" class="textarea" style="min-height:70px" placeholder="例如：本周出差 2 天，重点先拿下 KR1 的核心里程碑…"></textarea>
      </div>
      <div class="form-row" style="justify-content:flex-end;margin-top:14px">
        <button type="button" class="btn" id="dec-cancel">取消</button>
        <button type="button" class="btn btn-primary" id="dec-submit">后台拆解周度 OKR（创建草稿）</button>
      </div>
    `, { closeOnBackdrop: false });

    document.getElementById("m-close").onclick = closeModal;
    document.getElementById("dec-cancel").onclick = closeModal;
    document.getElementById("dec-submit").onclick = async () => {
      const btn = document.getElementById("dec-submit");
      btn.disabled = true;
      btn.textContent = "创建中…";
      try {
        const res = await request(`/api/goals/${monthGoal.id}/decompose-weekly-async`, {
          method: "POST",
          body: JSON.stringify({
            week_period_key: document.getElementById("dec-week-select").value,
            user_focus: document.getElementById("dec-week-focus").value.trim(),
          }),
        });
        state.prevJobStatusMap[res.goal.id] = "pending";
        closeModal();
        toast("已创建周度 OKR 草稿并启动后台拆解，可在页面顶部实时查看进度", "success");
        await pollExtractionJobs(true);
        startExtractionPolling();
        await renderGoalsView();
      } catch (err) {
        toast(err.message, "error");
        btn.disabled = false;
        btn.textContent = "后台拆解周度 OKR（创建草稿）";
      }
    };
  }

  function defaultPeriodForLevel(level) {
    const today = todayStr(0);
    if (level === "year") return today.slice(0, 4);
    if (level === "month") return today.slice(0, 7);
    // Approximate ISO week
    const d = new Date();
    const dayNum = (d.getDay() + 6) % 7;
    d.setDate(d.getDate() - dayNum + 3);
    const firstThu = new Date(d.getFullYear(), 0, 4);
    const week = 1 + Math.round(((d - firstThu) / 86400000 - 3 + ((firstThu.getDay() + 6) % 7)) / 7);
    return `${d.getFullYear()}-W${String(week).padStart(2, "0")}`;
  }

  function openGoalModal(existing = null, defaultLevel = "month", defaultPeriod = null) {
    const level = existing ? existing.level : defaultLevel;
    const period = existing ? existing.period_key : (defaultPeriod || defaultPeriodForLevel(level));
    let draftKrs = existing && existing.key_results
      ? existing.key_results.map((k) => ({ ...k }))
      : [];
    let aiRationale = (existing && existing.ai_rationale) || "";

    openModal(`
      <div class="card-header">
        <h2 class="card-title">${existing ? "编辑 OKR 目标与关键结果" : "新建 OKR 目标"}</h2>
        ${CLOSE_ICON_BTN}
      </div>

      <div class="form-row">
        <div class="form-group" style="flex:2;min-width:220px">
          <label class="field-label">Objective (O) 目标标题（可先留空，让 AI 根据下方描述自动提炼）</label>
          <input id="g-title" class="input" value="${escapeHtml(existing ? existing.title : "")}" placeholder="例如：2027 年实现体能与英语表达双突破" />
        </div>
        <div class="form-group" style="max-width:120px;min-width:100px">
          <label class="field-label">层级</label>
          <select id="g-level" class="select">
            <option value="year" ${level === "year" ? "selected" : ""}>年度</option>
            <option value="month" ${level === "month" ? "selected" : ""}>月度</option>
            <option value="week" ${level === "week" ? "selected" : ""}>周度</option>
          </select>
        </div>
        <div class="form-group" style="max-width:130px;min-width:110px">
          <label class="field-label">周期标识</label>
          <input id="g-period" class="input" value="${escapeHtml(period)}" placeholder="2027 / 2026-12" />
        </div>
      </div>

      <div class="notion-callout" style="margin-top:4px;margin-bottom:16px">
        <div class="callout-content">
          <div style="font-size:13px;font-weight:600;color:var(--text-strong);margin-bottom:6px">
            输入一段话，AI 自动提炼关键结果（KR）、量化指标、衡量标准并分配权重
          </div>
          <textarea id="g-raw-desc" class="textarea" style="min-height:74px" placeholder="用自然语言描述你想达成的结果，例如：下个月我想把体重从 75kg 降到 71kg，每周去健身房至少 4 次，同时坚持用 Clotho 完成全部 4 次周复盘，并把 P0 任务达成率稳定在 85% 以上…">${escapeHtml(existing ? existing.description : "")}</textarea>
          <div class="form-row" style="justify-content:space-between;margin-top:8px">
            <span style="font-size:11.5px;color:var(--text-muted)">点击后立即创建草稿 OKR 并在后台异步提炼，完成后自动更新数据并通知你</span>
            <button type="button" class="btn btn-primary btn-sm" id="btn-extract-krs">后台 AI 提炼（创建草稿）</button>
          </div>
        </div>
      </div>

      <div id="kr-rationale-box" class="diff-box hidden"></div>

      <div class="section-header" style="margin-top:6px">
        <div style="display:flex;align-items:center;gap:8px">
          <span class="section-title" style="font-size:14px">关键结果二次调整 ${renderInfoTip("可逐条调整 Key Results（KR）的目标描述、验收标准与权重")}</span>
          <span id="kr-weight-badge" class="badge badge-P2">权重合计 0%</span>
        </div>
        <div class="form-row">
          <button type="button" class="btn btn-ghost btn-sm" id="btn-kr-even">均分权重</button>
          <button type="button" class="btn btn-ghost btn-sm" id="btn-kr-norm">归一至 100%</button>
          <button type="button" class="btn btn-sm" id="btn-kr-add">+ 手动加 KR</button>
        </div>
      </div>

      <div id="kr-editor-list"></div>

      <div class="form-row" style="justify-content:flex-end;margin-top:16px;padding-top:12px;border-top:1px solid var(--border)">
        <button type="button" class="btn" id="m-cancel">取消</button>
        ${existing && existing.is_draft ? `<button type="button" class="btn" id="g-save-draft">保存草稿</button>` : ""}
        <button type="button" class="btn btn-primary" id="g-save">${existing && existing.is_draft ? "保存并发布为正式 OKR" : "保存 OKR"}</button>
      </div>
    `, { closeOnBackdrop: false, wide: true });

    const syncWeightBadge = () => {
      const total = draftKrs.reduce((acc, k) => acc + (Number(k.weight) || 0), 0);
      const badge = document.getElementById("kr-weight-badge");
      badge.textContent = `权重合计 ${total}%`;
      if (draftKrs.length === 0) badge.className = "badge badge-P2";
      else if (total === 100) badge.className = "badge badge-approved";
      else badge.className = "badge badge-P1";
    };

    const renderKrEditor = () => {
      const host = document.getElementById("kr-editor-list");
      const ratBox = document.getElementById("kr-rationale-box");
      if (aiRationale) {
        ratBox.textContent = `AI 拆解与权重分配说明：${aiRationale}`;
        ratBox.classList.remove("hidden");
      } else {
        ratBox.classList.add("hidden");
      }

      if (draftKrs.length === 0) {
        host.innerHTML = `<div class="empty-state" style="padding:18px">暂无关键结果。你可以在上方输入一段话点击「AI 提炼 KR 指标与权重」，或点击「+ 手动加 KR」。</div>`;
        syncWeightBadge();
        return;
      }

      const activeYearKey = (document.getElementById("g-period") ? document.getElementById("g-period").value : period || todayStr(0)).slice(0, 4);
      const curLevelVal = document.getElementById("g-level") ? document.getElementById("g-level").value : level;
      const yearTags = (state.goalTagsByYear[activeYearKey] || []).map((t) => t.name);

      host.innerHTML = draftKrs
        .map(
          (kr, idx) => `
        <div class="kr-editor-item" data-idx="${idx}">
          <div class="kr-editor-head">
            <span class="badge badge-draft">KR${idx + 1}</span>
            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
              ${
                curLevelVal === "year" || !yearTags.length
                  ? `<input class="input kr-f-tag" list="kr-tag-datalist" value="${escapeHtml(kr.tag || "")}" maxlength="16" placeholder="标签（如：画画）" style="width:118px;height:28px;padding:2px 8px" />`
                  : `<select class="select kr-f-tag" style="width:auto;min-width:108px;height:28px;padding:2px 8px">
                      <option value="">无标签</option>
                      ${yearTags.map((tn) => `<option value="${escapeHtml(tn)}" ${kr.tag === tn ? "selected" : ""}>${escapeHtml(tn)}</option>`).join("")}
                      ${kr.tag && !yearTags.includes(kr.tag) ? `<option value="${escapeHtml(kr.tag)}" selected>${escapeHtml(kr.tag)}</option>` : ""}
                    </select>`
              }
              <span style="font-size:12px;color:var(--text-muted)">权重(%)</span>
              <input type="number" min="0" max="100" class="input kr-f-weight" value="${Number(kr.weight) || 0}" style="width:72px;padding:4px 7px;text-align:center" />
              <button type="button" class="btn btn-danger btn-sm kr-btn-remove">删除</button>
            </div>
          </div>
          <div class="form-row">
            <div class="form-group" style="flex:2;min-width:190px;margin-bottom:8px">
              <label class="field-label">关键结果标题</label>
              <input class="input kr-f-title" value="${escapeHtml(kr.title || "")}" placeholder="简明结果描述" />
            </div>
            <div class="form-group" style="flex:1;min-width:140px;margin-bottom:8px">
              <label class="field-label">量化指标名</label>
              <input class="input kr-f-metric" value="${escapeHtml(kr.metric_name || "")}" placeholder="如：体重 / 周复盘次数" />
            </div>
          </div>
          <div class="form-row">
            <div class="form-group" style="flex:3;min-width:220px;margin-bottom:0">
              <label class="field-label">衡量标准 / 验收口径</label>
              <input class="input kr-f-criteria" value="${escapeHtml(kr.criteria || "")}" placeholder="明确的基线、目标值与验收方式" />
            </div>
            <div class="form-group" style="max-width:92px;min-width:76px;margin-bottom:0">
              <label class="field-label">目标值</label>
              <input type="number" step="any" class="input kr-f-target" value="${kr.target_value ?? 100}" />
            </div>
            <div class="form-group" style="max-width:74px;min-width:60px;margin-bottom:0">
              <label class="field-label">单位</label>
              <input class="input kr-f-unit" value="${escapeHtml(kr.unit || "%")}" />
            </div>
          </div>
        </div>`
        )
        .join("") + `<datalist id="kr-tag-datalist">${yearTags.map((tn) => `<option value="${escapeHtml(tn)}"></option>`).join("")}</datalist>`;

      host.querySelectorAll(".kr-editor-item").forEach((row) => {
        const i = Number(row.dataset.idx);
        const tagEl = row.querySelector(".kr-f-tag");
        if (tagEl) {
          tagEl.oninput = (e) => { draftKrs[i].tag = e.target.value.trim(); };
          tagEl.onchange = (e) => { draftKrs[i].tag = e.target.value.trim(); };
        }
        row.querySelector(".kr-f-title").oninput = (e) => { draftKrs[i].title = e.target.value; };
        row.querySelector(".kr-f-metric").oninput = (e) => { draftKrs[i].metric_name = e.target.value; };
        row.querySelector(".kr-f-criteria").oninput = (e) => { draftKrs[i].criteria = e.target.value; };
        row.querySelector(".kr-f-target").oninput = (e) => { draftKrs[i].target_value = Number(e.target.value || 100); };
        row.querySelector(".kr-f-unit").oninput = (e) => { draftKrs[i].unit = e.target.value || "%"; };
        row.querySelector(".kr-f-weight").oninput = (e) => {
          draftKrs[i].weight = Math.max(0, Math.min(100, Number(e.target.value || 0)));
          syncWeightBadge();
        };
        row.querySelector(".kr-btn-remove").onclick = () => {
          draftKrs.splice(i, 1);
          renderKrEditor();
        };
      });
      syncWeightBadge();
    };

    renderKrEditor();

    if (!existing) {
      document.getElementById("g-level").onchange = (e) => {
        document.getElementById("g-period").value = defaultPeriodForLevel(e.target.value);
      };
    }

    document.getElementById("btn-kr-add").onclick = () => {
      const remaining = Math.max(0, 100 - draftKrs.reduce((a, k) => a + (Number(k.weight) || 0), 0));
      draftKrs.push({
        title: "",
        metric_name: "",
        criteria: "",
        target_value: 100,
        current_value: 0,
        unit: "%",
        weight: remaining || 20,
        progress: 0,
      });
      renderKrEditor();
    };

    document.getElementById("btn-kr-even").onclick = () => {
      const n = draftKrs.length;
      if (!n) return;
      const base = Math.floor(100 / n);
      const rem = 100 - base * n;
      draftKrs.forEach((k, idx) => { k.weight = base + (idx < rem ? 1 : 0); });
      renderKrEditor();
    };

    document.getElementById("btn-kr-norm").onclick = () => {
      const n = draftKrs.length;
      if (!n) return;
      const total = draftKrs.reduce((a, k) => a + Math.max(0, Number(k.weight) || 0), 0);
      if (total <= 0) {
        document.getElementById("btn-kr-even").click();
        return;
      }
      const scaled = draftKrs.map((k) => Math.max(1, Math.round((Math.max(0, Number(k.weight) || 0) * 100) / total)));
      const diff = 100 - scaled.reduce((a, b) => a + b, 0);
      if (diff !== 0) {
        let maxIdx = 0;
        scaled.forEach((w, idx) => { if (w > scaled[maxIdx]) maxIdx = idx; });
        scaled[maxIdx] = Math.max(1, scaled[maxIdx] + diff);
      }
      draftKrs.forEach((k, idx) => { k.weight = scaled[idx]; });
      renderKrEditor();
    };

    document.getElementById("btn-extract-krs").onclick = async () => {
      const rawText = document.getElementById("g-raw-desc").value.trim();
      if (!rawText) return toast("请先在文本框里输入一段关于你的目标与预期结果的描述", "error");
      const btn = document.getElementById("btn-extract-krs");
      btn.disabled = true;
      btn.textContent = "创建草稿中…";
      try {
        const res = await request("/api/goals/extract-krs-async", {
          method: "POST",
          body: JSON.stringify({
            goal_id: existing ? existing.id : null,
            raw_text: rawText,
            objective_title: document.getElementById("g-title").value.trim(),
            level: document.getElementById("g-level").value,
            period_key: document.getElementById("g-period").value.trim(),
          }),
        });
        state.prevJobStatusMap[res.goal.id] = "pending";
        closeModal();
        toast("已创建 OKR 草稿并启动后台 AI 提炼，可在页面顶部或顶栏实时查看进度", "success");
        await pollExtractionJobs(true);
        startExtractionPolling();
        if (state.view === "goals") await renderGoalsView();
      } catch (err) {
        toast(err.message, "error");
        btn.disabled = false;
        btn.textContent = "后台 AI 提炼（创建草稿）";
      }
    };

    const saveGoalAction = async (publishNow) => {
      const title = document.getElementById("g-title").value.trim();
      if (!title) return toast("请填写 Objective 目标标题（或先点后台 AI 提炼自动生成）", "error");

      const validKrs = draftKrs
        .filter((k) => (k.title || "").trim() !== "")
        .map((k) => ({
          id: k.id || null,
          title: k.title.trim(),
          tag: (k.tag || "").trim(),
          metric_name: (k.metric_name || "").trim(),
          criteria: (k.criteria || "").trim(),
          target_value: Number(k.target_value || 100),
          current_value: Number(k.current_value || 0),
          unit: (k.unit || "%").trim() || "%",
          weight: Math.max(0, Math.min(100, Number(k.weight || 0))),
          progress: Math.max(0, Math.min(100, Number(k.progress || 0))),
        }));

      if (validKrs.length > 0) {
        const wSum = validKrs.reduce((a, k) => a + k.weight, 0);
        if (wSum !== 100 && !confirm(`当前 KR 权重合计为 ${wSum}%（建议为 100%），是否仍要直接保存？\n点「取消」后可点击「归一至 100%」自动调整。`)) {
          return;
        }
      }

      const payload = {
        title,
        description: document.getElementById("g-raw-desc").value.trim(),
        level: document.getElementById("g-level").value,
        period_key: document.getElementById("g-period").value.trim(),
        is_draft: publishNow ? false : true,
        key_results: validKrs,
      };
      try {
        if (existing) {
          await request(`/api/goals/${existing.id}`, { method: "PATCH", body: JSON.stringify(payload) });
          toast(publishNow ? "OKR 已发布为正式目标并同步" : "OKR 草稿已保存", "success");
        } else {
          await request("/api/goals", { method: "POST", body: JSON.stringify(payload) });
          toast("OKR 已创建", "success");
        }
        closeModal();
        await pollExtractionJobs(true);
        renderGoalsView();
      } catch (err) { toast(err.message, "error"); }
    };

    document.getElementById("m-close").onclick = closeModal;
    document.getElementById("m-cancel").onclick = closeModal;
    document.getElementById("g-save").onclick = () => saveGoalAction(true);
    const saveDraftBtn = document.getElementById("g-save-draft");
    if (saveDraftBtn) saveDraftBtn.onclick = () => saveGoalAction(false);
  }


  // ---------- Event Binding ----------
  function updateTopbarScrollBackdrop() {
    const y = Math.max(0, window.scrollY || window.pageYOffset || document.documentElement.scrollTop || 0);
    const opacity = Math.min(1, y / 100);
    document.documentElement.style.setProperty("--topbar-scroll-opacity", opacity.toFixed(3));
  }


  function bindShellEvents() {
    document.querySelectorAll(".sidebar .nav-item, #left-quick-dock [data-view], #mobile-nav .tab-item").forEach((el) => {
      if (el.dataset.mobileMore === "1") {
        el.onclick = () => setMobileNavOpen(!document.body.classList.contains("mobile-nav-open"));
      } else {
        el.onclick = () => switchView(el.dataset.view);
      }
    });
    if (window.ClothoNativeBridge && typeof window.ClothoNativeBridge.registerDeepLinkHandler === "function") {
      window.ClothoNativeBridge.registerDeepLinkHandler(async (rawUrl) => {
        try {
          const parsed = new URL(rawUrl);
          const host = (parsed.hostname || "").toLowerCase();
          const path = (parsed.pathname || "").replace(/^\/+/, "");
          if (host === "life-state" || host === "lifestate") {
            if (path === "quick" && window.ClothoLifeStateUI) {
              await switchView("today");
              window.ClothoLifeStateUI.openQuickStateModal({
                targetDate: state.selectedDate,
                onSaved: () => renderTodayView(),
                onEvaluateRequested: () => window.ClothoLifeStateUI.openStateProposalModal(state.selectedDate, { onApplied: () => renderTodayView() }),
              });
            } else {
              await switchView("life_state");
            }
          } else if (host === "reschedule") {
            await switchView("today");
            setTimeout(() => {
              const rte = document.getElementById("today-situation-rte");
              if (rte) {
                rte.scrollIntoView({ behavior: "smooth", block: "center" });
                rte.focus();
              }
            }, 260);
          } else if (host === "focus") {
            const tid = parsed.searchParams.get("task") || "";
            await switchView("today");
            setTimeout(() => {
              const t = tid ? (state.tasks || []).find((x) => x.id === tid) : (state.tasks || []).find((x) => x.status === "in_progress" || x.status === "todo");
              if (typeof openFocusLauncher === "function") {
                openFocusLauncher({
                  taskId: t ? t.id : null,
                  taskTitle: t ? t.title : "专注时刻",
                  durationMinutes: t ? Number(t.duration_minutes || 25) : 25,
                });
              }
            }, 260);
          } else if (host === "task" && path) {
            await switchView("today");
            setTimeout(() => {
              const t = (state.tasks || []).find((x) => x.id === path);
              if (t && window.ClothoExecutionLogsUI) {
                window.ClothoExecutionLogsUI.openExecutionLogModal(t, { onChanged: () => renderTodayView() });
              }
            }, 260);
          } else if (["today", "drafts", "goals", "dashboard", "reviews", "growth", "settings"].includes(host)) {
            await switchView(host);
          } else {
            await switchView("today");
          }
        } catch {}
      });
    }
    document.getElementById("active-model-pill").onclick = () => {
      state.settingsTab = "models";
      switchView("settings");
    };
    document.getElementById("topbar-jobs-btn").onclick = () => openExtractionJobsModal();
    const topSyncBtn = document.getElementById("topbar-sync-btn");
    if (topSyncBtn) {
      topSyncBtn.onclick = () => syncLatestDataNow({ manual: true });
    }
    const serverBtn = document.getElementById("topbar-server-btn");
    if (serverBtn && window.ClothoNativeBridge && window.ClothoNativeBridge.isNativeApp()) {
      serverBtn.classList.remove("hidden");
      serverBtn.onclick = () => window.ClothoNativeBridge.openServerSettings();
      // Sync existing JWT token & upcoming reminders on initial native boot
      const existingTok = localStorage.getItem("clotho_jwt") || "";
      if (existingTok) {
        window.ClothoNativeBridge.syncAuthToken(existingTok);
        window.ClothoNativeBridge.syncReminders();
      }
    }
    document.getElementById("topbar-model-btn").onclick = (e) => {
      e.stopPropagation();
      toggleModelSwitcher();
    };
    const modelMod = document.getElementById("topbar-model-module");
    if (modelMod) {
      modelMod.addEventListener("focusout", (e) => {
        if (!modelMod.contains(e.relatedTarget)) {
          closeModelSwitcher();
        }
      });
    }
    document.addEventListener("pointerdown", (e) => {
      const m = document.getElementById("topbar-model-module");
      if (m && m.classList.contains("is-open") && !m.contains(e.target)) {
        closeModelSwitcher();
      }
    });
    const guideBtn = document.getElementById("topbar-guide-btn");
    if (guideBtn) {
      guideBtn.onclick = () => {
        closeModelSwitcher();
        openClothoGuideModal();
      };
    }
    document.querySelectorAll("#topbar-mode-switch [data-interaction-mode]").forEach((btn) => {
      btn.onclick = () => {
        closeModelSwitcher();
        const nextMode = btn.dataset.interactionMode === "agent" ? "agent" : "traditional";
        if (state.interactionMode !== nextMode) {
          setInteractionMode(nextMode, { persist: true, rerender: true });
        }
      };
    });
    window.addEventListener("scroll", updateTopbarScrollBackdrop, { passive: true });
    updateTopbarScrollBackdrop();

    const userBtn = document.getElementById("topbar-user-btn");
    if (userBtn) {
      userBtn.onclick = () => {
        closeModelSwitcher();
        state.settingsTab = "profile";
        switchView("settings");
      };
    }
    document.getElementById("notion-status-pill").onclick = () => {
      state.settingsTab = "notion";
      switchView("settings");
    };
    document.getElementById("sidebar-collapse-btn").onclick = () => setSidebarCollapsed(true);
    document.getElementById("sidebar-expand-btn").onclick = () => {
      if (isMobileViewport()) {
        setMobileNavOpen(!document.body.classList.contains("mobile-nav-open"));
      } else {
        setSidebarCollapsed(false);
      }
    };
    const sidebarBackdrop = document.getElementById("sidebar-backdrop");
    if (sidebarBackdrop) {
      sidebarBackdrop.onclick = () => setMobileNavOpen(false);
    }
    window.addEventListener("resize", () => {
      if (!isMobileViewport() && document.body.classList.contains("mobile-nav-open")) {
        setMobileNavOpen(false);
      }
      updateNavOrbAria();
      updateTopbarScrollBackdrop();
    });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        closeThemePickerCard();
        if (document.body.classList.contains("mobile-nav-open")) setMobileNavOpen(false);
        closeModelSwitcher();
      }
    });
    document.getElementById("theme-toggle-btn").onclick = (e) => {
      e.stopPropagation();
      toggleTheme();
    };
    document.getElementById("notif-bell-btn").onclick = () => {
      if (isMobileViewport()) setMobileNavOpen(false);
      openNotificationsModal();
    };
    document.getElementById("logout-btn").onclick = async () => {
      if (isMobileViewport()) setMobileNavOpen(false);
      await request("/api/auth/logout", { method: "POST" }).catch(() => null);
      setToken("");
      state.userProfile = null;
      showLogin();
    };
    document.getElementById("modal-overlay").onclick = (e) => {
      if (e.target.id === "modal-overlay" && e.currentTarget.dataset.closeOnBackdrop === "1") {
        closeModal();
      }
    };

    // Auth Login / Register / Password Reset Tabs
    const loginForm = document.getElementById("login-form");
    const registerForm = document.getElementById("register-form");
    const resetPanel = document.getElementById("reset-panel");
    const authTabsWrap = document.querySelector(".auth-mode-tabs");
    const regErrEl = document.getElementById("register-error");
    const resetErrEl = document.getElementById("reset-error");
    const resetInfoEl = document.getElementById("reset-info");
    const resetSuccessBox = document.getElementById("reset-success-box");
    const resetRkForm = document.getElementById("reset-recovery-form");
    const resetCodeForm = document.getElementById("reset-code-form");

    const setAuthPanelMode = (mode) => {
      const isReset = mode === "reset";
      if (authTabsWrap) authTabsWrap.classList.toggle("hidden", isReset);
      document.querySelectorAll("[data-auth-mode]").forEach((b) => b.classList.toggle("active", b.dataset.authMode === mode));
      loginForm.classList.toggle("hidden", mode !== "login");
      registerForm.classList.toggle("hidden", mode !== "register");
      if (resetPanel) resetPanel.classList.toggle("hidden", !isReset);
      document.getElementById("login-error").classList.add("hidden");
      if (regErrEl) regErrEl.classList.add("hidden");
      if (resetErrEl) resetErrEl.classList.add("hidden");
      if (resetInfoEl) resetInfoEl.classList.add("hidden");
      if (resetSuccessBox) {
        resetSuccessBox.classList.add("hidden");
        resetSuccessBox.innerHTML = "";
      }
      if (isReset) {
        const tabsEl = resetPanel && resetPanel.querySelector(".auth-reset-tabs");
        if (tabsEl) tabsEl.classList.remove("hidden");
        const activeMethodBtn = resetPanel && resetPanel.querySelector("[data-reset-method].active");
        const curMethod = (activeMethodBtn && activeMethodBtn.dataset.resetMethod) || "recovery";
        if (resetRkForm) resetRkForm.classList.toggle("hidden", curMethod !== "recovery");
        if (resetCodeForm) resetCodeForm.classList.toggle("hidden", curMethod !== "code");
        const prefillUser = (document.getElementById("login-username").value || "").trim();
        const rkU = document.getElementById("reset-rk-username");
        const cdU = document.getElementById("reset-code-username");
        if (prefillUser) {
          if (rkU && !rkU.value.trim()) rkU.value = prefillUser;
          if (cdU && !cdU.value.trim()) cdU.value = prefillUser;
        }
      }
    };

    document.querySelectorAll("[data-auth-mode]").forEach((btn) => {
      btn.onclick = () => setAuthPanelMode(btn.dataset.authMode);
    });

    const openResetBtn = document.getElementById("btn-open-reset-mode");
    if (openResetBtn) openResetBtn.onclick = () => setAuthPanelMode("reset");
    const backLoginBtn = document.getElementById("btn-reset-back-login");
    if (backLoginBtn) backLoginBtn.onclick = () => setAuthPanelMode("login");

    document.querySelectorAll("[data-reset-method]").forEach((btn) => {
      btn.onclick = () => {
        const method = btn.dataset.resetMethod || "recovery";
        document.querySelectorAll("[data-reset-method]").forEach((b) => b.classList.toggle("active", b === btn));
        if (resetRkForm) resetRkForm.classList.toggle("hidden", method !== "recovery");
        if (resetCodeForm) resetCodeForm.classList.toggle("hidden", method !== "code");
        if (resetErrEl) resetErrEl.classList.add("hidden");
        if (resetInfoEl) resetInfoEl.classList.add("hidden");
      };
    });

    const showResetError = (msg) => {
      if (resetInfoEl) resetInfoEl.classList.add("hidden");
      if (resetErrEl) {
        resetErrEl.textContent = msg || "密码重置失败";
        resetErrEl.classList.remove("hidden");
      }
    };

    const showResetSuccess = (username, newKey = "") => {
      if (resetErrEl) resetErrEl.classList.add("hidden");
      if (resetInfoEl) resetInfoEl.classList.add("hidden");
      if (resetRkForm) resetRkForm.classList.add("hidden");
      if (resetCodeForm) resetCodeForm.classList.add("hidden");
      const tabsEl = resetPanel && resetPanel.querySelector(".auth-reset-tabs");
      if (tabsEl) tabsEl.classList.add("hidden");
      if (!resetSuccessBox) return;
      resetSuccessBox.innerHTML = `
        <div class="auth-reset-ok-title">密码重置成功</div>
        ${
          newKey
            ? `<p class="page-sub" style="margin:4px 0 8px">系统已为你签发新的账号恢复密钥，请立即复制保存：</p>
               <div class="auth-rk-display">
                 <code id="auth-new-rk-val">${escapeHtml(newKey)}</code>
                 <button type="button" class="btn btn-sm" id="btn-copy-reset-rk">复制</button>
               </div>`
            : `<p class="page-sub" style="margin:4px 0 10px">你现在可以使用新密码登录工作区。</p>`
        }
        <button type="button" class="btn btn-primary btn-block" id="btn-reset-go-login" style="margin-top:10px">使用新密码去登录</button>
      `;
      resetSuccessBox.classList.remove("hidden");
      const copyBtn = document.getElementById("btn-copy-reset-rk");
      if (copyBtn && newKey) {
        copyBtn.onclick = () => copyText(newKey, "新恢复密钥已复制");
      }
      const goBtn = document.getElementById("btn-reset-go-login");
      if (goBtn) {
        goBtn.onclick = () => {
          setAuthPanelMode("login");
          const loginU = document.getElementById("login-username");
          const loginP = document.getElementById("login-password");
          if (loginU && username) loginU.value = username;
          if (loginP) {
            loginP.value = "";
            loginP.focus();
          }
        };
      }
    };

    if (resetRkForm) {
      resetRkForm.onsubmit = async (e) => {
        e.preventDefault();
        const username = (document.getElementById("reset-rk-username").value || "").trim();
        const recovery_key = (document.getElementById("reset-rk-key").value || "").trim();
        const new_password = document.getElementById("reset-rk-pw").value;
        const new_password2 = document.getElementById("reset-rk-pw2").value;
        if (new_password.length < 4) return showResetError("新密码至少需要 4 位字符。");
        if (new_password !== new_password2) return showResetError("两次输入的新密码不一致。");
        const btn = document.getElementById("btn-reset-rk-submit");
        btn.disabled = true;
        btn.textContent = "正在重置…";
        try {
          const res = await request("/api/auth/password-reset/by-recovery-key", {
            method: "POST",
            body: JSON.stringify({ username, recovery_key, new_password }),
          });
          document.getElementById("reset-rk-key").value = "";
          document.getElementById("reset-rk-pw").value = "";
          document.getElementById("reset-rk-pw2").value = "";
          showResetSuccess(res.username || username, res.new_recovery_key || "");
        } catch (err) {
          showResetError(err && err.message);
        } finally {
          btn.disabled = false;
          btn.textContent = "验证密钥并重置密码";
        }
      };
    }

    let _resetCodeTimer = null;
    const sendCodeBtn = document.getElementById("btn-send-reset-code");
    if (sendCodeBtn) {
      sendCodeBtn.onclick = async () => {
        const username = (document.getElementById("reset-code-username").value || "").trim();
        const email = (document.getElementById("reset-code-email").value || "").trim();
        if (!username || !email) return showResetError("请先填写用户名和绑定邮箱。");
        sendCodeBtn.disabled = true;
        sendCodeBtn.textContent = "发送中…";
        if (resetErrEl) resetErrEl.classList.add("hidden");
        try {
          const res = await request("/api/auth/password-reset/request", {
            method: "POST",
            body: JSON.stringify({ username, email }),
          });
          if (resetInfoEl) {
            resetInfoEl.textContent = res.detail || "验证码已发送，请查收。";
            resetInfoEl.classList.remove("hidden");
          }
          let remain = 60;
          if (_resetCodeTimer) clearInterval(_resetCodeTimer);
          sendCodeBtn.textContent = `${remain}s 后重发`;
          _resetCodeTimer = setInterval(() => {
            remain -= 1;
            if (remain <= 0) {
              clearInterval(_resetCodeTimer);
              _resetCodeTimer = null;
              sendCodeBtn.disabled = false;
              sendCodeBtn.textContent = "获取验证码";
            } else {
              sendCodeBtn.textContent = `${remain}s 后重发`;
            }
          }, 1000);
        } catch (err) {
          showResetError(err && err.message);
          sendCodeBtn.disabled = false;
          sendCodeBtn.textContent = "获取验证码";
        }
      };
    }

    if (resetCodeForm) {
      resetCodeForm.onsubmit = async (e) => {
        e.preventDefault();
        const username = (document.getElementById("reset-code-username").value || "").trim();
        const code = (document.getElementById("reset-code-input").value || "").trim();
        const new_password = document.getElementById("reset-code-pw").value;
        const new_password2 = document.getElementById("reset-code-pw2").value;
        if (new_password.length < 4) return showResetError("新密码至少需要 4 位字符。");
        if (new_password !== new_password2) return showResetError("两次输入的新密码不一致。");
        const btn = document.getElementById("btn-reset-code-submit");
        btn.disabled = true;
        btn.textContent = "正在重置…";
        try {
          const res = await request("/api/auth/password-reset/confirm", {
            method: "POST",
            body: JSON.stringify({ username, code, new_password }),
          });
          document.getElementById("reset-code-input").value = "";
          document.getElementById("reset-code-pw").value = "";
          document.getElementById("reset-code-pw2").value = "";
          showResetSuccess(res.username || username, "");
        } catch (err) {
          showResetError(err && err.message);
        } finally {
          btn.disabled = false;
          btn.textContent = "验证并重置密码";
        }
      };
    }

    function showRecoveryKeyFloatingNotice(recoveryKey) {
      if (!recoveryKey) return;
      const prev = document.getElementById("clotho-rk-notice");
      if (prev) prev.remove();
      const el = document.createElement("div");
      el.id = "clotho-rk-notice";
      el.className = "auth-rk-float-notice";
      el.innerHTML = `
        <div class="auth-rk-float-head">
          <strong>请保存你的账号恢复密钥</strong>
          <button type="button" class="ghost-icon-btn" id="btn-rk-notice-close" aria-label="关闭">✕</button>
        </div>
        <p class="page-sub" style="margin:4px 0 8px;font-size:12px">忘记登录密码时，可在登录页凭此密钥重置密码（仅展示一次）。</p>
        <div class="auth-rk-display">
          <code>${escapeHtml(recoveryKey)}</code>
          <button type="button" class="btn btn-primary btn-sm" id="btn-rk-notice-copy">复制</button>
        </div>
      `;
      document.body.appendChild(el);
      el.querySelector("#btn-rk-notice-close").onclick = () => el.remove();
      el.querySelector("#btn-rk-notice-copy").onclick = () => {
        copyText(recoveryKey, "账号恢复密钥已复制");
      };
    }

    loginForm.onsubmit = async (e) => {
      e.preventDefault();
      const uname = (document.getElementById("login-username").value || "").trim();
      const pw = document.getElementById("login-password").value;
      const btn = document.getElementById("login-btn");
      btn.disabled = true;
      try {
        const res = await request("/api/auth/login", {
          method: "POST",
          body: JSON.stringify({ username: uname || null, password: pw }),
        });
        resetClientUserState();
        setToken(res.token);
        if (res.profile) {
          state.userProfile = res.profile;
          renderTopbarUserPill();
        }
        await bootApp();
      } catch (err) {
        showLogin(err.message);
      } finally {
        btn.disabled = false;
      }
    };

    registerForm.onsubmit = async (e) => {
      e.preventDefault();
      const username = (document.getElementById("reg-username").value || "").trim();
      const display_name = (document.getElementById("reg-display-name").value || "").trim();
      const email = (document.getElementById("reg-email").value || "").trim();
      const password = document.getElementById("reg-password").value;
      const password2 = document.getElementById("reg-password2").value;
      const btn = document.getElementById("register-btn");
      if (regErrEl) regErrEl.classList.add("hidden");
      if (password !== password2) {
        if (regErrEl) {
          regErrEl.textContent = "两次输入的密码不一致。";
          regErrEl.classList.remove("hidden");
        }
        return;
      }
      btn.disabled = true;
      try {
        const res = await request("/api/auth/register", {
          method: "POST",
          body: JSON.stringify({ username, display_name, email, password }),
        });
        resetClientUserState();
        setToken(res.token);
        if (res.profile) {
          state.userProfile = res.profile;
          renderTopbarUserPill();
        }
        toast(`欢迎加入 Clotho，${(res.profile && res.profile.display_name) || username}！`, "success");
        await bootApp();
        if (res.recovery_key) {
          showRecoveryKeyFloatingNotice(res.recovery_key);
        }
      } catch (err) {
        if (regErrEl) {
          regErrEl.textContent = err.message;
          regErrEl.classList.remove("hidden");
        }
      } finally {
        btn.disabled = false;
      }
    };

    const loginLangSel = document.getElementById("login-lang-select");
    if (loginLangSel && window.ClothoI18n) {
      loginLangSel.value = window.ClothoI18n.getLang();
      loginLangSel.onchange = () => {
        window.ClothoI18n.setLang(loginLangSel.value);
      };
      window.ClothoI18n.onChange((lang) => {
        if (loginLangSel.value !== lang) loginLangSel.value = lang;
      });
    }

    window.addEventListener("clotho:unauthorized", () => showLogin("会话已过期，请重新登录。"));
    window.addEventListener("hashchange", () => {
      const appShell = document.getElementById("app-shell");
      if (!appShell || appShell.classList.contains("hidden")) return;
      const rawHash = (window.location.hash || "").replace(/^#\/?/, "").split("?")[0].trim();
      const nextView = rawHash.startsWith("view=") ? rawHash.slice(5) : rawHash;
      if (nextView && VALID_VIEWS.has(nextView) && nextView !== state.view) {
        switchView(nextView);
      }
    });
  }

  // ---------- Init ----------
  initTheme();
  if (window.ClothoStarfield) window.ClothoStarfield.init();
  initSidebarState();
  bindShellEvents();
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("/sw.js").catch(() => null);
  }

  if (window.ClothoAPI.getToken()) {
    // Token already in localStorage: boot immediately in parallel with /api/auth/me (saves 1 full cloud RTT!)
    bootApp().catch(() => showLogin());
  } else {
    request("/api/auth/me")
      .then((res) => {
        if (res && res.profile) {
          state.userProfile = res.profile;
          renderTopbarUserPill();
        }
        return bootApp();
      })
      .catch(() => showLogin());
  }
})();
