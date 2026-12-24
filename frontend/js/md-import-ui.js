/* Clotho — Markdown Import Studio (Upload / Parse / Structured Review / Batch Atomic Commit & Undo) */
(() => {
  const { request, escapeHtml, renderMarkdown } = window.ClothoAPI;
  const { toast, openModal, closeModal, showConfirmDialog } = window.ClothoUI;

  const KIND_LABELS = {
    must: "必须完成",
    goal_advance: "重要推进",
    maintenance: "维护性",
    optional: "可选任务",
  };
  const LEVEL_LABELS = {
    year: "年度",
    month: "月度",
    week: "周度",
    day: "每日",
  };

  let _pollTimer = null;

  function stopPoll() {
    if (_pollTimer) {
      clearInterval(_pollTimer);
      _pollTimer = null;
    }
  }

  function readFileAsText(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ""));
      reader.onerror = () => reject(new Error(`读取文件 ${file.name} 失败`));
      reader.readAsText(file, "utf-8");
    });
  }

  function openMdImportStudio(opts = {}) {
    stopPoll();
    const studioState = {
      step: "upload", // upload | parsing | review | done | history
      inputMode: "file", // file | paste
      files: [], // [{filename, content, size_bytes}]
      rawText: "",
      pastedName: "我的规划笔记.md",
      importScope: opts.defaultScope || "all",
      parseMode: "ai",
      defaultPeriodKey: opts.defaultPeriodKey || "",
      extraInstruction: "",
      activeJob: null,
      reviewTab: "goals", // goals | plan_drafts | tasks | memories
      historyJobs: [],
      existingGoals: [],
      committing: false,
      onCommitted: typeof opts.onCommitted === "function" ? opts.onCommitted : null,
      onNavigate: typeof opts.onNavigate === "function" ? opts.onNavigate : null,
    };

    // Fetch existing active goals so tasks can link to them in the preview table
    request("/api/goals?status=active")
      .then((res) => {
        studioState.existingGoals = Array.isArray(res && res.goals) ? res.goals : [];
      })
      .catch(() => {});

    openModal(`<div id="mdi-studio-mount" class="mdi-studio"></div>`, { xl: true, closeOnBackdrop: false });

    function getMount() {
      return document.getElementById("mdi-studio-mount");
    }

    function countSelected(payload) {
      const goals = (payload.goals || []).filter((g) => g.selected !== false && g.conflict_action !== "skip").length;
      const drafts = (payload.plan_drafts || []).filter((d) => d.selected !== false).length;
      const tasks = (payload.tasks || []).filter((t) => t.selected !== false).length;
      const mems = (payload.memory_suggestions || []).filter((m) => m.selected !== false).length;
      return { goals, drafts, tasks, mems };
    }

    function renderUploadStep() {
      return `
        <div class="mdi-head">
          <div>
            <h3>导入 Markdown 批量生成目标与计划</h3>
            <p class="mdi-sub">上传一份或多份 .md 文档（或直接粘贴原文），AI 自动拆分为独立目标 OKR、宏观计划草案与可执行任务，先审阅后落盘。</p>
          </div>
          <div style="display:flex;gap:8px;align-items:center">
            <button type="button" class="btn btn-sm" id="mdi-open-history">导入历史与撤回</button>
          </div>
        </div>

        <div class="mdi-mode-tabs" role="tablist">
          <button type="button" class="mdi-mode-tab ${studioState.inputMode === "file" ? "active" : ""}" data-mdi-inmode="file">上传 .md 文件</button>
          <button type="button" class="mdi-mode-tab ${studioState.inputMode === "paste" ? "active" : ""}" data-mdi-inmode="paste">直接粘贴 Markdown</button>
        </div>

        ${
          studioState.inputMode === "file"
            ? `
          <div class="mdi-dropzone" id="mdi-dropzone" role="button" tabindex="0">
            <input type="file" id="mdi-file-input" accept=".md,.markdown,.txt,text/markdown,text/plain" multiple style="display:none" />
            <div class="mdi-dropzone-title">拖拽 Markdown 文件到这里，或点击选择文件</div>
            <div class="mdi-dropzone-hint">支持单次最多 10 份 .md / .markdown / .txt，单文件上限 500KB（兼容 Obsidian / Notion / Pandoc 格式）</div>
          </div>
          ${
            studioState.files.length
              ? `
            <div class="mdi-file-chips">
              ${studioState.files
                .map(
                  (f, idx) => `
                <span class="mdi-file-chip">
                  <span>${escapeHtml(f.filename)}</span>
                  <small>${f.content.length} 字</small>
                  <button type="button" data-mdi-rm-file="${idx}" aria-label="移除">✕</button>
                </span>`
                )
                .join("")}
            </div>`
              : ""
          }`
            : `
          <div style="display:flex;flex-direction:column;gap:8px">
            <input type="text" class="input" id="mdi-pasted-name" value="${escapeHtml(studioState.pastedName)}" placeholder="文档名称（如：2027年度规划.md）" />
            <textarea class="input" id="mdi-raw-textarea" rows="9" placeholder="在这里粘贴你的 Markdown 目标、季度拆解、学习路线或待办清单…">${escapeHtml(studioState.rawText)}</textarea>
          </div>`
        }

        <div class="mdi-options-grid">
          <div class="form-group">
            <label class="field-label">识别范围</label>
            <select class="select" id="mdi-opt-scope">
              <option value="all" ${studioState.importScope === "all" ? "selected" : ""}>智能全量（目标 + 计划 + 任务 + 偏好）</option>
              <option value="goals_only" ${studioState.importScope === "goals_only" ? "selected" : ""}>仅提取目标 OKR</option>
              <option value="plans_only" ${studioState.importScope === "plans_only" ? "selected" : ""}>仅提取计划草案与任务</option>
            </select>
          </div>
          <div class="form-group">
            <label class="field-label">解析引擎</label>
            <select class="select" id="mdi-opt-mode">
              <option value="ai" ${studioState.parseMode === "ai" ? "selected" : ""}>AI 智能解析（无模型时自动降级本地规则）</option>
              <option value="rule" ${studioState.parseMode === "rule" ? "selected" : ""}>纯本地规则秒解析（零 Token / 离线可用）</option>
            </select>
          </div>
          <div class="form-group">
            <label class="field-label">默认归属周期（可选）</label>
            <input type="text" class="input" id="mdi-opt-period" value="${escapeHtml(studioState.defaultPeriodKey)}" placeholder="留空自动识别（如 2027 / 2026-12）" />
          </div>
        </div>

        <div class="form-group">
          <label class="field-label">补充解析要求（可选）</label>
          <input type="text" class="input" id="mdi-opt-extra" value="${escapeHtml(studioState.extraInstruction)}" placeholder="例如：把第三章以后标记为可选任务；所有任务默认允许拆分" />
        </div>

        <div class="mdi-sticky-footer">
          <span style="font-size:12px;color:var(--text-muted)">解析完成后会先进入预览审阅工作台，绝不会未经确认写入正式数据</span>
          <div style="display:flex;gap:8px">
            <button type="button" class="btn" id="mdi-cancel-btn">取消</button>
            <button type="button" class="btn btn-primary" id="mdi-start-parse-btn">开始解析文档</button>
          </div>
        </div>
      `;
    }

    function renderParsingStep() {
      const job = studioState.activeJob || { progress: 15, step: "正在读取并分片解析文档…" };
      return `
        <div class="mdi-head">
          <div>
            <h3>正在解析 Markdown 文档…</h3>
            <p class="mdi-sub">${escapeHtml(job.title || "导入任务")}</p>
          </div>
        </div>
        <div class="mdi-progress-box">
          <div style="display:flex;justify-content:space-between;font-size:13px;font-weight:600;color:var(--text-strong)">
            <span>${escapeHtml(job.step || "正在解析…")}</span>
            <span>${Number(job.progress || 10)}%</span>
          </div>
          <div class="mdi-progress-bar"><span style="width:${Math.max(6, Number(job.progress || 10))}%"></span></div>
          <div style="font-size:12px;color:var(--text-muted)">长文档会自动按章节切片提炼，并在解析结束后执行多方向拆 O 校验与去重比对。</div>
        </div>
        <div class="mdi-sticky-footer">
          <span></span>
          <button type="button" class="btn btn-danger btn-sm" id="mdi-abort-parse-btn">取消解析</button>
        </div>
      `;
    }

    function renderReviewStep() {
      const job = studioState.activeJob;
      const p = (job && job.parsed_payload) || {};
      const goals = p.goals || [];
      const drafts = p.plan_drafts || [];
      const tasks = p.tasks || [];
      const mems = p.memory_suggestions || [];
      const profSug = p.profile_suggestion || {};
      const hasProfSug = Object.keys(profSug).length > 0;
      const alreadyDone = p.already_done || [];
      const counts = countSelected(p);

      let tabBody = "";
      if (studioState.reviewTab === "goals") {
        tabBody = goals.length
          ? goals
              .map((g, gi) => {
                const isDup = g.duplicate_status && g.duplicate_status !== "none";
                const isChecked = g.selected !== false && g.conflict_action !== "skip";
                return `
                  <div class="mdi-item-card ${isChecked ? "" : "is-unchecked"} ${isDup ? "is-dup" : ""}">
                    <div class="mdi-item-top">
                      <input type="checkbox" data-mdi-goal-sel="${gi}" ${isChecked ? "checked" : ""} />
                      <span class="agent-obj-index-pill">O${gi + 1}</span>
                      <input type="text" class="input mdi-item-title-input" data-mdi-goal-field="title" data-mdi-idx="${gi}" value="${escapeHtml(g.title || "")}" />
                      <select class="select" style="width:84px" data-mdi-goal-field="level" data-mdi-idx="${gi}">
                        ${["year", "month", "week"].map((lv) => `<option value="${lv}" ${g.level === lv ? "selected" : ""}>${LEVEL_LABELS[lv]}</option>`).join("")}
                      </select>
                      <input type="text" class="input" style="width:92px" data-mdi-goal-field="period_key" data-mdi-idx="${gi}" value="${escapeHtml(g.period_key || "")}" placeholder="周期" />
                      <input type="text" class="input" style="width:104px" data-mdi-goal-field="tag" data-mdi-idx="${gi}" value="${escapeHtml(g.tag || "")}" placeholder="领域标签" />
                    </div>
                    <div class="mdi-item-meta-row">
                      ${g.source_section ? `<span>出自：${escapeHtml(g.source_section)}</span>` : ""}
                      ${
                        isDup
                          ? `
                        <span class="badge badge-P0">${g.duplicate_status === "exact" ? "与现有目标同名" : "疑似与现有目标重复"}：${escapeHtml(g.matched_existing_title || "")}</span>
                        <select class="select" style="width:130px;padding:3px 6px;font-size:12px" data-mdi-goal-conflict="${gi}">
                          <option value="skip" ${g.conflict_action === "skip" ? "selected" : ""}>跳过不导入</option>
                          <option value="merge_update" ${g.conflict_action === "merge_update" ? "selected" : ""}>合并补充 KR</option>
                          <option value="create_new" ${g.conflict_action === "create_new" ? "selected" : ""}>仍作为新目标</option>
                        </select>`
                          : ""
                      }
                    </div>
                    <div class="mdi-kr-rows">
                      ${(g.key_results || [])
                        .map(
                          (kr, ki) => `
                        <div class="mdi-kr-row">
                          <span class="kr-prefix-highlight">KR${ki + 1}</span>
                          <input type="text" class="input" style="flex:1;min-width:180px" data-mdi-kr-title="${gi}:${ki}" value="${escapeHtml(kr.title || "")}" />
                          <span style="color:var(--text-muted)">权重</span>
                          <input type="number" class="input" style="width:62px" min="0" max="100" data-mdi-kr-weight="${gi}:${ki}" value="${Number(kr.weight || 0)}" />
                          <span>%</span>
                        </div>`
                        )
                        .join("")}
                    </div>
                  </div>
                `;
              })
              .join("")
          : `<div class="empty-state" style="padding:24px 0">本次未提取到独立目标 OKR。</div>`;
      } else if (studioState.reviewTab === "plan_drafts") {
        tabBody = drafts.length
          ? drafts
              .map((d, di) => {
                const isChecked = d.selected !== false;
                return `
                  <div class="mdi-item-card ${isChecked ? "" : "is-unchecked"} ${d.duplicate_status === "exact" ? "is-dup" : ""}">
                    <div class="mdi-item-top">
                      <input type="checkbox" data-mdi-draft-sel="${di}" ${isChecked ? "checked" : ""} />
                      <span class="badge badge-draft">${escapeHtml(LEVEL_LABELS[d.level] || "周期")}草案</span>
                      <input type="text" class="input mdi-item-title-input" data-mdi-draft-title="${di}" value="${escapeHtml(d.title || "")}" />
                      ${d.duplicate_status === "exact" ? `<span class="badge badge-P0">同名草案已存在</span>` : ""}
                    </div>
                    <div class="mdi-item-meta-row">
                      <span>${escapeHtml(d.summary || "")}</span>
                      ${d.source_section ? `<span>· 出自：${escapeHtml(d.source_section)}</span>` : ""}
                    </div>
                    <details style="font-size:12.5px">
                      <summary style="cursor:pointer;color:var(--text-muted)">展开正文预览</summary>
                      <div class="md-body" style="margin-top:8px;padding:10px;border-radius:8px;background:var(--surface-subtle)">${renderMarkdown(d.markdown || "")}</div>
                    </details>
                  </div>
                `;
              })
              .join("")
          : `<div class="empty-state" style="padding:24px 0">本次未提取到宏观计划草案。</div>`;
      } else if (studioState.reviewTab === "tasks") {
        const goalOptList = goals
          .filter((g) => g.selected !== false)
          .map((g, i) => ({ value: `tmp:${g.temp_id}`, label: `新建 O${i + 1}：${g.title}` }))
          .concat(
            (studioState.existingGoals || []).slice(0, 15).map((eg) => ({ value: `ex:${eg.id}`, label: `已有：${eg.title}` }))
          );
        tabBody = `
          ${
            tasks.length
              ? tasks
                  .map((t, ti) => {
                    const isChecked = t.selected !== false;
                    const curLink = t.goal_temp_id ? `tmp:${t.goal_temp_id}` : t.existing_goal_id ? `ex:${t.existing_goal_id}` : "";
                    return `
                      <div class="mdi-item-card ${isChecked ? "" : "is-unchecked"} ${t.duplicate_status && t.duplicate_status !== "none" ? "is-dup" : ""}">
                        <div class="mdi-item-top">
                          <input type="checkbox" data-mdi-task-sel="${ti}" ${isChecked ? "checked" : ""} />
                          <input type="text" class="input mdi-item-title-input" data-mdi-task-field="title" data-mdi-idx="${ti}" value="${escapeHtml(t.title || "")}" />
                          <select class="select" style="width:74px" data-mdi-task-field="priority" data-mdi-idx="${ti}">
                            ${["P0", "P1", "P2"].map((pr) => `<option value="${pr}" ${t.priority === pr ? "selected" : ""}>${pr}</option>`).join("")}
                          </select>
                          <select class="select" style="width:102px" data-mdi-task-field="task_kind" data-mdi-idx="${ti}">
                            ${Object.entries(KIND_LABELS).map(([k, lbl]) => `<option value="${k}" ${t.task_kind === k ? "selected" : ""}>${lbl}</option>`).join("")}
                          </select>
                          <input type="number" class="input" style="width:68px" min="15" max="360" step="5" data-mdi-task-field="duration_minutes" data-mdi-idx="${ti}" value="${Number(t.duration_minutes || 45)}" title="预计分钟" />
                          <span style="font-size:11.5px;color:var(--text-muted)">m</span>
                        </div>
                        <div class="mdi-item-meta-row">
                          <select class="select" style="max-width:220px;padding:3px 7px;font-size:12px" data-mdi-task-goal="${ti}">
                            <option value="">暂不关联目标</option>
                            ${goalOptList.map((o) => `<option value="${escapeHtml(o.value)}" ${curLink === o.value ? "selected" : ""}>${escapeHtml(o.label)}</option>`).join("")}
                          </select>
                          <input type="date" class="input" style="width:136px;padding:3px 7px;font-size:12px" data-mdi-task-field="due_date" data-mdi-idx="${ti}" value="${escapeHtml(t.due_date || "")}" title="硬性截止日期" />
                          <label style="display:inline-flex;align-items:center;gap:4px"><input type="checkbox" data-mdi-task-bool="allow_split" data-mdi-idx="${ti}" ${t.allow_split ? "checked" : ""} />可拆分</label>
                          <label style="display:inline-flex;align-items:center;gap:4px"><input type="checkbox" data-mdi-task-bool="is_fixed_event" data-mdi-idx="${ti}" ${t.is_fixed_event ? "checked" : ""} />固定锁定</label>
                          ${t.recurrence_rule ? `<span class="badge badge-approved">重复:${escapeHtml(t.recurrence_rule)}</span>` : ""}
                          ${t.duplicate_status && t.duplicate_status !== "none" ? `<span class="badge badge-P0">疑似重复：${escapeHtml(t.matched_existing_title || "")}</span>` : ""}
                        </div>
                      </div>
                    `;
                  })
                  .join("")
              : `<div class="empty-state" style="padding:24px 0">本次未提取到可执行任务。</div>`
          }
          ${
            alreadyDone.length
              ? `
            <details style="margin-top:6px;font-size:12px;color:var(--text-muted)">
              <summary style="cursor:pointer">已自动过滤文档中 ${alreadyDone.length} 条已完成项（- [x]），不会重复建为待办</summary>
              <ul style="margin:6px 0 0 18px">${alreadyDone.map((x) => `<li>${escapeHtml(x.title)}（${escapeHtml(x.source_section || "")}）</li>`).join("")}</ul>
            </details>`
              : ""
          }
        `;
      } else {
        tabBody = `
          ${
            hasProfSug
              ? `
            <div class="mdi-item-card" style="border-color:rgba(37,99,235,0.4)">
              <label style="display:flex;align-items:center;gap:8px;font-weight:700;color:var(--text-strong);cursor:pointer">
                <input type="checkbox" id="mdi-apply-profile-cb" ${p.apply_profile_suggestion ? "checked" : ""} />
                <span>同步更新「周计划档案」作息与工作上限（可选）</span>
              </label>
              <div class="mdi-item-meta-row">
                ${profSug.wake_time ? `<span class="badge badge-draft">起床 ${escapeHtml(profSug.wake_time)}</span>` : ""}
                ${profSug.daily_active_work_hours ? `<span class="badge badge-draft">每日主动工作上限 ${profSug.daily_active_work_hours} 小时</span>` : ""}
                ${Array.isArray(profSug.work_days) ? `<span class="badge badge-draft">工作日 ${profSug.work_days.length} 天 / 休息日 ${(profSug.rest_days || []).length} 天</span>` : ""}
                ${Array.isArray(profSug.deep_work_windows) ? `<span class="badge badge-draft">深度时段 ${profSug.deep_work_windows.map((w) => w.join("–")).join(" / ")}</span>` : ""}
                ${Array.isArray(profSug.life_routines) ? `<span class="badge badge-draft">识别 ${profSug.life_routines.length} 段生活例行留白</span>` : ""}
              </div>
            </div>`
              : ""
          }
          ${
            mems.length
              ? mems
                  .map(
                    (m, mi) => `
                  <div class="mdi-item-card ${m.selected !== false ? "" : "is-unchecked"}">
                    <div class="mdi-item-top">
                      <input type="checkbox" data-mdi-mem-sel="${mi}" ${m.selected !== false ? "checked" : ""} />
                      <span class="badge badge-draft">${escapeHtml(m.category || "habit_constraint")}</span>
                      <input type="text" class="input mdi-item-title-input" data-mdi-mem-text="${mi}" value="${escapeHtml(m.rule_text || "")}" />
                    </div>
                    ${m.source_section ? `<div class="mdi-item-meta-row">出自：${escapeHtml(m.source_section)}</div>` : ""}
                  </div>`
                  )
                  .join("")
              : `<div class="empty-state" style="padding:20px 0">未在文档中检测到额外的长期偏好规则。</div>`
          }
        `;
      }

      return `
        <div class="mdi-head">
          <div>
            <h3>预览与审阅导入结果</h3>
            <p class="mdi-sub">${escapeHtml(p.doc_summary || "")}${job.model_used ? ` · 解析引擎：${escapeHtml(job.model_used)}` : ""}</p>
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap">
            ${p.duplicate_count > 0 ? `<button type="button" class="btn btn-sm" id="mdi-skip-dups-btn">跳过全部重复项 (${p.duplicate_count})</button>` : ""}
            <button type="button" class="btn btn-ghost btn-sm" id="mdi-back-upload-btn">← 返回重选文档</button>
          </div>
        </div>

        <div class="mdi-summary-strip">
          <div class="mdi-mode-tabs" role="tablist">
            <button type="button" class="mdi-mode-tab ${studioState.reviewTab === "goals" ? "active" : ""}" data-mdi-rtab="goals">目标 OKR (${goals.length})</button>
            <button type="button" class="mdi-mode-tab ${studioState.reviewTab === "plan_drafts" ? "active" : ""}" data-mdi-rtab="plan_drafts">计划草案 (${drafts.length})</button>
            <button type="button" class="mdi-mode-tab ${studioState.reviewTab === "tasks" ? "active" : ""}" data-mdi-rtab="tasks">任务与日程 (${tasks.length})</button>
            <button type="button" class="mdi-mode-tab ${studioState.reviewTab === "memories" ? "active" : ""}" data-mdi-rtab="memories">偏好与档案 (${mems.length + (hasProfSug ? 1 : 0)})</button>
          </div>
          <div class="mdi-summary-counts">
            <span>已选：<strong>${counts.goals}</strong> 目标 · <strong>${counts.drafts}</strong> 草案 · <strong>${counts.tasks}</strong> 任务 · <strong>${counts.mems}</strong> 偏好</span>
          </div>
        </div>

        <div class="mdi-review-scroll">${tabBody}</div>

        <div class="mdi-sticky-footer">
          <span style="font-size:12px;color:var(--text-muted)">确认后将在单一事务内批量落盘，且随时支持在「导入历史」中一键整批撤回</span>
          <div style="display:flex;gap:8px">
            <button type="button" class="btn" id="mdi-cancel-btn">关闭</button>
            <button type="button" class="btn btn-primary" id="mdi-commit-btn" ${studioState.committing ? "disabled" : ""}>
              ${studioState.committing ? "正在原子落盘…" : `确认批量导入（${counts.goals + counts.drafts + counts.tasks + counts.mems} 项）`}
            </button>
          </div>
        </div>
      `;
    }

    function renderDoneStep() {
      const job = studioState.activeJob || {};
      const cr = job.commit_result || {};
      return `
        <div class="mdi-head">
          <div>
            <h3>批量导入完成</h3>
            <p class="mdi-sub">已将审阅确认的目标、计划与任务一次性写入你的 Clotho 工作区。</p>
          </div>
        </div>
        <div class="mdi-success-card">
          <div style="font-size:15px;font-weight:750;color:var(--text-strong)">本批次成功落盘统计</div>
          <div class="mdi-summary-counts" style="font-size:13.5px">
            <span>新建目标：<strong>${(cr.goal_ids || []).length}</strong> 个</span>
            ${(cr.merged_goal_ids || []).length ? `<span>合并补充 KR：<strong>${cr.merged_goal_ids.length}</strong> 个</span>` : ""}
            <span>计划草案：<strong>${(cr.draft_ids || []).length}</strong> 份</span>
            <span>任务 / 日程：<strong>${(cr.task_ids || []).length}</strong> 项</span>
            <span>偏好记忆：<strong>${(cr.memory_ids || []).length}</strong> 条</span>
            ${cr.profile_updated ? `<span class="badge badge-approved">周计划档案已同步</span>` : ""}
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:4px">
            <button type="button" class="btn btn-primary btn-sm" data-mdi-jump="goals">前往「目标制定」查看</button>
            <button type="button" class="btn btn-sm" data-mdi-jump="weekly_planner">前往「周计划」一键排程</button>
            <button type="button" class="btn btn-sm" data-mdi-jump="drafts">前往「计划拟定」查看草案</button>
            <button type="button" class="btn btn-danger btn-sm" id="mdi-revert-cur-btn" style="margin-left:auto">一键撤回本批导入</button>
          </div>
        </div>
        <div class="mdi-sticky-footer">
          <span></span>
          <button type="button" class="btn" id="mdi-cancel-btn">完成并关闭</button>
        </div>
      `;
    }

    function renderHistoryStep() {
      const jobs = studioState.historyJobs || [];
      return `
        <div class="mdi-head">
          <div>
            <h3>Markdown 导入历史与撤回</h3>
            <p class="mdi-sub">可重新打开待审阅的解析批次，或一键撤回已导入的批次（相关条目会安全移入废弃箱）。</p>
          </div>
          <button type="button" class="btn btn-sm" id="mdi-back-upload-btn">← 返回上传新文档</button>
        </div>
        <div class="mdi-history-list">
          ${
            jobs.length
              ? jobs
                  .map((j) => {
                    const stMap = {
                      ready: ["待审阅", "badge-draft"],
                      committed: ["已落盘", "badge-approved"],
                      reverted: ["已撤回", "badge-P2"],
                      running: ["解析中", "badge-draft"],
                      failed: ["失败", "badge-P0"],
                      cancelled: ["已取消", "badge-P2"],
                    };
                    const [stLbl, stCls] = stMap[j.status] || [j.status, "badge-draft"];
                    const cr = j.commit_result || {};
                    const cntTxt =
                      j.status === "committed"
                        ? `落盘 ${(cr.goal_ids || []).length} 目标 · ${(cr.draft_ids || []).length} 草案 · ${(cr.task_ids || []).length} 任务`
                        : j.step || "";
                    return `
                      <div class="mdi-history-row">
                        <div style="display:flex;flex-direction:column;gap:3px">
                          <div style="display:flex;align-items:center;gap:7px;flex-wrap:wrap">
                            <strong style="color:var(--text-strong)">${escapeHtml(j.title || j.id)}</strong>
                            <span class="badge ${stCls}">${stLbl}</span>
                          </div>
                          <span style="font-size:12px;color:var(--text-muted)">${escapeHtml(cntTxt)}</span>
                        </div>
                        <div style="display:flex;gap:6px">
                          ${j.status === "ready" ? `<button type="button" class="btn btn-primary btn-sm" data-mdi-open-job="${escapeHtml(j.id)}">继续审阅</button>` : ""}
                          ${j.status === "committed" ? `<button type="button" class="btn btn-danger btn-sm" data-mdi-revert-job="${escapeHtml(j.id)}">撤回本批</button>` : ""}
                        </div>
                      </div>`;
                  })
                  .join("")
              : `<div class="empty-state" style="padding:24px 0">还没有历史导入记录。</div>`
          }
        </div>
      `;
    }

    function paint() {
      const mount = getMount();
      if (!mount) return;
      if (studioState.step === "upload") mount.innerHTML = renderUploadStep();
      else if (studioState.step === "parsing") mount.innerHTML = renderParsingStep();
      else if (studioState.step === "review") mount.innerHTML = renderReviewStep();
      else if (studioState.step === "done") mount.innerHTML = renderDoneStep();
      else mount.innerHTML = renderHistoryStep();
      bindEvents(mount);
    }

    async function addDroppedFiles(fileList) {
      for (const file of Array.from(fileList || [])) {
        if (studioState.files.length >= 10) {
          toast("单次最多导入 10 份文档", "info");
          break;
        }
        try {
          const txt = await readFileAsText(file);
          if (!txt.trim()) continue;
          studioState.files.push({ filename: file.name, content: txt, size_bytes: file.size });
        } catch (err) {
          toast(err.message || "读取文件失败", "error");
        }
      }
      paint();
    }

    async function startParsing() {
      const body = {
        import_scope: studioState.importScope,
        parse_mode: studioState.parseMode,
        default_period_key: studioState.defaultPeriodKey,
        extra_instruction: studioState.extraInstruction,
        run_async: studioState.parseMode === "ai",
      };
      if (studioState.inputMode === "file") {
        if (!studioState.files.length) {
          toast("请先拖拽或选择至少一份 .md 文档", "info");
          return;
        }
        body.files = studioState.files.map((f) => ({ filename: f.filename, content: f.content }));
      } else {
        if (!studioState.rawText.trim()) {
          toast("请先粘贴 Markdown 内容", "info");
          return;
        }
        body.raw_text = studioState.rawText;
        body.filename = studioState.pastedName || "pasted_plan.md";
      }

      studioState.step = "parsing";
      studioState.activeJob = { title: body.filename || (body.files && body.files[0].filename) || "导入文档", progress: 12, step: "正在提交文档并解析…" };
      paint();

      try {
        const res = await request("/api/import/markdown/parse", {
          method: "POST",
          body: JSON.stringify(body),
        });
        studioState.activeJob = res.job;
        if (res.job && res.job.status === "ready") {
          studioState.step = "review";
          paint();
          return;
        }
        // Poll async job until ready / failed / cancelled
        const jid = res.job.id;
        stopPoll();
        _pollTimer = setInterval(async () => {
          if (!getMount()) {
            stopPoll();
            return;
          }
          try {
            const st = await request(`/api/import/markdown/jobs/${encodeURIComponent(jid)}`);
            studioState.activeJob = st.job;
            if (st.job.status === "ready") {
              stopPoll();
              studioState.step = "review";
              paint();
            } else if (st.job.status === "failed" || st.job.status === "cancelled") {
              stopPoll();
              toast(st.job.error || "解析已中止", st.job.status === "failed" ? "error" : "info");
              studioState.step = "upload";
              paint();
            } else {
              paint();
            }
          } catch {
            stopPoll();
          }
        }, 700);
      } catch (err) {
        toast(err.message || "文档解析失败", "error");
        studioState.step = "upload";
        paint();
      }
    }

    function bindEvents(mount) {
      const cancelBtn = mount.querySelector("#mdi-cancel-btn");
      if (cancelBtn) {
        cancelBtn.onclick = () => {
          stopPoll();
          closeModal();
        };
      }

      const backUpload = mount.querySelector("#mdi-back-upload-btn");
      if (backUpload) {
        backUpload.onclick = () => {
          stopPoll();
          studioState.step = "upload";
          paint();
        };
      }

      const histBtn = mount.querySelector("#mdi-open-history");
      if (histBtn) {
        histBtn.onclick = async () => {
          try {
            const res = await request("/api/import/markdown/jobs?limit=20");
            studioState.historyJobs = res.jobs || [];
            studioState.step = "history";
            paint();
          } catch (err) {
            toast(err.message || "获取历史失败", "error");
          }
        };
      }

      // Upload step bindings
      mount.querySelectorAll("[data-mdi-inmode]").forEach((b) => {
        b.onclick = () => {
          studioState.inputMode = b.dataset.mdiInmode;
          paint();
        };
      });

      const dz = mount.querySelector("#mdi-dropzone");
      const fi = mount.querySelector("#mdi-file-input");
      if (dz && fi) {
        dz.onclick = () => fi.click();
        dz.ondragover = (e) => {
          e.preventDefault();
          dz.classList.add("is-dragover");
        };
        dz.ondragleave = () => dz.classList.remove("is-dragover");
        dz.ondrop = (e) => {
          e.preventDefault();
          dz.classList.remove("is-dragover");
          if (e.dataTransfer && e.dataTransfer.files) addDroppedFiles(e.dataTransfer.files);
        };
        fi.onchange = () => {
          if (fi.files) addDroppedFiles(fi.files);
        };
      }
      mount.querySelectorAll("[data-mdi-rm-file]").forEach((b) => {
        b.onclick = () => {
          studioState.files.splice(Number(b.dataset.mdiRmFile), 1);
          paint();
        };
      });

      const rawTa = mount.querySelector("#mdi-raw-textarea");
      if (rawTa) rawTa.oninput = () => { studioState.rawText = rawTa.value; };
      const pName = mount.querySelector("#mdi-pasted-name");
      if (pName) pName.oninput = () => { studioState.pastedName = pName.value; };
      const optScope = mount.querySelector("#mdi-opt-scope");
      if (optScope) optScope.onchange = () => { studioState.importScope = optScope.value; };
      const optMode = mount.querySelector("#mdi-opt-mode");
      if (optMode) optMode.onchange = () => { studioState.parseMode = optMode.value; };
      const optPeriod = mount.querySelector("#mdi-opt-period");
      if (optPeriod) optPeriod.oninput = () => { studioState.defaultPeriodKey = optPeriod.value.trim(); };
      const optExtra = mount.querySelector("#mdi-opt-extra");
      if (optExtra) optExtra.oninput = () => { studioState.extraInstruction = optExtra.value.trim(); };

      const startBtn = mount.querySelector("#mdi-start-parse-btn");
      if (startBtn) startBtn.onclick = startParsing;

      const abortBtn = mount.querySelector("#mdi-abort-parse-btn");
      if (abortBtn && studioState.activeJob && studioState.activeJob.id) {
        abortBtn.onclick = async () => {
          stopPoll();
          await request(`/api/import/markdown/jobs/${encodeURIComponent(studioState.activeJob.id)}/cancel`, { method: "POST" }).catch(() => {});
          studioState.step = "upload";
          toast("已取消解析", "info");
          paint();
        };
      }

      // Review step bindings
      mount.querySelectorAll("[data-mdi-rtab]").forEach((b) => {
        b.onclick = () => {
          studioState.reviewTab = b.dataset.mdiRtab;
          paint();
        };
      });

      const p = studioState.activeJob && studioState.activeJob.parsed_payload;
      if (p && studioState.step === "review") {
        const skipDupsBtn = mount.querySelector("#mdi-skip-dups-btn");
        if (skipDupsBtn) {
          skipDupsBtn.onclick = () => {
            (p.goals || []).forEach((g) => {
              if (g.duplicate_status && g.duplicate_status !== "none") {
                g.selected = false;
                g.conflict_action = "skip";
              }
            });
            (p.plan_drafts || []).forEach((d) => {
              if (d.duplicate_status && d.duplicate_status !== "none") d.selected = false;
            });
            (p.tasks || []).forEach((t) => {
              if (t.duplicate_status && t.duplicate_status !== "none") t.selected = false;
            });
            toast("已取消勾选全部疑似重复项", "info");
            paint();
          };
        }

        mount.querySelectorAll("[data-mdi-goal-sel]").forEach((cb) => {
          cb.onchange = () => {
            const g = p.goals[Number(cb.dataset.mdiGoalSel)];
            g.selected = cb.checked;
            if (cb.checked && g.conflict_action === "skip") g.conflict_action = "create_new";
            paint();
          };
        });
        mount.querySelectorAll("[data-mdi-goal-conflict]").forEach((sel) => {
          sel.onchange = () => {
            const g = p.goals[Number(sel.dataset.mdiGoalConflict)];
            g.conflict_action = sel.value;
            g.selected = sel.value !== "skip";
            paint();
          };
        });
        mount.querySelectorAll("[data-mdi-goal-field]").forEach((el) => {
          el.onchange = () => {
            p.goals[Number(el.dataset.mdiIdx)][el.dataset.mdiGoalField] = el.value;
          };
        });
        mount.querySelectorAll("[data-mdi-kr-title]").forEach((el) => {
          el.onchange = () => {
            const [gi, ki] = el.dataset.mdiKrTitle.split(":").map(Number);
            p.goals[gi].key_results[ki].title = el.value;
          };
        });
        mount.querySelectorAll("[data-mdi-kr-weight]").forEach((el) => {
          el.onchange = () => {
            const [gi, ki] = el.dataset.mdiKrWeight.split(":").map(Number);
            p.goals[gi].key_results[ki].weight = Number(el.value || 0);
          };
        });

        mount.querySelectorAll("[data-mdi-draft-sel]").forEach((cb) => {
          cb.onchange = () => {
            p.plan_drafts[Number(cb.dataset.mdiDraftSel)].selected = cb.checked;
            paint();
          };
        });
        mount.querySelectorAll("[data-mdi-draft-title]").forEach((el) => {
          el.onchange = () => {
            p.plan_drafts[Number(el.dataset.mdiDraftTitle)].title = el.value;
          };
        });

        mount.querySelectorAll("[data-mdi-task-sel]").forEach((cb) => {
          cb.onchange = () => {
            p.tasks[Number(cb.dataset.mdiTaskSel)].selected = cb.checked;
            paint();
          };
        });
        mount.querySelectorAll("[data-mdi-task-field]").forEach((el) => {
          el.onchange = () => {
            const f = el.dataset.mdiTaskField;
            p.tasks[Number(el.dataset.mdiIdx)][f] = f === "duration_minutes" ? Number(el.value || 45) : el.value;
          };
        });
        mount.querySelectorAll("[data-mdi-task-bool]").forEach((cb) => {
          cb.onchange = () => {
            p.tasks[Number(cb.dataset.mdiIdx)][cb.dataset.mdiTaskBool] = cb.checked;
          };
        });
        mount.querySelectorAll("[data-mdi-task-goal]").forEach((sel) => {
          sel.onchange = () => {
            const t = p.tasks[Number(sel.dataset.mdiTaskGoal)];
            const v = sel.value || "";
            if (v.startsWith("tmp:")) {
              t.goal_temp_id = v.slice(4);
              t.existing_goal_id = "";
            } else if (v.startsWith("ex:")) {
              t.goal_temp_id = null;
              t.existing_goal_id = v.slice(3);
            } else {
              t.goal_temp_id = null;
              t.existing_goal_id = "";
            }
          };
        });

        mount.querySelectorAll("[data-mdi-mem-sel]").forEach((cb) => {
          cb.onchange = () => {
            p.memory_suggestions[Number(cb.dataset.mdiMemSel)].selected = cb.checked;
            paint();
          };
        });
        mount.querySelectorAll("[data-mdi-mem-text]").forEach((el) => {
          el.onchange = () => {
            p.memory_suggestions[Number(el.dataset.mdiMemText)].rule_text = el.value;
          };
        });
        const profCb = mount.querySelector("#mdi-apply-profile-cb");
        if (profCb) {
          profCb.onchange = () => {
            p.apply_profile_suggestion = profCb.checked;
          };
        }

        const commitBtn = mount.querySelector("#mdi-commit-btn");
        if (commitBtn) {
          commitBtn.onclick = async () => {
            if (studioState.committing) return;
            studioState.committing = true;
            paint();
            try {
              const res = await request(`/api/import/markdown/jobs/${encodeURIComponent(studioState.activeJob.id)}/commit`, {
                method: "POST",
                body: JSON.stringify({ parsed_payload: p }),
              });
              studioState.activeJob = res.job;
              studioState.step = "done";
              toast("批量导入成功！所有勾选项已写入工作区", "success");
              if (studioState.onCommitted) {
                Promise.resolve(studioState.onCommitted(res)).catch(() => {});
              }
            } catch (err) {
              toast(err.message || "批量落盘失败", "error");
            } finally {
              studioState.committing = false;
              paint();
            }
          };
        }
      }

      // Done step bindings
      mount.querySelectorAll("[data-mdi-jump]").forEach((b) => {
        b.onclick = () => {
          const targetView = b.dataset.mdiJump;
          closeModal();
          if (studioState.onNavigate) studioState.onNavigate(targetView);
        };
      });
      const revCur = mount.querySelector("#mdi-revert-cur-btn");
      if (revCur && studioState.activeJob) {
        revCur.onclick = async () => {
          try {
            await request(`/api/import/markdown/jobs/${encodeURIComponent(studioState.activeJob.id)}/revert`, { method: "POST" });
            toast("已撤回本批次导入（已移入废弃箱）", "success");
            closeModal();
            if (studioState.onCommitted) Promise.resolve(studioState.onCommitted(null)).catch(() => {});
          } catch (err) {
            toast(err.message || "撤回失败", "error");
          }
        };
      }

      // History step bindings
      mount.querySelectorAll("[data-mdi-open-job]").forEach((b) => {
        b.onclick = async () => {
          try {
            const res = await request(`/api/import/markdown/jobs/${encodeURIComponent(b.dataset.mdiOpenJob)}`);
            studioState.activeJob = res.job;
            studioState.step = "review";
            paint();
          } catch (err) {
            toast(err.message || "读取失败", "error");
          }
        };
      });
      mount.querySelectorAll("[data-mdi-revert-job]").forEach((b) => {
        b.onclick = async () => {
          const jid = b.dataset.mdiRevertJob;
          try {
            await request(`/api/import/markdown/jobs/${encodeURIComponent(jid)}/revert`, { method: "POST" });
            toast("已撤回该批次导入（已移入废弃箱）", "success");
            const res = await request("/api/import/markdown/jobs?limit=20");
            studioState.historyJobs = res.jobs || [];
            paint();
            if (studioState.onCommitted) Promise.resolve(studioState.onCommitted(null)).catch(() => {});
          } catch (err) {
            toast(err.message || "撤回失败", "error");
          }
        };
      });
    }

    paint();
  }

  window.ClothoMdImportUI = {
    openMdImportStudio,
  };
})();
