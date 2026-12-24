/* Clotho — Weekly Life Planner Frontend Module (Weekly Goals / 7-Day Calendar / Daily Execution / Profile & Revisions) */
(() => {
  const { request, escapeHtml, todayStr } = window.ClothoAPI;
  const { toast, openModal, closeModal, showConfirmDialog, TASK_STATUS_CN } = window.ClothoUI;

  const WEEKDAY_CN = ["", "周一", "周二", "周三", "周四", "周五", "周六", "周日"];
  const KIND_LABELS = {
    must: "必须完成",
    goal_advance: "重要推进",
    maintenance: "维护性任务",
    optional: "可选任务",
  };
  const MODE_LABELS = {
    normal: "正常",
    light: "轻量",
    recovery: "恢复",
    exploration: "探索",
  };

  const wpState = {
    weekKey: "",
    activeTab: "calendar", // goals | calendar | daily
    selectedMode: "",
    overview: null,
    selectedMobileDay: "",
    selectedDailyDate: "",
    dailyTasks: [],
    excludedTaskIds: new Set(),
    generating: false,
    onNavigate: null,
  };

  function fmtHours(mins) {
    const m = Math.max(0, Number(mins) || 0);
    if (m === 0) return "0h";
    if (m < 60) return `${m}m`;
    const h = m / 60;
    return Number.isInteger(h) ? `${h}h` : `${h.toFixed(1)}h`;
  }

  function shiftWeekKey(weekStartStr, deltaDays) {
    const d = new Date(`${weekStartStr}T00:00:00`);
    if (Number.isNaN(d.getTime())) return "";
    d.setDate(d.getDate() + deltaDays);
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `${y}-${m}-${day}`;
  }

  function shortDateMD(isoDate) {
    return String(isoDate || "").slice(5).replace("-", "/");
  }

  async function fetchOverview({ weekKey = wpState.weekKey, mode = wpState.selectedMode } = {}) {
    const qs = new URLSearchParams();
    if (weekKey) qs.set("week_key", weekKey);
    if (mode) qs.set("mode", mode);
    const data = await request(`/api/plans/weekly${qs.toString() ? `?${qs.toString()}` : ""}`);
    wpState.overview = data;
    wpState.weekKey = data.week_key;
    wpState.selectedMode = data.active_mode || "normal";

    const dates = data.week_dates || [];
    if (!wpState.selectedMobileDay || !dates.includes(wpState.selectedMobileDay)) {
      wpState.selectedMobileDay = dates.includes(data.today) ? data.today : (dates[0] || "");
    }
    if (!wpState.selectedDailyDate || !dates.includes(wpState.selectedDailyDate)) {
      wpState.selectedDailyDate = dates.includes(data.today) ? data.today : (dates[0] || "");
    }
    return data;
  }

  async function fetchDailyTasks(targetDate) {
    if (!targetDate) return [];
    const res = await request(`/api/tasks?scheduled_date=${encodeURIComponent(targetDate)}`).catch(() => ({ tasks: [] }));
    wpState.dailyTasks = Array.isArray(res && res.tasks) ? res.tasks : [];
    return wpState.dailyTasks;
  }

  function renderBudgetBarHtml(budget) {
    if (!budget) return "";
    const disp = Math.max(1, Number(budget.total_disposable_minutes || 0));
    const fixed = Number(budget.fixed_minutes || 0);
    const planned = Number(budget.planned_minutes || 0);
    const buffer = Number(budget.buffer_minutes || 0);
    const avail = Number(budget.available_task_minutes || 0);
    const overflow = Number(budget.overflow_minutes || 0);

    const pFixed = Math.min(100, (fixed / disp) * 100);
    const pPlanned = Math.min(100 - pFixed, (planned / disp) * 100);
    const pBuf = Math.min(100 - pFixed - pPlanned, (buffer / disp) * 100);

    return `
      <section class="glass-panel wp-budget-card">
        <div class="wp-budget-head">
          <div class="wp-budget-title">
            <span>本周时间预算</span>
            <span class="badge badge-draft">${escapeHtml(budget.mode_label || "正常模式")}</span>
          </div>
          ${
            overflow > 0
              ? `<span class="badge badge-P0">候选超出预算 ${fmtHours(overflow)} · 不压缩睡眠，建议取舍或拆分</span>`
              : `<span class="badge badge-approved">预算充足 · 仍余 ${fmtHours(budget.remaining_minutes)}</span>`
          }
        </div>
        <div class="wp-budget-kpis">
          <div class="wp-kpi-box">
            <span class="wp-kpi-label">总可支配时间</span>
            <span class="wp-kpi-val">${fmtHours(budget.total_disposable_minutes)}</span>
          </div>
          <div class="wp-kpi-box">
            <span class="wp-kpi-label">固定日程占用</span>
            <span class="wp-kpi-val">${fmtHours(fixed)}</span>
          </div>
          <div class="wp-kpi-box">
            <span class="wp-kpi-label">净可用任务预算</span>
            <span class="wp-kpi-val">${fmtHours(avail)}</span>
          </div>
          <div class="wp-kpi-box">
            <span class="wp-kpi-label">已排入计划</span>
            <span class="wp-kpi-val">${fmtHours(planned)}</span>
          </div>
          <div class="wp-kpi-box">
            <span class="wp-kpi-label">默认保护缓冲</span>
            <span class="wp-kpi-val">${fmtHours(buffer)}</span>
          </div>
          ${
            overflow > 0
              ? `
            <div class="wp-kpi-box is-warn">
              <span class="wp-kpi-label">超出预算缺口</span>
              <span class="wp-kpi-val">+${fmtHours(overflow)}</span>
            </div>`
              : ""
          }
        </div>
        <div class="wp-budget-bar-track" role="img" aria-label="本周时间预算分布">
          <span class="wp-seg-fixed" style="width:${pFixed.toFixed(1)}%"></span>
          <span class="wp-seg-planned" style="width:${pPlanned.toFixed(1)}%"></span>
          <span class="wp-seg-buffer" style="width:${pBuf.toFixed(1)}%"></span>
        </div>
        <div class="wp-budget-legend">
          <span><i class="wp-legend-dot wp-seg-fixed"></i>固定日程 ${fmtHours(fixed)}</span>
          <span><i class="wp-legend-dot wp-seg-planned"></i>已排任务 ${fmtHours(planned)}</span>
          <span><i class="wp-legend-dot wp-seg-buffer"></i>预留缓冲 ${fmtHours(buffer)}</span>
          <span>剩余净预算 ${fmtHours(budget.remaining_minutes)}</span>
        </div>
      </section>
    `;
  }

  function renderGoalsTabHtml(ov) {
    const goals = ov.goals || [];
    const fixed = ov.fixed_events || [];
    const cands = ov.candidate_tasks || [];
    const grouped = { must: [], goal_advance: [], maintenance: [], optional: [] };
    for (const t of cands) {
      const k = KIND_LABELS[t.task_kind] ? t.task_kind : "goal_advance";
      grouped[k].push(t);
    }

    return `
      <div style="display:flex;flex-direction:column;gap:16px">
        <section class="glass-panel" style="padding:16px 18px;display:flex;flex-direction:column;gap:12px">
          <div class="wp-budget-head">
            <div class="wp-budget-title">本周推进目标与时间分配（${goals.length}）</div>
            <button type="button" class="btn btn-sm" id="wp-goto-goals-btn">管理全部 OKR →</button>
          </div>
          ${
            goals.length
              ? `
            <div class="wp-goals-grid">
              ${goals
                .slice(0, 12)
                .map((g) => {
                  const krs = Array.isArray(g.key_results) ? g.key_results : [];
                  const lvlCn = g.level === "week" ? "周目标" : g.level === "month" ? "月目标" : "年目标";
                  return `
                    <div class="wp-goal-card">
                      <div class="wp-goal-head">
                        <h3 class="wp-goal-title">${escapeHtml(g.title)}</h3>
                        <span class="badge badge-draft">${lvlCn}</span>
                      </div>
                      <div class="wp-goal-budget-row">
                        <span>${g.tag ? `<span class="goal-tag-pill">${escapeHtml(g.tag)}</span> ` : ""}进度 ${Number(g.progress || 0)}%</span>
                        <strong>本周投入 ${fmtHours(g.week_planned_minutes)} · ${Number(g.week_task_count || 0)} 项任务</strong>
                      </div>
                      <div class="wp-day-cap-bar"><span style="width:${Math.max(0, Math.min(100, Number(g.progress || 0)))}%"></span></div>
                      ${
                        krs.length
                          ? `<div style="font-size:12px;color:var(--text-muted);display:flex;flex-direction:column;gap:3px">
                              ${krs.slice(0, 3).map((kr, i) => `<div>KR${i + 1}：${escapeHtml(kr.title)}（${Number(kr.progress || 0)}%）</div>`).join("")}
                            </div>`
                          : ""
                      }
                    </div>
                  `;
                })
                .join("")}
            </div>`
              : `<div class="empty-state" style="padding:18px 0">暂无活跃目标。你可以前往「目标制定」建立目标，也可以直接添加本周候选任务。</div>`
          }
        </section>

        <section class="glass-panel" style="padding:16px 18px;display:flex;flex-direction:column;gap:12px">
          <div class="wp-budget-head">
            <div class="wp-budget-title">固定日程与锁定承诺（${fixed.length}）</div>
            <button type="button" class="btn btn-sm" data-wp-add-task="fixed">+ 添加固定日程</button>
          </div>
          ${
            fixed.length
              ? `
            <div style="display:flex;flex-direction:column;gap:7px">
              ${fixed
                .map(
                  (ev) => `
                <div class="wp-cand-row">
                  <div class="wp-cand-left">
                    <span class="badge badge-draft">已锁定</span>
                    <strong>${escapeHtml(ev.title)}</strong>
                  </div>
                  <div class="wp-cand-meta">
                    <span>${escapeHtml(ev.scheduled_date || "")}</span>
                    <span>${ev.is_all_day ? "全天事件" : escapeHtml(`${ev.start_time || ""}–${ev.end_time || ""}`)}</span>
                    ${ev.recurrence_rule ? `<span class="badge badge-approved">重复</span>` : ""}
                  </div>
                </div>`
                )
                .join("")}
            </div>`
              : `<div class="empty-state" style="padding:12px 0">本周暂无锁定的固定日程。</div>`
          }
        </section>

        <section class="glass-panel" style="padding:16px 18px;display:flex;flex-direction:column;gap:14px">
          <div class="wp-budget-head">
            <div class="wp-budget-title">本周候选任务池（${cands.length}）</div>
            <button type="button" class="btn btn-primary btn-sm" data-wp-add-task="candidate">+ 新建候选任务</button>
          </div>
          ${
            cands.length
              ? Object.keys(grouped)
                  .filter((k) => grouped[k].length > 0)
                  .map(
                    (k) => `
                  <div class="wp-cand-group">
                    <div class="wp-cand-group-title">${KIND_LABELS[k]}（${grouped[k].length}）</div>
                    ${grouped[k]
                      .map((t) => {
                        const checked = !wpState.excludedTaskIds.has(t.id);
                        return `
                          <div class="wp-cand-row">
                            <label class="wp-cand-left" style="cursor:pointer">
                              <input type="checkbox" data-wp-cand-toggle="${escapeHtml(t.id)}" ${checked ? "checked" : ""} />
                              <span class="badge badge-${escapeHtml(t.priority || "P1")}">${escapeHtml(t.priority || "P1")}</span>
                              <span style="font-weight:600;color:var(--text-strong)">${escapeHtml(t.title)}</span>
                            </label>
                            <div class="wp-cand-meta">
                              <span>${fmtHours(t.duration_minutes)}</span>
                              ${t.due_date ? `<span class="badge badge-P0">DDL ${escapeHtml(shortDateMD(t.due_date))}</span>` : ""}
                              ${t.allow_split ? `<span class="badge badge-approved">可拆分</span>` : ""}
                              ${t.goal_tag ? `<span class="goal-tag-pill">${escapeHtml(t.goal_tag)}</span>` : ""}
                              <button type="button" class="btn btn-ghost btn-sm" data-wp-toggle-split="${escapeHtml(t.id)}" data-cur-split="${t.allow_split ? "1" : "0"}">${t.allow_split ? "取消拆分" : "允许拆分"}</button>
                            </div>
                          </div>
                        `;
                      })
                      .join("")}
                  </div>`
                  )
                  .join("")
              : `<div class="empty-state" style="padding:18px 0">还没有本周候选任务。点击右上角「+ 新建候选任务」或直接在「日程安排」里添加任务即可。</div>`
          }
        </section>
      </div>
    `;
  }

  function renderCalendarTabHtml(ov) {
    const plan = ov.plan;
    const budget = (plan && plan.budget && plan.budget.days ? plan.budget : ov.budget) || { days: [] };
    const dayInfos = budget.days || [];
    const items = plan
      ? plan.schedule_items || []
      : (ov.fixed_events || []).map((ev) => ({
          id: ev.id,
          task_id: ev.id,
          title: ev.title,
          date: ev.scheduled_date,
          start_time: ev.start_time,
          end_time: ev.end_time,
          duration_minutes: ev.duration_minutes,
          priority: ev.priority,
          goal_tag: ev.goal_tag,
          is_locked: true,
          is_fixed_event: true,
          is_all_day: ev.is_all_day,
          accepted: true,
          rationale: "固定/锁定日程",
        }));

    const itemsByDate = {};
    for (const d of ov.week_dates || []) itemsByDate[d] = [];
    for (const it of items) {
      if (itemsByDate[it.date]) itemsByDate[it.date].push(it);
    }

    const conflicts = (plan && plan.conflicts) || [];
    const risks = (plan && plan.risks) || [];
    const unsched = (plan && plan.unscheduled_tasks) || [];
    const isDraft = Boolean(plan && plan.status === "draft");

    const bannerHtml = plan
      ? `
        <div class="wp-status-banner ${isDraft ? "is-draft" : "is-active"}">
          <div class="wp-status-banner-main">
            <div class="wp-status-banner-head">
              <span class="badge ${isDraft ? "badge-draft" : "badge-approved"}">${isDraft ? `草案 v${plan.current_version} · 待确认` : `正式生效 · v${plan.current_version}`}</span>
              <span>${escapeHtml(plan.title || `${ov.week_key} 智能周计划`)}</span>
              ${plan.model_used ? `<span style="font-size:11.5px;color:var(--text-faint);font-weight:500">${escapeHtml(plan.model_used)}</span>` : ""}
            </div>
            ${plan.rationale ? `<p class="wp-status-banner-rationale">${escapeHtml(plan.rationale)}</p>` : ""}
          </div>
          <div class="wp-status-banner-actions">
            ${
              isDraft
                ? `<button type="button" class="btn btn-primary btn-sm" id="wp-confirm-plan-btn">确认并写入正式日程</button>`
                : ""
            }
            <button type="button" class="btn btn-sm" id="wp-partial-revise-btn">局部重排部分日期</button>
            <button type="button" class="btn btn-ghost btn-sm" id="wp-open-revs-inline-btn">版本历史 (${ov.revisions_count || 1})</button>
          </div>
        </div>`
      : `
        <div class="wp-status-banner">
          <div class="wp-status-banner-main">
            <div class="wp-status-banner-head">
              <span>尚未生成 ${escapeHtml(ov.week_key)} 的周计划草案</span>
            </div>
            <p class="wp-status-banner-rationale">下方已先展示你本周的固定日程与每日净可用时间预算。点击右侧按钮，Clotho 会先计算 7 天预算再在硬约束内为你排布任务草案（确认前不会改动正式日程）。</p>
          </div>
          <div class="wp-status-banner-actions">
            <button type="button" class="btn btn-primary btn-sm" id="wp-generate-empty-btn">立即生成周计划草案</button>
          </div>
        </div>`;

    const alertsHtml =
      conflicts.length || risks.length
        ? `
        <div class="wp-alerts-stack">
          ${conflicts
            .map(
              (c) =>
                `<div class="wp-alert-item ${c.severity === "error" ? "is-error" : "is-warning"}"><strong>${c.severity === "error" ? "硬约束冲突：" : "负荷提示："}</strong>${escapeHtml(c.message || "")}</div>`
            )
            .join("")}
          ${risks
            .map((r) => `<div class="wp-alert-item is-warning"><strong>排程提醒：</strong>${escapeHtml(r)}</div>`)
            .join("")}
        </div>`
        : "";

    const mobileDayBarHtml = `
      <div class="wp-mobile-day-bar" role="tablist" aria-label="选择星期">
        ${dayInfos
          .map(
            (di) => `
          <button type="button" class="wp-mobile-day-pill ${di.date === wpState.selectedMobileDay ? "active" : ""}" data-wp-mobile-day="${escapeHtml(di.date)}">
            <strong>${escapeHtml(di.weekday_cn)}</strong>
            <span>${escapeHtml(shortDateMD(di.date))}</span>
          </button>`
          )
          .join("")}
      </div>`;

    const calendarColsHtml = `
      <div class="wp-calendar-grid">
        ${dayInfos
          .map((di) => {
            const dItems = itemsByDate[di.date] || [];
            const isToday = di.date === ov.today;
            const isOver = Number(di.overflow_minutes || 0) > 0;
            const avail = Math.max(1, Number(di.available_task_minutes || 0));
            const pct = di.available_task_minutes > 0 ? Math.min(100, Math.round((Number(di.planned_minutes || 0) / avail) * 100)) : 0;
            const mobileActive = di.date === wpState.selectedMobileDay;
            return `
              <div class="wp-day-col ${isToday ? "is-today" : ""} ${di.is_work_day ? "" : "is-rest"} ${mobileActive ? "is-mobile-active" : ""}" data-wp-drop-date="${escapeHtml(di.date)}">
                <div class="wp-day-head">
                  <div class="wp-day-head-top">
                    <span class="wp-day-wd">${escapeHtml(di.weekday_cn)}${isToday ? " · 今天" : ""}</span>
                    <span class="wp-day-date">${escapeHtml(shortDateMD(di.date))}</span>
                  </div>
                  <div class="wp-day-cap-meta ${isOver ? "is-over" : ""}">
                    <span>${di.has_all_day_fixed ? "全天固定占用" : di.is_work_day ? "工作日" : "休息日"}</span>
                    <span>${fmtHours(di.planned_minutes)} / ${fmtHours(di.available_task_minutes)}</span>
                  </div>
                  <div class="wp-day-cap-bar ${isOver ? "is-over" : ""}"><span style="width:${pct}%"></span></div>
                </div>
                ${
                  (di.routines || []).length
                    ? `<div class="wp-day-routines">${di.routines
                        .map((rt) => `<span class="wp-routine-chip">${escapeHtml(rt.label)} ${escapeHtml(rt.start)}–${escapeHtml(rt.end)}</span>`)
                        .join("")}</div>`
                    : ""
                }
                <div class="wp-day-items">
                  ${
                    dItems.length
                      ? dItems
                          .map((it) => {
                            const isFixed = Boolean(it.is_locked || it.is_fixed_event);
                            const isRejected = it.accepted === false;
                            const timeLabel = it.is_all_day ? "全天" : `${it.start_time || ""}–${it.end_time || ""}`;
                            return `
                              <div
                                class="wp-cal-item ${isFixed ? "is-fixed" : `prio-${escapeHtml(it.priority || "P1")}`} ${isRejected ? "is-rejected" : ""}"
                                ${!isFixed && plan ? `draggable="true" data-wp-drag-item="${escapeHtml(it.id)}" data-wp-edit-item="${escapeHtml(it.id)}"` : ""}
                                title="${escapeHtml(it.rationale || it.title || "")}"
                              >
                                <div class="wp-cal-item-top">
                                  <span>${escapeHtml(timeLabel)}</span>
                                  <span>${isFixed ? "锁定" : fmtHours(it.duration_minutes)}</span>
                                </div>
                                <div class="wp-cal-item-title">${escapeHtml(it.title)}</div>
                                <div class="wp-cal-item-meta">
                                  <span class="badge badge-${escapeHtml(it.priority || "P1")}">${escapeHtml(it.priority || "P1")}</span>
                                  ${it.goal_tag ? `<span class="goal-tag-pill">${escapeHtml(it.goal_tag)}</span>` : ""}
                                  ${
                                    isDraft && !isFixed
                                      ? `<label style="margin-left:auto;display:inline-flex;align-items:center;gap:3px;cursor:pointer" data-wp-stop-prop="1"><input type="checkbox" data-wp-accept-item="${escapeHtml(it.id)}" ${isRejected ? "" : "checked"} /><span>采纳</span></label>`
                                      : ""
                                  }
                                </div>
                                ${it.rationale && !isFixed ? `<div class="wp-cal-item-rationale">${escapeHtml(it.rationale)}</div>` : ""}
                              </div>
                            `;
                          })
                          .join("")
                      : `<div class="wp-day-empty">${di.has_all_day_fixed ? "全天固定日程保护中" : "留白 / 拖入任务"}</div>`
                  }
                </div>
              </div>
            `;
          })
          .join("")}
      </div>`;

    const unschedHtml = unsched.length
      ? `
        <section class="glass-panel wp-unscheduled-card">
          <div class="wp-budget-head">
            <div class="wp-budget-title">未安排任务与处置建议（${unsched.length}）</div>
            <span style="font-size:12px;color:var(--text-muted)">系统不会静默丢弃任何任务，也不会通过压缩睡眠硬塞，请由你决定如何处置</span>
          </div>
          ${unsched
            .map(
              (u) => `
            <div class="wp-unsched-row">
              <div class="wp-unsched-main">
                <div class="wp-unsched-title">
                  <span class="badge badge-${escapeHtml(u.priority || "P1")}">${escapeHtml(u.priority || "P1")}</span>
                  <span>${escapeHtml(u.title)}</span>
                  <span style="font-size:12px;color:var(--text-muted);font-weight:500">${fmtHours(u.duration_minutes)}</span>
                  ${u.due_date ? `<span class="badge badge-P0">DDL ${escapeHtml(shortDateMD(u.due_date))}</span>` : ""}
                </div>
                <div class="wp-unsched-reason">未安排原因：${escapeHtml(u.reason || "本周容量不足")}</div>
              </div>
              <div class="wp-unsched-actions">
                ${(u.suggestions || [])
                  .filter((s) => ["enable_split", "defer_next_week", "lower_priority", "remove_from_week"].includes(s.action))
                  .map(
                    (s) =>
                      `<button type="button" class="btn btn-sm" data-wp-unsched-task="${escapeHtml(u.task_id)}" data-wp-unsched-act="${escapeHtml(s.action)}">${escapeHtml(s.label)}</button>`
                  )
                  .join("")}
              </div>
            </div>`
            )
            .join("")}
        </section>`
      : "";

    return `
      <div style="display:flex;flex-direction:column;gap:14px">
        ${bannerHtml}
        ${alertsHtml}
        ${mobileDayBarHtml}
        ${calendarColsHtml}
        ${unschedHtml}
      </div>
    `;
  }

  function renderDailyTabHtml(ov) {
    const dates = ov.week_dates || [];
    const selDate = wpState.selectedDailyDate || dates[0] || todayStr(0);
    const tasks = wpState.dailyTasks || [];
    const inProg = tasks.find((t) => t.status === "in_progress");
    const nextTodo = tasks.find((t) => t.status === "todo" || t.status === "partially_completed");
    const doneCnt = tasks.filter((t) => t.status === "done" || t.status === "deferred_done").length;
    const plannedTotal = tasks.reduce((acc, t) => acc + Number(t.duration_minutes || 0), 0);
    const actualTotal = tasks.reduce((acc, t) => acc + Number(t.actual_minutes_total || 0), 0);

    return `
      <div class="wp-daily-wrap">
        <div class="wp-daily-day-strip" role="tablist" aria-label="选择执行日期">
          ${dates
            .map((d, i) => {
              const wd = WEEKDAY_CN[i + 1];
              const isToday = d === ov.today;
              return `
                <button type="button" class="wp-daily-day-btn ${d === selDate ? "active" : ""}" data-wp-daily-date="${escapeHtml(d)}">
                  <strong>${wd}${isToday ? " · 今" : ""}</strong>
                  <span>${escapeHtml(shortDateMD(d))}</span>
                </button>`;
            })
            .join("")}
        </div>

        <div class="wp-daily-spotlight">
          <div class="wp-spot-card">
            <span class="wp-spot-label">当前进行 / 下一项</span>
            <span class="wp-spot-val">${escapeHtml(inProg ? `进行中：${inProg.title}` : nextTodo ? `下一项：${nextTodo.title}` : "当日暂无待办")}</span>
          </div>
          <div class="wp-spot-card">
            <span class="wp-spot-label">当日完成进度</span>
            <span class="wp-spot-val">${doneCnt} / ${tasks.length} 项</span>
          </div>
          <div class="wp-spot-card">
            <span class="wp-spot-label">预计 vs 实际耗时</span>
            <span class="wp-spot-val">${fmtHours(plannedTotal)} / ${fmtHours(actualTotal)}</span>
          </div>
        </div>

        <section class="glass-panel" style="padding:16px 18px;display:flex;flex-direction:column;gap:10px">
          <div class="wp-budget-head">
            <div class="wp-budget-title">${escapeHtml(selDate)} 每日执行清单（${tasks.length}）</div>
            <button type="button" class="btn btn-sm" id="wp-open-full-today-btn">打开完整日程安排 →</button>
          </div>
          ${
            tasks.length
              ? tasks
                  .map((t) => {
                    const st = t.status || "todo";
                    const stCn = TASK_STATUS_CN[st] || (st === "partially_completed" ? "部分完成" : st === "skipped" ? "已跳过" : st);
                    const isDone = st === "done" || st === "deferred_done";
                    const timeTxt = t.start_time && t.end_time ? `${t.start_time}–${t.end_time}` : `${fmtHours(t.duration_minutes)}`;
                    return `
                      <div class="wp-exec-row ${isDone ? "is-done" : ""}">
                        <div style="display:flex;flex-direction:column;gap:4px;flex:1;min-width:200px">
                          <div style="display:flex;align-items:center;gap:7px;flex-wrap:wrap">
                            <span style="font-size:12.5px;font-variant-numeric:tabular-nums;color:var(--text-muted)">${escapeHtml(timeTxt)}</span>
                            <span class="badge badge-${escapeHtml(t.priority || "P1")}">${escapeHtml(t.priority || "P1")}</span>
                            <strong style="color:var(--text-strong)">${escapeHtml(t.title)}</strong>
                            <span class="badge badge-draft">${escapeHtml(stCn)}${st === "partially_completed" && t.progress_pct ? ` ${t.progress_pct}%` : ""}</span>
                          </div>
                          ${t.next_action ? `<div style="font-size:12px;color:var(--text-muted)">下一步行动：${escapeHtml(t.next_action)}</div>` : ""}
                          ${t.progress_note ? `<div style="font-size:12px;color:var(--text-faint)">进展：${escapeHtml(t.progress_note)}</div>` : ""}
                        </div>
                        <div class="wp-exec-actions">
                          ${!isDone && st !== "in_progress" ? `<button type="button" class="btn btn-sm" data-wp-exec-id="${escapeHtml(t.id)}" data-wp-exec-act="in_progress">开始</button>` : ""}
                          ${!isDone ? `<button type="button" class="btn btn-primary btn-sm" data-wp-exec-id="${escapeHtml(t.id)}" data-wp-exec-act="done">完成</button>` : ""}
                          ${!isDone ? `<button type="button" class="btn btn-sm" data-wp-exec-id="${escapeHtml(t.id)}" data-wp-exec-act="partial">部分完成</button>` : ""}
                          ${!isDone && st !== "skipped" ? `<button type="button" class="btn btn-ghost btn-sm" data-wp-exec-id="${escapeHtml(t.id)}" data-wp-exec-act="skipped">跳过</button>` : ""}
                        </div>
                      </div>
                    `;
                  })
                  .join("")
              : `<div class="empty-state" style="padding:20px 0">这一天还没有已落盘的日程。你可以先在「周计划日历」确认周计划，或点击右上角进入「日程安排」添加。</div>`
          }
        </section>
      </div>
    `;
  }

  function openProfileModal(container) {
    const p = (wpState.overview && wpState.overview.profile) || {};
    const workDays = new Set(p.work_days || [1, 2, 3, 4, 5]);
    const deep1 = (p.deep_work_windows && p.deep_work_windows[0]) || ["09:30", "12:00"];
    const deep2 = (p.deep_work_windows && p.deep_work_windows[1]) || ["14:30", "17:00"];

    openModal(`
      <div class="modal-header">
        <h3 class="modal-title">周计划档案与偏好</h3>
      </div>
      <form id="wp-prof-form" style="display:flex;flex-direction:column;gap:12px">
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px">
          <div class="form-group">
            <label class="field-label">起床时间</label>
            <input type="time" class="input" name="wake_time" value="${escapeHtml(p.wake_time || "08:00")}" />
          </div>
          <div class="form-group">
            <label class="field-label">睡眠时间（硬保护）</label>
            <input type="time" class="input" name="sleep_time" value="${escapeHtml(p.sleep_time || "23:30")}" />
          </div>
          <div class="form-group">
            <label class="field-label">常规工作开始</label>
            <input type="time" class="input" name="work_start" value="${escapeHtml(p.work_start || "09:00")}" />
          </div>
          <div class="form-group">
            <label class="field-label">常规工作结束</label>
            <input type="time" class="input" name="work_end" value="${escapeHtml(p.work_end || "22:00")}" />
          </div>
          <div class="form-group">
            <label class="field-label">工作日主动工作上限 (小时/天)</label>
            <input type="number" step="0.5" min="1" max="12" class="input" name="daily_active_work_hours" value="${Number(p.daily_active_work_hours ?? 6)}" />
          </div>
          <div class="form-group">
            <label class="field-label">休息日主动安排上限 (小时/天)</label>
            <input type="number" step="0.5" min="0" max="10" class="input" name="rest_day_active_hours" value="${Number(p.rest_day_active_hours ?? 2)}" />
          </div>
          <div class="form-group">
            <label class="field-label">任务切换成本 (分钟)</label>
            <input type="number" min="0" max="30" class="input" name="switch_cost_minutes" value="${Number(p.switch_cost_minutes ?? 10)}" />
          </div>
          <div class="form-group">
            <label class="field-label">每日默认缓冲比例 (%)</label>
            <input type="number" min="5" max="50" class="input" name="daily_buffer_pct" value="${Math.round(Number(p.daily_buffer_ratio ?? 0.15) * 100)}" />
          </div>
          <div class="form-group">
            <label class="field-label">每日高认知任务块上限</label>
            <input type="number" min="1" max="5" class="input" name="max_high_cognitive_blocks_per_day" value="${Number(p.max_high_cognitive_blocks_per_day ?? 2)}" />
          </div>
          <div class="form-group">
            <label class="field-label">默认周计划模式</label>
            <select class="select" name="default_mode">
              ${Object.entries(MODE_LABELS)
                .map(([k, lbl]) => `<option value="${k}" ${p.default_mode === k ? "selected" : ""}>${lbl}模式</option>`)
                .join("")}
            </select>
          </div>
        </div>
        <div class="form-group">
          <label class="field-label">每周工作日（未勾选视为休息日）</label>
          <div style="display:flex;gap:8px;flex-wrap:wrap">
            ${[1, 2, 3, 4, 5, 6, 7]
              .map(
                (d) =>
                  `<label style="display:inline-flex;align-items:center;gap:4px;font-size:13px"><input type="checkbox" name="work_days" value="${d}" ${workDays.has(d) ? "checked" : ""} />${WEEKDAY_CN[d]}</label>`
              )
              .join("")}
          </div>
        </div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px">
          <div class="form-group">
            <label class="field-label">深度工作时段 1</label>
            <div style="display:flex;gap:6px;align-items:center">
              <input type="time" class="input" name="dw1_s" value="${escapeHtml(deep1[0] || "09:30")}" />
              <span>–</span>
              <input type="time" class="input" name="dw1_e" value="${escapeHtml(deep1[1] || "12:00")}" />
            </div>
          </div>
          <div class="form-group">
            <label class="field-label">深度工作时段 2</label>
            <div style="display:flex;gap:6px;align-items:center">
              <input type="time" class="input" name="dw2_s" value="${escapeHtml(deep2[0] || "14:30")}" />
              <span>–</span>
              <input type="time" class="input" name="dw2_e" value="${escapeHtml(deep2[1] || "17:00")}" />
            </div>
          </div>
        </div>
        <div class="modal-footer" style="display:flex;justify-content:flex-end;gap:8px;margin-top:4px">
          <button type="button" class="btn" id="wp-prof-cancel">取消</button>
          <button type="submit" class="btn btn-primary">保存档案并重算预算</button>
        </div>
      </form>
    `);

    const closeFn = () => closeModal();
    const cancelProf = document.getElementById("wp-prof-cancel");
    if (cancelProf) cancelProf.onclick = closeFn;
    document.getElementById("wp-prof-form").onsubmit = async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const wds = fd.getAll("work_days").map((x) => Number(x)).filter((n) => n >= 1 && n <= 7);
      const payload = {
        wake_time: fd.get("wake_time"),
        sleep_time: fd.get("sleep_time"),
        work_start: fd.get("work_start"),
        work_end: fd.get("work_end"),
        work_days: wds.length ? wds : [1, 2, 3, 4, 5],
        daily_active_work_hours: Number(fd.get("daily_active_work_hours") || 6),
        rest_day_active_hours: Number(fd.get("rest_day_active_hours") || 2),
        switch_cost_minutes: Number(fd.get("switch_cost_minutes") || 10),
        daily_buffer_ratio: Math.max(0.05, Math.min(0.5, Number(fd.get("daily_buffer_pct") || 15) / 100)),
        max_high_cognitive_blocks_per_day: Number(fd.get("max_high_cognitive_blocks_per_day") || 2),
        default_mode: fd.get("default_mode") || "normal",
        deep_work_windows: [
          [fd.get("dw1_s"), fd.get("dw1_e")],
          [fd.get("dw2_s"), fd.get("dw2_e")],
        ],
      };
      try {
        await request("/api/plans/weekly/profile", { method: "PUT", body: JSON.stringify(payload) });
        closeModal();
        toast("周计划档案已更新，预算已重算", "success");
        await renderWeeklyPlannerView(container);
      } catch (err) {
        toast(err.message || "保存失败", "error");
      }
    };
  }

  function openAddTaskModal(container, defaultType = "candidate") {
    const ov = wpState.overview || {};
    const goals = ov.goals || [];
    const isFixed = defaultType === "fixed";
    const defDate = isFixed ? (ov.week_dates && ov.week_dates[0]) || todayStr(0) : "";

    openModal(`
      <div class="modal-header">
        <h3 class="modal-title">${isFixed ? "添加固定日程（排程锁定）" : "新建本周候选任务"}</h3>
      </div>
      <form id="wp-add-task-form" style="display:flex;flex-direction:column;gap:12px">
        <div class="form-group">
          <label class="field-label">标题 *</label>
          <input type="text" class="input" name="title" required placeholder="${isFixed ? "例如：周三产品评审会 / 牙医预约" : "例如：完成产品原型第一稿"}" />
        </div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px">
          <div class="form-group">
            <label class="field-label">任务分类</label>
            <select class="select" name="task_kind">
              ${Object.entries(KIND_LABELS)
                .map(([k, lbl]) => `<option value="${k}" ${(isFixed && k === "must") || (!isFixed && k === "goal_advance") ? "selected" : ""}>${lbl}</option>`)
                .join("")}
            </select>
          </div>
          <div class="form-group">
            <label class="field-label">优先级</label>
            <select class="select" name="priority">
              <option value="P0">P0（核心高优）</option>
              <option value="P1" selected>P1（常规推进）</option>
              <option value="P2">P2（轻量可选）</option>
            </select>
          </div>
          <div class="form-group">
            <label class="field-label">预计时长 (分钟)</label>
            <input type="number" min="15" max="360" step="5" class="input" name="duration_minutes" value="60" />
          </div>
          <div class="form-group">
            <label class="field-label">硬性截止日期（可选）</label>
            <input type="date" class="input" name="due_date" value="" />
          </div>
          <div class="form-group">
            <label class="field-label">指定日期（固定日程必填）</label>
            <input type="date" class="input" name="scheduled_date" value="${escapeHtml(defDate)}" ${isFixed ? "required" : ""} />
          </div>
          <div class="form-group">
            <label class="field-label">关联目标（可选）</label>
            <select class="select" name="goal_id">
              <option value="">暂不关联目标</option>
              ${goals.map((g) => `<option value="${escapeHtml(g.id)}">${escapeHtml(g.title)}</option>`).join("")}
            </select>
          </div>
          <div class="form-group">
            <label class="field-label">开始时间（固定日程建议填写）</label>
            <input type="time" class="input" name="start_time" value="${isFixed ? "10:00" : ""}" />
          </div>
          <div class="form-group">
            <label class="field-label">结束时间</label>
            <input type="time" class="input" name="end_time" value="${isFixed ? "11:00" : ""}" />
          </div>
        </div>
        <div style="display:flex;gap:16px;flex-wrap:wrap;font-size:13px">
          <label style="display:inline-flex;align-items:center;gap:5px"><input type="checkbox" name="is_fixed_event" ${isFixed ? "checked" : ""} />固定日程（自动锁定不覆盖）</label>
          <label style="display:inline-flex;align-items:center;gap:5px"><input type="checkbox" name="is_all_day" />全天事件</label>
          <label style="display:inline-flex;align-items:center;gap:5px"><input type="checkbox" name="allow_split" ${isFixed ? "" : "checked"} />允许拆分为小块排程</label>
        </div>
        <div class="modal-footer" style="display:flex;justify-content:flex-end;gap:8px">
          <button type="button" class="btn" id="wp-add-cancel">取消</button>
          <button type="submit" class="btn btn-primary">保存</button>
        </div>
      </form>
    `);

    const addCancel = document.getElementById("wp-add-cancel");
    if (addCancel) addCancel.onclick = () => closeModal();
    document.getElementById("wp-add-task-form").onsubmit = async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const isFix = fd.get("is_fixed_event") === "on";
      const isAllDay = fd.get("is_all_day") === "on";
      const body = {
        title: String(fd.get("title") || "").trim(),
        task_kind: fd.get("task_kind") || "goal_advance",
        priority: fd.get("priority") || "P1",
        plan_level: "week",
        duration_minutes: Number(fd.get("duration_minutes") || 60),
        due_date: String(fd.get("due_date") || "").trim(),
        scheduled_date: String(fd.get("scheduled_date") || "").trim(),
        start_time: isAllDay ? "" : String(fd.get("start_time") || "").trim(),
        end_time: isAllDay ? "" : String(fd.get("end_time") || "").trim(),
        goal_id: fd.get("goal_id") || null,
        is_fixed_event: isFix,
        is_locked: isFix,
        is_all_day: isAllDay,
        allow_split: fd.get("allow_split") === "on",
      };
      try {
        await request("/api/tasks", { method: "POST", body: JSON.stringify(body) });
        closeModal();
        toast(isFix ? "固定日程已添加并锁定" : "候选任务已加入本周任务池", "success");
        await renderWeeklyPlannerView(container);
      } catch (err) {
        toast(err.message || "创建失败", "error");
      }
    };
  }

  function openEditScheduleItemModal(container, itemId) {
    const plan = wpState.overview && wpState.overview.plan;
    if (!plan) return;
    const item = (plan.schedule_items || []).find((x) => x.id === itemId);
    if (!item || item.is_locked || item.is_fixed_event) return;
    const dates = (wpState.overview && wpState.overview.week_dates) || [];

    openModal(`
      <div class="modal-header">
        <h3 class="modal-title">调整排程项</h3>
      </div>
      <form id="wp-ed-form" style="display:flex;flex-direction:column;gap:12px">
        <div class="form-group">
          <label class="field-label">任务名称</label>
          <input type="text" class="input" value="${escapeHtml(item.title)}" disabled />
        </div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px">
          <div class="form-group">
            <label class="field-label">安排日期</label>
            <select class="select" name="date">
              ${dates
                .map((d, i) => `<option value="${escapeHtml(d)}" ${d === item.date ? "selected" : ""}>${WEEKDAY_CN[i + 1]} (${escapeHtml(shortDateMD(d))})</option>`)
                .join("")}
            </select>
          </div>
          <div class="form-group">
            <label class="field-label">优先级</label>
            <select class="select" name="priority">
              ${["P0", "P1", "P2"].map((p) => `<option value="${p}" ${item.priority === p ? "selected" : ""}>${p}</option>`).join("")}
            </select>
          </div>
          <div class="form-group">
            <label class="field-label">开始时间</label>
            <input type="time" class="input" name="start_time" value="${escapeHtml(item.start_time || "09:30")}" required />
          </div>
          <div class="form-group">
            <label class="field-label">结束时间</label>
            <input type="time" class="input" name="end_time" value="${escapeHtml(item.end_time || "10:30")}" required />
          </div>
        </div>
        <div class="modal-footer" style="display:flex;justify-content:space-between;gap:8px">
          <button type="button" class="btn btn-danger btn-sm" id="wp-ed-reject">${item.accepted === false ? "重新采纳" : "移出本版草案"}</button>
          <div style="display:flex;gap:8px">
            <button type="button" class="btn" id="wp-ed-cancel">取消</button>
            <button type="submit" class="btn btn-primary">保存并检测冲突</button>
          </div>
        </div>
      </form>
    `);

    const edCancel = document.getElementById("wp-ed-cancel");
    if (edCancel) edCancel.onclick = () => closeModal();
    document.getElementById("wp-ed-reject").onclick = async () => {
      const nextItems = (plan.schedule_items || []).map((x) =>
        x.id === itemId ? { ...x, accepted: x.accepted === false } : x
      );
      try {
        await request(`/api/plans/weekly/${encodeURIComponent(plan.id)}`, {
          method: "PATCH",
          body: JSON.stringify({ schedule_items: nextItems, change_reason: "手动切换单项采纳状态" }),
        });
        closeModal();
        await renderWeeklyPlannerView(container);
      } catch (err) {
        toast(err.message || "更新失败", "error");
      }
    };
    document.getElementById("wp-ed-form").onsubmit = async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const nextItems = (plan.schedule_items || []).map((x) =>
        x.id === itemId
          ? {
              ...x,
              date: fd.get("date"),
              start_time: fd.get("start_time"),
              end_time: fd.get("end_time"),
              priority: fd.get("priority"),
              source: "user",
            }
          : x
      );
      try {
        const res = await request(`/api/plans/weekly/${encodeURIComponent(plan.id)}`, {
          method: "PATCH",
          body: JSON.stringify({ schedule_items: nextItems, change_reason: `手动调整「${item.title}」时间` }),
        });
        closeModal();
        const errs = ((res.plan && res.plan.conflicts) || []).filter((c) => c.severity === "error");
        toast(errs.length ? `已更新，但检测到 ${errs.length} 处冲突，请查看提示` : "已更新并完成冲突校验", errs.length ? "info" : "success");
        await renderWeeklyPlannerView(container);
      } catch (err) {
        toast(err.message || "保存失败", "error");
      }
    };
  }

  async function openRevisionsModal(container) {
    const plan = wpState.overview && wpState.overview.plan;
    if (!plan) {
      toast("当前周还没有已保存的计划版本", "info");
      return;
    }
    try {
      const res = await request(`/api/plans/weekly/${encodeURIComponent(plan.id)}/revisions`);
      const revs = res.revisions || [];
      openModal(`
        <div class="modal-header">
          <h3 class="modal-title">周计划版本历史（${revs.length}）</h3>
        </div>
        <div class="wp-rev-list">
          ${revs
            .map((r) => {
              const diff = r.diff || {};
              const moved = diff.moved || [];
              const added = diff.added || [];
              const removed = diff.removed || [];
              return `
                <div class="wp-rev-item">
                  <div class="wp-rev-head">
                    <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
                      <strong>v${r.version}</strong>
                      <span class="badge ${r.user_confirmed ? "badge-approved" : "badge-draft"}">${r.user_confirmed ? "已确认生效" : "草案"}</span>
                      <span class="badge badge-draft">${escapeHtml(r.mode_label || r.mode)}</span>
                      <span style="font-size:11.5px;color:var(--text-faint)">来源：${r.source === "user" ? "用户" : r.source === "ai" ? "AI" : "系统"}</span>
                    </div>
                    <button type="button" class="btn btn-sm" data-wp-restore-ver="${r.version}">恢复为草案</button>
                  </div>
                  <div style="font-size:12.5px;color:var(--text-strong)">${escapeHtml(r.change_reason || r.change_summary || "版本快照")}</div>
                  <div class="wp-rev-diff-lines">
                    ${r.change_summary ? `<div>变更摘要：${escapeHtml(r.change_summary)}</div>` : ""}
                    ${moved.slice(0, 3).map((m) => `<div>• 调整：${escapeHtml(m.title)}（${escapeHtml(m.from)} → ${escapeHtml(m.to)}）</div>`).join("")}
                    ${added.slice(0, 3).map((a) => `<div>• 新增：${escapeHtml(a.title)}（${escapeHtml(a.date)} ${escapeHtml(a.slot)}）</div>`).join("")}
                    ${removed.slice(0, 3).map((rm) => `<div>• 移除：${escapeHtml(rm.title)}</div>`).join("")}
                  </div>
                </div>
              `;
            })
            .join("")}
        </div>
      `);
      document.querySelectorAll("[data-wp-restore-ver]").forEach((btn) => {
        btn.onclick = async () => {
          const ver = Number(btn.dataset.wpRestoreVer);
          try {
            await request(`/api/plans/weekly/${encodeURIComponent(plan.id)}/revisions/${ver}/restore`, { method: "POST" });
            closeModal();
            toast(`已恢复 v${ver} 为新草案，请核对后确认生效`, "success");
            await renderWeeklyPlannerView(container);
          } catch (err) {
            toast(err.message || "恢复失败", "error");
          }
        };
      });
    } catch (err) {
      toast(err.message || "获取版本历史失败", "error");
    }
  }

  function openPartialReviseModal(container) {
    const ov = wpState.overview;
    if (!ov || !ov.plan) return;
    const dates = ov.week_dates || [];
    openModal(`
      <div class="modal-header">
        <h3 class="modal-title">局部重排部分日期</h3>
      </div>
      <form id="wp-pr-form" style="display:flex;flex-direction:column;gap:12px">
        <div class="form-group">
          <label class="field-label">勾选需要重新编排的日期（未勾选日期保持原样）</label>
          <div style="display:flex;gap:8px;flex-wrap:wrap">
            ${dates
              .map(
                (d, i) =>
                  `<label style="display:inline-flex;align-items:center;gap:4px;font-size:13px"><input type="checkbox" name="target_dates" value="${escapeHtml(d)}" ${d >= ov.today ? "checked" : ""} />${WEEKDAY_CN[i + 1]} (${escapeHtml(shortDateMD(d))})</label>`
              )
              .join("")}
          </div>
        </div>
        <div class="form-group">
          <label class="field-label">本次调整原因 / 突发变化说明</label>
          <textarea class="input" name="reason" rows="2" placeholder="例如：周三下午临时出差，需要把周三周四任务重新平衡一下"></textarea>
        </div>
        <div class="modal-footer" style="display:flex;justify-content:flex-end;gap:8px">
          <button type="button" class="btn" id="wp-pr-cancel">取消</button>
          <button type="submit" class="btn btn-primary">生成局部重排草案</button>
        </div>
      </form>
    `);
    const prCancel = document.getElementById("wp-pr-cancel");
    if (prCancel) prCancel.onclick = () => closeModal();
    document.getElementById("wp-pr-form").onsubmit = async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const tDates = fd.getAll("target_dates");
      if (!tDates.length) {
        toast("请至少勾选 1 个需要重排的日期", "info");
        return;
      }
      try {
        closeModal();
        toast("正在计算局部重排方案…", "info");
        await request(`/api/plans/weekly/${encodeURIComponent(ov.plan.id)}/revise`, {
          method: "POST",
          body: JSON.stringify({
            target_dates: tDates,
            reason: String(fd.get("reason") || "").trim(),
            mode: wpState.selectedMode,
            use_llm: true,
          }),
        });
        toast("局部重排草案已生成，请审阅后确认生效", "success");
        await renderWeeklyPlannerView(container);
      } catch (err) {
        toast(err.message || "局部重排失败", "error");
      }
    };
  }

  function openPartialCompleteModal(container, taskId) {
    const task = (wpState.dailyTasks || []).find((t) => t.id === taskId);
    if (!task) return;
    openModal(`
      <div class="modal-header">
        <h3 class="modal-title">记录「部分完成」</h3>
      </div>
      <form id="wp-pc-form" style="display:flex;flex-direction:column;gap:12px">
        <div style="font-size:13.5px;font-weight:600;color:var(--text-strong)">${escapeHtml(task.title)}</div>
        <div class="form-group">
          <label class="field-label">当前完成进度 (%)</label>
          <input type="number" class="input" name="progress_pct" min="5" max="95" value="${task.progress_pct || 50}" required />
        </div>
        <div class="form-group">
          <label class="field-label">进展说明</label>
          <input type="text" class="input" name="progress_note" value="${escapeHtml(task.progress_note || "")}" placeholder="已完成哪部分？" />
        </div>
        <div class="form-group">
          <label class="field-label">下一步行动（方便下次快速接上）</label>
          <input type="text" class="input" name="next_action" value="${escapeHtml(task.next_action || "")}" placeholder="下一次接着做什么？" />
        </div>
        <div class="modal-footer" style="display:flex;justify-content:flex-end;gap:8px">
          <button type="button" class="btn" id="wp-pc-cancel">取消</button>
          <button type="submit" class="btn btn-primary">保存状态</button>
        </div>
      </form>
    `);
    const pcCancel = document.getElementById("wp-pc-cancel");
    if (pcCancel) pcCancel.onclick = () => closeModal();
    document.getElementById("wp-pc-form").onsubmit = async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      try {
        await request(`/api/tasks/${encodeURIComponent(taskId)}`, {
          method: "PATCH",
          body: JSON.stringify({
            status: "partially_completed",
            progress_pct: Number(fd.get("progress_pct") || 50),
            progress_note: String(fd.get("progress_note") || "").trim(),
            next_action: String(fd.get("next_action") || "").trim(),
          }),
        });
        closeModal();
        toast("已记录部分完成与下一步行动", "success");
        await fetchDailyTasks(wpState.selectedDailyDate);
        paintView(container);
      } catch (err) {
        toast(err.message || "更新失败", "error");
      }
    };
  }

  async function triggerGenerateWeeklyPlan(container) {
    if (wpState.generating) return;
    wpState.generating = true;
    paintView(container);
    try {
      const cands = (wpState.overview && wpState.overview.candidate_tasks) || [];
      const includeIds = cands.filter((t) => !wpState.excludedTaskIds.has(t.id)).map((t) => t.id);
      await request("/api/plans/weekly/generate", {
        method: "POST",
        body: JSON.stringify({
          week_key: wpState.weekKey,
          mode: wpState.selectedMode || "normal",
          include_task_ids: includeIds,
          use_llm: true,
        }),
      });
      wpState.activeTab = "calendar";
      toast("周计划草案已生成，请审阅后再确认生效", "success");
      await fetchOverview();
    } catch (err) {
      toast(err.message || "生成周计划失败", "error");
    } finally {
      wpState.generating = false;
      paintView(container);
    }
  }

  function paintView(container) {
    const ov = wpState.overview;
    if (!ov) return;
    const budget = (ov.plan && ov.plan.budget && ov.plan.budget.days ? ov.plan.budget : ov.budget) || ov.budget;
    const hint = ov.recent_state_hint;

    const tabBodyHtml =
      wpState.activeTab === "goals"
        ? renderGoalsTabHtml(ov)
        : wpState.activeTab === "daily"
        ? renderDailyTabHtml(ov)
        : renderCalendarTabHtml(ov);

    container.innerHTML = `
      <div class="wp-page" id="wp-root">
        <section class="glass-panel wp-header-card">
          <div class="wp-header-top">
            <div class="wp-title-group">
              <h1>周计划编排器</h1>
              <p class="wp-subtitle">先算 7 天现实时间预算，再按硬约束确定性排程，保护睡眠与固定日程，确认前不覆盖正式安排。</p>
            </div>
            <div class="wp-actions-row">
              <button type="button" class="btn btn-sm" id="wp-btn-import-md">导入 MD</button>
              <button type="button" class="btn btn-sm" id="wp-btn-profile">计划档案</button>
              <button type="button" class="btn btn-sm" data-wp-add-task="candidate">+ 添加任务</button>
              <button type="button" class="btn btn-sm" id="wp-btn-revs">版本历史 (${ov.revisions_count || 0})</button>
              <button type="button" class="btn btn-primary btn-sm" id="wp-btn-generate" ${wpState.generating ? "disabled" : ""}>
                ${wpState.generating ? "正在排程计算…" : ov.plan ? "重新生成草案" : "生成周计划草案"}
              </button>
            </div>
          </div>

          <div class="wp-controls-bar">
            <div class="wp-week-nav">
              <button type="button" class="btn btn-ghost btn-sm" id="wp-prev-week" aria-label="上一周">←</button>
              <span class="wp-week-label">${escapeHtml(ov.week_key)}（${escapeHtml(shortDateMD(ov.week_start))} – ${escapeHtml(shortDateMD(ov.week_end))}）</span>
              <button type="button" class="btn btn-ghost btn-sm" id="wp-next-week" aria-label="下一周">→</button>
              <button type="button" class="btn btn-ghost btn-sm" id="wp-this-week">本周</button>
            </div>

            <div class="wp-mode-pills" role="group" aria-label="计划模式">
              ${Object.entries(MODE_LABELS)
                .map(
                  ([k, lbl]) =>
                    `<button type="button" class="wp-mode-btn ${wpState.selectedMode === k ? "active" : ""}" data-wp-mode="${k}">${lbl}模式</button>`
                )
                .join("")}
            </div>
          </div>

          ${
            hint && hint.suggested_mode && hint.suggested_mode !== wpState.selectedMode
              ? `
            <div class="wp-state-hint-bar">
              <span>${escapeHtml(hint.reason)}</span>
              <button type="button" class="btn btn-sm" data-wp-mode="${escapeHtml(hint.suggested_mode)}">切至${escapeHtml(hint.label)}</button>
            </div>`
              : ""
          }
        </section>

        ${renderBudgetBarHtml(budget)}

        <div class="wp-subtabs">
          <div class="wp-tab-group" role="tablist" aria-label="周计划层级视图">
            <button type="button" class="wp-tab-btn ${wpState.activeTab === "goals" ? "active" : ""}" data-wp-tab="goals">本周目标 (${(ov.goals || []).length})</button>
            <button type="button" class="wp-tab-btn ${wpState.activeTab === "calendar" ? "active" : ""}" data-wp-tab="calendar">周计划日历</button>
            <button type="button" class="wp-tab-btn ${wpState.activeTab === "daily" ? "active" : ""}" data-wp-tab="daily">每日执行</button>
          </div>
        </div>

        <div id="wp-tab-body">
          ${tabBodyHtml}
        </div>
      </div>
    `;

    bindEvents(container);
  }

  function bindEvents(container) {
    const ov = wpState.overview;
    if (!ov) return;

    const prevBtn = container.querySelector("#wp-prev-week");
    if (prevBtn) {
      prevBtn.onclick = async () => {
        await fetchOverview({ weekKey: shiftWeekKey(ov.week_start, -7) });
        if (wpState.activeTab === "daily") await fetchDailyTasks(wpState.selectedDailyDate);
        paintView(container);
      };
    }
    const nextBtn = container.querySelector("#wp-next-week");
    if (nextBtn) {
      nextBtn.onclick = async () => {
        await fetchOverview({ weekKey: shiftWeekKey(ov.week_start, 7) });
        if (wpState.activeTab === "daily") await fetchDailyTasks(wpState.selectedDailyDate);
        paintView(container);
      };
    }
    const thisBtn = container.querySelector("#wp-this-week");
    if (thisBtn) {
      thisBtn.onclick = async () => {
        await fetchOverview({ weekKey: "" });
        if (wpState.activeTab === "daily") await fetchDailyTasks(wpState.selectedDailyDate);
        paintView(container);
      };
    }

    container.querySelectorAll("[data-wp-mode]").forEach((btn) => {
      btn.onclick = async () => {
        const nextMode = btn.dataset.wpMode;
        if (!nextMode) return;
        wpState.selectedMode = nextMode;
        try {
          const prev = await request("/api/plans/weekly/budget-preview", {
            method: "POST",
            body: JSON.stringify({ week_key: wpState.weekKey, mode: nextMode }),
          });
          if (ov.plan) {
            ov.plan.budget = prev.budget;
          }
          ov.budget = prev.budget;
          ov.active_mode = nextMode;
          paintView(container);
          toast(`已切换至「${MODE_LABELS[nextMode] || nextMode}模式」并重算预算（点击重新生成可按新模式排程）`, "info");
        } catch (err) {
          toast(err.message || "切换模式失败", "error");
        }
      };
    });

    container.querySelectorAll("[data-wp-tab]").forEach((btn) => {
      btn.onclick = async () => {
        wpState.activeTab = btn.dataset.wpTab || "calendar";
        if (wpState.activeTab === "daily") {
          await fetchDailyTasks(wpState.selectedDailyDate);
        }
        paintView(container);
      };
    });

    const impBtn = container.querySelector("#wp-btn-import-md");
    if (impBtn && window.ClothoMdImportUI) {
      impBtn.onclick = () =>
        window.ClothoMdImportUI.openMdImportStudio({
          defaultScope: "all",
          onCommitted: () => renderWeeklyPlannerView(container),
          onNavigate: (v) => {
            if (typeof wpState.onNavigate === "function") wpState.onNavigate(v);
          },
        });
    }

    const profBtn = container.querySelector("#wp-btn-profile");
    if (profBtn) profBtn.onclick = () => openProfileModal(container);

    container.querySelectorAll("[data-wp-add-task]").forEach((btn) => {
      btn.onclick = () => openAddTaskModal(container, btn.dataset.wpAddTask || "candidate");
    });

    const revBtns = [container.querySelector("#wp-btn-revs"), container.querySelector("#wp-open-revs-inline-btn")].filter(Boolean);
    revBtns.forEach((b) => {
      b.onclick = () => openRevisionsModal(container);
    });

    const genBtns = [container.querySelector("#wp-btn-generate"), container.querySelector("#wp-generate-empty-btn")].filter(Boolean);
    genBtns.forEach((b) => {
      b.onclick = () => triggerGenerateWeeklyPlan(container);
    });

    const confirmBtn = container.querySelector("#wp-confirm-plan-btn");
    if (confirmBtn && ov.plan) {
      confirmBtn.onclick = async () => {
        const ok = await showConfirmDialog({
          title: "确认周计划并写入正式日程",
          message: "系统会严格保留所有已锁定固定日程与已完成/进行中任务，仅把你勾选采纳的排程写入日程表，并自动为受影响日期保存快照以随时回退。确认生效吗？",
          confirmText: "确认正式生效",
          danger: false,
        });
        if (!ok) return;
        try {
          const res = await request(`/api/plans/weekly/${encodeURIComponent(ov.plan.id)}/confirm`, {
            method: "POST",
            body: JSON.stringify({ change_reason: "用户审阅后确认本周计划正式生效" }),
          });
          toast(`周计划已正式生效（更新 ${res.updated_tasks_count || 0} 项日程，拆分新建 ${res.created_split_tasks_count || 0} 项）`, "success");
          await fetchOverview();
          paintView(container);
        } catch (err) {
          toast(err.message || "确认失败", "error");
        }
      };
    }

    const prBtn = container.querySelector("#wp-partial-revise-btn");
    if (prBtn) prBtn.onclick = () => openPartialReviseModal(container);

    const gotoGoalsBtn = container.querySelector("#wp-goto-goals-btn");
    if (gotoGoalsBtn && typeof wpState.onNavigate === "function") {
      gotoGoalsBtn.onclick = () => wpState.onNavigate("goals");
    }

    const gotoTodayBtn = container.querySelector("#wp-open-full-today-btn");
    if (gotoTodayBtn && typeof wpState.onNavigate === "function") {
      gotoTodayBtn.onclick = () => wpState.onNavigate("today");
    }

    // Candidate pool checkboxes & split toggle
    container.querySelectorAll("[data-wp-cand-toggle]").forEach((cb) => {
      cb.onchange = () => {
        const tid = cb.dataset.wpCandToggle;
        if (cb.checked) wpState.excludedTaskIds.delete(tid);
        else wpState.excludedTaskIds.add(tid);
      };
    });
    container.querySelectorAll("[data-wp-toggle-split]").forEach((btn) => {
      btn.onclick = async () => {
        const tid = btn.dataset.wpToggleSplit;
        const cur = btn.dataset.curSplit === "1";
        try {
          await request(`/api/tasks/${encodeURIComponent(tid)}`, {
            method: "PATCH",
            body: JSON.stringify({ allow_split: !cur }),
          });
          await fetchOverview();
          paintView(container);
        } catch (err) {
          toast(err.message || "更新失败", "error");
        }
      };
    });

    // Mobile day selector in Calendar tab
    container.querySelectorAll("[data-wp-mobile-day]").forEach((btn) => {
      btn.onclick = () => {
        wpState.selectedMobileDay = btn.dataset.wpMobileDay;
        paintView(container);
      };
    });

    // Calendar item click-to-edit & draft accept toggle & drag-and-drop across days
    container.querySelectorAll("[data-wp-stop-prop]").forEach((el) => {
      el.onclick = (e) => e.stopPropagation();
    });
    container.querySelectorAll("[data-wp-accept-item]").forEach((cb) => {
      cb.onchange = async (e) => {
        e.stopPropagation();
        const itemId = cb.dataset.wpAcceptItem;
        if (!ov.plan) return;
        const nextItems = (ov.plan.schedule_items || []).map((x) =>
          x.id === itemId ? { ...x, accepted: cb.checked } : x
        );
        try {
          await request(`/api/plans/weekly/${encodeURIComponent(ov.plan.id)}`, {
            method: "PATCH",
            body: JSON.stringify({ schedule_items: nextItems, change_reason: "勾选/取消单项排程" }),
          });
          await fetchOverview();
          paintView(container);
        } catch (err) {
          toast(err.message || "更新失败", "error");
        }
      };
    });

    container.querySelectorAll("[data-wp-edit-item]").forEach((card) => {
      card.onclick = () => openEditScheduleItemModal(container, card.dataset.wpEditItem);
    });

    let draggedItemId = null;
    container.querySelectorAll("[data-wp-drag-item]").forEach((card) => {
      card.addEventListener("dragstart", (e) => {
        draggedItemId = card.dataset.wpDragItem;
        if (e.dataTransfer) e.dataTransfer.setData("text/plain", draggedItemId);
      });
    });
    container.querySelectorAll("[data-wp-drop-date]").forEach((col) => {
      col.addEventListener("dragover", (e) => {
        if (!draggedItemId) return;
        e.preventDefault();
        col.classList.add("is-drag-over");
      });
      col.addEventListener("dragleave", () => col.classList.remove("is-drag-over"));
      col.addEventListener("drop", async (e) => {
        e.preventDefault();
        col.classList.remove("is-drag-over");
        const targetDate = col.dataset.wpDropDate;
        const iid = draggedItemId || (e.dataTransfer && e.dataTransfer.getData("text/plain"));
        draggedItemId = null;
        if (!iid || !targetDate || !ov.plan) return;
        const orig = (ov.plan.schedule_items || []).find((x) => x.id === iid);
        if (!orig || orig.date === targetDate) return;
        const nextItems = (ov.plan.schedule_items || []).map((x) =>
          x.id === iid ? { ...x, date: targetDate, source: "user" } : x
        );
        try {
          const res = await request(`/api/plans/weekly/${encodeURIComponent(ov.plan.id)}`, {
            method: "PATCH",
            body: JSON.stringify({ schedule_items: nextItems, change_reason: `拖拽「${orig.title}」至 ${targetDate}` }),
          });
          const errs = ((res.plan && res.plan.conflicts) || []).filter((c) => c.severity === "error");
          toast(errs.length ? `已移动到 ${targetDate}，但存在 ${errs.length} 处冲突` : `已移动至 ${targetDate} 并通过冲突校验`, errs.length ? "info" : "success");
          await fetchOverview();
          paintView(container);
        } catch (err) {
          toast(err.message || "移动失败", "error");
        }
      });
    });

    // Unscheduled disposition actions
    container.querySelectorAll("[data-wp-unsched-act]").forEach((btn) => {
      btn.onclick = async () => {
        if (!ov.plan) return;
        const tid = btn.dataset.wpUnschedTask;
        const act = btn.dataset.wpUnschedAct;
        try {
          await request(`/api/plans/weekly/${encodeURIComponent(ov.plan.id)}/unscheduled-action`, {
            method: "POST",
            body: JSON.stringify({ task_id: tid, action: act }),
          });
          toast("已按你的选择处理该未安排任务", "success");
          await fetchOverview();
          paintView(container);
        } catch (err) {
          toast(err.message || "处理失败", "error");
        }
      };
    });

    // Daily Execution tab events
    container.querySelectorAll("[data-wp-daily-date]").forEach((btn) => {
      btn.onclick = async () => {
        wpState.selectedDailyDate = btn.dataset.wpDailyDate;
        await fetchDailyTasks(wpState.selectedDailyDate);
        paintView(container);
      };
    });
    container.querySelectorAll("[data-wp-exec-act]").forEach((btn) => {
      btn.onclick = async () => {
        const tid = btn.dataset.wpExecId;
        const act = btn.dataset.wpExecAct;
        if (act === "partial") {
          openPartialCompleteModal(container, tid);
          return;
        }
        try {
          await request(`/api/tasks/${encodeURIComponent(tid)}`, {
            method: "PATCH",
            body: JSON.stringify({ status: act }),
          });
          toast("任务状态已更新", "success");
          await fetchDailyTasks(wpState.selectedDailyDate);
          paintView(container);
        } catch (err) {
          toast(err.message || "更新失败", "error");
        }
      };
    });
  }

  async function renderWeeklyPlannerView(container, opts = {}) {
    if (opts && typeof opts.onNavigate === "function") {
      wpState.onNavigate = opts.onNavigate;
    }
    if (opts && opts.weekKey) {
      wpState.weekKey = opts.weekKey;
    }
    await fetchOverview();
    if (wpState.activeTab === "daily") {
      await fetchDailyTasks(wpState.selectedDailyDate);
    }
    paintView(container);
  }

  window.ClothoWeeklyPlannerUI = {
    renderWeeklyPlannerView,
  };
})();
