/* Clotho — Agent Conversational Workspace, Slide-Over Drawer & Resume Strip */
window.ClothoAgentUI = function initClothoAgentUI(ctx) {
  const { request, escapeHtml, renderMarkdown } = window.ClothoAPI;
  const {
    LEVEL_CN,
    PACING_MODE_META,
    showConfirmDialog,
    toast,
    getTimeGreeting,
    defaultPeriodForAgentLevel,
    renderThreeModeTabsHtml,
    groupDraftTasksByGranularity,
    splitDraftTitleAndSubtitle,
    splitTaskTagAndTitle,
  } = window.ClothoUI;
  const { state, isNavStale, switchView, renderDraftsView, renderGoalsView } = ctx;

  // =========================================================================
  //  Agent Conversational Workspace (Goals & Drafts in "对话模式")
  // =========================================================================

  function getCurrentUserDisplayName() {
    const p = state.userProfile || {};
    return String(p.display_name || p.username || "朋友").trim() || "朋友";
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
    const kpiCards = [];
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
    return `
      <div class="agent-workload-card ${statusCls}">
        <div class="agent-workload-head">
          <span class="agent-workload-title">
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 10.5A6 6 0 1 1 14 10.5"/><path d="M8 10.5l2.6-3.2"/><circle cx="8" cy="10.5" r="1.1" fill="currentColor"/></svg>
            现实负载体检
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
            <button type="button" class="btn btn-primary btn-sm agent-adopt-btn" data-adopt-session="${escapeHtml(session.id)}" data-adopt-mode="${escapeHtml(resolvedMode)}">
              采用「${escapeHtml(modeLabel)}」写入日程
            </button>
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
          <img src="/icons/icon.svg?v=6" alt="" width="20" height="20" />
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
          wcHtml = renderAgentWorkloadCardHtml(meta.workload_check || meta.reality_check);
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

    const challengePromptHtml = !isGoals && !inFlight && !needsRetryReply ? renderAgentChallengesPromptHtml(activeSession) : "";

    const levelOptions = isGoals ? ["year", "month", "week"] : ["day", "week", "month", "year"];

    mountEl.innerHTML = `
      <div class="agent-workspace ${isDrawer ? "is-drawer" : ""}" data-agent-module="${moduleName}" data-agent-workspace>
        <div class="agent-rail-backdrop" data-agent-rail-backdrop></div>
        <aside class="agent-sessions-rail" id="agent-sessions-rail" data-agent-sessions-rail>
          <div class="agent-rail-head">
            <span class="agent-rail-title">${isGoals ? "目标对话" : "计划对话"}</span>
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
                <button type="button" class="btn btn-sm agent-mobile-rail-trigger" data-agent-rail-open aria-label="展开历史对话">
                  <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M2.5 4h11M2.5 8h11M2.5 12h7.5"/></svg>
                  <span>历史 (${sessions.length})</span>
                </button>
                <span class="agent-stage-title">${escapeHtml(activeSession.title || "对话共创")}</span>
                <span class="badge ${isArchived ? "badge-approved" : "badge-draft"}">${isArchived ? "已采纳归档" : inFlight ? "思考中…" : "讨论中"}</span>
                <span class="agent-stage-scope">${escapeHtml(LEVEL_CN[activeSession.level] || "")} · ${escapeHtml(activeSession.period_key || "")}</span>
              </div>
              <div class="agent-stage-actions">
                <button type="button" class="btn btn-sm" data-agent-new-btn>+ 新对话</button>
              </div>
            </div>`
              : `
            <div class="agent-mobile-history-bar">
              <button type="button" class="btn btn-sm agent-mobile-rail-trigger" data-agent-rail-open aria-label="展开历史对话">
                <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M2.5 4h11M2.5 8h11M2.5 12h7.5"/></svg>
                <span>历史对话 (${sessions.length})</span>
              </button>
            </div>`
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
                ${challengePromptHtml}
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

    // Bind mobile collapsible history rail drawer toggle
    const workspaceEl = mountEl.querySelector("[data-agent-workspace]");
    const setMobileRailOpen = (open) => {
      if (workspaceEl) workspaceEl.classList.toggle("is-rail-open", Boolean(open));
    };
    mountEl.querySelectorAll("[data-agent-rail-open]").forEach((b) => {
      b.onclick = () => setMobileRailOpen(true);
    });
    mountEl.querySelectorAll("[data-agent-rail-close], [data-agent-rail-backdrop]").forEach((el) => {
      el.onclick = () => setMobileRailOpen(false);
    });

    // Bind new session buttons
    const startNewSession = () => {
      setMobileRailOpen(false);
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



  return {
    getCurrentUserDisplayName,
    setActiveAgentSession,
    unmountAgentDrawerDom,
    closeAgentDrawer,
    renderAgentResumeStripHtml,
    bindAgentResumeStrip,
    refreshAgentResumeStripInPlace,
    openAgentDrawer,
    renderAgentWorkspaceView,
    renderAgentWorkspaceInto,
  };
};
