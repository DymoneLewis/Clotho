/* ============================================================================
   Clotho — Actual Execution Time Logs UI Module
   Supports multi-segment logging, arbitrary past dates, cross-midnight spans,
   inline editing, quick-fill presets, soft overlap warnings, and Timeline
   "Actual Execution Track" visualization.
   ============================================================================ */

window.ClothoExecutionLogsUI = (() => {
  const SOURCE_LABELS = {
    manual: "手动",
    focus_clock: "专注时钟",
    agent: "对话记录",
  };

  function _esc(s) {
    return window.ClothoAPI && window.ClothoAPI.escapeHtml
      ? window.ClothoAPI.escapeHtml(s)
      : String(s ?? "")
          .replace(/&/g, "&amp;")
          .replace(/</g, "&lt;")
          .replace(/>/g, "&gt;")
          .replace(/"/g, "&quot;");
  }

  function _req(url, opts) {
    return window.ClothoAPI.request(url, opts);
  }

  function _toast(msg, type = "info") {
    if (window.ClothoUI && typeof window.ClothoUI.toast === "function") {
      window.ClothoUI.toast(msg, type);
    }
  }

  function formatDurationShort(mins) {
    const n = Math.max(0, Math.round(Number(mins || 0)));
    if (n === 0) return "0m";
    const h = Math.floor(n / 60);
    const m = n % 60;
    if (h > 0 && m > 0) return `${h}h${m}m`;
    if (h > 0) return `${h}h`;
    return `${m}m`;
  }

  function _dateOffsetYMD(offsetDays) {
    const d = new Date();
    d.setDate(d.getDate() + offsetDays);
    const pad = (x) => String(x).padStart(2, "0");
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }

  function _nowHM(offsetMins = 0) {
    const d = new Date(Date.now() + offsetMins * 60000);
    const pad = (x) => String(x).padStart(2, "0");
    return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  function _hhmmToMin(hm) {
    const m = /^(\d{1,2}):(\d{2})$/.exec(String(hm || "").trim());
    if (!m) return null;
    return Number(m[1]) * 60 + Number(m[2]);
  }

  function _calcPreviewDuration(st, et) {
    const s = _hhmmToMin(st);
    const e = _hhmmToMin(et);
    if (s == null || e == null) return { mins: 0, crosses: false };
    if (e > s) return { mins: e - s, crosses: false };
    if (e < s) return { mins: 1440 - s + e, crosses: true };
    return { mins: 0, crosses: false };
  }

  function _friendlyShortDate(ymd) {
    if (!ymd) return "";
    if (ymd === _dateOffsetYMD(0)) return "今天";
    if (ymd === _dateOffsetYMD(-1)) return "昨天";
    return String(ymd).slice(5);
  }

  /**
   * Compact badge rendered inside each task card when actual execution logs exist.
   */
  function renderTaskActualBadge(task) {
    const actualMins = Number(task && task.actual_duration_minutes ? task.actual_duration_minutes : 0);
    const cnt = Number(task && task.execution_logs_count ? task.execution_logs_count : 0);
    if (actualMins <= 0 && cnt <= 0) return "";
    const logs = Array.isArray(task.execution_logs) ? task.execution_logs : [];
    const lines = logs
      .map((l) => {
        const range = l.start_time && l.end_time ? `${l.start_time}–${l.end_time}` : `${l.duration_minutes}m`;
        const src = SOURCE_LABELS[l.source] || "手动";
        return `${l.execution_date} ${range} (${formatDurationShort(l.duration_minutes)} · ${src})${l.note ? " · " + l.note : ""}`;
      })
      .join("\n");
    const planned = Number(task.duration_minutes || 0);
    const delta = planned > 0 ? actualMins - planned : 0;
    const deltaCls = delta > 10 ? "is-over" : delta < -10 ? "is-under" : "";
    const tip = `实际执行 ${formatDurationShort(actualMins)}（共 ${cnt} 段，点击管理或继续补录）${lines ? "\n" + lines : ""}`;
    return `<button type="button" class="task-actual-pill btn-exec-log-task ${deltaCls}" title="${_esc(tip)}">实 ${formatDurationShort(actualMins)}${cnt > 1 ? ` · ${cnt}段` : ""}</button>`;
  }

  /**
   * Mounts a complete interactive Actual Execution Time panel inside `containerEl`.
   * Reusable in both the Edit Task Modal and the focused Quick-Log Modal.
   */
  function mountExecutionLogsPanel(containerEl, task, opts = {}) {
    const host = typeof containerEl === "string" ? document.getElementById(containerEl) : containerEl;
    if (!host || !task || !task.id) return null;

    const onChanged = typeof opts.onChanged === "function" ? opts.onChanged : null;
    const compact = Boolean(opts.compact);
    const uid = `exl_${Math.random().toString(36).slice(2, 8)}`;

    let logs = Array.isArray(task.execution_logs) ? task.execution_logs.slice() : [];
    let plannedMins = Math.max(0, Number(task.duration_minutes || 0));
    let editingLogId = null;
    let lastOverlapMsg = "";

    // Draft inputs state
    let draftDate = task.scheduled_date || _dateOffsetYMD(0);
    let draftStart = task.start_time || _nowHM(-30);
    let draftEnd = task.end_time || _nowHM(0);
    let draftNote = "";

    const syncSummaryToTaskObj = (summary) => {
      if (!summary) return;
      logs = Array.isArray(summary.execution_logs) ? summary.execution_logs.slice() : logs;
      plannedMins = Number(summary.planned_minutes ?? plannedMins);
      task.execution_logs = logs;
      task.execution_logs_count = logs.length;
      task.actual_duration_minutes = Number(summary.actual_duration_minutes || 0);
    };

    const renderPanel = () => {
      const actualMins = logs.reduce((acc, x) => acc + Number(x.duration_minutes || 0), 0);
      const variance = logs.length ? actualMins - plannedMins : 0;
      const pct = plannedMins > 0 ? Math.min(100, Math.round((actualMins / plannedMins) * 100)) : actualMins > 0 ? 100 : 0;
      const varianceLabel = !logs.length
        ? "尚未记录"
        : variance === 0
        ? "与计划一致"
        : variance > 0
        ? `比计划多 +${formatDurationShort(variance)}`
        : `比计划省 -${formatDurationShort(Math.abs(variance))}`;
      const varianceCls = !logs.length ? "" : variance > 10 ? "is-over" : variance < 0 ? "is-under" : "is-exact";

      const prevCalc = _calcPreviewDuration(draftStart, draftEnd);
      const previewDurTxt =
        prevCalc.mins > 0
          ? `${prevCalc.crosses ? "跨午夜 · " : ""}${formatDurationShort(prevCalc.mins)}`
          : "请选择有效起止时间";

      const segListHtml = logs.length
        ? logs
            .map((l) => {
              const isEdit = editingLogId === l.id;
              const srcLabel = SOURCE_LABELS[l.source] || "手动";
              if (isEdit) {
                return `
                  <div class="exec-seg-item is-editing" data-log-id="${_esc(l.id)}">
                    <div class="exec-edit-grid">
                      <input type="date" class="input exec-inline-date" value="${_esc(l.execution_date)}" aria-label="执行日期" />
                      <input type="time" class="input exec-inline-start" value="${_esc(l.start_time || "")}" aria-label="开始时间" />
                      <input type="time" class="input exec-inline-end" value="${_esc(l.end_time || "")}" aria-label="结束时间" />
                      <input type="text" class="input exec-inline-note" value="${_esc(l.note || "")}" placeholder="备注（可选）" />
                    </div>
                    <div class="exec-edit-actions">
                      <button type="button" class="btn btn-sm exec-btn-cancel-edit">取消</button>
                      <button type="button" class="btn btn-primary btn-sm exec-btn-save-edit">保存修改</button>
                    </div>
                  </div>
                `;
              }
              const timeStr =
                l.start_time && l.end_time
                  ? `${l.start_time} – ${l.end_time}${l.crosses_midnight ? " (+1天)" : ""}`
                  : "纯时长补录";
              return `
                <div class="exec-seg-item" data-log-id="${_esc(l.id)}">
                  <div class="exec-seg-main">
                    <div class="exec-seg-top">
                      <span class="exec-seg-date" title="${_esc(l.execution_date)}">${_esc(_friendlyShortDate(l.execution_date))}</span>
                      <span class="exec-seg-range">${_esc(timeStr)}</span>
                      <span class="badge badge-draft exec-seg-dur">${formatDurationShort(l.duration_minutes)}</span>
                      <span class="badge exec-src-badge is-${_esc(l.source || "manual")}">${_esc(srcLabel)}</span>
                    </div>
                    ${l.note ? `<div class="exec-seg-note">${_esc(l.note)}</div>` : ""}
                  </div>
                  <div class="exec-seg-ops">
                    <button type="button" class="ghost-icon-btn exec-btn-edit" title="编辑此时间段" aria-label="编辑">✎</button>
                    <button type="button" class="ghost-icon-btn exec-btn-del" title="删除此时间段" aria-label="删除">×</button>
                  </div>
                </div>
              `;
            })
            .join("")
        : `<div class="exec-empty">暂未记录实际执行时间，支持添加多个时间段或补录任意过去日期。</div>`;

      const hasPlanRange = Boolean(task.start_time && task.end_time);

      host.innerHTML = `
        <div class="exec-logs-card ${compact ? "is-compact" : ""}">
          <div class="exec-logs-head">
            <div class="exec-logs-title-row">
              <strong>实际执行时间</strong>
              <span class="exec-count-tag">${logs.length} 段</span>
            </div>
            <div class="exec-summary-metrics">
              <span>计划 <strong>${formatDurationShort(plannedMins)}</strong></span>
              <span class="exec-sep">·</span>
              <span>实际 <strong>${formatDurationShort(actualMins)}</strong></span>
              <span class="exec-var-pill ${varianceCls}">${_esc(varianceLabel)}</span>
            </div>
          </div>

          <div class="exec-bar-track" aria-hidden="true">
            <div class="exec-bar-fill ${variance > 10 ? "is-over" : ""}" style="width:${pct}%"></div>
          </div>

          ${
            lastOverlapMsg
              ? `<div class="exec-overlap-warn" role="status">${_esc(lastOverlapMsg)}</div>`
              : ""
          }

          <div class="exec-seg-list">${segListHtml}</div>

          <div class="exec-add-box">
            <div class="exec-preset-row">
              <span class="exec-preset-lbl">快捷填入：</span>
              ${hasPlanRange ? `<button type="button" class="chip-btn exec-preset-btn" data-preset="planned">按计划时段</button>` : ""}
              <button type="button" class="chip-btn exec-preset-btn" data-preset="ago30">刚才 30m</button>
              <button type="button" class="chip-btn exec-preset-btn" data-preset="ago60">刚才 1h</button>
              <button type="button" class="chip-btn exec-preset-btn" data-preset="yesterday">昨天同时段</button>
            </div>

            <div class="exec-add-grid">
              <div class="exec-field">
                <label class="exec-field-lbl">执行日期</label>
                <div id="${uid}-date-slot"></div>
              </div>
              <div class="exec-field">
                <label class="exec-field-lbl">开始时间</label>
                <div id="${uid}-start-slot"></div>
              </div>
              <div class="exec-field">
                <label class="exec-field-lbl">结束时间</label>
                <div id="${uid}-end-slot"></div>
              </div>
            </div>

            <div class="exec-add-foot">
              <input type="text" id="${uid}-note" class="input exec-note-inp" value="${_esc(draftNote)}" placeholder="备注（可选，如：完成前两章 / 中途被打断）" maxlength="300" />
              <div class="exec-add-foot-right">
                <span class="exec-preview-dur" id="${uid}-dur-preview">${_esc(previewDurTxt)}</span>
                <button type="button" class="btn btn-primary btn-sm" id="${uid}-btn-add">+ 添加时间段</button>
              </div>
            </div>
          </div>
        </div>
      `;

      // Mount NotionPickers (auto modal-aware z-index: 2400 inside modal!)
      const pickers = window.ClothoComponents || window.NotionPickers;
      const updateDurPreview = () => {
        const el = document.getElementById(`${uid}-dur-preview`);
        if (!el) return;
        const c = _calcPreviewDuration(draftStart, draftEnd);
        el.textContent = c.mins > 0 ? `${c.crosses ? "跨午夜 · " : ""}${formatDurationShort(c.mins)}` : "请选择有效起止时间";
      };

      if (pickers && typeof pickers.mountDatePicker === "function") {
        pickers.mountDatePicker(`${uid}-date-slot`, {
          id: `${uid}-date`,
          value: draftDate,
          compact: true,
          onChange: (v) => {
            draftDate = v;
          },
        });
        pickers.mountTimePicker(`${uid}-start-slot`, {
          id: `${uid}-start`,
          value: draftStart,
          compact: true,
          quickTimes: ["09:00", "10:00", "14:00", "16:00", "20:00", "21:30"],
          onChange: (v) => {
            draftStart = v;
            updateDurPreview();
          },
        });
        pickers.mountTimePicker(`${uid}-end-slot`, {
          id: `${uid}-end`,
          value: draftEnd,
          compact: true,
          quickTimes: ["10:00", "11:30", "15:00", "17:00", "21:00", "22:30"],
          onChange: (v) => {
            draftEnd = v;
            updateDurPreview();
          },
        });
      }

      const noteEl = document.getElementById(`${uid}-note`);
      if (noteEl) {
        noteEl.oninput = () => {
          draftNote = noteEl.value;
        };
      }

      host.querySelectorAll(".exec-preset-btn").forEach((btn) => {
        btn.onclick = () => {
          const p = btn.dataset.preset;
          if (p === "planned" && hasPlanRange) {
            draftDate = task.scheduled_date || _dateOffsetYMD(0);
            draftStart = task.start_time;
            draftEnd = task.end_time;
          } else if (p === "ago30") {
            draftDate = _dateOffsetYMD(0);
            draftStart = _nowHM(-30);
            draftEnd = _nowHM(0);
          } else if (p === "ago60") {
            draftDate = _dateOffsetYMD(0);
            draftStart = _nowHM(-60);
            draftEnd = _nowHM(0);
          } else if (p === "yesterday") {
            draftDate = _dateOffsetYMD(-1);
            draftStart = task.start_time || "20:00";
            draftEnd = task.end_time || "21:00";
          }
          renderPanel();
        };
      });

      const addBtn = document.getElementById(`${uid}-btn-add`);
      if (addBtn) {
        addBtn.onclick = async () => {
          addBtn.disabled = true;
          addBtn.textContent = "记录中…";
          try {
            const res = await _req(`/api/tasks/${encodeURIComponent(task.id)}/executions`, {
              method: "POST",
              body: JSON.stringify({
                execution_date: draftDate,
                start_time: draftStart,
                end_time: draftEnd,
                source: "manual",
                note: (draftNote || "").trim(),
              }),
            });
            syncSummaryToTaskObj(res.summary);
            lastOverlapMsg =
              Array.isArray(res.overlap_warnings) && res.overlap_warnings.length
                ? `提示：${res.overlap_warnings[0].message}`
                : "";
            draftNote = "";
            // Advance start/end smoothly for convenient multi-segment entry
            draftStart = draftEnd || draftStart;
            if (window.NotionPickers && draftStart) {
              draftEnd = window.NotionPickers.addMinutesHM(draftStart, 30);
            }
            _toast(
              `已记录实际执行时段（累计 ${formatDurationShort(res.summary.actual_duration_minutes)} · ${res.summary.execution_logs_count} 段）`,
              "success"
            );
            renderPanel();
            if (onChanged) onChanged(res.summary);
          } catch (err) {
            _toast((err && err.message) || "记录失败", "error");
            addBtn.disabled = false;
            addBtn.textContent = "+ 添加时间段";
          }
        };
      }

      // Segment edit & delete bindings
      host.querySelectorAll(".exec-seg-item").forEach((itemEl) => {
        const lid = itemEl.dataset.logId;
        if (!lid) return;
        const editBtn = itemEl.querySelector(".exec-btn-edit");
        if (editBtn) {
          editBtn.onclick = () => {
            editingLogId = lid;
            renderPanel();
          };
        }
        const cancelBtn = itemEl.querySelector(".exec-btn-cancel-edit");
        if (cancelBtn) {
          cancelBtn.onclick = () => {
            editingLogId = null;
            renderPanel();
          };
        }
        const saveEditBtn = itemEl.querySelector(".exec-btn-save-edit");
        if (saveEditBtn) {
          saveEditBtn.onclick = async () => {
            const dVal = itemEl.querySelector(".exec-inline-date")?.value || "";
            const sVal = itemEl.querySelector(".exec-inline-start")?.value || "";
            const eVal = itemEl.querySelector(".exec-inline-end")?.value || "";
            const nVal = itemEl.querySelector(".exec-inline-note")?.value || "";
            saveEditBtn.disabled = true;
            saveEditBtn.textContent = "保存中…";
            try {
              const res = await _req(`/api/tasks/${encodeURIComponent(task.id)}/executions/${encodeURIComponent(lid)}`, {
                method: "PATCH",
                body: JSON.stringify({
                  execution_date: dVal,
                  start_time: sVal,
                  end_time: eVal,
                  note: nVal.trim(),
                }),
              });
              syncSummaryToTaskObj(res.summary);
              lastOverlapMsg =
                Array.isArray(res.overlap_warnings) && res.overlap_warnings.length
                  ? `提示：${res.overlap_warnings[0].message}`
                  : "";
              editingLogId = null;
              _toast("已更新该执行时段", "success");
              renderPanel();
              if (onChanged) onChanged(res.summary);
            } catch (err) {
              _toast((err && err.message) || "更新失败", "error");
              saveEditBtn.disabled = false;
              saveEditBtn.textContent = "保存修改";
            }
          };
        }
        const delBtn = itemEl.querySelector(".exec-btn-del");
        if (delBtn) {
          delBtn.onclick = async () => {
            delBtn.disabled = true;
            try {
              const res = await _req(`/api/tasks/${encodeURIComponent(task.id)}/executions/${encodeURIComponent(lid)}`, {
                method: "DELETE",
              });
              syncSummaryToTaskObj(res.summary);
              lastOverlapMsg = "";
              _toast("已删除该执行时段", "info");
              renderPanel();
              if (onChanged) onChanged(res.summary);
            } catch (err) {
              _toast((err && err.message) || "删除失败", "error");
              delBtn.disabled = false;
            }
          };
        }
      });
    };

    renderPanel();

    // Hydrate latest logs from server cleanly in background
    _req(`/api/tasks/${encodeURIComponent(task.id)}/executions`)
      .then((summary) => {
        if (summary && document.body.contains(host)) {
          syncSummaryToTaskObj(summary);
          renderPanel();
        }
      })
      .catch(() => null);

    return { refresh: renderPanel };
  }

  /**
   * Opens a lightweight focused modal for recording/managing a task's actual execution segments.
   */
  function openExecutionLogModal(task, opts = {}) {
    if (!task || !task.id || !window.ClothoUI) return;
    const { openModal, closeModal, CLOSE_ICON_BTN } = window.ClothoUI;
    const planLabel = task.start_time
      ? `${task.scheduled_date || ""} ${task.start_time}${task.end_time ? "–" + task.end_time : ""}`
      : `${task.scheduled_date || ""} · 计划 ${formatDurationShort(task.duration_minutes || 0)}`;

    openModal(
      `
      <div class="card-header">
        <div style="min-width:0">
          <h2 class="card-title" style="margin:0">记录实际执行时间</h2>
          <div class="page-sub" style="margin:3px 0 0;font-size:12.5px">
            ${_esc(task.title || "")} · <span style="opacity:0.8">原计划 ${_esc(planLabel)}</span>
          </div>
        </div>
        ${CLOSE_ICON_BTN}
      </div>
      <div id="quick-exec-log-slot"></div>
      <div class="form-row" style="justify-content:flex-end;margin-top:14px">
        <button type="button" class="btn btn-sm" id="btn-quick-exec-close">完成</button>
      </div>
      `,
      { wide: false }
    );

    const closeBtn = document.getElementById("btn-quick-exec-close");
    if (closeBtn) closeBtn.onclick = () => closeModal();

    mountExecutionLogsPanel("quick-exec-log-slot", task, {
      onChanged: opts.onChanged,
      compact: false,
    });
  }

  /**
   * Renders the Timeline "Actual Execution Track" comparison panel for a specific date.
   */
  function renderActualExecutionTrackHtml(dateStr, executions = []) {
    const items = Array.isArray(executions) ? executions : [];
    const totalMins = items.reduce((acc, x) => acc + Number(x.duration_minutes || 0), 0);
    if (!items.length) {
      return `
        <div class="tl-actual-track-card is-empty">
          <div class="tl-actual-head">
            <strong>实际执行轨 · ${_esc(dateStr)}</strong>
            <span class="badge badge-draft">0 段 · 0m</span>
          </div>
          <p class="page-sub" style="margin:6px 0 0;font-size:12.5px">该日期暂无实际执行记录。点击任意日程卡片上的时钟图标，即可快速补录一段或多段真实推进时间。</p>
        </div>
      `;
    }

    const rowsHtml = items
      .map((lg) => {
        const range =
          lg.start_time && lg.end_time
            ? `${lg.start_time}–${lg.end_time}${lg.crosses_midnight ? " (+1天)" : ""}`
            : "纯时长";
        const src = SOURCE_LABELS[lg.source] || "手动";
        const crossDayNote =
          lg.task_scheduled_date && lg.task_scheduled_date !== lg.execution_date
            ? `<span class="badge badge-draft" title="原计划安排在 ${lg.task_scheduled_date}">原排 ${_esc(lg.task_scheduled_date.slice(5))}</span>`
            : "";
        return `
          <div class="tl-actual-row" data-actual-task-id="${_esc(lg.task_id)}">
            <div class="tl-actual-time">${_esc(range)}</div>
            <div class="tl-actual-bar-dot" aria-hidden="true"></div>
            <div class="tl-actual-body">
              <div class="tl-actual-title-line">
                <span class="tl-actual-title">${_esc(lg.task_title || "关联日程")}</span>
                <span class="badge badge-done">${formatDurationShort(lg.duration_minutes)}</span>
                <span class="badge exec-src-badge is-${_esc(lg.source || "manual")}">${_esc(src)}</span>
                ${crossDayNote}
              </div>
              ${lg.note ? `<div class="tl-actual-note">${_esc(lg.note)}</div>` : ""}
            </div>
          </div>
        `;
      })
      .join("");

    return `
      <div class="tl-actual-track-card">
        <div class="tl-actual-head">
          <div>
            <strong>实际执行轨 · ${_esc(dateStr)}</strong>
            <span class="page-sub" style="margin-left:8px;font-size:12px">按每段实际发生日期归属展示</span>
          </div>
          <span class="badge badge-done">共 ${items.length} 段 · 实投 ${formatDurationShort(totalMins)}</span>
        </div>
        <div class="tl-actual-list">${rowsHtml}</div>
      </div>
    `;
  }

  return {
    formatDurationShort,
    renderTaskActualBadge,
    mountExecutionLogsPanel,
    openExecutionLogModal,
    renderActualExecutionTrackHtml,
  };
})();
