/* Clotho — 意见反馈模块 (应用内提交 + 实时处理进度/结论/回复查看 + 双向沟通，后台无缝同步 GitHub Issues) */
window.ClothoFeedbackUI = function initClothoFeedbackUI(ctx) {
  const { request, escapeHtml } = window.ClothoAPI;
  const { CLOSE_ICON_BTN, openModal, closeModal, showConfirmDialog, renderInfoTip, toast } = window.ClothoUI;
  const { state, isNavStale } = ctx;

  const CATEGORIES = [
    {
      id: "bug",
      label: "Bug 反馈",
      desc: "功能异常、报错或数据显示问题",
      placeholder: "请描述发生了什么，最好附上：\n1. 复现步骤\n2. 预期表现\n3. 实际表现",
    },
    {
      id: "feature",
      label: "功能建议",
      desc: "希望 Clotho 新增的能力或工作流",
      placeholder: "聊聊你的使用场景和期望的新能力，例如希望怎么用、能解决什么痛点…",
    },
    {
      id: "ux",
      label: "体验优化",
      desc: "界面交互、视觉细节或文案改进",
      placeholder: "告诉我们哪里用起来不够顺手，以及你觉得怎样改会更舒服…",
    },
    {
      id: "question",
      label: "使用疑问",
      desc: "配置、同步或功能用法咨询",
      placeholder: "写下你遇到疑问的步骤或配置项，我们会尽快回复并补充到使用指南…",
    },
  ];

  const MODULES = [
    "日程安排",
    "计划拟定",
    "目标制定",
    "专注时钟",
    "周期复盘",
    "执行看板",
    "成长档案",
    "系统设置",
    "移动端 / 桌面端",
    "其他",
  ];

  let _selectedCategory = "bug";
  let _selectedModule = "日程安排";
  let _filterCategory = "all";
  let _listScope = "mine";
  let _items = [];
  let _githubMeta = { configured: false, repo: "DymoneLewis/Clotho" };
  let _isAdmin = false;
  let _lastCreatedItem = null;

  function _formatTime(iso) {
    if (!iso) return "";
    try {
      const d = new Date(iso);
      if (Number.isNaN(d.getTime())) return String(iso).slice(0, 16).replace("T", " ");
      const pad = (n) => String(n).padStart(2, "0");
      return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
    } catch {
      return String(iso).slice(0, 16).replace("T", " ");
    }
  }

  function _collectClientMeta() {
    const theme = document.documentElement.getAttribute("data-theme") || "light";
    const bgEffect = document.documentElement.getAttribute("data-bg-effect") || (state && state.bgEffect) || "stars";
    const interactionMode = (state && state.interactionMode) || "traditional";
    const lang = (window.ClothoI18n && window.ClothoI18n.getLang && window.ClothoI18n.getLang()) || "zh-CN";
    const ua = navigator.userAgent || "";
    let platform = "Web";
    if (/iPhone|iPad|iPod/i.test(ua)) platform = "iOS";
    else if (/Android/i.test(ua)) platform = "Android";
    else if (/Macintosh|Mac OS X/i.test(ua)) platform = "macOS";
    else if (/Windows/i.test(ua)) platform = "Windows";
    else if (/Linux/i.test(ua)) platform = "Linux";
    return {
      interaction_mode: interactionMode === "agent" ? "对话模式" : "传统模式",
      theme: theme === "dark" ? "深色" : "浅色",
      bg_effect: bgEffect,
      viewport: `${window.innerWidth}x${window.innerHeight}`,
      platform,
      language: lang,
    };
  }

  function _progressPillClass(stage) {
    if (stage === "completed") return "is-completed";
    if (stage === "not_planned") return "is-closed";
    if (stage === "in_progress" || stage === "open") return "is-open";
    if (stage === "failed") return "is-failed";
    return "is-pending";
  }

  function _renderProgressBadgeHtml(item) {
    const stage = item.progress_stage || "pending";
    const label = item.progress_label || "等待受理";
    const numTag = item.github_issue_number > 0 ? `#${item.github_issue_number} · ` : "";
    return `
      <span class="fb-issue-pill ${_progressPillClass(stage)}">
        <span class="fb-issue-dot"></span>
        <span>${escapeHtml(numTag + label)}</span>
      </span>
    `;
  }

  function _renderItemsListHtml() {
    const filtered = _filterCategory === "all" ? _items : _items.filter((x) => x.category === _filterCategory);
    if (!filtered.length) {
      return `
        <div class="empty-state fb-empty">
          <p style="margin:0;font-weight:600;color:var(--text-strong)">还没有反馈记录</p>
          <p class="page-sub" style="margin:6px 0 0">在左侧写下你发现的问题或想法，提交后可随时在这里查看处理进度与回复。</p>
        </div>
      `;
    }
    return filtered
      .map((item) => {
        const catObj = CATEGORIES.find((c) => c.id === item.category) || CATEGORIES[0];
        const unsynced = !(item.github_issue_number > 0);
        const showReporter = _isAdmin && _listScope === "all" && item.username;
        const replyCount = Number(item.comments_count || (Array.isArray(item.comments) ? item.comments.length : 0));
        const summaryPreview = item.resolution_summary || "";
        return `
          <article class="fb-item-card" data-fb-id="${escapeHtml(item.id)}">
            <div class="fb-item-head">
              <div class="fb-item-badges">
                <span class="badge fb-cat-badge is-${escapeHtml(item.category)}">${escapeHtml(catObj.label)}</span>
                ${item.module_name ? `<span class="badge badge-draft">${escapeHtml(item.module_name)}</span>` : ""}
                ${_renderProgressBadgeHtml(item)}
                ${replyCount > 0 ? `<span class="badge badge-draft">${replyCount} 条回复</span>` : ""}
              </div>
              <button type="button" class="ghost-icon-btn fb-del-btn" data-fb-delete="${escapeHtml(item.id)}" title="删除本地反馈记录" aria-label="删除本地反馈记录">
                <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 4.2h11"/><path d="M5.8 4.2V2.9a.7.7 0 0 1 .7-.7h3a.7.7 0 0 1 .7.7v1.3"/><path d="M3.8 4.2l.7 8.9a1.1 1.1 0 0 0 1.1 1h4.8a1.1 1.1 0 0 0 1.1-1l.7-8.9"/></svg>
              </button>
            </div>
            <h3 class="fb-item-title fb-item-title-link" data-fb-open-detail="${escapeHtml(item.id)}">${escapeHtml(item.title)}</h3>
            <p class="fb-item-desc">${escapeHtml(item.description)}</p>
            ${
              summaryPreview
                ? `<div class="fb-item-conclusion">
                     <span class="fb-conclusion-kicker">${escapeHtml(item.resolution_title || "最新回复")}</span>
                     <span>${escapeHtml(summaryPreview)}</span>
                   </div>`
                : ""
            }
            ${
              item.sync_status === "failed" && item.sync_error
                ? `<div class="fb-item-err">${escapeHtml(item.sync_error)}</div>`
                : ""
            }
            <div class="fb-item-foot">
              <span class="fb-item-meta">
                ${showReporter ? `<span>@${escapeHtml(item.username)}</span><span>·</span>` : ""}
                <span>${escapeHtml(_formatTime(item.created_at))}</span>
              </span>
              <div class="fb-item-actions">
                ${
                  unsynced
                    ? `<button type="button" class="btn btn-sm" data-fb-retry="${escapeHtml(item.id)}">重新同步</button>`
                    : ""
                }
                <button type="button" class="btn btn-sm" data-fb-open-detail="${escapeHtml(item.id)}">查看进展与回复</button>
              </div>
            </div>
          </article>
        `;
      })
      .join("");
  }

  function _renderLastResultHtml() {
    if (!_lastCreatedItem) return "";
    const item = _lastCreatedItem;
    if (item.github_issue_number > 0) {
      return `
        <div class="fb-result-banner is-success">
          <div>
            <strong>反馈已受理（编号 #${item.github_issue_number}）</strong>
            <p class="page-sub" style="margin:3px 0 0">感谢反馈！后续处理进度、结论与开发者回复都会直接同步展示在右侧列表里。</p>
          </div>
          <button type="button" class="btn btn-primary btn-sm" id="btn-fb-open-last" data-fb-open-detail="${escapeHtml(item.id)}">查看进展</button>
        </div>
      `;
    }
    return `
      <div class="fb-result-banner is-warn">
        <div>
          <strong>反馈已保存，待同步至处理队列</strong>
          <p class="page-sub" style="margin:3px 0 0">${escapeHtml(item.sync_error || "当前后台尚未完成仓库同步配置，反馈已保存在本页，稍后可点击重新同步。")}</p>
        </div>
        <button type="button" class="btn btn-sm" id="btn-fb-open-last" data-fb-open-detail="${escapeHtml(item.id)}">查看详情</button>
      </div>
    `;
  }

  function _renderProgressStepsHtml(item) {
    const step = Number(item.progress_step || 1);
    const stage = item.progress_stage || "pending";
    const step3Label = stage === "not_planned" ? "暂不采纳" : "已解决";
    const steps = [
      { idx: 1, label: "已提交" },
      { idx: 2, label: stage === "in_progress" ? "跟进处理中" : "已受理" },
      { idx: 3, label: step3Label },
    ];
    return `
      <div class="fb-stepper" aria-label="处理进度">
        ${steps
          .map((s, i) => {
            const done = step >= s.idx;
            const current = step === s.idx;
            return `
              <div class="fb-step ${done ? "is-done" : ""} ${current ? "is-current" : ""} ${stage === "not_planned" && s.idx === 3 ? "is-muted" : ""}">
                <span class="fb-step-dot">${done ? "✓" : s.idx}</span>
                <span class="fb-step-label">${escapeHtml(s.label)}</span>
              </div>
              ${i < steps.length - 1 ? `<span class="fb-step-line ${step > s.idx ? "is-done" : ""}"></span>` : ""}
            `;
          })
          .join("")}
      </div>
    `;
  }

  function _renderCommentsTimelineHtml(item) {
    const comments = Array.isArray(item.comments) ? item.comments : [];
    if (!comments.length) {
      return `<div class="fb-comments-empty">暂无回复记录。开发者的跟进回复或处理结论会实时同步展示在这里，你也可以在下方继续补充信息。</div>`;
    }
    return comments
      .map((c) => {
        const isDev = c.author_role !== "reporter";
        return `
          <div class="fb-comment-item ${isDev ? "is-dev" : "is-reporter"}">
            <div class="fb-comment-head">
              <div class="fb-comment-author">
                <span class="badge ${isDev ? "badge-approved" : "badge-draft"}">${isDev ? "开发者回复" : "我的补充"}</span>
                <strong>${escapeHtml(c.author_name || (isDev ? "Clotho 团队" : "我"))}</strong>
              </div>
              <span class="fb-comment-time">${escapeHtml(_formatTime(c.created_at))}</span>
            </div>
            <div class="fb-comment-body">${escapeHtml(c.body || "")}</div>
          </div>
        `;
      })
      .join("");
  }

  async function _openFeedbackDetailModal(feedbackId, listEl) {
    const cached = _items.find((x) => x.id === feedbackId);
    const renderDetailModalContent = (item, loadingFresh = false) => {
      const catObj = CATEGORIES.find((c) => c.id === item.category) || CATEGORIES[0];
      const isClosed = String(item.github_issue_state || "").toLowerCase() === "closed";
      const hasResolution = Boolean(item.resolution_title);
      openModal(
        `
        <div class="card-header">
          <div style="display:flex;align-items:center;gap:8px;min-width:0;flex-wrap:wrap">
            <h2 class="card-title" style="margin:0">反馈进展与回复</h2>
            ${_renderProgressBadgeHtml(item)}
          </div>
          ${CLOSE_ICON_BTN}
        </div>
        <div class="fb-detail-body">
          ${_renderProgressStepsHtml(item)}

          ${
            hasResolution
              ? `<div class="fb-conclusion-card ${item.progress_stage === "completed" ? "is-completed" : "is-muted"}">
                   <div class="fb-conclusion-card-head">
                     <strong>${escapeHtml(item.resolution_title)}</strong>
                     ${item.github_closed_at ? `<span>${escapeHtml(_formatTime(item.github_closed_at))}</span>` : ""}
                   </div>
                   <p>${escapeHtml(item.resolution_summary || "")}</p>
                 </div>`
              : ""
          }

          <div class="fb-detail-origin">
            <div class="fb-item-badges" style="margin-bottom:6px">
              <span class="badge fb-cat-badge is-${escapeHtml(item.category)}">${escapeHtml(catObj.label)}</span>
              ${item.module_name ? `<span class="badge badge-draft">${escapeHtml(item.module_name)}</span>` : ""}
              <span class="fb-item-meta">提交于 ${escapeHtml(_formatTime(item.created_at))}</span>
            </div>
            <h3 class="fb-detail-title">${escapeHtml(item.title)}</h3>
            <div class="fb-detail-desc">${escapeHtml(item.description)}</div>
          </div>

          <div class="fb-comments-section">
            <div class="fb-comments-header">
              <strong>处理记录与回复（${(item.comments || []).length}）</strong>
              <button type="button" class="btn btn-ghost btn-sm" id="btn-fb-detail-refresh" ${loadingFresh ? "disabled" : ""}>
                ${loadingFresh ? "同步中…" : "刷新最新回复"}
              </button>
            </div>
            <div class="fb-comments-list" id="fb-detail-comments-list">
              ${_renderCommentsTimelineHtml(item)}
            </div>
          </div>

          <form id="fb-reply-form" class="fb-reply-form">
            <textarea id="fb-reply-input" class="textarea" rows="3" maxlength="4000" placeholder="${_isAdmin ? "输入回复内容或补充说明…" : "还有补充信息或复现细节？直接在这里回复即可…"}"></textarea>
            <div class="form-row" style="justify-content:flex-end;margin-top:8px">
              <button type="submit" class="btn btn-primary btn-sm" id="btn-fb-reply-send">发送回复</button>
            </div>
          </form>

          ${
            _isAdmin
              ? `<div class="fb-admin-resolve-box">
                   <div class="fb-admin-resolve-head">管理员快捷结单</div>
                   <input type="text" id="fb-resolve-note" class="input" placeholder="可选：填写一条处理结论（会同步发送为开发者回复）…" />
                   <div class="form-row" style="justify-content:flex-end;gap:8px;margin-top:8px;flex-wrap:wrap">
                     ${
                       isClosed
                         ? `<button type="button" class="btn btn-sm" data-fb-resolve="reopen">重新打开</button>`
                         : `
                           <button type="button" class="btn btn-sm" data-fb-resolve="not_planned">标记暂不采纳</button>
                           <button type="button" class="btn btn-primary btn-sm" data-fb-resolve="completed">标记已解决</button>
                         `
                     }
                   </div>
                 </div>`
              : ""
          }
        </div>
        `,
        { wide: true }
      );

      const refreshDetailBtn = document.getElementById("btn-fb-detail-refresh");
      if (refreshDetailBtn) {
        refreshDetailBtn.onclick = async () => {
          refreshDetailBtn.disabled = true;
          refreshDetailBtn.textContent = "同步中…";
          try {
            const res = await request(`/api/feedback/${encodeURIComponent(item.id)}?refresh=true`);
            if (res && res.item) {
              _items = _items.map((x) => (x.id === res.item.id ? res.item : x));
              if (listEl) {
                listEl.innerHTML = _renderItemsListHtml();
                _bindListEvents(listEl);
              }
              renderDetailModalContent(res.item, false);
              toast("已拉取最新处理进展与回复", "info");
            }
          } catch (err) {
            toast((err && err.message) || "刷新失败", "error");
            refreshDetailBtn.disabled = false;
            refreshDetailBtn.textContent = "刷新最新回复";
          }
        };
      }

      const replyForm = document.getElementById("fb-reply-form");
      if (replyForm) {
        replyForm.onsubmit = async (e) => {
          e.preventDefault();
          const inputEl = document.getElementById("fb-reply-input");
          const text = (inputEl && inputEl.value || "").trim();
          if (!text) return toast("请输入回复内容", "warning");
          const sendBtn = document.getElementById("btn-fb-reply-send");
          sendBtn.disabled = true;
          sendBtn.textContent = "发送中…";
          try {
            const res = await request(`/api/feedback/${encodeURIComponent(item.id)}/comments`, {
              method: "POST",
              body: JSON.stringify({ body: text }),
            });
            if (res && res.item) {
              _items = _items.map((x) => (x.id === res.item.id ? res.item : x));
              if (listEl) {
                listEl.innerHTML = _renderItemsListHtml();
                _bindListEvents(listEl);
              }
              renderDetailModalContent(res.item, false);
              toast("回复已发送", "success");
            }
          } catch (err) {
            toast((err && err.message) || "发送回复失败", "error");
            sendBtn.disabled = false;
            sendBtn.textContent = "发送回复";
          }
        };
      }

      document.querySelectorAll("[data-fb-resolve]").forEach((btn) => {
        btn.onclick = async () => {
          const action = btn.dataset.fbResolve;
          const noteEl = document.getElementById("fb-resolve-note");
          const resolution_note = (noteEl && noteEl.value || "").trim();
          btn.disabled = true;
          try {
            const res = await request(`/api/feedback/${encodeURIComponent(item.id)}/resolve`, {
              method: "POST",
              body: JSON.stringify({ action, resolution_note }),
            });
            if (res && res.item) {
              _items = _items.map((x) => (x.id === res.item.id ? res.item : x));
              if (listEl) {
                listEl.innerHTML = _renderItemsListHtml();
                _bindListEvents(listEl);
              }
              renderDetailModalContent(res.item, false);
              toast("处理状态已更新", "success");
            }
          } catch (err) {
            toast((err && err.message) || "更新状态失败", "error");
            btn.disabled = false;
          }
        };
      });
    };

    if (cached) {
      renderDetailModalContent(cached, cached.github_issue_number > 0);
    }
    try {
      const res = await request(`/api/feedback/${encodeURIComponent(feedbackId)}?refresh=true`);
      if (res && res.item) {
        _items = _items.map((x) => (x.id === res.item.id ? res.item : x));
        if (listEl) {
          listEl.innerHTML = _renderItemsListHtml();
          _bindListEvents(listEl);
        }
        renderDetailModalContent(res.item, false);
      }
    } catch (err) {
      if (!cached) toast((err && err.message) || "加载反馈详情失败", "error");
      else renderDetailModalContent(cached, false);
    }
  }

  async function _openAdminConfigModal(onSaved) {
    let cfg = null;
    try {
      const res = await request("/api/feedback/config");
      cfg = res.config;
    } catch (err) {
      toast((err && err.message) || "加载 GitHub 仓库配置失败", "error");
      return;
    }
    const labelsStr = Array.isArray(cfg.default_labels) ? cfg.default_labels.join(", ") : "clotho-feedback";
    const configScope = cfg.config_scope || "server_global";
    const hubUrl = cfg.hub_url || "https://clotho-server.top";
    const scopeBannerHtml =
      configScope === "local_unbound"
        ? `
          <div class="fb-cfg-scope-banner is-warn">
            <div class="fb-cfg-scope-head">
              <strong>当前处于桌面本地模式（未绑定云端管理员账号）</strong>
              <button type="button" class="btn btn-sm" id="btn-fb-goto-cloud-bind">前往绑定云端账号</button>
            </div>
            <p>
              云端中心（<code>${escapeHtml(hubUrl)}</code>）当前状态：
              <strong>${cfg.hub_configured ? `已配置（${escapeHtml(cfg.hub_repo || cfg.repo)}）` : "尚未配置"}</strong>。
              在此直接保存仅作用于本机；绑定云端管理员账号后即可实现<strong>一次配置、桌面端 / 移动端 / 网页端及全部用户共用</strong>。
            </p>
          </div>
        `
        : `
          <div class="fb-cfg-scope-banner is-global">
            <div class="fb-cfg-scope-head">
              <strong>全端统一全局配置（仅管理员可修改）</strong>
              <span class="badge badge-done">${configScope === "cloud_global" ? `已连接 ${escapeHtml(hubUrl)}` : "云端中心生效中"}</span>
            </div>
            <p>在此保存一次后，桌面端、移动端、网页端以及全部用户提交反馈时均自动共用此配置，无需在各端重复设置。</p>
          </div>
        `;
    const tokenHint = cfg.has_token
      ? `当前已配置 Token（来源：${cfg.token_source === "db" ? "后台加密存储" : "环境变量 GITHUB_FEEDBACK_TOKEN"}，掩码：${cfg.token_masked}）。留空保存将保留原 Token。`
      : "尚未配置 Token。请前往 GitHub Fine-grained tokens 选择 Only select repositories 勾选目标仓库，并将 Issues 权限设为 Read and write。";

    openModal(
      `
      <div class="card-header">
        <h2 class="card-title">GitHub 意见反馈仓库配置</h2>
        ${CLOSE_ICON_BTN}
      </div>
      <div class="fb-config-modal-body">
        ${scopeBannerHtml}
        <div class="field">
          <label class="field-label" for="fb-cfg-repo">目标 GitHub 仓库（owner/repo）</label>
          <input type="text" id="fb-cfg-repo" class="input" value="${escapeHtml(cfg.repo || "DymoneLewis/Clotho")}" placeholder="DymoneLewis/Clotho" />
        </div>
        <div class="field" style="margin-top:12px">
          <label class="field-label" for="fb-cfg-token">GitHub Personal Access Token</label>
          <input type="password" id="fb-cfg-token" class="input" autocomplete="new-password" placeholder="${cfg.has_token ? "已配置，留空保持不变" : "github_pat_... 或 ghp_..."}" />
          <p class="page-sub" style="margin:6px 0 0;font-size:12px;line-height:1.5">${escapeHtml(tokenHint)}</p>
        </div>
        <div class="field" style="margin-top:12px">
          <label class="field-label" for="fb-cfg-labels">默认附加标签（英文逗号分隔）</label>
          <input type="text" id="fb-cfg-labels" class="input" value="${escapeHtml(labelsStr)}" placeholder="clotho-feedback" />
        </div>
        <div class="fb-cfg-switch-row" style="margin-top:12px">
          <label class="fb-check-label">
            <input type="checkbox" id="fb-cfg-enabled" ${cfg.enabled ? "checked" : ""} />
            <span>启用提交反馈时自动同步至 GitHub Issue</span>
          </label>
          ${
            cfg.token_source === "db"
              ? `<label class="fb-check-label" style="color:var(--danger)"><input type="checkbox" id="fb-cfg-clear-tok" /><span>清除已保存 Token</span></label>`
              : ""
          }
        </div>
        <div id="fb-cfg-test-msg" class="fb-cfg-test-msg hidden"></div>
        <div class="form-row" style="justify-content:flex-end;gap:8px;margin-top:16px">
          <button type="button" class="btn btn-sm" id="btn-fb-cfg-test">测试连接</button>
          <button type="button" class="btn btn-primary btn-sm" id="btn-fb-cfg-save">保存配置</button>
        </div>
      </div>
      `
    );

    const repoEl = document.getElementById("fb-cfg-repo");
    const tokenEl = document.getElementById("fb-cfg-token");
    const labelsEl = document.getElementById("fb-cfg-labels");
    const enabledEl = document.getElementById("fb-cfg-enabled");
    const clearEl = document.getElementById("fb-cfg-clear-tok");
    const testMsgEl = document.getElementById("fb-cfg-test-msg");
    const gotoBindBtn = document.getElementById("btn-fb-goto-cloud-bind");
    if (gotoBindBtn) {
      gotoBindBtn.onclick = () => {
        closeModal();
        if (state) state.settingsTab = "security";
        const settingsNav = document.querySelector('[data-view="settings"]');
        if (settingsNav) settingsNav.click();
      };
    }

    document.getElementById("btn-fb-cfg-test").onclick = async () => {
      const btn = document.getElementById("btn-fb-cfg-test");
      btn.disabled = true;
      btn.textContent = "测试中…";
      testMsgEl.classList.add("hidden");
      try {
        const res = await request("/api/feedback/config/test", {
          method: "POST",
          body: JSON.stringify({
            repo: (repoEl.value || "").trim(),
            token: (tokenEl.value || "").trim() || undefined,
          }),
        });
        testMsgEl.textContent = res.detail || (res.ok ? "连接成功" : "连接失败");
        testMsgEl.className = `fb-cfg-test-msg ${res.ok ? "is-ok" : "is-err"}`;
      } catch (err) {
        testMsgEl.textContent = (err && err.message) || "测试失败";
        testMsgEl.className = "fb-cfg-test-msg is-err";
      } finally {
        btn.disabled = false;
        btn.textContent = "测试连接";
      }
    };

    document.getElementById("btn-fb-cfg-save").onclick = async () => {
      const btn = document.getElementById("btn-fb-cfg-save");
      btn.disabled = true;
      btn.textContent = "保存中…";
      try {
        const labels = (labelsEl.value || "")
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean);
        await request("/api/feedback/config", {
          method: "PUT",
          body: JSON.stringify({
            repo: (repoEl.value || "").trim(),
            token: (tokenEl.value || "").trim() || undefined,
            clear_token: Boolean(clearEl && clearEl.checked),
            enabled: Boolean(enabledEl.checked),
            default_labels: labels,
          }),
        });
        closeModal();
        toast(
          configScope === "local_unbound"
            ? "已保存本机反馈仓库配置（如需全端通用请绑定云端管理员账号）"
            : "GitHub 全局反馈仓库配置已保存，全端与所有用户立即生效",
          "success"
        );
        if (typeof onSaved === "function") onSaved();
      } catch (err) {
        toast((err && err.message) || "保存配置失败", "error");
        btn.disabled = false;
        btn.textContent = "保存配置";
      }
    };
  }

  async function _fetchFeedbackData() {
    const res = await request(`/api/feedback?scope=${encodeURIComponent(_listScope)}`);
    _items = Array.isArray(res.items) ? res.items : [];
    _githubMeta = res.github || _githubMeta;
    _isAdmin = Boolean(res.is_admin);
  }

  function _bindListEvents(listContainer) {
    if (!listContainer) return;
    listContainer.querySelectorAll("[data-fb-open-detail]").forEach((el) => {
      el.onclick = () => {
        const fid = el.dataset.fbOpenDetail;
        if (fid) _openFeedbackDetailModal(fid, listContainer);
      };
    });

    listContainer.querySelectorAll("[data-fb-retry]").forEach((btn) => {
      btn.onclick = async () => {
        const fid = btn.dataset.fbRetry;
        btn.disabled = true;
        btn.textContent = "同步中…";
        try {
          const res = await request(`/api/feedback/${encodeURIComponent(fid)}/sync`, { method: "POST" });
          const updated = res.item;
          if (updated) {
            _items = _items.map((x) => (x.id === updated.id ? updated : x));
            if (updated.github_issue_number > 0) {
              toast(`反馈已同步受理（#${updated.github_issue_number}）`, "success");
            } else {
              toast(updated.sync_error || "尚未完成同步，请检查仓库配置", "warning");
            }
          }
          listContainer.innerHTML = _renderItemsListHtml();
          _bindListEvents(listContainer);
        } catch (err) {
          toast((err && err.message) || "同步失败", "error");
          btn.disabled = false;
          btn.textContent = "重新同步";
        }
      };
    });

    listContainer.querySelectorAll("[data-fb-delete]").forEach((btn) => {
      btn.onclick = async () => {
        const fid = btn.dataset.fbDelete;
        const ok = await showConfirmDialog({
          title: "删除本地反馈记录",
          message: "确认删除这条反馈记录吗？删除后将不再在列表中显示。",
          confirmText: "确认删除",
          danger: true,
        });
        if (!ok) return;
        try {
          await request(`/api/feedback/${encodeURIComponent(fid)}`, { method: "DELETE" });
          _items = _items.filter((x) => x.id !== fid);
          listContainer.innerHTML = _renderItemsListHtml();
          _bindListEvents(listContainer);
          toast("已删除反馈记录", "info");
        } catch (err) {
          toast((err && err.message) || "删除失败", "error");
        }
      };
    });
  }

  async function renderFeedbackView(navCtx) {
    const container = document.getElementById("view-container");
    if (!container) return;
    container.innerHTML = `<div class="loading-state">正在加载意见反馈…</div>`;

    try {
      await _fetchFeedbackData();
    } catch (err) {
      if (isNavStale(navCtx, "feedback")) return;
      container.innerHTML = `<div class="card"><div class="empty-state">${escapeHtml((err && err.message) || "加载意见反馈失败")}</div></div>`;
      return;
    }
    if (isNavStale(navCtx, "feedback")) return;

    const activeCatObj = CATEGORIES.find((c) => c.id === _selectedCategory) || CATEGORIES[0];

    container.innerHTML = `
      <div class="notion-page-header">
        <div class="notion-page-top">
          <div>
            <div class="notion-page-title-wrap">
              <h1 class="page-title">意见反馈</h1>
              ${renderInfoTip("提交的问题和建议会实时同步到研发跟进队列，你可以在本页直接查看处理进度、处理结论和开发者回复。")}
            </div>
            <p class="page-sub">遇到 Bug、灵感建议或体验细节，直接在这里提交，并可随时在本页追踪处理进展与回复</p>
          </div>
          <div class="fb-header-actions">
            ${
              _isAdmin
                ? `<button type="button" class="btn btn-sm fb-repo-pill" id="btn-fb-admin-config">
                     <span class="fb-conn-dot ${_githubMeta.configured ? "is-ok" : "is-warn"}"></span>
                     <span>GitHub 仓库配置</span>
                   </button>`
                : ""
            }
          </div>
        </div>
      </div>

      <div class="fb-grid">
        <section class="card fb-compose-card">
          <div class="card-header">
            <h2 class="card-title">新建反馈</h2>
          </div>

          <div id="fb-last-result">${_renderLastResultHtml()}</div>

          <form id="fb-create-form" class="fb-form">
            <div class="field">
              <label class="field-label">反馈类型</label>
              <div class="fb-cat-grid" id="fb-cat-grid">
                ${CATEGORIES.map(
                  (c) => `
                  <button type="button" class="fb-cat-card ${_selectedCategory === c.id ? "active" : ""}" data-fb-cat="${c.id}">
                    <strong>${escapeHtml(c.label)}</strong>
                    <small>${escapeHtml(c.desc)}</small>
                  </button>`
                ).join("")}
              </div>
            </div>

            <div class="field">
              <label class="field-label">涉及模块</label>
              <div class="fb-module-chips" id="fb-module-chips">
                ${MODULES.map(
                  (m) => `<button type="button" class="chip-btn ${_selectedModule === m ? "active" : ""}" data-fb-mod="${escapeHtml(m)}">${escapeHtml(m)}</button>`
                ).join("")}
              </div>
            </div>

            <div class="field">
              <label class="field-label" for="fb-title">问题或建议标题 *</label>
              <input type="text" id="fb-title" class="input" maxlength="160" required placeholder="用一句话概括你遇到的问题或想要的改进…" />
            </div>

            <div class="field">
              <label class="field-label" for="fb-desc">详细说明 *</label>
              <textarea id="fb-desc" class="textarea" rows="6" maxlength="8000" required placeholder="${escapeHtml(activeCatObj.placeholder)}"></textarea>
            </div>

            <div class="field">
              <label class="field-label" for="fb-contact">联系方式（可选）</label>
              <input type="text" id="fb-contact" class="input" maxlength="120" placeholder="例如邮箱或微信号，便于进一步沟通细节" />
            </div>

            <div class="fb-form-footer">
              <label class="fb-check-label">
                <input type="checkbox" id="fb-include-env" checked />
                <span>附带客户端环境信息</span>
                ${renderInfoTip("仅包含主题模式、交互模式、视口尺寸、语言与系统平台，不包含任何个人日程、目标或密码信息。")}
              </label>
              <button type="submit" class="btn btn-primary" id="btn-fb-submit">提交</button>
            </div>
          </form>
        </section>

        <section class="card fb-list-card">
          <div class="card-header fb-list-header">
            <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">
              <h2 class="card-title">${_isAdmin && _listScope === "all" ? "全部用户反馈" : "我的反馈记录"}</h2>
              ${
                _isAdmin
                  ? `
                <div class="apple-segmented fb-scope-seg" role="tablist">
                  <button type="button" class="apple-seg-btn ${_listScope === "mine" ? "active" : ""}" data-fb-scope="mine">我的</button>
                  <button type="button" class="apple-seg-btn ${_listScope === "all" ? "active" : ""}" data-fb-scope="all">全部</button>
                </div>`
                  : ""
              }
            </div>
            <button type="button" class="btn btn-sm" id="btn-fb-refresh-status" title="拉取最新处理进度与回复">刷新进展</button>
          </div>

          <div class="fb-filter-row" id="fb-filter-row">
            <button type="button" class="chip-btn ${_filterCategory === "all" ? "active" : ""}" data-fb-filter="all">全部</button>
            ${CATEGORIES.map(
              (c) => `<button type="button" class="chip-btn ${_filterCategory === c.id ? "active" : ""}" data-fb-filter="${c.id}">${escapeHtml(c.label)}</button>`
            ).join("")}
          </div>

          <div class="fb-items-list" id="fb-items-list">
            ${_renderItemsListHtml()}
          </div>
        </section>
      </div>
    `;

    const listEl = document.getElementById("fb-items-list");
    const descEl = document.getElementById("fb-desc");
    const titleEl = document.getElementById("fb-title");
    const contactEl = document.getElementById("fb-contact");
    const includeEnvEl = document.getElementById("fb-include-env");
    const resultEl = document.getElementById("fb-last-result");

    const bindLastResultBtn = () => {
      const btn = document.getElementById("btn-fb-open-last");
      if (btn) {
        btn.onclick = () => {
          const fid = btn.dataset.fbOpenDetail;
          if (fid) _openFeedbackDetailModal(fid, listEl);
        };
      }
    };

    _bindListEvents(listEl);
    bindLastResultBtn();

    const adminCfgBtn = document.getElementById("btn-fb-admin-config");
    if (adminCfgBtn) {
      adminCfgBtn.onclick = () => _openAdminConfigModal(() => renderFeedbackView(navCtx));
    }

    document.querySelectorAll("[data-fb-cat]").forEach((btn) => {
      btn.onclick = () => {
        _selectedCategory = btn.dataset.fbCat || "bug";
        document.querySelectorAll("[data-fb-cat]").forEach((b) => b.classList.toggle("active", b === btn));
        const obj = CATEGORIES.find((c) => c.id === _selectedCategory) || CATEGORIES[0];
        if (descEl) descEl.placeholder = obj.placeholder;
      };
    });

    document.querySelectorAll("[data-fb-mod]").forEach((btn) => {
      btn.onclick = () => {
        _selectedModule = btn.dataset.fbMod || "";
        document.querySelectorAll("[data-fb-mod]").forEach((b) => b.classList.toggle("active", b === btn));
      };
    });

    document.querySelectorAll("[data-fb-filter]").forEach((btn) => {
      btn.onclick = () => {
        _filterCategory = btn.dataset.fbFilter || "all";
        document.querySelectorAll("[data-fb-filter]").forEach((b) => b.classList.toggle("active", b === btn));
        if (listEl) {
          listEl.innerHTML = _renderItemsListHtml();
          _bindListEvents(listEl);
        }
      };
    });

    document.querySelectorAll("[data-fb-scope]").forEach((btn) => {
      btn.onclick = async () => {
        const nextScope = btn.dataset.fbScope || "mine";
        if (nextScope === _listScope) return;
        _listScope = nextScope;
        await renderFeedbackView(navCtx);
      };
    });

    const refreshBtn = document.getElementById("btn-fb-refresh-status");
    if (refreshBtn) {
      refreshBtn.onclick = async () => {
        refreshBtn.disabled = true;
        refreshBtn.textContent = "同步中…";
        try {
          const res = await request(`/api/feedback/sync-status?scope=${encodeURIComponent(_listScope)}`, { method: "POST" });
          if (Array.isArray(res.items)) _items = res.items;
          if (listEl) {
            listEl.innerHTML = _renderItemsListHtml();
            _bindListEvents(listEl);
          }
          const checked = (res.sync && res.sync.checked) || 0;
          const updated = (res.sync && res.sync.updated) || 0;
          toast(checked ? `已刷新 ${checked} 条反馈进展${updated ? `，有 ${updated} 条新动态` : ""}` : "暂无需要刷新的反馈记录", "info");
        } catch (err) {
          toast((err && err.message) || "刷新进展失败", "error");
        } finally {
          refreshBtn.disabled = false;
          refreshBtn.textContent = "刷新进展";
        }
      };
    }

    const formEl = document.getElementById("fb-create-form");
    if (formEl) {
      formEl.onsubmit = async (e) => {
        e.preventDefault();
        const title = (titleEl.value || "").trim();
        const description = (descEl.value || "").trim();
        if (!title || !description) {
          toast("请填写标题和详细说明", "warning");
          return;
        }
        const submitBtn = document.getElementById("btn-fb-submit");
        submitBtn.disabled = true;
        submitBtn.textContent = "正在提交…";
        try {
          const res = await request("/api/feedback", {
            method: "POST",
            body: JSON.stringify({
              category: _selectedCategory,
              module_name: _selectedModule,
              title,
              description,
              contact: (contactEl.value || "").trim(),
              client_meta: includeEnvEl && includeEnvEl.checked ? _collectClientMeta() : {},
            }),
          });
          const created = res.item;
          _lastCreatedItem = created;
          if (created) {
            _items = [created, ..._items.filter((x) => x.id !== created.id)];
          }
          titleEl.value = "";
          descEl.value = "";
          if (resultEl) {
            resultEl.innerHTML = _renderLastResultHtml();
            bindLastResultBtn();
          }
          if (listEl) {
            listEl.innerHTML = _renderItemsListHtml();
            _bindListEvents(listEl);
          }
          if (created && created.github_issue_number > 0) {
            toast(`反馈已提交受理（#${created.github_issue_number}）`, "success");
          } else {
            toast("反馈已保存", "info");
          }
        } catch (err) {
          toast((err && err.message) || "提交反馈失败", "error");
        } finally {
          submitBtn.disabled = false;
          submitBtn.textContent = "提交";
        }
      };
    }
  }

  return {
    renderFeedbackView,
  };
};
