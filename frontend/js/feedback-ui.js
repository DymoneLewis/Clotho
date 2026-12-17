/* Clotho — 意见反馈模块 (用户提交反馈 -> 自动创建 GitHub Issue + 进度同步 + 管理员仓库配置) */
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
  let _githubMeta = { configured: false, repo: "DymoneLewis/Clotho", repo_url: "https://github.com/DymoneLewis/Clotho", issues_url: "https://github.com/DymoneLewis/Clotho/issues" };
  let _isAdmin = false;
  let _lastCreatedItem = null;

  function _formatTime(iso) {
    if (!iso) return "";
    try {
      const d = new Date(iso);
      if (Number.isNaN(d.getTime())) return iso.slice(0, 16).replace("T", " ");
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
    const lang = (window.ClothoI18n && window.ClothoI18n.getLanguage && window.ClothoI18n.getLanguage()) || "zh-CN";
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

  function _renderSyncBadgeHtml(item) {
    if (item.github_issue_number > 0 && item.github_issue_url) {
      const isClosed = String(item.github_issue_state || "").toLowerCase() === "closed";
      return `
        <a class="fb-issue-pill ${isClosed ? "is-closed" : "is-open"}" href="${escapeHtml(item.github_issue_url)}" target="_blank" rel="noopener noreferrer" title="在 GitHub 查看此 Issue">
          <span class="fb-issue-dot"></span>
          <span>Issue #${item.github_issue_number} · ${isClosed ? "已解决" : "处理中"}</span>
          <span aria-hidden="true">↗</span>
        </a>
      `;
    }
    if (item.sync_status === "failed") {
      return `<span class="fb-issue-pill is-failed" title="${escapeHtml(item.sync_error || "同步失败")}">同步失败</span>`;
    }
    return `<span class="fb-issue-pill is-pending">待同步 GitHub</span>`;
  }

  function _renderItemsListHtml() {
    const filtered = _filterCategory === "all" ? _items : _items.filter((x) => x.category === _filterCategory);
    if (!filtered.length) {
      return `
        <div class="empty-state fb-empty">
          <p style="margin:0;font-weight:600;color:var(--text-strong)">还没有反馈记录</p>
          <p class="page-sub" style="margin:6px 0 0">在左侧写下你发现的问题或想法，提交后会直接转化为 GitHub Issue 持续跟进。</p>
        </div>
      `;
    }
    return filtered
      .map((item) => {
        const catObj = CATEGORIES.find((c) => c.id === item.category) || CATEGORIES[0];
        const unsynced = !(item.github_issue_number > 0 && item.github_issue_url);
        const showReporter = _isAdmin && _listScope === "all" && item.username;
        return `
          <article class="fb-item-card" data-fb-id="${escapeHtml(item.id)}">
            <div class="fb-item-head">
              <div class="fb-item-badges">
                <span class="badge fb-cat-badge is-${escapeHtml(item.category)}">${escapeHtml(catObj.label)}</span>
                ${item.module_name ? `<span class="badge badge-draft">${escapeHtml(item.module_name)}</span>` : ""}
                ${_renderSyncBadgeHtml(item)}
              </div>
              <button type="button" class="ghost-icon-btn fb-del-btn" data-fb-delete="${escapeHtml(item.id)}" title="删除本地反馈记录" aria-label="删除本地反馈记录">
                <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 4.2h11"/><path d="M5.8 4.2V2.9a.7.7 0 0 1 .7-.7h3a.7.7 0 0 1 .7.7v1.3"/><path d="M3.8 4.2l.7 8.9a1.1 1.1 0 0 0 1.1 1h4.8a1.1 1.1 0 0 0 1.1-1l.7-8.9"/></svg>
              </button>
            </div>
            <h3 class="fb-item-title">${escapeHtml(item.title)}</h3>
            <p class="fb-item-desc">${escapeHtml(item.description)}</p>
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
                    ? `
                      <button type="button" class="btn btn-sm" data-fb-retry="${escapeHtml(item.id)}">同步到 GitHub</button>
                      <a class="btn btn-ghost btn-sm" href="${escapeHtml(item.manual_github_url || _githubMeta.issues_url)}" target="_blank" rel="noopener noreferrer">手动提交 ↗</a>
                    `
                    : `<a class="btn btn-ghost btn-sm" href="${escapeHtml(item.github_issue_url)}" target="_blank" rel="noopener noreferrer">查看 Issue ↗</a>`
                }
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
    if (item.github_issue_number > 0 && item.github_issue_url) {
      return `
        <div class="fb-result-banner is-success">
          <div>
            <strong>已创建 GitHub Issue #${item.github_issue_number}</strong>
            <p class="page-sub" style="margin:3px 0 0">感谢反馈！你可以点击右侧链接随时在 GitHub 跟踪处理进度。</p>
          </div>
          <a class="btn btn-primary btn-sm" href="${escapeHtml(item.github_issue_url)}" target="_blank" rel="noopener noreferrer">打开 Issue #${item.github_issue_number} ↗</a>
        </div>
      `;
    }
    return `
      <div class="fb-result-banner is-warn">
        <div>
          <strong>反馈已保存，尚未自动推送至 GitHub</strong>
          <p class="page-sub" style="margin:3px 0 0">${escapeHtml(item.sync_error || "当前未配置 GitHub Token，可等待管理员配置后一键同步，或点右侧直接预填提交。")}</p>
        </div>
        <a class="btn btn-sm" href="${escapeHtml(item.manual_github_url || _githubMeta.issues_url)}" target="_blank" rel="noopener noreferrer">前往 GitHub 预填提交 ↗</a>
      </div>
    `;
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
    const tokenHint = cfg.has_token
      ? `当前已配置 Token（来源：${cfg.token_source === "db" ? "后台加密存储" : "环境变量 GITHUB_FEEDBACK_TOKEN"}，掩码：${cfg.token_masked}）。留空保存将保留原 Token。`
      : "尚未配置 Token。请前往 GitHub Settings → Developer settings → Fine-grained tokens 为目标仓库勾选 Issues: Read and write 权限后粘贴到此处。";

    openModal(
      `
      <div class="card-header">
        <h2 class="card-title">GitHub 意见反馈仓库配置</h2>
        ${CLOSE_ICON_BTN}
      </div>
      <div class="fb-config-modal-body">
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
            <span>启用提交反馈时自动创建 GitHub Issue</span>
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
        toast("GitHub 反馈仓库配置已保存", "success");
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
              toast(`已成功创建 GitHub Issue #${updated.github_issue_number}`, "success");
            } else {
              toast(updated.sync_error || "尚未完成同步，请检查 GitHub Token 配置", "warning");
            }
          }
          listContainer.innerHTML = _renderItemsListHtml();
          _bindListEvents(listContainer);
        } catch (err) {
          toast((err && err.message) || "同步失败", "error");
          btn.disabled = false;
          btn.textContent = "同步到 GitHub";
        }
      };
    });

    listContainer.querySelectorAll("[data-fb-delete]").forEach((btn) => {
      btn.onclick = async () => {
        const fid = btn.dataset.fbDelete;
        const ok = await showConfirmDialog({
          title: "删除本地反馈记录",
          message: "这只会移除你在 Clotho 内的本地记录，已创建的 GitHub Issue 会继续保留在仓库中。",
          confirmText: "确认删除",
          danger: true,
        });
        if (!ok) return;
        try {
          await request(`/api/feedback/${encodeURIComponent(fid)}`, { method: "DELETE" });
          _items = _items.filter((x) => x.id !== fid);
          listContainer.innerHTML = _renderItemsListHtml();
          _bindListEvents(listContainer);
          toast("已删除本地反馈记录", "info");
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
    const repoName = _githubMeta.repo || "DymoneLewis/Clotho";

    container.innerHTML = `
      <div class="notion-page-header">
        <div class="notion-page-top">
          <div>
            <div class="notion-page-title-wrap">
              <h1 class="page-title">意见反馈</h1>
              ${renderInfoTip("提交的问题和建议会自动转化为目标 GitHub 仓库里的 Issue，方便追踪处理状态与版本修复进展。")}
            </div>
            <p class="page-sub">遇到 Bug、灵感建议或体验细节，直接在这里告诉我，提交后自动同步为 GitHub Issue</p>
          </div>
          <div class="fb-header-actions">
            <a class="btn btn-sm fb-repo-pill" href="${escapeHtml(_githubMeta.issues_url || `https://github.com/${repoName}/issues`)}" target="_blank" rel="noopener noreferrer" title="打开 GitHub Issues 列表">
              <span class="fb-conn-dot ${_githubMeta.configured ? "is-ok" : "is-warn"}"></span>
              <span>${escapeHtml(repoName)}</span>
              <span aria-hidden="true">↗</span>
            </a>
            ${
              _isAdmin
                ? `<button type="button" class="btn btn-sm" id="btn-fb-admin-config">GitHub 仓库配置</button>`
                : ""
            }
          </div>
        </div>
      </div>

      <div class="fb-grid">
        <section class="card fb-compose-card">
          <div class="card-header">
            <h2 class="card-title">新建反馈</h2>
            <span class="badge badge-draft">${_githubMeta.configured ? "自动创建 GitHub Issue" : "保存本地 · 支持一键预填 GitHub"}</span>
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
              <input type="text" id="fb-contact" class="input" maxlength="120" placeholder="例如 GitHub @用户名 或邮箱，方便我们在 Issue 中联系你" />
            </div>

            <div class="fb-form-footer">
              <label class="fb-check-label">
                <input type="checkbox" id="fb-include-env" checked />
                <span>附带客户端环境信息</span>
                ${renderInfoTip("仅包含主题模式、交互模式、视口尺寸、语言与系统平台，不包含任何个人日程、目标或密码信息。")}
              </label>
              <button type="submit" class="btn btn-primary" id="btn-fb-submit">提交并创建 Issue</button>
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
            <button type="button" class="btn btn-sm" id="btn-fb-refresh-status" title="从 GitHub 同步最新 Issue 处理状态">刷新状态</button>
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

    _bindListEvents(listEl);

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
          toast(checked ? `已核对 ${checked} 条 Issue 状态${updated ? `，更新 ${updated} 条` : ""}` : "暂无已关联的 GitHub Issue", "info");
        } catch (err) {
          toast((err && err.message) || "刷新状态失败", "error");
        } finally {
          refreshBtn.disabled = false;
          refreshBtn.textContent = "刷新状态";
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
          if (resultEl) resultEl.innerHTML = _renderLastResultHtml();
          if (listEl) {
            listEl.innerHTML = _renderItemsListHtml();
            _bindListEvents(listEl);
          }
          if (created && created.github_issue_number > 0) {
            toast(`已创建 GitHub Issue #${created.github_issue_number}`, "success");
          } else {
            toast("反馈已保存，待同步至 GitHub", "info");
          }
        } catch (err) {
          toast((err && err.message) || "提交反馈失败", "error");
        } finally {
          submitBtn.disabled = false;
          submitBtn.textContent = "提交并创建 Issue";
        }
      };
    }
  }

  return {
    renderFeedbackView,
  };
};
