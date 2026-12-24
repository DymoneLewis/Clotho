/* ============================================================================
   Clotho — Life State Management UI Module (V1.0)
   Human-centered, non-KPI life state tracking, natural-language extraction,
   inline user correction, non-destructive schedule adjustment drafts, and
   daily task + state joint review.
   ============================================================================ */

window.ClothoLifeStateUI = (() => {
  const NUMERIC_DIMS = [
    { key: "energy", label: "精力", low: "很低", high: "充足", reverse: false },
    { key: "focus", label: "专注", low: "难集中", high: "很投入", reverse: false },
    { key: "recovery", label: "恢复", low: "未恢复", high: "很放松", reverse: false },
    { key: "stress", label: "压力", low: "很轻松", high: "很紧绷", reverse: true },
    { key: "fulfillment", label: "满足感", low: "较低", high: "很充实", reverse: false },
  ];

  const PRESET_MOODS = ["平静", "愉快", "有期待", "疲惫", "烦躁", "低落", "焦虑", "复杂", "说不清"];

  const SOURCE_LABELS = {
    active: "主动记录",
    behavior: "行为观察",
    review: "日终回顾",
  };

  const SLOT_LABELS = {
    morning: "早晨",
    midday: "午间",
    afternoon: "下午",
    evening: "晚间",
    any: "当日",
  };

  const ACTION_META = {
    keep: { label: "保留", cls: "badge-done" },
    trim: { label: "轻缩时长", cls: "badge-in_progress" },
    split: { label: "拆小起步", cls: "badge-in_progress" },
    defer: { label: "温和顺延", cls: "badge-deferred" },
    rest: { label: "主动休息", cls: "badge-approved" },
  };

  const DECISION_LABELS = {
    pending: "待确认",
    accepted: "已采纳",
    partial: "部分采纳",
    rejected: "保持原计划",
  };

  const STRATEGIES = [
    { mode: "normal", label: "正常模式" },
    { mode: "light", label: "轻量模式" },
    { mode: "recovery", label: "恢复模式" },
    { mode: "explore", label: "探索模式" },
  ];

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

  function _fmtTime(iso) {
    if (!iso) return "";
    const s = String(iso);
    return s.length >= 16 ? s.slice(11, 16) : s;
  }

  function _renderDimensionPills(log, opts = {}) {
    const prov = (log && log.field_provenance) || {};
    const editable = Boolean(opts.editable);
    const pills = [];

    NUMERIC_DIMS.forEach((d) => {
      const val = log ? log[d.key] : null;
      if (val == null) return;
      const p = prov[d.key] || "explicit";
      const isInferred = p === "inferred";
      const toneCls = d.reverse
        ? val >= 4
          ? "is-strain"
          : val <= 2
          ? "is-calm"
          : ""
        : val <= 2
        ? "is-strain"
        : val >= 4
        ? "is-calm"
        : "";
      const provTag = isInferred ? `<span class="ls-prov-tag">推测</span>` : "";
      if (editable) {
        pills.push(
          `<button type="button" class="ls-dim-pill ${toneCls} ${isInferred ? "is-inferred" : ""} is-clickable" data-ls-cycle-dim="${d.key}" data-ls-log-id="${_esc(log.id)}" title="点击微调分值或置空">${_esc(d.label)} ${val}/5${provTag}</button>`
        );
      } else {
        pills.push(
          `<span class="ls-dim-pill ${toneCls} ${isInferred ? "is-inferred" : ""}">${_esc(d.label)} ${val}/5${provTag}</span>`
        );
      }
    });

    const moods = (log && Array.isArray(log.mood_tags) ? log.mood_tags : []) || [];
    moods.forEach((m) => {
      pills.push(`<span class="ls-dim-pill is-mood">${_esc(m)}</span>`);
    });

    const wishes = (log && Array.isArray(log.wishes) ? log.wishes : []) || [];
    wishes.forEach((w) => {
      pills.push(`<span class="ls-dim-pill is-wish">意愿 · ${_esc(w)}</span>`);
    });

    const constraints = (log && Array.isArray(log.constraints) ? log.constraints : []) || [];
    constraints.forEach((c) => {
      pills.push(`<span class="ls-dim-pill is-constraint">限制 · ${_esc(c)}</span>`);
    });

    if (!pills.length) {
      return `<span class="ls-dim-pill is-muted">仅保留文字描述（维度未填）</span>`;
    }
    return pills.join("");
  }

  /**
   * Single-line, calm, non-KPI lightweight state strip for Today view.
   */
  function renderTodayStateStripHtml(overview) {
    if (!overview) return "";
    const hasState = Boolean(overview.has_today_state && overview.latest_today);
    const strat = overview.strategy || {};
    const needsReeval = Boolean(strat.needs_reevaluation);

    if (!hasState) {
      return `
        <div class="ls-today-strip is-empty" id="today-life-state-strip">
          <div class="ls-today-strip-main">
            <span class="ls-strip-dot" aria-hidden="true"></span>
            <span class="ls-strip-text">今日尚未记录生活状态（完全可选）</span>
          </div>
          <div class="ls-today-strip-actions">
            <button type="button" class="btn btn-sm" id="btn-today-ls-record">说一句此刻状态</button>
            <button type="button" class="btn btn-ghost btn-sm" id="btn-today-ls-open">状态页 →</button>
          </div>
        </div>
      `;
    }

    const latest = overview.latest_today;
    const tStr = _fmtTime(latest.recorded_at);
    const srcLbl = SOURCE_LABELS[latest.source] || "主动记录";
    const summary = overview.latest_summary || "已记录此刻状态";

    return `
      <div class="ls-today-strip ${needsReeval ? "needs-reeval" : ""}" id="today-life-state-strip">
        <div class="ls-today-strip-main">
          <span class="ls-strip-dot is-active" aria-hidden="true"></span>
          <span class="ls-strip-time">${_esc(tStr)} ${_esc(srcLbl)}</span>
          <span class="ls-strip-summary" title="${_esc(latest.raw_text || summary)}">${_esc(summary)}</span>
          ${
            strat.label
              ? `<span class="ls-strategy-badge is-${_esc(strat.mode || "normal")}">${_esc(strat.label)}</span>`
              : ""
          }
        </div>
        <div class="ls-today-strip-actions">
          ${
            needsReeval
              ? `<button type="button" class="btn btn-primary btn-sm" id="btn-today-ls-eval" title="${_esc(strat.reevaluation_reason || "")}">评估今日排期</button>`
              : `<button type="button" class="btn btn-ghost btn-sm" id="btn-today-ls-eval">重评排期</button>`
          }
          <button type="button" class="btn btn-sm" id="btn-today-ls-record">更新状态</button>
          <button type="button" class="btn btn-ghost btn-sm" id="btn-today-ls-open">详情 →</button>
        </div>
      </div>
    `;
  }

  function bindTodayStateStrip(targetDate, opts = {}) {
    const onChanged = typeof opts.onChanged === "function" ? opts.onChanged : null;
    const onNavigate = typeof opts.onNavigate === "function" ? opts.onNavigate : null;
    const recBtn = document.getElementById("btn-today-ls-record");
    if (recBtn) {
      recBtn.onclick = () =>
        openQuickStateModal({
          targetDate,
          onSaved: () => {
            if (onChanged) onChanged();
          },
          onEvaluateRequested: () => {
            openStateProposalModal(targetDate, { onApplied: onChanged });
          },
        });
    }
    const evalBtn = document.getElementById("btn-today-ls-eval");
    if (evalBtn) {
      evalBtn.onclick = () => openStateProposalModal(targetDate, { onApplied: onChanged });
    }
    const openBtn = document.getElementById("btn-today-ls-open");
    if (openBtn) {
      openBtn.onclick = () => {
        if (onNavigate) onNavigate("life_state");
      };
    }
  }

  /**
   * Lightweight Quick-Record Modal: natural language first, NO voice button,
   * collapsible optional 1-5 discrete dots (click again to clear to NULL) + mood tags.
   */
  function openQuickStateModal(opts = {}) {
    if (!window.ClothoUI) return;
    const { openModal, closeModal, CLOSE_ICON_BTN } = window.ClothoUI;
    const targetDate = opts.targetDate || "";
    const existingLog = opts.editLog || null;
    const isEdit = Boolean(existingLog && existingLog.id);

    const scores = {
      energy: existingLog ? existingLog.energy : null,
      focus: existingLog ? existingLog.focus : null,
      recovery: existingLog ? existingLog.recovery : null,
      stress: existingLog ? existingLog.stress : null,
      fulfillment: existingLog ? existingLog.fulfillment : null,
    };
    const selectedMoods = new Set(existingLog && Array.isArray(existingLog.mood_tags) ? existingLog.mood_tags : []);
    let expandedManual = isEdit;

    openModal(
      `
      <div class="card-header">
        <div>
          <h2 class="card-title" style="margin:0">${isEdit ? "修改生活状态记录" : "记录此刻生活状态"}</h2>
          <p class="page-sub" style="margin:3px 0 0;font-size:12.5px">自然语言说一句即可，未提及的维度将保持未知，不做评分评判。</p>
        </div>
        ${CLOSE_ICON_BTN}
      </div>
      <div class="ls-modal-body">
        <div class="form-group">
          <label class="field-label" for="ls-quick-text">此刻感觉怎么样？</label>
          <textarea id="ls-quick-text" class="textarea" rows="3" placeholder="例如：今天睡得不太好，精神有点疲惫，但是很想画画；晚上不想熬夜。">${_esc(
            existingLog ? existingLog.raw_text || "" : ""
          )}</textarea>
        </div>

        <div class="ls-manual-toggle-row">
          <button type="button" class="btn btn-ghost btn-sm" id="btn-ls-toggle-manual">
            ${expandedManual ? "收起手动维度点选 ▲" : "展开手动点选维度（可选） ▼"}
          </button>
          <span class="page-sub" style="font-size:11.5px">再次点击已选数字可清空回「未知」</span>
        </div>

        <div id="ls-manual-panel" class="ls-manual-panel ${expandedManual ? "" : "hidden"}">
          <div id="ls-dims-grid" class="ls-dims-grid"></div>
          <div class="form-group" style="margin-top:10px">
            <label class="field-label">情绪词（可选，不打分）</label>
            <div id="ls-moods-row" class="ls-moods-row"></div>
          </div>
        </div>

        <div class="form-row ls-modal-foot">
          <button type="button" class="btn btn-ghost btn-sm" id="btn-ls-cancel">取消</button>
          <div class="form-row" style="gap:8px;margin-left:auto">
            ${
              isEdit
                ? ""
                : `<button type="button" class="btn btn-sm" id="btn-ls-save-eval">保存并评估今日排期</button>`
            }
            <button type="button" class="btn btn-primary btn-sm" id="btn-ls-save-only">${isEdit ? "保存修改" : "仅保存状态"}</button>
          </div>
        </div>
      </div>
      `,
      { wide: false }
    );

    const renderManualControls = () => {
      const dimsEl = document.getElementById("ls-dims-grid");
      if (dimsEl) {
        dimsEl.innerHTML = NUMERIC_DIMS.map((d) => {
          const cur = scores[d.key];
          const dots = [1, 2, 3, 4, 5]
            .map(
              (n) =>
                `<button type="button" class="ls-dot-btn ${cur === n ? "is-active" : ""}" data-dim="${d.key}" data-val="${n}">${n}</button>`
            )
            .join("");
          return `
            <div class="ls-dim-row">
              <div class="ls-dim-row-lbl">
                <strong>${_esc(d.label)}</strong>
                <small>${_esc(d.low)} → ${_esc(d.high)}${d.reverse ? "（越高越紧绷）" : ""}</small>
              </div>
              <div class="ls-dot-group">
                ${dots}
                <span class="ls-dot-cur">${cur == null ? "未知" : `${cur}/5`}</span>
              </div>
            </div>
          `;
        }).join("");

        dimsEl.querySelectorAll(".ls-dot-btn").forEach((btn) => {
          btn.onclick = () => {
            const dim = btn.dataset.dim;
            const val = Number(btn.dataset.val);
            scores[dim] = scores[dim] === val ? null : val;
            renderManualControls();
          };
        });
      }

      const moodsEl = document.getElementById("ls-moods-row");
      if (moodsEl) {
        moodsEl.innerHTML = PRESET_MOODS.map(
          (m) =>
            `<button type="button" class="chip-btn ${selectedMoods.has(m) ? "active" : ""}" data-mood="${_esc(m)}">${_esc(m)}</button>`
        ).join("");
        moodsEl.querySelectorAll("[data-mood]").forEach((btn) => {
          btn.onclick = () => {
            const m = btn.dataset.mood;
            if (selectedMoods.has(m)) selectedMoods.delete(m);
            else selectedMoods.add(m);
            renderManualControls();
          };
        });
      }
    };

    renderManualControls();

    const toggleBtn = document.getElementById("btn-ls-toggle-manual");
    const panelEl = document.getElementById("ls-manual-panel");
    if (toggleBtn && panelEl) {
      toggleBtn.onclick = () => {
        expandedManual = !expandedManual;
        panelEl.classList.toggle("hidden", !expandedManual);
        toggleBtn.textContent = expandedManual ? "收起手动维度点选 ▲" : "展开手动点选维度（可选） ▼";
      };
    }

    const cancelBtn = document.getElementById("btn-ls-cancel");
    if (cancelBtn) cancelBtn.onclick = () => closeModal();

    const submit = async (openEvalAfter) => {
      const txtEl = document.getElementById("ls-quick-text");
      const rawText = (txtEl ? txtEl.value : "").trim();
      const saveOnlyBtn = document.getElementById("btn-ls-save-only");
      const saveEvalBtn = document.getElementById("btn-ls-save-eval");
      if (saveOnlyBtn) saveOnlyBtn.disabled = true;
      if (saveEvalBtn) saveEvalBtn.disabled = true;

      try {
        if (isEdit) {
          const payload = {
            raw_text: rawText,
            energy: scores.energy,
            focus: scores.focus,
            recovery: scores.recovery,
            stress: scores.stress,
            fulfillment: scores.fulfillment,
            mood_tags: Array.from(selectedMoods),
          };
          const res = await _req(`/api/life-state/logs/${encodeURIComponent(existingLog.id)}`, {
            method: "PATCH",
            body: JSON.stringify(payload),
          });
          _toast("已更新状态记录", "success");
          closeModal();
          if (typeof opts.onSaved === "function") opts.onSaved(res);
          return;
        }

        const payload = {
          record_date: targetDate || undefined,
          raw_text: rawText,
          auto_extract: Boolean(rawText),
          use_llm: true,
        };
        NUMERIC_DIMS.forEach((d) => {
          if (scores[d.key] != null) payload[d.key] = scores[d.key];
        });
        if (selectedMoods.size > 0) payload.mood_tags = Array.from(selectedMoods);

        const res = await _req("/api/life-state/logs", {
          method: "POST",
          body: JSON.stringify(payload),
        });
        _toast("已记录此刻状态", "success");
        closeModal();
        if (typeof opts.onSaved === "function") opts.onSaved(res);
        if (openEvalAfter && typeof opts.onEvaluateRequested === "function") {
          opts.onEvaluateRequested(res);
        }
      } catch (err) {
        _toast((err && err.message) || "保存状态失败", "error");
        if (saveOnlyBtn) saveOnlyBtn.disabled = false;
        if (saveEvalBtn) saveEvalBtn.disabled = false;
      }
    };

    const saveOnlyBtn = document.getElementById("btn-ls-save-only");
    if (saveOnlyBtn) saveOnlyBtn.onclick = () => submit(false);
    const saveEvalBtn = document.getElementById("btn-ls-save-eval");
    if (saveEvalBtn) saveEvalBtn.onclick = () => submit(true);

    setTimeout(() => {
      const ta = document.getElementById("ls-quick-text");
      if (ta) ta.focus();
    }, 60);
  }

  /**
   * Non-destructive State-Driven Schedule Adjustment Proposal Modal.
   * Always requires explicit user confirmation before writing changes & creating a schedule version.
   */
  async function openStateProposalModal(targetDate, opts = {}) {
    if (!window.ClothoUI) return;
    const { openModal, closeModal, CLOSE_ICON_BTN } = window.ClothoUI;
    const onApplied = typeof opts.onApplied === "function" ? opts.onApplied : null;
    let currentOverride = opts.strategyOverride || null;

    const loadAndRender = async (overrideMode) => {
      openModal(
        `
        <div class="card-header">
          <h2 class="card-title" style="margin:0">状态驱动排期调整草案</h2>
          ${CLOSE_ICON_BTN}
        </div>
        <div class="empty-state" style="padding:28px 14px">正在结合你的当前状态与今日排期生成草案…</div>
        `,
        { wide: true }
      );

      let data;
      try {
        data = await _req("/api/life-state/evaluate-schedule", {
          method: "POST",
          body: JSON.stringify({
            target_date: targetDate || undefined,
            strategy_override: overrideMode || undefined,
            scene: opts.scene || "reschedule",
          }),
        });
      } catch (err) {
        _toast((err && err.message) || "生成排期草案失败", "error");
        closeModal();
        return;
      }

      const audit = data.audit || {};
      const strat = data.strategy || {};
      const proposals = Array.isArray(data.proposals) ? data.proposals : [];
      const facts = Array.isArray(audit.facts_used) ? audit.facts_used : [];
      const infers = Array.isArray(audit.inferences_used) ? audit.inferences_used : [];

      const stratChips = STRATEGIES.map(
        (s) =>
          `<button type="button" class="chip-btn ls-strat-switch ${strat.mode === s.mode ? "active" : ""}" data-strat-mode="${s.mode}">${_esc(s.label)}</button>`
      ).join("");

      const rowsHtml = proposals.length
        ? proposals
            .map((p) => {
              const am = ACTION_META[p.action] || ACTION_META.keep;
              const origSlot = p.orig_start_time ? `${p.orig_start_time}–${p.orig_end_time} (${p.orig_duration_minutes}m)` : "新增安排";
              const newSlot =
                p.action === "defer"
                  ? "温和顺延（移出今日剩余负荷）"
                  : p.new_start_time
                  ? `${p.new_start_time}–${p.new_end_time} (${p.new_duration_minutes}m)`
                  : `${p.new_duration_minutes}m`;
              return `
                <label class="ls-prop-row" data-prop-id="${_esc(p.proposal_item_id)}">
                  <input type="checkbox" class="ls-prop-chk" value="${_esc(p.proposal_item_id)}" checked />
                  <div class="ls-prop-main">
                    <div class="ls-prop-head">
                      <span class="badge ${am.cls}">${_esc(am.label)}</span>
                      <strong class="ls-prop-title">${_esc(p.title)}</strong>
                      <span class="badge badge-${_esc(p.priority || "P1")}">${_esc(p.priority || "P1")}</span>
                      ${p.is_locked ? `<span class="badge badge-draft">已锁定</span>` : ""}
                    </div>
                    <div class="ls-prop-slots">
                      <span class="ls-slot-orig">${_esc(origSlot)}</span>
                      <span class="ls-slot-arrow">→</span>
                      <span class="ls-slot-new">${_esc(newSlot)}</span>
                    </div>
                    <div class="ls-prop-reason">${_esc(p.reason || "")}</div>
                  </div>
                </label>
              `;
            })
            .join("")
        : `<div class="exec-empty">今日暂无待推进任务，无需调整排期。</div>`;

      openModal(
        `
        <div class="card-header">
          <div>
            <div class="ls-prop-kicker">先预览、确认后才写入正式日程（自动留存历史版本）</div>
            <h2 class="card-title" style="margin:2px 0 0">状态驱动排期草案 · ${_esc(audit.target_date || targetDate || "")}</h2>
          </div>
          ${CLOSE_ICON_BTN}
        </div>

        <div class="ls-prop-body">
          <div class="ls-strat-banner is-${_esc(strat.mode || "normal")}">
            <div class="ls-strat-banner-top">
              <div class="ls-strat-name">
                <span class="ls-strategy-badge is-${_esc(strat.mode || "normal")}">${_esc(strat.label || "正常模式")}</span>
                <span class="ls-strat-note">${_esc(strat.rationale || "")}</span>
              </div>
              <div class="ls-strat-switcher" title="切换预览不同临时策略">
                ${stratChips}
              </div>
            </div>
            <div class="ls-evidence-grid">
              <div class="ls-ev-col">
                <div class="ls-ev-lbl">参考的自述与客观事实</div>
                ${
                  facts.length
                    ? `<ul class="ls-ev-list">${facts.map((f) => `<li>${_esc(f)}</li>`).join("")}</ul>`
                    : `<div class="page-sub" style="font-size:12px">当日暂无明确自述，按常规保守策略评估。</div>`
                }
              </div>
              <div class="ls-ev-col">
                <div class="ls-ev-lbl">其中属于系统推测（仅供参考）</div>
                ${
                  infers.length
                    ? `<ul class="ls-ev-list is-infer">${infers.map((f) => `<li>${_esc(f)}</li>`).join("")}</ul>`
                    : `<div class="page-sub" style="font-size:12px">本次评估未依赖额外推测。</div>`
                }
              </div>
            </div>
          </div>

          <div class="ls-prop-list">${rowsHtml}</div>

          <div class="form-row ls-modal-foot">
            <button type="button" class="btn btn-ghost btn-sm" id="btn-ls-prop-reject">保持原计划</button>
            <div class="form-row" style="gap:8px;margin-left:auto">
              <button type="button" class="btn btn-primary btn-sm" id="btn-ls-prop-apply" ${proposals.length ? "" : "disabled"}>确认应用已选调整</button>
            </div>
          </div>
        </div>
        `,
        { wide: true }
      );

      document.querySelectorAll(".ls-strat-switch").forEach((btn) => {
        btn.onclick = () => {
          currentOverride = btn.dataset.stratMode;
          loadAndRender(currentOverride);
        };
      });

      const rejectBtn = document.getElementById("btn-ls-prop-reject");
      if (rejectBtn) {
        rejectBtn.onclick = async () => {
          rejectBtn.disabled = true;
          try {
            await _req(`/api/life-state/audits/${encodeURIComponent(audit.id)}/decision`, {
              method: "POST",
              body: JSON.stringify({ decision: "rejected" }),
            });
            _toast("已保留原计划不变", "info");
          } catch (_) {
            // Silent
          }
          closeModal();
          if (onApplied) onApplied();
        };
      }

      const applyBtn = document.getElementById("btn-ls-prop-apply");
      if (applyBtn) {
        applyBtn.onclick = async () => {
          const checkedIds = Array.from(document.querySelectorAll(".ls-prop-chk:checked")).map((c) => c.value);
          if (!checkedIds.length) {
            _toast("请至少勾选一项，或点击「保持原计划」", "warning");
            return;
          }
          applyBtn.disabled = true;
          applyBtn.textContent = "应用中…";
          try {
            const res = await _req(`/api/life-state/audits/${encodeURIComponent(audit.id)}/decision`, {
              method: "POST",
              body: JSON.stringify({
                decision: checkedIds.length === proposals.length ? "accepted" : "partial",
                selected_item_ids: checkedIds,
              }),
            });
            _toast(`已确认应用 ${res.applied_count || checkedIds.length} 项调整，并生成新版本快照`, "success");
            closeModal();
            if (onApplied) onApplied(res);
          } catch (err) {
            _toast((err && err.message) || "应用调整失败", "error");
            applyBtn.disabled = false;
            applyBtn.textContent = "确认应用已选调整";
          }
        };
      }
    };

    await loadAndRender(currentOverride);
  }

  /**
   * Daily Task & Life State Joint Review Modal (V1.0).
   */
  function openDailyJointReviewModal(targetDate, opts = {}) {
    if (!window.ClothoUI) return;
    const { openModal, closeModal, CLOSE_ICON_BTN } = window.ClothoUI;
    const onGenerated = typeof opts.onGenerated === "function" ? opts.onGenerated : null;

    openModal(
      `
      <div class="card-header">
        <div>
          <h2 class="card-title" style="margin:0">日终任务与状态联合复盘</h2>
          <p class="page-sub" style="margin:3px 0 0;font-size:12.5px">把今日客观执行事实与真实感受放在一起回顾，不打综合分，也不因单日波动修改长期目标。</p>
        </div>
        ${CLOSE_ICON_BTN}
      </div>
      <div class="ls-modal-body">
        <div class="form-group">
          <label class="field-label" for="ls-daily-rev-text">今天整体感受如何？（完全可选，一段话即可）</label>
          <textarea id="ls-daily-rev-text" class="textarea" rows="4" placeholder="例如：上午专注不错，下午有点累但画了一会儿速写挺开心；明天想把高耗脑任务排少一点。"></textarea>
        </div>
        <div class="form-row ls-modal-foot">
          <button type="button" class="btn btn-ghost btn-sm" id="btn-ls-rev-cancel">取消</button>
          <button type="button" class="btn btn-primary btn-sm" id="btn-ls-rev-go" style="margin-left:auto">生成今日联合复盘</button>
        </div>
      </div>
      `,
      { wide: false }
    );

    const cancelBtn = document.getElementById("btn-ls-rev-cancel");
    if (cancelBtn) cancelBtn.onclick = () => closeModal();

    const goBtn = document.getElementById("btn-ls-rev-go");
    if (goBtn) {
      goBtn.onclick = async () => {
        const reflectionText = (document.getElementById("ls-daily-rev-text")?.value || "").trim();
        goBtn.disabled = true;
        goBtn.textContent = "生成中…";
        try {
          const res = await _req("/api/reviews/generate", {
            method: "POST",
            body: JSON.stringify({
              level: "day",
              period_key: targetDate || undefined,
              reflection_text: reflectionText,
            }),
          });
          _toast("已生成今日任务与状态联合复盘", "success");
          closeModal();
          if (onGenerated) onGenerated(res.review);
        } catch (err) {
          _toast((err && err.message) || "生成日终复盘失败", "error");
          goBtn.disabled = false;
          goBtn.textContent = "生成今日联合复盘";
        }
      };
    }
  }

  /**
   * Dedicated "生活状态" View (Day timeline + 7-day gap-preserving series & behavior juxtaposition + decision audits).
   */
  async function renderLifeStateView(containerEl, opts = {}) {
    if (!containerEl) return;
    const onNavigate = typeof opts.onNavigate === "function" ? opts.onNavigate : null;
    let selectedDate = opts.date || "";

    const renderPage = async () => {
      containerEl.innerHTML = `<div class="empty-state" style="padding:48px 16px">正在加载生活状态记录…</div>`;
      let ov;
      try {
        const qs = selectedDate ? `?date=${encodeURIComponent(selectedDate)}&days=7` : `?days=7`;
        ov = await _req(`/api/life-state/overview${qs}`);
      } catch (err) {
        containerEl.innerHTML = `<div class="card"><p class="form-error">加载生活状态失败：${_esc((err && err.message) || "")}</p></div>`;
        return;
      }

      const tDate = ov.target_date;
      selectedDate = tDate;
      const todayLogs = Array.isArray(ov.today_logs) ? ov.today_logs : [];
      const series = Array.isArray(ov.daily_series) ? ov.daily_series : [];
      const strat = ov.strategy || {};
      const bf = ov.behavior_facts || {};
      const audits = Array.isArray(ov.recent_audits) ? ov.recent_audits : [];
      const narrative = Array.isArray(ov.narrative_points) ? ov.narrative_points : [];

      const timelineHtml = todayLogs.length
        ? todayLogs
            .map((lg) => {
              const slotLbl = SLOT_LABELS[lg.period_slot] || "当日";
              const srcLbl = SOURCE_LABELS[lg.source] || "主动记录";
              return `
                <div class="ls-log-card" data-log-id="${_esc(lg.id)}">
                  <div class="ls-log-head">
                    <div class="ls-log-meta">
                      <span class="ls-log-time">${_esc(_fmtTime(lg.recorded_at))}</span>
                      <span class="badge badge-draft">${_esc(slotLbl)}</span>
                      <span class="badge ls-src-badge is-${_esc(lg.source || "active")}">${_esc(srcLbl)}</span>
                      ${lg.user_corrected ? `<span class="badge badge-done">已校对</span>` : ""}
                    </div>
                    <div class="ls-log-ops">
                      <button type="button" class="ghost-icon-btn ls-btn-edit" title="编辑或修正提取结果" aria-label="编辑">✎</button>
                      <button type="button" class="ghost-icon-btn ls-btn-del" title="删除此条记录" aria-label="删除">×</button>
                    </div>
                  </div>
                  ${lg.raw_text ? `<div class="ls-log-quote">“${_esc(lg.raw_text)}”</div>` : ""}
                  <div class="ls-pills-wrap">${_renderDimensionPills(lg, { editable: false })}</div>
                </div>
              `;
            })
            .join("")
        : `
          <div class="exec-empty" style="padding:22px 14px">
            ${_esc(tDate)} 暂无状态记录。你可以随时说一句此刻感受，未记录的时段将始终保持「未知」。
          </div>
        `;

      // 7-day gap-preserving discrete table / cards (NEVER fills missing days with 3!)
      const seriesRowsHtml = series
        .slice()
        .reverse()
        .map((d) => {
          const isCur = d.date === tDate;
          const dimCell = (val, isStress = false) => {
            if (val == null) return `<span class="ls-cell-gap">—</span>`;
            const cls = isStress
              ? val >= 4
                ? "is-strain"
                : val <= 2
                ? "is-calm"
                : ""
              : val <= 2
              ? "is-strain"
              : val >= 4
              ? "is-calm"
              : "";
            return `<span class="ls-cell-val ${cls}">${val}</span>`;
          };
          const execTxt = d.actual_minutes > 0 ? `${Math.round(d.actual_minutes)}m` : "—";
          const taskTxt =
            d.tasks_total > 0
              ? `${d.tasks_done}/${d.tasks_total}${d.tasks_deferred ? ` · 延${d.tasks_deferred}` : ""}`
              : "无排期";
          return `
            <tr class="ls-week-row ${isCur ? "is-active" : ""}" data-ls-pick-date="${_esc(d.date)}">
              <td class="ls-td-date">${_esc(d.date.slice(5))}${isCur ? " · 当前" : ""}</td>
              <td>${dimCell(d.energy)}</td>
              <td>${dimCell(d.focus)}</td>
              <td>${dimCell(d.recovery)}</td>
              <td>${dimCell(d.stress, true)}</td>
              <td>${dimCell(d.fulfillment)}</td>
              <td class="ls-td-mood">${d.mood_tags && d.mood_tags.length ? _esc(d.mood_tags.join("·")) : `<span class="ls-cell-gap">未知</span>`}</td>
              <td class="ls-td-fact">${_esc(taskTxt)} · 实投 ${_esc(execTxt)}</td>
            </tr>
          `;
        })
        .join("");

      const auditsHtml = audits.length
        ? audits
            .slice(0, 10)
            .map((a) => {
              const decLbl = DECISION_LABELS[a.user_decision] || a.user_decision;
              const decCls =
                a.user_decision === "accepted" || a.user_decision === "partial"
                  ? "badge-done"
                  : a.user_decision === "rejected"
                  ? "badge-draft"
                  : "badge-in_progress";
              return `
                <div class="ls-audit-item">
                  <div class="ls-audit-head">
                    <div class="ls-audit-left">
                      <span class="ls-strategy-badge is-${_esc(a.strategy_mode)}">${_esc(a.strategy_label)}</span>
                      <span class="ls-audit-date">${_esc(a.target_date)}</span>
                      <span class="badge ${decCls}">${_esc(decLbl)}</span>
                    </div>
                    <span class="page-sub" style="font-size:11.5px">${_esc(_fmtTime(a.created_at))}</span>
                  </div>
                  <div class="ls-audit-summary">${_esc(a.state_summary_text || a.strategy_rationale)}</div>
                </div>
              `;
            })
            .join("")
        : `<div class="exec-empty">暂无状态触发的排期调整记录。</div>`;

      containerEl.innerHTML = `
        <div class="page-header ls-page-head">
          <div>
            <h1 class="page-title">生活状态</h1>
            <p class="page-sub">记录真实状态，让计划适应人。不设健康总分，不评判，缺失保持未知。</p>
          </div>
          <div class="form-row" style="gap:8px;flex-wrap:wrap">
            <div id="ls-page-date-slot"></div>
            <button type="button" class="btn btn-sm" id="btn-ls-daily-review">日终联合复盘</button>
            <button type="button" class="btn btn-sm" id="btn-ls-eval-page">评估今日排期</button>
            <button type="button" class="btn btn-primary btn-sm" id="btn-ls-add-page">+ 记录此刻状态</button>
          </div>
        </div>

        <div class="ls-bento-top bento-stagger">
          <section class="card ls-strategy-card">
            <div class="card-header" style="margin-bottom:8px">
              <div>
                <div class="ls-prop-kicker">当前临时排程策略（非个人标签）</div>
                <h2 class="card-title" style="margin:2px 0 0;display:flex;align-items:center;gap:8px">
                  <span class="ls-strategy-badge is-${_esc(strat.mode || "normal")}">${_esc(strat.label || "正常模式")}</span>
                  <span>${_esc(tDate)}</span>
                </h2>
              </div>
              ${
                strat.needs_reevaluation
                  ? `<button type="button" class="btn btn-primary btn-sm" id="btn-ls-card-eval">查看调整草案</button>`
                  : ""
              }
            </div>
            <p class="ls-card-desc">${_esc(strat.rationale || "")}</p>
            ${
              narrative.length
                ? `<ul class="ls-narrative-list">${narrative.map((n) => `<li>${_esc(n)}</li>`).join("")}</ul>`
                : ""
            }
          </section>

          <section class="card ls-behavior-card">
            <div class="card-header" style="margin-bottom:8px">
              <h2 class="card-title" style="margin:0">客观执行事实（非状态评判）</h2>
              <label class="ls-privacy-toggle" title="关闭后系统不再基于任务延期/中断生成观察提示">
                <input type="checkbox" id="chk-ls-behavior-infer" ${ov.behavior_inference_enabled ? "checked" : ""} />
                <span>行为观察提示</span>
              </label>
            </div>
            ${
              bf.facts && bf.facts.length
                ? `<ul class="ls-ev-list">${bf.facts.map((f) => `<li>${_esc(f)}</li>`).join("")}</ul>`
                : `<p class="page-sub" style="margin:4px 0">当日暂无任务执行事实。</p>`
            }
            ${
              bf.hypotheses && bf.hypotheses.length
                ? `<div class="ls-hypo-box">${bf.hypotheses.map((h) => `<div>${_esc(h)}</div>`).join("")}</div>`
                : ""
            }
          </section>
        </div>

        <section class="card bento-stagger" style="margin-top:16px">
          <div class="card-header" style="margin-bottom:10px">
            <h2 class="card-title" style="margin:0">${_esc(tDate)} 日内状态脉络（${todayLogs.length} 条）</h2>
            <span class="page-sub" style="font-size:12px">支持同一天多次记录，随时修正或删除</span>
          </div>
          <div class="ls-logs-list">${timelineHtml}</div>
        </section>

        <section class="card bento-stagger" style="margin-top:16px">
          <div class="card-header" style="margin-bottom:10px">
            <div>
              <h2 class="card-title" style="margin:0">近 7 天状态节奏 × 执行事实对照</h2>
              <p class="page-sub" style="margin:3px 0 0;font-size:12px">「—」表示未记录（保持未知，不补 3 分）；点击任意日期可查看当日脉络。</p>
            </div>
          </div>
          <div class="ls-week-table-wrap">
            <table class="ls-week-table">
              <thead>
                <tr>
                  <th>日期</th>
                  <th>精力</th>
                  <th>专注</th>
                  <th>恢复</th>
                  <th>压力</th>
                  <th>满足</th>
                  <th>情绪</th>
                  <th>当日客观执行</th>
                </tr>
              </thead>
              <tbody>${seriesRowsHtml}</tbody>
            </table>
          </div>
        </section>

        <section class="card bento-stagger" style="margin-top:16px">
          <div class="card-header" style="margin-bottom:10px">
            <h2 class="card-title" style="margin:0">状态决策留痕（可追溯）</h2>
            <span class="page-sub" style="font-size:12px">记录每次状态调整建议与你的最终决定</span>
          </div>
          <div class="ls-audits-list">${auditsHtml}</div>
        </section>
      `;

      // Date picker
      const pickers = window.ClothoComponents || window.NotionPickers;
      if (pickers && typeof pickers.mountDatePicker === "function") {
        pickers.mountDatePicker("ls-page-date-slot", {
          id: "ls-page-date",
          value: tDate,
          compact: true,
          onChange: (v) => {
            selectedDate = v;
            renderPage();
          },
        });
      }

      const addBtn = document.getElementById("btn-ls-add-page");
      if (addBtn) {
        addBtn.onclick = () =>
          openQuickStateModal({
            targetDate: tDate,
            onSaved: () => renderPage(),
            onEvaluateRequested: () => openStateProposalModal(tDate, { onApplied: () => renderPage() }),
          });
      }
      const evalPageBtn = document.getElementById("btn-ls-eval-page");
      if (evalPageBtn) evalPageBtn.onclick = () => openStateProposalModal(tDate, { onApplied: () => renderPage() });
      const cardEvalBtn = document.getElementById("btn-ls-card-eval");
      if (cardEvalBtn) cardEvalBtn.onclick = () => openStateProposalModal(tDate, { onApplied: () => renderPage() });
      const dailyRevBtn = document.getElementById("btn-ls-daily-review");
      if (dailyRevBtn) {
        dailyRevBtn.onclick = () =>
          openDailyJointReviewModal(tDate, {
            onGenerated: () => {
              if (onNavigate) onNavigate("reviews");
              else renderPage();
            },
          });
      }

      const inferChk = document.getElementById("chk-ls-behavior-infer");
      if (inferChk) {
        inferChk.onchange = async () => {
          try {
            await _req("/api/life-state/settings", {
              method: "PATCH",
              body: JSON.stringify({ behavior_inference_enabled: inferChk.checked }),
            });
            _toast(inferChk.checked ? "已开启行为观察提示" : "已关闭行为观察提示，仅使用主动记录", "info");
            renderPage();
          } catch (err) {
            _toast((err && err.message) || "设置保存失败", "error");
          }
        };
      }

      containerEl.querySelectorAll(".ls-log-card").forEach((cardEl) => {
        const lid = cardEl.dataset.logId;
        const logObj = todayLogs.find((x) => x.id === lid);
        const editBtn = cardEl.querySelector(".ls-btn-edit");
        if (editBtn && logObj) {
          editBtn.onclick = () => openQuickStateModal({ targetDate: tDate, editLog: logObj, onSaved: () => renderPage() });
        }
        const delBtn = cardEl.querySelector(".ls-btn-del");
        if (delBtn) {
          delBtn.onclick = async () => {
            delBtn.disabled = true;
            try {
              await _req(`/api/life-state/logs/${encodeURIComponent(lid)}`, { method: "DELETE" });
              _toast("已删除该条状态记录", "info");
              renderPage();
            } catch (err) {
              _toast((err && err.message) || "删除失败", "error");
              delBtn.disabled = false;
            }
          };
        }
      });

      containerEl.querySelectorAll("[data-ls-pick-date]").forEach((rowEl) => {
        rowEl.onclick = () => {
          selectedDate = rowEl.dataset.lsPickDate;
          renderPage();
        };
      });
    };

    await renderPage();
  }

  /**
   * Renders the inline-correctable Life State capture card inside Momentum Companion Chat.
   */
  function renderCompanionLifeStateCardHtml(card) {
    if (!card || !card.log) return "";
    const lg = card.log;
    const strat = card.strategy || {};
    const notes = Array.isArray(card.extraction_notes) ? card.extraction_notes : [];
    return `
      <div class="agent-draft-card companion-card ls-chat-card" data-ls-chat-log-id="${_esc(lg.id)}">
        <div class="agent-draft-head">
          <div>
            <div class="agent-draft-kicker">生活状态已记录 · 未提及维度保持未知</div>
            <h3 class="agent-draft-title">
              <span class="ls-strategy-badge is-${_esc(strat.mode || "normal")}">${_esc(strat.label || "正常模式")}</span>
              <span>${_esc(lg.record_date || "")} ${_esc(_fmtTime(lg.recorded_at))}</span>
            </h3>
          </div>
          <button type="button" class="btn btn-ghost btn-sm" data-ls-chat-edit="${_esc(lg.id)}">微调维度</button>
        </div>
        <div class="ls-pills-wrap" style="margin-top:8px">${_renderDimensionPills(lg, { editable: false })}</div>
        ${
          notes.length
            ? `<div class="ls-chat-infer-note">${notes.map((n) => `· ${_esc(n)}`).join("<br/>")}</div>`
            : ""
        }
        <div class="agent-draft-footer" style="margin-top:10px">
          <span class="agent-draft-hint">${_esc(strat.needs_reevaluation ? strat.reevaluation_reason : "当前排期负荷可控，保持原计划即可")}</span>
          <button type="button" class="btn ${strat.needs_reevaluation ? "btn-primary" : "btn-ghost"} btn-sm" data-ls-chat-eval="${_esc(lg.record_date || "")}">
            ${strat.needs_reevaluation ? "预览调整草案" : "评估今日排期"}
          </button>
        </div>
      </div>
    `;
  }

  return {
    renderTodayStateStripHtml,
    bindTodayStateStrip,
    openQuickStateModal,
    openStateProposalModal,
    openDailyJointReviewModal,
    renderLifeStateView,
    renderCompanionLifeStateCardHtml,
  };
})();
