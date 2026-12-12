/* Clotho — Notion-style Frontend SPA */
(() => {
  const { request, downloadAuthenticated, escapeHtml, renderMarkdown, todayStr, nowHHMM, setToken } = window.ClothoAPI;

  const state = {
    view: "today",
    selectedDate: todayStr(0),
    dashboardLevel: "week",
    settingsTab: "models",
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
    bgEffect: localStorage.getItem("clotho_bg_effect") === "snow" ? "snow" : "stars",
    interactionMode: localStorage.getItem("clotho_interaction_mode") === "agent" ? "agent" : "traditional",
    agentSessionsByModule: { goals: [], drafts: [] },
    activeAgentSessionByModule: {
      goals: sessionStorage.getItem("clotho_agent_sess_goals") || null,
      drafts: sessionStorage.getItem("clotho_agent_sess_drafts") || null,
    },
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

  const VIEW_TITLES = {
    today: "日程安排",
    drafts: "计划拟定",
    goals: "目标制定",
    dashboard: "执行看板",
    reviews: "周期复盘",
    trash: "废弃箱",
    settings: "系统设置",
  };

  const LEVEL_CN = {
    year: "年度",
    month: "月度",
    week: "周度",
    day: "每日",
  };

  const TASK_STATUS_CN = {
    todo: "未开始",
    in_progress: "进行中",
    interrupted: "被打断",
    deferred: "已延期",
    deferred_done: "延期完成",
    done: "已完成",
  };

  function swapPanePreservingScroll(pane, updateFn) {
    if (!pane) return;
    const prevY = window.scrollY || document.documentElement.scrollTop || 0;
    const prevH = pane.offsetHeight;
    if (prevH > 0) pane.style.minHeight = `${prevH}px`;
    updateFn();
    if ((window.scrollY || document.documentElement.scrollTop || 0) !== prevY) {
      window.scrollTo({ top: prevY, behavior: "instant" });
    }
    requestAnimationFrame(() => {
      pane.style.minHeight = "";
    });
  }

  function showConfirmDialog({
    title = "确认操作",
    message = "",
    detail = "",
    confirmText = "确认",
    cancelText = "取消",
    danger = true,
  } = {}) {
    return new Promise((resolve) => {
      const prev = document.getElementById("clotho-confirm-overlay");
      if (prev) prev.remove();

      const prevFocus = document.activeElement;
      const overlay = document.createElement("div");
      overlay.id = "clotho-confirm-overlay";
      overlay.className = "confirm-overlay";
      overlay.setAttribute("role", "alertdialog");
      overlay.setAttribute("aria-modal", "true");
      overlay.setAttribute("aria-labelledby", "clotho-confirm-title");
      overlay.innerHTML = `
        <div class="confirm-dialog">
          <h3 class="confirm-title" id="clotho-confirm-title">${escapeHtml(title)}</h3>
          ${message ? `<p class="confirm-message">${escapeHtml(message)}</p>` : ""}
          ${detail ? `<div class="confirm-detail">${escapeHtml(detail)}</div>` : ""}
          <div class="confirm-actions">
            <button type="button" class="btn btn-sm" id="clotho-confirm-cancel">${escapeHtml(cancelText)}</button>
            <button type="button" class="btn btn-sm ${danger ? "btn-danger-solid" : "btn-primary"}" id="clotho-confirm-ok">${escapeHtml(confirmText)}</button>
          </div>
        </div>
      `;
      document.body.appendChild(overlay);
      const appShell = document.getElementById("app-shell");
      if (appShell) appShell.inert = true;

      const cleanup = (result) => {
        document.removeEventListener("keydown", onKey);
        overlay.remove();
        const modalOpen = !document.getElementById("modal-overlay")?.classList.contains("hidden");
        if (appShell && !modalOpen) appShell.inert = false;
        if (prevFocus && typeof prevFocus.focus === "function" && document.contains(prevFocus)) {
          prevFocus.focus();
        }
        resolve(result);
      };
      const onKey = (e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          cleanup(false);
        }
      };
      document.addEventListener("keydown", onKey);
      overlay.onclick = (e) => { if (e.target === overlay) cleanup(false); };
      overlay.querySelector("#clotho-confirm-cancel").onclick = () => cleanup(false);
      overlay.querySelector("#clotho-confirm-ok").onclick = () => cleanup(true);
      const initFocusBtn = danger
        ? overlay.querySelector("#clotho-confirm-cancel")
        : overlay.querySelector("#clotho-confirm-ok");
      if (initFocusBtn) initFocusBtn.focus();
    });
  }

  const CLOSE_ICON_BTN = `<button type="button" class="modal-close-btn" id="m-close" aria-label="关闭" title="关闭"><svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M4 4l8 8M12 4l-8 8"/></svg></button>`;

  const PACING_MODE_META = {
    hardcore: { label: "硬核模式", desc: "高密度深度推进，全速冲刺核心目标" },
    normal: { label: "普通模式", desc: "稳健可持续节奏，兼顾核心推进与缓冲" },
    relaxed: { label: "休闲模式", desc: "轻量保底推进，只保留关键 P0 留足恢复" },
  };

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
      : `<div class="kw-selected-strip"><span>按想优先推进的顺序点上面的标签块就行，进度越落后的块越大</span></div>`;

    return `
      <div class="kw-cloud-section" id="${prefix}-kw-cloud">
        <div class="kw-cloud-head">
          <span class="kw-cloud-title">这次计划主要打算做什么呢？</span>
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
            <span class="kw-cloud-hint">${usingTags ? `基于${escapeHtml(refLabel)}目标标签聚合` : `参考${escapeHtml(refLabel)}目标（待补全标签）`}</span>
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

  function renderRichTextBoxHtml(idPrefix, placeholder) {
    return `
      <div class="rte-box" id="${idPrefix}-box">
        <div
          id="${idPrefix}"
          class="rte-editor"
          contenteditable="true"
          data-placeholder="${escapeHtml(placeholder || "")}"
          aria-label="${escapeHtml(placeholder || "富文本输入框")}"
        ></div>
        <div class="rte-toolbar-br" role="toolbar" aria-label="富文本格式工具栏">
          <button type="button" class="rte-btn" data-rte-cmd="bold" data-rte-target="${idPrefix}" title="加粗 (**文字**)" aria-label="加粗">
            <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4.5 3h4.2a2.4 2.4 0 0 1 0 4.8H4.5V3z"/><path d="M4.5 7.8h4.8a2.6 2.6 0 0 1 0 5.2H4.5V7.8z"/></svg>
          </button>
          <button type="button" class="rte-btn" data-rte-cmd="highlight" data-rte-target="${idPrefix}" title="高亮重点 (==文字==)" aria-label="高亮">
            <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M9.8 2.8l3.4 3.4-6.2 6.2H3.6V9l6.2-6.2z"/><path d="M2.5 14h11"/></svg>
          </button>
          <button type="button" class="rte-btn" data-rte-cmd="ul" data-rte-target="${idPrefix}" title="无序列表 (- 条目)" aria-label="无序列表">
            <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><circle cx="3" cy="4.2" r="0.9" fill="currentColor" stroke="none"/><circle cx="3" cy="8" r="0.9" fill="currentColor" stroke="none"/><circle cx="3" cy="11.8" r="0.9" fill="currentColor" stroke="none"/><path d="M6 4.2h7.5M6 8h7.5M6 11.8h7.5"/></svg>
          </button>
          <button type="button" class="rte-btn" data-rte-cmd="ol" data-rte-target="${idPrefix}" title="有序列表 (1. 条目)" aria-label="有序列表">
            <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 3.2h1v3M2.3 6.2h1.6M2.2 10.2c0-.6.5-1 1.1-1s1 .4 1 .9c0 .4-.2.7-.7 1l-1.4 1.1h2.2"/><path d="M6.5 4.5h7M6.5 8h7M6.5 11.5h7"/></svg>
          </button>
        </div>
      </div>`;
  }

  function bindRichTextBox(idPrefix) {
    const box = document.getElementById(`${idPrefix}-box`);
    const editor = document.getElementById(idPrefix);
    if (!box || !editor) return;
    // Live Markdown shortcuts on Space ("- " -> unordered list, "1. " -> ordered list)
    editor.addEventListener("keyup", (e) => {
      if (e.key !== " ") return;
      const sel = window.getSelection();
      if (!sel || !sel.rangeCount || !sel.isCollapsed) return;
      const node = sel.anchorNode;
      if (!node || node.nodeType !== 3) return;
      const txt = node.nodeValue || "";
      if (txt === "- " || txt === "* ") {
        node.nodeValue = "";
        document.execCommand("insertUnorderedList", false, null);
      } else if (txt === "1. ") {
        node.nodeValue = "";
        document.execCommand("insertOrderedList", false, null);
      }
    });
    box.querySelectorAll(`[data-rte-target="${idPrefix}"]`).forEach((btn) => {
      btn.onmousedown = (e) => e.preventDefault();
      btn.onclick = () => {
        editor.focus();
        const cmd = btn.dataset.rteCmd;
        if (cmd === "bold") {
          document.execCommand("bold", false, null);
        } else if (cmd === "ul") {
          document.execCommand("insertUnorderedList", false, null);
        } else if (cmd === "ol") {
          document.execCommand("insertOrderedList", false, null);
        } else if (cmd === "highlight") {
          const sel = window.getSelection();
          if (sel && sel.rangeCount > 0 && !sel.isCollapsed) {
            const range = sel.getRangeAt(0);
            if (editor.contains(range.commonAncestorContainer)) {
              const parentMark =
                range.commonAncestorContainer.nodeType === 1
                  ? range.commonAncestorContainer.closest("mark")
                  : range.commonAncestorContainer.parentElement && range.commonAncestorContainer.parentElement.closest("mark");
              if (parentMark && editor.contains(parentMark)) {
                const txt = document.createTextNode(parentMark.textContent || "");
                parentMark.parentNode.replaceChild(txt, parentMark);
              } else {
                const mark = document.createElement("mark");
                mark.textContent = range.toString();
                range.deleteContents();
                range.insertNode(mark);
                sel.collapseToEnd();
              }
            }
          } else {
            document.execCommand("insertHTML", false, "<mark>重点</mark>&nbsp;");
          }
        }
      };
    });
  }

  function setRichTextContent(idPrefix, plainText) {
    const editor = document.getElementById(idPrefix);
    if (!editor) return;
    editor.textContent = plainText || "";
  }

  function getRichTextAsMarkdown(idPrefix) {
    const editor = document.getElementById(idPrefix);
    if (!editor) return "";
    function walk(node, listCtx = null) {
      if (node.nodeType === 3) return node.nodeValue || "";
      if (node.nodeType !== 1) return "";
      const tag = node.tagName.toLowerCase();
      if (tag === "br") return "\n";
      if (tag === "strong" || tag === "b") {
        const inner = Array.from(node.childNodes).map((c) => walk(c, listCtx)).join("").trim();
        return inner ? `**${inner}**` : "";
      }
      if (tag === "mark") {
        const inner = Array.from(node.childNodes).map((c) => walk(c, listCtx)).join("").trim();
        return inner ? `==${inner}==` : "";
      }
      if (tag === "ul") {
        return "\n" + Array.from(node.children)
          .filter((c) => c.tagName.toLowerCase() === "li")
          .map((li) => `- ${Array.from(li.childNodes).map((c) => walk(c, "ul")).join("").trim()}`)
          .filter((l) => l.length > 2)
          .join("\n") + "\n";
      }
      if (tag === "ol") {
        let idx = 1;
        return "\n" + Array.from(node.children)
          .filter((c) => c.tagName.toLowerCase() === "li")
          .map((li) => `${idx++}. ${Array.from(li.childNodes).map((c) => walk(c, "ol")).join("").trim()}`)
          .filter((l) => l.length > 3)
          .join("\n") + "\n";
      }
      const inner = Array.from(node.childNodes).map((c) => walk(c, listCtx)).join("");
      if (tag === "div" || tag === "p") return inner + "\n";
      return inner;
    }
    return walk(editor)
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  }

  // ---------- Toast & Modal ----------
  async function copyText(text) {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return;
    }
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    document.execCommand("copy");
    ta.remove();
  }

  function toast(msg, type = "") {
    const host = document.getElementById("toast-container");
    const el = document.createElement("div");
    el.className = `toast ${type}`;

    if (type === "error") {
      el.setAttribute("role", "alert");
      const text = String(msg || "发生未知错误");
      el.innerHTML = `
        <div class="toast-error-title">
          <span>报错信息</span>
          <button type="button" class="modal-close-btn toast-close-btn" aria-label="关闭" title="关闭" style="width:24px;height:24px">
            <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path d="M4 4l8 8M12 4l-8 8"/></svg>
          </button>
        </div>
        <div class="toast-error-msg">${escapeHtml(text)}</div>
        <div class="toast-error-actions">
          <button type="button" class="btn btn-sm toast-copy-btn">复制报错</button>
        </div>
      `;
      const copyBtn = el.querySelector(".toast-copy-btn");
      copyBtn.onclick = async () => {
        try {
          await copyText(text);
          copyBtn.textContent = "已复制 ✓";
          setTimeout(() => { copyBtn.textContent = "复制报错"; }, 1800);
        } catch {
          copyBtn.textContent = "复制失败，请手动选中";
        }
      };
      el.querySelector(".toast-close-btn").onclick = () => el.remove();
      host.appendChild(el);
      return;
    }

    el.textContent = msg;
    host.appendChild(el);
    setTimeout(() => el.remove(), 3400);
  }

  let _modalPrevFocus = null;
  let _modalKeyHandler = null;

  function openModal(html, { closeOnBackdrop = true, wide = false, xl = false } = {}) {
    const overlay = document.getElementById("modal-overlay");
    const dialog = document.getElementById("modal-dialog");
    const appShell = document.getElementById("app-shell");
    if (overlay.classList.contains("hidden")) {
      _modalPrevFocus = document.activeElement;
    }
    overlay.dataset.closeOnBackdrop = closeOnBackdrop ? "1" : "0";
    dialog.classList.toggle("wide", Boolean(wide) && !xl);
    dialog.classList.toggle("xl", Boolean(xl));
    // Every modal gets a fixed/sticky top-right icon close button automatically
    const pinnedCloseHtml = `
      <div class="modal-close-anchor">
        <button type="button" class="modal-close-btn modal-pinned-close" id="m-close" aria-label="关闭弹窗" title="关闭">
          <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8"/></svg>
        </button>
      </div>
    `;
    dialog.innerHTML = pinnedCloseHtml + html;
    // Remove any legacy inline duplicate close buttons so only the pinned top-right icon remains
    const allCloseBtns = dialog.querySelectorAll(".modal-close-btn");
    allCloseBtns.forEach((btn, idx) => {
      if (idx > 0) btn.remove();
    });
    const pinnedBtn = dialog.querySelector("#m-close");
    if (pinnedBtn) pinnedBtn.onclick = closeModal;

    // Bind accessible title if modal renders a heading
    const heading = dialog.querySelector("h1, h2, h3, .card-title");
    if (heading) {
      if (!heading.id) heading.id = "clotho-modal-heading";
      dialog.setAttribute("aria-labelledby", heading.id);
    } else {
      dialog.removeAttribute("aria-labelledby");
    }

    if (appShell) appShell.inert = true;
    overlay.classList.remove("hidden");

    // Keyboard Escape + Tab focus trap inside dialog
    if (_modalKeyHandler) document.removeEventListener("keydown", _modalKeyHandler);
    _modalKeyHandler = (e) => {
      if (document.getElementById("clotho-confirm-overlay")) return;
      if (e.key === "Escape") {
        e.preventDefault();
        closeModal();
        return;
      }
      if (e.key === "Tab") {
        const focusables = Array.from(
          dialog.querySelectorAll('a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), [tabindex]:not([tabindex="-1"])')
        ).filter((el) => el.offsetParent !== null);
        if (!focusables.length) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (e.shiftKey && (document.activeElement === first || document.activeElement === dialog)) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener("keydown", _modalKeyHandler);
    requestAnimationFrame(() => {
      const autoTarget = dialog.querySelector("input:not([type='hidden']):not([disabled]), textarea:not([disabled]), button:not(#m-close):not([disabled])") || dialog;
      if (autoTarget && typeof autoTarget.focus === "function") autoTarget.focus();
    });
  }

  function closeModal() {
    state.jobsModalOpen = false;
    const overlay = document.getElementById("modal-overlay");
    const dialog = document.getElementById("modal-dialog");
    const appShell = document.getElementById("app-shell");
    if (_modalKeyHandler) {
      document.removeEventListener("keydown", _modalKeyHandler);
      _modalKeyHandler = null;
    }
    overlay.classList.add("hidden");
    overlay.dataset.closeOnBackdrop = "1";
    dialog.classList.remove("wide", "xl");
    dialog.innerHTML = "";
    if (appShell && !document.getElementById("clotho-confirm-overlay")) {
      appShell.inert = false;
    }
    const target = _modalPrevFocus;
    _modalPrevFocus = null;
    if (target && typeof target.focus === "function" && document.contains(target)) {
      target.focus();
    }
  }

  // ---------- Theme & Liquid Glass Appearance ----------
  const _sysDarkMq = window.matchMedia ? window.matchMedia("(prefers-color-scheme: dark)") : null;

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
    // Suppress multi-node color transition smearing during theme swaps (better-motion)
    html.classList.add("theme-switching");
    html.setAttribute("data-theme", resolved);
    html.style.colorScheme = resolved;
    html.style.backgroundColor =
      resolved === "dark" ? (state.bgEffect === "snow" ? "#151a24" : "#191919") : state.bgEffect === "snow" ? "#f6faff" : "#ffffff";
    void html.offsetHeight;
    requestAnimationFrame(() => html.classList.remove("theme-switching"));
    localStorage.setItem("clotho_theme", resolved);
    postNativeThemeMessage({
      action: "theme",
      mode: normalized,
      resolved,
      bgEffect: state.bgEffect || "stars",
    });
    const btn = document.getElementById("theme-toggle-btn");
    if (btn) {
      const modeLabel = normalized === "system" ? `跟随系统（当前${resolved === "dark" ? "深色" : "浅色"}）` : resolved === "dark" ? "深色模式" : "浅色模式";
      btn.title = `主题：${modeLabel}（点击快速切换）`;
    }
  }

  function applyBackgroundEffect(effect = "stars") {
    const normalized = effect === "snow" ? "snow" : "stars";
    state.bgEffect = normalized;
    localStorage.setItem("clotho_bg_effect", normalized);
    const html = document.documentElement;
    html.classList.add("theme-switching");
    html.setAttribute("data-bg-effect", normalized);
    const resolved = html.getAttribute("data-theme") === "dark" ? "dark" : "light";
    html.style.backgroundColor =
      resolved === "dark" ? (normalized === "snow" ? "#151a24" : "#191919") : normalized === "snow" ? "#f6faff" : "#ffffff";
    void html.offsetHeight;
    requestAnimationFrame(() => html.classList.remove("theme-switching"));
    postNativeThemeMessage({
      action: "theme",
      mode: state.themeMode || "system",
      resolved,
      bgEffect: normalized,
    });
    if (window.ClothoStarfield && typeof window.ClothoStarfield.setMode === "function") {
      window.ClothoStarfield.setMode(normalized);
    }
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
    // Reset temporary classic overlay when switching interaction mode
    if (normalized === "agent") {
      state.agentShowClassicSubView = { goals: false, drafts: false };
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
    const uname = String(p.username || "").trim().toLowerCase();
    return Boolean(
      p.is_admin ||
      String(p.role || "").trim().toLowerCase() === "admin" ||
      uname === "dymone" ||
      uname === "owner"
    );
  }

  function initTheme() {
    const savedMode = localStorage.getItem("clotho_theme_mode");
    const legacySaved = localStorage.getItem("clotho_theme") || localStorage.getItem("temposop_theme");
    const initMode = savedMode || (legacySaved === "dark" || legacySaved === "light" ? legacySaved : "system");
    applyThemeMode(initMode, { animate: false });

    const savedOpacity = parseFloat(localStorage.getItem("clotho_glass_opacity") || "0.58");
    applyLiquidGlassOpacity(Number.isFinite(savedOpacity) ? savedOpacity : 0.58);

    const savedBgEffect = localStorage.getItem("clotho_bg_effect") === "snow" ? "snow" : "stars";
    applyBackgroundEffect(savedBgEffect);

    const savedInteractionMode = localStorage.getItem("clotho_interaction_mode") === "agent" ? "agent" : "traditional";
    applyInteractionMode(savedInteractionMode);

    if (_sysDarkMq && _sysDarkMq.addEventListener) {
      _sysDarkMq.addEventListener("change", () => {
        if (state.themeMode === "system") applyThemeMode("system", { animate: true });
      });
    }
  }

  function toggleTheme() {
    const curResolved = document.documentElement.getAttribute("data-theme") === "dark" ? "dark" : "light";
    const nextMode = curResolved === "dark" ? "light" : "dark";
    applyThemeMode(nextMode, { animate: true });
    // Quietly sync appearance config if logged in
    if (state.userProfile) {
      if (!state.appSettings) state.appSettings = {};
      state.appSettings.appearance_config = Object.assign({}, state.appSettings.appearance_config || {}, {
        theme_mode: nextMode,
        liquid_glass_opacity: state.glassOpacity,
        bg_effect: state.bgEffect || "stars",
        interaction_mode: state.interactionMode || "traditional",
      });
      request("/api/settings", {
        method: "PUT",
        body: JSON.stringify({
          appearance_config: {
            theme_mode: nextMode,
            liquid_glass_opacity: state.glassOpacity,
            bg_effect: state.bgEffect || "stars",
            interaction_mode: state.interactionMode || "traditional",
          },
        }),
      }).catch(() => null);
    }
    if (state.view === "settings" && state.settingsTab === "appearance") {
      renderAppearanceSettingsTab();
    }
  }

  const FOUR_POINT_STAR_SVG = (px) =>
    `<svg width="${px}" height="${px}" viewBox="0 0 24 24" fill="currentColor" style="display:block;flex-shrink:0" aria-hidden="true"><path d="M12 2.2C12.85 7.45 16.55 11.15 21.8 12C16.55 12.85 12.85 16.55 12 21.8C11.15 16.55 7.45 12.85 2.2 12C7.45 11.15 11.15 7.45 12 2.2Z"/></svg>`;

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
    document.body.classList.toggle("mobile-nav-open", Boolean(open));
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
          await renderTodayView();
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
      if (curView === "today") tasks.push(renderTodayView(navCtx));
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
      if (resumeView === "today") {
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
        if (appCfg.liquid_glass_opacity !== undefined) applyLiquidGlassOpacity(appCfg.liquid_glass_opacity);
        if (appCfg.bg_effect) applyBackgroundEffect(appCfg.bg_effect);
        if (appCfg.interaction_mode) applyInteractionMode(appCfg.interaction_mode);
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
      if (state.notionConfig.enabled && state.notionConfig.has_token) {
        notionPill.classList.add("ok");
        notionPill.classList.remove("warn");
        notionText.textContent = "Notion 自动留痕已开启";
      } else {
        notionPill.classList.remove("ok");
        notionPill.classList.add("warn");
        notionText.textContent = "Notion 未连接";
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

  function formatLocalHHMM(isoStr) {
    if (!isoStr) return "";
    const dt = new Date(isoStr);
    if (Number.isNaN(dt.getTime())) return String(isoStr).slice(11, 16);
    const pad = (n) => String(n).padStart(2, "0");
    return `${pad(dt.getHours())}:${pad(dt.getMinutes())}:${pad(dt.getSeconds())}`;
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
              item.error || item.primaryLabel || item.onRetry
                ? `
              <div class="form-row" style="justify-content:flex-end;margin-top:8px">
                ${item.error ? `<button type="button" class="btn btn-sm latest-copy-err" data-card-idx="${idx}">复制报错</button>` : ""}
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
  async function switchView(viewName) {
    if (viewName === "profile") {
      state.settingsTab = "profile";
      viewName = "settings";
    }
    const navSeq = ++state._navSeq;
    if (_navAbortController) {
      try { _navAbortController.abort(); } catch {}
    }
    const ac = new AbortController();
    _navAbortController = ac;
    const navCtx = { navSeq, signal: ac.signal };

    state.view = viewName;
    // Unmount visible agent drawer DOM when leaving its module (preserve state.agentDrawerOpen so returning restores it)
    unmountAgentDrawerDom();
    if (isMobileViewport()) setMobileNavOpen(false);
    document.querySelectorAll(".sidebar .nav-item, #left-quick-dock [data-view], #mobile-nav .tab-item").forEach((el) => {
      el.classList.toggle("active", el.dataset.view === viewName);
    });
    const tbTitle = document.getElementById("topbar-title");
    if (tbTitle) tbTitle.textContent = VIEW_TITLES[viewName] || "Clotho";
    updateTopbarScrollBackdrop();

    const container = document.getElementById("view-container");
    container.classList.add("wide");
    container.innerHTML = `<div class="glass-panel"><div class="empty-state">加载中…</div></div>`;

    try {
      if (viewName === "today") await renderTodayView(navCtx);
      else if (viewName === "drafts") await renderDraftsView(navCtx);
      else if (viewName === "goals") await renderGoalsView(navCtx);
      else if (viewName === "dashboard") await renderDashboardView(navCtx);
      else if (viewName === "reviews") await renderReviewsView(navCtx);
      else if (viewName === "trash") await renderTrashView(navCtx);
      else if (viewName === "settings") await renderSettingsView(navCtx);
    } catch (err) {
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
  async function renderTodayView(navCtx = null) {
    const seq = navCtx ? navCtx.navSeq : state._navSeq;
    const signal = navCtx ? navCtx.signal : undefined;
    const targetDate = state.selectedDate;
    const reqOpts = signal ? { signal } : {};
    const needGoals = !state._goalsFetchedAt || Date.now() - state._goalsFetchedAt > 45000 || !state.goals.length;

    const [taskRes, goalRes, reschedRes] = await Promise.all([
      request(`/api/tasks?scheduled_date=${encodeURIComponent(targetDate)}`, reqOpts),
      needGoals ? request("/api/goals?status=active", reqOpts) : Promise.resolve(null),
      request("/api/reschedule/jobs", reqOpts),
    ]);
    if (isNavStale({ navSeq: seq }, "today") || state.selectedDate !== targetDate) return;

    state.tasks = taskRes.tasks || [];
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
      if (!isAgentMode || !state.tasks.length) return null;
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
          <div class="composer-period-row">
            <span class="composer-period-label">预计开工时间</span>
            <div id="resched-start-slot" style="width:136px"></div>
          </div>
          ${renderRichTextBoxHtml(
            "today-situation-rte",
            state.tasks.length
              ? "跟助手说说今天有什么变化（支持 Markdown），比如：刚起晚了 10:30 才能开工、下午 4 点得出去一趟…"
              : "跟助手说说今天想重点忙什么（支持 Markdown），比如：上午专心写方案、下午 4 点要出门…"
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

    const nowFocusBarHtml = isAgentMode
      ? focusTask
        ? `
          <div class="agent-now-focus-bar" data-focus-task-id="${escapeHtml(focusTask.id)}">
            <div class="agent-now-focus-left">
              <div class="agent-now-focus-kicker">
                <span class="agent-focus-dot ${focusTask.status === "in_progress" ? "is-live" : ""}"></span>
                <span>${focusTask.status === "in_progress" ? "正在做的这一件" : "接下来先做这件"}</span>
                ${focusTask.start_time ? `<span class="agent-focus-time">${escapeHtml(focusTask.start_time)}${focusTask.end_time ? `–${escapeHtml(focusTask.end_time)}` : ""}</span>` : ""}
                <span class="badge badge-${String(focusTask.priority || "P1").toLowerCase()}">${escapeHtml(focusTask.priority || "P1")}</span>
              </div>
              <div class="agent-now-focus-title">${escapeHtml(focusTask.title)}</div>
            </div>
            <div class="agent-now-focus-actions">
              ${
                focusTask.status !== "in_progress"
                  ? `<button type="button" class="btn btn-sm" id="agent-focus-start">开始做</button>`
                  : ""
              }
              <button type="button" class="btn btn-primary btn-sm" id="agent-focus-done">做完了</button>
              <button type="button" class="btn btn-sm" id="agent-focus-stuck">卡住了</button>
            </div>
          </div>`
        : `
          <div class="agent-now-focus-bar is-calm">
            <div class="agent-now-focus-left">
              <div class="agent-now-focus-kicker">今天的状态</div>
              <div class="agent-now-focus-title">${
                state.tasks.length
                  ? `今天的 ${doneCount} 件事都收尾啦，好好休息，或者提前把明天的排好？`
                  : "今天还没排任务呢，点右下角小圆球，挑几个标签就能帮你排好"
              }</div>
            </div>
            <div class="agent-now-focus-actions">
              <button type="button" class="btn btn-primary btn-sm" id="agent-focus-open-orb">${state.tasks.length ? "排一下明天" : "叫出日程助手"}</button>
            </div>
          </div>`
      : "";

    const container = document.getElementById("view-container");
    container.innerHTML = `
      <div class="notion-page-header">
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

      ${
        isAgentMode
          ? nowFocusBarHtml
          : `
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
      }

      <!-- Latest AI Schedule Job Inline Status -->
      <div id="today-latest-job-slot" class="latest-job-slot"></div>

      <!-- Schedule List / Timeline View -->
      <div class="section-block">
        <div class="section-header">
          <div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap">
            <h2 class="section-title">日程清单 <span style="font-weight:400;color:var(--text-faint);font-size:13px">${state.tasks.length}</span></h2>
            <div class="apple-segmented" role="tablist" aria-label="日程展示模式">
              <button type="button" class="apple-seg-btn ${effectiveSchedMode !== "timeline" ? "active" : ""}" data-sched-mode="list">列表</button>
              <button type="button" class="apple-seg-btn ${effectiveSchedMode === "timeline" ? "active" : ""}" data-sched-mode="timeline">时间轴</button>
            </div>
          </div>
          <div class="form-row">
            ${state.tasks.length ? `<button class="btn btn-ghost btn-sm" id="btn-batch-reminder">批量设提醒</button>` : ""}
            <button class="btn btn-ghost btn-sm" id="btn-gen-tomorrow-draft">起草明日计划</button>
          </div>
        </div>

        ${
          effectiveSchedMode === "timeline"
            ? `<div class="timeline-shell" id="today-task-list">
                ${state.tasks.length === 0 ? `<div class="empty-state">${isAgentMode ? "今天的时间轴还是空的。点右下角的小圆球，或者点下面「+ 新建一条任务」开始吧。" : "今天还没排任务呢。点下面「+ 新建一条任务」，或者去「计划拟定」让助手帮你起草一份。"}</div>` : renderScheduleTimelineHtml(state.tasks)}
                <button class="db-add-row tl-add-row" id="btn-db-add-row">+ 新建一条任务</button>
              </div>`
            : `<div class="db-table" id="today-task-list">
                ${state.tasks.length === 0 ? `<div class="empty-state">${isAgentMode ? "今天还没排任务呢。点右下角的小圆球，或者点下面「+ 新建一条任务」开始吧。" : "今天还没排任务呢。点下面「+ 新建一条任务」，或者去「计划拟定」让助手帮你起草一份。"}</div>` : state.tasks.map(renderTaskRow).join("")}
                <button class="db-add-row" id="btn-db-add-row">+ 新建一条任务</button>
              </div>`
        }
      </div>

      ${
        isAgentMode
          ? `
        <div class="agent-sched-fab-wrap ${state.agentTodayOrbOpen ? "is-open" : ""}" id="agent-sched-fab-wrap">
          <div class="agent-sched-popover ${state.agentTodayOrbOpen ? "" : "hidden"}" id="agent-sched-popover" role="dialog" aria-label="Clotho 日程助手">
            <div class="agent-sched-popover-head">
              <div style="display:flex;align-items:center;gap:8px;min-width:0">
                <img src="/icons/icon.svg?v=6" alt="" width="18" height="18" style="flex-shrink:0" />
                <strong style="font-size:13.5px;color:var(--text-strong)">日程助手</strong>
                <span class="badge badge-draft">新建 / 重排</span>
              </div>
              <button type="button" class="modal-close-icon-btn" id="agent-sched-popover-close" aria-label="收起日程助手" title="收起">
                <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M4 4l8 8M12 4l-8 8"/></svg>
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
            <button type="button" class="agent-sched-orb-btn ${hasProactiveNudge ? "has-nudge" : ""}" id="agent-sched-orb-btn" aria-label="打开日程助手" aria-controls="agent-sched-popover" aria-expanded="${state.agentTodayOrbOpen ? "true" : "false"}">
              <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M12 3.2c1 4.8 4 7.8 8.8 8.8-4.8 1-7.8 4-8.8 8.8-1-4.8-4-7.8-8.8-8.8 4.8-1 7.8-4 8.8-8.8Z"/>
                <circle cx="18.2" cy="5.8" r="1.2" fill="currentColor" stroke="none"/>
              </svg>
              ${hasProactiveNudge ? `<span class="agent-orb-nudge-dot" aria-hidden="true"></span>` : ""}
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
    const reschedTimePicker = window.NotionPickers.mountTimePicker("resched-start-slot", {
      id: "resched-start",
      value: nowHHMM(0),
      quickTimes: ["09:30", "10:30", "11:30", "14:00", "16:00"],
    });

    document.getElementById("btn-date-today").onclick = () => { state.selectedDate = todayStr(0); renderTodayView(); };
    document.getElementById("btn-date-tomorrow").onclick = () => { state.selectedDate = todayStr(1); renderTodayView(); };
    document.getElementById("btn-add-task").onclick = () => openCreateTaskModal();
    document.getElementById("btn-db-add-row").onclick = () => openCreateTaskModal();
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

    // Bind Agent Mode Floating Schedule Assistant Orb & Now-Focus Bar
    if (isAgentMode) {
      const fabWrap = document.getElementById("agent-sched-fab-wrap");
      const popoverEl = document.getElementById("agent-sched-popover");
      const orbBtn = document.getElementById("agent-sched-orb-btn");
      const closePopBtn = document.getElementById("agent-sched-popover-close");
      const setOrbOpen = (open) => {
        state.agentTodayOrbOpen = Boolean(open);
        if (fabWrap) fabWrap.classList.toggle("is-open", state.agentTodayOrbOpen);
        if (popoverEl) popoverEl.classList.toggle("hidden", !state.agentTodayOrbOpen);
        if (orbBtn) orbBtn.setAttribute("aria-expanded", state.agentTodayOrbOpen ? "true" : "false");
      };
      if (orbBtn) orbBtn.onclick = () => setOrbOpen(!state.agentTodayOrbOpen);
      if (closePopBtn) closePopBtn.onclick = () => setOrbOpen(false);

      const openOrbBtn = document.getElementById("agent-focus-open-orb");
      if (openOrbBtn) {
        openOrbBtn.onclick = () => {
          if (state.tasks.length) {
            state.selectedDate = todayStr(1);
            state.agentTodayOrbOpen = true;
            renderTodayView();
          } else {
            setOrbOpen(true);
          }
        };
      }
      if (focusTask) {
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
            setOrbOpen(true);
            setRichTextContent(
              "today-situation-rte",
              `我在「${focusTask.title}」这里有点卡住了，帮我拆小一点，或者把后面的安排调松些。`
            );
          };
        }
      }
    }

    document.querySelectorAll(".resched-preset").forEach((btn) => {
      btn.onclick = () => {
        setRichTextContent("today-situation-rte", btn.dataset.text);
        const offset = Number(btn.dataset.offset || 0);
        if (offset > 0 && reschedTimePicker) reschedTimePicker.setValue(nowHHMM(0), true);
      };
    });

    document.getElementById("btn-run-reschedule").onclick = handleProposeReschedule;
    renderLatestAiJobBanner("today");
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

  function openProgressNoteModal(task, targetStatus, opts = {}) {
    const isBackfill = Boolean(opts.isBackfill);
    const withDeferDate = Boolean(opts.withDeferDate);
    const hasExisting = Boolean((task.progress_note || "").trim());
    const stLabel = TASK_STATUS_CN[targetStatus] || targetStatus;
    const modalTitle = isBackfill
      ? `${hasExisting ? "编辑" : "补录"}日程进展`
      : targetStatus === "done"
      ? "完成日程 · 填写进展"
      : targetStatus === "deferred_done"
      ? "延期完成日程 · 填写进展"
      : targetStatus === "interrupted"
      ? "日程被打断 · 填写进展"
      : "日程延期 · 填写进展";
    const placeholderMap = {
      done: "例：已完成接口联调并通过 3 个核心用例，文档已同步更新…",
      deferred_done: "例：虽较原计划延期，但现已全部完成交付并通过验收，附原因与成果…",
      interrupted: "例：已完成前 60%（初稿写完），因突发线上问题中断，剩余部分待续…",
      deferred: "例：已梳理完需求清单，因外部依赖未就绪顺延至明日继续…",
    };
    const isDeferTransition = targetStatus === "deferred" && !isBackfill;
    const isDeferredDone = targetStatus === "deferred_done";
    const defaultDeferDate = withDeferDate ? todayStr(1) : task.scheduled_date || state.selectedDate || todayStr(1);
    const existingComp = (task.completed_at || "").trim().replace("T", " ");
    const initDoneDate = existingComp.length >= 10 ? existingComp.slice(0, 10) : todayStr(0);
    const initDoneTime = existingComp.length >= 16 ? existingComp.slice(11, 16) : nowHHMM();
    const confirmLabel = isBackfill
      ? "保存进展并同步 Notion"
      : targetStatus === "done"
      ? "确认完成并保存进展"
      : targetStatus === "deferred_done"
      ? "确认延期完成并保存进展"
      : targetStatus === "interrupted"
      ? "确认被打断并保存进展"
      : "确认延期并保存进展";

    const cancelAndClose = () => {
      closeModal();
      if (typeof opts.onCancel === "function") opts.onCancel();
    };

    openModal(`
      <div class="card-header">
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
          <h2 class="card-title">${escapeHtml(modalTitle)}</h2>
          <span class="badge badge-${escapeHtml(targetStatus)}">${escapeHtml(stLabel)}</span>
        </div>
        ${CLOSE_ICON_BTN}
      </div>
      <div style="font-size:13.5px;font-weight:500;color:var(--text-strong);margin-bottom:10px">
        ${escapeHtml(task.title)}
      </div>
      <div class="notion-callout blue" style="margin-bottom:14px;padding:10px 12px">
        <div class="callout-content" style="font-size:12.5px;color:var(--text-muted)">
          进展记录将同步至 Notion，并在周期复盘与 OKR / KR 进度评估时作为核心事实依据。
        </div>
      </div>
      ${
        isDeferredDone
          ? `
        <div class="form-row form-row-fields">
          <div class="form-group">
            <label class="field-label">实际完成日期 <span style="color:var(--accent-red, #e11d48)">*</span></label>
            <div id="pn-done-date-slot"></div>
          </div>
          <div class="form-group">
            <label class="field-label">实际完成时刻 <span style="color:var(--accent-red, #e11d48)">*</span></label>
            <div id="pn-done-time-slot"></div>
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
            targetStatus === "deferred"
              ? [
                  "做了一半左右，剩下的挪到后面继续",
                  "被临时事情打断了，还没来得及开始",
                  "卡在前置配合上了，先往后放放",
                ]
              : targetStatus === "interrupted"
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
        <textarea id="pn-note" class="textarea" rows="4" placeholder="${escapeHtml(placeholderMap[targetStatus] || placeholderMap.done)}">${escapeHtml(task.progress_note || "")}</textarea>
      </div>
      <div class="form-row" style="justify-content:flex-end;margin-top:16px">
        <button type="button" class="btn" id="pn-cancel">取消</button>
        <button type="button" class="btn btn-primary" id="pn-confirm">${escapeHtml(confirmLabel)}</button>
      </div>
    `, { closeOnBackdrop: false });

    let doneDatePicker = null;
    let doneTimePicker = null;
    if (isDeferredDone) {
      doneDatePicker = window.NotionPickers.mountDatePicker("pn-done-date-slot", {
        id: "pn-done-date",
        value: initDoneDate,
      });
      doneTimePicker = window.NotionPickers.mountTimePicker("pn-done-time-slot", {
        id: "pn-done-time",
        value: initDoneTime,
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
    if (noteEl) {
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

      const payload = {
        progress_note: progressNote,
        sync_notion: true,
      };
      if (!isBackfill) {
        payload.status = targetStatus;
      }
      if (isDeferredDone) {
        const dDate = (doneDatePicker ? doneDatePicker.getValue() : document.getElementById("pn-done-date")?.value || "").trim();
        const dTime = (doneTimePicker ? doneTimePicker.getValue() : document.getElementById("pn-done-time")?.value || "").trim();
        if (!dDate || !dTime) {
          toast("请选择具体的实际完成日期与时刻", "error");
          return;
        }
        payload.completed_at = `${dDate} ${dTime}`;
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
      confirmBtn.textContent = "保存并同步中…";
      try {
        const res = await request(`/api/tasks/${task.id}`, {
          method: "PATCH",
          body: JSON.stringify(payload),
        });
        closeModal();
        const actionMsg = isBackfill
          ? "日程进展已保存"
          : targetStatus === "done"
          ? "已标记完成并记录进展"
          : targetStatus === "deferred_done"
          ? "已标记延期完成并记录进展"
          : targetStatus === "interrupted"
          ? "已标记被打断并记录进展"
          : "日程已延期并记录进展";
        if (res.notion_warning) {
          toast(`${actionMsg}，但 Notion 同步失败：${res.notion_warning}`, "error");
        } else {
          toast(`${actionMsg}${res.notion_synced ? "并同步 Notion" : ""}`, "success");
        }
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
    undefer: `<svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M6.2 4.2 3 7.2l3.2 3"/><path d="M3.4 7.2H10a3 3 0 0 1 0 6H7.8"/></svg>`,
    edit: `<svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M11.4 2.6a1.4 1.4 0 0 1 2 2L5.6 12.4l-2.8.8.8-2.8 7.8-7.8Z"/></svg>`,
    lockClosed: `<svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="3.2" y="7.2" width="9.6" height="6.4" rx="1.5"/><path d="M5.4 7.2V5.3a2.6 2.6 0 1 1 5.2 0v1.9"/></svg>`,
    lockOpen: `<svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="3.2" y="7.2" width="9.6" height="6.4" rx="1.5"/><path d="M5.4 7.2V5.2a2.6 2.6 0 0 1 4.9-1.2"/></svg>`,
    defer: `<svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M3 8h9.2"/><path d="M8.8 4.4 12.6 8l-3.8 3.6"/></svg>`,
    del: `<svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M2.8 4.2h10.4M6.2 4.2V2.8h3.6v1.4M4.5 4.2l.6 8.8a1 1 0 0 0 1 .9h3.8a1 1 0 0 0 1-.9l.6-8.8"/></svg>`,
  };

  function renderScheduleTimelineHtml(tasks) {
    const toMins = (hhmm) => {
      if (!hhmm || !hhmm.includes(":")) return null;
      const [h, m] = hhmm.split(":").map(Number);
      return Number.isNaN(h) || Number.isNaN(m) ? null : h * 60 + m;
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

    const nowFloatingHtml = isToday
      ? `
      <div class="tl-now-floating" id="tl-now-floating" aria-label="当前时间指示线">
        <div class="tl-now-axis-dot">${FOUR_POINT_STAR_SVG(14)}</div>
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
          <div class="tl-allday-list">${untimed.map(renderTaskRow).join("")}</div>
        </div>`;
    }

    if (!timed.length) {
      return html + (isToday ? `<div class="tl-track has-now-rail" data-is-today="1" style="min-height:36px">${nowFloatingHtml}</div>` : "");
    }

    const itemsHtml = [];

    timed.forEach((t, idx) => {
      const sMin = toMins(t.start_time) ?? 0;
      const dur = Math.max(5, Number(t.duration_minutes || 45));
      const eMin = toMins(t.end_time) ?? sMin + dur;

      // Insert free-gap / lunch divider between consecutive tasks when gap >= 30m
      if (idx > 0) {
        const prev = timed[idx - 1];
        const prevS = toMins(prev.start_time) ?? 0;
        const prevE = toMins(prev.end_time) ?? prevS + Math.max(5, Number(prev.duration_minutes || 45));
        const gap = sMin - prevE;
        if (gap >= 30) {
          const isLunch = prevE <= lunchEndM && sMin >= lunchStartM && Math.min(sMin, lunchEndM) - Math.max(prevE, lunchStartM) >= 30;
          const prevEndStr = prev.end_time || window.NotionPickers.addMinutesHM(prev.start_time, Math.max(5, Number(prev.duration_minutes || 45)));
          const durText = gap >= 60 ? `${(gap / 60).toFixed(gap % 60 === 0 ? 0 : 1)}h` : `${gap}m`;
          const suggestDur = Math.min(60, gap);
          const suggestEnd = window.NotionPickers.addMinutesHM(prevEndStr, suggestDur);
          itemsHtml.push(`
            <div class="tl-gap-row" data-start-min="${prevE}" data-end-min="${sMin}">
              <div class="tl-time-col tl-gap-time">${escapeHtml(prevEndStr)}–${escapeHtml(t.start_time)}</div>
              <div class="tl-axis-col"><span class="tl-gap-dot">${FOUR_POINT_STAR_SVG(10)}</span></div>
              <div class="tl-gap-card">
                <span>${isLunch ? "午休 / 空闲时段" : "空闲时段"} · ${durText}</span>
                <button type="button" class="tl-gap-btn" data-start="${escapeHtml(prevEndStr)}" data-end="${escapeHtml(suggestEnd)}" data-dur="${suggestDur}">+ 在此安排</button>
              </div>
            </div>
          `);
        }
      }

      const durLabel = dur >= 60 ? `${(dur / 60).toFixed(dur % 60 === 0 ? 0 : 1)}h` : `${dur}m`;
      const isActiveNow = isToday && nowMins >= sMin && nowMins <= eMin && t.status !== "done" && t.status !== "deferred_done";
      itemsHtml.push(`
        <div class="tl-item ${isActiveNow ? "is-now-slot" : ""} status-${t.status}" data-start-min="${sMin}" data-end-min="${eMin}">
          <div class="tl-time-col">
            <span class="tl-start">${escapeHtml(t.start_time)}</span>
            <span class="tl-end">${escapeHtml(t.end_time || "")}</span>
            <span class="tl-dur">${durLabel}</span>
          </div>
          <div class="tl-axis-col">
            <span class="tl-node status-${t.status} ${isActiveNow ? "is-pulsing" : ""}">${FOUR_POINT_STAR_SVG(16)}</span>
          </div>
          <div class="tl-card-col">
            ${renderTaskRow(t)}
          </div>
        </div>
      `);
    });

    html += `<div class="tl-track ${isToday ? "has-now-rail" : ""}" data-is-today="${isToday ? "1" : "0"}">${itemsHtml.join("")}${nowFloatingHtml}</div>`;
    return html;
  }

  function renderTaskRow(t) {
    const isDdl = t.plan_level === "year" || t.plan_level === "month";
    const timeLabel = isDdl
      ? `截止 ${t.scheduled_date ? t.scheduled_date.slice(5) : "待定"}`
      : t.start_time
      ? `${t.start_time}${t.end_time ? "–" + t.end_time : ""}`
      : `全天 · ${t.duration_minutes}m`;
    const ddlTag =
      t.plan_level === "year"
        ? `<span class="badge badge-draft">年度 DDL</span>`
        : t.plan_level === "month"
        ? `<span class="badge badge-draft">月度 DDL</span>`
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
    const progressActionBtn = needsProgress
      ? `<button type="button" class="task-icon-btn ${!hasProgress ? "is-highlight" : ""} btn-progress-note-action" title="${hasProgress ? "编辑日程进展" : "补录日程进展"}" aria-label="${hasProgress ? "编辑日程进展" : "补录日程进展"}">${TASK_ICONS.progress}</button>`
      : "";
    const statusOpts = ["todo", "in_progress", "interrupted", "deferred", "deferred_done", "done"]
      .map((s) => `<option value="${s}" ${t.status === s ? "selected" : ""}>${TASK_STATUS_CN[s]}</option>`)
      .join("");
    const rowStateCls =
      t.status === "done" || t.status === "deferred_done"
        ? "done"
        : t.status === "in_progress"
        ? "is-in-progress"
        : t.status === "interrupted"
        ? "is-interrupted"
        : "";
    return `
      <div class="task-item ${rowStateCls}" data-task-id="${t.id}">
        <select class="task-status-select status-${t.status}" title="切换日程状态（完成 / 延期完成 / 被打断 / 延期时需记录进展）" aria-label="日程状态">${statusOpts}</select>
        <button type="button" class="task-time task-time-btn btn-edit-task-time" title="点击手动修改时间与提醒并同步 Notion">
          <span>${escapeHtml(timeLabel)}</span>
          <span class="time-edit-hint">✎</span>
        </button>
        <div class="task-body btn-edit-task-body" title="点击编辑日程标题、状态、优先级、描述、时间与提醒">
          <div class="task-head-line">
            <span class="task-title">${escapeHtml(t.title)}</span>
            <div class="task-props">
              <span class="badge badge-${t.priority}">${t.priority}</span>
              ${backfillChip}
              ${ddlTag}
              ${remindTag}
              ${lockTag}
              ${statusTag}
              ${notionTag}
            </div>
          </div>
          ${descBlock}
          ${progressNoteBlock}
        </div>
        <div class="task-actions">
          ${progressActionBtn}
          ${t.status === "deferred" ? `<button type="button" class="task-icon-btn btn-undefer-task" title="取消顺延，恢复为待办日程" aria-label="取消顺延">${TASK_ICONS.undefer}</button>` : ""}
          <button type="button" class="task-icon-btn btn-edit-task" title="编辑日程并同步 Notion" aria-label="编辑日程">${TASK_ICONS.edit}</button>
          <button type="button" class="task-icon-btn ${t.is_locked ? "is-active" : ""} btn-lock-task" title="${t.is_locked ? "解锁时段" : "锁定时段（重排不移动）"}" aria-label="${t.is_locked ? "解锁时段" : "锁定时段"}">${t.is_locked ? TASK_ICONS.lockClosed : TASK_ICONS.lockOpen}</button>
          <button type="button" class="task-icon-btn btn-defer-task" title="顺延并记录进展" aria-label="顺延">${TASK_ICONS.defer}</button>
          <button type="button" class="task-icon-btn danger btn-del-task" title="删除任务" aria-label="删除任务">${TASK_ICONS.del}</button>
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

      const backfillBtn = row.querySelector(".btn-backfill-progress");
      if (backfillBtn) {
        backfillBtn.onclick = (e) => {
          e.stopPropagation();
          openProgressNoteModal(task, task.status, { isBackfill: true });
        };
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
        const ok = await showConfirmDialog({
          title: "确认废弃该日程任务？",
          message: `任务「${task.title}」将被移入废弃箱。`,
          detail: "废弃数据默认保留 14 天，期间可前往「系统设置 → 废弃箱」随时一键还原，超期后系统将自动清理。",
          confirmText: "确认废弃",
          danger: true,
        });
        if (!ok) return;
        try {
          const res = await request(`/api/tasks/${id}`, { method: "DELETE" });
          const days = (res && res.retention_days) || 14;
          toast(`任务已废弃（可在「设置 → 废弃箱」还原，${days} 天后自动清理）`, "success");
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

    openModal(`
      <div class="card-header">
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
          <h2 class="card-title">编辑日程（标题 / 优先级 / 描述 / 时间）</h2>
          ${task.notion_page_id ? `<span class="badge badge-done">已关联 Notion</span>` : `<span class="badge badge-draft">待同步 Notion</span>`}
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
          <select id="et-status" class="select">
            ${["todo", "in_progress", "interrupted", "deferred", "deferred_done", "done"]
              .map((s) => `<option value="${s}" ${task.status === s ? "selected" : ""}>${TASK_STATUS_CN[s]}</option>`)
              .join("")}
          </select>
        </div>
        <div class="form-group" style="flex:1;min-width:130px">
          <label class="field-label">优先级</label>
          <select id="et-prio" class="select">
            <option value="P0" ${task.priority === "P0" ? "selected" : ""}>P0（最高优，重排保护）</option>
            <option value="P1" ${task.priority === "P1" ? "selected" : ""}>P1（常规重要）</option>
            <option value="P2" ${task.priority === "P2" ? "selected" : ""}>P2（可顺延）</option>
          </select>
        </div>
      </div>

      <div class="form-group">
        <label class="field-label">日程描述（同步为 Notion 页面 Description 文本属性，可在 Notion Calendar 直接展示）</label>
        <textarea id="et-desc" class="textarea" rows="2" placeholder="填写执行要点、会议议程或交付标准…">${escapeHtml(task.description || "")}</textarea>
      </div>

      <div class="form-group">
        <label class="field-label" id="et-progress-label">进展记录（完成 / 被打断 / 延期时必填，将作为复盘输入与 OKR 进度评估依据）<span id="et-progress-req" style="color:var(--accent-red, #e11d48);${PROGRESS_REQUIRED_STATUSES.has(task.status) ? "" : "display:none"}"> *</span></label>
        <textarea id="et-progress-note" class="textarea" rows="2" placeholder="记录实际产出、阶段进度、中断或延期情况…">${escapeHtml(task.progress_note || "")}</textarea>
      </div>

      <div id="et-completed-at-block" style="${task.status === "deferred_done" ? "" : "display:none"}">
        <div class="form-row form-row-fields">
          <div class="form-group">
            <label class="field-label">延期完成 · 实际完成日期</label>
            <div id="et-done-date-slot"></div>
          </div>
          <div class="form-group">
            <label class="field-label">实际完成时刻</label>
            <div id="et-done-time-slot"></div>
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
          <select id="et-allday" class="select">
            <option value="timed" ${hasSpecificTime ? "selected" : ""}>指定起止时段（同步 Notion Calendar 时间块）</option>
            <option value="allday" ${!hasSpecificTime ? "selected" : ""}>全天待办（不占具体时间块）</option>
          </select>
        </div>
      </div>

      <div id="et-time-block" style="${hasSpecificTime ? "" : "display:none"}">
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
            .map((m) => `<button type="button" class="chip-btn et-dur-chip ${initDur === m ? "active" : ""}" data-dur="${m}">${m >= 60 ? (m % 60 === 0 ? `${m / 60}h` : `${m / 60}h`) : `${m}m`}</button>`)
            .join("")}
        </div>
      </div>

      <div class="form-group">
        <label class="field-label">关联目标</label>
        <select id="et-goal" class="select">${goalOptions}</select>
      </div>

      <div id="et-reminder-slot"></div>

      <label style="display:flex;align-items:center;gap:8px;font-size:13px;color:var(--text-muted);margin-bottom:8px;cursor:pointer">
        <input type="checkbox" id="et-locked" ${task.is_locked ? "checked" : ""} /> 锁定该时间块（AI 动态重排时不移动）
      </label>
      <label style="display:flex;align-items:center;gap:8px;font-size:13px;color:var(--text-strong);margin-bottom:16px;cursor:pointer">
        <input type="checkbox" id="et-sync-notion" checked /> 保存后立即同步至 Notion
      </label>

      <div class="form-row" style="justify-content:flex-end">
        <button class="btn btn-primary" id="et-save">保存并同步 Notion</button>
      </div>
    `, { closeOnBackdrop: false });

    const durInput = document.getElementById("et-dur");
    const modeSel = document.getElementById("et-allday");
    const timeBlock = document.getElementById("et-time-block");
    const syncNotionChk = document.getElementById("et-sync-notion");
    const saveBtn = document.getElementById("et-save");

    const syncDurChips = (mins) => {
      document.querySelectorAll(".et-dur-chip").forEach((c) => {
        c.classList.toggle("active", Number(c.dataset.dur) === Number(mins));
      });
    };

    let remWidget = null;
    window.NotionPickers.mountDatePicker("et-date-slot", {
      id: "et-date",
      value: task.scheduled_date || state.selectedDate,
      onChange: () => remWidget && remWidget.refreshPreview(),
    });

    let endPicker = null;
    const startPicker = window.NotionPickers.mountTimePicker("et-start-slot", {
      id: "et-start",
      value: initStart,
      quickTimes: ["09:00", "09:30", "10:30", "14:00", "16:00", "20:00"],
      onChange: (newStart) => {
        const mins = Math.max(5, Number(durInput.value || 60));
        if (endPicker) endPicker.setValue(window.NotionPickers.addMinutesHM(newStart, mins), true);
        if (remWidget) remWidget.refreshPreview();
      },
    });
    endPicker = window.NotionPickers.mountTimePicker("et-end-slot", {
      id: "et-end",
      value: initEnd,
      quickTimes: ["10:00", "11:00", "12:00", "15:00", "17:30", "21:30"],
      onChange: (newEnd) => {
        const diff = window.NotionPickers.diffMinutesHM(startPicker.getValue(), newEnd);
        if (diff > 0) {
          durInput.value = String(diff);
          syncDurChips(diff);
        }
      },
    });

    remWidget = mountReminderWidget("et-reminder-slot", {
      prefix: "etrem",
      initialRemindBefore: task.remind_before_minutes,
      initialRemindAt: task.remind_at || "",
      getDate: () => document.getElementById("et-date")?.value || "",
      getStartTime: () => (modeSel.value === "timed" ? startPicker.getValue() : ""),
    });

    modeSel.onchange = () => {
      timeBlock.style.display = modeSel.value === "timed" ? "" : "none";
      if (remWidget) remWidget.refreshPreview();
    };
    syncNotionChk.onchange = () => {
      saveBtn.textContent = syncNotionChk.checked ? "保存并同步 Notion" : "仅保存本地";
    };

    durInput.oninput = () => {
      const mins = Math.max(5, Number(durInput.value || 60));
      endPicker.setValue(window.NotionPickers.addMinutesHM(startPicker.getValue(), mins), true);
      syncDurChips(mins);
    };
    document.querySelectorAll(".et-dur-chip").forEach((chip) => {
      chip.onclick = () => {
        const mins = Number(chip.dataset.dur);
        durInput.value = String(mins);
        endPicker.setValue(window.NotionPickers.addMinutesHM(startPicker.getValue(), mins), true);
        syncDurChips(mins);
      };
    });

    const existingEtComp = (task.completed_at || "").trim().replace("T", " ");
    const etDoneDatePicker = window.NotionPickers.mountDatePicker("et-done-date-slot", {
      id: "et-done-date",
      value: existingEtComp.length >= 10 ? existingEtComp.slice(0, 10) : todayStr(0),
    });
    const etDoneTimePicker = window.NotionPickers.mountTimePicker("et-done-time-slot", {
      id: "et-done-time",
      value: existingEtComp.length >= 16 ? existingEtComp.slice(11, 16) : nowHHMM(),
    });

    const statusSelModal = document.getElementById("et-status");
    const progressReqEl = document.getElementById("et-progress-req");
    const compAtBlock = document.getElementById("et-completed-at-block");
    if (statusSelModal) {
      statusSelModal.onchange = () => {
        if (progressReqEl) progressReqEl.style.display = PROGRESS_REQUIRED_STATUSES.has(statusSelModal.value) ? "" : "none";
        if (compAtBlock) compAtBlock.style.display = statusSelModal.value === "deferred_done" ? "" : "none";
      };
    }

    document.getElementById("m-close").onclick = closeModal;
    saveBtn.onclick = async () => {
      const title = document.getElementById("et-title").value.trim();
      if (!title) return toast("请输入任务名称", "error");

      const nextStatus = document.getElementById("et-status").value;
      const progressNoteVal = (document.getElementById("et-progress-note")?.value || "").trim();
      if (PROGRESS_REQUIRED_STATUSES.has(nextStatus) && nextStatus !== task.status && !progressNoteVal) {
        toast(`将日程设为「${TASK_STATUS_CN[nextStatus] || nextStatus}」时必须填写进展记录`, "error");
        document.getElementById("et-progress-note")?.focus();
        return;
      }

      let completedAtVal = undefined;
      if (nextStatus === "deferred_done") {
        const dDate = (etDoneDatePicker ? etDoneDatePicker.getValue() : "").trim();
        const dTime = (etDoneTimePicker ? etDoneTimePicker.getValue() : "").trim();
        if (!dDate || !dTime) return toast("请选择延期完成的实际完成日期与时刻", "error");
        completedAtVal = `${dDate} ${dTime}`;
      }

      const isTimed = modeSel.value === "timed";
      const newDate = document.getElementById("et-date").value;
      const newStart = isTimed ? startPicker.getValue() : "";
      const newEnd = isTimed ? endPicker.getValue() : "";
      let newDur = Math.max(5, Number(durInput.value || initDur));

      if (isTimed) {
        const diff = window.NotionPickers.diffMinutesHM(newStart, newEnd);
        if (diff <= 0) {
          return toast("结束时间必须晚于开始时间，请重新选择时段", "error");
        }
        newDur = diff;
      }

      saveBtn.disabled = true;
      saveBtn.textContent = syncNotionChk.checked ? "保存并同步中…" : "保存中…";
      try {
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
          sync_notion: syncNotionChk.checked,
          ...remPayload,
        };
        if (completedAtVal !== undefined) patchBody.completed_at = completedAtVal;
        const res = await request(`/api/tasks/${task.id}`, {
          method: "PATCH",
          body: JSON.stringify(patchBody),
        });
        closeModal();
        const movedNote = newDate !== state.selectedDate ? `（已移至 ${newDate}）` : "";
        if (res.notion_warning) {
          toast(`日程时间已保存${movedNote}，但 Notion 同步失败：${res.notion_warning}`, "error");
        } else if (res.notion_synced) {
          toast(`日程时间已更新${movedNote}，并同步至 Notion`, "success");
        } else {
          toast(`日程时间已更新${movedNote}${syncNotionChk.checked ? "（尚未开启 Notion 同步）" : ""}`, "success");
        }
        renderTodayView();
      } catch (err) {
        toast(err.message, "error");
      } finally {
        saveBtn.disabled = false;
        saveBtn.textContent = syncNotionChk.checked ? "保存并同步 Notion" : "仅保存本地";
      }
    };
  }

  function openCreateTaskModal(preset = null) {
    const pStart = (preset && preset.start_time) || "09:30";
    const pDur = Math.max(5, Number((preset && preset.duration_minutes) || 60));
    const pEnd = (preset && preset.end_time) || window.NotionPickers.addMinutesHM(pStart, pDur);
    const goalOptions = [`<option value="">不关联目标</option>`]
      .concat(state.goals.map((g) => `<option value="${g.id}">[${LEVEL_CN[g.level]}] ${escapeHtml(g.title)}</option>`))
      .join("");
    openModal(`
      <div class="card-header"><h2 class="card-title">新建日程任务</h2>${CLOSE_ICON_BTN}</div>
      <div class="form-group"><label class="field-label">任务标题</label><input id="t-title" class="input" placeholder="例如：完成季度核心方案评审" /></div>
      <div class="form-row">
        <div class="form-group"><label class="field-label">优先级</label>
          <select id="t-prio" class="select"><option value="P0">P0（最高优，重排优先保护）</option><option value="P1" selected>P1（常规重要）</option><option value="P2">P2（可顺延）</option></select>
        </div>
        <div class="form-group"><label class="field-label">日期</label><div id="t-date-slot"></div></div>
      </div>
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
        <span style="font-size:11.5px;color:var(--text-faint);margin-left:auto">同步 Notion Calendar</span>
      </div>
      <div class="form-group"><label class="field-label">关联目标</label><select id="t-goal" class="select">${goalOptions}</select></div>
      <div class="form-group"><label class="field-label">日程描述（同步为 Notion Description 文本属性）</label><textarea id="t-desc" class="textarea" placeholder="可选：填写执行要点、会议议程或交付标准"></textarea></div>
      <div id="t-reminder-slot"></div>
      <label style="display:flex;align-items:center;gap:8px;font-size:13px;color:var(--text-muted);margin-bottom:16px">
        <input type="checkbox" id="t-locked" /> 锁定该时间块（动态重排时不可移动，适合固定会议）
      </label>
      <div class="form-row" style="justify-content:flex-end">
        <button class="btn btn-primary" id="t-save">保存任务</button>
      </div>
    `, { closeOnBackdrop: false });

    const durInput = document.getElementById("t-dur");
    const syncDurChips = (mins) => {
      document.querySelectorAll(".dur-chip").forEach((c) => {
        c.classList.toggle("active", Number(c.dataset.dur) === Number(mins));
      });
    };

    let createRemWidget = null;
    window.NotionPickers.mountDatePicker("t-date-slot", {
      id: "t-date",
      value: state.selectedDate,
      onChange: () => createRemWidget && createRemWidget.refreshPreview(),
    });
    let endPicker = null;
    const startPicker = window.NotionPickers.mountTimePicker("t-start-slot", {
      id: "t-start",
      value: pStart,
      quickTimes: ["09:00", "09:30", "10:30", "14:00", "16:00", "20:00"],
      onChange: (newStart) => {
        const mins = Math.max(5, Number(durInput.value || 60));
        if (endPicker) endPicker.setValue(window.NotionPickers.addMinutesHM(newStart, mins), true);
        if (createRemWidget) createRemWidget.refreshPreview();
      },
    });
    endPicker = window.NotionPickers.mountTimePicker("t-end-slot", {
      id: "t-end",
      value: pEnd,
      quickTimes: ["10:00", "11:00", "12:00", "15:00", "17:30", "21:30"],
      onChange: (newEnd) => {
        const diff = window.NotionPickers.diffMinutesHM(startPicker.getValue(), newEnd);
        if (diff > 0) {
          durInput.value = String(diff);
          syncDurChips(diff);
        }
      },
    });

    createRemWidget = mountReminderWidget("t-reminder-slot", {
      prefix: "ctrem",
      initialRemindBefore: 15,
      initialRemindAt: "",
      getDate: () => document.getElementById("t-date")?.value || "",
      getStartTime: () => startPicker.getValue(),
    });

    durInput.oninput = () => {
      const mins = Math.max(5, Number(durInput.value || 60));
      endPicker.setValue(window.NotionPickers.addMinutesHM(startPicker.getValue(), mins), true);
      syncDurChips(mins);
    };
    document.querySelectorAll(".dur-chip").forEach((chip) => {
      chip.onclick = () => {
        const mins = Number(chip.dataset.dur);
        durInput.value = String(mins);
        endPicker.setValue(window.NotionPickers.addMinutesHM(startPicker.getValue(), mins), true);
        syncDurChips(mins);
      };
    });

    document.getElementById("m-close").onclick = closeModal;
    document.getElementById("t-save").onclick = async () => {
      const title = document.getElementById("t-title").value.trim();
      if (!title) return toast("请输入任务名称", "error");
      const startVal = document.getElementById("t-start").value;
      const endVal = document.getElementById("t-end").value;
      const diff = window.NotionPickers.diffMinutesHM(startVal, endVal);
      if (diff <= 0) return toast("结束时间必须晚于开始时间", "error");
      try {
        const remPayload = createRemWidget ? createRemWidget.getPayload() : {};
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
            is_locked: document.getElementById("t-locked").checked,
            goal_id: document.getElementById("t-goal").value || null,
            remind_before_minutes: remPayload.remind_before_minutes,
            remind_at: remPayload.remind_at || "",
          }),
        });
        closeModal();
        if (res.notion_warning) {
          toast(`任务已创建，但 Notion 同步失败：${res.notion_warning}`, "error");
        } else {
          toast(res.notion_synced ? "任务已创建并同步至 Notion" : "任务已创建", "success");
        }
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
          new_start_time: document.getElementById("resched-start").value,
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

  function showRescheduleProposalModal(proposal, job = null) {
    const parseMin = (hhmm) => {
      if (!hhmm || !hhmm.includes(":")) return null;
      const [h, m] = hhmm.split(":").map(Number);
      if (Number.isNaN(h) || Number.isNaN(m)) return null;
      return h * 60 + m;
    };
    const fmtMin = (total) => {
      const clamped = Math.max(0, Math.min(23 * 60 + 55, Math.round(total)));
      return `${String(Math.floor(clamped / 60)).padStart(2, "0")}:${String(clamped % 60).padStart(2, "0")}`;
    };

    const editableSchedule = [
      ...(proposal.after_tasks || []).map((t) => ({ ...t, _kind: "after" })),
      ...(proposal.new_tasks || []).filter((t) => Boolean(t.start_time)).map((t) => ({ ...t, _kind: "new" })),
    ].sort((a, b) => (parseMin(a.start_time) ?? 9999) - (parseMin(b.start_time) ?? 9999));

    const editableUntimedNew = (proposal.new_tasks || [])
      .filter((t) => !t.start_time)
      .map((t) => ({ ...t, _kind: "new" }));
    const editableDeferred = (proposal.deferred_tasks || []).map((t) => ({ ...t }));
    const editableDeleted = [];
    let pendingDeleteTarget = null;

    const isItemAnchored = (item) => {
      const st = item.new_status || item.status || "todo";
      return Boolean(item.is_locked) || Boolean(item._userEdited) || st === "done" || st === "deferred_done";
    };

    const placeTaskWithoutDisturbingExisting = (targetItem) => {
      const lunchS = parseMin((state.appSettings && state.appSettings.lunch_start) || "12:00") ?? 720;
      const lunchE = parseMin((state.appSettings && state.appSettings.lunch_end) || "13:30") ?? 810;
      const occupied = [[lunchS, lunchE]];
      editableSchedule.forEach((item) => {
        if (item === targetItem) return;
        const s = parseMin(item.start_time);
        const e = parseMin(item.end_time);
        if (s !== null && e !== null && e > s) occupied.push([s, e]);
      });
      occupied.sort((a, b) => a[0] - b[0]);

      const dur = Math.max(15, Number(targetItem.duration_minutes || 45));
      const overlaps = (startM, endM) => occupied.some(([bs, be]) => startM < be && endM > bs);

      // Keep target's existing slot if valid and non-overlapping; otherwise find earliest open gap >= window_start
      const origS = parseMin(targetItem.start_time);
      let cursor = origS !== null && !overlaps(origS, origS + dur) ? origS : (parseMin(proposal.window_start) ?? 570);
      let guard = 0;
      while (overlaps(cursor, cursor + dur) && guard < 80) {
        guard += 1;
        for (const [bs, be] of occupied) {
          if (cursor < be && cursor + dur > bs) {
            cursor = be;
            break;
          }
        }
      }
      targetItem.start_time = fmtMin(cursor);
      targetItem.end_time = fmtMin(cursor + dur);
      targetItem.duration_minutes = dur;
      editableSchedule.sort((a, b) => (parseMin(a.start_time) ?? 9999) - (parseMin(b.start_time) ?? 9999));
    };

    const reflowScheduleTimes = (movedItem = null) => {
      const lunchS = parseMin((state.appSettings && state.appSettings.lunch_start) || "12:00") ?? 720;
      const lunchE = parseMin((state.appSettings && state.appSettings.lunch_end) || "13:30") ?? 810;
      const fixedBlocks = [[lunchS, lunchE]];

      editableSchedule.forEach((item) => {
        if (item !== movedItem && isItemAnchored(item)) {
          const s = parseMin(item.start_time);
          const e = parseMin(item.end_time);
          if (s !== null && e !== null && e > s) fixedBlocks.push([s, e]);
        }
      });
      fixedBlocks.sort((a, b) => a[0] - b[0]);

      const winMin = parseMin(proposal.window_start) ?? 570;
      const movableStarts = editableSchedule
        .filter((item) => item === movedItem || !isItemAnchored(item))
        .map((item) => parseMin(item.start_time))
        .filter((v) => v !== null);
      let cursor = movableStarts.length ? Math.min(winMin, Math.min(...movableStarts)) : winMin;

      editableSchedule.forEach((item) => {
        if (item !== movedItem && isItemAnchored(item)) return;
        const dur = Math.max(10, Number(item.duration_minutes || 45));
        let placed = false;
        let guard = 0;
        while (!placed && guard < 40) {
          guard += 1;
          placed = true;
          for (const [bs, be] of fixedBlocks) {
            if (cursor < be && cursor + dur > bs) {
              cursor = be;
              placed = false;
              break;
            }
          }
        }
        item.start_time = fmtMin(cursor);
        item.end_time = fmtMin(cursor + dur);
        item.duration_minutes = dur;
        cursor += dur;
      });
    };

    const warningsHtml = (proposal.warnings || []).length
      ? `<div class="diff-box">${proposal.warnings.map((w) => "• " + escapeHtml(w)).join("\n")}</div>`
      : "";

    const jobMetaHtml = job
      ? `<div style="font-size:12px;color:var(--text-muted);margin-bottom:10px">
          触发时间：<strong>${escapeHtml(formatLocalHHMM(job.created_at))}</strong> · 场景：${escapeHtml(job.situation)}
          ${job.status === "applied" ? ` <span class="badge badge-done" style="margin-left:6px">已采纳</span>` : ""}
        </div>`
      : "";

    const isCreateMode = proposal.mode === "create";
    openModal(`
      <div class="card-header">
        <h2 class="card-title">${isCreateMode ? "今日日程生成预览" : "智能排程方案预览"}（${escapeHtml(proposal.window_start)}–${escapeHtml(proposal.window_end)}）</h2>
        ${CLOSE_ICON_BTN}
      </div>
      ${jobMetaHtml}
      <div class="notion-callout blue" style="margin-bottom:14px">
        <div class="callout-content">
          <div style="font-size:12px;color:var(--text-muted);margin-bottom:3px">AI 策略 · ${escapeHtml(proposal.model_used)}</div>
          <div style="font-size:13.5px">${escapeHtml(proposal.rationale)}</div>
        </div>
      </div>
      ${warningsHtml}
      <div id="resched-modal-lists"></div>
      <div class="form-row" style="justify-content:flex-end;margin-top:18px">
        <button class="btn" id="m-cancel">暂不采纳</button>
        <button class="btn btn-primary" id="m-apply-resched">${job && job.status === "applied" ? "再次应用此方案并同步 Notion" : isCreateMode ? "采纳并写入今日日程" : "采纳此方案并同步 Notion"}</button>
      </div>
    `, { wide: true, closeOnBackdrop: false });

    let dragFromIdx = null;

    const renderReschedLists = () => {
      const host = document.getElementById("resched-modal-lists");
      if (!host) return;

      const schedRows =
        editableSchedule
          .map((t, idx) => {
            const curSt = t.new_status || t.status || "todo";
            const oldSt = t.old_status || "";
            const isNew = t._kind === "new";
            const kindBadge = isNew
              ? t.kind === "urgent"
                ? `<span class="badge badge-P0">紧急插入</span>`
                : t.kind === "planned"
                ? `<span class="badge badge-draft">智能新建</span>`
                : `<span class="badge badge-interrupted">拆分续做</span>`
              : "";
            const stBadge =
              oldSt && oldSt !== curSt
                ? `<span class="badge badge-${curSt}">${TASK_STATUS_CN[oldSt] || oldSt} → ${TASK_STATUS_CN[curSt] || curSt}</span>`
                : curSt !== "todo"
                ? `<span class="badge badge-${curSt}">${TASK_STATUS_CN[curSt] || curSt}</span>`
                : "";
            const showProgressInput = !isNew && (curSt === "done" || curSt === "interrupted");
            return `
            <div class="comment-item resched-edit-row resched-draggable" draggable="true" data-sched-idx="${idx}">
              <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;flex:1;min-width:180px">
                <span class="drag-handle" title="按住上下拖拽排序，自动顺延重算时间">⋮⋮</span>
                <span class="resched-move-btns">
                  <button type="button" class="mini-move-btn rs-move-up" data-idx="${idx}" ${idx === 0 ? "disabled" : ""} title="上移并重算时间">↑</button>
                  <button type="button" class="mini-move-btn rs-move-down" data-idx="${idx}" ${idx === editableSchedule.length - 1 ? "disabled" : ""} title="下移并重算时间">↓</button>
                </span>
                ${kindBadge}
                <span class="badge badge-${t.priority || "P1"}">${t.priority || "P1"}</span>
                ${stBadge}
                <strong>${escapeHtml(t.title)}</strong>
                ${t.is_locked ? `<span class="badge badge-P2">已锁定</span>` : ""}
                ${t.note ? `<span style="font-size:12px;color:var(--text-muted)">· ${escapeHtml(t.note)}</span>` : ""}
              </div>
              <div class="resched-time-controls">
                <div class="resched-time-slot" id="rs-start-${idx}"></div>
                <span style="color:var(--text-faint);font-size:12px">–</span>
                <div class="resched-time-slot" id="rs-end-${idx}"></div>
                <button type="button" class="task-icon-btn danger btn-rs-delete" data-del-src="sched" data-del-idx="${idx}" title="从重排方案中删除该日程（需填写原因）" aria-label="删除日程">${TASK_ICONS.del}</button>
              </div>
              <div class="resched-progress-wrap">
                <input type="text" class="resched-progress-input rs-sched-desc" data-idx="${idx}" value="${escapeHtml(t.description || "")}" placeholder="日程描述 / 执行要点（采纳后同步更新至日程）" />
              </div>
              ${
                showProgressInput
                  ? `<div class="resched-progress-wrap">
                      <input type="text" class="resched-progress-input rs-sched-progress" data-idx="${idx}" value="${escapeHtml(t.progress_note || "")}" placeholder="填写「${TASK_STATUS_CN[curSt]}」进展记录（用于复盘与 OKR 评估，也可采纳后补录）" />
                    </div>`
                  : ""
              }
            </div>`;
          })
          .join("") || `<p class="empty-state">无保留任务</p>`;

      const untimedRows = editableUntimedNew
        .map(
          (t, idx) => `
          <div class="comment-item resched-edit-row">
            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;flex:1;min-width:180px">
              <span class="badge badge-interrupted">拆分续做</span>
              <span class="badge badge-${t.priority || "P0"}">${t.priority || "P0"}</span>
              <strong>${escapeHtml(t.title)}</strong>
              ${t.note ? `<span style="font-size:12px;color:var(--text-muted)">· ${escapeHtml(t.note)}</span>` : ""}
            </div>
            <div style="display:flex;align-items:center;gap:6px">
              <span class="badge badge-deferred">${escapeHtml(t.scheduled_date || "待排期")}</span>
              <button type="button" class="task-icon-btn danger btn-rs-delete" data-del-src="untimed" data-del-idx="${idx}" title="删除该项（需填写原因）" aria-label="删除日程">${TASK_ICONS.del}</button>
            </div>
          </div>`
        )
        .join("");

      const deferRows = editableDeferred
        .map(
          (t, idx) => `
          <div class="comment-item resched-edit-row">
            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;flex:1">
              <span class="badge badge-deferred">顺延至 ${escapeHtml(t.defer_to_date || "次日")}</span>
              <span class="badge badge-${t.priority}">${t.priority}</span>
              <strong>${escapeHtml(t.title)}</strong>
              <span style="color:var(--text-muted)">(${escapeHtml(t.defer_reason || "")})</span>
            </div>
            <div style="display:flex;align-items:center;gap:6px">
              <button type="button" class="btn btn-sm btn-undefer-proposal" data-defer-idx="${idx}" title="取消顺延，重新排回当日日程">↩ 取消顺延</button>
              <button type="button" class="task-icon-btn danger btn-rs-delete" data-del-src="defer" data-del-idx="${idx}" title="删除该日程（需填写原因）" aria-label="删除日程">${TASK_ICONS.del}</button>
            </div>
            <div class="resched-progress-wrap">
              <input type="text" class="resched-progress-input rs-defer-progress" data-idx="${idx}" value="${escapeHtml(t.progress_note || "")}" placeholder="填写延期前进展（可选，也可采纳后补录）" />
            </div>
          </div>`
        )
        .join("");

      const deletePromptHtml = pendingDeleteTarget
        ? `
          <div class="resched-del-panel">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:8px">
              <strong style="font-size:13px;color:var(--danger)">删除日程「${escapeHtml(pendingDeleteTarget.title)}」· 请填写删除原因</strong>
              <button type="button" class="btn btn-ghost btn-sm" id="rs-del-cancel">取消</button>
            </div>
            <div class="quick-chips" style="margin-bottom:8px">
              ${["已取消 / 不再需要", "已合并至其他日程", "重复排期", "优先级降级放弃"]
                .map((r) => `<button type="button" class="chip-btn rs-del-reason-chip" data-reason="${escapeHtml(r)}">${escapeHtml(r)}</button>`)
                .join("")}
            </div>
            <div class="form-row">
              <input type="text" id="rs-del-reason-input" class="input" style="flex:1;min-width:200px" placeholder="必填：输入删除该日程的具体原因（将记录于重排数据集与复盘）" />
              <button type="button" class="btn btn-danger btn-sm" id="rs-del-confirm">确认删除</button>
            </div>
          </div>`
        : "";

      const deletedRows = editableDeleted
        .map(
          (entry, idx) => `
          <div class="comment-item resched-edit-row" style="opacity:0.85;border-color:var(--pill-red-border)">
            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;flex:1">
              <span class="badge badge-P0">待删除</span>
              <strong style="text-decoration:line-through;color:var(--text-muted)">${escapeHtml(entry.item.title)}</strong>
              <span style="font-size:12px;color:var(--danger)">原因：${escapeHtml(entry.delete_reason)}</span>
            </div>
            <button type="button" class="btn btn-sm btn-rs-undo-del" data-undo-idx="${idx}">↩ 撤销删除</button>
          </div>`
        )
        .join("");

      host.innerHTML = `
        ${deletePromptHtml}
        <div class="field-label" style="margin-top:12px">调整后日程（支持按住 ⋮⋮ 上下拖拽或点击 ↑↓ 排序并自动重算时间，也可微调起止时刻或删除）</div>
        <div id="rs-sortable-list">${schedRows}</div>
        ${untimedRows ? `<div class="field-label" style="margin-top:12px">次日拆分续做 (${editableUntimedNew.length})</div>${untimedRows}` : ""}
        ${deferRows ? `<div class="field-label" style="margin-top:14px">建议顺延任务 (${editableDeferred.length} · 支持「取消顺延」或删除)</div>${deferRows}` : ""}
        ${deletedRows ? `<div class="field-label" style="margin-top:14px;color:var(--danger)">已标记删除的日程 (${editableDeleted.length} · 采纳后生效)</div>${deletedRows}` : ""}
      `;

      // Mount time pickers
      editableSchedule.forEach((t, idx) => {
        const startSlot = document.getElementById(`rs-start-${idx}`);
        const endSlot = document.getElementById(`rs-end-${idx}`);
        if (!startSlot || !endSlot) return;
        const dur = Math.max(5, Number(t.duration_minutes || 45));
        const initS = t.start_time || "09:30";
        const initE = t.end_time || window.NotionPickers.addMinutesHM(initS, dur);
        t.start_time = initS;
        t.end_time = initE;
        let ep = null;
        const sp = window.NotionPickers.mountTimePicker(startSlot, {
          id: `rs-start-val-${idx}`,
          value: initS,
          compact: true,
          onChange: (newStart) => {
            const curDur = Math.max(5, Number(t.duration_minutes || dur));
            const nextEnd = window.NotionPickers.addMinutesHM(newStart, curDur);
            t.start_time = newStart;
            t.end_time = nextEnd;
            t._userEdited = true;
            if (ep) ep.setValue(nextEnd, true);
          },
        });
        ep = window.NotionPickers.mountTimePicker(endSlot, {
          id: `rs-end-val-${idx}`,
          value: initE,
          compact: true,
          onChange: (newEnd) => {
            t.end_time = newEnd;
            t._userEdited = true;
            const diff = window.NotionPickers.diffMinutesHM(sp.getValue(), newEnd);
            if (diff > 0) t.duration_minutes = diff;
          },
        });
      });

      const moveItem = (from, to) => {
        if (from === to || from < 0 || to < 0 || from >= editableSchedule.length || to >= editableSchedule.length) return;
        const [moved] = editableSchedule.splice(from, 1);
        editableSchedule.splice(to, 0, moved);
        reflowScheduleTimes(moved);
        renderReschedLists();
      };

      // Drag & Drop handlers
      host.querySelectorAll(".resched-draggable").forEach((el) => {
        const idx = Number(el.dataset.schedIdx);
        el.addEventListener("dragstart", (e) => {
          dragFromIdx = idx;
          el.classList.add("is-dragging");
          if (e.dataTransfer) {
            e.dataTransfer.effectAllowed = "move";
            e.dataTransfer.setData("text/plain", String(idx));
          }
        });
        el.addEventListener("dragend", () => {
          el.classList.remove("is-dragging");
          host.querySelectorAll(".resched-draggable.is-drag-over").forEach((n) => n.classList.remove("is-drag-over"));
          dragFromIdx = null;
        });
        el.addEventListener("dragover", (e) => {
          e.preventDefault();
          if (dragFromIdx !== null && dragFromIdx !== idx) {
            el.classList.add("is-drag-over");
          }
        });
        el.addEventListener("dragleave", () => {
          el.classList.remove("is-drag-over");
        });
        el.addEventListener("drop", (e) => {
          e.preventDefault();
          el.classList.remove("is-drag-over");
          if (dragFromIdx !== null && dragFromIdx !== idx) {
            moveItem(dragFromIdx, idx);
          }
        });
      });

      // Touch-friendly up/down reorder buttons
      host.querySelectorAll(".rs-move-up").forEach((b) => {
        b.onclick = (e) => {
          e.stopPropagation();
          const idx = Number(b.dataset.idx);
          moveItem(idx, idx - 1);
        };
      });
      host.querySelectorAll(".rs-move-down").forEach((b) => {
        b.onclick = (e) => {
          e.stopPropagation();
          const idx = Number(b.dataset.idx);
          moveItem(idx, idx + 1);
        };
      });

      // Cancel Deferral button inside proposal — preserve ALL existing tasks' manual times!
      host.querySelectorAll(".btn-undefer-proposal").forEach((b) => {
        b.onclick = () => {
          const idx = Number(b.dataset.deferIdx);
          const [restored] = editableDeferred.splice(idx, 1);
          if (!restored) return;
          restored._kind = "after";
          restored.status = "todo";
          restored.new_status = "todo";
          restored.defer_reason = "";
          restored.action = "";
          restored.scheduled_date = proposal.target_date || state.selectedDate || restored.scheduled_date;
          restored.duration_minutes = Math.max(15, Number(restored.duration_minutes || 45));
          restored.note = "已取消顺延";
          editableSchedule.push(restored);
          placeTaskWithoutDisturbingExisting(restored);
          renderReschedLists();
          toast(`已取消「${restored.title}」的顺延，排入 ${restored.start_time}–${restored.end_time}（已保留其余日程时间）`, "success");
        };
      });

      host.querySelectorAll(".rs-sched-desc").forEach((inp) => {
        inp.oninput = () => {
          const idx = Number(inp.dataset.idx);
          if (editableSchedule[idx]) editableSchedule[idx].description = inp.value;
        };
      });

      host.querySelectorAll(".rs-sched-progress").forEach((inp) => {
        inp.oninput = () => {
          const idx = Number(inp.dataset.idx);
          if (editableSchedule[idx]) editableSchedule[idx].progress_note = inp.value;
        };
      });
      host.querySelectorAll(".rs-defer-progress").forEach((inp) => {
        inp.oninput = () => {
          const idx = Number(inp.dataset.idx);
          if (editableDeferred[idx]) editableDeferred[idx].progress_note = inp.value;
        };
      });

      // Delete task from reschedule proposal (requires delete_reason)
      host.querySelectorAll(".btn-rs-delete").forEach((btn) => {
        btn.onclick = (e) => {
          e.stopPropagation();
          const src = btn.dataset.delSrc;
          const idx = Number(btn.dataset.delIdx);
          const arr = src === "sched" ? editableSchedule : src === "untimed" ? editableUntimedNew : editableDeferred;
          const target = arr[idx];
          if (!target) return;
          pendingDeleteTarget = { src, idx, title: target.title || "未命名日程" };
          renderReschedLists();
          const inp = document.getElementById("rs-del-reason-input");
          if (inp) setTimeout(() => inp.focus(), 20);
        };
      });

      if (pendingDeleteTarget) {
        const delInput = document.getElementById("rs-del-reason-input");
        host.querySelectorAll(".rs-del-reason-chip").forEach((chip) => {
          chip.onclick = () => {
            if (delInput) {
              delInput.value = chip.dataset.reason || "";
              delInput.focus();
            }
          };
        });
        const cancelDelBtn = document.getElementById("rs-del-cancel");
        if (cancelDelBtn) {
          cancelDelBtn.onclick = () => {
            pendingDeleteTarget = null;
            renderReschedLists();
          };
        }
        const confirmDelBtn = document.getElementById("rs-del-confirm");
        if (confirmDelBtn) {
          confirmDelBtn.onclick = () => {
            const reason = (delInput?.value || "").trim();
            if (!reason) {
              toast("请填写删除该日程的原因", "error");
              if (delInput) delInput.focus();
              return;
            }
            const { src, idx } = pendingDeleteTarget;
            const arr = src === "sched" ? editableSchedule : src === "untimed" ? editableUntimedNew : editableDeferred;
            const [removed] = arr.splice(idx, 1);
            pendingDeleteTarget = null;
            if (removed) {
              editableDeleted.push({ item: removed, source: src, delete_reason: reason });
              toast(`已标记删除「${removed.title}」（原因：${reason}）`, "success");
            }
            renderReschedLists();
          };
        }
      }

      host.querySelectorAll(".btn-rs-undo-del").forEach((btn) => {
        btn.onclick = () => {
          const idx = Number(btn.dataset.undoIdx);
          const [entry] = editableDeleted.splice(idx, 1);
          if (!entry) return;
          if (entry.source === "sched") {
            editableSchedule.push(entry.item);
            placeTaskWithoutDisturbingExisting(entry.item);
          } else if (entry.source === "untimed") {
            editableUntimedNew.push(entry.item);
          } else {
            editableDeferred.push(entry.item);
          }
          renderReschedLists();
        };
      });
    };

    renderReschedLists();

    document.getElementById("m-close").onclick = closeModal;
    document.getElementById("m-cancel").onclick = closeModal;
    document.getElementById("m-apply-resched").onclick = async () => {
      if (pendingDeleteTarget) {
        toast("请先完成或取消当前日程的删除原因填写", "error");
        return;
      }
      for (const t of editableSchedule) {
        if (t.start_time && t.end_time && window.NotionPickers.diffMinutesHM(t.start_time, t.end_time) <= 0) {
          return toast(`任务「${t.title}」的结束时间必须晚于开始时间`, "error");
        }
      }
      const stripMeta = (item) => {
        const copy = { ...item };
        delete copy._kind;
        delete copy._userEdited;
        return copy;
      };
      const finalAfter = editableSchedule.filter((t) => t._kind === "after").map(stripMeta);
      const finalNew = [
        ...editableSchedule.filter((t) => t._kind === "new").map(stripMeta),
        ...editableUntimedNew.map(stripMeta),
      ];
      const finalDeleted = editableDeleted.map((entry) => ({
        id: entry.item.id || "",
        title: entry.item.title || "",
        scheduled_date: entry.item.scheduled_date || proposal.target_date || state.selectedDate || "",
        delete_reason: entry.delete_reason,
      }));
      const applyBtn = document.getElementById("m-apply-resched");
      applyBtn.disabled = true;
      applyBtn.textContent = "应用中并同步 Notion…";
      try {
        const res = await request("/api/reschedule/apply", {
          method: "POST",
          body: JSON.stringify({
            after_tasks: finalAfter,
            deferred_tasks: editableDeferred,
            new_tasks: finalNew,
            deleted_tasks: finalDeleted,
            job_id: job ? job.id : null,
            target_date: proposal.target_date || state.selectedDate || "",
            situation: (job && job.situation) || proposal.situation || "",
            window_start: proposal.window_start || "",
            window_end: proposal.window_end || "",
            model_used: proposal.model_used || (job && job.model_used) || "",
          }),
        });
        closeModal();
        const delNote = res.deleted_count ? `、删除 ${res.deleted_count} 项` : "";
        if (res.notion_warnings && res.notion_warnings.length) {
          toast(`已应用新日程（更新 ${res.updated_count} 项${delNote}），但部分同步 Notion 失败：${res.notion_warnings.join("；")}`, "error");
        } else {
          const syncNote = res.notion_synced_count ? `，已同步 ${res.notion_synced_count} 项至 Notion` : "";
          toast(`已采纳该重排方案（变更/新增 ${res.updated_count} 项${delNote}${syncNote}）`, "success");
        }
        renderTodayView();
      } catch (err) {
        toast(err.message, "error");
      } finally {
        applyBtn.disabled = false;
        applyBtn.textContent = job && job.status === "applied" ? "再次应用此方案并同步 Notion" : "采纳此方案并同步 Notion";
      }
    };
  }

  // =========================================================================
  // VIEW 2: PLAN DRAFTS REVIEW (Select Time -> Async OKR Summary -> Review Loop)
  // =========================================================================
  function buildWeekOptions(count = 8) {
    const list = [];
    const now = new Date();
    const dayNum = (now.getDay() + 6) % 7; // Mon=0
    const thisMon = new Date(now.getFullYear(), now.getMonth(), now.getDate() - dayNum);
    for (let i = 0; i < count; i++) {
      const mon = new Date(thisMon.getTime() + i * 7 * 86400000);
      const sun = new Date(mon.getTime() + 6 * 86400000);
      const thu = new Date(mon.getTime() + 3 * 86400000);
      const firstThu = new Date(thu.getFullYear(), 0, 4);
      const week = 1 + Math.round(((thu - firstThu) / 86400000 - 3 + ((firstThu.getDay() + 6) % 7)) / 7);
      const key = `${thu.getFullYear()}-W${String(week).padStart(2, "0")}`;
      const prefix = i === 0 ? "本周" : i === 1 ? "下周" : `${i}周后`;
      const range = `${mon.getMonth() + 1}/${mon.getDate()}–${sun.getMonth() + 1}/${sun.getDate()}`;
      list.push({ key, label: `${prefix} · ${key} (${range})` });
    }
    return list;
  }

  function buildMonthOptions(count = 12) {
    const list = [];
    const now = new Date();
    for (let i = 0; i < count; i++) {
      const d = new Date(now.getFullYear(), now.getMonth() + i, 1);
      const y = d.getFullYear();
      const m = d.getMonth() + 1;
      const key = `${y}-${String(m).padStart(2, "0")}`;
      const prefix = i === 0 ? "本月" : i === 1 ? "次月" : "";
      list.push({ key, label: `${prefix ? prefix + " · " : ""}${y}年 ${m}月` });
    }
    return list;
  }

  function buildYearOptions() {
    const y = new Date().getFullYear();
    return [
      { key: String(y), label: `今年 · ${y}年` },
      { key: String(y + 1), label: `明年 · ${y + 1}年` },
      { key: String(y + 2), label: `${y + 2}年` },
    ];
  }

  // =========================================================================
  //  Agent Conversational Workspace (Goals & Drafts in "对话模式")
  // =========================================================================

  function getTimeGreeting() {
    const h = new Date().getHours();
    if (h < 6) return "夜深了";
    if (h < 12) return "早上好";
    if (h < 14) return "中午好";
    if (h < 18) return "下午好";
    return "晚上好";
  }

  function getCurrentUserDisplayName() {
    const p = state.userProfile || {};
    return String(p.display_name || p.username || "朋友").trim() || "朋友";
  }

  function defaultPeriodForAgentLevel(level) {
    const today = todayStr(0);
    if (level === "year") return today.slice(0, 4);
    if (level === "month") return today.slice(0, 7);
    if (level === "week") return getIsoWeekKey(new Date());
    return today;
  }

  function renderAgentWorkloadCardHtml(wc) {
    if (!wc || !wc.summary) return "";
    const status = String(wc.status || "ok").toLowerCase();
    const isOver = status === "overload" || status === "overloaded";
    const isTight = status === "warning" || status === "tight";
    const statusLabel = isOver ? "明显过载" : isTight ? "负载偏紧" : "节奏健康";
    const statusCls = isOver ? "is-overload" : isTight ? "is-tight" : "is-ok";
    const estH = Number(wc.estimated_weekly_hours || 0);
    const recRate = wc.recent_completion_rate;
    const recFocus = Number(wc.recent_focus_hours || 0);
    return `
      <div class="agent-workload-card ${statusCls}">
        <div class="agent-workload-head">
          <span class="agent-workload-title">
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 10.5A6 6 0 1 1 14 10.5"/><path d="M8 10.5l2.6-3.2"/><circle cx="8" cy="10.5" r="1.1" fill="currentColor"/></svg>
            现实负载体检
          </span>
          <span class="agent-workload-pill ${statusCls}">${statusLabel}</span>
        </div>
        <div class="agent-workload-metrics">
          ${estH > 0 ? `<span>估算投入：<strong>${estH} 小时/周</strong></span>` : ""}
          ${recRate !== null && recRate !== undefined ? `<span>近 7 天完成率：<strong>${recRate}%</strong></span>` : ""}
          ${recFocus > 0 ? `<span>近 7 天专注：<strong>${recFocus} 小时</strong></span>` : ""}
        </div>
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

  function renderAgentGoalDraftHtml(msg, session, isLatestDraft) {
    const meta = msg.payload || msg.meta || {};
    const draft = meta.draft || meta.draft_payload;
    if (!draft || !draft.title) return "";
    const krs = Array.isArray(draft.key_results) ? draft.key_results : [];
    const canAdopt = isLatestDraft && session && session.status === "active";
    const lvlCn = LEVEL_CN[draft.level || session.level] || "周期";
    return `
      <div class="agent-draft-card agent-goal-draft-card">
        <div class="agent-draft-head">
          <div>
            <div class="agent-draft-kicker">${escapeHtml(lvlCn)} OKR 草案 · ${escapeHtml(draft.period_key || session.period_key || "")}</div>
            <h3 class="agent-draft-title">${escapeHtml(draft.title)}</h3>
          </div>
          <span class="badge ${session && session.status === "archived" ? "badge-approved" : "badge-draft"}">
            ${session && session.status === "archived" ? "已采纳落盘" : "待审阅"}
          </span>
        </div>
        ${draft.rationale ? `<p class="agent-draft-sub">${escapeHtml(draft.rationale)}</p>` : ""}
        ${draft.description && draft.description !== draft.rationale ? `<p class="agent-draft-sub">${escapeHtml(draft.description)}</p>` : ""}
        <div class="agent-kr-list">
          ${krs
            .map((kr, idx) => {
              const targetPart = kr.target_value ? `${kr.target_value}${escapeHtml(kr.unit || "%")}` : "";
              const criteriaPart = kr.criteria ? escapeHtml(kr.criteria) : "";
              const targetTxt = [criteriaPart, targetPart ? `目标值 ${targetPart}` : ""].filter(Boolean).join(" · ") || "按期达成";
              const tagLabel = kr.tag || kr.tag_name || "";
              return `
                <div class="agent-kr-item">
                  <div class="agent-kr-top">
                    <span class="kr-prefix-highlight">KR${idx + 1}</span>
                    <span class="agent-kr-title">${escapeHtml(kr.title || "")}</span>
                    <span class="kr-weight-pill">权重 ${Number(kr.weight || 0)}%</span>
                  </div>
                  <div class="agent-kr-meta">
                    <span>指标与验收：${targetTxt}</span>
                    ${tagLabel ? `<span class="goal-tag-pill">${escapeHtml(tagLabel)}</span>` : ""}
                  </div>
                </div>
              `;
            })
            .join("")}
        </div>
        ${
          canAdopt
            ? `
          <div class="agent-draft-footer">
            <span class="agent-draft-hint">觉得权重不对、太满或想改方向？直接在下面跟我说就行</span>
            <button type="button" class="btn btn-primary btn-sm agent-adopt-btn" data-adopt-session="${escapeHtml(session.id)}">
              就按这个定下来
            </button>
          </div>`
            : ""
        }
      </div>
    `;
  }

  function renderForecastUlHtml(rawForecast) {
    let list = [];
    if (Array.isArray(rawForecast)) {
      list = rawForecast.map((x) => String(x || "").trim()).filter(Boolean);
    } else if (typeof rawForecast === "string" && rawForecast.trim()) {
      const parts = rawForecast.split(/[\r\n]+|[；;]+/).map((s) => s.replace(/^[-*•·]\s*/, "").trim()).filter(Boolean);
      list = parts.length === 1 && parts[0].includes("、")
        ? parts[0].split("、").map((s) => s.trim()).filter(Boolean)
        : parts;
    }
    if (!list.length) list = ["稳步推进当前周期核心 OKR"];
    return `<ul class="draft-forecast-list">${list.map((it) => `<li>${escapeHtml(it)}</li>`).join("")}</ul>`;
  }

  function renderStructuredPointsHtml(rawText, fallbackText) {
    const text = String(rawText || fallbackText || "").trim();
    if (!text) return "";
    const chunks = text
      .split(/[\r\n]+|[；;。]+/)
      .map((s) => s.replace(/^[-*•·]\s*/, "").trim())
      .filter(Boolean);
    const items = chunks.length > 1
      ? chunks
      : text.includes("，") && text.length > 26
      ? text.split(/，+/).map((s) => s.trim()).filter(Boolean)
      : [text];
    return `<div class="draft-mode-kv-list">${items
      .map((pt) => `<div class="draft-mode-kv-item"><span class="draft-mode-kv-bullet"></span><span>${escapeHtml(pt)}</span></div>`)
      .join("")}</div>`;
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
    const activeIdx = Math.max(0, modeKeys.indexOf(resolvedMode));
    const activeCornerClass =
      activeIdx === 0 ? "active-first" : activeIdx === modeKeys.length - 1 ? "active-last" : "active-mid";
    const tasks = Array.isArray(activeVariant.tasks) && activeVariant.tasks.length
      ? activeVariant.tasks
      : (Array.isArray(draft.tasks) ? draft.tasks : []);
    const canAdopt = isLatestDraft && session && session.status === "active";
    const modeLabel = activeVariant.label || (PACING_MODE_META[resolvedMode] || {}).label || "普通模式";

    return `
      <div class="agent-draft-card agent-plan-draft-card" data-plan-tab-key="${escapeHtml(tabKey)}">
        <div class="agent-draft-head">
          <div>
            <div class="agent-draft-kicker">${escapeHtml(LEVEL_CN[draft.level || session.level] || "周期")}计划草案 · ${escapeHtml(draft.period_key || session.period_key || "")}</div>
            <h3 class="agent-draft-title">${escapeHtml(draft.title || "计划草案")}</h3>
          </div>
          <span class="badge ${session && session.status === "archived" ? "badge-approved" : "badge-draft"}">
            ${session && session.status === "archived" ? "已采纳落盘" : "三档方案可切换"}
          </span>
        </div>

        ${
          modeKeys.length
            ? `
          <div class="draft-mode-switcher" style="margin-top:8px">
            <div class="draft-mode-tabs" role="tablist">
              ${modeKeys
                .map((m, idx) => {
                  const v = variants[m];
                  const isAct = m === resolvedMode;
                  const tCnt = Array.isArray(v.tasks) && v.tasks.length ? v.tasks.length : tasks.length;
                  const leftFillet = isAct && idx > 0
                    ? `<svg class="draft-tab-fillet is-left" width="10" height="10" viewBox="0 0 10 10" aria-hidden="true"><path d="M10 0 A10 10 0 0 1 0 10 L10 10 Z" fill="var(--surface)"/><path d="M9.5 0 A9.5 9.5 0 0 1 0 9.5" fill="none" stroke="var(--text-strong)" stroke-width="1"/></svg>`
                    : "";
                  const rightFillet = isAct && idx < modeKeys.length - 1
                    ? `<svg class="draft-tab-fillet is-right" width="10" height="10" viewBox="0 0 10 10" aria-hidden="true"><path d="M0 0 A10 10 0 0 0 10 10 L0 10 Z" fill="var(--surface)"/><path d="M0.5 0 A9.5 9.5 0 0 0 10 9.5" fill="none" stroke="var(--text-strong)" stroke-width="1"/></svg>`
                    : "";
                  return `
                    <button type="button" class="draft-mode-tab ${isAct ? "active" : ""}" data-agent-plan-mode="${m}" data-agent-tab-key="${escapeHtml(tabKey)}" role="tab" aria-selected="${isAct ? "true" : "false"}">
                      ${leftFillet}
                      ${rightFillet}
                      <span class="draft-mode-tab-title">
                        <span>${escapeHtml(v.label || (PACING_MODE_META[m] || {}).label || m)}</span>
                        <span class="draft-mode-kv-pill">${tCnt} 项</span>
                      </span>
                      <span class="draft-mode-tab-sub">${escapeHtml(v.intensity || (PACING_MODE_META[m] || {}).desc || "")}</span>
                    </button>
                  `;
                })
                .join("")}
            </div>
            <div class="draft-mode-card-body ${activeCornerClass}" role="tabpanel">
              <div class="draft-mode-forecast-grid">
                <div class="draft-mode-forecast-cell">
                  <div class="draft-mode-forecast-label"><span>目标推进预测</span><span class="draft-mode-kv-pill">量化预期</span></div>
                  ${renderForecastUlHtml(activeVariant.goal_progress_forecast)}
                </div>
                <div class="draft-mode-forecast-cell">
                  <div class="draft-mode-forecast-label"><span>预计达成所需时长</span><span class="draft-mode-kv-pill">周期预估</span></div>
                  ${renderStructuredPointsHtml(activeVariant.estimated_completion_time, "按当前周期节奏达成")}
                </div>
                <div class="draft-mode-forecast-cell">
                  <div class="draft-mode-forecast-label"><span>方案节奏说明</span><span class="draft-mode-kv-pill">${escapeHtml(modeLabel)}</span></div>
                  ${renderStructuredPointsHtml(activeVariant.summary || activeVariant.intensity, (PACING_MODE_META[resolvedMode] || {}).desc)}
                </div>
              </div>
            </div>
          </div>`
            : ""
        }

        ${
          tasks.length
            ? `
          <details class="agent-plan-tasks-details" open>
            <summary class="agent-plan-tasks-summary">展开查看「${escapeHtml(modeLabel)}」具体日程清单（${tasks.length} 项）</summary>
            <div class="agent-plan-tasks-list">
              ${tasks
                .slice(0, 14)
                .map((t) => {
                  const timeSlot = t.start_time && t.end_time ? `${t.start_time}-${t.end_time}` : `${t.duration_minutes || 60}m`;
                  return `
                    <div class="agent-plan-task-row">
                      <span class="badge badge-${String(t.priority || "P1").toLowerCase()}">${escapeHtml(t.priority || "P1")}</span>
                      <span class="agent-plan-task-date">${escapeHtml(t.scheduled_date || "")} ${escapeHtml(timeSlot)}</span>
                      <span class="agent-plan-task-title">${escapeHtml(t.title || "")}</span>
                    </div>
                  `;
                })
                .join("")}
              ${tasks.length > 14 ? `<div class="agent-plan-task-more">其余 ${tasks.length - 14} 项任务将在采纳后一并写入日程表</div>` : ""}
            </div>
          </details>`
            : ""
        }

        ${
          canAdopt
            ? `
          <div class="agent-draft-footer">
            <span class="agent-draft-hint">想调松一点、换个时间？直接在下面告诉我</span>
            <button type="button" class="btn btn-primary btn-sm agent-adopt-btn" data-adopt-session="${escapeHtml(session.id)}" data-adopt-mode="${escapeHtml(resolvedMode)}">
              采用「${escapeHtml(modeLabel)}」写入日程
            </button>
          </div>`
            : ""
        }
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
              <img src="/icons/icon.svg?v=6" alt="" width="18" height="18" aria-hidden="true" />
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

  async function renderAgentWorkspaceView(moduleName, navCtx = null) {
    const container = document.getElementById("view-container");
    return renderAgentWorkspaceInto(container, moduleName, { navCtx, isDrawer: false });
  }

  async function renderAgentWorkspaceInto(mountEl, moduleName, opts = {}) {
    if (!mountEl) return;
    const { navCtx = null, isDrawer = false, onCloseDrawer = null, onAdopted = null } = opts;
    const mountSeq = ++_agentMountSeq;
    const seq = navCtx ? navCtx.navSeq : state._navSeq;
    const signal = navCtx ? navCtx.signal : undefined;
    const reqOpts = signal ? { signal } : {};
    const isGoals = moduleName === "goals";
    const expectedView = isGoals ? "goals" : "drafts";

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
    const defaultLevel = isGoals ? (state._agentGoalLevel || "year") : (state._agentDraftLevel || "week");

    const userName = getCurrentUserDisplayName();
    const greeting = getTimeGreeting();
    const welcomeTitle = isGoals
      ? `${greeting}，${userName}。最近心里有什么想达成的事？随口聊聊就行`
      : `${greeting}，${userName}。这段时间想重点忙些什么？`;
    const welcomeSub = isGoals
      ? "不用自己凑什么标准模板，随便说说你的想法，我出几道选择题帮你理清楚，顺便看看时间够不够用。"
      : "告诉我你最近想推的事或者哪天比较忙，我帮你结合现有目标，直接出三档松紧不同的方案。";

    const icebreakers = isGoals
      ? [
          { title: "工作、副业和健康都想顾上", text: "今年工作想再进一步，也想坚持运动和学点新东西，但老觉得时间不够分，不知道怎么定目标靠谱。" },
          { title: "心里有个模糊想法，帮我理清楚", text: "我脑子里有个大概想做的方向，但不知道怎么拆成每月能看得到进展的小目标，你问我几道题帮我梳理下吧。" },
          { title: "想做的太多，帮我做做减法", text: "我每次列一堆计划最后都坚持不下来，帮我看看哪些先做、哪些先放放，别排太满。" },
          { title: "每天只有下班后 1 小时", text: "工作日只有晚上大概 1 小时，周末能多抽半天，想稳稳学完一门新技能。" },
        ]
      : [
          { title: "先帮我把这周的节奏理一理", text: "帮我排一下这周的计划吧，优先把进度落后的目标往前推一推，每天别塞太满。" },
          { title: "最近老被临时事情打断", text: "最近总有突发状况插进来，帮我排一份留有空档、不容易崩的周计划。" },
          { title: "帮我排一下明天的安排", text: "明天想踏实搞定最重要的一两件事，帮我出硬核、普通、休闲三档让我挑一个。" },
          { title: "前几天拖延了，想轻松重启", text: "前几天落下了不少任务，有点焦虑，想先用最轻松的节奏把状态找回来。" },
        ];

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
          return `
            <div class="agent-msg agent-msg-user">
              <div class="agent-msg-bubble user-bubble">
                <div class="md-body">${renderMarkdown(m.content || "")}</div>
              </div>
            </div>
          `;
        }
        const meta = m.payload || m.meta || {};
        const isOffTopic = meta.intent === "off_topic";
        let wcHtml = "";
        let qHtml = "";
        let draftHtml = "";
        try {
          wcHtml = renderAgentWorkloadCardHtml(meta.workload_check);
          qHtml = renderAgentQuestionsHtml(m, !isArchived && !inFlight && !needsRetryReply && m.id === latestQuestionMsgId);
          const hasDraftObj = Boolean(meta.draft || meta.draft_payload);
          draftHtml = hasDraftObj
            ? isGoals
              ? renderAgentGoalDraftHtml(m, activeSession, m.id === latestDraftMsgId)
              : renderAgentPlanDraftHtml(m, activeSession, m.id === latestDraftMsgId)
            : "";
        } catch (renderErr) {
          console.error("Agent message card render failed:", renderErr);
          draftHtml = `<div class="agent-retry-bar"><span>这条方案卡片渲染遇到了一点格式异常，已保留上方文字说明。</span></div>`;
        }
        return `
          <div class="agent-msg agent-msg-assistant">
            <div class="agent-avatar-mark" aria-hidden="true">
              <img src="/icons/icon.svg?v=6" alt="" width="20" height="20" />
            </div>
            <div class="agent-msg-body">
              ${isOffTopic ? `<div class="agent-offtopic-pill">话题范围提示</div>` : ""}
              <div class="agent-msg-prose md-body">${renderMarkdown(m.content || "")}</div>
              ${wcHtml}
              ${qHtml}
              ${draftHtml}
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

    const levelOptions = isGoals ? ["year", "month", "week"] : ["day", "week", "month", "year"];

    mountEl.innerHTML = `
      <div class="agent-workspace ${isDrawer ? "is-drawer" : ""}" data-agent-module="${moduleName}">
        <aside class="agent-sessions-rail" id="agent-sessions-rail">
          <div class="agent-rail-head">
            <span class="agent-rail-title">${isGoals ? "目标对话" : "计划对话"}</span>
            <button type="button" class="btn btn-sm agent-new-chat-btn" data-agent-new-btn>
              + 新对话
            </button>
          </div>

          <div class="agent-rail-scroll">
            <div class="agent-rail-group">
              <div class="agent-rail-group-label">聊到一半 (${activeList.length})</div>
              ${
                activeList.length
                  ? activeList.map(renderSessionRow).join("")
                  : `<div class="agent-rail-empty">还没有聊一半的对话</div>`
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
                ? `<button type="button" class="btn btn-sm agent-classic-link-btn" data-agent-close-drawer>收起对话，返回${isGoals ? "目标" : "计划"}列表</button>`
                : `<button type="button" class="btn btn-sm agent-classic-link-btn" data-agent-open-classic>${isGoals ? "去看看已经定好的 OKR →" : "去看看已经落盘的草案 →"}</button>`
            }
          </div>
        </aside>

        <section class="agent-chat-stage">
          ${
            !showWelcome
              ? `
            <div class="agent-stage-topbar">
              <div class="agent-stage-title-wrap">
                <span class="agent-stage-title">${escapeHtml(activeSession.title || "对话共创")}</span>
                <span class="badge ${isArchived ? "badge-approved" : "badge-draft"}">${isArchived ? "已采纳归档" : inFlight ? "思考中…" : "讨论中"}</span>
                <span class="agent-stage-scope">${escapeHtml(LEVEL_CN[activeSession.level] || "")} · ${escapeHtml(activeSession.period_key || "")}</span>
              </div>
              <div class="agent-stage-actions">
                <button type="button" class="btn btn-sm" data-agent-new-btn>+ 新对话</button>
              </div>
            </div>`
              : ""
          }

          <div class="agent-chat-scroll ${showWelcome ? "is-welcome" : ""}" data-agent-chat-scroll>
            ${
              showWelcome
                ? `
              <div class="agent-welcome-hero">
                <div class="agent-welcome-logo-wrap">
                  <img src="/icons/icon.svg?v=6" alt="Clotho" class="agent-welcome-logo" />
                </div>
                <h1 class="agent-welcome-title">${escapeHtml(welcomeTitle)}</h1>
                <p class="agent-welcome-sub">${escapeHtml(welcomeSub)}</p>

                <div class="agent-scope-bar" aria-label="规划维度">
                  <span class="agent-scope-label">规划维度</span>
                  <div class="agent-scope-pills">
                    ${levelOptions
                      .map(
                        (lvl) => `
                      <button type="button" class="chip-btn ${defaultLevel === lvl ? "active" : ""}" data-agent-lvl="${lvl}">
                        ${LEVEL_CN[lvl]}${isGoals ? "目标" : "计划"}
                      </button>`
                      )
                      .join("")}
                  </div>
                </div>

                <div class="agent-icebreaker-grid">
                  ${icebreakers
                    .map(
                      (item) => `
                    <button type="button" class="agent-icebreaker-card" data-icebreaker="${escapeHtml(item.text)}">
                      <span class="agent-icebreaker-title">${escapeHtml(item.title)}</span>
                      <span class="agent-icebreaker-desc">${escapeHtml(item.text)}</span>
                    </button>`
                    )
                    .join("")}
                </div>
              </div>`
                : `
              <div class="agent-thread" data-agent-thread>
                ${threadMessagesHtml}
                ${optimisticInFlightBubbleHtml}
                ${retryBarHtml}
                <div class="agent-thinking-row ${inFlight ? "" : "hidden"}" data-agent-thinking-row>
                  <div class="agent-avatar-mark" aria-hidden="true">
                    <img src="/icons/icon.svg?v=6" alt="" width="20" height="20" />
                  </div>
                  <div class="agent-thinking-bubble">
                    <span class="agent-thinking-dots"><i></i><i></i><i></i></span>
                    <span>Clotho 正在帮你理思路、顺便核对下最近的时间负载…</span>
                  </div>
                </div>
              </div>`
            }
          </div>

          <div class="agent-composer-dock">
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
                : `
              <div class="agent-composer-box">
                <textarea
                  class="agent-chat-textarea"
                  data-agent-chat-input
                  rows="1"
                  ${inFlight ? "disabled" : ""}
                  placeholder="${inFlight ? "正在等待 Clotho 回复，切换其他页面也不会打断生成…" : isGoals ? "想到什么说什么就行（支持 Markdown，Enter 发送，Shift+Enter 换行）…" : "说说这段时间想重点做什么、或者哪天比较忙（支持 Markdown）…"}"
                ></textarea>
                <div class="agent-composer-footer">
                  <span class="agent-composer-hint">支持 Markdown · Enter 发送 · Shift+Enter 换行</span>
                  <button type="button" class="btn btn-primary btn-sm agent-send-btn" data-agent-send-btn aria-label="发送" ${inFlight ? "disabled" : ""}>
                    <span>${inFlight ? "生成中…" : "发送"}</span>
                    <svg width="14" height="14" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                      <path d="M17.5 2.5L9.2 10.8"/>
                      <path d="M17.5 2.5L12.2 17.5L9.2 10.8L2.5 7.8L17.5 2.5Z"/>
                    </svg>
                  </button>
                </div>
              </div>`
            }
          </div>
        </section>
      </div>
    `;

    // Scroll thread to bottom if viewing an existing session
    const chatScroll = mountEl.querySelector("[data-agent-chat-scroll]");
    if (chatScroll && !showWelcome) {
      chatScroll.scrollTop = chatScroll.scrollHeight;
    }

    const rerenderSelf = () => renderAgentWorkspaceInto(mountEl, moduleName, { isDrawer, onCloseDrawer, onAdopted });

    const finishInFlightRefresh = async (sessId, succeeded) => {
      delete state.agentInFlightSessions[sessId];
      // Update resume strip if user is on the same module with drawer closed
      refreshAgentResumeStripInPlace(moduleName);

      const viewingSameModule = state.view === expectedView;
      const mountStillAlive = document.body.contains(mountEl);
      const stillOnThisSession = state.activeAgentSessionByModule[moduleName] === sessId;

      if (viewingSameModule && mountStillAlive && stillOnThisSession) {
        await rerenderSelf();
      } else if (succeeded) {
        toast(
          `刚才的${isGoals ? "目标" : "计划"}对话回复已经生成好了，随时可以点开继续`,
          "success"
        );
      }
    };

    // Helper: create session if needed, then send message (survives tab switches!)
    const sendAgentMessage = async ({ content = "", selectedAnswers = null, useRecommended = false, seedLevel = null, seedPeriod = null, parentGoalId = null } = {}) => {
      if (activeSession && state.agentInFlightSessions[activeSession.id]) return;
      const trimmed = String(content || "").trim();
      if (!trimmed && !selectedAnswers && !useRecommended) return;

      const sendBtn = mountEl.querySelector("[data-agent-send-btn]");
      const textarea = mountEl.querySelector("[data-agent-chat-input]");
      if (sendBtn) sendBtn.disabled = true;
      if (textarea) textarea.disabled = true;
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
      let succeeded = false;

      try {
        if (!sessId) {
          const chosenLevel = seedLevel || (isGoals ? (state._agentGoalLevel || "year") : (state._agentDraftLevel || "week"));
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

        state.agentInFlightSessions[sessId] = {
          module: moduleName,
          optimisticText: displayUserText,
          startedAt: Date.now(),
        };

        // Optimistically show user message & thinking state immediately
        const threadEl = mountEl.querySelector("[data-agent-thread]");
        const retryBar = mountEl.querySelector("#agent-retry-bar");
        if (retryBar) retryBar.remove();

        if (threadEl) {
          const optBubble = document.createElement("div");
          optBubble.className = "agent-msg agent-msg-user";
          optBubble.innerHTML = `<div class="agent-msg-bubble user-bubble"><div class="md-body">${renderMarkdown(displayUserText)}</div></div>`;
          const thinkRow = mountEl.querySelector("[data-agent-thinking-row]");
          if (thinkRow) {
            threadEl.insertBefore(optBubble, thinkRow);
            thinkRow.classList.remove("hidden");
          } else {
            threadEl.appendChild(optBubble);
          }
          if (chatScroll) chatScroll.scrollTop = chatScroll.scrollHeight;
        } else if (chatScroll) {
          chatScroll.classList.remove("is-welcome");
          chatScroll.innerHTML = `
            <div class="agent-thread" data-agent-thread>
              <div class="agent-msg agent-msg-user">
                <div class="agent-msg-bubble user-bubble"><div class="md-body">${renderMarkdown(displayUserText)}</div></div>
              </div>
              <div class="agent-thinking-row" data-agent-thinking-row>
                <div class="agent-avatar-mark" aria-hidden="true"><img src="/icons/icon.svg?v=6" alt="" width="20" height="20" /></div>
                <div class="agent-thinking-bubble">
                  <span class="agent-thinking-dots"><i></i><i></i><i></i></span>
                  <span>Clotho 正在梳理你的想法与现实负载…</span>
                </div>
              </div>
            </div>
          `;
        }

        // Never pass navigation AbortSignal so switching views never cancels LLM generation
        await request(`/api/agent/sessions/${encodeURIComponent(sessId)}/message`, {
          method: "POST",
          body: JSON.stringify({
            content: trimmed,
            answers: Array.isArray(selectedAnswers) ? selectedAnswers : [],
            use_recommended: useRecommended,
          }),
        });
        succeeded = true;
      } catch (err) {
        toast((err && err.message) || "回复生成失败，可以点击「重新生成回复」重试", "error");
      } finally {
        if (sessId) {
          await finishInFlightRefresh(sessId, succeeded);
        } else {
          if (sendBtn) sendBtn.disabled = false;
          if (textarea) textarea.disabled = false;
          mountEl.querySelectorAll(".agent-questions-wrap.is-live button").forEach((b) => { b.disabled = false; });
        }
      }
    };

    const retryAgentMessage = async (sessId) => {
      if (!sessId || state.agentInFlightSessions[sessId]) return;
      state.agentInFlightSessions[sessId] = {
        module: moduleName,
        optimisticText: "",
        startedAt: Date.now(),
      };
      const retryBar = mountEl.querySelector("#agent-retry-bar");
      if (retryBar) retryBar.remove();
      const thinkRow = mountEl.querySelector("[data-agent-thinking-row]");
      if (thinkRow) thinkRow.classList.remove("hidden");
      const sendBtn = mountEl.querySelector("[data-agent-send-btn]");
      const textarea = mountEl.querySelector("[data-agent-chat-input]");
      if (sendBtn) sendBtn.disabled = true;
      if (textarea) textarea.disabled = true;
      if (chatScroll) chatScroll.scrollTop = chatScroll.scrollHeight;

      let succeeded = false;
      try {
        await request(`/api/agent/sessions/${encodeURIComponent(sessId)}/retry`, {
          method: "POST",
          body: JSON.stringify({}),
        });
        succeeded = true;
      } catch (err) {
        toast((err && err.message) || "重新生成失败，请稍后再试", "error");
      } finally {
        await finishInFlightRefresh(sessId, succeeded);
      }
    };

    // Bind retry last unanswered user message button
    const retryLastBtn = mountEl.querySelector("#agent-retry-last-btn");
    if (retryLastBtn && activeSession) {
      retryLastBtn.onclick = () => retryAgentMessage(activeSession.id);
    }

    // Bind new session buttons
    const startNewSession = () => {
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
    const classicBtn = mountEl.querySelector("[data-agent-open-classic]");
    if (classicBtn) {
      classicBtn.onclick = () => {
        state.agentShowClassicSubView[moduleName] = true;
        if (isGoals) renderGoalsView();
        else renderDraftsView();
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

    // Bind welcome scope pills
    mountEl.querySelectorAll("[data-agent-lvl]").forEach((btn) => {
      btn.onclick = () => {
        const lvl = btn.dataset.agentLvl;
        if (isGoals) state._agentGoalLevel = lvl;
        else state._agentDraftLevel = lvl;
        mountEl.querySelectorAll("[data-agent-lvl]").forEach((b) => b.classList.toggle("active", b.dataset.agentLvl === lvl));
      };
    });

    // Bind cold-start icebreakers
    mountEl.querySelectorAll("[data-icebreaker]").forEach((btn) => {
      btn.onclick = () => {
        const text = btn.dataset.icebreaker || "";
        if (text) sendAgentMessage({ content: text });
      };
    });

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
          const ok = await showConfirmDialog({
            title: isGoals ? "采纳并发布正式 OKR" : "采纳方案并落盘日程",
            message: isGoals
              ? "采纳后将写入正式 OKR 列表，且当前对话将立即归档锁定（不可再继续沟通）。确认采纳吗？"
              : "采纳后将把当前选中节奏的任务写入正式计划与日程表，且当前对话将立即归档锁定。确认采纳吗？",
            confirmText: "确认采纳",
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
            toast(
              isGoals
                ? "已采纳为正式 OKR，本对话已归档锁定"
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
      chatInput.addEventListener("input", autoResize);
      chatInput.addEventListener("keydown", (e) => {
        if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
          e.preventDefault();
          const val = chatInput.value.trim();
          if (val) {
            chatInput.value = "";
            autoResize();
            sendAgentMessage({ content: val });
          }
        }
      });
      if (sendBtn) {
        sendBtn.onclick = () => {
          const val = chatInput.value.trim();
          if (!val) {
            chatInput.focus();
            return;
          }
          chatInput.value = "";
          autoResize();
          sendAgentMessage({ content: val });
        };
      }
    }

    // Auto-dispatch pending seed prompt (from Review 30s Brief or Annual Goal chain)
    if (pendingSeed && pendingSeed.prompt) {
      if (isGoals && pendingSeed.level) state._agentGoalLevel = pendingSeed.level;
      if (!isGoals && pendingSeed.level) state._agentDraftLevel = pendingSeed.level;
      await sendAgentMessage({
        content: pendingSeed.prompt,
        seedLevel: pendingSeed.level,
        seedPeriod: pendingSeed.periodKey,
        parentGoalId: pendingSeed.parentGoalId,
      });
    }
  }

  async function renderDraftsView(navCtx = null, opts = {}) {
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
    if (goalRes && Array.isArray(goalRes.goals)) {
      state.goals = goalRes.goals;
      state._goalsFetchedAt = Date.now();
    }
    if (agentSessRes && Array.isArray(agentSessRes.sessions)) {
      state.agentSessionsByModule.drafts = agentSessRes.sessions;
    }

    state.drafts = res.drafts || [];

    // Cold start in Agent Mode (zero existing drafts): show full-page welcoming Agent Workspace
    if (isAgentMode && state.drafts.length === 0 && !state.agentShowClassicSubView.drafts) {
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
      <div class="notion-page-header">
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
          <div class="form-row">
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
        <div class="draft-list-pane drafts-drawer-pane glass-panel" id="draft-list-drawer">
          <div class="field-label draft-drawer-desktop-head" style="margin-bottom:8px">所有草案 (${state.drafts.length})</div>
          <div class="draft-drawer-mobile-head">
            <span class="field-label" style="margin:0">所有草案 (${state.drafts.length})</span>
            <button type="button" class="modal-close-btn" id="btn-close-draft-drawer" aria-label="收起草案列表" title="收起">
              <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path d="M4 4l8 8M12 4l-8 8"/></svg>
            </button>
          </div>
          ${
            state.drafts.length === 0
              ? `<div class="empty-state" style="padding:24px 8px">暂无计划草案，点击上方「+ 新建计划对话」即可开始</div>`
              : state.drafts
                  .map(
                    (d) => `
                  <div class="draft-card-item ${d.id === state.selectedDraftId ? "active" : ""}" data-draft-id="${d.id}">
                    <div class="draft-card-title" style="font-weight:500;font-size:13.5px;color:var(--text-strong);margin-bottom:4px">${escapeHtml(d.title)}</div>
                    <div style="display:flex;align-items:center;gap:6px;font-size:11.5px;color:var(--text-muted)">
                      <span class="draft-card-badge">${renderDraftCardBadgeHtml(d)}</span>
                      <span>${LEVEL_CN[d.level]} · ${escapeHtml(d.period_key)}</span>
                    </div>
                  </div>`
                  )
                  .join("")
          }
        </div>

        <div id="draft-detail-pane">
          ${state.activeDraft ? renderDraftDetailHtml(state.activeDraft) : `<div class="glass-panel"><div class="empty-state">点击草案列表查看进度与审阅正文，或新建一份计划草案。</div></div>`}
        </div>
      </div>

      <div class="mobile-drafts-backdrop" id="mobile-drafts-backdrop"></div>
      <button type="button" class="mobile-drafts-fab" id="mobile-drafts-fab" aria-label="展开计划草案列表" aria-expanded="false" title="切换计划草案">
        <svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M6.8 5.5h9.7M6.8 10h9.7M6.8 14.5h9.7"/><circle cx="3.5" cy="5.5" r="1" fill="currentColor" stroke="none"/><circle cx="3.5" cy="10" r="1" fill="currentColor" stroke="none"/><circle cx="3.5" cy="14.5" r="1" fill="currentColor" stroke="none"/></svg>
        ${state.drafts.length ? `<span class="mobile-drafts-fab-badge">${state.drafts.length}</span>` : ""}
      </button>
    `;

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

    const modeKeys = modeVariants ? ["hardcore", "normal", "relaxed"].filter((m) => modeVariants[m]) : [];
    const activeModeIdx = modeKeys.indexOf(activeMode);
    const activeCornerClass =
      activeModeIdx === 0 ? "active-first" : activeModeIdx === modeKeys.length - 1 ? "active-last" : "active-mid";

    const modeSwitcherHtml = modeVariants && modeKeys.length
      ? `
        <div class="draft-mode-switcher">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-bottom:8px">
            <span style="font-size:13px;font-weight:650;color:var(--text-strong)">三档推进方案对比（点选卡片 Tab 查看详情，满意后点击右上角采纳落盘）</span>
          </div>
          <div class="draft-mode-tabs" role="tablist" aria-label="三档推进方案">
            ${modeKeys
              .map((m, idx) => {
                const v = modeVariants[m];
                const isAct = m === activeMode;
                const tCnt = Array.isArray(v.tasks) && v.tasks.length ? v.tasks.length : (Array.isArray(structured.tasks) ? structured.tasks.length : 0);
                const leftFillet = isAct && idx > 0
                  ? `<svg class="draft-tab-fillet is-left" width="10" height="10" viewBox="0 0 10 10" aria-hidden="true"><path d="M10 0 A10 10 0 0 1 0 10 L10 10 Z" fill="var(--surface)"/><path d="M9.5 0 A9.5 9.5 0 0 1 0 9.5" fill="none" stroke="var(--text-strong)" stroke-width="1"/></svg>`
                  : "";
                const rightFillet = isAct && idx < modeKeys.length - 1
                  ? `<svg class="draft-tab-fillet is-right" width="10" height="10" viewBox="0 0 10 10" aria-hidden="true"><path d="M0 0 A10 10 0 0 0 10 10 L0 10 Z" fill="var(--surface)"/><path d="M0.5 0 A9.5 9.5 0 0 0 10 9.5" fill="none" stroke="var(--text-strong)" stroke-width="1"/></svg>`
                  : "";
                return `
                  <button type="button" class="draft-mode-tab ${isAct ? "active" : ""}" data-draft-view-mode="${m}" role="tab" aria-selected="${isAct ? "true" : "false"}">
                    ${leftFillet}
                    ${rightFillet}
                    <span class="draft-mode-tab-title">
                      <span>${escapeHtml(v.label || (PACING_MODE_META[m] || {}).label || m)}</span>
                      <span class="draft-mode-kv-pill">${tCnt} 项任务</span>
                    </span>
                    <span class="draft-mode-tab-sub">${escapeHtml(v.intensity || (PACING_MODE_META[m] || {}).desc || "")}</span>
                  </button>`;
              })
              .join("")}
          </div>
          ${
            activeVariant
              ? `
            <div class="draft-mode-card-body ${activeCornerClass}" role="tabpanel">
              <div class="draft-mode-forecast-grid">
                <div class="draft-mode-forecast-cell">
                  <div class="draft-mode-forecast-label">
                    <span>目标推进预测</span>
                    <span class="draft-mode-kv-pill">量化预期</span>
                  </div>
                  ${renderForecastUlHtml(activeVariant.goal_progress_forecast)}
                </div>
                <div class="draft-mode-forecast-cell">
                  <div class="draft-mode-forecast-label">
                    <span>预计达成目标所需时长</span>
                    <span class="draft-mode-kv-pill">周期预估</span>
                  </div>
                  ${renderStructuredPointsHtml(activeVariant.estimated_completion_time, "按当前周期节奏达成")}
                </div>
                <div class="draft-mode-forecast-cell">
                  <div class="draft-mode-forecast-label">
                    <span>方案节奏说明</span>
                    <span class="draft-mode-kv-pill">${escapeHtml(activeVariant.label || (PACING_MODE_META[activeMode] || {}).label || "")}</span>
                  </div>
                  ${renderStructuredPointsHtml(activeVariant.summary || activeVariant.intensity, (PACING_MODE_META[activeMode] || {}).desc)}
                </div>
              </div>
            </div>`
              : ""
          }
        </div>`
      : "";

    const versionOptions = versions
      .map((v) => `<option value="${v.version}" ${v.version === curVer.version ? "selected" : ""}>v${v.version} · ${escapeHtml(v.model_used || "AI")}</option>`)
      .join("");

    const bodyContent =
      state.draftSubView === "markdown"
        ? `<div class="md-body">${renderMarkdown(displayMarkdown)}</div>`
        : `
          <div class="field-label">拟写入目标 (${goals.length})</div>
          ${goals.length ? goals.map((g) => `<div class="comment-item"><span class="badge badge-draft">${escapeHtml(g.level || d.level)}</span> <strong>${escapeHtml(g.title)}</strong><div style="color:var(--text-muted);margin-top:3px">${escapeHtml(g.description || "")}</div></div>`).join("") : `<p class="page-sub">本层级无新增目标</p>`}
          <div class="field-label" style="margin-top:16px">拟写入任务 (${tasks.length})</div>
          ${
            tasks.length
              ? tasks
                  .map((t) => {
                    const dueVal = t.due_date || t.scheduled_date || "";
                    const timeInfo =
                      d.level === "day"
                        ? `<span style="font-size:12px;color:var(--text-muted);white-space:nowrap">${escapeHtml(t.scheduled_date || "")} ${escapeHtml(t.start_time || "")}${t.end_time ? "–" + escapeHtml(t.end_time) : ""}</span>`
                        : dueVal
                        ? `<span class="badge badge-draft">截止 ${escapeHtml(dueVal)}</span>`
                        : "";
                    return `<div class="comment-item"><div style="display:flex;flex-wrap:wrap;align-items:center;gap:6px"><span class="badge badge-${t.priority || "P1"}">${t.priority || "P1"}</span><strong>${escapeHtml(t.title)}</strong>${timeInfo}</div>${t.description ? `<div style="font-size:12.5px;color:var(--text-muted);margin-top:4px;line-height:1.5">${escapeHtml(t.description)}</div>` : ""}</div>`;
                  })
                  .join("")
              : `<p class="page-sub">无任务条目</p>`
          }
        `;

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
        <div class="draft-header-stack">
          <h2 class="draft-detail-title">${escapeHtml(d.title)}</h2>
          <div class="draft-meta-row">
            <span class="badge badge-draft">${LEVEL_CN[d.level]}计划 · ${escapeHtml(d.period_key)}</span>
            ${
              d.status === "approved"
                ? `<span class="badge badge-approved">✓ 已采纳入库</span>`
                : `<span class="badge badge-P1">待审阅采纳</span>`
            }
            ${curVer.model_used ? `<span class="badge badge-P2">模型：${escapeHtml(curVer.model_used)}</span>` : ""}
            ${d.notion_page_id ? `<span class="badge badge-done">已留痕 Notion</span>` : ""}
          </div>
          <div class="draft-actions-row">
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
              <span style="font-size:12px;color:var(--text-muted)">历史版本</span>
              <select id="draft-ver-select" class="select" style="width:auto;min-width:170px;height:32px;padding:2px 10px;font-size:12.5px">${versionOptions}</select>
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
        ${modeSwitcherHtml}
        ${renderStructuredDiffNotes(curVer)}

        <div class="notion-tabs">
          <button class="notion-tab ${state.draftSubView === "markdown" ? "active" : ""}" id="tab-draft-md">文档正文</button>
          <button class="notion-tab ${state.draftSubView === "structured" ? "active" : ""}" id="tab-draft-struct">结构化任务清单 (${goals.length} 目标 · ${tasks.length} 任务)</button>
        </div>

        ${bodyContent}
      </div>

      <div class="card" style="margin-top:24px">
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

  function bindDraftDetailEvents(d) {
    const delBtn = document.getElementById("btn-del-draft");
    if (delBtn) {
      delBtn.onclick = async () => {
        const ok = await showConfirmDialog({
          title: "确认废弃该计划草案？",
          message: `草案「${d.title}」及其全部版本将被移入废弃箱。`,
          detail: "废弃数据默认保留 14 天，期间可前往「系统设置 → 废弃箱」随时一键还原，超期后系统将自动清理。",
          confirmText: "确认废弃",
          danger: true,
        });
        if (!ok) return;
        const res = await request(`/api/drafts/${d.id}`, { method: "DELETE" });
        const days = (res && res.retention_days) || 14;
        toast(`草案已废弃（可在「设置 → 废弃箱」还原，${days} 天后自动清理）`, "success");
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
    document.getElementById("tab-draft-md").onclick = () => {
      state.draftSubView = "markdown";
      const pane = document.getElementById("draft-detail-pane");
      swapPanePreservingScroll(pane, () => {
        pane.innerHTML = renderDraftDetailHtml(d);
        bindDraftDetailEvents(d);
      });
    };
    document.getElementById("tab-draft-struct").onclick = () => {
      state.draftSubView = "structured";
      const pane = document.getElementById("draft-detail-pane");
      swapPanePreservingScroll(pane, () => {
        pane.innerHTML = renderDraftDetailHtml(d);
        bindDraftDetailEvents(d);
      });
    };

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
  function isoWeekInfo(weekKey) {
    const m = /^(\d{4})-W(\d{2})$/.exec(String(weekKey || "").trim());
    if (!m) return { monthKey: "未归类", label: weekKey || "未知周", range: "" };
    const y = Number(m[1]);
    const w = Number(m[2]);
    // ISO week 1 always contains Jan 4
    const jan4 = new Date(y, 0, 4);
    const jan4Dow = (jan4.getDay() + 6) % 7; // Mon=0
    const week1Mon = new Date(y, 0, 4 - jan4Dow);
    const mon = new Date(week1Mon.getTime() + (w - 1) * 7 * 86400000);
    const thu = new Date(mon.getTime() + 3 * 86400000);
    const sun = new Date(mon.getTime() + 6 * 86400000);
    const monthKey = `${thu.getFullYear()}-${String(thu.getMonth() + 1).padStart(2, "0")}`;
    const range = `${mon.getMonth() + 1}/${mon.getDate()}–${sun.getMonth() + 1}/${sun.getDate()}`;
    return { monthKey, label: `${weekKey}（${range}）`, range };
  }

  function formatMonthTitle(monthKey) {
    const m = /^(\d{4})-(\d{2})$/.exec(String(monthKey || ""));
    if (!m) return monthKey || "未归类月份";
    return `${m[1]}年 ${Number(m[2])}月`;
  }

  async function renderGoalsView(navCtx = null, opts = {}) {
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
    state.goals = res.goals || [];
    state._goalsFetchedAt = Date.now();
    if (tagRes && Array.isArray(tagRes.tags)) {
      state.goalTagsByYear[curYear] = tagRes.tags;
    }
    if (agentSessRes && Array.isArray(agentSessRes.sessions)) {
      state.agentSessionsByModule.goals = agentSessRes.sessions;
    }

    // Cold start in Agent Mode (zero existing goals): show full-page welcoming Agent Workspace
    if (isAgentMode && state.goals.length === 0 && !state.agentShowClassicSubView.goals) {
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
          <div class="period-group">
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
              <div class="period-group">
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
      <div class="notion-page-header">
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

      ${
        draftGoals.length
          ? `
        <div class="section-block">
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
    `;

    document.getElementById("btn-new-goal").onclick = () =>
      openGoalModal(null, state.goalsFilter === "all" ? "month" : state.goalsFilter);
    document.getElementById("btn-manage-tags").onclick = () => openGoalTagsModal(curYear);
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

    document.querySelectorAll("[data-gfilter]").forEach((btn) => {
      btn.onclick = () => {
        state.goalsFilter = btn.dataset.gfilter;
        renderGoalsView();
      };
    });
    document.querySelectorAll("[data-new-okr-month]").forEach((btn) => {
      btn.onclick = () => openGoalModal(null, "month", btn.dataset.newOkrMonth);
    });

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
      <div class="okr-card ${g.is_draft ? "is-draft" : ""}">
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
        <div style="display:flex;flex-direction:column;gap:8px;max-height:360px;overflow-y:auto">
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
          <span class="section-title" style="font-size:14px">关键结果（Key Results）二次调整</span>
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
                  ? `<input class="input kr-f-tag" list="kr-tag-datalist" value="${escapeHtml(kr.tag || "")}" maxlength="16" placeholder="标签（如：画画）" style="width:118px;height:28px;padding:2px 8px;font-size:12px" />`
                  : `<select class="select kr-f-tag" style="width:auto;min-width:108px;height:28px;padding:2px 8px;font-size:12px">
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

  // =========================================================================
  // VIEW 4: EXECUTION DASHBOARD (执行看板)
  // =========================================================================
  function getIsoWeekKey(dt) {
    const d = new Date(dt.getFullYear(), dt.getMonth(), dt.getDate());
    const dayNum = (d.getDay() + 6) % 7; // Mon=0..Sun=6
    d.setDate(d.getDate() - dayNum + 3); // Nearest Thursday determines ISO week-year
    const firstThu = new Date(d.getFullYear(), 0, 4);
    const firstDayNum = (firstThu.getDay() + 6) % 7;
    firstThu.setDate(firstThu.getDate() - firstDayNum + 3);
    const week = 1 + Math.round((d - firstThu) / (7 * 86400000));
    return `${d.getFullYear()}-W${String(week).padStart(2, "0")}`;
  }

  function isoWeekMonday(weekKey) {
    const [yStr, wStr] = String(weekKey || "").split("-W");
    const y = Number(yStr);
    const w = Number(wStr);
    if (!y || !w) return new Date();
    const jan4 = new Date(y, 0, 4);
    const dayNum = (jan4.getDay() + 6) % 7;
    const week1Mon = new Date(y, 0, 4 - dayNum);
    week1Mon.setDate(week1Mon.getDate() + (w - 1) * 7);
    return week1Mon;
  }

  function fmtYMD(dt) {
    return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, "0")}-${String(dt.getDate()).padStart(2, "0")}`;
  }

  function getCurrentPeriodKey(level) {
    const now = new Date();
    if (level === "day") return fmtYMD(now);
    if (level === "week") return getIsoWeekKey(now);
    if (level === "month") return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
    return String(now.getFullYear());
  }

  function shiftPeriodKey(level, key, delta) {
    if (level === "day") {
      const [y, mo, d] = String(key).split("-").map(Number);
      const dt = new Date(y, (mo || 1) - 1, (d || 1) + delta);
      return fmtYMD(dt);
    }
    if (level === "week") {
      const mon = isoWeekMonday(key);
      mon.setDate(mon.getDate() + delta * 7);
      return getIsoWeekKey(mon);
    }
    if (level === "month") {
      const [y, mo] = String(key).split("-").map(Number);
      const dt = new Date(y, (mo || 1) - 1 + delta, 1);
      return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, "0")}`;
    }
    return String((Number(key) || new Date().getFullYear()) + delta);
  }

  function buildDashboardPeriodOptions(level, activeKey) {
    const curKey = getCurrentPeriodKey(level);
    const opts = [];
    const seen = new Set();
    const pushOpt = (key, label) => {
      if (seen.has(key)) return;
      seen.add(key);
      opts.push({ key, label });
    };

    if (level === "week") {
      const curMon = isoWeekMonday(curKey);
      for (let off = -12; off <= 4; off++) {
        const mon = new Date(curMon.getFullYear(), curMon.getMonth(), curMon.getDate() + off * 7);
        const sun = new Date(mon.getFullYear(), mon.getMonth(), mon.getDate() + 6);
        const key = getIsoWeekKey(mon);
        const tag = off === 0 ? "本周 · " : off === -1 ? "上周 · " : off === 1 ? "下周 · " : "";
        pushOpt(key, `${tag}${key} (${mon.getMonth() + 1}/${mon.getDate()}–${sun.getMonth() + 1}/${sun.getDate()})`);
      }
      if (!seen.has(activeKey)) {
        const mon = isoWeekMonday(activeKey);
        const sun = new Date(mon.getFullYear(), mon.getMonth(), mon.getDate() + 6);
        pushOpt(activeKey, `${activeKey} (${mon.getMonth() + 1}/${mon.getDate()}–${sun.getMonth() + 1}/${sun.getDate()})`);
      }
    } else if (level === "month") {
      const now = new Date();
      for (let off = -12; off <= 6; off++) {
        const dt = new Date(now.getFullYear(), now.getMonth() + off, 1);
        const key = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, "0")}`;
        const tag = off === 0 ? "本月 · " : off === -1 ? "上月 · " : off === 1 ? "下月 · " : "";
        pushOpt(key, `${tag}${dt.getFullYear()} 年 ${dt.getMonth() + 1} 月`);
      }
      if (!seen.has(activeKey)) {
        const [y, mo] = String(activeKey).split("-").map(Number);
        pushOpt(activeKey, `${y} 年 ${mo} 月`);
      }
    } else if (level === "year") {
      const curY = new Date().getFullYear();
      for (let y = curY - 3; y <= curY + 2; y++) {
        const key = String(y);
        pushOpt(key, y === curY ? `今年 · ${y} 年` : `${y} 年`);
      }
      if (!seen.has(activeKey)) {
        pushOpt(activeKey, `${activeKey} 年`);
      }
    }
    return opts.sort((a, b) => (a.key < b.key ? 1 : a.key > b.key ? -1 : 0));
  }

  async function renderDashboardView(navCtx = null) {
    const seq = navCtx ? navCtx.navSeq : state._navSeq;
    const signal = navCtx ? navCtx.signal : undefined;
    if (!state.dashboardPeriods) state.dashboardPeriods = {};
    const lvl = state.dashboardLevel;
    const selectedPeriod = state.dashboardPeriods[lvl] || "";
    const qs = new URLSearchParams({ level: lvl });
    if (selectedPeriod) qs.set("period_key", selectedPeriod);

    const dashRes = await request(`/api/dashboard?${qs.toString()}`, signal ? { signal } : {});
    if (
      isNavStale({ navSeq: seq }, "dashboard") ||
      state.dashboardLevel !== lvl ||
      (state.dashboardPeriods[lvl] || "") !== selectedPeriod
    ) {
      return;
    }
    state.dashboardData = dashRes;
    const m = dashRes.metrics;
    const activePeriodKey = m.period_key;
    const currentKey = getCurrentPeriodKey(lvl);
    const isCurrentPeriod = activePeriodKey === currentKey;
    const currentBtnLabel = { day: "今天", week: "本周", month: "本月", year: "今年" }[lvl] || "当前";
    const periodOpts = lvl === "day" ? [] : buildDashboardPeriodOptions(lvl, activePeriodKey);
    const activePeriodOpt = periodOpts.find((o) => o.key === activePeriodKey) || { key: activePeriodKey, label: activePeriodKey };
    const periodPickerHtml =
      lvl === "day"
        ? `<div id="dash-date-picker-slot" class="dash-period-picker"></div>`
        : `
          <div class="dash-period-dropdown-wrap" id="dash-period-dropdown">
            <button type="button" class="dash-period-trigger" id="dash-period-trigger" aria-haspopup="listbox" aria-expanded="false">
              <span class="dash-period-trigger-left">
                <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="3" width="12" height="11" rx="2"/><path d="M2 6.5h12M5.2 1.8v2.2M10.8 1.8v2.2"/></svg>
                <span>${escapeHtml(activePeriodOpt.label)}</span>
              </span>
              <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4.5 6.2L8 9.8l3.5-3.6"/></svg>
            </button>
            <div class="dash-period-popover" id="dash-period-popover" role="listbox" aria-label="选择统计周期">
              <div class="dash-period-grid ${lvl === "week" ? "is-single" : ""}">
                ${periodOpts
                  .map(
                    (o) => `
                  <button type="button" class="dash-period-opt ${o.key === activePeriodKey ? "active" : ""}" data-dash-period-val="${escapeHtml(o.key)}" role="option" aria-selected="${o.key === activePeriodKey ? "true" : "false"}">
                    <span>${escapeHtml(o.label)}</span>
                    ${o.key === activePeriodKey ? `<span>✓</span>` : ""}
                  </button>`
                  )
                  .join("")}
              </div>
            </div>
          </div>`;

    const rs = m.reschedule_analytics || {
      total_events: 0,
      total_affected_tasks: 0,
      total_deferred_by_reschedule: 0,
      total_urgent_inserted: 0,
      total_split_continuations: 0,
      total_interrupted: 0,
      total_early_finished: 0,
      category_breakdown: {},
      events: [],
    };
    const rsCatEntries = Object.entries(rs.category_breakdown || {}).sort((a, b) => b[1] - a[1]);
    const rsEvents = rs.events || [];

    const container = document.getElementById("view-container");
    container.innerHTML = `
      <div class="notion-page-header">
        <div class="notion-page-top">
          <div>
            <div class="notion-page-title-wrap">
              <h1 class="page-title">执行看板</h1>
            </div>
            <p class="page-sub">统计周期：${escapeHtml(m.period_key)}（${escapeHtml(m.date_range.start)} ~ ${escapeHtml(m.date_range.end)}）</p>
          </div>
          <div class="form-row">
            <button class="btn btn-sm" id="btn-dash-go-reviews">前往周期复盘</button>
          </div>
        </div>
      </div>

      <div class="dash-toolbar">
        <div class="notion-tabs" style="margin-bottom:0;border-bottom:none">
          ${["day", "week", "month", "year"]
            .map((l) => `<button class="notion-tab ${state.dashboardLevel === l ? "active" : ""}" data-dash-lvl="${l}">${LEVEL_CN[l]}视图</button>`)
            .join("")}
        </div>
        <div class="dash-period-controls">
          <div class="dash-period-stepper">
            <button type="button" class="dash-step-btn" id="btn-dash-prev" title="上一周期" aria-label="上一周期">
              <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 3.5L5.5 8l4.5 4.5"/></svg>
            </button>
            ${periodPickerHtml}
            <button type="button" class="dash-step-btn" id="btn-dash-next" title="下一周期" aria-label="下一周期">
              <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 3.5L10.5 8 6 12.5"/></svg>
            </button>
          </div>
          <button type="button" class="chip-btn dash-current-btn ${isCurrentPeriod ? "active" : ""}" id="btn-dash-current" ${isCurrentPeriod ? "disabled" : ""} title="回到当前周期">${currentBtnLabel}</button>
        </div>
      </div>

      <div class="grid-4" style="margin-bottom:18px">
        <div class="kpi-card">
          <div class="kpi-label">任务总完成率</div>
          <div class="kpi-value">${m.completion_rate}%</div>
          <div class="kpi-sub">${m.completed_tasks} / ${m.total_tasks} 项任务${m.deferred_done_tasks ? `（含延期完成 ${m.deferred_done_tasks}）` : ""}</div>
          <div class="progress-track"><div class="progress-fill" style="width:${m.completion_rate}%"></div></div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">P0 高优达成率</div>
          <div class="kpi-value" style="color:var(--pill-red-text)">${m.p0_rate}%</div>
          <div class="kpi-sub">${m.p0_completed} / ${m.p0_total} 项 P0</div>
          <div class="progress-track"><div class="progress-fill" style="width:${m.p0_rate}%;background:var(--pill-red-text)"></div></div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">已完成专注时长</div>
          <div class="kpi-value">${(m.focus_minutes / 60).toFixed(1)}h</div>
          <div class="kpi-sub">共 ${m.focus_minutes} 分钟</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">动态重排 / 顺延</div>
          <div class="kpi-value">${rs.total_events} <span style="font-size:13px;font-weight:500;color:var(--text-muted)">次</span></div>
          <div class="kpi-sub">顺延 ${m.deferred_tasks} 项 · 紧急插队 ${rs.total_urgent_inserted} 项</div>
        </div>
      </div>

      <div class="dash-masonry" id="dash-masonry"></div>
    `;

    // Build 6 modular Liquid Glass waterfall cards and pack into shortest-column masonry
    const { trendCardHtml, statusMixCardHtml } = renderTrendPanelParts(m, lvl);
    const deferEntries = Object.entries(m.defer_reasons || {});

    const cardHtmlList = [
      `<div class="card dash-waterfall-card">${trendCardHtml}</div>`,
      `<div class="card dash-waterfall-card">
        <div class="card-header"><h2 class="card-title">优先级达成分布</h2></div>
        ${["P0", "P1", "P2"]
          .map((p) => {
            const info = (m.priority_breakdown && m.priority_breakdown[p]) || { total: 0, done: 0 };
            const pct = info.total ? Math.round((info.done / info.total) * 100) : 0;
            return `
              <div style="margin-bottom:10px">
                <div style="display:flex;justify-content:space-between;font-size:12px">
                  <span><span class="badge badge-${p}">${p}</span> &nbsp;${info.done} / ${info.total}</span>
                  <span style="color:var(--text-muted)">${pct}%</span>
                </div>
                <div class="progress-track"><div class="progress-fill" style="width:${pct}%"></div></div>
              </div>`;
          })
          .join("")}
      </div>`,
      `<div class="card dash-waterfall-card">${statusMixCardHtml}</div>`,
      `<div class="card dash-waterfall-card">
        <div class="card-header">
          <h2 class="card-title">延期原因归因</h2>
          <span class="badge badge-P2">${deferEntries.reduce((a, [, v]) => a + v, 0)} 次</span>
        </div>
        ${
          deferEntries.length
            ? deferEntries
                .map(([k, v]) => `<div class="comment-item" style="display:flex;justify-content:space-between"><span>${escapeHtml(k)}</span><strong>${v} 次</strong></div>`)
                .join("")
            : `<p class="page-sub" style="margin:4px 0 0">本周期暂无延期记录</p>`
        }
      </div>`,
      `<div class="card dash-waterfall-card">
        <div class="card-header">
          <h2 class="card-title">动态重排概览与触发场景</h2>
          <span class="badge badge-draft">累计 ${rs.total_events} 次</span>
        </div>
        <div class="dash-rs-mini-grid">
          <div class="comment-item" style="margin-bottom:0">
            <div class="kpi-label">涉及调整日程</div>
            <div style="font-size:17px;font-weight:700;color:var(--text-strong)">${rs.total_affected_tasks}</div>
          </div>
          <div class="comment-item" style="margin-bottom:0">
            <div class="kpi-label">紧急插入事务</div>
            <div style="font-size:17px;font-weight:700;color:var(--pill-red-text)">${rs.total_urgent_inserted}</div>
          </div>
          <div class="comment-item" style="margin-bottom:0">
            <div class="kpi-label">打断拆分续做</div>
            <div style="font-size:17px;font-weight:700;color:var(--text-strong)">${rs.total_split_continuations}</div>
          </div>
          <div class="comment-item" style="margin-bottom:0">
            <div class="kpi-label">重排顺延 / 提前</div>
            <div style="font-size:17px;font-weight:700;color:var(--text-strong)">${rs.total_deferred_by_reschedule} / ${rs.total_early_finished}</div>
          </div>
        </div>
        <div class="field-label" style="margin-top:14px">重排触发场景分布</div>
        ${
          rsCatEntries.length
            ? rsCatEntries
                .map(([catLabel, cnt]) => {
                  const pct = rs.total_events ? Math.round((cnt / rs.total_events) * 100) : 0;
                  return `
                    <div style="margin-bottom:9px">
                      <div style="display:flex;justify-content:space-between;font-size:12.5px">
                        <span>${escapeHtml(catLabel)}</span>
                        <span style="color:var(--text-muted)">${cnt} 次 (${pct}%)</span>
                      </div>
                      <div class="progress-track"><div class="progress-fill" style="width:${pct}%"></div></div>
                    </div>`;
                })
                .join("")
            : `<p class="page-sub" style="margin:4px 0 0">本周期暂无动态重排记录</p>`
        }
      </div>`,
      `<div class="card dash-waterfall-card">
        <div class="card-header">
          <h2 class="card-title">近期动态重排明细</h2>
          <span class="badge badge-P2">${rsEvents.length} 条</span>
        </div>
        ${
          rsEvents.length
            ? rsEvents
                .slice(0, 8)
                .map(
                  (ev) => `
                  <div class="comment-item">
                    <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:6px;margin-bottom:4px">
                      <div style="display:flex;flex-wrap:wrap;align-items:center;gap:6px">
                        <span class="badge badge-P1">${escapeHtml(ev.category_cn)}</span>
                        <strong style="font-size:12.5px">${escapeHtml(ev.target_date)}</strong>
                        ${ev.window_start ? `<span style="font-size:11.5px;color:var(--text-muted)">${escapeHtml(ev.window_start)}${ev.window_end ? "–" + escapeHtml(ev.window_end) : ""}</span>` : ""}
                      </div>
                      <span style="font-size:11.5px;color:var(--text-muted)">
                        调整 ${ev.kept_count} · 顺延 ${ev.deferred_count}${ev.new_urgent_count ? ` · 紧急 +${ev.new_urgent_count}` : ""}${ev.split_continuation_count ? ` · 拆分 +${ev.split_continuation_count}` : ""}${ev.deleted_count ? ` · 删除 ${ev.deleted_count}` : ""}
                      </span>
                    </div>
                    <div style="font-size:12.5px;color:var(--text-muted)">${escapeHtml(ev.situation)}</div>
                    ${
                      ev.deleted_tasks && ev.deleted_tasks.length
                        ? `<div style="font-size:11.5px;color:var(--danger);margin-top:4px">删除明细：${ev.deleted_tasks.map((d) => `「${escapeHtml(d.title)}」(${escapeHtml(d.delete_reason)})`).join("；")}</div>`
                        : ""
                    }
                  </div>`
                )
                .join("")
            : `<p class="page-sub" style="margin:4px 0 0">本周期尚未应用过动态重排</p>`
        }
      </div>`,
    ];

    const masonryHost = document.getElementById("dash-masonry");
    const tmpWrap = document.createElement("div");
    tmpWrap.innerHTML = cardHtmlList.join("");
    const cardNodes = Array.from(tmpWrap.children);

    const packDashboardMasonry = () => {
      if (!masonryHost || !document.body.contains(masonryHost)) return;
      const colCount = window.innerWidth <= 860 ? 1 : 2;
      masonryHost.innerHTML = "";
      masonryHost.classList.toggle("is-single-col", colCount === 1);
      const cols = [];
      for (let i = 0; i < colCount; i += 1) {
        const col = document.createElement("div");
        col.className = "dash-masonry-col";
        masonryHost.appendChild(col);
        cols.push(col);
      }
      cardNodes.forEach((node) => {
        if (colCount === 1) {
          cols[0].appendChild(node);
          return;
        }
        const targetCol = cols[0].offsetHeight <= cols[1].offsetHeight ? cols[0] : cols[1];
        targetCol.appendChild(node);
      });
    };
    packDashboardMasonry();
    state._repackDashMasonry = packDashboardMasonry;

    document.getElementById("btn-dash-go-reviews").onclick = () => switchView("reviews");
    document.querySelectorAll("[data-dash-lvl]").forEach((btn) => {
      btn.onclick = () => {
        state.dashboardLevel = btn.dataset.dashLvl;
        renderDashboardView();
      };
    });

    if (lvl === "day") {
      window.NotionPickers.mountDatePicker("dash-date-picker-slot", {
        id: "dash-date-picker",
        value: activePeriodKey,
        compact: true,
        onChange: (val) => {
          if (!val) return;
          state.dashboardPeriods.day = val;
          renderDashboardView();
        },
      });
    } else {
      const ddWrap = document.getElementById("dash-period-dropdown");
      const ddTrig = document.getElementById("dash-period-trigger");
      if (ddWrap && ddTrig) {
        const closeDd = () => {
          ddWrap.classList.remove("is-open");
          ddTrig.setAttribute("aria-expanded", "false");
        };
        ddTrig.onclick = (e) => {
          e.stopPropagation();
          const willOpen = !ddWrap.classList.contains("is-open");
          ddWrap.classList.toggle("is-open", willOpen);
          ddTrig.setAttribute("aria-expanded", willOpen ? "true" : "false");
        };
        ddWrap.querySelectorAll("[data-dash-period-val]").forEach((optBtn) => {
          optBtn.onclick = (e) => {
            e.stopPropagation();
            const val = optBtn.dataset.dashPeriodVal;
            closeDd();
            if (!val || val === activePeriodKey) return;
            state.dashboardPeriods[lvl] = val;
            renderDashboardView();
          };
        });
        if (state._dashDdDocClick) {
          document.removeEventListener("click", state._dashDdDocClick);
        }
        state._dashDdDocClick = (e) => {
          if (!ddWrap.contains(e.target)) closeDd();
        };
        document.addEventListener("click", state._dashDdDocClick);
      }
    }

    document.getElementById("btn-dash-prev").onclick = () => {
      state.dashboardPeriods[lvl] = shiftPeriodKey(lvl, activePeriodKey, -1);
      renderDashboardView();
    };
    document.getElementById("btn-dash-next").onclick = () => {
      state.dashboardPeriods[lvl] = shiftPeriodKey(lvl, activePeriodKey, 1);
      renderDashboardView();
    };
    document.getElementById("btn-dash-current").onclick = () => {
      state.dashboardPeriods[lvl] = currentKey;
      renderDashboardView();
    };
  }

  // =========================================================================
  // VIEW 5: PERIODIC REVIEWS (周期复盘)
  // =========================================================================
  function parseReviewMetrics(rev) {
    if (!rev) return {};
    let parsed = {};
    if (rev.metrics_json) {
      if (typeof rev.metrics_json === "string") {
        try {
          parsed = JSON.parse(rev.metrics_json) || {};
        } catch {
          parsed = {};
        }
      } else if (typeof rev.metrics_json === "object") {
        parsed = rev.metrics_json;
      }
    }
    return parsed;
  }

  function extractWritebacksFallback(md) {
    const out = [];
    if (!md) return out;
    const secMatch = md.match(/##\s*[^\n]*自动回写记录[^\n]*\n([\s\S]*?)(?=\n##\s|$)/);
    if (!secMatch) return out;
    const lines = secMatch[1].split("\n");
    for (const raw of lines) {
      const m = raw.match(/^\s*[-*]\s*\*?\*?([^：:*]+?)\*?\*?\s*[：:]\s*(\d+)%\s*(?:→|->|=>)\s*\*?\*?(\d+)%\*?\*?(?:[（(](?:依据[：:])?([^）)]+)[）)])?/);
      if (m) {
        out.push({
          type: "kr",
          title: m[1].trim(),
          old_progress: Number(m[2]),
          new_progress: Number(m[3]),
          evidence: (m[4] || "").trim(),
        });
      }
    }
    return out;
  }

  function extractOkrTableFallback(md) {
    const out = [];
    if (!md) return out;
    const secMatch = md.match(/##\s*[^\n]*OKR[^\n]*评估[^\n]*\n([\s\S]*?)(?=\n##\s|$)/);
    if (!secMatch) return out;
    const rows = secMatch[1].split("\n").filter((l) => l.trim().startsWith("|"));
    for (let i = 2; i < rows.length; i++) {
      const cells = rows[i]
        .trim()
        .replace(/^\|/, "")
        .replace(/\|$/, "")
        .split("|")
        .map((c) => c.trim());
      if (cells.length >= 4) {
        const oldNum = parseInt(cells[2], 10);
        const newNum = parseInt(cells[3], 10);
        if (!Number.isNaN(oldNum) || !Number.isNaN(newNum)) {
          out.push({
            title: cells[0].replace(/\*\*/g, ""),
            weight: cells[1] || "",
            old_progress: Number.isNaN(oldNum) ? 0 : oldNum,
            new_progress: Number.isNaN(newNum) ? (Number.isNaN(oldNum) ? 0 : oldNum) : newNum,
            evidence: cells[4] || "",
          });
        }
      }
    }
    return out;
  }

  function stripReviewOkrSections(md) {
    if (!md) return "";
    let cleaned = String(md);
    // Remove verbose OKR assessment & auto-writeback text sections now rendered as interactive charts
    cleaned = cleaned.replace(/\n*##\s*[^\n]*OKR[^\n]*评估[^\n]*\n[\s\S]*?(?=\n##\s|$)/g, "\n");
    cleaned = cleaned.replace(/\n*##\s*[^\n]*自动回写记录[^\n]*\n[\s\S]*?(?=\n##\s|$)/g, "\n");
    return cleaned.replace(/\n{3,}/g, "\n\n").trim();
  }

  function renderReviewOkrVisuals(rev) {
    const metrics = parseReviewMetrics(rev);
    const activeOkrs = Array.isArray(metrics.active_okrs) ? metrics.active_okrs : [];
    const writebacks =
      Array.isArray(metrics.okr_writebacks) && metrics.okr_writebacks.length
        ? metrics.okr_writebacks
        : Array.isArray(rev.okr_writebacks) && rev.okr_writebacks.length
        ? rev.okr_writebacks
        : extractWritebacksFallback(rev.markdown_content || "");
    const tableFallback = !activeOkrs.length ? extractOkrTableFallback(rev.markdown_content || "") : [];

    if (!activeOkrs.length && !writebacks.length && !tableFallback.length) {
      return { html: "", hasVisual: false };
    }

    const wbByKrId = {};
    const wbByGoalId = {};
    const wbByTitle = {};
    writebacks.forEach((wb) => {
      if (wb.kr_id) wbByKrId[wb.kr_id] = wb;
      if (wb.type === "goal" && wb.goal_id) wbByGoalId[wb.goal_id] = wb;
      if (wb.title) wbByTitle[wb.title.trim()] = wb;
    });

    // Build Objective Evaluation Tiles (sorted DESC by progress) + KR Accordion Items
    const objEntries = [];
    const krItems = [];

    activeOkrs.forEach((g) => {
      const krs = Array.isArray(g.key_results) ? g.key_results : [];
      const oldObjPct = Math.max(0, Math.min(100, Math.round(Number(g.progress || 0))));
      let newObjPct = oldObjPct;

      if (krs.length) {
        let wSum = 0;
        let weightedNew = 0;
        krs.forEach((kr) => {
          const wb = wbByKrId[kr.id] || wbByTitle[(kr.title || "").trim()];
          const oldP = Math.max(0, Math.min(100, Math.round(Number(wb ? wb.old_progress : kr.progress || 0))));
          const newP = Math.max(0, Math.min(100, Math.round(Number(wb ? wb.new_progress : kr.progress || 0))));
          const w = Number(kr.weight || 0) > 0 ? Number(kr.weight) : 100 / krs.length;
          wSum += w;
          weightedNew += w * newP;
          krItems.push({
            objTitle: g.title || "",
            title: kr.title || "关键结果",
            weight: Number(kr.weight || 0) ? `${Math.round(Number(kr.weight))}%` : "",
            oldP,
            newP,
            evidence: wb ? wb.evidence || "" : "",
          });
        });
        if (wSum > 0) newObjPct = Math.max(0, Math.min(100, Math.round(weightedNew / wSum)));
      } else {
        const gwb = wbByGoalId[g.id] || wbByTitle[(g.title || "").trim()];
        if (gwb) newObjPct = Math.max(0, Math.min(100, Math.round(Number(gwb.new_progress || oldObjPct))));
        krItems.push({
          objTitle: "",
          title: g.title || "目标",
          weight: LEVEL_CN[g.level] || "",
          oldP: oldObjPct,
          newP: newObjPct,
          evidence: gwb ? gwb.evidence || "" : "",
        });
      }

      objEntries.push({
        title: g.title || "目标",
        level: LEVEL_CN[g.level] || "目标",
        krCount: krs.length,
        oldObjPct,
        newObjPct,
        delta: newObjPct - oldObjPct,
      });
    });

    if (!krItems.length && tableFallback.length) {
      tableFallback.forEach((row) => {
        krItems.push({
          objTitle: "",
          title: row.title,
          weight: row.weight,
          oldP: Math.max(0, Math.min(100, row.old_progress)),
          newP: Math.max(0, Math.min(100, row.new_progress)),
          evidence: row.evidence,
        });
      });
    }

    // Sort OKR objectives & KRs descending by progress (进展由多到少)
    objEntries.sort((a, b) => b.newObjPct - a.newObjPct || b.delta - a.delta);
    krItems.sort((a, b) => b.newP - a.newP || (b.newP - b.oldP) - (a.newP - a.oldP));

    const DEFAULT_OKR_VISIBLE = 6; // 3 rows × 2 items per row
    const objTilesHtml = objEntries
      .map((obj, idx) => {
        const r = 17;
        const circ = 2 * Math.PI * r;
        const dashOffset = circ * (1 - obj.newObjPct / 100);
        const ringColor = obj.newObjPct >= 80 ? "#30d158" : obj.newObjPct >= 40 ? "var(--blue)" : "#ff9f0a";
        const isExtra = idx >= DEFAULT_OKR_VISIBLE;
        return `
          <div class="rev-okr-tile ${isExtra ? "is-extra hidden" : ""}" title="${escapeHtml(obj.title)} · ${obj.newObjPct}%">
            <div class="rev-tile-ring">
              <svg width="42" height="42" viewBox="0 0 42 42" aria-hidden="true">
                <circle cx="21" cy="21" r="${r}" fill="none" stroke="var(--surface-subtle)" stroke-width="4.2" />
                <circle cx="21" cy="21" r="${r}" fill="none" stroke="${ringColor}" stroke-width="4.2" stroke-linecap="round"
                  stroke-dasharray="${circ.toFixed(1)}" stroke-dashoffset="${dashOffset.toFixed(1)}"
                  transform="rotate(-90 21 21)" />
              </svg>
              <span class="rev-tile-ring-pct">${obj.newObjPct}%</span>
            </div>
            <div class="rev-tile-info">
              <div class="rev-tile-title">${escapeHtml(obj.title)}</div>
              <div class="rev-tile-meta">
                <span>${escapeHtml(obj.level)}</span>
                <span>· ${obj.krCount ? `${obj.krCount} 条 KR` : "单目标"}</span>
                ${obj.delta !== 0 ? `<span class="rev-delta-pill ${obj.delta > 0 ? "up" : "down"}">${obj.delta > 0 ? "+" : ""}${obj.delta}%</span>` : ""}
              </div>
            </div>
          </div>
        `;
      })
      .join("");

    const extraOkrCount = Math.max(0, objEntries.length - DEFAULT_OKR_VISIBLE);
    const avgOkrPct = krItems.length
      ? Math.round(krItems.reduce((acc, x) => acc + x.newP, 0) / krItems.length)
      : 0;

    // Accordion Collapsible Cards for KR Assessment (2 items per row, default 3 rows = 6 items, weight chip in header)
    const DEFAULT_KR_VISIBLE = 6;
    const krAccHtml = krItems
      .map((item, idx) => {
        const delta = item.newP - item.oldP;
        const deltaClass = delta > 0 ? "up" : delta < 0 ? "down" : "flat";
        const deltaText = delta > 0 ? `+${delta}%` : delta < 0 ? `${delta}%` : "持平";
        const baseWidth = Math.min(item.oldP, item.newP);
        const isExtra = idx >= DEFAULT_KR_VISIBLE;
        return `
          <div class="rev-acc-item ${isExtra ? "is-extra hidden" : ""}" data-acc-group="kr" data-acc-idx="${idx}">
            <button type="button" class="rev-acc-header" aria-expanded="false">
              <span class="rev-acc-short-title">${escapeHtml(item.title)}</span>
              <span class="rev-acc-right">
                ${item.weight ? `<span class="rev-kr-weight-chip">权重 ${escapeHtml(item.weight)}</span>` : ""}
                <strong style="color:var(--text-strong)">${item.newP}%</strong>
                ${delta !== 0 ? `<span class="rev-delta-pill ${deltaClass}">${deltaText}</span>` : ""}
                <span class="rev-acc-chevron">▾</span>
              </span>
            </button>
            <div class="rev-acc-body">
              <div class="rev-acc-full-title">${escapeHtml(item.title)}</div>
              <div class="rev-acc-progress-row">
                <span>${item.objTitle ? `所属：${escapeHtml(item.objTitle)}` : ""}</span>
                <span>原进度 ${item.oldP}% → <strong style="color:var(--text-strong)">当前 ${item.newP}%</strong> <span class="rev-delta-pill ${deltaClass}">${deltaText}</span></span>
              </div>
              <div class="rev-slim-bar">
                <span class="rev-bar-old" style="width:${item.oldP}%"></span>
                <span class="rev-bar-new" style="width:${item.newP}%"></span>
                ${delta > 0 ? `<span class="rev-bar-gain" style="left:${baseWidth}%;width:${delta}%"></span>` : ""}
              </div>
              ${item.evidence ? `<div class="rev-acc-evidence">客观依据：${escapeHtml(item.evidence)}</div>` : ""}
            </div>
          </div>
        `;
      })
      .join("");
    const extraKrCount = Math.max(0, krItems.length - DEFAULT_KR_VISIBLE);

    // Accordion Collapsible Cards for Auto-Writeback Changes (default collapsed)
    const wbSorted = [...writebacks].sort(
      (a, b) => Number(b.new_progress || 0) - Number(a.new_progress || 0)
    );
    const wbDeltas = wbSorted.map((wb) => Number(wb.new_progress || 0) - Number(wb.old_progress || 0));
    const avgGain = wbDeltas.length
      ? (wbDeltas.reduce((a, b) => a + b, 0) / wbDeltas.length).toFixed(1)
      : "0";
    const completedWb = wbSorted.filter((wb) => Number(wb.new_progress || 0) >= 100).length;

    const wbAccHtml = wbSorted
      .map((wb, idx) => {
        const oldP = Math.max(0, Math.min(100, Math.round(Number(wb.old_progress || 0))));
        const newP = Math.max(0, Math.min(100, Math.round(Number(wb.new_progress || 0))));
        const delta = newP - oldP;
        const leftPct = Math.min(oldP, newP);
        const spanPct = Math.max(1, Math.abs(newP - oldP));
        const isDown = delta < 0;
        const deltaClass = delta > 0 ? "up" : delta < 0 ? "down" : "flat";
        const deltaText = delta > 0 ? `+${delta}%` : delta < 0 ? `${delta}%` : "0%";
        return `
          <div class="rev-acc-item" data-acc-group="wb" data-acc-idx="${idx}">
            <button type="button" class="rev-acc-header" aria-expanded="false">
              <span class="rev-acc-short-title">${escapeHtml(wb.title || "OKR 项")}</span>
              <span class="rev-acc-right">
                <span>${oldP}% → <strong style="color:var(--text-strong)">${newP}%</strong></span>
                <span class="rev-delta-pill ${deltaClass}">${deltaText}</span>
                <span class="rev-acc-chevron">▾</span>
              </span>
            </button>
            <div class="rev-acc-body">
              <div class="rev-acc-full-title">${escapeHtml(wb.title || "OKR 项")}</div>
              <div class="rev-acc-progress-row">
                <span>当前进度 <strong style="color:var(--text-strong)">${newP}%</strong></span>
                <span>变化：${oldP}% → ${newP}% <span class="rev-delta-pill ${deltaClass}">${deltaText}</span></span>
              </div>
              <div class="rev-wb-axis"><span>0%</span><span>25%</span><span>50%</span><span>75%</span><span>100%</span></div>
              <div class="rev-wb-dumbbell">
                <span class="rev-wb-rail"></span>
                <span class="rev-wb-span ${isDown ? "is-down" : ""}" style="left:${leftPct}%;width:${spanPct}%"></span>
                <span class="rev-wb-dot is-old" style="left:${oldP}%"></span>
                <span class="rev-wb-dot is-new ${isDown ? "is-down" : ""}" style="left:${newP}%"></span>
              </div>
              ${wb.evidence ? `<div class="rev-acc-evidence">回写依据：${escapeHtml(wb.evidence)}</div>` : ""}
            </div>
          </div>
        `;
      })
      .join("");

    const html = `
      <div class="rev-visual-shell">
        ${
          objEntries.length
            ? `
        <div class="rev-okr-section">
          <div class="rev-section-head">
            <div class="rev-section-title">OKR 评估总览（按进展由高到低）</div>
            <div class="rev-chart-kpis">
              <span class="rev-kpi-chip is-blue">共 ${objEntries.length} 项目标</span>
              <span class="rev-kpi-chip">KR 均进度 ${avgOkrPct}%</span>
            </div>
          </div>
          <div class="rev-okr-grid-2col" id="rev-okr-grid">${objTilesHtml}</div>
          ${
            extraOkrCount > 0
              ? `<button type="button" class="rev-okr-more-btn" id="btn-rev-okr-expand" data-expanded="0">展开其余 ${extraOkrCount} 项 OKR 评估 ▾</button>`
              : ""
          }
        </div>`
            : ""
        }

        ${
          krItems.length
            ? `
        <div class="rev-okr-section">
          <div class="rev-section-head">
            <div class="rev-section-title">KR 评估记录</div>
            <span class="rev-kpi-chip">${krItems.length} 项 · 每行 2 项 · 点击展开</span>
          </div>
          <div class="rev-kr-grid-2col" id="rev-kr-grid">${krAccHtml}</div>
          ${
            extraKrCount > 0
              ? `<button type="button" class="rev-okr-more-btn" id="btn-rev-kr-expand" data-expanded="0">展开其余 ${extraKrCount} 项 KR 评估 ▾</button>`
              : ""
          }
        </div>`
            : ""
        }

        <div class="rev-okr-section">
          <div class="rev-section-head">
            <div class="rev-section-title">自动回写变化</div>
            <div class="rev-chart-kpis">
              <span class="rev-kpi-chip ${wbSorted.length ? "is-up" : ""}">回写 ${wbSorted.length} 项${wbSorted.length ? ` · 均增 ${Number(avgGain) >= 0 ? "+" : ""}${avgGain}%` : ""}</span>
              ${completedWb ? `<span class="rev-kpi-chip is-blue">达成 ${completedWb} 项</span>` : ""}
            </div>
          </div>
          ${
            wbSorted.length
              ? `<div class="rev-acc-list">${wbAccHtml}</div>`
              : `<div style="font-size:12.5px;color:var(--text-muted);padding:6px 2px">本周期未触发 OKR/KR 进度自动回写。</div>`
          }
        </div>
      </div>
    `;

    return { html, hasVisual: true };
  }

  function extractReviewBrief30s(activeRev) {
    let metrics = {};
    try {
      metrics = typeof activeRev.metrics_json === "string"
        ? JSON.parse(activeRev.metrics_json || "{}")
        : (activeRev.metrics_json || {});
    } catch {
      metrics = {};
    }
    const b = (metrics && typeof metrics.brief_30s === "object" && metrics.brief_30s) || {};
    const compRate = Number(activeRev.completion_rate || 0);
    const p0Rate = Number(activeRev.p0_rate || 0);
    const completed = Number(activeRev.completed_tasks || 0);
    const total = Number(activeRev.total_tasks || 0);

    let bestWin = String(b.best_win || "").trim();
    if (!bestWin) {
      bestWin = total > 0
        ? `完成 ${completed}/${total} 项日程（总完成率 ${compRate}%，P0 达成率 ${p0Rate}%）`
        : "已建立周期复盘习惯，为下一周期节奏调整提供基准";
    }
    let mainBlocker = String(b.main_blocker || "").trim();
    if (!mainBlocker) {
      const dr = (metrics && metrics.defer_reasons) || {};
      const entries = Object.entries(dr).sort((x, y) => Number(y[1]) - Number(x[1]));
      if (entries.length) {
        mainBlocker = `主要顺延诱因集中在「${entries[0][0]}」（${entries[0][1]} 次）`;
      } else if (Number(metrics.deferred_tasks || 0) > 0) {
        mainBlocker = `本周期共 ${metrics.deferred_tasks} 项日程顺延，单日负载偏紧`;
      } else {
        mainBlocker = "本周期整体推进平稳，未出现明显集中阻塞";
      }
    }
    let nextTinyAction = String(b.next_tiny_action || "").trim();
    if (!nextTinyAction) {
      // Try pulling the first bullet under "五、下周期可执行调整" if present
      const m = /##\s*五、[^\n]*\n([\s\S]*?)(?:\n##\s|$)/.exec(activeRev.markdown_content || "");
      if (m && m[1]) {
        const firstLine = m[1]
          .split("\n")
          .map((l) => l.replace(/^[-*•\d.\s]+/, "").trim())
          .find((l) => l.length >= 6);
        if (firstLine) nextTinyAction = firstLine.slice(0, 60);
      }
      if (!nextTinyAction) {
        nextTinyAction = compRate < 65
          ? "下周期把每日核心任务控制在 2–3 件，并预留 20% 缓冲时段"
          : "继续把最难的 P0 放在上午精力高峰，保持轻量可持续节奏";
      }
    }
    return { best_win: bestWin, main_blocker: mainBlocker, next_tiny_action: nextTinyAction };
  }

  function renderReviewBrief30sHtml(activeRev) {
    if (!activeRev || state.interactionMode !== "agent") return "";
    const brief = extractReviewBrief30s(activeRev);
    return `
      <div class="agent-review-brief-card" id="agent-review-brief-card">
        <div class="agent-review-brief-head">
          <div>
            <div class="agent-draft-kicker">30 秒速览 · 不用硬啃长复盘</div>
            <div class="agent-review-brief-sub">瞄一眼这 3 条就够了，直接带去聊下周计划</div>
          </div>
          <button type="button" class="btn btn-primary btn-sm" id="btn-review-handoff-plan">
            带着这条去聊下周计划 →
          </button>
        </div>
        <div class="agent-review-brief-grid">
          <div class="agent-review-brief-cell">
            <div class="agent-review-brief-label">这段时间做得最好的 1 件事</div>
            <div class="agent-review-brief-val">${escapeHtml(brief.best_win)}</div>
          </div>
          <div class="agent-review-brief-cell">
            <div class="agent-review-brief-label">最拖慢节奏的 1 个原因</div>
            <div class="agent-review-brief-val">${escapeHtml(brief.main_blocker)}</div>
          </div>
          <div class="agent-review-brief-cell is-action">
            <div class="agent-review-brief-label">下周期只需微调的 1 个小动作</div>
            <div class="agent-review-brief-val">${escapeHtml(brief.next_tiny_action)}</div>
          </div>
        </div>
      </div>
    `;
  }

  function renderReviewDetailHtml(activeRev) {
    if (!activeRev) {
      return `<div class="empty-state">点左边的一份复盘就能看详情，或者点右上角让助手帮你总结一份新的</div>`;
    }
    const isChartMode = state.reviewDisplayMode !== "text";
    const okrVisual = isChartMode ? renderReviewOkrVisuals(activeRev) : { html: "", hasVisual: false };
    const brief30sHtml = renderReviewBrief30sHtml(activeRev);
    const displayMd =
      isChartMode && okrVisual.hasVisual
        ? stripReviewOkrSections(activeRev.markdown_content || "")
        : activeRev.markdown_content || "";
    return `
      <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:12px;padding-bottom:12px;margin-bottom:16px;border-bottom:1px solid var(--border)">
        <div style="min-width:0;flex:1">
          <div style="font-size:18px;font-weight:700;color:var(--text-strong)">${escapeHtml(activeRev.title)}</div>
          <div style="font-size:12px;color:var(--text-muted);margin-top:4px">
            ${LEVEL_CN[activeRev.level]} · ${escapeHtml(activeRev.period_key)} · 完成率 ${activeRev.completion_rate}% · P0 ${activeRev.p0_rate}% ${activeRev.notion_page_id ? "· Notion 已归档" : ""}
          </div>
        </div>
        <div class="form-row" style="gap:8px">
          <div class="apple-segmented" role="tablist" aria-label="复盘展示模式">
            <button type="button" class="apple-seg-btn ${isChartMode ? "active" : ""}" data-rev-mode="chart">图表模式</button>
            <button type="button" class="apple-seg-btn ${!isChartMode ? "active" : ""}" data-rev-mode="text">纯文本</button>
          </div>
          <button class="btn btn-danger btn-sm" id="btn-del-review" data-rev-id="${activeRev.id}">废弃复盘</button>
        </div>
      </div>
      ${brief30sHtml}
      ${isChartMode ? okrVisual.html : ""}
      <div class="md-body">${renderMarkdown(displayMd)}</div>
    `;
  }

  function bindReviewDetailEvents(activeRev) {
    const pane = document.getElementById("review-detail-pane");
    if (!pane) return;

    const handoffBtn = document.getElementById("btn-review-handoff-plan");
    if (handoffBtn && activeRev) {
      handoffBtn.onclick = () => {
        const brief = extractReviewBrief30s(activeRev);
        state.agentShowClassicSubView.drafts = false;
        state.agentPendingSeedPrompt = {
          module: "drafts",
          level: "week",
          periodKey: defaultPeriodForAgentLevel("week"),
          prompt: `我刚看完上一周期（${activeRev.period_key}）的 30 秒速览：\n- 做得最好的 1 件事：${brief.best_win}\n- 最拖慢节奏的原因：${brief.main_blocker}\n- 这次只想微调的 1 个小动作：${brief.next_tiny_action}\n\n顺着这个方向，帮我排一下下周计划吧（给我硬核、普通、休闲三档挑挑）。`,
        };
        switchView("drafts");
      };
    }

    pane.querySelectorAll("[data-rev-mode]").forEach((btn) => {
      btn.onclick = () => {
        const nextMode = btn.dataset.revMode === "text" ? "text" : "chart";
        if (state.reviewDisplayMode === nextMode) return;
        state.reviewDisplayMode = nextMode;
        swapPanePreservingScroll(pane, () => {
          pane.innerHTML = renderReviewDetailHtml(activeRev);
          bindReviewDetailEvents(activeRev);
        });
      };
    });

    const expandOkrBtn = document.getElementById("btn-rev-okr-expand");
    if (expandOkrBtn) {
      expandOkrBtn.onclick = () => {
        const expanded = expandOkrBtn.dataset.expanded === "1";
        const nextExp = !expanded;
        expandOkrBtn.dataset.expanded = nextExp ? "1" : "0";
        expandOkrBtn.classList.toggle("is-sticky-bottom", nextExp);
        document.querySelectorAll("#rev-okr-grid .rev-okr-tile.is-extra").forEach((el) => {
          el.classList.toggle("hidden", !nextExp);
        });
        const extraCnt = document.querySelectorAll("#rev-okr-grid .rev-okr-tile.is-extra").length;
        expandOkrBtn.textContent = nextExp ? "收起多余 OKR 评估 ▴" : `展开其余 ${extraCnt} 项 OKR 评估 ▾`;
      };
    }

    const expandKrBtn = document.getElementById("btn-rev-kr-expand");
    if (expandKrBtn) {
      expandKrBtn.onclick = () => {
        const expanded = expandKrBtn.dataset.expanded === "1";
        const nextExp = !expanded;
        expandKrBtn.dataset.expanded = nextExp ? "1" : "0";
        expandKrBtn.classList.toggle("is-sticky-bottom", nextExp);
        document.querySelectorAll("#rev-kr-grid .rev-acc-item.is-extra").forEach((el) => {
          el.classList.toggle("hidden", !nextExp);
        });
        const extraCnt = document.querySelectorAll("#rev-kr-grid .rev-acc-item.is-extra").length;
        expandKrBtn.textContent = nextExp ? "收起多余 KR 评估 ▴" : `展开其余 ${extraCnt} 项 KR 评估 ▾`;
      };
    }

    pane.querySelectorAll(".rev-acc-item .rev-acc-header").forEach((hdr) => {
      hdr.onclick = () => {
        const item = hdr.closest(".rev-acc-item");
        if (!item) return;
        const group = item.dataset.accGroup;
        const willOpen = !item.classList.contains("is-open");
        pane.querySelectorAll(`.rev-acc-item[data-acc-group="${group}"]`).forEach((sib) => {
          sib.classList.remove("is-open");
          const b = sib.querySelector(".rev-acc-header");
          if (b) b.setAttribute("aria-expanded", "false");
        });
        if (willOpen) {
          item.classList.add("is-open");
          hdr.setAttribute("aria-expanded", "true");
        }
      };
    });

    const delRevBtn = document.getElementById("btn-del-review");
    if (delRevBtn) {
      delRevBtn.onclick = async () => {
        const ok = await showConfirmDialog({
          title: "确认废弃该周期复盘？",
          message: activeRev ? `复盘报告「${activeRev.title}」将被移入废弃箱。` : "该复盘报告将被移入废弃箱。",
          detail: "废弃数据默认保留 14 天，期间可前往「系统设置 → 废弃箱」随时一键还原，超期后系统将自动清理。",
          confirmText: "确认废弃",
          danger: true,
        });
        if (!ok) return;
        try {
          const res = await request(`/api/reviews/${delRevBtn.dataset.revId}`, { method: "DELETE" });
          const days = (res && res.retention_days) || 14;
          if (state.activeReviewId === delRevBtn.dataset.revId) state.activeReviewId = null;
          toast(`复盘报告已废弃（可在「设置 → 废弃箱」还原，${days} 天后自动清理）`, "success");
          renderReviewsView();
        } catch (err) { toast(err.message, "error"); }
      };
    }
  }

  async function renderReviewsView(navCtx = null) {
    const seq = navCtx ? navCtx.navSeq : state._navSeq;
    const signal = navCtx ? navCtx.signal : undefined;
    const revRes = await request("/api/reviews", signal ? { signal } : {});
    if (isNavStale({ navSeq: seq }, "reviews")) return;
    state.reviews = revRes.reviews || [];
    const activeRev = state.reviews.find((r) => r.id === state.activeReviewId) || state.reviews[0] || null;
    if (activeRev) state.activeReviewId = activeRev.id;

    const container = document.getElementById("view-container");
    container.innerHTML = `
      <div class="notion-page-header">
        <div class="notion-page-top">
          <div>
            <div class="notion-page-title-wrap">
              <h1 class="page-title">周期复盘</h1>
            </div>
            <p class="page-sub">客观数据化周 / 月 / 年复盘报告，支持图表与纯文本双模式切换查看</p>
          </div>
          <div class="form-row">
            <button class="btn btn-ghost btn-sm" id="btn-go-review-sched">自动复盘定时</button>
            <button class="btn btn-sm" data-gen-rev="week">生成本周复盘</button>
            <button class="btn btn-sm" data-gen-rev="month">生成本月复盘</button>
            <button class="btn btn-primary btn-sm" data-gen-rev="year">生成本年复盘</button>
          </div>
        </div>
      </div>

      <div id="reviews-latest-job-slot" class="latest-job-slot"></div>

      <div class="split-layout">
        <div class="draft-list-pane glass-panel">
          <div class="field-label" style="margin-bottom:8px">历史复盘 (${state.reviews.length})</div>
          ${
            state.reviews.length === 0
              ? `<div class="empty-state" style="padding:24px 8px">暂无复盘报告，点击右上角即可生成周/月/年客观复盘</div>`
              : state.reviews
                  .map(
                    (r) => `
                <div class="draft-card-item ${activeRev && r.id === activeRev.id ? "active" : ""}" data-rev-id="${r.id}">
                  <div style="font-weight:500;font-size:13.5px;color:var(--text-strong)">${escapeHtml(r.title)}</div>
                  <div style="display:flex;gap:6px;align-items:center;font-size:11.5px;color:var(--text-muted);margin-top:3px">
                    <span>${LEVEL_CN[r.level]} · ${escapeHtml(r.period_key)}</span>
                    <span>· 完成 ${r.completion_rate}%</span>
                  </div>
                </div>`
                  )
                  .join("")
          }
        </div>
        <div class="glass-panel review-detail-pane" id="review-detail-pane">
          ${renderReviewDetailHtml(activeRev)}
        </div>
      </div>
    `;

    bindReviewDetailEvents(activeRev);

    document.getElementById("btn-go-review-sched").onclick = () => {
      state.settingsTab = "schedule";
      switchView("settings");
    };
    renderLatestAiJobBanner("reviews");

    document.querySelectorAll(".draft-card-item[data-rev-id]").forEach((el) => {
      el.onclick = () => {
        const targetId = el.dataset.revId;
        if (targetId === state.activeReviewId) return;
        const targetRev = state.reviews.find((r) => r.id === targetId);
        if (!targetRev) return;
        state.activeReviewId = targetId;
        document.querySelectorAll(".draft-card-item[data-rev-id]").forEach((item) => {
          item.classList.toggle("active", item.dataset.revId === targetId);
        });
        const detailPane = document.getElementById("review-detail-pane");
        if (detailPane) {
          swapPanePreservingScroll(detailPane, () => {
            detailPane.innerHTML = renderReviewDetailHtml(targetRev);
            bindReviewDetailEvents(targetRev);
          });
        }
      };
    });
    document.querySelectorAll("[data-gen-rev]").forEach((btn) => {
      btn.onclick = async () => {
        const lvl = btn.dataset.genRev;
        btn.disabled = true;
        const oldText = btn.textContent;
        btn.textContent = "提交中…";
        try {
          const res = await request("/api/reviews/generate-async", {
            method: "POST",
            body: JSON.stringify({ level: lvl }),
          });
          if (res.job) {
            state.prevReviewJobStatusMap[res.job.id] = res.job.status || "pending";
            state.reviewJobs = [res.job, ...(state.reviewJobs || []).filter((x) => x.id !== res.job.id)];
          }
          renderLatestAiJobBanner("reviews");
          toast("已提交后台生成复盘，当前页实时展示最新进度，历史可在「AI 队列」查看", "success");
          await pollExtractionJobs(true);
          startExtractionPolling();
        } catch (err) {
          toast(err.message, "error");
        } finally {
          btn.disabled = false;
          btn.textContent = oldText;
        }
      };
    });
  }

  function renderTrendPanelParts(m, lvl) {
    const trend = m.trend || [];
    const activeTasks = (m.tasks || []).filter((t) => t.status !== "cancelled");

    // Aggregate per-day focus minutes & status counts from active tasks
    const dailyFocusMap = {};
    const statusCounts = {
      done: 0,
      deferred_done: 0,
      in_progress: 0,
      todo: 0,
      deferred: 0,
      interrupted: 0,
    };
    activeTasks.forEach((t) => {
      const st = t.status || "todo";
      if (statusCounts[st] !== undefined) statusCounts[st] += 1;
      const dkey = t.scheduled_date;
      if (dkey && (st === "done" || st === "deferred_done")) {
        dailyFocusMap[dkey] = (dailyFocusMap[dkey] || 0) + Number(t.duration_minutes || 0);
      }
    });

    const headerHtml = `
      <div class="card-header" style="margin-bottom:10px">
        <h2 class="card-title">每日完成趋势</h2>
        <div class="trend-legend">
          <span class="trend-legend-item"><i class="tl-swatch tl-swatch-done"></i>已完成</span>
          <span class="trend-legend-item"><i class="tl-swatch tl-swatch-total"></i>总排期</span>
          ${trend.length >= 2 ? `<span class="trend-legend-item"><i class="tl-swatch tl-swatch-rate"></i>完成率</span>` : ""}
        </div>
      </div>
    `;

    if (!trend.length && !activeTasks.length) {
      return {
        trendCardHtml: `${headerHtml}<div class="empty-state" style="padding:28px 16px">该周期暂无日程趋势数据</div>`,
        statusMixCardHtml: `<div class="card-header"><h2 class="card-title">执行状态构成与明细</h2></div><p class="page-sub" style="margin:4px 0 0">本周期暂无有效日程数据</p>`,
      };
    }

    const chartSvg = renderTrendChartSvg(trend, dailyFocusMap);

    // Build 4 compact insight pills
    let kpiItems = [];
    if (lvl === "day") {
      kpiItems = [
        { label: "按时完成", value: `${statusCounts.done} 项`, tone: "green" },
        { label: "延期完成", value: `${statusCounts.deferred_done} 项`, tone: "purple" },
        { label: "待办 / 进行中", value: `${statusCounts.todo + statusCounts.in_progress} 项`, tone: "blue" },
        { label: "打断 / 顺延", value: `${statusCounts.interrupted + statusCounts.deferred} 项`, tone: statusCounts.interrupted + statusCounts.deferred > 0 ? "amber" : "neutral" },
      ];
    } else {
      const activeDays = Math.max(1, trend.length);
      const totalDone = trend.reduce((acc, d) => acc + Number(d.done || 0), 0);
      const avgDone = (totalDone / activeDays).toFixed(1);
      const totalFocusMins = Object.values(dailyFocusMap).reduce((acc, v) => acc + v, 0);
      const avgFocusH = (totalFocusMins / activeDays / 60).toFixed(1);
      const highDays = trend.filter((d) => d.total > 0 && d.done / d.total >= 0.8).length;
      const bestDay = trend.reduce((best, d) => {
        const r = d.total ? d.done / d.total : 0;
        const br = best && best.total ? best.done / best.total : -1;
        if (r > br || (r === br && d.done > (best ? best.done : -1))) return d;
        return best;
      }, null);
      const bestLabel = bestDay
        ? `${bestDay.date.slice(5)} · ${bestDay.total ? Math.round((bestDay.done / bestDay.total) * 100) : 0}%`
        : "--";
      kpiItems = [
        { label: "日均完成", value: `${avgDone} 项`, tone: "blue" },
        { label: "日均专注", value: `${avgFocusH}h`, tone: "neutral" },
        { label: "最佳执行日", value: bestLabel, tone: "green" },
        { label: "高达成天数", value: `${highDays}/${trend.length} 天`, tone: highDays >= Math.ceil(trend.length * 0.6) ? "green" : "amber" },
      ];
    }

    const kpiStripHtml = `
      <div class="trend-kpi-strip" style="margin-bottom:0">
        ${kpiItems
          .map(
            (item) => `
          <div class="trend-kpi-pill">
            <span class="trend-kpi-label">${escapeHtml(item.label)}</span>
            <strong class="trend-kpi-val trend-tone-${item.tone}">${escapeHtml(item.value)}</strong>
          </div>`
          )
          .join("")}
      </div>
    `;

    // Status composition bar (Apple macOS storage-bar inspired)
    const totalCount = Math.max(1, activeTasks.length);
    const mixDefs = [
      { key: "done", label: "按时完成", color: "var(--success)" },
      { key: "deferred_done", label: "延期完成", color: "var(--pill-purple-text)" },
      { key: "in_progress", label: "进行中", color: "var(--blue)" },
      { key: "todo", label: "待开始", color: "var(--border-strong)" },
      { key: "deferred", label: "已顺延", color: "var(--pill-amber-text)" },
      { key: "interrupted", label: "已打断", color: "var(--danger)" },
    ];
    const mixActive = mixDefs
      .map((def) => ({
        ...def,
        count: statusCounts[def.key] || 0,
        pct: Math.round(((statusCounts[def.key] || 0) / totalCount) * 100),
      }))
      .filter((x) => x.count > 0);

    const statusMixHtml = mixActive.length
      ? `
      <div class="status-mix-section" style="padding-top:0;border-top:none">
        <div class="status-mix-bar" role="img" aria-label="任务状态占比">
          ${mixActive
            .map(
              (seg) => `<span class="status-mix-seg" style="width:${Math.max(3, (seg.count / totalCount) * 100)}%;background:${seg.color}" title="${seg.label}：${seg.count} 项 (${seg.pct}%)"></span>`
            )
            .join("")}
        </div>
        <div class="status-mix-legend">
          ${mixActive
            .map(
              (seg) => `<span class="status-mix-chip"><i style="background:${seg.color}"></i>${seg.label} <strong>${seg.count}</strong></span>`
            )
            .join("")}
        </div>
      </div>`
      : "";

    // Breakdown list: recent daily breakdown (week/month/year) OR time-of-day breakdown (day)
    let breakdownHtml = "";
    if (lvl === "day") {
      const buckets = [
        { key: "morning", label: "上午 · 00:00–12:00", total: 0, done: 0, mins: 0 },
        { key: "afternoon", label: "下午 · 12:00–18:00", total: 0, done: 0, mins: 0 },
        { key: "evening", label: "晚间 · 18:00–24:00", total: 0, done: 0, mins: 0 },
        { key: "allday", label: "全天 / 未定时", total: 0, done: 0, mins: 0 },
      ];
      activeTasks.forEach((t) => {
        const st = t.start_time || "";
        let b = buckets[3];
        if (st && /^\d{2}:\d{2}/.test(st)) {
          const hr = Number(st.slice(0, 2));
          if (hr < 12) b = buckets[0];
          else if (hr < 18) b = buckets[1];
          else b = buckets[2];
        }
        b.total += 1;
        if (t.status === "done" || t.status === "deferred_done") {
          b.done += 1;
          b.mins += Number(t.duration_minutes || 0);
        }
      });
      const nonEmpty = buckets.filter((b) => b.total > 0);
      if (nonEmpty.length) {
        breakdownHtml = `
          <div class="trend-breakdown-wrap">
            <div class="field-label" style="margin-bottom:8px">当日时段执行分布</div>
            <div class="trend-breakdown-list">
              ${nonEmpty
                .map((b) => {
                  const pct = Math.round((b.done / b.total) * 100);
                  const tone = pct >= 85 ? "green" : pct >= 50 ? "blue" : "amber";
                  return `
                    <div class="trend-day-row">
                      <span class="trend-day-date">${escapeHtml(b.label)}</span>
                      <div class="trend-day-bar"><div class="trend-day-bar-fill trend-fill-${tone}" style="width:${pct}%"></div></div>
                      <span class="trend-day-meta">${b.mins ? `${(b.mins / 60).toFixed(1)}h` : "—"}</span>
                      <span class="trend-day-count">${b.done}/${b.total}</span>
                      <span class="trend-day-pct trend-tone-${tone}">${pct}%</span>
                    </div>`;
                })
                .join("")}
            </div>
          </div>`;
      }
    } else if (trend.length) {
      const weekdays = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
      const recentDays = trend.slice(-6).reverse();
      breakdownHtml = `
        <div class="trend-breakdown-wrap">
          <div class="field-label" style="margin-bottom:8px">近期每日执行明细${trend.length > 6 ? `（近 6 个活跃日）` : ""}</div>
          <div class="trend-breakdown-list">
            ${recentDays
              .map((d) => {
                const pct = d.total ? Math.round((d.done / d.total) * 100) : 0;
                const mins = dailyFocusMap[d.date] || 0;
                const dt = new Date(`${d.date}T00:00:00`);
                const wd = Number.isNaN(dt.getTime()) ? "" : weekdays[dt.getDay()];
                const tone = pct >= 80 ? "green" : pct >= 50 ? "blue" : "amber";
                return `
                  <div class="trend-day-row">
                    <span class="trend-day-date">${escapeHtml(d.date.slice(5))} <small>${wd}</small></span>
                    <div class="trend-day-bar"><div class="trend-day-bar-fill trend-fill-${tone}" style="width:${pct}%"></div></div>
                    <span class="trend-day-meta">${mins ? `${(mins / 60).toFixed(1)}h` : "0h"}</span>
                    <span class="trend-day-count">${d.done}/${d.total}</span>
                    <span class="trend-day-pct trend-tone-${tone}">${pct}%</span>
                  </div>`;
              })
              .join("")}
          </div>
        </div>`;
    }

    return {
      trendCardHtml: `${headerHtml}${chartSvg}${kpiStripHtml}`,
      statusMixCardHtml: `
        <div class="card-header">
          <h2 class="card-title">执行状态构成与明细</h2>
          <span class="badge badge-P2">共 ${activeTasks.length} 项</span>
        </div>
        ${statusMixHtml}${breakdownHtml}`,
    };
  }

  function renderTrendChartSvg(trend, dailyFocusMap = {}) {
    if (!trend.length) return `<div class="empty-state">该周期暂无日程趋势数据</div>`;
    const slice = trend.slice(-14);
    const maxVal = Math.max(1, ...slice.map((d) => d.total));
    const width = 460;
    const height = 176;
    const padLeft = 24;
    const padRight = 10;
    const padTop = 20;
    const chartBottom = 144;
    const chartH = chartBottom - padTop;
    const plotW = width - padLeft - padRight;
    const barSlot = plotW / slice.length;
    const showTopValues = slice.length <= 10;

    // Reference gridlines (0%, 50%, 100% of maxVal)
    const midVal = Math.round(maxVal / 2);
    const gridLevels = [
      { y: padTop, label: String(maxVal) },
      { y: padTop + chartH / 2, label: midVal > 0 && midVal < maxVal ? String(midVal) : "" },
      { y: chartBottom, label: "0" },
    ];
    const gridSvg = gridLevels
      .map(
        (g) => `
        <line x1="${padLeft}" y1="${g.y}" x2="${width - padRight}" y2="${g.y}" stroke="var(--border-secondary)" stroke-width="1" stroke-dasharray="${g.y === chartBottom ? "" : "3 3"}" />
        ${g.label ? `<text x="${padLeft - 5}" y="${g.y + 3}" text-anchor="end" font-size="9.5" fill="var(--text-faint)">${g.label}</text>` : ""}
      `
      )
      .join("");

    const ratePoints = [];
    const bars = slice
      .map((d, i) => {
        const bw = Math.min(34, Math.max(10, barSlot * 0.56));
        const cx = padLeft + i * barSlot + barSlot / 2;
        const x = cx - bw / 2;
        const hTotal = Math.max(3, (d.total / maxVal) * chartH);
        const hDone = d.done > 0 ? Math.max(3, (d.done / maxVal) * chartH) : 0;
        const pct = d.total ? Math.round((d.done / d.total) * 100) : 0;
        const rateY = chartBottom - (pct / 100) * chartH;
        ratePoints.push({ x: cx, y: rateY, pct, date: d.date });
        const focusH = ((dailyFocusMap[d.date] || 0) / 60).toFixed(1);
        const label = d.date.slice(5);
        const tip = `${d.date}：已完成 ${d.done}/${d.total} 项（${pct}%）· 专注 ${focusH}h`;
        return `
          <g class="trend-bar-group">
            <title>${escapeHtml(tip)}</title>
            <rect x="${x}" y="${chartBottom - hTotal}" width="${bw}" height="${hTotal}" rx="4" fill="var(--surface-active)" />
            ${hDone > 0 ? `<rect x="${x}" y="${chartBottom - hDone}" width="${bw}" height="${hDone}" rx="4" fill="var(--blue)" />` : ""}
            ${showTopValues ? `<text x="${cx}" y="${Math.max(11, chartBottom - hTotal - 5)}" text-anchor="middle" font-size="9.5" font-weight="600" fill="var(--text-muted)">${d.done}/${d.total}</text>` : ""}
            <text x="${cx}" y="164" text-anchor="middle" font-size="10" fill="var(--text-faint)">${escapeHtml(label)}</text>
          </g>
        `;
      })
      .join("");

    let rateLineSvg = "";
    if (ratePoints.length >= 2) {
      const ptsStr = ratePoints.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ");
      const dots = ratePoints
        .map(
          (p) => `<circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="3" fill="var(--success)" stroke="var(--surface)" stroke-width="1.5"><title>${escapeHtml(p.date)} 完成率 ${p.pct}%</title></circle>`
        )
        .join("");
      rateLineSvg = `<polyline points="${ptsStr}" fill="none" stroke="var(--success)" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" opacity="0.88" />${dots}`;
    }

    return `<svg viewBox="0 0 ${width} ${height}" class="trend-chart-svg" style="width:100%;height:auto;display:block">${gridSvg}${bars}${rateLineSvg}</svg>`;
  }

  // =========================================================================
  // VIEW 5: SYSTEM SETTINGS (系统设置 — 整合模型、主题、个人信息与工作区配置)
  // =========================================================================
  async function renderActiveSettingsTabContent() {
    if (state.settingsTab === "logs" && !isCurrentUserAdmin()) {
      state.settingsTab = "models";
    }
    if (state.settingsTab === "models") renderModelsSettingsTab();
    else if (state.settingsTab === "appearance") renderAppearanceSettingsTab();
    else if (state.settingsTab === "profile") await renderProfileSettingsTab();
    else if (state.settingsTab === "notion") await renderNotionSettingsTab();
    else if (state.settingsTab === "schedule") renderScheduleSettingsTab();
    else if (state.settingsTab === "notifications") renderNotificationsSettingsTab();
    else if (state.settingsTab === "security") await renderSecuritySettingsTab();
    else if (state.settingsTab === "backup_export") await renderBackupExportSettingsTab();
    else if (state.settingsTab === "trash") await renderTrashSettingsTab();
    else if (state.settingsTab === "logs") await renderLogsSettingsTab();
    else renderGeneralSettingsTab();
  }

  async function renderSettingsView(navCtx = null) {
    const seq = navCtx ? navCtx.navSeq : state._navSeq;
    const prevTabs = document.getElementById("settings-tabs-bar");
    const prevScrollLeft = prevTabs ? prevTabs.scrollLeft : 0;
    if (!state._globalStatusLoaded) {
      await refreshGlobalStatus({ skipMe: Boolean(state.userProfile), deferJobs: true });
      if (isNavStale({ navSeq: seq }, "settings")) return;
    } else {
      // Render Settings instantly from loaded state, refresh quietly in background
      refreshGlobalStatus({ skipMe: Boolean(state.userProfile), deferJobs: true }).catch(() => null);
    }
    const isAdmin = isCurrentUserAdmin();
    if (state.settingsTab === "logs" && !isAdmin) {
      state.settingsTab = "models";
    }
    const container = document.getElementById("view-container");
    container.innerHTML = `
      <div class="notion-page-header">
        <div class="notion-page-top">
          <div>
            <div class="notion-page-title-wrap">
              <h1 class="page-title">系统设置</h1>
            </div>
            <p class="page-sub">统一管理 AI 模型、主题外观、个人信息、生态联动（Notion / Obsidian / 苹果日历）、安全加密与备份导出${isAdmin ? "及运行日志" : ""}</p>
          </div>
        </div>
      </div>

      <div class="notion-tabs" id="settings-tabs-bar">
        <button type="button" class="notion-tab ${state.settingsTab === "models" ? "active" : ""}" data-stab="models">AI 模型管理</button>
        <button type="button" class="notion-tab ${state.settingsTab === "appearance" ? "active" : ""}" data-stab="appearance">主题与外观</button>
        <button type="button" class="notion-tab ${state.settingsTab === "profile" ? "active" : ""}" data-stab="profile">个人信息</button>
        <button type="button" class="notion-tab ${state.settingsTab === "notion" ? "active" : ""}" data-stab="notion">生态联动</button>
        <button type="button" class="notion-tab ${state.settingsTab === "schedule" ? "active" : ""}" data-stab="schedule">定时规划与复盘</button>
        <button type="button" class="notion-tab ${state.settingsTab === "notifications" ? "active" : ""}" data-stab="notifications">双端推送提醒</button>
        <button type="button" class="notion-tab ${state.settingsTab === "security" ? "active" : ""}" data-stab="security">安全与加密</button>
        <button type="button" class="notion-tab ${state.settingsTab === "backup_export" ? "active" : ""}" data-stab="backup_export">备份与导出</button>
        <button type="button" class="notion-tab ${state.settingsTab === "trash" ? "active" : ""}" data-stab="trash">废弃箱</button>
        ${isAdmin ? `<button type="button" class="notion-tab ${state.settingsTab === "logs" ? "active" : ""}" data-stab="logs">运行日志</button>` : ""}
        <button type="button" class="notion-tab ${state.settingsTab === "general" ? "active" : ""}" data-stab="general">作息与同步</button>
      </div>

      <div id="settings-body"></div>
    `;

    const tabsBar = document.getElementById("settings-tabs-bar");
    if (tabsBar && prevScrollLeft > 0) {
      tabsBar.scrollLeft = prevScrollLeft;
    }

    document.querySelectorAll("[data-stab]").forEach((btn) => {
      btn.onclick = async () => {
        const nextTab = btn.dataset.stab;
        if (!nextTab || nextTab === state.settingsTab) return;
        state.settingsTab = nextTab;
        document.querySelectorAll("#settings-tabs-bar [data-stab]").forEach((b) => {
          b.classList.toggle("active", b.dataset.stab === nextTab);
        });
        if (btn.scrollIntoView) {
          btn.scrollIntoView({ behavior: "smooth", inline: "nearest", block: "nearest" });
        }
        await renderActiveSettingsTabContent();
      };
    });

    await renderActiveSettingsTabContent();
  }

  async function openTrashDetailModal(entityType, entityId, onMutated) {
    openModal(`
      <div class="card-header">
        <h2 class="card-title">废弃详情</h2>
        ${CLOSE_ICON_BTN}
      </div>
      <div id="trash-detail-body"><div class="empty-state" style="padding:24px">加载详情中…</div></div>
    `, { closeOnBackdrop: true, wide: true });
    document.getElementById("m-close").onclick = closeModal;

    let detail = null;
    try {
      detail = await request(`/api/trash/${encodeURIComponent(entityType)}/${encodeURIComponent(entityId)}`);
    } catch (err) {
      const host = document.getElementById("trash-detail-body");
      if (host) host.innerHTML = `<div class="notion-callout yellow"><div class="callout-content">${escapeHtml(err.message)}</div></div>`;
      return;
    }

    const host = document.getElementById("trash-detail-body");
    if (!host) return;
    const rec = detail.record || {};
    let contentHtml = "";

    if (entityType === "task") {
      const timeStr = [rec.scheduled_date || "", rec.start_time && rec.end_time ? `${rec.start_time}–${rec.end_time}` : rec.start_time || ""].filter(Boolean).join(" ");
      contentHtml = `
        <div class="wizard-draft-preview">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:6px">
            <span class="badge badge-${escapeHtml(rec.priority || "P1")}">${escapeHtml(rec.priority || "P1")}</span>
            <span class="badge badge-P2">${escapeHtml(TASK_STATUS_CN[rec.status] || rec.status || "")}</span>
            ${timeStr ? `<span style="font-size:12px;color:var(--text-muted)">${escapeHtml(timeStr)}</span>` : ""}
          </div>
          <div class="wizard-draft-obj">${escapeHtml(rec.title || "")}</div>
          ${rec.description ? `<div style="font-size:13px;color:var(--text);margin-top:8px;line-height:1.6;white-space:pre-wrap">${escapeHtml(rec.description)}</div>` : ""}
          ${rec.progress_note ? `<div style="font-size:12.5px;color:var(--text-muted);margin-top:8px;padding-top:8px;border-top:1px dashed var(--border)"><strong>进展记录：</strong>${escapeHtml(rec.progress_note)}</div>` : ""}
          ${rec.defer_reason ? `<div style="font-size:12.5px;color:var(--text-muted);margin-top:6px"><strong>顺延/变更原因：</strong>${escapeHtml(rec.defer_reason)}</div>` : ""}
        </div>`;
    } else if (entityType === "goal") {
      const krs = detail.key_results || [];
      contentHtml = `
        <div class="wizard-draft-preview">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:6px">
            <span class="badge badge-draft">${escapeHtml(LEVEL_CN[rec.level] || rec.level)} · ${escapeHtml(rec.period_key || "")}</span>
            <span class="badge badge-P2">当前进度 ${rec.progress || 0}%</span>
            ${rec.tag ? `<span class="kr-tag-chip">${escapeHtml(rec.tag)}</span>` : ""}
          </div>
          <div class="wizard-draft-obj">${escapeHtml(rec.title || "")}</div>
          ${rec.description ? `<div style="font-size:12.5px;color:var(--text-muted);margin-top:6px;line-height:1.55">${escapeHtml(rec.description)}</div>` : ""}
          ${
            krs.length
              ? `<div class="wizard-kr-list">
                  ${krs
                    .map(
                      (kr, idx) => `
                    <div class="wizard-kr-item">
                      <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap">
                        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
                          <span class="kr-index">KR${idx + 1}</span>
                          <strong>${escapeHtml(kr.title)}</strong>
                          <span class="kr-weight-tag">权重 ${kr.weight}%</span>
                          ${kr.tag ? `<span class="kr-tag-chip">${escapeHtml(kr.tag)}</span>` : ""}
                        </div>
                        <span style="font-size:12px;font-weight:600;color:var(--text-strong)">${kr.progress || 0}%</span>
                      </div>
                      ${kr.metric_name ? `<div style="font-size:12px;color:var(--text-muted);margin-top:4px">指标：${escapeHtml(kr.metric_name)}</div>` : ""}
                      ${kr.criteria ? `<div style="font-size:12px;color:var(--text-muted);margin-top:2px">标准：${escapeHtml(kr.criteria)}</div>` : ""}
                    </div>`
                    )
                    .join("")}
                </div>`
              : `<div style="font-size:12.5px;color:var(--text-muted);margin-top:8px">该目标暂无关键结果（KR）。</div>`
          }
        </div>`;
    } else if (entityType === "draft") {
      const lv = detail.latest_version || null;
      const md = (lv && lv.markdown_content) || "";
      contentHtml = `
        <div class="wizard-draft-preview" style="margin-bottom:12px">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:6px">
            <span class="badge badge-draft">${escapeHtml(LEVEL_CN[rec.level] || rec.level)}计划 · ${escapeHtml(rec.period_key || "")}</span>
            <span class="badge badge-P2">v${rec.current_version || 1}</span>
            ${lv && lv.model_used ? `<span class="badge badge-P2">${escapeHtml(lv.model_used)}</span>` : ""}
          </div>
          <div class="wizard-draft-obj">${escapeHtml(rec.title || "")}</div>
          ${lv && lv.summary ? `<div style="font-size:12.5px;color:var(--text-muted);margin-top:6px;line-height:1.55">${escapeHtml(lv.summary)}</div>` : ""}
        </div>
        ${md ? `<div class="md-body" style="max-height:360px;overflow-y:auto;padding:12px 14px;border:1px solid var(--border);border-radius:12px;background:var(--surface)">${renderMarkdown(md)}</div>` : `<div class="empty-state" style="padding:18px">暂无正文内容</div>`}`;
    } else if (entityType === "review") {
      contentHtml = `
        <div class="wizard-draft-preview" style="margin-bottom:12px">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:6px">
            <span class="badge badge-draft">${escapeHtml(LEVEL_CN[rec.level] || rec.level)}复盘 · ${escapeHtml(rec.period_key || "")}</span>
            <span class="badge badge-P2">完成率 ${rec.completion_rate || 0}% · P0 ${rec.p0_rate || 0}%</span>
          </div>
          <div class="wizard-draft-obj">${escapeHtml(rec.title || "")}</div>
        </div>
        <div class="md-body" style="max-height:360px;overflow-y:auto;padding:12px 14px;border:1px solid var(--border);border-radius:12px;background:var(--surface)">${renderMarkdown(rec.markdown_content || "暂无正文内容")}</div>`;
    } else if (entityType === "tag") {
      const linked = detail.linked_krs || [];
      contentHtml = `
        <div class="wizard-draft-preview">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:6px">
            <span class="badge badge-draft">${escapeHtml(rec.year_key || "")} 年目标标签</span>
            <span class="badge badge-P2">关联 ${linked.length} 条活跃 KR</span>
          </div>
          <div class="wizard-draft-obj">${escapeHtml(rec.name || "")}</div>
          ${
            linked.length
              ? `<div class="wizard-kr-list">
                  ${linked
                    .map(
                      (k) => `
                    <div class="wizard-kr-item">
                      <div style="display:flex;align-items:center;justify-content:space-between;gap:8px">
                        <strong>${escapeHtml(k.title)}</strong>
                        <span style="font-size:12px;color:var(--text-muted)">${k.progress || 0}%</span>
                      </div>
                      <div style="font-size:11.5px;color:var(--text-muted);margin-top:3px">${escapeHtml(LEVEL_CN[k.level] || k.level)} · ${escapeHtml(k.period_key || "")} · ${escapeHtml(k.goal_title || "")}</div>
                    </div>`
                    )
                    .join("")}
                </div>`
              : `<div style="font-size:12.5px;color:var(--text-muted);margin-top:8px">当前无关联活跃 KR。</div>`
          }
        </div>`;
    }

    host.innerHTML = `
      <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-bottom:12px;font-size:12px;color:var(--text-muted)">
        <span>类型：<strong>${escapeHtml(detail.entity_label)}</strong> · 废弃于 ${escapeHtml(String(detail.deleted_at || "").slice(0, 16).replace("T", " "))}</span>
        <span class="badge badge-P1">剩余 ${detail.days_left} 天自动清理</span>
      </div>
      ${contentHtml}
      <div class="form-row" style="justify-content:flex-end;margin-top:16px;padding-top:12px;border-top:1px solid var(--border)">
        <button type="button" class="btn btn-sm" id="td-close">关闭</button>
        <button type="button" class="btn btn-danger btn-sm" id="td-purge">彻底删除</button>
        <button type="button" class="btn btn-primary btn-sm" id="td-restore">一键还原</button>
      </div>
    `;

    document.getElementById("td-close").onclick = closeModal;
    document.getElementById("td-restore").onclick = async () => {
      try {
        await request("/api/trash/restore", {
          method: "POST",
          body: JSON.stringify({ entity_type: entityType, id: entityId }),
        });
        state._goalsFetchedAt = 0;
        closeModal();
        toast("已成功还原该记录", "success");
        if (onMutated) await onMutated();
      } catch (err) { toast(err.message, "error"); }
    };
    document.getElementById("td-purge").onclick = async () => {
      const ok = await showConfirmDialog({
        title: "确认彻底删除该记录？",
        message: "彻底删除后该记录将从数据库永久移除。",
        detail: "此操作不可撤销，请确认不再需要还原。",
        confirmText: "彻底删除",
        danger: true,
      });
      if (!ok) return;
      try {
        await request("/api/trash/purge", {
          method: "POST",
          body: JSON.stringify({ entity_type: entityType, id: entityId }),
        });
        closeModal();
        toast("已彻底删除该记录");
        if (onMutated) await onMutated();
      } catch (err) { toast(err.message, "error"); }
    };
  }

  async function renderTrashWorkspaceInto(mountEl, navCtx = null) {
    if (!mountEl) return;
    mountEl.innerHTML = `<div class="card"><div class="empty-state">加载废弃箱数据中…</div></div>`;
    let activeType = state._trashFilter || "all";
    let data = null;

    async function loadAndRender() {
      try {
        const qs = activeType && activeType !== "all" ? `?entity_type=${encodeURIComponent(activeType)}` : "";
        const reqOpts = navCtx && navCtx.signal ? { signal: navCtx.signal } : {};
        data = await request(`/api/trash${qs}`, reqOpts);
      } catch (err) {
        if (err && err.name === "AbortError") return;
        mountEl.innerHTML = `<div class="notion-callout yellow"><div class="callout-content">${escapeHtml(err.message)}</div></div>`;
        return;
      }

      const items = data.items || [];
      const counts = data.counts || { all: 0, task: 0, goal: 0, draft: 0, review: 0, tag: 0 };
      const retentionDays = data.retention_days || 14;
      const filterTabs = [
        { k: "all", label: `全部 (${counts.all || 0})` },
        { k: "task", label: `日程任务 (${counts.task || 0})` },
        { k: "goal", label: `OKR 目标 (${counts.goal || 0})` },
        { k: "draft", label: `计划草案 (${counts.draft || 0})` },
        { k: "review", label: `周期复盘 (${counts.review || 0})` },
        { k: "tag", label: `目标标签 (${counts.tag || 0})` },
      ];

      mountEl.innerHTML = `
        <div class="card" style="margin-bottom:16px">
          <div class="card-header">
            <h2 class="card-title">废弃保留策略（防误删回收站）</h2>
            <span class="badge badge-draft">当前保留 ${retentionDays} 天</span>
          </div>
          <p class="page-sub" style="margin:0 0 12px">系统中废弃的日程任务、OKR 目标、计划草案、周期复盘与目标标签都会暂存至废弃箱；点击任意条目可查看完整详情，在保留期内随时可一键还原，超过保留期将由后台定时自动彻底清理。</p>
          <div class="form-row" style="justify-content:space-between">
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
              <span style="font-size:13px;color:var(--text-muted)">废弃态保留天数</span>
              <input id="trash-ret-days" type="number" min="1" max="90" class="input" value="${retentionDays}" style="width:92px;text-align:center" />
              <span style="font-size:12.5px;color:var(--text-muted)">天（默认 14 天，支持 1–90 天）</span>
              <button type="button" class="btn btn-primary btn-sm" id="btn-save-trash-ret">保存设置</button>
            </div>
            ${counts.all > 0 ? `<button type="button" class="btn btn-danger btn-sm" id="btn-purge-all-trash">清空废弃箱 (${counts.all})</button>` : ""}
          </div>
        </div>

        <div class="card">
          <div class="card-header">
            <h2 class="card-title">已废弃记录</h2>
            <div class="form-row" style="gap:6px">
              ${filterTabs
                .map((t) => `<button type="button" class="chip-btn ${activeType === t.k ? "active" : ""}" data-trash-filter="${t.k}">${escapeHtml(t.label)}</button>`)
                .join("")}
            </div>
          </div>
          ${
            !items.length
              ? `<div class="empty-state" style="padding:28px 12px">当前分类下暂无废弃记录</div>`
              : `<div style="display:flex;flex-direction:column;gap:8px">
                  ${items
                    .map(
                      (it) => `
                    <div class="trash-item-row" data-trash-open-type="${escapeHtml(it.entity_type)}" data-trash-open-id="${escapeHtml(it.id)}" title="点击查看完整详情">
                      <div class="trash-item-main">
                        <div style="display:flex;align-items:center;gap:7px;flex-wrap:wrap">
                          <span class="badge badge-P2">${escapeHtml(it.entity_label)}</span>
                          <span class="trash-item-title">${escapeHtml(it.title)}</span>
                        </div>
                        <div class="trash-item-meta">
                          <span>${escapeHtml(it.meta || "")}</span>
                          <span>· 废弃于 ${escapeHtml(String(it.deleted_at || "").slice(0, 16).replace("T", " "))}</span>
                          <span style="color:var(--text-strong);font-weight:550">· 剩余 ${it.days_left} 天自动清理</span>
                        </div>
                      </div>
                      <div class="form-row" style="gap:6px">
                        <button type="button" class="btn btn-ghost btn-sm btn-trash-view" data-etype="${escapeHtml(it.entity_type)}" data-eid="${escapeHtml(it.id)}">查看详情</button>
                        <button type="button" class="btn btn-primary btn-sm btn-trash-restore" data-etype="${escapeHtml(it.entity_type)}" data-eid="${escapeHtml(it.id)}">还原</button>
                        <button type="button" class="btn btn-danger btn-sm btn-trash-purge" data-etype="${escapeHtml(it.entity_type)}" data-eid="${escapeHtml(it.id)}">彻底删除</button>
                      </div>
                    </div>`
                    )
                    .join("")}
                </div>`
          }
        </div>
      `;

      document.getElementById("btn-save-trash-ret").onclick = async () => {
        const val = Math.max(1, Math.min(90, Number(document.getElementById("trash-ret-days").value || 14)));
        try {
          const res = await request("/api/trash/settings", {
            method: "PUT",
            body: JSON.stringify({ retention_days: val }),
          });
          toast(`已将废弃态保留时间设为 ${res.retention_days} 天`, "success");
          await loadAndRender();
        } catch (err) { toast(err.message, "error"); }
      };

      const purgeAllBtn = document.getElementById("btn-purge-all-trash");
      if (purgeAllBtn) {
        purgeAllBtn.onclick = async () => {
          const ok = await showConfirmDialog({
            title: "确认清空废弃箱？",
            message: `将永久删除废弃箱中的全部 ${counts.all} 条记录。`,
            detail: "此操作不可撤销，清空后数据无法再还原。",
            confirmText: "永久清空",
            danger: true,
          });
          if (!ok) return;
          try {
            const res = await request("/api/trash/purge", {
              method: "POST",
              body: JSON.stringify({ purge_all: true }),
            });
            toast(`已彻底清理 ${res.purged_count || 0} 条废弃记录`, "success");
            await loadAndRender();
          } catch (err) { toast(err.message, "error"); }
        };
      }

      mountEl.querySelectorAll("[data-trash-filter]").forEach((btn) => {
        btn.onclick = () => {
          activeType = btn.dataset.trashFilter;
          state._trashFilter = activeType;
          loadAndRender();
        };
      });

      mountEl.querySelectorAll(".trash-item-row").forEach((row) => {
        row.onclick = (e) => {
          if (e.target.closest("button")) return;
          openTrashDetailModal(row.dataset.trashOpenType, row.dataset.trashOpenId, loadAndRender);
        };
      });

      mountEl.querySelectorAll(".btn-trash-view").forEach((btn) => {
        btn.onclick = (e) => {
          e.stopPropagation();
          openTrashDetailModal(btn.dataset.etype, btn.dataset.eid, loadAndRender);
        };
      });

      mountEl.querySelectorAll(".btn-trash-restore").forEach((btn) => {
        btn.onclick = async (e) => {
          e.stopPropagation();
          btn.disabled = true;
          try {
            await request("/api/trash/restore", {
              method: "POST",
              body: JSON.stringify({ entity_type: btn.dataset.etype, id: btn.dataset.eid }),
            });
            state._goalsFetchedAt = 0;
            toast("已成功还原该记录", "success");
            await loadAndRender();
          } catch (err) {
            toast(err.message, "error");
            btn.disabled = false;
          }
        };
      });

      mountEl.querySelectorAll(".btn-trash-purge").forEach((btn) => {
        btn.onclick = async (e) => {
          e.stopPropagation();
          const ok = await showConfirmDialog({
            title: "确认彻底删除该记录？",
            message: "彻底删除后该记录将从数据库永久移除。",
            detail: "此操作不可撤销，请确认不再需要还原。",
            confirmText: "彻底删除",
            danger: true,
          });
          if (!ok) return;
          btn.disabled = true;
          try {
            await request("/api/trash/purge", {
              method: "POST",
              body: JSON.stringify({ entity_type: btn.dataset.etype, id: btn.dataset.eid }),
            });
            toast("已彻底删除该记录");
            await loadAndRender();
          } catch (err) {
            toast(err.message, "error");
            btn.disabled = false;
          }
        };
      });
    }

    await loadAndRender();
  }

  async function renderTrashView(navCtx = null) {
    const container = document.getElementById("view-container");
    container.innerHTML = `
      <div class="notion-page-header">
        <div class="notion-page-top">
          <div>
            <div class="notion-page-title-wrap">
              <h1 class="page-title">废弃箱</h1>
            </div>
            <p class="page-sub">查看已废弃的日程、目标、草案、复盘与标签详情，支持保留期内一键还原或彻底清理</p>
          </div>
        </div>
      </div>
      <div id="trash-view-body"></div>
    `;
    await renderTrashWorkspaceInto(document.getElementById("trash-view-body"), navCtx);
  }

  async function renderTrashSettingsTab() {
    await renderTrashWorkspaceInto(document.getElementById("settings-body"));
  }

  function renderAppearanceSettingsTab() {
    const body = document.getElementById("settings-body");
    const appCfg = (state.appSettings && state.appSettings.appearance_config) || {};
    const curMode = state.themeMode || appCfg.theme_mode || "system";
    const curBgEffect = state.bgEffect || appCfg.bg_effect || "stars";
    const curInteractionMode = state.interactionMode || appCfg.interaction_mode || "traditional";
    const curOpacity = Number.isFinite(state.glassOpacity)
      ? state.glassOpacity
      : Number(appCfg.liquid_glass_opacity ?? 0.58);
    const pct = Math.round(curOpacity * 100);
    const sysDark = _sysDarkMq && _sysDarkMq.matches;

    body.innerHTML = `
      <div class="card" style="margin-bottom:18px">
        <div class="card-header">
          <h2 class="card-title">交互模式切换</h2>
          <span class="badge badge-approved" id="interaction-mode-badge">${curInteractionMode === "agent" ? "对话模式" : "传统模式"}</span>
        </div>
        <p class="page-sub" style="margin:0 0 14px">
          可随时在顶部导航或此处自由切换工作方式，两套模式共享同一份目标、计划与日程数据。
        </p>
        <div class="bg-effect-grid">
          <button type="button" class="theme-mode-card ${curInteractionMode === "traditional" ? "active" : ""}" data-settings-interaction="traditional">
            <div class="theme-mode-name">传统工作台模式</div>
            <div class="theme-mode-desc">经典表单与面板视图 · 适合习惯自己动手微调每一条 OKR、草案和日程</div>
          </button>
          <button type="button" class="theme-mode-card ${curInteractionMode === "agent" ? "active" : ""}" data-settings-interaction="agent">
            <div class="theme-mode-name">对话引导模式（Agent）</div>
            <div class="theme-mode-desc">像跟搭档聊天一样轻松规划 · 做选择题定目标、右下角悬浮球调日程、30 秒看懂复盘</div>
          </button>
        </div>
      </div>

      <div class="card" style="margin-bottom:18px">
        <div class="card-header">
          <h2 class="card-title">动态背景主题与交互特效</h2>
          <span class="badge badge-approved" id="bg-effect-badge">${curBgEffect === "snow" ? "下雪主题" : "✦ 星星主题"}</span>
        </div>
        <p class="page-sub" style="margin:0 0 14px">
          星星与雪花会在模块容器顶部浅浅堆叠一层；堆叠满载时自动滑落（星星带流光拖尾、雪花慢悠悠飘落），在系统中打字输入时会触发轻颤与小幅度跃起。
        </p>
        <div class="bg-effect-grid">
          <button type="button" class="theme-mode-card ${curBgEffect === "stars" ? "active" : ""}" data-bg-effect="stars">
            <div class="theme-mode-name">✦ 星星主题</div>
            <div class="theme-mode-desc">浅金星辰随今日完成率点亮 · 满载带拖尾自由滑落</div>
          </button>
          <button type="button" class="theme-mode-card ${curBgEffect === "snow" ? "active" : ""}" data-bg-effect="snow">
            <div class="theme-mode-name">下雪主题</div>
            <div class="theme-mode-desc">冬日晶莹飘雪与轻霜檐雪 · 满载慢悠悠飘落</div>
          </button>
        </div>
        <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-top:14px;padding-top:12px;border-top:1px solid var(--border)">
          <div>
            <div style="font-size:13px;font-weight:600;color:var(--text-strong)">粒子动态效果</div>
            <div style="font-size:12px;color:var(--text-muted);margin-top:2px">开启后呈现飘落、堆叠与输入轻颤；切换为静态可省电并自动遵循系统「减弱动态效果」设置</div>
          </div>
          <div class="apple-segmented" role="group" aria-label="粒子动态效果开关">
            <button type="button" class="apple-seg-btn ${localStorage.getItem("clotho_bg_motion") !== "static" ? "active" : ""}" data-bg-motion="on">动态飘落</button>
            <button type="button" class="apple-seg-btn ${localStorage.getItem("clotho_bg_motion") === "static" ? "active" : ""}" data-bg-motion="static">静态省电</button>
          </div>
        </div>
      </div>

      <div class="card" style="margin-bottom:18px">
        <div class="card-header">
          <h2 class="card-title">主题模式</h2>
          <span class="badge badge-draft">当前系统偏好：${sysDark ? "深色" : "浅色"}</span>
        </div>
        <p class="page-sub" style="margin:0 0 14px">选择浅色、深色或自动跟随操作系统外观实时切换。</p>
        <div class="theme-mode-grid">
          <button type="button" class="theme-mode-card ${curMode === "light" ? "active" : ""}" data-theme-choice="light">
            <div class="theme-preview-swatch swatch-light">
              <span class="swatch-dot"></span><span class="swatch-bar"></span>
            </div>
            <div class="theme-mode-name">浅色模式</div>
            <div class="theme-mode-desc">纯净白底 + 灵动粒子</div>
          </button>
          <button type="button" class="theme-mode-card ${curMode === "dark" ? "active" : ""}" data-theme-choice="dark">
            <div class="theme-preview-swatch swatch-dark">
              <span class="swatch-dot"></span><span class="swatch-bar"></span>
            </div>
            <div class="theme-mode-name">深色模式</div>
            <div class="theme-mode-desc">深邃黑底 + 灵动粒子</div>
          </button>
          <button type="button" class="theme-mode-card ${curMode === "system" ? "active" : ""}" data-theme-choice="system">
            <div class="theme-preview-swatch swatch-system">
              <span class="swatch-dot"></span><span class="swatch-bar"></span>
            </div>
            <div class="theme-mode-name">跟随系统</div>
            <div class="theme-mode-desc">随 macOS / iOS 自动切换</div>
          </button>
        </div>
      </div>

      <div class="card">
        <div class="card-header">
          <h2 class="card-title">Liquid Glass 液态玻璃透明度</h2>
          <span class="badge badge-approved" id="glass-opacity-badge">${pct}% 不透明度</span>
        </div>
        <p class="page-sub" style="margin:0 0 14px">滑动滑块可实时预览全站导航栏、顶部胶囊与内容容器的通透程度（数值越低越通透，越高越偏磨砂实体）。</p>

        <div class="glass-slider-row">
          <span class="glass-slider-end">极通透 15%</span>
          <input type="range" id="glass-opacity-range" class="glass-range-input" min="15" max="95" step="1" value="${pct}" />
          <span class="glass-slider-end">柔和磨砂 95%</span>
        </div>

        <div class="quick-chips" style="margin-top:12px;margin-bottom:16px">
          <span style="font-size:12px;color:var(--text-faint);align-self:center;margin-right:4px">推荐预设：</span>
          <button type="button" class="chip-btn glass-preset-btn ${Math.abs(pct - 35) <= 2 ? "active" : ""}" data-glass-pct="35">通透轻盈 (35%)</button>
          <button type="button" class="chip-btn glass-preset-btn ${Math.abs(pct - 58) <= 2 ? "active" : ""}" data-glass-pct="58">标准液态玻璃 (58%)</button>
          <button type="button" class="chip-btn glass-preset-btn ${Math.abs(pct - 78) <= 2 ? "active" : ""}" data-glass-pct="78">高对比磨砂 (78%)</button>
        </div>

        <div class="form-row" style="justify-content:flex-end">
          <button type="button" class="btn btn-sm" id="btn-reset-appearance">恢复默认</button>
          <button type="button" class="btn btn-primary btn-sm" id="btn-save-appearance">保存主题与外观设置</button>
        </div>
      </div>
    `;

    let draftMode = curMode;
    let draftBgEffect = curBgEffect;
    let draftInteractionMode = curInteractionMode;
    let draftOpacity = curOpacity;
    const slider = document.getElementById("glass-opacity-range");
    const badge = document.getElementById("glass-opacity-badge");
    const bgBadge = document.getElementById("bg-effect-badge");
    const interactionBadge = document.getElementById("interaction-mode-badge");

    body.querySelectorAll("[data-settings-interaction]").forEach((btn) => {
      btn.onclick = () => {
        draftInteractionMode = btn.dataset.settingsInteraction === "agent" ? "agent" : "traditional";
        body.querySelectorAll("[data-settings-interaction]").forEach((el) =>
          el.classList.toggle("active", el.dataset.settingsInteraction === draftInteractionMode)
        );
        if (interactionBadge) interactionBadge.textContent = draftInteractionMode === "agent" ? "对话模式" : "传统模式";
        setInteractionMode(draftInteractionMode, { persist: true, rerender: false });
      };
    });

    const syncPresetBtns = (valPct) => {
      body.querySelectorAll(".glass-preset-btn").forEach((b) => {
        b.classList.toggle("active", Math.abs(Number(b.dataset.glassPct) - valPct) <= 2);
      });
    };

    body.querySelectorAll("[data-bg-motion]").forEach((btn) => {
      btn.onclick = () => {
        const enableMotion = btn.dataset.bgMotion !== "static";
        body.querySelectorAll("[data-bg-motion]").forEach((el) =>
          el.classList.toggle("active", (el.dataset.bgMotion !== "static") === enableMotion)
        );
        if (window.ClothoStarfield && typeof window.ClothoStarfield.setMotionEnabled === "function") {
          window.ClothoStarfield.setMotionEnabled(enableMotion);
        }
        toast(enableMotion ? "已开启动态粒子飘落效果" : "已切换为静态省电背景", "info");
      };
    });

    body.querySelectorAll("[data-bg-effect]").forEach((btn) => {
      btn.onclick = () => {
        draftBgEffect = btn.dataset.bgEffect === "snow" ? "snow" : "stars";
        body.querySelectorAll("[data-bg-effect]").forEach((el) => el.classList.toggle("active", el.dataset.bgEffect === draftBgEffect));
        if (bgBadge) bgBadge.textContent = draftBgEffect === "snow" ? "下雪主题" : "✦ 星星主题";
        applyBackgroundEffect(draftBgEffect);
        // Immediately sync local state & persist to backend so reopening Settings never reverts!
        if (!state.appSettings) state.appSettings = {};
        state.appSettings.appearance_config = Object.assign({}, state.appSettings.appearance_config || {}, {
          theme_mode: draftMode,
          liquid_glass_opacity: draftOpacity,
          bg_effect: draftBgEffect,
          interaction_mode: draftInteractionMode,
        });
        if (state.userProfile) {
          request("/api/settings", {
            method: "PUT",
            body: JSON.stringify({
              appearance_config: {
                theme_mode: draftMode,
                liquid_glass_opacity: draftOpacity,
                bg_effect: draftBgEffect,
                interaction_mode: draftInteractionMode,
              },
            }),
          }).catch(() => null);
        }
      };
    });

    body.querySelectorAll("[data-theme-choice]").forEach((btn) => {
      btn.onclick = () => {
        draftMode = btn.dataset.themeChoice;
        body.querySelectorAll("[data-theme-choice]").forEach((el) => el.classList.toggle("active", el.dataset.themeChoice === draftMode));
        applyThemeMode(draftMode, { animate: true });
        if (!state.appSettings) state.appSettings = {};
        state.appSettings.appearance_config = Object.assign({}, state.appSettings.appearance_config || {}, {
          theme_mode: draftMode,
          liquid_glass_opacity: draftOpacity,
          bg_effect: draftBgEffect,
          interaction_mode: draftInteractionMode,
        });
        if (state.userProfile) {
          request("/api/settings", {
            method: "PUT",
            body: JSON.stringify({
              appearance_config: {
                theme_mode: draftMode,
                liquid_glass_opacity: draftOpacity,
                bg_effect: draftBgEffect,
                interaction_mode: draftInteractionMode,
              },
            }),
          }).catch(() => null);
        }
      };
    });

    slider.oninput = () => {
      const p = Number(slider.value);
      draftOpacity = Number((p / 100).toFixed(2));
      badge.textContent = `${p}% 不透明度`;
      syncPresetBtns(p);
      applyLiquidGlassOpacity(draftOpacity);
    };

    body.querySelectorAll(".glass-preset-btn").forEach((btn) => {
      btn.onclick = () => {
        const p = Number(btn.dataset.glassPct);
        slider.value = String(p);
        draftOpacity = Number((p / 100).toFixed(2));
        badge.textContent = `${p}% 不透明度`;
        syncPresetBtns(p);
        applyLiquidGlassOpacity(draftOpacity);
      };
    });

    document.getElementById("btn-reset-appearance").onclick = () => {
      draftMode = "system";
      draftBgEffect = "stars";
      draftOpacity = 0.58;
      slider.value = "58";
      badge.textContent = "58% 不透明度";
      if (bgBadge) bgBadge.textContent = "✦ 星星主题";
      syncPresetBtns(58);
      body.querySelectorAll("[data-theme-choice]").forEach((el) => el.classList.toggle("active", el.dataset.themeChoice === "system"));
      body.querySelectorAll("[data-bg-effect]").forEach((el) => el.classList.toggle("active", el.dataset.bgEffect === "stars"));
      applyThemeMode("system", { animate: true });
      applyBackgroundEffect("stars");
      applyLiquidGlassOpacity(0.58);
    };

    document.getElementById("btn-save-appearance").onclick = async () => {
      try {
        await request("/api/settings", {
          method: "PUT",
          body: JSON.stringify({
            appearance_config: {
              theme_mode: draftMode,
              liquid_glass_opacity: draftOpacity,
              bg_effect: draftBgEffect,
              interaction_mode: draftInteractionMode,
            },
          }),
        });
        toast("主题背景、明暗模式与液态玻璃设置已保存", "success");
        await refreshGlobalStatus({ skipMe: true, deferJobs: true });
      } catch (err) {
        toast(err.message, "error");
      }
    };
  }

  async function renderProfileSettingsTab() {
    const meRes = await request("/api/auth/me").catch(() => null);
    const p = (meRes && meRes.profile) || state.userProfile || {
      username: "owner",
      display_name: "Clotho Owner",
      email: "",
      bio: "",
      avatar_url: "",
      avatar_color: "#007AFF",
      role: "owner",
    };
    state.userProfile = p;
    renderTopbarUserPill();

    const palette = ["#007AFF", "#34C759", "#AF52DE", "#FF9500", "#FF3B30", "#5856D6", "#00C7BE", "#1D1D1F"];
    const emojis = ["✦", "🚀", "🎯", "⚡", "🦊", "🐱", "🌿", "💎"];
    const hasImg = (p.avatar_url || "").startsWith("data:image/") || /^https?:\/\//i.test(p.avatar_url || "");

    const body = document.getElementById("settings-body");
    body.innerHTML = `
      <div class="grid-2 dash-mid-grid" style="margin-bottom:18px">
        <div class="card">
          <div class="card-header">
            <h2 class="card-title">个人资料与头像</h2>
            <button type="button" class="btn btn-danger btn-sm" id="btn-profile-logout">退出登录</button>
          </div>

          <div class="profile-avatar-editor">
            <div class="profile-avatar-large" id="prof-avatar-preview" style="background:${hasImg ? "transparent" : escapeHtml(p.avatar_color || "#007AFF")}">
              ${renderAvatarInnerHtml(p, 72)}
            </div>
            <div class="profile-avatar-controls">
              <div class="form-row" style="margin-bottom:8px">
                <label class="btn btn-sm" for="prof-avatar-file" style="cursor:pointer">上传本地头像</label>
                <input id="prof-avatar-file" type="file" accept="image/*" class="hidden" />
                <button type="button" class="btn btn-ghost btn-sm" id="prof-avatar-clear">使用文字首字母</button>
              </div>
              <div class="profile-swatch-row" style="margin-bottom:6px">
                ${palette
                  .map(
                    (c) => `<button type="button" class="color-swatch-btn ${(p.avatar_color || "#007AFF").toLowerCase() === c.toLowerCase() ? "active" : ""}" data-av-color="${c}" style="background:${c}" title="选择头像底色 ${c}"></button>`
                  )
                  .join("")}
              </div>
              <div class="profile-swatch-row">
                ${emojis
                  .map(
                    (em) => `<button type="button" class="emoji-swatch-btn ${p.avatar_url === em ? "active" : ""}" data-av-emoji="${em}" title="使用 ${em} 头像">${em === "✦" ? FOUR_POINT_STAR_SVG(14) : em}</button>`
                  )
                  .join("")}
              </div>
            </div>
          </div>

          <div class="form-row form-row-fields" style="margin-top:16px">
            <div class="form-group">
              <label class="field-label">用户名（登录账号）*</label>
              <input id="prof-username" class="input" value="${escapeHtml(p.username || "")}" placeholder="2–32 位中英文、数字或下划线" />
            </div>
            <div class="form-group">
              <label class="field-label">显示昵称（右上角展示）</label>
              <input id="prof-display-name" class="input" value="${escapeHtml(p.display_name || "")}" placeholder="你的称呼" />
            </div>
          </div>

          <div class="form-group">
            <label class="field-label">邮箱</label>
            <input id="prof-email" type="email" class="input" value="${escapeHtml(p.email || "")}" placeholder="you@example.com" />
          </div>

          <div class="form-group">
            <label class="field-label">个人简介</label>
            <textarea id="prof-bio" class="textarea" placeholder="写一句话描述你的当前阶段目标或工作风格…">${escapeHtml(p.bio || "")}</textarea>
          </div>

          <div class="form-row" style="justify-content:flex-end">
            <button type="button" class="btn btn-primary" id="btn-save-profile">保存个人信息</button>
          </div>
        </div>

        <div class="card">
          <div class="card-header"><h2 class="card-title">账号安全 · 修改登录密码</h2></div>
          <p class="page-sub" style="margin:0 0 14px">修改当前个人账号的登录密码，立即生效。</p>
          <div class="form-group">
            <label class="field-label">当前密码</label>
            <input id="pw-current" type="password" class="input" placeholder="输入当前登录密码" autocomplete="current-password" />
          </div>
          <div class="form-group">
            <label class="field-label">新密码</label>
            <input id="pw-new" type="password" class="input" placeholder="至少 4 位字符" autocomplete="new-password" />
          </div>
          <div class="form-group">
            <label class="field-label">确认新密码</label>
            <input id="pw-new2" type="password" class="input" placeholder="再次输入新密码" autocomplete="new-password" />
          </div>
          <div class="form-row" style="justify-content:flex-end">
            <button type="button" class="btn btn-primary btn-sm" id="btn-change-password">更新密码</button>
          </div>
        </div>
      </div>
    `;

    let draftAvatarUrl = p.avatar_url || "";
    let draftAvatarColor = p.avatar_color || "#007AFF";

    const refreshPreview = () => {
      const box = document.getElementById("prof-avatar-preview");
      const nameVal = document.getElementById("prof-display-name").value.trim() || document.getElementById("prof-username").value.trim() || "C";
      const isImg = draftAvatarUrl.startsWith("data:image/") || /^https?:\/\//i.test(draftAvatarUrl);
      box.style.background = isImg ? "transparent" : draftAvatarColor;
      box.innerHTML = renderAvatarInnerHtml({ avatar_url: draftAvatarUrl, display_name: nameVal, username: nameVal }, 72);
    };

    document.getElementById("prof-display-name").oninput = refreshPreview;
    document.getElementById("prof-username").oninput = refreshPreview;

    document.getElementById("prof-avatar-file").onchange = (e) => {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        const img = new Image();
        img.onload = () => {
          const canvas = document.createElement("canvas");
          const size = 192;
          canvas.width = size;
          canvas.height = size;
          const ctx = canvas.getContext("2d");
          const minSide = Math.min(img.width, img.height);
          const sx = (img.width - minSide) / 2;
          const sy = (img.height - minSide) / 2;
          ctx.drawImage(img, sx, sy, minSide, minSide, 0, 0, size, size);
          draftAvatarUrl = canvas.toDataURL("image/jpeg", 0.86);
          body.querySelectorAll(".emoji-swatch-btn").forEach((b) => b.classList.remove("active"));
          refreshPreview();
        };
        img.src = reader.result;
      };
      reader.readAsDataURL(file);
    };

    document.getElementById("prof-avatar-clear").onclick = () => {
      draftAvatarUrl = "";
      body.querySelectorAll(".emoji-swatch-btn").forEach((b) => b.classList.remove("active"));
      refreshPreview();
    };

    body.querySelectorAll("[data-av-color]").forEach((btn) => {
      btn.onclick = () => {
        draftAvatarColor = btn.dataset.avColor;
        if (draftAvatarUrl.startsWith("data:image/")) draftAvatarUrl = "";
        body.querySelectorAll("[data-av-color]").forEach((b) => b.classList.toggle("active", b.dataset.avColor === draftAvatarColor));
        refreshPreview();
      };
    });

    body.querySelectorAll("[data-av-emoji]").forEach((btn) => {
      btn.onclick = () => {
        draftAvatarUrl = btn.dataset.avEmoji;
        body.querySelectorAll("[data-av-emoji]").forEach((b) => b.classList.toggle("active", b.dataset.avEmoji === draftAvatarUrl));
        refreshPreview();
      };
    });

    document.getElementById("btn-save-profile").onclick = async () => {
      const uname = document.getElementById("prof-username").value.trim();
      const dname = document.getElementById("prof-display-name").value.trim();
      const email = document.getElementById("prof-email").value.trim();
      const bio = document.getElementById("prof-bio").value.trim();
      if (!uname) return toast("用户名不能为空", "error");
      try {
        const res = await request("/api/auth/profile", {
          method: "PUT",
          body: JSON.stringify({
            username: uname,
            display_name: dname || uname,
            email,
            bio,
            avatar_url: draftAvatarUrl,
            avatar_color: draftAvatarColor,
          }),
        });
        if (res.token) setToken(res.token);
        if (res.profile) state.userProfile = res.profile;
        renderTopbarUserPill();
        toast("个人信息已更新", "success");
        await renderProfileSettingsTab();
      } catch (err) {
        toast(err.message, "error");
      }
    };

    document.getElementById("btn-change-password").onclick = async () => {
      const cur = document.getElementById("pw-current").value;
      const npw = document.getElementById("pw-new").value;
      const npw2 = document.getElementById("pw-new2").value;
      if (!cur || !npw) return toast("请填写当前密码和新密码", "error");
      if (npw.length < 4) return toast("新密码至少需要 4 位字符", "error");
      if (npw !== npw2) return toast("两次输入的新密码不一致", "error");
      try {
        await request("/api/auth/password", {
          method: "PUT",
          body: JSON.stringify({ current_password: cur, new_password: npw }),
        });
        document.getElementById("pw-current").value = "";
        document.getElementById("pw-new").value = "";
        document.getElementById("pw-new2").value = "";
        toast("登录密码已成功修改", "success");
      } catch (err) {
        toast(err.message, "error");
      }
    };

    document.getElementById("btn-profile-logout").onclick = async () => {
      await request("/api/auth/logout", { method: "POST" }).catch(() => null);
      setToken("");
      state.userProfile = null;
      showLogin();
    };
  }

  function safeExternalUrl(url) {
    if (typeof url !== "string") return "";
    const trimmed = url.trim();
    return /^https?:\/\//i.test(trimmed) ? trimmed : "";
  }

  function buildVendorGuideContent(vendorKey, { compact = false, showAddBtn = false } = {}) {
    const preset = state.presets[vendorKey] || {};
    const title = preset.guide_title || `${preset.label || vendorKey} 配置指南`;
    const steps = Array.isArray(preset.guide_steps) ? preset.guide_steps : [];
    const tip = preset.guide_tip || "";
    const keyUrl = safeExternalUrl(preset.api_key_url);
    const keyLabel = preset.api_key_link_label || "获取 API Key";
    const docsUrl = safeExternalUrl(preset.docs_url);
    const docsLabel = preset.docs_link_label || "官方模型文档";
    const defaultUrl = preset.default_base_url || "";
    const models = Array.isArray(preset.suggested_models) ? preset.suggested_models : [];

    const stepsHtml = steps.length
      ? `<ol class="provider-guide-steps">${steps.map((s) => `<li>${escapeHtml(s)}</li>`).join("")}</ol>`
      : "";
    const tipHtml = tip ? `<div class="provider-guide-tip">${escapeHtml(tip)}</div>` : "";
    const metaHtml = !compact
      ? `<div class="provider-guide-meta" style="margin-bottom:8px">默认 Base URL：<code>${escapeHtml(defaultUrl)}</code>${models.length ? ` · 常用模型：${models.slice(0, 4).map((m) => `<code>${escapeHtml(m)}</code>`).join(" ")}` : ""}</div>`
      : "";

    const actionsHtml = `
      <div class="provider-guide-actions">
        ${keyUrl ? `<a class="provider-ext-link is-primary" href="${escapeHtml(keyUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(keyLabel)} ↗</a>` : ""}
        ${docsUrl ? `<a class="provider-ext-link" href="${escapeHtml(docsUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(docsLabel)} ↗</a>` : ""}
        ${showAddBtn ? `<button type="button" class="btn btn-primary btn-sm" id="btn-guide-add-vendor" data-vendor="${escapeHtml(vendorKey)}">+ 使用此厂商添加模型</button>` : ""}
      </div>
    `;

    if (compact) {
      return `
        <details class="provider-guide-details provider-guide-box is-compact">
          <summary>
            <span>${escapeHtml(title)}</span>
            <span class="provider-guide-toggle-hint"></span>
          </summary>
          <div class="provider-guide-body">
            ${stepsHtml}
            ${tipHtml}
            ${actionsHtml}
          </div>
        </details>
      `;
    }

    return `
      <div class="provider-guide-box">
        <div class="provider-guide-head">
          <span class="provider-guide-title">${escapeHtml(title)}</span>
          <span class="provider-guide-meta">${preset.needs_api_key === false ? "支持免密钥本地运行" : "需配置对应厂商 API Key"}</span>
        </div>
        ${metaHtml}
        ${stepsHtml}
        ${tipHtml}
        ${actionsHtml}
      </div>
    `;
  }

  function renderModelsSettingsTab() {
    const body = document.getElementById("settings-body");
    const opts = [`<option value="">跟随默认主力模型</option>`]
      .concat(state.providers.map((p) => `<option value="${p.id}">${escapeHtml(p.name)} (${escapeHtml(p.model_name)})</option>`))
      .join("");

    body.innerHTML = `
      <div class="section-block">
        <div class="section-header">
          <h2 class="section-title">已配置 AI 模型（支持随时热替换）</h2>
          <button class="btn btn-primary btn-sm" id="btn-add-provider">+ 添加模型</button>
        </div>
        ${
          state.providers.length === 0
            ? `<div class="notion-callout"><div class="callout-content">尚未配置 AI 模型。点击右上角「+ 添加模型」，弹窗内已内置各厂商配置指南与 API Key 获取直达链接。</div></div>`
            : state.providers
                .map((p) => {
                  const pPreset = state.presets[p.provider_type] || {};
                  const pKeyUrl = safeExternalUrl(pPreset.api_key_url);
                  return `
              <div class="provider-card ${p.is_default ? "is-default" : ""}">
                <div>
                  <div style="display:flex;align-items:center;gap:8px;font-weight:600;font-size:14px;color:var(--text-strong);flex-wrap:wrap">
                    <span>${escapeHtml(p.name)}</span>
                    ${p.is_default ? `<span class="badge badge-approved">默认主力</span>` : ""}
                    ${state.routing.planning_provider_id === p.id ? `<span class="badge badge-draft">规划/复盘专用</span>` : ""}
                    ${state.routing.reschedule_provider_id === p.id ? `<span class="badge badge-P1">重排专用</span>` : ""}
                  </div>
                  <div style="font-size:12px;color:var(--text-muted);margin-top:4px;display:flex;flex-wrap:wrap;align-items:center;gap:6px">
                    <span>${escapeHtml(pPreset.short_label || p.provider_type)} · <code>${escapeHtml(p.model_name)}</code> · Key: ${escapeHtml(p.api_key_masked || "未填")}</span>
                    ${pKeyUrl ? `<a class="inline-key-link" href="${escapeHtml(pKeyUrl)}" target="_blank" rel="noopener noreferrer">管理 Key ↗</a>` : ""}
                  </div>
                </div>
                <div class="form-row">
                  ${!p.is_default ? `<button class="btn btn-sm btn-set-def" data-pid="${p.id}">设为默认</button>` : ""}
                  <button class="btn btn-sm btn-test-prov" data-pid="${p.id}">测试连通</button>
                  <button class="btn btn-ghost btn-sm btn-edit-prov" data-pid="${p.id}">编辑</button>
                  <button class="btn btn-danger btn-sm btn-del-prov" data-pid="${p.id}">删除</button>
                </div>
              </div>`;
                })
                .join("")
        }
      </div>

      <div class="card">
        <div class="card-header"><h2 class="card-title">分场景模型路由（可选）</h2></div>
        <p class="page-sub" style="margin:0 0 14px">可为「年/月/周规划与复盘」指定强推理模型，为「突发动态重排」指定低延迟快速模型。</p>
        <div class="grid-3">
          <div class="form-group">
            <label class="field-label">默认主力模型</label>
            <select id="rt-default" class="select">${opts}</select>
          </div>
          <div class="form-group">
            <label class="field-label">规划草案 & 复盘模型</label>
            <select id="rt-planning" class="select">${opts}</select>
          </div>
          <div class="form-group">
            <label class="field-label">突发动态重排模型</label>
            <select id="rt-resched" class="select">${opts}</select>
          </div>
        </div>
        <label style="display:flex;align-items:center;gap:8px;font-size:12.5px;color:var(--text-muted);margin:4px 0 14px;cursor:pointer">
          <input type="checkbox" id="rt-allow-fallback" ${state.routing.allow_fallback ? "checked" : ""} />
          <span>主力模型限流或不可用时，允许自动回退到其他备用模型（默认关闭，严格只使用当前指定模型）</span>
        </label>
        <button class="btn btn-primary btn-sm" id="btn-save-routing">保存路由配置</button>
      </div>
    `;

    document.getElementById("rt-default").value = state.routing.default_provider_id || "";
    document.getElementById("rt-planning").value = state.routing.planning_provider_id || "";
    document.getElementById("rt-resched").value = state.routing.reschedule_provider_id || "";

    document.getElementById("btn-add-provider").onclick = () => openProviderModal(null);
    document.getElementById("btn-save-routing").onclick = async () => {
      try {
        await request("/api/providers/routing/config", {
          method: "PUT",
          body: JSON.stringify({
            default_provider_id: document.getElementById("rt-default").value,
            planning_provider_id: document.getElementById("rt-planning").value,
            reschedule_provider_id: document.getElementById("rt-resched").value,
            allow_fallback: document.getElementById("rt-allow-fallback").checked,
          }),
        });
        toast("模型路由已更新", "success");
        renderSettingsView();
      } catch (err) { toast(err.message, "error"); }
    };

    document.querySelectorAll(".btn-set-def").forEach((btn) => {
      btn.onclick = async () => {
        await request(`/api/providers/${btn.dataset.pid}`, {
          method: "PUT",
          body: JSON.stringify({ is_default: true }),
        });
        toast("已切换默认模型", "success");
        renderSettingsView();
      };
    });

    document.querySelectorAll(".btn-test-prov").forEach((btn) => {
      btn.onclick = async () => {
        btn.disabled = true;
        btn.textContent = "测试中…";
        try {
          const res = await request(`/api/providers/${btn.dataset.pid}/test`, { method: "POST" });
          toast(`连通成功 · ${res.model_used} (${res.latency_ms}ms)`, "success");
        } catch (err) {
          toast(err.message, "error");
        } finally {
          btn.disabled = false;
          btn.textContent = "测试连通";
        }
      };
    });

    document.querySelectorAll(".btn-edit-prov").forEach((btn) => {
      btn.onclick = () => openProviderModal(state.providers.find((x) => x.id === btn.dataset.pid));
    });

    document.querySelectorAll(".btn-del-prov").forEach((btn) => {
      btn.onclick = async () => {
        if (!confirm("确定删除该模型配置？")) return;
        await request(`/api/providers/${btn.dataset.pid}`, { method: "DELETE" });
        renderSettingsView();
      };
    });
  }

  function openProviderModal(existing, initialVendorType = null) {
    const presetKeys = Object.keys(state.presets);
    const curType = existing
      ? existing.provider_type
      : initialVendorType && state.presets[initialVendorType]
      ? initialVendorType
      : "openai";
    const typeOptions = presetKeys
      .map((k) => `<option value="${k}" ${k === curType ? "selected" : ""}>${escapeHtml(state.presets[k].label)}</option>`)
      .join("");
    const initPreset = state.presets[curType] || {};

    openModal(`
      <div class="card-header"><h2 class="card-title">${existing ? "编辑 AI 模型" : "添加可替换 AI 模型"}</h2>${CLOSE_ICON_BTN}</div>
      <div class="form-group"><label class="field-label">配置名称</label><input id="p-name" class="input" value="${escapeHtml(existing ? existing.name : `${initPreset.short_label || "主力"}模型`)}" /></div>
      <div class="form-group"><label class="field-label">厂商协议</label><select id="p-type" class="select">${typeOptions}</select></div>
      <div id="p-vendor-guide"></div>
      <div class="form-group"><label class="field-label">Base URL</label><input id="p-url" class="input" value="${escapeHtml(existing ? existing.base_url : (initPreset.default_base_url || ""))}" /></div>
      <div class="form-group">
        <label class="field-label">模型名称（可填写任意最新 Model ID 或点选下方推荐）</label>
        <input id="p-model" class="input" list="model-suggestions" value="${escapeHtml(existing ? existing.model_name : (initPreset.suggested_models?.[0] || ""))}" />
        <datalist id="model-suggestions"></datalist>
        <div class="provider-model-chips" id="p-model-chips"></div>
      </div>
      <div class="form-group">
        <div class="field-label-row">
          <label class="field-label" for="p-key">API Key ${existing ? "（留空保持原有密钥不变）" : ""}</label>
          <a id="p-key-link" class="inline-key-link hidden" href="#" target="_blank" rel="noopener noreferrer">获取 API Key ↗</a>
        </div>
        <input id="p-key" type="password" class="input" placeholder="${escapeHtml(initPreset.api_key_placeholder || "sk-...")}" />
      </div>
      <label style="display:flex;align-items:center;gap:8px;font-size:13px;color:var(--text-muted);margin-bottom:16px">
        <input type="checkbox" id="p-def" ${!existing || existing.is_default ? "checked" : ""} /> 设为全局默认模型
      </label>
      <div class="form-row" style="justify-content:flex-end">
        <button class="btn btn-primary" id="p-save">保存配置</button>
      </div>
    `, { closeOnBackdrop: false });

    let prevType = curType;
    const syncModelChipsActive = () => {
      const curModel = (document.getElementById("p-model")?.value || "").trim();
      document.querySelectorAll("#p-model-chips .provider-model-chip").forEach((chip) => {
        chip.classList.toggle("active", chip.dataset.modelId === curModel);
      });
    };

    const syncPresetHints = (isUserChange = false) => {
      const t = document.getElementById("p-type").value;
      const preset = state.presets[t] || {};
      const prevPreset = state.presets[prevType] || {};
      const dl = document.getElementById("model-suggestions");
      const models = preset.suggested_models || [];
      dl.innerHTML = models.map((m) => `<option value="${escapeHtml(m)}"></option>`).join("");

      const urlInput = document.getElementById("p-url");
      const modelInput = document.getElementById("p-model");
      const nameInput = document.getElementById("p-name");
      const keyInput = document.getElementById("p-key");
      const keyLink = document.getElementById("p-key-link");
      const guideBox = document.getElementById("p-vendor-guide");
      const chipsHost = document.getElementById("p-model-chips");

      if (!existing) {
        urlInput.value = preset.default_base_url || "";
        modelInput.value = models[0] || "";
        if (isUserChange && nameInput && nameInput.value.trim() === `${prevPreset.short_label || "主力"}模型`) {
          nameInput.value = `${preset.short_label || "主力"}模型`;
        }
      } else if (isUserChange) {
        const curUrl = urlInput.value.trim();
        if (!curUrl || curUrl === (prevPreset.default_base_url || "")) {
          urlInput.value = preset.default_base_url || "";
        }
      }

      if (keyInput) {
        keyInput.placeholder = preset.api_key_placeholder || "sk-...";
      }
      if (keyLink) {
        const extUrl = safeExternalUrl(preset.api_key_url);
        if (extUrl) {
          keyLink.href = extUrl;
          keyLink.textContent = `${preset.api_key_link_label || "获取 API Key"} ↗`;
          keyLink.classList.remove("hidden");
        } else {
          keyLink.classList.add("hidden");
        }
      }
      if (guideBox) {
        guideBox.innerHTML = buildVendorGuideContent(t, { compact: true, showAddBtn: false });
      }
      if (chipsHost) {
        chipsHost.innerHTML = models
          .map((m) => `<button type="button" class="provider-model-chip" data-model-id="${escapeHtml(m)}">${escapeHtml(m)}</button>`)
          .join("");
        chipsHost.querySelectorAll(".provider-model-chip").forEach((chip) => {
          chip.onclick = () => {
            modelInput.value = chip.dataset.modelId;
            syncModelChipsActive();
          };
        });
        syncModelChipsActive();
      }
      prevType = t;
    };

    syncPresetHints(false);
    document.getElementById("p-type").onchange = () => syncPresetHints(true);
    document.getElementById("p-model").oninput = syncModelChipsActive;
    document.getElementById("m-close").onclick = closeModal;

    document.getElementById("p-save").onclick = async () => {
      const payload = {
        name: document.getElementById("p-name").value.trim(),
        provider_type: document.getElementById("p-type").value,
        base_url: document.getElementById("p-url").value.trim(),
        model_name: document.getElementById("p-model").value.trim(),
        api_key: document.getElementById("p-key").value.trim(),
        is_default: document.getElementById("p-def").checked,
      };
      if (!payload.name || !payload.model_name) return toast("请填写配置名称和模型名", "error");
      try {
        if (existing) {
          await request(`/api/providers/${existing.id}`, { method: "PUT", body: JSON.stringify(payload) });
        } else {
          await request("/api/providers", { method: "POST", body: JSON.stringify(payload) });
        }
        closeModal();
        toast("模型配置已保存", "success");
        renderSettingsView();
      } catch (err) { toast(err.message, "error"); }
    };
  }

  async function renderNotionSettingsTab() {
    const nc = state.notionConfig || {};
    const body = document.getElementById("settings-body");
    body.innerHTML = `
      <div class="card">
        <div class="card-header">
          <h2 class="card-title">Notion 知识库与日历联动</h2>
          <span class="badge ${nc.enabled ? "badge-done" : "badge-draft"}">${nc.enabled ? "已启用" : "未启用"}</span>
        </div>
        <p class="page-sub" style="margin:0 0 12px">
          将 Clotho 中的目标 OKR、每日时间块日程、计划草案与周期复盘自动留痕归档到 Notion 数据库，并原生接入 Notion Calendar。
        </p>

        <details class="eco-guide-details">
          <summary>查看 Notion 留痕与日历打通教程（3 步）</summary>
          <div class="eco-guide-body">
            <ol>
              <li>前往 <a href="https://www.notion.so/profile/integrations" target="_blank" rel="noopener noreferrer">Notion Integrations ↗</a> 新建一个 <strong>Internal Integration</strong>，复制生成的 Token（以 <code>secret_</code> 或 <code>ntn_</code> 开头）。</li>
              <li>在 Notion 中创建一个空白父页面，点击页面右上角 <code>••• → Connections</code> 授权给刚才的 Integration，并复制页面 URL 末尾的 32 位页面 ID 填入下方。</li>
              <li>点击「一键初始化 5 张数据库」：日计划自动同步至 <code>Tasks &amp; Schedule</code>（可直接接入 Notion Calendar），年/月计划 DDL 独立存入 <code>Clotho Deadlines</code> 库，复盘与草案实时留痕。</li>
            </ol>
          </div>
        </details>

        <div class="form-row">
          <div class="form-group">
            <label class="field-label">Notion Integration Token ${nc.has_token ? `(已保存: ${escapeHtml(nc.token_masked)})` : ""}</label>
            <input id="n-token" type="password" class="input" placeholder="secret_... 或 ntn_...（留空保持不变）" />
          </div>
          <div class="form-group">
            <label class="field-label">父页面 ID (Parent Page ID)</label>
            <input id="n-parent" class="input" value="${escapeHtml(nc.parent_page_id || "")}" placeholder="32 位页面 ID" />
          </div>
        </div>

        <div class="form-row" style="margin-bottom:18px">
          <button class="btn btn-sm" id="btn-notion-test">测试 Token 连接</button>
          <button class="btn btn-primary btn-sm" id="btn-notion-boot">一键初始化 5 张数据库</button>
          ${!nc.deadlines_db_id ? `<button class="btn btn-sm" id="btn-notion-create-ddl">+ 单独创建年月 DDL 库</button>` : ""}
          <button class="btn btn-sm" id="btn-notion-sync">立即全量同步</button>
        </div>

        <div class="grid-2">
          <div class="form-group"><label class="field-label">Goals 数据库 ID</label><input id="n-goals-db" class="input" value="${escapeHtml(nc.goals_db_id || "")}" /></div>
          <div class="form-group"><label class="field-label">Tasks & Schedule 数据库 ID（日计划 · Calendar）</label><input id="n-tasks-db" class="input" value="${escapeHtml(nc.tasks_db_id || "")}" /></div>
          <div class="form-group"><label class="field-label">Deadlines 数据库 ID（年/月计划 DDL 库）</label><input id="n-deadlines-db" class="input" value="${escapeHtml(nc.deadlines_db_id || "")}" placeholder="存放年度、月度计划截止日期" /></div>
          <div class="form-group"><label class="field-label">Plan Drafts 数据库 ID</label><input id="n-drafts-db" class="input" value="${escapeHtml(nc.drafts_db_id || "")}" /></div>
          <div class="form-group"><label class="field-label">Reviews 数据库 ID</label><input id="n-reviews-db" class="input" value="${escapeHtml(nc.reviews_db_id || "")}" /></div>
        </div>

        <label style="display:flex;align-items:center;gap:8px;font-size:13px;color:var(--text-muted);margin-bottom:14px">
          <input type="checkbox" id="n-enabled" ${nc.enabled ? "checked" : ""} /> 启用 Notion 自动实时留痕同步
        </label>
        <button class="btn btn-primary btn-sm" id="btn-notion-save">保存 Notion 配置</button>
      </div>
    `;

    document.getElementById("btn-notion-save").onclick = async () => {
      try {
        await request("/api/notion/config", {
          method: "PUT",
          body: JSON.stringify({
            enabled: document.getElementById("n-enabled").checked,
            token: document.getElementById("n-token").value.trim() || null,
            parent_page_id: document.getElementById("n-parent").value.trim(),
            goals_db_id: document.getElementById("n-goals-db").value.trim(),
            tasks_db_id: document.getElementById("n-tasks-db").value.trim(),
            deadlines_db_id: document.getElementById("n-deadlines-db").value.trim(),
            drafts_db_id: document.getElementById("n-drafts-db").value.trim(),
            reviews_db_id: document.getElementById("n-reviews-db").value.trim(),
            auto_sync: true,
          }),
        });
        toast("Notion 配置已保存", "success");
        renderSettingsView();
      } catch (err) { toast(err.message, "error"); }
    };

    document.getElementById("btn-notion-test").onclick = async () => {
      try {
        const res = await request("/api/notion/test", {
          method: "POST",
          body: JSON.stringify({ token: document.getElementById("n-token").value.trim() || null }),
        });
        toast(`Notion 连接成功：${res.bot_name}`, "success");
      } catch (err) { toast(err.message, "error"); }
    };

    document.getElementById("btn-notion-boot").onclick = async () => {
      try {
        await request("/api/notion/bootstrap", {
          method: "POST",
          body: JSON.stringify({
            token: document.getElementById("n-token").value.trim() || null,
            parent_page_id: document.getElementById("n-parent").value.trim() || null,
          }),
        });
        toast("已在 Notion 自动创建 5 张关联数据库（含年月 DDL 库）并开启同步", "success");
        renderSettingsView();
      } catch (err) { toast(err.message, "error"); }
    };

    const ddlBtn = document.getElementById("btn-notion-create-ddl");
    if (ddlBtn) {
      ddlBtn.onclick = async () => {
        ddlBtn.disabled = true;
        ddlBtn.textContent = "创建中…";
        try {
          await request("/api/notion/create-deadlines-db", {
            method: "POST",
            body: JSON.stringify({
              token: document.getElementById("n-token").value.trim() || null,
              parent_page_id: document.getElementById("n-parent").value.trim() || null,
            }),
          });
          toast("已在 Notion 成功创建「年月计划 DDL 库」并自动绑定", "success");
          renderSettingsView();
        } catch (err) {
          toast(err.message, "error");
          ddlBtn.disabled = false;
          ddlBtn.textContent = "+ 单独创建年月 DDL 库";
        }
      };
    }

    document.getElementById("btn-notion-sync").onclick = async () => {
      try {
        const res = await request("/api/notion/sync", { method: "POST" });
        const c = res.counts;
        toast(`同步完成：目标 ${c.goals} / 任务 ${c.tasks} / 草案 ${c.drafts} / 复盘 ${c.reviews}`, "success");
      } catch (err) { toast(err.message, "error"); }
    };

    // Append Obsidian & Apple Calendar modular integration cards below Notion
    const intHost = document.getElementById("settings-body");
    if (!intHost) return;
    let intRes = null;
    try {
      intRes = await request("/api/integrations");
    } catch {
      intRes = { obsidian: {}, apple_calendar: {} };
    }
    if (state.view !== "settings" || state.settingsTab !== "notion") return;

    const obs = (intRes && intRes.obsidian) || {};
    const ac = (intRes && intRes.apple_calendar) || {};
    const extraWrap = document.createElement("div");
    extraWrap.style.marginTop = "16px";
    extraWrap.innerHTML = `
      <div class="card" style="margin-bottom:16px">
        <div class="card-header">
          <h2 class="card-title">Obsidian 知识库联动</h2>
          <span class="badge ${obs.enabled ? "badge-done" : "badge-draft"}">${obs.enabled ? "已启用" : "未启用"}</span>
        </div>
        <p class="page-sub" style="margin:0 0 12px">
          支持自动生成带 YAML Frontmatter、双向链接 <code>[[OKR]]</code> 与 MOC 索引的 Obsidian Markdown 笔记；云端部署支持一键 <code>obsidian://</code> URI 直写或导出 Vault 包，本地/挂载同步盘支持一键直写 Vault 目录。
        </p>

        <details class="eco-guide-details">
          <summary>查看 Obsidian 知识库留痕教程</summary>
          <div class="eco-guide-body">
            <ol>
              <li><strong>方式一（URI 快捷写入 · 推荐云端用户）</strong>：勾选启用并填入你的本地 <code>Vault 名称</code> 与子目录（如 <code>Clotho</code>），保存后点击「在 Obsidian 写入今日日程」，浏览器会自动唤起本地 Obsidian 并生成带 Frontmatter 与 <code>[[OKR]]</code> 双链的当日留痕笔记。</li>
              <li><strong>方式二（一键导出 Vault 压缩包）</strong>：点击「导出 Obsidian Vault 包」，将解压后的文件夹拖入你的 Obsidian 仓库，即可完整留痕所有目标、日程、草案、复盘与 <code>MOC 索引页</code>。</li>
              <li><strong>方式三（本地/同步盘目录直写）</strong>：若 Clotho 运行在本地或已挂载同步盘，填入绝对路径（如 <code>/Users/you/Documents/ObsidianVault</code>），点击「直写同步到目录」即可全量落盘。</li>
            </ol>
          </div>
        </details>
        <label style="display:flex;align-items:center;gap:8px;font-size:13px;color:var(--text-strong);cursor:pointer;margin-bottom:12px">
          <input type="checkbox" id="obs-enabled" ${obs.enabled ? "checked" : ""} />
          <span>启用 Obsidian 联动</span>
        </label>
        <div class="grid-2">
          <div class="form-group">
            <label class="field-label">Obsidian 仓库名称（Vault Name，用于 URI 直写）</label>
            <input id="obs-vault-name" class="input" value="${escapeHtml(obs.vault_name || "")}" placeholder="例如：MySecondBrain" />
          </div>
          <div class="form-group">
            <label class="field-label">存放子目录</label>
            <input id="obs-subfolder" class="input" value="${escapeHtml(obs.subfolder || "Clotho")}" placeholder="Clotho" />
          </div>
        </div>
        <div class="form-group">
          <label class="field-label">服务器本地 / 挂载 Vault 目录路径（可选，填写后可一键直写文件到仓库）</label>
          <input id="obs-vault-path" class="input" value="${escapeHtml(obs.vault_path || "")}" placeholder="例如：/Users/you/Documents/ObsidianVault（云端留空则使用 URI / ZIP 导入）" />
        </div>
        <div class="form-row">
          <button type="button" class="btn btn-primary btn-sm" id="btn-obs-save">保存 Obsidian 配置</button>
          <button type="button" class="btn btn-sm" id="btn-obs-uri">在 Obsidian 写入今日日程</button>
          <button type="button" class="btn btn-sm" id="btn-obs-sync-dir">直写同步到目录</button>
          <button type="button" class="btn btn-sm" id="btn-obs-export-zip">导出 Obsidian Vault 包</button>
        </div>
      </div>

      <div class="card">
        <div class="card-header">
          <h2 class="card-title">苹果日历（Apple Calendar）联动</h2>
          <span class="badge ${ac.enabled ? "badge-done" : "badge-draft"}">${ac.enabled ? "已启用" : "未启用"}</span>
        </div>
        <p class="page-sub" style="margin:0 0 12px">
          支持 <strong>iCalendar 实时订阅（推荐，Mac / iPhone 苹果日历一键订阅自动同步并带提醒闹钟）</strong> 以及可选的 <strong>iCloud CalDAV 认证连接</strong>。
        </p>

        <details class="eco-guide-details">
          <summary>查看苹果日历（Mac / iPhone）留痕与订阅教程</summary>
          <div class="eco-guide-body">
            <ol>
              <li><strong>开启并保存配置</strong>：勾选下方「启用苹果日历联动」，可按需勾选「同步中包含已完成日程」以便在日历中保留历史完成留痕，然后点击「保存苹果日历配置」。</li>
              <li><strong>Mac 订阅</strong>：点击「一键拉起苹果日历订阅」（或打开苹果日历 → 顶部菜单 <code>文件 → 新建日历订阅</code>，粘贴 <code>webcal://</code> 地址），建议将自动刷新频率设为每 5–15 分钟。</li>
              <li><strong>iPhone / iPad 订阅</strong>：复制专属 <code>webcal://</code> 订阅地址 → 打开系统 <code>设置 → App → 日历 → 账户 → 添加账户 → 其他 → 添加已订阅的日历</code> 粘贴保存即可自动同步时间块与提醒闹钟。</li>
              <li><strong>可选 CalDAV 直连</strong>：如需通过 iCloud 账号直连，展开下方高级选项，前往 <a href="https://appleid.apple.com" target="_blank" rel="noopener noreferrer">appleid.apple.com ↗</a> 生成「App 专用密码」并测试连接。</li>
            </ol>
          </div>
        </details>
        <label style="display:flex;align-items:center;gap:8px;font-size:13px;color:var(--text-strong);cursor:pointer;margin-bottom:12px">
          <input type="checkbox" id="ac-enabled" ${ac.enabled ? "checked" : ""} />
          <span>启用苹果日历联动（开启后外部订阅链接即刻生效）</span>
        </label>
        <div class="grid-2">
          <div class="form-group">
            <label class="field-label">联动模式</label>
            <select id="ac-mode" class="select">
              <option value="ics_feed" ${(ac.mode || "ics_feed") === "ics_feed" ? "selected" : ""}>iCalendar 实时订阅（推荐，零门槛）</option>
              <option value="caldav" ${ac.mode === "caldav" ? "selected" : ""}>iCloud CalDAV 直连</option>
              <option value="both" ${ac.mode === "both" ? "selected" : ""}>同时启用实时订阅 + CalDAV</option>
            </select>
          </div>
          <div class="form-group">
            <label class="field-label">日历显示名称</label>
            <input id="ac-name" class="input" value="${escapeHtml(ac.calendar_name || "Clotho 日程")}" placeholder="Clotho 日程" />
          </div>
        </div>
        <label style="display:flex;align-items:center;gap:8px;font-size:13px;color:var(--text-muted);cursor:pointer;margin-bottom:12px">
          <input type="checkbox" id="ac-include-done" ${ac.include_done ? "checked" : ""} />
          <span>同步中包含已完成日程</span>
        </label>

        <div class="notion-callout blue" style="margin-bottom:12px">
          <div class="callout-content" style="min-width:0">
            <div style="font-size:12.5px;font-weight:600;color:var(--text-strong);margin-bottom:4px">专属苹果日历实时订阅地址（含独立密钥，请勿外泄）</div>
            <input id="ac-feed-url" class="input" readonly value="${escapeHtml(ac.webcal_url || "")}" style="font-size:12px;margin-bottom:8px" />
            <div class="form-row">
              <button type="button" class="btn btn-sm" id="btn-ac-copy-feed">复制 webcal 订阅地址</button>
              <button type="button" class="btn btn-sm" id="btn-ac-open-cal">一键拉起苹果日历订阅</button>
              <button type="button" class="btn btn-sm" id="btn-ac-download-ics">下载 .ics 日历文件</button>
              <button type="button" class="btn btn-ghost btn-sm" id="btn-ac-rotate">重置订阅密钥</button>
            </div>
          </div>
        </div>

        <details style="margin-bottom:12px">
          <summary style="cursor:pointer;font-size:13px;font-weight:500;color:var(--text-muted);margin-bottom:8px">高级选项：配置 iCloud CalDAV 账号（可选）</summary>
          <div class="grid-2" style="margin-top:8px">
            <div class="form-group">
              <label class="field-label">CalDAV 服务地址</label>
              <input id="ac-caldav-url" class="input" value="${escapeHtml(ac.caldav_url || "https://caldav.icloud.com")}" />
            </div>
            <div class="form-group">
              <label class="field-label">Apple ID 邮箱</label>
              <input id="ac-caldav-user" class="input" value="${escapeHtml(ac.caldav_username || "")}" placeholder="you@icloud.com" />
            </div>
          </div>
          <div class="form-group">
            <label class="field-label">App 专用密码（${ac.has_caldav_password ? "已加密存储，留空则不修改" : "请在 appleid.apple.com 生成"}）</label>
            <input id="ac-caldav-pass" type="password" class="input" placeholder="xxxx-xxxx-xxxx-xxxx" />
          </div>
          <button type="button" class="btn btn-sm" id="btn-ac-test-caldav">测试 iCloud CalDAV 连接</button>
        </details>

        <button type="button" class="btn btn-primary btn-sm" id="btn-ac-save">保存苹果日历配置</button>
      </div>
    `;
    intHost.appendChild(extraWrap);

    document.getElementById("btn-obs-save").onclick = async () => {
      try {
        await request("/api/integrations/obsidian", {
          method: "PUT",
          body: JSON.stringify({
            enabled: document.getElementById("obs-enabled").checked,
            vault_name: document.getElementById("obs-vault-name").value.trim(),
            subfolder: document.getElementById("obs-subfolder").value.trim() || "Clotho",
            vault_path: document.getElementById("obs-vault-path").value.trim(),
          }),
        });
        toast("Obsidian 联动配置已保存", "success");
        await renderActiveSettingsTabContent();
      } catch (err) { toast(err.message, "error"); }
    };
    document.getElementById("btn-obs-uri").onclick = async () => {
      try {
        const res = await request(`/api/integrations/obsidian/daily-uri?date=${encodeURIComponent(todayStr(0))}`);
        window.location.href = res.uri;
        toast(`已唤起 Obsidian 写入今日日程（${res.file}）`, "success");
      } catch (err) { toast(err.message, "error"); }
    };
    document.getElementById("btn-obs-sync-dir").onclick = async () => {
      try {
        const res = await request("/api/integrations/obsidian/sync", { method: "POST" });
        toast(`已直写同步 ${res.written_files} 篇笔记至 ${res.target_dir}`, "success");
      } catch (err) { toast(err.message, "error"); }
    };
    document.getElementById("btn-obs-export-zip").onclick = async () => {
      try {
        const fname = await downloadAuthenticated("/api/export/download?format=obsidian", "clotho-obsidian.zip");
        toast(`已开始下载 ${fname}`, "success");
      } catch (err) { toast(err.message, "error"); }
    };

    document.getElementById("btn-ac-save").onclick = async () => {
      try {
        const res = await request("/api/integrations/apple-calendar", {
          method: "PUT",
          body: JSON.stringify({
            enabled: document.getElementById("ac-enabled").checked,
            mode: document.getElementById("ac-mode").value,
            calendar_name: document.getElementById("ac-name").value.trim() || "Clotho 日程",
            include_done: document.getElementById("ac-include-done").checked,
            caldav_url: document.getElementById("ac-caldav-url").value.trim(),
            caldav_username: document.getElementById("ac-caldav-user").value.trim(),
            caldav_password: document.getElementById("ac-caldav-pass").value.trim() || null,
          }),
        });
        if (res.apple_calendar && res.apple_calendar.webcal_url) {
          document.getElementById("ac-feed-url").value = res.apple_calendar.webcal_url;
        }
        toast("苹果日历联动配置已保存", "success");
        await renderActiveSettingsTabContent();
      } catch (err) { toast(err.message, "error"); }
    };
    document.getElementById("btn-ac-copy-feed").onclick = async () => {
      const url = document.getElementById("ac-feed-url").value;
      await copyText(url);
      toast("已复制 webcal 订阅地址，在 Mac/iPhone 苹果日历「新建日历订阅」粘贴即可", "success");
    };
    document.getElementById("btn-ac-open-cal").onclick = () => {
      const url = document.getElementById("ac-feed-url").value;
      if (!document.getElementById("ac-enabled").checked) {
        return toast("请先勾选「启用苹果日历联动」并保存配置", "error");
      }
      window.location.href = url;
    };
    document.getElementById("btn-ac-download-ics").onclick = async () => {
      try {
        const fname = await downloadAuthenticated("/api/integrations/apple-calendar/export.ics", "clotho-schedule.ics");
        toast(`已下载 ${fname}，双击即可导入苹果日历`, "success");
      } catch (err) { toast(err.message, "error"); }
    };
    document.getElementById("btn-ac-rotate").onclick = async () => {
      if (!confirm("重置后旧的订阅链接将立即失效，确定重置吗？")) return;
      try {
        const res = await request("/api/integrations/apple-calendar/rotate-token", { method: "POST" });
        document.getElementById("ac-feed-url").value = res.apple_calendar.webcal_url || "";
        toast("订阅密钥已重置", "success");
      } catch (err) { toast(err.message, "error"); }
    };
    document.getElementById("btn-ac-test-caldav").onclick = async () => {
      try {
        const res = await request("/api/integrations/apple-calendar/caldav-test", { method: "POST" });
        toast(res.message || "iCloud CalDAV 连接成功", "success");
      } catch (err) { toast(err.message, "error"); }
    };
  }

  async function renderSecuritySettingsTab() {
    const body = document.getElementById("settings-body");
    if (!body) return;
    body.innerHTML = `<div class="card"><div class="empty-state">加载安全与加密配置…</div></div>`;
    let data;
    try {
      data = await request("/api/security/config");
    } catch (err) {
      body.innerHTML = `<div class="notion-callout yellow"><div class="callout-content">${escapeHtml(err.message)}</div></div>`;
      return;
    }
    if (state.view !== "settings" || state.settingsTab !== "security") return;

    const sec = data.security || {};
    const guard = data.guard || {};
    const localPass = window.ClothoAPI.crypto.getStoredPassphrase();
    const transportActive = window.ClothoAPI.crypto.isTransportReady();

    body.innerHTML = `
      <div class="card" style="margin-bottom:16px">
        <div class="card-header">
          <h2 class="card-title">自定义密文加密传输与加密存储（AES-256-GCM）</h2>
          <span class="badge ${sec.has_custom_key ? "badge-done" : "badge-draft"}">${sec.has_custom_key ? `密钥指纹 ${escapeHtml(sec.key_fingerprint)}` : "未设置自定义密文"}</span>
        </div>
        <p class="page-sub" style="margin:0 0 12px">
          使用你自定义的加密密文，经 PBKDF2-SHA256（100,000 次迭代）派生 256 位密钥。开启后可同时保护 <strong>应用层密文传输</strong>（在 HTTPS 之上二次加密 JSON 报文）与 <strong>SQLite 静态加密存储</strong>（数据库文件内敏感正文全部以 <code>enc:v1:...</code> 密文落盘）。
        </p>

        <div class="form-group">
          <label class="field-label">自定义加密密文 / 密钥（至少 6 位；${sec.has_custom_key ? "已设置，留空则沿用当前密钥，填入新密文将自动安全重加密全库" : "请设置你的专属密文"}）</label>
          <input id="sec-passphrase" type="password" class="input" placeholder="输入自定义加密密文（例如：MyClothoVault#2026）" value="" autocomplete="new-password" />
        </div>

        <label style="display:flex;align-items:center;gap:8px;font-size:13px;color:var(--text-strong);cursor:pointer;margin-bottom:10px">
          <input type="checkbox" id="sec-transport-en" ${sec.transport_encryption_enabled ? "checked" : ""} />
          <span>启用数据加密传输（AES-256-GCM 应用层请求体与响应体端到端加密）</span>
        </label>
        <label style="display:flex;align-items:center;gap:8px;font-size:13px;color:var(--text-strong);cursor:pointer;margin-bottom:14px">
          <input type="checkbox" id="sec-storage-en" ${sec.storage_encryption_enabled ? "checked" : ""} />
          <span>启用数据库静态加密存储（日程、目标、草案与复盘正文落盘加密）</span>
        </label>

        ${
          sec.transport_encryption_enabled && !localPass
            ? `<div class="notion-callout yellow" style="margin-bottom:12px;padding:10px 12px">
                <div class="callout-content" style="font-size:12.5px">
                  云端已开启密文传输，但当前设备尚未解锁本地密文。请输入上方相同的自定义密文并点击「仅在本机解锁密文」即可启用当前设备的透明加解密。
                </div>
              </div>`
            : ""
        }

        <div class="form-row">
          <button type="button" class="btn btn-primary btn-sm" id="btn-sec-save">保存加密策略并应用</button>
          <button type="button" class="btn btn-sm" id="btn-sec-unlock-local">仅在本机解锁 / 校验密文</button>
          <span style="font-size:12px;color:var(--text-muted)">本机传输加密状态：<strong>${transportActive ? "已激活（AES-256-GCM）" : "未激活"}</strong></span>
        </div>
      </div>

      <div class="card">
        <div class="card-header">
          <h2 class="card-title">前后端防网络攻击防护状态</h2>
          <span class="badge badge-done">防护运行中</span>
        </div>
        <div class="grid-2" style="gap:10px;font-size:13px">
          <div class="kpi-card">
            <div class="kpi-label">API 滑动窗口限流</div>
            <div class="kpi-value" style="font-size:17px">${guard.general_limit_per_min || 240} 次/分</div>
            <div class="kpi-sub">登录/注册严格限流 ${guard.auth_limit_per_min || 20} 次/分</div>
          </div>
          <div class="kpi-card">
            <div class="kpi-label">防暴力破解锁定</div>
            <div class="kpi-value" style="font-size:17px">${guard.max_login_failures || 8} 次失败锁定</div>
            <div class="kpi-sub">锁定 ${Math.round((guard.lockout_seconds || 300) / 60)} 分钟 · 当前锁定 ${guard.active_lockouts || 0} 个</div>
          </div>
        </div>
        <ul style="margin:12px 0 0;padding-left:18px;font-size:12.5px;color:var(--text-muted);line-height:1.75">
          <li><strong>安全响应头</strong>：已启用 CSP、HSTS、X-Frame-Options: DENY、X-Content-Type-Options: nosniff、Referrer-Policy 与 Permissions-Policy。</li>
          <li><strong>CSRF & XSS 防护</strong>：前端自动携带同源 <code>X-Clotho-CSRF</code> 与 <code>X-Requested-With</code>，后端校验 Origin/Referer；所有用户输入与 Markdown 渲染强制转义与协议白名单校验。</li>
          <li><strong>恶意探测与 DoS 拦截</strong>：自动拦截路径穿越（<code>..</code>）、敏感路径扫描（<code>/.env</code>、<code>/.git</code>、<code>/wp-admin</code>）、Query 注入与超大请求体（&gt; 2MB）。</li>
        </ul>
      </div>
    `;

    document.getElementById("btn-sec-save").onclick = async () => {
      const btn = document.getElementById("btn-sec-save");
      const pass = document.getElementById("sec-passphrase").value.trim();
      const tEn = document.getElementById("sec-transport-en").checked;
      const sEn = document.getElementById("sec-storage-en").checked;
      btn.disabled = true;
      btn.textContent = "处理中…";
      try {
        const res = await request("/api/security/config", {
          method: "PUT",
          body: JSON.stringify({
            custom_passphrase: pass || null,
            transport_encryption_enabled: tEn,
            storage_encryption_enabled: sEn,
          }),
        });
        const updated = res.security || {};
        if (pass) window.ClothoAPI.crypto.setStoredPassphrase(pass);
        window.ClothoAPI.crypto.configureTransportCrypto(updated);
        toast(`加密策略已生效${updated.rekeyed_rows ? `（已处理 ${updated.rekeyed_rows} 条库记录）` : ""}`, "success");
        await refreshGlobalStatus({ skipMe: true, deferJobs: true });
        await renderSecuritySettingsTab();
      } catch (err) {
        toast(err.message, "error");
        btn.disabled = false;
        btn.textContent = "保存加密策略并应用";
      }
    };

    document.getElementById("btn-sec-unlock-local").onclick = async () => {
      const pass = document.getElementById("sec-passphrase").value.trim();
      if (!pass) return toast("请先在上方输入框输入你的自定义加密密文", "error");
      try {
        await request("/api/security/verify-passphrase", {
          method: "POST",
          body: JSON.stringify({ passphrase: pass }),
        });
        window.ClothoAPI.crypto.setStoredPassphrase(pass);
        window.ClothoAPI.crypto.configureTransportCrypto(sec);
        toast("密文校验通过，本机已解锁自定义密文传输加密", "success");
        await renderSecuritySettingsTab();
      } catch (err) { toast(err.message, "error"); }
    };
  }

  async function renderBackupExportSettingsTab() {
    const body = document.getElementById("settings-body");
    if (!body) return;
    body.innerHTML = `<div class="card"><div class="empty-state">加载备份与导出配置…</div></div>`;
    let data;
    try {
      data = await request("/api/backups");
    } catch (err) {
      body.innerHTML = `<div class="notion-callout yellow"><div class="callout-content">${escapeHtml(err.message)}</div></div>`;
      return;
    }
    if (state.view !== "settings" || state.settingsTab !== "backup_export") return;

    const cfg = data.config || {};
    const backups = data.backups || [];
    const dowLabels = { mon: "每周一", tue: "每周二", wed: "每周三", thu: "每周四", fri: "每周五", sat: "每周六", sun: "每周日" };
    const fmtSize = (b) => (b >= 1048576 ? `${(b / 1048576).toFixed(2)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);

    body.innerHTML = `
      <div class="card" style="margin-bottom:16px">
        <div class="card-header">
          <h2 class="card-title">数据导出下载（可直接导入 Notion 与 Obsidian）</h2>
        </div>
        <p class="page-sub" style="margin:0 0 12px">
          一键打包当前账号全部数据：<strong>Notion 格式</strong>包含带 UTF-8 BOM 的 <code>Tasks.csv</code> / <code>Goals_OKR.csv</code> 及 Markdown 页面；<strong>Obsidian 格式</strong>包含 YAML Frontmatter、<code>[[双向链接]]</code>、每日笔记与 MOC 索引页。
        </p>
        <div class="form-row" style="margin-bottom:12px;gap:14px">
          <label style="display:inline-flex;align-items:center;gap:6px;font-size:13px"><input type="checkbox" id="exp-tasks" checked /> 日程任务</label>
          <label style="display:inline-flex;align-items:center;gap:6px;font-size:13px"><input type="checkbox" id="exp-goals" checked /> OKR 目标</label>
          <label style="display:inline-flex;align-items:center;gap:6px;font-size:13px"><input type="checkbox" id="exp-drafts" checked /> 计划草案</label>
          <label style="display:inline-flex;align-items:center;gap:6px;font-size:13px"><input type="checkbox" id="exp-reviews" checked /> 周期复盘</label>
        </div>
        <div class="form-row">
          <button type="button" class="btn btn-primary btn-sm" data-exp-fmt="bundle">导出全量双格式包（Notion + Obsidian）</button>
          <button type="button" class="btn btn-sm" data-exp-fmt="obsidian">仅导出 Obsidian Vault ZIP</button>
          <button type="button" class="btn btn-sm" data-exp-fmt="notion">仅导出 Notion Import ZIP</button>
        </div>
      </div>

      <div class="card">
        <div class="card-header">
          <h2 class="card-title">数据库定时自动备份</h2>
          <span class="badge ${cfg.enabled ? "badge-done" : "badge-draft"}">${cfg.enabled ? `${cfg.frequency === "weekly" ? dowLabels[cfg.day_of_week] || "每周" : "每天"} ${String(cfg.hour ?? 3).padStart(2, "0")}:${String(cfg.minute ?? 0).padStart(2, "0")}` : "已关闭"}</span>
        </div>
        <p class="page-sub" style="margin:0 0 12px">
          使用 SQLite 在线热备份引擎按你指定的时间自动快照备份当前账号独立数据库，并按保留份数自动清理旧快照。${cfg.last_backup_at ? `上次备份：<code>${escapeHtml(cfg.last_backup_at)}</code>` : ""}
        </p>

        <label style="display:flex;align-items:center;gap:8px;font-size:13px;color:var(--text-strong);cursor:pointer;margin-bottom:12px">
          <input type="checkbox" id="bkp-enabled" ${cfg.enabled ? "checked" : ""} />
          <span>启用定时自动备份</span>
        </label>

        <div class="grid-3" style="margin-bottom:12px">
          <div class="form-group">
            <label class="field-label">备份频率</label>
            <select id="bkp-freq" class="select">
              <option value="daily" ${cfg.frequency !== "weekly" ? "selected" : ""}>每天定时备份</option>
              <option value="weekly" ${cfg.frequency === "weekly" ? "selected" : ""}>每周定时备份</option>
            </select>
          </div>
          <div class="form-group" id="bkp-dow-wrap" style="${cfg.frequency === "weekly" ? "" : "opacity:0.5"}">
            <label class="field-label">每周星期（周备份生效）</label>
            <select id="bkp-dow" class="select">
              ${Object.entries(dowLabels).map(([k, v]) => `<option value="${k}" ${cfg.day_of_week === k ? "selected" : ""}>${v}</option>`).join("")}
            </select>
          </div>
          <div class="form-group">
            <label class="field-label">备份触发时间</label>
            <div id="bkp-time-slot"></div>
          </div>
        </div>

        <div class="grid-2" style="margin-bottom:12px">
          <div class="form-group">
            <label class="field-label">保留最近备份份数（1–90）</label>
            <input id="bkp-retain" type="number" min="1" max="90" class="input" value="${Number(cfg.retain_count || 14)}" />
          </div>
          <div class="form-group" style="display:flex;align-items:flex-end">
            <label style="display:flex;align-items:center;gap:8px;font-size:13px;color:var(--text-strong);cursor:pointer;padding-bottom:8px">
              <input type="checkbox" id="bkp-encrypt" ${cfg.encrypt_backup ? "checked" : ""} />
              <span>使用自定义加密密文加密备份文件（<code>.db.enc</code>）</span>
            </label>
          </div>
        </div>

        <div class="form-row" style="margin-bottom:16px">
          <button type="button" class="btn btn-primary btn-sm" id="btn-bkp-save">保存备份策略</button>
          <button type="button" class="btn btn-sm" id="btn-bkp-run">立即手动备份一次</button>
        </div>

        <div class="field-label" style="margin-bottom:8px">历史备份快照 (${backups.length})</div>
        ${
          backups.length
            ? backups
                .map(
                  (b) => `
              <div class="comment-item" style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px">
                <div style="min-width:0">
                  <div style="font-weight:500;font-size:13px;color:var(--text-strong);word-break:break-all">
                    ${b.encrypted ? "" : ""}${escapeHtml(b.filename)}
                  </div>
                  <div style="font-size:11.5px;color:var(--text-muted);margin-top:2px">
                    ${fmtSize(b.size_bytes)} · ${escapeHtml(b.modified_at)}${b.encrypted ? " · AES-256-GCM 加密" : ""}
                  </div>
                </div>
                <div class="form-row">
                  <button type="button" class="btn btn-sm btn-bkp-dl" data-file="${escapeHtml(b.filename)}">下载</button>
                  <button type="button" class="btn btn-danger btn-sm btn-bkp-del" data-file="${escapeHtml(b.filename)}">删除</button>
                </div>
              </div>`
                )
                .join("")
            : `<div class="empty-state" style="padding:18px 8px">暂无历史快照，点击「立即手动备份一次」或等待定时备份触发。</div>`
        }
      </div>
    `;

    const fmtHM = window.NotionPickers.formatHM;
    const tp = window.NotionPickers.mountTimePicker("bkp-time-slot", {
      id: "bkp-time",
      value: fmtHM(cfg.hour ?? 3, cfg.minute ?? 0),
      quickTimes: ["02:00", "03:00", "04:00", "12:00", "23:00", "23:30"],
    });
    const freqSel = document.getElementById("bkp-freq");
    const dowWrap = document.getElementById("bkp-dow-wrap");
    if (freqSel && dowWrap) {
      freqSel.onchange = () => { dowWrap.style.opacity = freqSel.value === "weekly" ? "1" : "0.5"; };
    }

    document.querySelectorAll("[data-exp-fmt]").forEach((btn) => {
      btn.onclick = async () => {
        const fmt = btn.dataset.expFmt;
        const qs = new URLSearchParams({
          format: fmt,
          include_tasks: String(document.getElementById("exp-tasks").checked),
          include_goals: String(document.getElementById("exp-goals").checked),
          include_drafts: String(document.getElementById("exp-drafts").checked),
          include_reviews: String(document.getElementById("exp-reviews").checked),
        });
        btn.disabled = true;
        try {
          const fname = await downloadAuthenticated(`/api/export/download?${qs.toString()}`, `clotho-export-${fmt}.zip`);
          toast(`导出成功，正在下载 ${fname}`, "success");
        } catch (err) {
          toast(err.message, "error");
        } finally {
          btn.disabled = false;
        }
      };
    });

    document.getElementById("btn-bkp-save").onclick = async () => {
      const [h, m] = (tp.getValue() || "03:00").split(":").map(Number);
      try {
        await request("/api/backups/config", {
          method: "PUT",
          body: JSON.stringify({
            enabled: document.getElementById("bkp-enabled").checked,
            frequency: document.getElementById("bkp-freq").value,
            day_of_week: document.getElementById("bkp-dow").value,
            hour: Number.isFinite(h) ? h : 3,
            minute: Number.isFinite(m) ? m : 0,
            retain_count: Math.max(1, Math.min(90, Number(document.getElementById("bkp-retain").value || 14))),
            encrypt_backup: document.getElementById("bkp-encrypt").checked,
          }),
        });
        toast("定时备份策略已保存", "success");
        await renderBackupExportSettingsTab();
      } catch (err) { toast(err.message, "error"); }
    };

    document.getElementById("btn-bkp-run").onclick = async () => {
      const btn = document.getElementById("btn-bkp-run");
      btn.disabled = true;
      btn.textContent = "备份中…";
      try {
        const res = await request("/api/backups/run", { method: "POST" });
        toast(`备份成功：${res.backup.filename}`, "success");
        await renderBackupExportSettingsTab();
      } catch (err) {
        toast(err.message, "error");
        btn.disabled = false;
        btn.textContent = "立即手动备份一次";
      }
    };

    document.querySelectorAll(".btn-bkp-dl").forEach((btn) => {
      btn.onclick = async () => {
        try {
          const fname = btn.dataset.file;
          await downloadAuthenticated(`/api/backups/${encodeURIComponent(fname)}/download`, fname);
        } catch (err) { toast(err.message, "error"); }
      };
    });
    document.querySelectorAll(".btn-bkp-del").forEach((btn) => {
      btn.onclick = async () => {
        const fname = btn.dataset.file;
        if (!confirm(`确定删除备份快照 ${fname} 吗？`)) return;
        try {
          await request(`/api/backups/${encodeURIComponent(fname)}`, { method: "DELETE" });
          toast("备份已删除");
          await renderBackupExportSettingsTab();
        } catch (err) { toast(err.message, "error"); }
      };
    });
  }

  async function renderLogsSettingsTab() {
    const body = document.getElementById("settings-body");
    if (!body) return;
    body.innerHTML = `
      <div class="card">
        <div class="card-header">
          <h2 class="card-title">系统运行日志（自动脱敏 · 便于故障排查）</h2>
          <span class="badge badge-draft" id="logs-count-badge">加载中…</span>
        </div>
        <div class="form-row" style="margin-bottom:12px">
          <select id="logs-level-sel" class="select" style="width:auto;min-width:116px">
            <option value="ALL">全部级别</option>
            <option value="INFO">INFO</option>
            <option value="WARNING">WARNING</option>
            <option value="ERROR">ERROR</option>
          </select>
          <input id="logs-kw-input" class="input" style="flex:1;min-width:160px" placeholder="按接口路径、关键词或 req_id 过滤…" />
          <button type="button" class="btn btn-primary btn-sm" id="btn-logs-refresh">刷新</button>
          <button type="button" class="btn btn-sm" id="btn-logs-download">下载完整日志</button>
          <button type="button" class="btn btn-ghost btn-sm" id="btn-logs-clear">清空视图</button>
        </div>
        <div id="logs-list-box" style="max-height:460px;overflow-y:auto;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px;line-height:1.55;background:var(--surface-subtle);border:1px solid var(--border);border-radius:10px;padding:10px">
          加载中…
        </div>
      </div>
    `;

    const loadLogs = async () => {
      const lvl = document.getElementById("logs-level-sel")?.value || "ALL";
      const kw = (document.getElementById("logs-kw-input")?.value || "").trim();
      const box = document.getElementById("logs-list-box");
      const badge = document.getElementById("logs-count-badge");
      if (!box) return;
      try {
        const qs = new URLSearchParams({ level: lvl, keyword: kw, limit: "200" });
        const res = await request(`/api/system/logs?${qs.toString()}`);
        const list = res.logs || [];
        if (badge) badge.textContent = `最近 ${list.length} 条`;
        if (!list.length) {
          box.innerHTML = `<div class="empty-state" style="padding:20px 8px">暂无匹配日志记录</div>`;
          return;
        }
        box.innerHTML = list
          .map((e) => {
            const color =
              e.level === "ERROR" || e.level === "CRITICAL"
                ? "var(--danger)"
                : e.level === "WARNING"
                ? "#d97706"
                : "var(--text-muted)";
            return `<div style="padding:4px 2px;border-bottom:1px solid var(--border-secondary);word-break:break-all"><span style="color:var(--text-faint)">${escapeHtml(e.ts)}</span> <strong style="color:${color}">[${escapeHtml(e.level)}]</strong> <span style="color:var(--accent)">${escapeHtml(e.logger)}</span> ${escapeHtml(e.message)}</div>`;
          })
          .join("");
      } catch (err) {
        box.textContent = `日志加载失败：${err.message}`;
      }
    };

    document.getElementById("btn-logs-refresh").onclick = loadLogs;
    document.getElementById("logs-level-sel").onchange = loadLogs;
    document.getElementById("logs-kw-input").onkeydown = (e) => { if (e.key === "Enter") loadLogs(); };
    document.getElementById("btn-logs-download").onclick = async () => {
      try {
        await downloadAuthenticated("/api/system/logs/download", "clotho-runtime-logs.log");
        toast("已开始下载运行日志", "success");
      } catch (err) { toast(err.message, "error"); }
    };
    document.getElementById("btn-logs-clear").onclick = async () => {
      try {
        await request("/api/system/logs/clear", { method: "POST" });
        toast("已清空内存日志缓冲");
        await loadLogs();
      } catch (err) { toast(err.message, "error"); }
    };
    await loadLogs();
  }

  function renderScheduleSettingsTab() {
    const rules = state.appSettings.schedule_rules || {};
    const daily = rules.daily || { enabled: true, hour: 21, minute: 30 };
    const weekly = rules.weekly || { enabled: true, day_of_week: "sun", hour: 20, minute: 0 };
    const monthly = rules.monthly || { enabled: true, day: 25, hour: 20, minute: 0 };
    const yearly = rules.yearly || { enabled: true, month: 12, day: 1, hour: 10, minute: 0 };

    const revRules = state.appSettings.review_schedule_rules || {};
    const revWeek = revRules.week || { enabled: true, day_of_week: "sun", hour: 21, minute: 0 };
    const revMonth = revRules.month || { enabled: true, day: 28, hour: 21, minute: 0 };
    const revYear = revRules.year || { enabled: true, month: 12, day: 31, hour: 20, minute: 0 };

    const dowLabels = { sun: "每周日", sat: "每周六", fri: "每周五", mon: "每周一" };
    const fmtHM = window.NotionPickers.formatHM;

    const body = document.getElementById("settings-body");
    body.innerHTML = `
      <div class="field-label" style="margin-bottom:8px">自动生成计划草案定时规则</div>
      <div class="grid-2" style="margin-bottom:22px">
        <div class="kpi-card">
          <label style="display:flex;justify-content:space-between;font-weight:600;margin-bottom:10px">
            <span>每日 · 次日计划草案</span><input type="checkbox" id="sc-d-en" ${daily.enabled ? "checked" : ""} />
          </label>
          <div class="form-group"><label class="field-label">提醒与起草时间</label><div id="sc-d-time-slot"></div></div>
          <button class="btn btn-sm" data-trig="day">立即试跑一次</button>
        </div>

        <div class="kpi-card">
          <label style="display:flex;justify-content:space-between;font-weight:600;margin-bottom:10px">
            <span>每周 · 次周计划草案</span><input type="checkbox" id="sc-w-en" ${weekly.enabled ? "checked" : ""} />
          </label>
          <div class="form-row">
            <div class="form-group" style="max-width:116px"><label class="field-label">触发星期</label>
              <select id="sc-w-dow" class="select">
                ${["sun", "sat", "fri", "mon"].map((d) => `<option value="${d}" ${weekly.day_of_week === d ? "selected" : ""}>${dowLabels[d]}</option>`).join("")}
              </select>
            </div>
            <div class="form-group"><label class="field-label">时间</label><div id="sc-w-time-slot"></div></div>
          </div>
          <button class="btn btn-sm" data-trig="week">立即试跑一次</button>
        </div>

        <div class="kpi-card">
          <label style="display:flex;justify-content:space-between;font-weight:600;margin-bottom:10px">
            <span>每月最后一周 · 次月目标草案</span><input type="checkbox" id="sc-m-en" ${monthly.enabled ? "checked" : ""} />
          </label>
          <div class="form-row">
            <div class="form-group" style="max-width:116px"><label class="field-label">每月几号</label>
              <select id="sc-m-day" class="select">
                ${Array.from({ length: 28 }, (_, i) => i + 1).map((d) => `<option value="${d}" ${Number(monthly.day) === d ? "selected" : ""}>每月 ${d} 日</option>`).join("")}
              </select>
            </div>
            <div class="form-group"><label class="field-label">时间</label><div id="sc-m-time-slot"></div></div>
          </div>
          <button class="btn btn-sm" data-trig="month">立即试跑一次</button>
        </div>

        <div class="kpi-card">
          <label style="display:flex;justify-content:space-between;font-weight:600;margin-bottom:10px">
            <span>每年最后一月 · 次年目标草案</span><input type="checkbox" id="sc-y-en" ${yearly.enabled ? "checked" : ""} />
          </label>
          <div class="form-row">
            <div class="form-group" style="max-width:96px"><label class="field-label">月份</label>
              <select id="sc-y-mo" class="select">
                ${Array.from({ length: 12 }, (_, i) => i + 1).map((m) => `<option value="${m}" ${Number(yearly.month) === m ? "selected" : ""}>${m} 月</option>`).join("")}
              </select>
            </div>
            <div class="form-group" style="max-width:92px"><label class="field-label">日期</label>
              <select id="sc-y-day" class="select">
                ${Array.from({ length: 28 }, (_, i) => i + 1).map((d) => `<option value="${d}" ${Number(yearly.day) === d ? "selected" : ""}>${d} 日</option>`).join("")}
              </select>
            </div>
            <div class="form-group"><label class="field-label">时间</label><div id="sc-y-time-slot"></div></div>
          </div>
          <button class="btn btn-sm" data-trig="year">立即试跑一次</button>
        </div>
      </div>

      <div class="field-label" style="margin-bottom:8px">自动生成复盘总结与回写 OKR 定时规则</div>
      <div class="grid-3" style="margin-bottom:18px">
        <div class="kpi-card">
          <label style="display:flex;justify-content:space-between;font-weight:600;margin-bottom:10px">
            <span>自动周复盘</span><input type="checkbox" id="rv-w-en" ${revWeek.enabled ? "checked" : ""} />
          </label>
          <div class="form-group"><label class="field-label">触发星期</label>
            <select id="rv-w-dow" class="select">
              ${["sun", "sat", "fri", "mon"].map((d) => `<option value="${d}" ${revWeek.day_of_week === d ? "selected" : ""}>${dowLabels[d]}</option>`).join("")}
            </select>
          </div>
          <div class="form-group"><label class="field-label">自动生成时间</label><div id="rv-w-time-slot"></div></div>
          <button class="btn btn-sm" data-trig-rev="week">立即试跑周复盘</button>
        </div>

        <div class="kpi-card">
          <label style="display:flex;justify-content:space-between;font-weight:600;margin-bottom:10px">
            <span>自动月复盘</span><input type="checkbox" id="rv-m-en" ${revMonth.enabled ? "checked" : ""} />
          </label>
          <div class="form-group"><label class="field-label">每月几号</label>
            <select id="rv-m-day" class="select">
              ${Array.from({ length: 28 }, (_, i) => i + 1).map((d) => `<option value="${d}" ${Number(revMonth.day) === d ? "selected" : ""}>每月 ${d} 日</option>`).join("")}
            </select>
          </div>
          <div class="form-group"><label class="field-label">自动生成时间</label><div id="rv-m-time-slot"></div></div>
          <button class="btn btn-sm" data-trig-rev="month">立即试跑月复盘</button>
        </div>

        <div class="kpi-card">
          <label style="display:flex;justify-content:space-between;font-weight:600;margin-bottom:10px">
            <span>自动年复盘</span><input type="checkbox" id="rv-y-en" ${revYear.enabled ? "checked" : ""} />
          </label>
          <div class="form-row">
            <div class="form-group"><label class="field-label">月份</label>
              <select id="rv-y-mo" class="select">
                ${Array.from({ length: 12 }, (_, i) => i + 1).map((m) => `<option value="${m}" ${Number(revYear.month) === m ? "selected" : ""}>${m} 月</option>`).join("")}
              </select>
            </div>
            <div class="form-group"><label class="field-label">日期</label>
              <select id="rv-y-day" class="select">
                ${Array.from({ length: 31 }, (_, i) => i + 1).map((d) => `<option value="${d}" ${Number(revYear.day) === d ? "selected" : ""}>${d} 日</option>`).join("")}
              </select>
            </div>
          </div>
          <div class="form-group"><label class="field-label">自动生成时间</label><div id="rv-y-time-slot"></div></div>
          <button class="btn btn-sm" data-trig-rev="year">立即试跑年复盘</button>
        </div>
      </div>

      <button class="btn btn-primary btn-sm" id="btn-save-sched">保存全部定时规则并热加载</button>

      <div class="section-block" style="margin-top:22px">
        <div class="field-label">后台活跃定时任务 (${(state.schedulerJobs || []).length})</div>
        ${(state.schedulerJobs || []).map((j) => `<div class="comment-item"><code>${escapeHtml(j.id)}</code> &nbsp;下次触发：${escapeHtml(j.next_run_time || "未调度")}</div>`).join("") || `<p class="page-sub">暂无活跃定时任务</p>`}
      </div>
    `;

    const pDaily = window.NotionPickers.mountTimePicker("sc-d-time-slot", { id: "sc-d-time", value: fmtHM(daily.hour, daily.minute), quickTimes: ["20:30", "21:00", "21:30", "22:00"] });
    const pWeekly = window.NotionPickers.mountTimePicker("sc-w-time-slot", { id: "sc-w-time", value: fmtHM(weekly.hour, weekly.minute), quickTimes: ["10:00", "18:00", "20:00", "21:00"] });
    const pMonthly = window.NotionPickers.mountTimePicker("sc-m-time-slot", { id: "sc-m-time", value: fmtHM(monthly.hour, monthly.minute), quickTimes: ["10:00", "18:00", "20:00", "21:00"] });
    const pYearly = window.NotionPickers.mountTimePicker("sc-y-time-slot", { id: "sc-y-time", value: fmtHM(yearly.hour, yearly.minute || 0), quickTimes: ["09:00", "10:00", "15:00", "20:00"] });

    const pRevW = window.NotionPickers.mountTimePicker("rv-w-time-slot", { id: "rv-w-time", value: fmtHM(revWeek.hour, revWeek.minute), quickTimes: ["19:00", "20:00", "21:00", "22:00"] });
    const pRevM = window.NotionPickers.mountTimePicker("rv-m-time-slot", { id: "rv-m-time", value: fmtHM(revMonth.hour, revMonth.minute), quickTimes: ["19:00", "20:00", "21:00", "22:00"] });
    const pRevY = window.NotionPickers.mountTimePicker("rv-y-time-slot", { id: "rv-y-time", value: fmtHM(revYear.hour, revYear.minute || 0), quickTimes: ["18:00", "20:00", "21:00"] });

    document.getElementById("btn-save-sched").onclick = async () => {
      const dHM = window.NotionPickers.parseHM(pDaily.getValue());
      const wHM = window.NotionPickers.parseHM(pWeekly.getValue());
      const mHM = window.NotionPickers.parseHM(pMonthly.getValue());
      const yHM = window.NotionPickers.parseHM(pYearly.getValue());
      const rwHM = window.NotionPickers.parseHM(pRevW.getValue());
      const rmHM = window.NotionPickers.parseHM(pRevM.getValue());
      const ryHM = window.NotionPickers.parseHM(pRevY.getValue());
      try {
        await request("/api/settings", {
          method: "PUT",
          body: JSON.stringify({
            schedule_rules: {
              daily: { enabled: document.getElementById("sc-d-en").checked, hour: dHM.h, minute: dHM.m },
              weekly: { enabled: document.getElementById("sc-w-en").checked, day_of_week: document.getElementById("sc-w-dow").value, hour: wHM.h, minute: wHM.m },
              monthly: { enabled: document.getElementById("sc-m-en").checked, day: Number(document.getElementById("sc-m-day").value), hour: mHM.h, minute: mHM.m },
              yearly: { enabled: document.getElementById("sc-y-en").checked, month: Number(document.getElementById("sc-y-mo").value), day: Number(document.getElementById("sc-y-day").value), hour: yHM.h, minute: yHM.m },
            },
            review_schedule_rules: {
              week: { enabled: document.getElementById("rv-w-en").checked, day_of_week: document.getElementById("rv-w-dow").value, hour: rwHM.h, minute: rwHM.m },
              month: { enabled: document.getElementById("rv-m-en").checked, day: Number(document.getElementById("rv-m-day").value), hour: rmHM.h, minute: rmHM.m },
              year: { enabled: document.getElementById("rv-y-en").checked, month: Number(document.getElementById("rv-y-mo").value), day: Number(document.getElementById("rv-y-day").value), hour: ryHM.h, minute: ryHM.m },
            },
          }),
        });
        toast("定时规划与自动复盘规则已热加载生效", "success");
        renderSettingsView();
      } catch (err) { toast(err.message, "error"); }
    };

    document.querySelectorAll("[data-trig-rev]").forEach((btn) => {
      btn.onclick = async () => {
        btn.disabled = true;
        const old = btn.textContent;
        btn.textContent = "生成中…";
        try {
          await request(`/api/scheduler/trigger-review/${btn.dataset.trigRev}`, { method: "POST" });
          toast("已自动生成复盘并回写 OKR 进度，请前往「周期复盘」查看", "success");
        } catch (err) { toast(err.message, "error"); }
        finally { btn.disabled = false; btn.textContent = old; }
      };
    });

    document.querySelectorAll("[data-trig]").forEach((btn) => {
      btn.onclick = async () => {
        btn.disabled = true;
        btn.textContent = "执行中…";
        try {
          await request(`/api/scheduler/trigger/${btn.dataset.trig}`, { method: "POST" });
          toast("已触发规划提醒与草案生成，请前往「计划拟定」查看", "success");
          await refreshGlobalStatus();
        } catch (err) { toast(err.message, "error"); }
        finally { btn.disabled = false; btn.textContent = "立即试跑一次"; }
      };
    });
  }

  function urlBase64ToUint8Array(base64String) {
    const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
    const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
    const rawData = window.atob(base64);
    const outputArray = new Uint8Array(rawData.length);
    for (let i = 0; i < rawData.length; i += 1) {
      outputArray[i] = rawData.charCodeAt(i);
    }
    return outputArray;
  }

  function isIOSBrowserDevice() {
    return /iPhone|iPad|iPod/i.test(navigator.userAgent || "") || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  }

  function isStandalonePWA() {
    return Boolean(
      (window.matchMedia && window.matchMedia("(display-mode: standalone)").matches) ||
      window.navigator.standalone === true
    );
  }

  async function getReadyServiceWorkerReg() {
    if (!("serviceWorker" in navigator)) return null;
    try {
      let reg = await navigator.serviceWorker.getRegistration();
      if (!reg) {
        reg = await navigator.serviceWorker.register("/sw.js");
      }
      return await navigator.serviceWorker.ready;
    } catch {
      return null;
    }
  }

  async function postWebPushSubscription(sub) {
    const json = sub && typeof sub.toJSON === "function" ? sub.toJSON() : null;
    if (!json || !json.endpoint || !json.keys || !json.keys.p256dh || !json.keys.auth) {
      throw new Error("浏览器未返回有效的推送订阅密钥。");
    }
    return request("/api/notifications/subscribe", {
      method: "POST",
      body: JSON.stringify({
        endpoint: json.endpoint,
        keys: { p256dh: json.keys.p256dh, auth: json.keys.auth },
      }),
    });
  }

  async function syncExistingWebPushSubscriptionSilently() {
    try {
      if (!("serviceWorker" in navigator) || !("PushManager" in window)) return;
      if (typeof Notification === "undefined" || Notification.permission !== "granted") return;
      const reg = await getReadyServiceWorkerReg();
      if (!reg || !reg.pushManager) return;
      const existing = await reg.pushManager.getSubscription();
      if (existing) {
        await postWebPushSubscription(existing).catch(() => null);
      }
    } catch {
      // Non-fatal background sync
    }
  }

  async function subscribeCurrentDeviceWebPush() {
    if (!window.isSecureContext) {
      throw new Error("系统推送需要 HTTPS 安全域名环境（请访问 https://clotho-server.top）。");
    }
    if (!("serviceWorker" in navigator) || !("PushManager" in window) || typeof Notification === "undefined") {
      if (isIOSBrowserDevice() && !isStandalonePWA()) {
        throw new Error("请先在 Safari 点击底部分享按钮 →「添加到主屏幕」，再从桌面 Clotho 图标打开即可开启推送。");
      }
      throw new Error("当前浏览器暂不支持 Web Push 系统推送。");
    }

    const perm = await Notification.requestPermission();
    if (perm !== "granted") {
      throw new Error(perm === "denied" ? "通知权限已被系统拒绝，请前往系统设置 → 通知 → Clotho 重新允许。" : "你取消了通知授权，请重试并点击「允许」。");
    }

    const reg = await getReadyServiceWorkerReg();
    if (!reg || !reg.pushManager) {
      throw new Error("Service Worker 未就绪，请刷新页面后重试。");
    }

    const keyRes = await request("/api/notifications/vapid-key");
    const pubKey = (keyRes && keyRes.public_key) || "";
    if (!pubKey) {
      throw new Error("服务端尚未初始化 VAPID 公钥，请检查后端日志。");
    }

    const appServerKey = urlBase64ToUint8Array(pubKey);
    let sub = await reg.pushManager.getSubscription();
    if (sub) {
      // Ensure existing subscription matches current server VAPID key
      try {
        await postWebPushSubscription(sub);
        return sub;
      } catch {
        await sub.unsubscribe().catch(() => null);
        sub = null;
      }
    }

    try {
      sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: appServerKey,
      });
    } catch (err) {
      // Retry cleanly once after clearing any stale subscription with a mismatched applicationServerKey
      const oldSub = await reg.pushManager.getSubscription().catch(() => null);
      if (oldSub) {
        await oldSub.unsubscribe().catch(() => null);
        sub = await reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: appServerKey,
        });
      } else {
        throw err;
      }
    }

    await postWebPushSubscription(sub);
    return sub;
  }

  async function unsubscribeCurrentDeviceWebPush() {
    const reg = await getReadyServiceWorkerReg();
    if (!reg || !reg.pushManager) return;
    const sub = await reg.pushManager.getSubscription();
    if (!sub) return;
    const ep = sub.endpoint;
    await sub.unsubscribe().catch(() => null);
    if (ep) {
      await request("/api/notifications/subscribe", {
        method: "DELETE",
        body: JSON.stringify({ endpoint: ep }),
      }).catch(() => null);
    }
  }

  function renderNotificationsSettingsTab() {
    const ncfg = state.appSettings.notification_config || {};
    const defRem = ncfg.default_remind_before_minutes === null ? "none" : String(ncfg.default_remind_before_minutes ?? 15);
    const lanPrefer = ncfg.lan_prefer_in_app !== false;
    const webPushEnabled = ncfg.web_push_enabled !== false;
    const barkEnabled = Boolean(ncfg.bark_enabled);
    const body = document.getElementById("settings-body");
    body.innerHTML = `
      <div class="card" style="margin-bottom:16px">
        <div class="card-header">
          <h2 class="card-title">本机系统级推送（PWA Web Push · 不开 App 也能锁屏提醒）</h2>
          <span class="badge badge-draft" id="webpush-status-badge">检测中…</span>
        </div>
        <p class="page-sub" style="margin:0 0 12px">
          依托云端 HTTPS（<code>clotho-server.top</code>）直连苹果 / 安卓系统级推送通道，手机彻底关闭 Clotho 后台也能准时弹出带 Clotho 图标的锁屏提醒，点击通知直达日程。
        </p>
        <div id="webpush-status-box" style="font-size:13px;color:var(--text-muted);line-height:1.65;margin-bottom:12px">正在检测当前设备推送能力…</div>
        <div class="form-row" id="webpush-actions-row">
          <button type="button" class="btn btn-primary btn-sm" id="btn-enable-webpush">开启本机系统推送</button>
          <button type="button" class="btn btn-sm hidden" id="btn-disable-webpush">关闭本机推送</button>
          <button type="button" class="btn btn-sm" id="btn-test-webpush">发送测试提醒</button>
        </div>
      </div>

      <div class="card">
        <div class="card-header">
          <h2 class="card-title">更多提醒与兜底通道</h2>
        </div>

        <div class="form-group">
          <label class="field-label">采纳日计划后默认开启日程提醒</label>
          <select id="ntf-default-rem" class="select">
            <option value="none" ${defRem === "none" ? "selected" : ""}>不默认开启（需单条手动设置）</option>
            <option value="15" ${defRem === "15" ? "selected" : ""}>提前 15 分钟（推荐）</option>
            <option value="30" ${defRem === "30" ? "selected" : ""}>提前 30 分钟</option>
            <option value="60" ${defRem === "60" ? "selected" : ""}>提前 60 分钟</option>
            <option value="720" ${defRem === "720" ? "selected" : ""}>提前半天（12 小时）</option>
            <option value="1440" ${defRem === "1440" ? "selected" : ""}>提前 1 天</option>
            <option value="4320" ${defRem === "4320" ? "selected" : ""}>提前 3 天</option>
          </select>
        </div>

        <label style="display:flex;align-items:center;gap:8px;font-size:13px;color:var(--text-strong);cursor:pointer;margin-bottom:14px">
          <input type="checkbox" id="ntf-webpush-enabled" ${webPushEnabled ? "checked" : ""} />
          <span>启用云端 PWA Web Push 系统推送（向已订阅设备下发锁屏通知）</span>
        </label>

        <label style="display:flex;align-items:center;gap:8px;font-size:13px;color:var(--text-strong);cursor:pointer;margin-bottom:10px">
          <input type="checkbox" id="ntf-bark-enabled" ${barkEnabled ? "checked" : ""} />
          <span>启用 Bark 推送（默认关闭；开启后才会向下方 Bark URL 发送提醒）</span>
        </label>
        <div class="form-group" id="ntf-bark-group" style="${barkEnabled ? "" : "opacity:0.55"}">
          <label class="field-label">Bark 推送 URL（在 App Store 装免费 Bark 后复制专属 URL）</label>
          <input id="ntf-bark" class="input" value="${escapeHtml(ncfg.bark_url || "")}" placeholder="https://api.day.app/你的Key" ${barkEnabled ? "" : "disabled"} />
        </div>
        <div class="form-group">
          <label class="field-label">机器人 Webhook（可选：自动兼容飞书 / 钉钉 / Slack / Discord）</label>
          <input id="ntf-webhook" class="input" value="${escapeHtml(ncfg.webhook_url || "")}" placeholder="https://open.feishu.cn/open-apis/bot/v2/hook/..." />
        </div>

        <div class="notion-callout blue" style="margin-bottom:14px">
          <div class="callout-content">
            <div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;margin-bottom:6px">
              <strong style="font-size:13.5px;color:var(--text-strong)">局域网智能推送模式（本地部署时适用）</strong>
              <button type="button" class="btn btn-sm" id="btn-refresh-lan-status">刷新检测</button>
            </div>
            <label style="display:flex;align-items:center;gap:8px;font-size:13px;color:var(--text-strong);cursor:pointer;margin-bottom:8px">
              <input type="checkbox" id="ntf-lan-prefer" ${lanPrefer ? "checked" : ""} />
              <span>启用局域网智能切换（同局域网时跳过 Bark 仅走站内推送；云端服务器部署不受影响）</span>
            </label>
            <div id="ntf-lan-status-box" style="font-size:12px;color:var(--text-muted);line-height:1.5">正在检测局域网状态…</div>
          </div>
        </div>

        <div class="form-row">
          <button class="btn btn-primary btn-sm" id="btn-save-ntf">保存推送配置</button>
          <button class="btn btn-sm" id="btn-test-ntf">发送测试提醒</button>
        </div>
      </div>
    `;

    const refreshWebPushState = async () => {
      const badge = document.getElementById("webpush-status-badge");
      const box = document.getElementById("webpush-status-box");
      const enBtn = document.getElementById("btn-enable-webpush");
      const disBtn = document.getElementById("btn-disable-webpush");
      if (!badge || !box || !enBtn || !disBtn) return;

      let serverSubs = [];
      try {
        const subInfo = await request("/api/notifications/subscriptions");
        serverSubs = subInfo.subscriptions || [];
      } catch {
        serverSubs = [];
      }

      const isIOS = isIOSBrowserDevice();
      const isPWA = isStandalonePWA();
      const hasSW = "serviceWorker" in navigator;
      const hasPush = "PushManager" in window && typeof Notification !== "undefined";

      if (isIOS && !isPWA) {
        badge.className = "badge badge-P1";
        badge.textContent = "需添加到主屏幕";
        enBtn.classList.add("hidden");
        disBtn.classList.add("hidden");
        box.innerHTML = `
          <div class="notion-callout yellow" style="margin:0;padding:10px 12px">
            <div class="callout-content" style="font-size:12.5px;line-height:1.65">
              <strong>iPhone 开启免打开后台推送只需 3 步（iOS 16.4+ 原生支持）：</strong><br/>
              1. 点击 Safari 底部中间的 <strong>分享图标</strong>（方框向上箭头）<br/>
              2. 下滑点击 <strong>「添加到主屏幕」</strong>（名称 Clotho）<br/>
              3. 返回手机桌面，从 <strong>Clotho 桌面图标</strong> 打开并回到本页，点击「开启本机系统推送」即可！
              ${serverSubs.length ? `<div style="margin-top:6px;color:var(--text-muted)">当前账号已有 <strong>${serverSubs.length}</strong> 台其他设备开启了系统推送。</div>` : ""}
            </div>
          </div>`;
        return;
      }

      if (!window.isSecureContext) {
        badge.className = "badge badge-P1";
        badge.textContent = "需 HTTPS 域名";
        enBtn.disabled = true;
        disBtn.classList.add("hidden");
        box.innerHTML = `当前访问地址不是 HTTPS，请通过 <code>https://clotho-server.top</code> 打开以开启系统级推送。`;
        return;
      }

      if (!hasSW || !hasPush) {
        badge.className = "badge badge-draft";
        badge.textContent = "当前环境不支持";
        enBtn.disabled = true;
        disBtn.classList.add("hidden");
        box.innerHTML = `当前客户端（如 macOS 桌面内嵌 WebView）不支持 Web Push；请在 <strong>iPhone Safari 添加到主屏幕</strong> 或 Chrome / Safari 浏览器中开启。${serverSubs.length ? `（当前账号已绑定 <strong>${serverSubs.length}</strong> 台推送设备）` : ""}`;
        return;
      }

      const perm = Notification.permission;
      const reg = await getReadyServiceWorkerReg();
      const localSub = reg && reg.pushManager ? await reg.pushManager.getSubscription().catch(() => null) : null;
      const isBoundOnServer = Boolean(localSub && serverSubs.some((s) => s.endpoint === localSub.endpoint));

      if (perm === "denied") {
        badge.className = "badge badge-P0";
        badge.textContent = "通知权限被拒绝";
        enBtn.classList.remove("hidden");
        enBtn.disabled = false;
        enBtn.textContent = "重新尝试开启";
        disBtn.classList.add("hidden");
        box.innerHTML = `系统通知权限已被拒绝。请在手机/电脑的 <strong>系统设置 → 通知 → Clotho</strong> 中重新打开「允许通知」，再回到本页点击开启。`;
        return;
      }

      if (localSub && isBoundOnServer) {
        badge.className = "badge badge-done";
        badge.textContent = "本机已开启";
        enBtn.classList.add("hidden");
        disBtn.classList.remove("hidden");
        const platforms = [...new Set(serverSubs.map((s) => s.platform).filter(Boolean))].join(" / ");
        box.innerHTML = `当前设备已成功接入云端系统推送（当前账号共绑定 <strong>${serverSubs.length}</strong> 台设备${platforms ? `：${escapeHtml(platforms)}` : ""}）。即使关闭 Clotho，到点也会自动弹出系统锁屏通知。`;
      } else if (localSub && !isBoundOnServer) {
        badge.className = "badge badge-P1";
        badge.textContent = "待同步绑定";
        enBtn.classList.remove("hidden");
        enBtn.disabled = false;
        enBtn.textContent = "同步绑定到当前账号";
        disBtn.classList.remove("hidden");
        box.innerHTML = `检测到本机已有浏览器推送订阅，但尚未绑定到当前登录账号，点击下方按钮立即同步绑定。`;
      } else {
        badge.className = "badge badge-draft";
        badge.textContent = "未开启";
        enBtn.classList.remove("hidden");
        enBtn.disabled = false;
        enBtn.textContent = "开启本机系统推送";
        disBtn.classList.add("hidden");
        box.innerHTML = `本机尚未开启系统推送${serverSubs.length ? `（当前账号已有 <strong>${serverSubs.length}</strong> 台其他设备开启）` : ""}。点击下方按钮并允许通知权限，即可实现不打开 Clotho 也能准时收到日程与规划提醒。`;
      }
    };

    refreshWebPushState();

    document.getElementById("btn-enable-webpush").onclick = async () => {
      const btn = document.getElementById("btn-enable-webpush");
      const oldText = btn.textContent;
      btn.disabled = true;
      btn.textContent = "正在开启…";
      try {
        await subscribeCurrentDeviceWebPush();
        toast("本机系统推送已开启！你可以点「发送测试提醒」验证锁屏通知", "success");
        await refreshWebPushState();
      } catch (err) {
        toast(err.message || "开启推送失败", "error");
        btn.disabled = false;
        btn.textContent = oldText;
      }
    };

    document.getElementById("btn-disable-webpush").onclick = async () => {
      const btn = document.getElementById("btn-disable-webpush");
      btn.disabled = true;
      try {
        await unsubscribeCurrentDeviceWebPush();
        toast("已关闭本机系统推送", "success");
        await refreshWebPushState();
      } catch (err) {
        toast(err.message || "关闭推送失败", "error");
      } finally {
        btn.disabled = false;
      }
    };

    const runTestNotification = async () => {
      try {
        const res = await request("/api/notifications/test", { method: "POST" });
        const r = res.results || {};
        const wpList = Array.isArray(r.web_push) ? r.web_push : [];
        const wpOk = wpList.filter((x) => x && x.ok).length;
        const wpFail = wpList.filter((x) => x && !x.ok);
        if (wpOk > 0) {
          toast(`测试提醒已通过系统推送送达 ${wpOk} 台设备${r.bark && r.bark.ok ? "（并同步发送 Bark）" : ""}`, "success");
        } else if (wpFail.length > 0) {
          const firstErr = wpFail[0].error || "推送网关返回失败";
          toast(`系统推送发送失败：${firstErr}`, "error");
        } else if (r.bark && r.bark.ok) {
          toast("测试提醒已通过 Bark 推送发送", "success");
        } else if (r.delivery_channel === "in_app_lan") {
          toast("测试提醒已通过 Clotho 站内推送发送（检测到移动端同局域网，已跳过 Bark）", "success");
        } else {
          toast("测试提醒已记录至 Clotho 站内提醒（尚未开启本机系统推送或配置 Bark）", "success");
        }
        await refreshWebPushState();
      } catch (err) {
        toast(err.message, "error");
      }
    };

    document.getElementById("btn-test-webpush").onclick = runTestNotification;
    document.getElementById("btn-test-ntf").onclick = runTestNotification;

    const refreshLanStatus = async () => {
      const box = document.getElementById("ntf-lan-status-box");
      if (!box) return;
      try {
        const res = await request("/api/mobile/lan-status");
        const st = res.lan_status || {};
        const pcIps = (st.server_lan_ips || []).join(" / ") || "未检测到";
        if (st.mobile_on_same_lan) {
          box.innerHTML = `<span class="badge badge-done">同局域网在线</span> &nbsp;服务端 IP：<code>${escapeHtml(pcIps)}</code> · 移动端 IP：<code>${escapeHtml(st.client_ip)}</code>（${st.age_seconds ?? 0} 秒前心跳）`;
        } else {
          const reason = st.client_ip
            ? st.online
              ? `移动端 IP <code>${escapeHtml(st.client_ip)}</code> 与服务端不在同一局域网`
              : `移动端上次心跳已过 ${st.age_seconds ?? 0} 秒`
            : `当前为云端直连模式（无需局域网心跳）`;
          box.innerHTML = `<span class="badge badge-draft">云端 / 异网模式</span> &nbsp;${reason}`;
        }
      } catch (err) {
        box.textContent = `状态检测失败：${err.message}`;
      }
    };
    refreshLanStatus();
    document.getElementById("btn-refresh-lan-status").onclick = refreshLanStatus;

    const barkToggle = document.getElementById("ntf-bark-enabled");
    const barkInput = document.getElementById("ntf-bark");
    const barkGroup = document.getElementById("ntf-bark-group");
    if (barkToggle && barkInput && barkGroup) {
      barkToggle.onchange = () => {
        const on = barkToggle.checked;
        barkInput.disabled = !on;
        barkGroup.style.opacity = on ? "1" : "0.55";
      };
    }

    document.getElementById("btn-save-ntf").onclick = async () => {
      try {
        const remVal = document.getElementById("ntf-default-rem").value;
        await request("/api/settings", {
          method: "PUT",
          body: JSON.stringify({
            notification_config: {
              bark_enabled: document.getElementById("ntf-bark-enabled").checked,
              bark_url: document.getElementById("ntf-bark").value.trim(),
              webhook_url: document.getElementById("ntf-webhook").value.trim(),
              web_push_enabled: document.getElementById("ntf-webpush-enabled").checked,
              default_remind_before_minutes: remVal === "none" ? null : Number(remVal),
              lan_prefer_in_app: document.getElementById("ntf-lan-prefer").checked,
              lan_heartbeat_ttl_seconds: ncfg.lan_heartbeat_ttl_seconds || 180,
            },
          }),
        });
        toast("推送配置已保存", "success");
        await refreshGlobalStatus();
        refreshLanStatus();
        refreshWebPushState();
      } catch (err) { toast(err.message, "error"); }
    };
  }

  function renderGeneralSettingsTab() {
    const s = state.appSettings || {};
    const syncCfg = s.sync_config || state.syncConfig || { auto_sync_enabled: true, interval_minutes: 3 };
    const autoSyncOn = syncCfg.auto_sync_enabled !== false;
    const syncMins = Math.max(1, Math.min(120, Number(syncCfg.interval_minutes) || 3));
    const body = document.getElementById("settings-body");
    body.innerHTML = `
      <div class="card" style="margin-bottom:16px">
        <div class="card-header">
          <h2 class="card-title">数据自动拉取与手动同步</h2>
          <span class="badge ${autoSyncOn ? "badge-done" : "badge-draft"}">${autoSyncOn ? `每 ${syncMins} 分钟自动拉取` : "已关闭自动拉取"}</span>
        </div>
        <p class="page-sub" style="margin:0 0 12px">
          多端（Mac 桌面端 / 网页端 / iPhone）同时使用时，系统按设定间隔静默拉取云端最新数据（正在编辑输入或打开弹窗时自动跳过不打扰）；也可随时点击顶部刷新图标或下方按钮立即同步。${state.lastDataSyncAt ? `上次同步：<code>${escapeHtml(state.lastDataSyncAt)}</code>` : ""}
        </p>
        <label style="display:flex;align-items:center;gap:8px;font-size:13px;color:var(--text-strong);cursor:pointer;margin-bottom:12px">
          <input type="checkbox" id="gen-auto-sync-en" ${autoSyncOn ? "checked" : ""} />
          <span>启用定时自动拉取最新云端数据</span>
        </label>
        <div class="form-row" style="align-items:center;margin-bottom:12px">
          <div class="form-group" style="max-width:170px;margin-bottom:0">
            <label class="field-label">拉取时间间隔（分钟，1–120）</label>
            <input id="gen-sync-mins" type="number" min="1" max="120" class="input" value="${syncMins}" />
          </div>
          <div class="quick-chips" style="margin:18px 0 0">
            ${[1, 3, 5, 10, 30]
              .map((m) => `<button type="button" class="chip-btn gen-sync-preset ${syncMins === m ? "active" : ""}" data-sync-m="${m}">${m} 分钟${m === 3 ? " (默认)" : ""}</button>`)
              .join("")}
          </div>
        </div>
        <div class="form-row">
          <button type="button" class="btn btn-primary btn-sm" id="btn-save-sync-cfg">保存拉取策略</button>
          <button type="button" class="btn btn-sm" id="btn-manual-sync-now">立即手动拉取最新数据</button>
        </div>
      </div>

      <div class="card">
        <div class="grid-2">
          <div class="form-group"><label class="field-label">时区</label><input id="gen-tz" class="input" value="${escapeHtml(s.timezone || "Asia/Shanghai")}" /></div>
          <div class="form-group"><label class="field-label">每日开工时间</label><div id="gen-ws-slot"></div></div>
          <div class="form-group"><label class="field-label">每日收工时间</label><div id="gen-we-slot"></div></div>
          <div class="form-group"><label class="field-label">午休时段</label>
            <div class="form-row" style="flex-wrap:nowrap">
              <div id="gen-ls-slot" style="flex:1"></div>
              <span style="color:var(--text-faint)">–</span>
              <div id="gen-le-slot" style="flex:1"></div>
            </div>
          </div>
        </div>
        <div class="form-group">
          <div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;margin-bottom:5px">
            <label class="field-label" style="margin-bottom:0">SOP 助理人设与规划风格（System Prompt）</label>
            <button type="button" class="btn btn-ghost btn-sm" id="btn-reset-persona">恢复最新推荐 SOP 人设</button>
          </div>
          <textarea id="gen-persona" class="textarea" style="min-height:190px">${escapeHtml(s.sop_persona || state.defaultSopPersona || "")}</textarea>
        </div>
        <button class="btn btn-primary btn-sm" id="btn-save-general">保存个人配置</button>
      </div>
    `;

    window.NotionPickers.mountTimePicker("gen-ws-slot", {
      id: "gen-ws",
      value: s.work_start || "09:00",
      quickTimes: ["07:30", "08:00", "08:30", "09:00", "09:30", "10:00"],
    });
    window.NotionPickers.mountTimePicker("gen-we-slot", {
      id: "gen-we",
      value: s.work_end || "22:00",
      quickTimes: ["18:00", "20:00", "21:30", "22:00", "23:00"],
    });
    window.NotionPickers.mountTimePicker("gen-ls-slot", {
      id: "gen-ls",
      value: s.lunch_start || "12:00",
      quickTimes: ["11:30", "12:00", "12:30"],
    });
    window.NotionPickers.mountTimePicker("gen-le-slot", {
      id: "gen-le",
      value: s.lunch_end || "13:30",
      quickTimes: ["13:00", "13:30", "14:00"],
    });

    const resetPersonaBtn = document.getElementById("btn-reset-persona");
    if (resetPersonaBtn) {
      resetPersonaBtn.onclick = () => {
        if (!state.defaultSopPersona) return toast("暂无内置推荐人设", "error");
        document.getElementById("gen-persona").value = state.defaultSopPersona;
        toast("已填充最新推荐 SOP 人设，点击「保存个人配置」即可生效", "success");
      };
    }

    const syncMinsInput = document.getElementById("gen-sync-mins");
    body.querySelectorAll(".gen-sync-preset").forEach((btn) => {
      btn.onclick = () => {
        const m = Number(btn.dataset.syncM);
        if (syncMinsInput) syncMinsInput.value = String(m);
        body.querySelectorAll(".gen-sync-preset").forEach((b) => b.classList.toggle("active", Number(b.dataset.syncM) === m));
      };
    });
    document.getElementById("btn-save-sync-cfg").onclick = async () => {
      try {
        const en = document.getElementById("gen-auto-sync-en").checked;
        const mins = Math.max(1, Math.min(120, Number(syncMinsInput.value || 3)));
        await request("/api/settings", {
          method: "PUT",
          body: JSON.stringify({ sync_config: { auto_sync_enabled: en, interval_minutes: mins } }),
        });
        state.syncConfig = { auto_sync_enabled: en, interval_minutes: mins };
        startAutoDataSyncTimer();
        toast(en ? `已保存：每 ${mins} 分钟自动拉取最新数据` : "已关闭定时自动拉取（仍可随时手动同步）", "success");
        await refreshGlobalStatus({ skipMe: true, deferJobs: true });
        renderGeneralSettingsTab();
      } catch (err) { toast(err.message, "error"); }
    };
    document.getElementById("btn-manual-sync-now").onclick = async () => {
      await syncLatestDataNow({ manual: true });
      if (state.view === "settings" && state.settingsTab === "general") renderGeneralSettingsTab();
    };

    document.getElementById("btn-save-general").onclick = async () => {
      try {
        await request("/api/settings", {
          method: "PUT",
          body: JSON.stringify({
            timezone: document.getElementById("gen-tz").value.trim(),
            work_start: document.getElementById("gen-ws").value,
            work_end: document.getElementById("gen-we").value,
            lunch_start: document.getElementById("gen-ls").value,
            lunch_end: document.getElementById("gen-le").value,
            sop_persona: document.getElementById("gen-persona").value.trim(),
          }),
        });
        toast("个人作息与人设已保存", "success");
        renderSettingsView();
      } catch (err) { toast(err.message, "error"); }
    };
  }

  async function openNotificationsModal() {
    try {
      const res = await request("/api/notifications");
      const list = res.notifications || [];
      openModal(`
        <div class="card-header"><h2 class="card-title">提醒记录</h2>${CLOSE_ICON_BTN}</div>
        ${
          list.length
            ? list
                .map(
                  (n) => `<div class="comment-item"><strong>${escapeHtml(n.title)}</strong><div style="margin-top:2px">${escapeHtml(n.body)}</div><div style="font-size:11px;color:var(--text-faint);margin-top:4px">${escapeHtml(n.created_at)}</div></div>`
                )
                .join("")
            : `<div class="empty-state">暂无提醒记录</div>`
        }
      `);
      document.getElementById("m-close").onclick = closeModal;
    } catch (err) { toast(err.message, "error"); }
  }

  // ---------- Event Binding ----------
  function updateTopbarScrollBackdrop() {
    const y = Math.max(0, window.scrollY || window.pageYOffset || document.documentElement.scrollTop || 0);
    const opacity = Math.min(1, y / 100);
    document.documentElement.style.setProperty("--topbar-scroll-opacity", opacity.toFixed(3));
  }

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

  function openClothoGuideModal({ isFirstLogin = false } = {}) {
    const chapters = [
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
              "日程、OKR 目标、计划草案、周期复盘与目标标签的删除操作均为「废弃」软删除，默认在「设置 → 废弃箱」保留 14 天（支持自定义 1–90 天），期间随时可一键还原，超期自动清理。",
              "每个账号拥有独立 SQLite 数据库，支持自定义密文加密、每日定时热备份，以及一键导出 Notion / Obsidian 兼容 ZIP 包。",
            ],
          },
        ],
      },
    ];

    const completedInit = new Set(getCompletedGuideSteps());
    const firstUndone = chapters.find((c) => !completedInit.has(c.id));
    let activeIdx = firstUndone ? chapters.indexOf(firstUndone) : 0;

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

    const renderStep = (idx) => {
      activeIdx = Math.max(0, Math.min(chapters.length - 1, idx));
      const ch = chapters[activeIdx];
      const doneSet = new Set(getCompletedGuideSteps());
      const doneCount = chapters.filter((c) => doneSet.has(c.id)).length;

      const progPill = document.getElementById("guide-progress-pill");
      if (progPill) {
        progPill.textContent =
          doneCount >= chapters.length
            ? `已全部完成 ${doneCount} / ${chapters.length} 步`
            : `引导进度：已完成 ${doneCount} / ${chapters.length} 步`;
      }

      const stepper = document.getElementById("guide-stepper");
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

      const animStage = document.getElementById("guide-anim-stage");
      if (animStage) {
        animStage.innerHTML = `
          <div class="guide-anim-caption">${escapeHtml(ch.animCaption)}</div>
          ${ch.animHtml}
        `;
      }

      const panel = document.getElementById("guide-chapter-panel");
      if (panel) {
        const isStepDone = doneSet.has(ch.id);
        panel.innerHTML = `
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-bottom:2px">
            <strong style="font-size:15px;color:var(--text-strong)">${escapeHtml(ch.title)}</strong>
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

      const prevBtn = document.getElementById("btn-guide-prev");
      const nextBtn = document.getElementById("btn-guide-next");
      if (prevBtn) {
        prevBtn.disabled = activeIdx === 0;
        prevBtn.onclick = () => renderStep(activeIdx - 1);
      }
      if (nextBtn) {
        nextBtn.disabled = activeIdx === chapters.length - 1;
        nextBtn.onclick = () => renderStep(activeIdx + 1);
      }

      const ctaBtn = document.getElementById("btn-guide-cta");
      if (ctaBtn) {
        const isStepDone = doneSet.has(ch.id);
        ctaBtn.textContent = isStepDone ? `${ch.ctaLabel}（再次前往）` : ch.ctaLabel;
        ctaBtn.onclick = () => {
          markGuideStepDone(ch.id);
          closeModal();
          toast(`✓ 已记录完成指南第 ${activeIdx + 1} 步「${ch.shortLabel}」`, "success");
          ch.ctaAction();
        };
      }
    };

    renderStep(activeIdx);
    const gClose = document.getElementById("btn-guide-close");
    if (gClose) gClose.onclick = closeModal;
  }

  function bindShellEvents() {
    document.querySelectorAll(".sidebar .nav-item, #left-quick-dock [data-view], #mobile-nav .tab-item").forEach((el) => {
      el.onclick = () => switchView(el.dataset.view);
    });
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
        if (document.body.classList.contains("mobile-nav-open")) setMobileNavOpen(false);
        closeModelSwitcher();
      }
    });
    document.getElementById("theme-toggle-btn").onclick = () => {
      toggleTheme();
      if (isMobileViewport()) setMobileNavOpen(false);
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

    // Auth Login / Register Tabs
    const loginForm = document.getElementById("login-form");
    const registerForm = document.getElementById("register-form");
    const regErrEl = document.getElementById("register-error");
    document.querySelectorAll("[data-auth-mode]").forEach((btn) => {
      btn.onclick = () => {
        const mode = btn.dataset.authMode;
        document.querySelectorAll("[data-auth-mode]").forEach((b) => b.classList.toggle("active", b.dataset.authMode === mode));
        loginForm.classList.toggle("hidden", mode !== "login");
        registerForm.classList.toggle("hidden", mode !== "register");
        document.getElementById("login-error").classList.add("hidden");
        if (regErrEl) regErrEl.classList.add("hidden");
      };
    });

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
      } catch (err) {
        if (regErrEl) {
          regErrEl.textContent = err.message;
          regErrEl.classList.remove("hidden");
        }
      } finally {
        btn.disabled = false;
      }
    };

    window.addEventListener("clotho:unauthorized", () => showLogin("会话已过期，请重新登录。"));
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
