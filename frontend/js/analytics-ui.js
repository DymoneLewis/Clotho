/* Clotho — Execution Dashboard & Period Reviews (Charts, 30s Brief & Accordion) */
window.ClothoAnalyticsUI = function initClothoAnalyticsUI(ctx) {
  const { request, escapeHtml, renderMarkdown, todayStr } = window.ClothoAPI;
  const {
    LEVEL_CN,
    TASK_STATUS_CN,
    renderInfoTip,
    renderXpProgressBarHtml,
    swapPanePreservingScroll,
    showConfirmDialog,
    copyText,
    toast,
    getIsoWeekKey,
    defaultPeriodForAgentLevel,
  } = window.ClothoUI;
  const {
    state,
    isNavStale,
    switchView,
    pollExtractionJobs,
    startExtractionPolling,
    renderLatestAiJobBanner,
    isOnAgentChatFace,
    ensureAgentDocReturnBookmark,
    refreshEdgeTabsForModule,
    reviewFloatBridge,
  } = ctx;

  // =========================================================================
  // VIEW 4: EXECUTION DASHBOARD (执行看板)
  // =========================================================================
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

    const { trendCardHtml, statusMixCardHtml } = renderTrendPanelParts(m, lvl);
    const deferEntries = Object.entries(m.defer_reasons || {});
    const compPct = Math.max(0, Math.min(100, Number(m.completion_rate || 0)));
    const ringR = 30;
    const ringC = 2 * Math.PI * ringR;
    const ringOffset = ringC * (1 - compPct / 100);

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

      <div class="dash-bento-grid" id="dash-bento-grid">
        <div class="bento-tile bento-span-5 bento-hero-tile" style="--bento-i:0">
          <div class="bento-hero-inner">
            <div class="bento-hero-copy">
              <div class="kpi-label">任务总完成率</div>
              <div class="kpi-value bento-hero-val">${m.completion_rate}%</div>
              <div class="kpi-sub">${m.completed_tasks} / ${m.total_tasks} 项任务${m.deferred_done_tasks ? `（含延期完成 ${m.deferred_done_tasks}）` : ""}</div>
              <div class="progress-track" style="margin-top:10px"><div class="progress-fill" style="width:${compPct}%"></div></div>
            </div>
            <div class="bento-ring-wrap" aria-hidden="true">
              <svg viewBox="0 0 76 76" class="bento-ring-svg">
                <circle cx="38" cy="38" r="${ringR}" class="bento-ring-track"></circle>
                <circle cx="38" cy="38" r="${ringR}" class="bento-ring-fill" stroke-dasharray="${ringC.toFixed(2)}" stroke-dashoffset="${ringOffset.toFixed(2)}"></circle>
              </svg>
              <span class="bento-ring-num">${Math.round(compPct)}%</span>
            </div>
          </div>
        </div>

        <div class="bento-tile bento-span-3" style="--bento-i:1">
          <div class="kpi-label">P0 高优达成率</div>
          <div class="kpi-value" style="color:var(--pill-red-text)">${m.p0_rate}%</div>
          <div class="kpi-sub">${m.p0_completed} / ${m.p0_total} 项 P0</div>
          <div class="progress-track"><div class="progress-fill" style="width:${m.p0_rate}%;background:var(--pill-red-text)"></div></div>
        </div>

        <div class="bento-tile bento-span-2" style="--bento-i:2">
          <div class="kpi-label">实际投入专注</div>
          <div class="kpi-value">${(m.focus_minutes / 60).toFixed(1)}h</div>
          <div class="kpi-sub">${
            m.execution_analytics && m.execution_analytics.logged_segments > 0
              ? `实录 ${m.execution_analytics.logged_minutes}m (${m.execution_analytics.logged_segments}段)${
                  m.execution_analytics.estimation_accuracy_pct != null
                    ? ` · 估时准度 ${m.execution_analytics.estimation_accuracy_pct}%`
                    : ""
                }`
              : `共 ${m.focus_minutes} 分钟`
          }</div>
        </div>

        <div class="bento-tile bento-span-2" style="--bento-i:3">
          <div class="kpi-label">重排 / 顺延</div>
          <div class="kpi-value">${rs.total_events} <span style="font-size:13px;font-weight:500;color:var(--text-muted)">次</span></div>
          <div class="kpi-sub">顺延 ${m.deferred_tasks} · 插队 ${rs.total_urgent_inserted}</div>
        </div>

        <div class="bento-tile bento-span-7" style="--bento-i:4">${trendCardHtml}</div>

        <div class="bento-tile bento-span-5" style="--bento-i:5">
          <div class="card-header"><h2 class="card-title">优先级达成分布</h2></div>
          ${["P0", "P1", "P2"]
            .map((p) => {
              const info = (m.priority_breakdown && m.priority_breakdown[p]) || { total: 0, done: 0 };
              const pct = info.total ? Math.round((info.done / info.total) * 100) : 0;
              return `
                <div style="margin-bottom:12px">
                  <div style="display:flex;justify-content:space-between;font-size:12px">
                    <span><span class="badge badge-${p}">${p}</span> &nbsp;${info.done} / ${info.total}</span>
                    <span style="color:var(--text-muted)">${pct}%</span>
                  </div>
                  <div class="progress-track"><div class="progress-fill" style="width:${pct}%"></div></div>
                </div>`;
            })
            .join("")}
        </div>

        <div class="bento-tile bento-span-5" style="--bento-i:6">${statusMixCardHtml}</div>

        <div class="bento-tile bento-span-7" style="--bento-i:7">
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
        </div>

        <div class="bento-tile bento-span-5" style="--bento-i:8">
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
        </div>

        <div class="bento-tile bento-span-7" style="--bento-i:9">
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
        </div>
      </div>
    `;

    // Bind Bento Box Pointer-Tracking Spotlight & Seamless Neighbor Edge Glow (rAF-throttled)
    const bentoGrid = document.getElementById("dash-bento-grid");
    if (bentoGrid) {
      const tiles = Array.from(bentoGrid.querySelectorAll(".bento-tile"));
      let rafId = 0;
      let lastEvt = null;
      const updateSpotlight = () => {
        rafId = 0;
        if (!lastEvt) return;
        const cx = lastEvt.clientX;
        const cy = lastEvt.clientY;
        for (const tile of tiles) {
          const r = tile.getBoundingClientRect();
          tile.style.setProperty("--bx", `${(cx - r.left).toFixed(1)}px`);
          tile.style.setProperty("--by", `${(cy - r.top).toFixed(1)}px`);
        }
      };
      bentoGrid.addEventListener("pointermove", (e) => {
        if (e.pointerType === "touch") return;
        lastEvt = e;
        bentoGrid.classList.add("is-pointer-active");
        if (!rafId) rafId = requestAnimationFrame(updateSpotlight);
      });
      bentoGrid.addEventListener("pointerleave", () => {
        bentoGrid.classList.remove("is-pointer-active");
      });
    }
    state._repackDashMasonry = null;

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
              ${renderXpProgressBarHtml(
                { hasBar: true, base: item.oldP, target: item.newP },
                { leftLabel: `原进度 ${item.oldP}%`, rightLabel: `当前 ${item.newP}%`, size: "sm" }
              )}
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
              ${renderXpProgressBarHtml(
                { hasBar: true, base: oldP, target: newP },
                { leftLabel: `回写前 ${oldP}%`, rightLabel: `回写后 ${newP}%`, size: "sm" }
              )}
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
        <div class="rev-okr-section" id="rev-sec-okr">
          <div class="rev-section-head">
            <div class="rev-section-title">OKR 评估总览 ${renderInfoTip("按当前最新进展由高到低排列，默认展示前 3 行")}</div>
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
        <div class="rev-okr-section" id="rev-sec-kr">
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

        <div class="rev-okr-section" id="rev-sec-wb">
          <div class="rev-section-head">
            <div class="rev-section-title">自动回写变化</div>
            <div class="rev-chart-kpis">
              <span class="rev-kpi-chip ${wbSorted.length ? "is-up" : ""}">回写 ${wbSorted.length} 项${wbSorted.length ? ` · 均增 ${Number(avgGain) >= 0 ? "+" : ""}${avgGain}%` : ""}</span>
              ${completedWb ? `<span class="rev-kpi-chip is-blue">达成 ${completedWb} 项</span>` : ""}
            </div>
          </div>
          ${
            wbSorted.length
              ? `<div class="rev-kr-grid-2col" id="rev-wb-grid">${wbAccHtml}</div>`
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

  function sanitizeReviewMarkdown(md) {
    let text = String(md || "");
    text = text.replace(/`?completed_tasks_detail`?\s*(?:为空|无数据|列表为空)[。.]?/gi, "本周无已完成任务记录。");
    text = text.replace(/`?(?:interrupted_items|deferred_items|reschedule_events|reschedule_analytics)`?\s*(?:为空|无数据|均为空)[。.]?/gi, "本周期暂无动态重排记录。");
    text = text.replace(/`?progress_note`?/gi, "进展记录");
    return text;
  }

  function stripReviewChartReplacedSections(md, { stripCore = true, stripOkr = false } = {}) {
    let out = String(md || "");
    if (stripCore) {
      out = out.replace(/(?:^|\n)#{1,3}\s*一、核心数据[^\n]*\n[\s\S]*?(?=\n#{1,3}\s|$)/, "\n");
    }
    if (stripOkr) {
      out = stripReviewOkrSections(out);
    }
    return out.replace(/\n{3,}/g, "\n\n").trim();
  }

  function renderReviewCoreAndRescheduleVisuals(activeRev) {
    let metrics = {};
    try {
      metrics = typeof activeRev.metrics_json === "string"
        ? JSON.parse(activeRev.metrics_json || "{}")
        : (activeRev.metrics_json || {});
    } catch {
      metrics = {};
    }
    const total = Number(metrics.total_tasks ?? activeRev.total_tasks ?? 0);
    const done = Number(metrics.completed_tasks ?? activeRev.completed_tasks ?? 0);
    const defDone = Number(metrics.deferred_done_tasks || 0);
    const interrupted = Number(metrics.interrupted_tasks || 0);
    const deferred = Number(metrics.deferred_tasks || 0);
    const expiredItems = Array.isArray(metrics.expired_items) ? metrics.expired_items : [];
    const expired = Number(metrics.expired_tasks ?? expiredItems.length ?? 0);
    const compRate = Math.max(0, Math.min(100, Number(metrics.completion_rate ?? activeRev.completion_rate ?? 0)));
    const p0Rate = Math.max(0, Math.min(100, Number(metrics.p0_rate ?? activeRev.p0_rate ?? 0)));
    const p0Comp = Number(metrics.p0_completed || 0);
    const p0Total = Number(metrics.p0_total || 0);
    const focusMin = Number(metrics.focus_minutes || 0);
    const focusHours = (focusMin / 60).toFixed(1);
    const otherOpen = Math.max(0, total - done - interrupted - deferred - expired);

    const ra = (metrics && typeof metrics.reschedule_analytics === "object" && metrics.reschedule_analytics) || {};
    const totalResched = Number(ra.total_events || 0);
    const urgentCnt = Number(ra.total_urgent_inserts || 0);
    const totalDefCount = Number(ra.total_deferred || deferred || 0);
    const byCat = Array.isArray(ra.by_category) ? ra.by_category : [];
    const recentEvents = Array.isArray(ra.recent_events) ? ra.recent_events : [];
    const deferReasons = metrics && typeof metrics.defer_reasons === "object" && metrics.defer_reasons ? Object.entries(metrics.defer_reasons) : [];

    // SVG radial ring (r=30, circumference=188.5)
    const circ = 188.5;
    const dashOffset = (circ * (1 - compRate / 100)).toFixed(1);
    const pctOf = (n) => (total > 0 ? Math.max(n > 0 ? 4 : 0, Math.round((n / total) * 100)) : 0);

    const statusBarHtml = total > 0
      ? `
        <div class="rev-status-stack-bar" role="img" aria-label="任务状态构成">
          ${done > 0 ? `<span class="seg-done" style="width:${pctOf(done)}%" title="已完成 ${done} 项"></span>` : ""}
          ${interrupted > 0 ? `<span class="seg-int" style="width:${pctOf(interrupted)}%" title="被打断 ${interrupted} 项"></span>` : ""}
          ${deferred > 0 ? `<span class="seg-def" style="width:${pctOf(deferred)}%" title="已顺延 ${deferred} 项"></span>` : ""}
          ${expired > 0 ? `<span class="seg-exp" style="width:${pctOf(expired)}%" title="已过期 ${expired} 项"></span>` : ""}
          ${otherOpen > 0 ? `<span class="seg-open" style="width:${pctOf(otherOpen)}%" title="待推进 ${otherOpen} 项"></span>` : ""}
        </div>
        <div class="rev-status-legend">
          <span><i class="dot-done"></i>已完成 <strong>${done}</strong>${defDone ? `（含延期完成 ${defDone}）` : ""}</span>
          <span><i class="dot-int"></i>被打断 <strong>${interrupted}</strong></span>
          <span><i class="dot-def"></i>已顺延 <strong>${deferred}</strong></span>
          ${expired > 0 ? `<span><i class="dot-exp"></i>已过期 <strong>${expired}</strong></span>` : ""}
          <span><i class="dot-open"></i>待推进 <strong>${otherOpen}</strong></span>
        </div>`
      : `<div class="rev-empty-inline">本周期暂无任务排期数据</div>`;

    const expiredCardHtml = expiredItems.length
      ? `
      <div class="rev-resched-visual-card" id="rev-sec-expired">
        <div class="rev-section-head" style="margin-bottom:10px">
          <div class="rev-section-title">已过期未启动事项 ${renderInfoTip("次日 0 点仍处于未开始状态的日程会自动归类为已过期并纳入周期复盘")}</div>
          <span class="badge badge-expired">${expired} 项已过期</span>
        </div>
        <div class="rev-resched-list">
          ${expiredItems
            .slice(0, 15)
            .map((ex) => {
              const slot = ex.start_time && ex.end_time ? `${ex.start_time}–${ex.end_time}` : "";
              return `
                <div class="rev-resched-row">
                  <div class="rev-resched-row-top">
                    <span class="rev-resched-date">${escapeHtml(ex.scheduled_date || "")}${slot ? ` ${escapeHtml(slot)}` : ""}</span>
                    <span class="badge badge-${escapeHtml(ex.priority || "P1")}">${escapeHtml(ex.priority || "P1")}</span>
                    <span class="badge badge-expired">已过期</span>
                  </div>
                  <div class="rev-resched-row-desc">${escapeHtml(ex.title || "")}</div>
                </div>`;
            })
            .join("")}
        </div>
      </div>`
      : "";

    const reschedItemsHtml = (() => {
      if (!totalResched && !deferReasons.length && !recentEvents.length) {
        return `<div class="rev-empty-inline">本周期暂无动态重排与顺延记录</div>`;
      }
      const catPills = byCat
        .map((c) => `<span class="rev-resched-cat-pill"><span>${escapeHtml(c.label || c.category || "常规重排")}</span><strong>${Number(c.count || 0)} 次</strong></span>`)
        .join("");
      const eventRows = recentEvents.slice(0, 6).map((ev) => {
        const dt = ev.target_date || String(ev.created_at || "").slice(0, 10);
        const cat = ev.category_label || ev.category || "动态重排";
        const sit = ev.situation || ev.rationale || "日程时段调整";
        const defN = Number(ev.deferred_count || 0);
        const urgN = Number(ev.urgent_count || 0);
        return `
          <div class="rev-resched-row">
            <div class="rev-resched-row-top">
              <span class="rev-resched-date">${escapeHtml(dt)}</span>
              <span class="badge badge-draft">${escapeHtml(cat)}</span>
              ${urgN > 0 ? `<span class="badge badge-P0">插队 ${urgN}</span>` : ""}
              ${defN > 0 ? `<span class="badge badge-deferred">顺延 ${defN}</span>` : ""}
            </div>
            <div class="rev-resched-row-desc">${escapeHtml(sit)}</div>
          </div>`;
      }).join("");
      const reasonRows = !eventRows && deferReasons.length
        ? deferReasons
            .sort((a, b) => Number(b[1]) - Number(a[1]))
            .slice(0, 5)
            .map(([reason, cnt]) => `
              <div class="rev-resched-row">
                <div class="rev-resched-row-top">
                  <span class="badge badge-deferred">顺延归因</span>
                  <span class="rev-resched-row-desc" style="margin:0;flex:1">${escapeHtml(reason)}</span>
                  <strong>${cnt} 次</strong>
                </div>
              </div>`)
            .join("")
        : "";
      return `
        ${catPills ? `<div class="rev-resched-cats">${catPills}</div>` : ""}
        <div class="rev-resched-list">${eventRows || reasonRows}</div>
      `;
    })();

    return `
      <div class="rev-core-visual-card" id="rev-sec-core">
        <div class="rev-section-head" style="margin-bottom:12px">
          <div class="rev-section-title">核心执行数据 ${renderInfoTip("图表模式下以可视化指标替代纯文本核心数据表格；可随时切换右上角「纯文本」查看原始报告")}</div>
          <span class="rev-kpi-chip">共 ${total} 项日程</span>
        </div>
        <div class="rev-core-metrics-grid">
          <div class="rev-ring-card">
            <svg class="rev-ring-svg" width="72" height="72" viewBox="0 0 72 72" aria-hidden="true">
              <circle class="rev-ring-track" cx="36" cy="36" r="30" />
              <circle class="rev-ring-fill" cx="36" cy="36" r="30" stroke-dasharray="${circ}" stroke-dashoffset="${dashOffset}" />
            </svg>
            <div class="rev-ring-meta">
              <div class="rev-ring-val">${compRate}%</div>
              <div class="rev-ring-label">总完成率 · ${done}/${total}</div>
            </div>
          </div>
          <div class="rev-stat-mini">
            <div class="rev-stat-mini-label">P0 高优达成</div>
            <div class="rev-stat-mini-val">${p0Rate}% <small>${p0Comp}/${p0Total}</small></div>
            <div class="rev-mini-progress"><span style="width:${p0Rate}%"></span></div>
          </div>
          <div class="rev-stat-mini">
            <div class="rev-stat-mini-label">专注投入时长</div>
            <div class="rev-stat-mini-val">${focusHours}h <small>${focusMin} 分钟</small></div>
            <div class="rev-mini-progress"><span style="width:${Math.min(100, Math.round((focusMin / 1200) * 100))}%"></span></div>
          </div>
          <div class="rev-stat-mini">
            <div class="rev-stat-mini-label">动态重排 / 插队</div>
            <div class="rev-stat-mini-val">${totalResched} 次 <small>插队 ${urgentCnt} · 顺延 ${totalDefCount}</small></div>
            <div class="rev-mini-progress is-amber"><span style="width:${Math.min(100, totalResched * 20)}%"></span></div>
          </div>
        </div>
        ${statusBarHtml}
      </div>

      <div class="rev-resched-visual-card" id="rev-sec-resched">
        <div class="rev-section-head" style="margin-bottom:10px">
          <div class="rev-section-title">动态重排记录 ${renderInfoTip("汇总本周期触发动态重排的场景分类、紧急插队与顺延影响")}</div>
          <div class="rev-chart-kpis">
            <span class="rev-kpi-chip">重排 ${totalResched} 次</span>
            ${urgentCnt ? `<span class="rev-kpi-chip is-up">紧急插队 ${urgentCnt}</span>` : ""}
          </div>
        </div>
        ${reschedItemsHtml}
      </div>
      ${expiredCardHtml}
    `;
  }

  function renderReviewDetailHtml(activeRev) {
    if (!activeRev) {
      return `<div class="empty-state">点左边的一份复盘就能看详情，或者点右上角让助手帮你总结一份新的</div>`;
    }
    const isChartMode = state.reviewDisplayMode !== "text";
    const coreReschedHtml = isChartMode ? renderReviewCoreAndRescheduleVisuals(activeRev) : "";
    const okrVisual = isChartMode ? renderReviewOkrVisuals(activeRev) : { html: "", hasVisual: false };
    const brief30sHtml = renderReviewBrief30sHtml(activeRev);
    const cleanedMd = sanitizeReviewMarkdown(activeRev.markdown_content || "");
    const displayMd = isChartMode
      ? stripReviewChartReplacedSections(cleanedMd, { stripCore: true, stripOkr: okrVisual.hasVisual })
      : cleanedMd;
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
      ${coreReschedHtml}
      ${isChartMode ? okrVisual.html : ""}
      <div class="md-body">${renderMarkdown(displayMd)}</div>
    `;
  }

  function mountReviewToc(activeRev) {
    const tocMount = document.getElementById("review-toc-mount");
    const pane = document.getElementById("review-detail-pane");
    if (!tocMount || !pane || !window.ClothoComponents) return;
    if (!activeRev) {
      window.ClothoComponents.destroyToc("review-toc");
      tocMount.innerHTML = "";
      return;
    }
    const items = [];
    if (document.getElementById("agent-review-brief-card")) {
      items.push({ id: "agent-review-brief-card", label: "30 秒速览", level: 1 });
    }
    if (document.getElementById("rev-sec-core")) {
      items.push({ id: "rev-sec-core", label: "核心执行数据", level: 1 });
    }
    if (document.getElementById("rev-sec-resched")) {
      items.push({ id: "rev-sec-resched", label: "动态重排记录", level: 1 });
    }
    if (document.getElementById("rev-sec-okr")) {
      items.push({ id: "rev-sec-okr", label: "OKR 评估总览", level: 1 });
    }
    if (document.getElementById("rev-sec-kr")) {
      items.push({ id: "rev-sec-kr", label: "KR 评估记录", level: 1 });
    }
    if (document.getElementById("rev-sec-wb")) {
      items.push({ id: "rev-sec-wb", label: "自动回写变化", level: 1 });
    }
    const mdEl = pane.querySelector(".md-body");
    if (mdEl) {
      const mdHeadings = window.ClothoComponents.collectHeadingsFromContainer(mdEl, {
        prefix: "rev-md-h",
        selector: "h1, h2, h3",
      });
      mdHeadings.forEach((h) => items.push({ id: h.id, label: h.label, level: h.level }));
    }
    window.ClothoComponents.mountTocRail(tocMount, {
      key: "review-toc",
      title: (window.ClothoI18n && window.ClothoI18n.t("toc.reviews")) || "复盘目录",
      offsetTop: 88,
      isActiveView: () => state.view === "reviews",
      items,
    });
  }

  function bindReviewDetailEvents(activeRev) {
    mountReviewToc(activeRev);
    const pane = document.getElementById("review-detail-pane");
    if (!pane) return;

    // Prevent status / short-label columns in review markdown tables from wrapping onto 2 lines
    pane.querySelectorAll(".md-table").forEach((tbl) => {
      const headers = Array.from(tbl.querySelectorAll("thead th, tr:first-child th"));
      const nowrapIndices = new Set();
      headers.forEach((th, idx) => {
        const txt = String(th.textContent || "").trim();
        if (/状态|现状|结果|优先级|类型|阶段|日期|时间/.test(txt)) {
          nowrapIndices.add(idx);
          th.classList.add("col-status-nowrap");
        }
      });
      if (nowrapIndices.size) {
        tbl.querySelectorAll("tbody tr").forEach((tr) => {
          const cells = tr.children;
          nowrapIndices.forEach((idx) => {
            if (cells[idx]) cells[idx].classList.add("col-status-nowrap");
          });
        });
      }
    });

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

  async function renderReviewsView(navCtx = null, opts = {}) {
    if (typeof isOnAgentChatFace === "function" && isOnAgentChatFace("reviews") && !(opts && opts.forceDocFace)) {
      if (typeof refreshEdgeTabsForModule === "function") refreshEdgeTabsForModule("reviews");
      if (typeof ctx.refreshTodayFloatPanelIfOpen === "function") ctx.refreshTodayFloatPanelIfOpen("reviews");
      return;
    }
    const seq = navCtx ? navCtx.navSeq : state._navSeq;
    const signal = navCtx ? navCtx.signal : undefined;
    const revRes = await request("/api/reviews", signal ? { signal } : {});
    if (isNavStale({ navSeq: seq }, "reviews")) return;
    if (typeof isOnAgentChatFace === "function" && isOnAgentChatFace("reviews") && !(opts && opts.forceDocFace)) return;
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
            <p class="page-sub">客观数据化日 / 周 / 月 / 年复盘报告，融合生活状态与任务执行事实</p>
          </div>
          <div class="form-row">
            <button class="btn btn-ghost btn-sm" id="btn-go-review-sched">自动复盘定时</button>
            <button class="btn btn-sm" id="btn-gen-daily-joint-rev">日终联合复盘</button>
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
                    <span>${LEVEL_CN[r.level] || "日度"} · ${escapeHtml(r.period_key)}</span>
                    <span>· 完成 ${r.completion_rate}%</span>
                  </div>
                </div>`
                  )
                  .join("")
          }
        </div>
        <div class="doc-with-toc">
          <div class="glass-panel review-detail-pane doc-main-col" id="review-detail-pane">
            ${renderReviewDetailHtml(activeRev)}
          </div>
          <div id="review-toc-mount" class="cc-toc-mount"></div>
        </div>
      </div>
    `;

    bindReviewDetailEvents(activeRev);

    document.getElementById("btn-go-review-sched").onclick = () => {
      state.settingsTab = "schedule";
      switchView("settings");
    };
    const dailyJointBtn = document.getElementById("btn-gen-daily-joint-rev");
    if (dailyJointBtn && window.ClothoLifeStateUI) {
      dailyJointBtn.onclick = () => {
        window.ClothoLifeStateUI.openDailyJointReviewModal(state.selectedDate, {
          onGenerated: (rev) => {
            if (rev && rev.id) state.activeReviewId = rev.id;
            renderReviewsView();
          },
        });
      };
    }
    renderLatestAiJobBanner("reviews");
    if (typeof ensureAgentDocReturnBookmark === "function") ensureAgentDocReturnBookmark("reviews");
    if (window.ClothoUI && typeof window.ClothoUI.applyViewBentoEffects === "function") {
      window.ClothoUI.applyViewBentoEffects(document.getElementById("view-container"), { stagger: false });
    }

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
    if (typeof ensureAgentDocReturnBookmark === "function") ensureAgentDocReturnBookmark("reviews");
    if (window.ClothoUI && typeof window.ClothoUI.applyViewBentoEffects === "function") {
      window.ClothoUI.applyViewBentoEffects(document.getElementById("view-container"), { stagger: false });
    }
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

    // Aggregate per-day focus minutes (actual-first by execution_date + legacy fallback for done tasks with 0 logs)
    const dailyFocusMap = {};
    const dailyActual = (m.execution_analytics && m.execution_analytics.daily_actual_minutes) || {};
    Object.entries(dailyActual).forEach(([dkey, mins]) => {
      if (dkey && Number(mins) > 0) {
        dailyFocusMap[dkey] = (dailyFocusMap[dkey] || 0) + Number(mins);
      }
    });
    const statusCounts = {
      done: 0,
      deferred_done: 0,
      in_progress: 0,
      todo: 0,
      deferred: 0,
      interrupted: 0,
      expired: 0,
    };
    activeTasks.forEach((t) => {
      const st = t.status || "todo";
      if (statusCounts[st] !== undefined) statusCounts[st] += 1;
      const dkey = t.scheduled_date;
      if (dkey && (st === "done" || st === "deferred_done") && Number(t.execution_logs_count || 0) === 0) {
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
        {
          label: statusCounts.expired > 0 ? "打断 / 顺延 / 过期" : "打断 / 顺延",
          value: `${statusCounts.interrupted + statusCounts.deferred + statusCounts.expired} 项`,
          tone: statusCounts.interrupted + statusCounts.deferred + statusCounts.expired > 0 ? "amber" : "neutral",
        },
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
      { key: "expired", label: "已过期", color: "#dc2626" },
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



  if (reviewFloatBridge) {
    reviewFloatBridge.renderReviewDetailHtml = renderReviewDetailHtml;
    reviewFloatBridge.bindReviewDetailEvents = bindReviewDetailEvents;
  }

  return {
    renderDashboardView,
    renderReviewsView,
  };
};
