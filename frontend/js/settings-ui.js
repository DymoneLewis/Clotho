/* Clotho — Settings, AI Model Providers, Integrations, Security/Backup, Trash & Notifications */
window.ClothoSettingsUI = function initClothoSettingsUI(ctx) {
  const { request, downloadAuthenticated, escapeHtml, renderMarkdown, todayStr, setToken } = window.ClothoAPI;
  const {
    LEVEL_CN,
    CLOSE_ICON_BTN,
    renderInfoTip,
    showConfirmDialog,
    copyText,
    toast,
    openModal,
    closeModal,
    formatLocalHHMM,
  } = window.ClothoUI;
  const {
    state,
    isNavStale,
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
  } = ctx;

  // =========================================================================
  // VIEW 5: SYSTEM SETTINGS (系统设置 — 整合模型、主题、个人信息与工作区配置)
  // =========================================================================
  const SETTINGS_GROUPS = [
    {
      id: "system",
      label: "系统设置",
      sections: [
        { id: "models", label: "AI 模型管理" },
        { id: "appearance", label: "主题与外观" },
        { id: "notion", label: "生态联动" },
        { id: "schedule", label: "定时规划与复盘" },
        { id: "notifications", label: "双端推送提醒" },
      ],
    },
    {
      id: "user",
      label: "用户信息",
      sections: [
        { id: "profile", label: "个人信息与账号" },
        { id: "general", label: "作息、时区与同步" },
        { id: "memories", label: "个人规划记忆" },
      ],
    },
    {
      id: "security_ops",
      label: "安全与数据",
      sections: [
        { id: "storage_sync", label: "数据存储与云同步" },
        { id: "security", label: "安全与加密" },
        { id: "backup_export", label: "备份与导出" },
        { id: "admin_roster", label: "管理员名单", adminOnly: true },
        { id: "scheduler_jobs", label: "后台活跃定时任务", adminOnly: true },
        { id: "logs", label: "运行日志", adminOnly: true },
      ],
    },
  ];

  const LEGACY_TAB_TO_GROUP = {
    system: { group: "system", anchor: null },
    models: { group: "system", anchor: "models" },
    appearance: { group: "system", anchor: "appearance" },
    notion: { group: "system", anchor: "notion" },
    schedule: { group: "system", anchor: "schedule" },
    notifications: { group: "system", anchor: "notifications" },
    user: { group: "user", anchor: null },
    profile: { group: "user", anchor: "profile" },
    general: { group: "user", anchor: "general" },
    memories: { group: "user", anchor: "memories" },
    security_ops: { group: "security_ops", anchor: null },
    storage_sync: { group: "security_ops", anchor: "storage_sync" },
    security: { group: "security_ops", anchor: "security" },
    backup_export: { group: "security_ops", anchor: "backup_export" },
    admin_roster: { group: "security_ops", anchor: "admin_roster" },
    scheduler_jobs: { group: "security_ops", anchor: "scheduler_jobs" },
    logs: { group: "security_ops", anchor: "logs" },
  };

  function resolveSettingsGroupAndAnchor(rawTab, isAdmin) {
    const mapped = LEGACY_TAB_TO_GROUP[rawTab] || { group: "system", anchor: null };
    if ((mapped.anchor === "logs" || mapped.anchor === "scheduler_jobs" || mapped.anchor === "admin_roster") && !isAdmin) {
      return { group: "security_ops", anchor: "security" };
    }
    return mapped;
  }

  function getVisibleSectionsForGroup(groupId, isAdmin) {
    const grp = SETTINGS_GROUPS.find((g) => g.id === groupId) || SETTINGS_GROUPS[0];
    return grp.sections.filter((s) => !s.adminOnly || isAdmin);
  }

  async function renderActiveSettingsTabContent(scrollAnchor = null) {
    const isAdmin = isCurrentUserAdmin();
    const { group: groupId, anchor } = resolveSettingsGroupAndAnchor(state.settingsTab, isAdmin);
    state.settingsTab = groupId;
    try {
      sessionStorage.setItem("clotho_settings_tab", groupId);
      localStorage.setItem("clotho_settings_tab", groupId);
    } catch {}
    const targetAnchor = scrollAnchor || anchor;
    const sections = getVisibleSectionsForGroup(groupId, isAdmin);
    const bodyRoot = document.getElementById("settings-body");
    const tocMount = document.getElementById("settings-toc-mount");
    if (!bodyRoot) return;

    bodyRoot.innerHTML = sections
      .map(
        (s) => `
        <section class="settings-section-anchor" id="sec-${s.id}">
          <div class="settings-section-divider">
            <h2 class="settings-section-heading">${escapeHtml(s.label)}</h2>
          </div>
          <div id="sec-body-${s.id}" class="settings-section-body">
            <div class="glass-panel"><div class="empty-state" style="padding:20px">加载中…</div></div>
          </div>
        </section>`
      )
      .join("");

    let tocHandle = null;
    if (tocMount && window.ClothoComponents) {
      tocHandle = window.ClothoComponents.mountTocRail(tocMount, {
        key: "settings-toc",
        title: "本页目录",
        offsetTop: 88,
        isActiveView: () => state.view === "settings",
        items: sections.map((s) => ({ id: `sec-${s.id}`, label: s.label, level: 1 })),
      });
    }

    const renderers = {
      models: () => renderModelsSettingsTab(document.getElementById("sec-body-models")),
      appearance: () => renderAppearanceSettingsTab(document.getElementById("sec-body-appearance")),
      notion: () => renderNotionSettingsTab(document.getElementById("sec-body-notion")),
      schedule: () => renderScheduleSettingsTab(document.getElementById("sec-body-schedule")),
      notifications: () => renderNotificationsSettingsTab(document.getElementById("sec-body-notifications")),
      profile: () => renderProfileSettingsTab(document.getElementById("sec-body-profile")),
      general: () => renderGeneralSettingsTab(document.getElementById("sec-body-general")),
      memories: () => renderMemoriesSettingsTab(document.getElementById("sec-body-memories")),
      storage_sync: () => renderStorageSyncSettingsTab(document.getElementById("sec-body-storage_sync")),
      security: () => renderSecuritySettingsTab(document.getElementById("sec-body-security")),
      backup_export: () => renderBackupExportSettingsTab(document.getElementById("sec-body-backup_export")),
      admin_roster: () => renderAdminRosterSettingsTab(document.getElementById("sec-body-admin_roster")),
      scheduler_jobs: () => renderSchedulerJobsSettingsTab(document.getElementById("sec-body-scheduler_jobs")),
      logs: () => renderLogsSettingsTab(document.getElementById("sec-body-logs")),
    };

    await Promise.all(
      sections.map(async (s) => {
        if (renderers[s.id]) {
          try {
            await renderers[s.id]();
          } catch (err) {
            const slot = document.getElementById(`sec-body-${s.id}`);
            if (slot) slot.innerHTML = `<div class="card"><div class="empty-state">加载失败：${escapeHtml((err && err.message) || "未知错误")}</div></div>`;
          }
        }
      })
    );

    const firstSectionId = sections[0] ? sections[0].id : null;
    if (targetAnchor && targetAnchor !== firstSectionId && sections.some((s) => s.id === targetAnchor)) {
      const doScroll = () => {
        if (state.view !== "settings") return;
        const el = document.getElementById(`sec-${targetAnchor}`);
        if (!el) return;
        let layoutTop = 0;
        let cur = el;
        while (cur) {
          layoutTop += cur.offsetTop || 0;
          cur = cur.offsetParent;
        }
        window.scrollTo({ top: Math.max(0, layoutTop - 88), behavior: "smooth" });
        if (tocHandle) tocHandle.setActive(`sec-${targetAnchor}`);
      };
      if (document.body.classList.contains("is-push-transitioning")) {
        setTimeout(doScroll, 380);
      } else {
        requestAnimationFrame(doScroll);
      }
    } else if (!targetAnchor) {
      window.scrollTo({ top: 0, behavior: "instant" });
    }
  }

  async function renderSettingsView(navCtx = null) {
    const seq = navCtx ? navCtx.navSeq : state._navSeq;
    if (!state._globalStatusLoaded) {
      await refreshGlobalStatus({ skipMe: Boolean(state.userProfile), deferJobs: true });
      if (isNavStale({ navSeq: seq }, "settings")) return;
    } else {
      refreshGlobalStatus({ skipMe: Boolean(state.userProfile), deferJobs: true }).catch(() => null);
    }
    const isAdmin = isCurrentUserAdmin();
    const { group: activeGroup, anchor: initialAnchor } = resolveSettingsGroupAndAnchor(state.settingsTab, isAdmin);
    state.settingsTab = activeGroup;

    const container = document.getElementById("view-container");
    container.innerHTML = `
      <div class="notion-page-header">
        <div class="notion-page-top">
          <div>
            <div class="notion-page-title-wrap">
              <h1 class="page-title">系统设置</h1>
            </div>
            <p class="page-sub">系统偏好、个人作息与数据安全统一管理，可通过右侧目录快速直达目标模块</p>
          </div>
        </div>
      </div>

      <div class="notion-tabs" id="settings-tabs-bar">
        ${SETTINGS_GROUPS.map(
          (g) => `<button type="button" class="notion-tab ${activeGroup === g.id ? "active" : ""}" data-stab="${g.id}">${escapeHtml(g.label)}</button>`
        ).join("")}
      </div>

      <div class="settings-with-toc">
        <div id="settings-body" class="settings-main-col"></div>
        <div id="settings-toc-mount" class="cc-toc-mount"></div>
      </div>
    `;

    document.querySelectorAll("#settings-tabs-bar [data-stab]").forEach((btn) => {
      btn.onclick = async () => {
        const nextTab = btn.dataset.stab;
        if (!nextTab || nextTab === state.settingsTab) return;
        state.settingsTab = nextTab;
        document.querySelectorAll("#settings-tabs-bar [data-stab]").forEach((b) => {
          b.classList.toggle("active", b.dataset.stab === nextTab);
        });
        window.scrollTo({ top: 0, behavior: "smooth" });
        await renderActiveSettingsTabContent(null);
        if (window.ClothoUI && typeof window.ClothoUI.applyViewBentoEffects === "function") {
          window.ClothoUI.applyViewBentoEffects(document.getElementById("settings-body"), { stagger: true });
        }
      };
    });

    await renderActiveSettingsTabContent(initialAnchor);
    if (window.ClothoUI && typeof window.ClothoUI.applyViewBentoEffects === "function") {
      window.ClothoUI.applyViewBentoEffects(document.getElementById("settings-body"), { stagger: false });
    }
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
        ${md ? `<div class="md-body modal-flat-scroll" style="padding:12px 14px;border:1px solid var(--border);border-radius:12px;background:var(--surface)">${renderMarkdown(md)}</div>` : `<div class="empty-state" style="padding:18px">暂无正文内容</div>`}`;
    } else if (entityType === "review") {
      contentHtml = `
        <div class="wizard-draft-preview" style="margin-bottom:12px">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:6px">
            <span class="badge badge-draft">${escapeHtml(LEVEL_CN[rec.level] || rec.level)}复盘 · ${escapeHtml(rec.period_key || "")}</span>
            <span class="badge badge-P2">完成率 ${rec.completion_rate || 0}% · P0 ${rec.p0_rate || 0}%</span>
          </div>
          <div class="wizard-draft-obj">${escapeHtml(rec.title || "")}</div>
        </div>
        <div class="md-body modal-flat-scroll" style="padding:12px 14px;border:1px solid var(--border);border-radius:12px;background:var(--surface)">${renderMarkdown(rec.markdown_content || "暂无正文内容")}</div>`;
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
            <h2 class="card-title">废弃保留策略 ${renderInfoTip("防误删回收站：废弃内容会在保留期内暂存，到期前随时可还原")}</h2>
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

  function renderAppearanceSettingsTab(targetEl = null) {
    const body = targetEl || document.getElementById("sec-body-appearance") || document.getElementById("settings-body");
    if (!body) return;
    const appCfg = (state.appSettings && state.appSettings.appearance_config) || {};
    const curMode = state.themeMode || appCfg.theme_mode || "system";
    const curBgEffect = state.bgEffect || appCfg.bg_effect || "stars";
    const curGlassEnabled = state.liquidGlassEnabled !== undefined ? state.liquidGlassEnabled : appCfg.liquid_glass_enabled !== false;
    const curInteractionMode = state.interactionMode || appCfg.interaction_mode || "traditional";
    const curLang = (window.ClothoI18n && window.ClothoI18n.getLang()) || appCfg.language || "zh-CN";
    const langOptions = (window.ClothoI18n && window.ClothoI18n.getSupportedLangs()) || [
      { code: "zh-CN", label: "简体中文" },
      { code: "zh-TW", label: "繁體中文" },
      { code: "en", label: "English" },
      { code: "ja", label: "日本語" },
    ];
    const curLangLabel = (langOptions.find((l) => l.code === curLang) || langOptions[0]).label;
    const curOpacity = Number.isFinite(state.glassOpacity)
      ? state.glassOpacity
      : Number(appCfg.liquid_glass_opacity ?? 0.58);
    const pct = Math.round(curOpacity * 100);
    const sysDark = _sysDarkMq && _sysDarkMq.matches;
    const bgLabelMap = { stars: "✦ 星星主题", snow: "下雪主题", off: "已关闭" };

    body.innerHTML = `
      <div class="card" style="margin-bottom:18px">
        <div class="card-header">
          <h2 class="card-title" style="display:inline-flex;align-items:center;gap:6px">
            <span>界面语言</span>
            ${renderInfoTip("支持简体中文、繁体中文、English 与日本語，切换后立即生效并同步至账号配置")}
          </h2>
          <span class="badge badge-approved" id="settings-lang-badge" data-no-i18n>${escapeHtml(curLangLabel)}</span>
        </div>
        <div id="settings-lang-seg-slot" data-no-i18n>
          ${
            window.ClothoComponents
              ? window.ClothoComponents.renderSegmented({
                  id: "settings-lang-seg",
                  ariaLabel: "Interface Language",
                  value: curLang,
                  options: langOptions.map((l) => ({ value: l.code, label: l.label })),
                })
              : ""
          }
        </div>
      </div>

      <div class="card" style="margin-bottom:18px">
        <div class="card-header">
          <h2 class="card-title" style="display:inline-flex;align-items:center;gap:6px">
            <span>交互模式切换</span>
            ${renderInfoTip("可随时在顶部导航或此处自由切换工作方式，两套模式共享同一份目标、计划与日程数据")}
          </h2>
          <span class="badge badge-approved" id="interaction-mode-badge">${curInteractionMode === "agent" ? "对话模式" : "传统模式"}</span>
        </div>
        <div class="bg-effect-grid">
          <button type="button" class="theme-mode-card ${curInteractionMode === "traditional" ? "active" : ""}" data-settings-interaction="traditional">
            <div class="theme-mode-name">传统工作台模式</div>
            <div class="theme-mode-desc">经典表单与面板视图 · 适合手动微调每一条 OKR、草案和日程</div>
          </button>
          <button type="button" class="theme-mode-card ${curInteractionMode === "agent" ? "active" : ""}" data-settings-interaction="agent">
            <div class="theme-mode-name">对话引导模式</div>
            <div class="theme-mode-desc">像跟搭档聊天一样轻松规划 · 选择题定目标、悬浮球调日程、30 秒看复盘</div>
          </button>
        </div>
      </div>

      <div class="card" style="margin-bottom:18px">
        <div class="card-header">
          <h2 class="card-title" style="display:inline-flex;align-items:center;gap:6px">
            <span>动态背景主题</span>
            ${renderInfoTip("星星与雪花会在模块容器顶部浅浅堆叠一层，满载时自动滑落，打字输入时触发轻颤跃起；也可彻底关闭动态背景以获得最纯净省电体验")}
          </h2>
          <span class="badge badge-approved" id="bg-effect-badge">${bgLabelMap[curBgEffect] || "✦ 星星主题"}</span>
        </div>
        <div class="bg-effect-grid is-3col">
          <button type="button" class="theme-mode-card ${curBgEffect === "stars" ? "active" : ""}" data-bg-effect="stars">
            <div class="theme-mode-name">✦ 星星主题</div>
            <div class="theme-mode-desc">浅金星辰随今日完成率点亮 · 满载带拖尾滑落</div>
          </button>
          <button type="button" class="theme-mode-card ${curBgEffect === "snow" ? "active" : ""}" data-bg-effect="snow">
            <div class="theme-mode-name">下雪主题</div>
            <div class="theme-mode-desc">冬日晶莹飘雪与轻霜檐雪 · 满载慢悠悠飘落</div>
          </button>
          <button type="button" class="theme-mode-card ${curBgEffect === "off" ? "active" : ""}" data-bg-effect="off">
            <div class="theme-mode-name">关闭动态背景</div>
            <div class="theme-mode-desc">纯色极简画布 · 零粒子绘制，专注省电</div>
          </button>
        </div>
        <div id="bg-motion-row" class="${curBgEffect === "off" ? "hidden" : ""}" style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-top:14px;padding-top:12px;border-top:1px solid var(--border)">
          <div style="display:inline-flex;align-items:center;gap:6px">
            <span style="font-size:13px;font-weight:600;color:var(--text-strong)">粒子动态效果</span>
            ${renderInfoTip("开启后呈现飘落、堆叠与输入轻颤；切换为静态可省电并遵循系统减弱动态效果设置")}
          </div>
          <div class="apple-segmented" role="group" aria-label="粒子动态效果开关">
            <button type="button" class="apple-seg-btn ${localStorage.getItem("clotho_bg_motion") !== "static" ? "active" : ""}" data-bg-motion="on">动态飘落</button>
            <button type="button" class="apple-seg-btn ${localStorage.getItem("clotho_bg_motion") === "static" ? "active" : ""}" data-bg-motion="static">静态省电</button>
          </div>
        </div>
      </div>

      <div class="card" style="margin-bottom:18px">
        <div class="card-header">
          <h2 class="card-title" style="display:inline-flex;align-items:center;gap:6px">
            <span>主题模式</span>
            ${renderInfoTip("选择浅色、深色或自动跟随操作系统外观实时切换")}
          </h2>
          <span class="badge badge-draft">当前系统偏好：${sysDark ? "深色" : "浅色"}</span>
        </div>
        <div class="theme-mode-grid">
          <button type="button" class="theme-mode-card ${curMode === "light" ? "active" : ""}" data-theme-choice="light">
            <div class="theme-preview-swatch swatch-light">
              <span class="swatch-dot"></span><span class="swatch-bar"></span>
            </div>
            <div class="theme-mode-name">浅色模式</div>
            <div class="theme-mode-desc">纯净白底</div>
          </button>
          <button type="button" class="theme-mode-card ${curMode === "dark" ? "active" : ""}" data-theme-choice="dark">
            <div class="theme-preview-swatch swatch-dark">
              <span class="swatch-dot"></span><span class="swatch-bar"></span>
            </div>
            <div class="theme-mode-name">深色模式</div>
            <div class="theme-mode-desc">深邃黑底</div>
          </button>
          <button type="button" class="theme-mode-card ${curMode === "system" ? "active" : ""}" data-theme-choice="system">
            <div class="theme-preview-swatch swatch-system">
              <span class="swatch-dot"></span><span class="swatch-bar"></span>
            </div>
            <div class="theme-mode-name">跟随系统</div>
            <div class="theme-mode-desc">随系统自动切换</div>
          </button>
        </div>
      </div>

      <div class="card">
        <div class="card-header">
          <h2 class="card-title" style="display:inline-flex;align-items:center;gap:6px">
            <span>Liquid Glass 液态玻璃</span>
            ${renderInfoTip("开启后全站导航栏、顶部胶囊与卡片呈现半透明毛玻璃质感；关闭后切换为清晰实体卡片，更省 GPU 资源")}
          </h2>
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
            <span class="badge badge-approved ${curGlassEnabled ? "" : "hidden"}" id="glass-opacity-badge">${pct}% 不透明度</span>
            <div class="apple-segmented" role="group" aria-label="Liquid Glass 模式开关">
              <button type="button" class="apple-seg-btn ${curGlassEnabled ? "active" : ""}" data-glass-toggle="on">开启</button>
              <button type="button" class="apple-seg-btn ${!curGlassEnabled ? "active" : ""}" data-glass-toggle="off">关闭</button>
            </div>
          </div>
        </div>

        <div id="glass-controls-wrap" class="${curGlassEnabled ? "" : "hidden"}">
          <div class="glass-slider-row">
            <span class="glass-slider-end">极通透 15%</span>
            <input type="range" id="glass-opacity-range" class="glass-range-input" min="15" max="95" step="1" value="${pct}" />
            <span class="glass-slider-end">柔和磨砂 95%</span>
          </div>

          <div class="quick-chips" style="margin-top:12px;margin-bottom:16px">
            <span style="font-size:12px;color:var(--text-faint);align-self:center;margin-right:4px">推荐预设：</span>
            <button type="button" class="chip-btn glass-preset-btn ${Math.abs(pct - 35) <= 2 ? "active" : ""}" data-glass-pct="35">通透轻盈 35%</button>
            <button type="button" class="chip-btn glass-preset-btn ${Math.abs(pct - 58) <= 2 ? "active" : ""}" data-glass-pct="58">标准玻璃 58%</button>
            <button type="button" class="chip-btn glass-preset-btn ${Math.abs(pct - 78) <= 2 ? "active" : ""}" data-glass-pct="78">高对比磨砂 78%</button>
          </div>
        </div>

        <div class="form-row" style="justify-content:flex-end;margin-top:12px">
          <button type="button" class="btn btn-sm" id="btn-reset-appearance">恢复默认</button>
          <button type="button" class="btn btn-primary btn-sm" id="btn-save-appearance">保存主题与外观设置</button>
        </div>
      </div>
    `;

    let draftMode = curMode;
    let draftBgEffect = curBgEffect;
    let draftGlassEnabled = curGlassEnabled;
    let draftInteractionMode = curInteractionMode;
    let draftLang = curLang;
    let draftOpacity = curOpacity;
    const slider = document.getElementById("glass-opacity-range");
    const badge = document.getElementById("glass-opacity-badge");
    const bgBadge = document.getElementById("bg-effect-badge");
    const bgMotionRow = document.getElementById("bg-motion-row");
    const glassWrap = document.getElementById("glass-controls-wrap");
    const interactionBadge = document.getElementById("interaction-mode-badge");
    const langBadge = document.getElementById("settings-lang-badge");

    const buildAppearancePayload = () => ({
      theme_mode: draftMode,
      liquid_glass_opacity: draftOpacity,
      liquid_glass_enabled: draftGlassEnabled,
      bg_effect: draftBgEffect,
      interaction_mode: draftInteractionMode,
      language: draftLang,
    });

    const persistAppearanceQuietly = () => {
      const payload = buildAppearancePayload();
      if (!state.appSettings) state.appSettings = {};
      state.appSettings.appearance_config = Object.assign({}, state.appSettings.appearance_config || {}, payload);
      if (state.userProfile) {
        request("/api/settings", {
          method: "PUT",
          body: JSON.stringify({ appearance_config: payload }),
        }).catch(() => null);
      }
    };

    if (window.ClothoComponents) {
      window.ClothoComponents.bindSegmented("settings-lang-seg", (nextLang) => {
        draftLang = nextLang;
        const found = langOptions.find((l) => l.code === nextLang);
        if (langBadge && found) langBadge.textContent = found.label;
        if (window.ClothoI18n) window.ClothoI18n.setLang(nextLang);
        persistAppearanceQuietly();
      });
    }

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
        const raw = btn.dataset.bgEffect;
        draftBgEffect = raw === "snow" || raw === "off" ? raw : "stars";
        body.querySelectorAll("[data-bg-effect]").forEach((el) => el.classList.toggle("active", el.dataset.bgEffect === draftBgEffect));
        if (bgBadge) bgBadge.textContent = bgLabelMap[draftBgEffect] || "✦ 星星主题";
        if (bgMotionRow) bgMotionRow.classList.toggle("hidden", draftBgEffect === "off");
        applyBackgroundEffect(draftBgEffect);
        persistAppearanceQuietly();
      };
    });

    body.querySelectorAll("[data-glass-toggle]").forEach((btn) => {
      btn.onclick = () => {
        draftGlassEnabled = btn.dataset.glassToggle !== "off";
        body.querySelectorAll("[data-glass-toggle]").forEach((el) =>
          el.classList.toggle("active", (el.dataset.glassToggle !== "off") === draftGlassEnabled)
        );
        if (glassWrap) glassWrap.classList.toggle("hidden", !draftGlassEnabled);
        if (badge) badge.classList.toggle("hidden", !draftGlassEnabled);
        applyLiquidGlassEnabled(draftGlassEnabled);
        persistAppearanceQuietly();
      };
    });

    body.querySelectorAll("[data-theme-choice]").forEach((btn) => {
      btn.onclick = () => {
        draftMode = btn.dataset.themeChoice;
        body.querySelectorAll("[data-theme-choice]").forEach((el) => el.classList.toggle("active", el.dataset.themeChoice === draftMode));
        applyThemeMode(draftMode, { animate: true });
        persistAppearanceQuietly();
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
      draftGlassEnabled = true;
      draftOpacity = 0.58;
      slider.value = "58";
      badge.textContent = "58% 不透明度";
      badge.classList.remove("hidden");
      if (glassWrap) glassWrap.classList.remove("hidden");
      if (bgMotionRow) bgMotionRow.classList.remove("hidden");
      if (bgBadge) bgBadge.textContent = "✦ 星星主题";
      syncPresetBtns(58);
      body.querySelectorAll("[data-theme-choice]").forEach((el) => el.classList.toggle("active", el.dataset.themeChoice === "system"));
      body.querySelectorAll("[data-bg-effect]").forEach((el) => el.classList.toggle("active", el.dataset.bgEffect === "stars"));
      body.querySelectorAll("[data-glass-toggle]").forEach((el) => el.classList.toggle("active", el.dataset.glassToggle === "on"));
      applyThemeMode("system", { animate: true });
      applyBackgroundEffect("stars");
      applyLiquidGlassEnabled(true);
      applyLiquidGlassOpacity(0.58);
    };

    document.getElementById("btn-save-appearance").onclick = async () => {
      try {
        await request("/api/settings", {
          method: "PUT",
          body: JSON.stringify({ appearance_config: buildAppearancePayload() }),
        });
        toast("主题背景、明暗模式与液态玻璃设置已保存", "success");
        await refreshGlobalStatus({ skipMe: true, deferJobs: true });
      } catch (err) {
        toast(err.message, "error");
      }
    };
  }

  async function renderProfileSettingsTab(targetEl = null) {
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

    const body = targetEl || document.getElementById("sec-body-profile") || document.getElementById("settings-body");
    if (!body) return;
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

          <hr class="settings-divider" style="margin:18px 0 14px;border:none;border-top:1px solid var(--border)" />
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:6px">
            <strong style="font-size:13.5px;color:var(--text-strong)">账号恢复密钥</strong>
            <span class="badge ${p.has_recovery_key ? "badge-approved" : "badge-draft"}" id="prof-rk-status">${p.has_recovery_key ? "已启用" : "未生成"}</span>
          </div>
          <p class="page-sub" style="margin:0 0 10px;font-size:12.5px">用于忘记密码时在登录页自主重置密码（重新生成会使旧密钥立即失效）。</p>
          <div class="form-row" style="gap:8px;align-items:center">
            <input id="rk-cur-pw" type="password" class="input" style="flex:1;min-width:140px" placeholder="输入当前密码以生成新恢复密钥" autocomplete="current-password" />
            <button type="button" class="btn btn-sm" id="btn-regen-recovery-key">${p.has_recovery_key ? "重新生成" : "生成密钥"}</button>
          </div>
          <div id="prof-rk-result" class="auth-rk-display hidden" style="margin-top:10px"></div>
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

    const regenRkBtn = document.getElementById("btn-regen-recovery-key");
    if (regenRkBtn) {
      regenRkBtn.onclick = async () => {
        const curPwEl = document.getElementById("rk-cur-pw");
        const curPw = (curPwEl && curPwEl.value) || "";
        if (!curPw) return toast("请先输入当前登录密码", "warning");
        regenRkBtn.disabled = true;
        try {
          const res = await request("/api/auth/recovery-key/regenerate", {
            method: "POST",
            body: JSON.stringify({ current_password: curPw }),
          });
          if (curPwEl) curPwEl.value = "";
          const badge = document.getElementById("prof-rk-status");
          if (badge) {
            badge.textContent = "已启用";
            badge.className = "badge badge-approved";
          }
          const rkBox = document.getElementById("prof-rk-result");
          if (rkBox && res.recovery_key) {
            rkBox.innerHTML = `
              <code>${escapeHtml(res.recovery_key)}</code>
              <button type="button" class="btn btn-sm" id="btn-prof-copy-rk">复制</button>
            `;
            rkBox.classList.remove("hidden");
            const cbtn = document.getElementById("btn-prof-copy-rk");
            if (cbtn) cbtn.onclick = () => window.ClothoUI.copyText(res.recovery_key, "恢复密钥已复制");
          }
          toast("新账号恢复密钥已生成，请立即复制保存", "success");
        } catch (err) {
          toast((err && err.message) || "生成失败", "error");
        } finally {
          regenRkBtn.disabled = false;
        }
      };
    }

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

  function renderModelsSettingsTab(targetEl = null) {
    const body = targetEl || document.getElementById("sec-body-models") || document.getElementById("settings-body");
    if (!body) return;
    const providerSelectOpts = [{ value: "", label: "跟随默认主力模型" }].concat(
      state.providers.map((p) => ({ value: p.id, label: `${p.name} (${p.model_name})` }))
    );
    const renderSel = (id, val) =>
      window.ClothoComponents
        ? window.ClothoComponents.renderSelect({ id, value: val || "", options: providerSelectOpts })
        : `<select id="${id}" class="select"></select>`;

    body.innerHTML = `
      <div class="section-block">
        <div class="section-header">
          <h2 class="section-title">已配置 AI 模型 ${renderInfoTip("支持随时添加、切换或热替换主力模型")}</h2>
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
        <div class="card-header"><h2 class="card-title">分场景模型路由 ${renderInfoTip("可选：可按需为规划复盘和突发重排分别指定不同模型")}</h2></div>
        <p class="page-sub" style="margin:0 0 14px">可为「年/月/周规划与复盘」指定强推理模型，为「突发动态重排」指定低延迟快速模型。</p>
        <div class="grid-3">
          <div class="form-group">
            <label class="field-label">默认主力模型</label>
            ${renderSel("rt-default", state.routing.default_provider_id)}
          </div>
          <div class="form-group">
            <label class="field-label">规划草案 & 复盘模型</label>
            ${renderSel("rt-planning", state.routing.planning_provider_id)}
          </div>
          <div class="form-group">
            <label class="field-label">突发动态重排模型</label>
            ${renderSel("rt-resched", state.routing.reschedule_provider_id)}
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
        <label class="field-label" for="p-model">模型名称（可下拉选择或直接手动输入新 Model ID）</label>
        <div id="p-model-combobox"></div>
        <div class="provider-model-chips-wrap">
          <span class="provider-model-chips-label" id="p-model-chips-label">该厂商最新模型快捷选</span>
          <div class="provider-model-chips" id="p-model-chips"></div>
        </div>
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

    const buildVendorModelOptions = (vendorType, preset) => {
      const quickSet = new Set(preset.quick_models || (preset.suggested_models || []).slice(0, 4));
      const raw = [
        ...(preset.quick_models || []),
        ...(preset.suggested_models || []),
        ...(state.providers || [])
          .filter((p) => p.provider_type === vendorType && p.model_name)
          .map((p) => p.model_name),
      ];
      if (existing && existing.provider_type === vendorType && existing.model_name) {
        raw.push(existing.model_name);
      }
      const seen = new Set();
      const out = [];
      raw.forEach((m) => {
        const clean = String(m || "").trim();
        if (!clean || seen.has(clean)) return;
        seen.add(clean);
        out.push({ value: clean, label: clean, badge: quickSet.has(clean) ? "最新" : "" });
      });
      return out;
    };

    const initModelVal = existing
      ? existing.model_name
      : (initPreset.quick_models?.[0] || initPreset.suggested_models?.[0] || "");
    const modelCombo =
      window.ClothoComponents && typeof window.ClothoComponents.mountCreatableSelect === "function"
        ? window.ClothoComponents.mountCreatableSelect("p-model-combobox", {
            id: "p-model",
            value: initModelVal,
            options: buildVendorModelOptions(curType, initPreset),
            placeholder: "下拉选择模型，或手动输入任意 Model ID 创建…",
            createLabelPrefix: "使用自定义模型",
            onChange: () => syncModelChipsActive(),
          })
        : null;

    const syncPresetHints = (isUserChange = false) => {
      const t = document.getElementById("p-type").value;
      const preset = state.presets[t] || {};
      const prevPreset = state.presets[prevType] || {};
      const quickModels = (preset.quick_models && preset.quick_models.length
        ? preset.quick_models
        : (preset.suggested_models || []).slice(0, 4));
      const allOptions = buildVendorModelOptions(t, preset);

      const urlInput = document.getElementById("p-url");
      const modelInput = document.getElementById("p-model");
      const nameInput = document.getElementById("p-name");
      const keyInput = document.getElementById("p-key");
      const keyLink = document.getElementById("p-key-link");
      const guideBox = document.getElementById("p-vendor-guide");
      const chipsHost = document.getElementById("p-model-chips");
      const chipsLabel = document.getElementById("p-model-chips-label");

      let nextModelVal = modelInput ? modelInput.value : "";
      if (!existing) {
        urlInput.value = preset.default_base_url || "";
        nextModelVal = quickModels[0] || (allOptions[0] && allOptions[0].value) || "";
        if (isUserChange && nameInput && nameInput.value.trim() === `${prevPreset.short_label || "主力"}模型`) {
          nameInput.value = `${preset.short_label || "主力"}模型`;
        }
      } else if (isUserChange) {
        const curUrl = urlInput.value.trim();
        if (!curUrl || curUrl === (prevPreset.default_base_url || "")) {
          urlInput.value = preset.default_base_url || "";
        }
        const prevModels = new Set([
          ...(prevPreset.quick_models || []),
          ...(prevPreset.suggested_models || []),
        ]);
        if (!nextModelVal || prevModels.has(nextModelVal)) {
          nextModelVal = quickModels[0] || (allOptions[0] && allOptions[0].value) || nextModelVal;
        }
      }

      if (modelCombo) {
        modelCombo.setOptions(allOptions, nextModelVal);
      } else if (modelInput) {
        modelInput.value = nextModelVal;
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
      if (chipsLabel) {
        chipsLabel.textContent = `${preset.short_label || t} 最新模型快捷选`;
      }
      if (chipsHost) {
        chipsHost.innerHTML = quickModels
          .map((m) => `<button type="button" class="provider-model-chip" data-model-id="${escapeHtml(m)}">${escapeHtml(m)}</button>`)
          .join("");
        chipsHost.querySelectorAll(".provider-model-chip").forEach((chip) => {
          chip.onclick = () => {
            if (modelCombo) {
              modelCombo.setValue(chip.dataset.modelId);
              modelCombo.close();
            } else if (modelInput) {
              modelInput.value = chip.dataset.modelId;
            }
            syncModelChipsActive();
          };
        });
        syncModelChipsActive();
      }
      prevType = t;
    };

    syncPresetHints(false);
    document.getElementById("p-type").onchange = () => syncPresetHints(true);
    if (!modelCombo && document.getElementById("p-model")) {
      document.getElementById("p-model").oninput = syncModelChipsActive;
    }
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

  async function renderNotionSettingsTab(targetEl = null) {
    const nc = state.notionConfig || {};
    const body = targetEl || document.getElementById("sec-body-notion") || document.getElementById("settings-body");
    if (!body) return;
    body.innerHTML = `
      <div class="eco-grid-2col" id="eco-integrations-grid">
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

    // Append Obsidian & Apple Calendar modular integration cards directly into the 2-column grid
    const intHost = body;
    const gridHost = document.getElementById("eco-integrations-grid") || body;
    if (!intHost) return;
    let intRes = null;
    try {
      intRes = await request("/api/integrations");
    } catch {
      intRes = { obsidian: {}, apple_calendar: {} };
    }
    if (state.view !== "settings" || !document.body.contains(intHost)) return;

    const obs = (intRes && intRes.obsidian) || {};
    const ac = (intRes && intRes.apple_calendar) || {};
    const extraHtml = `
      <div class="card">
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
          <h2 class="card-title">苹果日历联动 ${renderInfoTip("支持 Apple Calendar（iCloud / macOS / iOS 日历）实时订阅与留痕")}</h2>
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
            <input id="ac-feed-url" class="input" readonly value="${escapeHtml(ac.webcal_url || "")}" style="margin-bottom:8px" />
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
    gridHost.insertAdjacentHTML("beforeend", extraHtml);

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

  async function renderSecuritySettingsTab(targetEl = null) {
    const body = targetEl || document.getElementById("sec-body-security") || document.getElementById("settings-body");
    if (!body) return;
    body.innerHTML = `<div class="card"><div class="empty-state">加载安全与加密配置…</div></div>`;
    let data;
    try {
      data = await request("/api/security/config");
    } catch (err) {
      body.innerHTML = `<div class="notion-callout yellow"><div class="callout-content">${escapeHtml(err.message)}</div></div>`;
      return;
    }
    if (state.view !== "settings" || !document.body.contains(body)) return;

    const sec = data.security || {};
    const guard = data.guard || {};
    const localPass = window.ClothoAPI.crypto.getStoredPassphrase();
    const transportActive = window.ClothoAPI.crypto.isTransportReady();

    body.innerHTML = `
      <div class="card" style="margin-bottom:16px">
        <div class="card-header">
          <h2 class="card-title">自定义密文加密 ${renderInfoTip("基于 AES-256-GCM 进行应用层密文传输与本地数据库静态加密存储")}</h2>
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

  async function renderBackupExportSettingsTab(targetEl = null) {
    const body = targetEl || document.getElementById("sec-body-backup_export") || document.getElementById("settings-body");
    if (!body) return;
    body.innerHTML = `<div class="card"><div class="empty-state">加载备份与导出配置…</div></div>`;
    let data;
    try {
      data = await request("/api/backups");
    } catch (err) {
      body.innerHTML = `<div class="notion-callout yellow"><div class="callout-content">${escapeHtml(err.message)}</div></div>`;
      return;
    }
    if (state.view !== "settings" || !document.body.contains(body)) return;

    const cfg = data.config || {};
    const backups = data.backups || [];
    const dowLabels = { mon: "每周一", tue: "每周二", wed: "每周三", thu: "每周四", fri: "每周五", sat: "每周六", sun: "每周日" };
    const fmtSize = (b) => (b >= 1048576 ? `${(b / 1048576).toFixed(2)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);

    body.innerHTML = `
      <div class="card" style="margin-bottom:16px">
        <div class="card-header">
          <h2 class="card-title">Markdown 文档智能导入 ${renderInfoTip("支持上传多份 .md 文档或粘贴规划笔记，AI 批量拆解为目标、计划与任务")}</h2>
        </div>
        <p class="page-sub" style="margin:0 0 12px">
          将你在 Obsidian、Notion、Typora 或本地撰写的年度规划、学习路线与待办清单导入 Clotho，自动拆分独立目标 OKR、宏观计划草案与可执行任务，先审阅后落盘，并支持一键撤回。
        </p>
        <div class="form-row">
          <button type="button" class="btn btn-primary btn-sm" id="btn-settings-import-md">打开 Markdown 导入工作台</button>
        </div>
      </div>

      <div class="card" style="margin-bottom:16px">
        <div class="card-header">
          <h2 class="card-title">数据导出下载 ${renderInfoTip("一键打包导出，可直接导入 Notion 与 Obsidian")}</h2>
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

    const settingsImportBtn = document.getElementById("btn-settings-import-md");
    if (settingsImportBtn && window.ClothoMdImportUI) {
      settingsImportBtn.onclick = () =>
        window.ClothoMdImportUI.openMdImportStudio({
          defaultScope: "all",
          onNavigate: (v) => {
            if (typeof ctx.switchView === "function") ctx.switchView(v);
          },
        });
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

  async function renderMemoriesSettingsTab(targetEl = null) {
    const body = targetEl || document.getElementById("sec-body-memories") || document.getElementById("settings-body");
    if (!body) return;
    let res = null;
    try {
      res = await request("/api/memories?auto_bootstrap=true");
    } catch (err) {
      body.innerHTML = `<div class="card"><div class="empty-state">加载个人规划记忆失败：${escapeHtml((err && err.message) || "未知错误")}</div></div>`;
      return;
    }
    if (state.view !== "settings" || !document.body.contains(body)) return;

    const mems = Array.isArray(res && res.memories) ? res.memories : [];
    const bootstrapped = Array.isArray(res && res.bootstrapped) ? res.bootstrapped : [];
    const SRC_CN = { auto: "对话/重排自动记住", history_bootstrap: "历史记录自动总结", manual: "手动添加" };

    const openMemoryModal = (existing = null) => {
      const isEdit = Boolean(existing);
      const curCat = (existing && existing.category) || "buffer";
      const curScope = (existing && existing.scope) || "all";
      const curTags = existing && Array.isArray(existing.trigger_tags) ? existing.trigger_tags.join(", ") : "";
      const curSr = (existing && existing.structured_rule) || {};
      const curBufBefore = curSr.before_minutes || "";
      const curBufAfter = curSr.after_minutes || "";
      openModal(
        `
        <div class="card-header">
          <h2 class="card-title">${isEdit ? "编辑个人规划记忆" : "新增个人规划记忆"}</h2>
          ${CLOSE_ICON_BTN}
        </div>
        <div class="field">
          <label class="field-label" for="mem-rule-input">习惯或约束规则</label>
          <input id="mem-rule-input" class="input" maxlength="120" value="${escapeHtml((existing && existing.rule_text) || "")}" placeholder="例如：「健身」前后各预留 15 分钟路程缓冲" />
        </div>
        <div class="grid-2" style="margin-top:10px">
          <div class="field">
            <label class="field-label" for="mem-cat-sel">类别</label>
            <select id="mem-cat-sel" class="select">
              <option value="buffer" ${curCat === "buffer" ? "selected" : ""}>路程 / 缓冲（硬排程校验）</option>
              <option value="energy_window" ${curCat === "energy_window" ? "selected" : ""}>精力时段偏好</option>
              <option value="block_rule" ${curCat === "block_rule" ? "selected" : ""}>时间块粒度规则</option>
              <option value="habit_constraint" ${curCat === "habit_constraint" ? "selected" : ""}>固定作息 / 禁忌</option>
              <option value="general" ${curCat === "general" ? "selected" : ""}>通用偏好</option>
            </select>
          </div>
          <div class="field">
            <label class="field-label" for="mem-scope-sel">生效范围</label>
            <select id="mem-scope-sel" class="select">
              <option value="all" ${curScope === "all" ? "selected" : ""}>日程 + 计划全局生效</option>
              <option value="schedule" ${curScope === "schedule" ? "selected" : ""}>仅日程重排生效</option>
              <option value="plan" ${curScope === "plan" ? "selected" : ""}>仅计划拟定生效</option>
            </select>
          </div>
        </div>
        <div class="field" style="margin-top:10px">
          <label class="field-label" for="mem-tags-input">触发关键词（逗号分隔，命中任务标题时自动套用）</label>
          <input id="mem-tags-input" class="input" value="${escapeHtml(curTags)}" placeholder="例如：健身, 健身房, 力量训练" />
        </div>
        <div class="grid-2" id="mem-buffer-fields" style="margin-top:10px;${curCat === "buffer" ? "" : "display:none"}">
          <div class="field">
            <label class="field-label" for="mem-buf-before">前置缓冲（分钟）</label>
            <input id="mem-buf-before" type="number" min="0" max="120" class="input" value="${escapeHtml(String(curBufBefore))}" placeholder="15" />
          </div>
          <div class="field">
            <label class="field-label" for="mem-buf-after">收尾缓冲（分钟）</label>
            <input id="mem-buf-after" type="number" min="0" max="120" class="input" value="${escapeHtml(String(curBufAfter))}" placeholder="15" />
          </div>
        </div>
        <div class="form-row" style="justify-content:flex-end;margin-top:16px">
          <button type="button" class="btn btn-sm" id="btn-mem-modal-cancel">取消</button>
          <button type="button" class="btn btn-primary btn-sm" id="btn-mem-modal-save">${isEdit ? "保存修改" : "添加记忆"}</button>
        </div>
        `
      );
      const catSel = document.getElementById("mem-cat-sel");
      const bufWrap = document.getElementById("mem-buffer-fields");
      if (catSel && bufWrap) {
        catSel.onchange = () => { bufWrap.style.display = catSel.value === "buffer" ? "" : "none"; };
      }
      document.getElementById("btn-mem-modal-cancel").onclick = () => closeModal();
      document.getElementById("btn-mem-modal-save").onclick = async () => {
        const ruleText = (document.getElementById("mem-rule-input").value || "").trim();
        if (!ruleText) {
          toast("请填写习惯规则内容", "error");
          return;
        }
        const cat = catSel.value;
        const scope = document.getElementById("mem-scope-sel").value;
        const tags = (document.getElementById("mem-tags-input").value || "")
          .split(/[,，、\s]+/)
          .map((x) => x.trim())
          .filter(Boolean);
        const srule = Object.assign({}, curSr);
        if (cat === "buffer") {
          const b = Number(document.getElementById("mem-buf-before").value || 0);
          const a = Number(document.getElementById("mem-buf-after").value || 0);
          if (b > 0 || a > 0) {
            srule.before_minutes = Math.max(0, b);
            srule.after_minutes = Math.max(0, a);
          }
          if (tags.length) srule.match_keywords = tags;
        }
        try {
          if (isEdit) {
            await request(`/api/memories/${encodeURIComponent(existing.id)}`, {
              method: "PATCH",
              body: JSON.stringify({ rule_text: ruleText, category: cat, scope, trigger_tags: tags, structured_rule: srule }),
            });
            toast("偏好记忆已更新", "success");
          } else {
            await request("/api/memories", {
              method: "POST",
              body: JSON.stringify({ rule_text: ruleText, category: cat, scope, trigger_tags: tags, structured_rule: srule }),
            });
            toast("已添加个人规划记忆", "success");
          }
          closeModal();
          await renderMemoriesSettingsTab(body);
        } catch (err) {
          toast((err && err.message) || "保存记忆失败", "error");
        }
      };
    };

    body.innerHTML = `
      <div class="card">
        <div class="card-header">
          <h2 class="card-title">个人规划记忆（SOP Memory） ${renderInfoTip("你在日程重排、计划拟定或对话里提过的长期习惯（如健身来回 15 分钟路程）会自动记住，下次排期直接套用，无需反复强调。")}</h2>
          <div class="form-row" style="gap:8px">
            <button type="button" class="btn btn-sm" id="btn-mem-bootstrap">从历史记录总结</button>
            <button type="button" class="btn btn-primary btn-sm" id="btn-mem-add">+ 新增习惯记忆</button>
          </div>
        </div>
        ${
          bootstrapped.length
            ? `<div class="companion-mem-strip" style="margin-bottom:12px">✦ 已自动从你的历史记录中提炼出 ${bootstrapped.length} 条长期规划习惯，可随时开启、修改或删除。</div>`
            : ""
        }
        ${
          mems.length
            ? `<div class="mem-settings-list">
                ${mems
                  .map(
                    (m) => `
                  <div class="mem-settings-row ${m.is_active ? "" : "is-muted"}" data-mem-id="${escapeHtml(m.id)}">
                    <div class="mem-settings-main">
                      <div class="mem-settings-meta">
                        <span class="badge badge-draft">${escapeHtml(m.category_label || m.category)}</span>
                        <span class="mem-src-tag">${escapeHtml(SRC_CN[m.source_type] || "自动记住")}</span>
                        ${m.hit_count ? `<span class="mem-src-tag">已套用 ${m.hit_count} 次</span>` : ""}
                        ${(m.trigger_tags || []).map((t) => `<span class="task-goal-tag-pill">${escapeHtml(t)}</span>`).join("")}
                      </div>
                      <div class="mem-settings-text">${escapeHtml(m.rule_text)}</div>
                    </div>
                    <div class="mem-settings-actions">
                      <label class="apple-switch" title="${m.is_active ? "已启用" : "已停用"}">
                        <input type="checkbox" class="mem-toggle-chk" data-mem-id="${escapeHtml(m.id)}" ${m.is_active ? "checked" : ""} />
                        <span class="apple-switch-slider"></span>
                      </label>
                      <button type="button" class="btn btn-ghost btn-sm btn-mem-edit" data-mem-id="${escapeHtml(m.id)}">编辑</button>
                      <button type="button" class="btn btn-ghost btn-sm btn-mem-del" data-mem-id="${escapeHtml(m.id)}">删除</button>
                    </div>
                  </div>`
                  )
                  .join("")}
              </div>`
            : `<div class="empty-state" style="padding:20px">暂未记录长期规划习惯。下次在日程/计划对话中随口说一句（例如「每次去健身来回都有 15 分钟路程」），Clotho 就会自动为你记住；也可以点右上角手动添加或从历史记录总结。</div>`
        }
      </div>
    `;

    document.getElementById("btn-mem-add").onclick = () => openMemoryModal(null);
    document.getElementById("btn-mem-bootstrap").onclick = async () => {
      const btn = document.getElementById("btn-mem-bootstrap");
      btn.disabled = true;
      btn.textContent = "总结中…";
      try {
        const bRes = await request("/api/memories/bootstrap-history", { method: "POST", body: JSON.stringify({ force: true }) });
        const cnt = (bRes.created || []).length;
        toast(cnt ? `已从历史记录新总结出 ${cnt} 条长期习惯` : "历史记录扫描完成，暂未发现新的重复习惯", "success");
        await renderMemoriesSettingsTab(body);
      } catch (err) {
        toast((err && err.message) || "历史总结失败", "error");
        btn.disabled = false;
        btn.textContent = "从历史记录总结";
      }
    };

    body.querySelectorAll(".mem-toggle-chk").forEach((chk) => {
      chk.onchange = async () => {
        try {
          await request(`/api/memories/${encodeURIComponent(chk.dataset.memId)}`, {
            method: "PATCH",
            body: JSON.stringify({ is_active: chk.checked }),
          });
          toast(chk.checked ? "已启用该条习惯记忆" : "已暂停该条习惯记忆", "info");
          await renderMemoriesSettingsTab(body);
        } catch (err) {
          toast((err && err.message) || "切换失败", "error");
        }
      };
    });
    body.querySelectorAll(".btn-mem-edit").forEach((btn) => {
      btn.onclick = () => {
        const target = mems.find((m) => m.id === btn.dataset.memId);
        if (target) openMemoryModal(target);
      };
    });
    body.querySelectorAll(".btn-mem-del").forEach((btn) => {
      btn.onclick = async () => {
        const ok = await showConfirmDialog({
          title: "删除个人规划记忆",
          message: "删除后，未来排程将不再自动套用这条习惯。确认删除吗？",
          confirmText: "确认删除",
          danger: true,
        });
        if (!ok) return;
        try {
          await request(`/api/memories/${encodeURIComponent(btn.dataset.memId)}`, { method: "DELETE" });
          toast("已删除该条记忆", "success");
          await renderMemoriesSettingsTab(body);
        } catch (err) {
          toast((err && err.message) || "删除失败", "error");
        }
      };
    });
  }

  async function renderAdminRosterSettingsTab(targetEl = null) {
    const body = targetEl || document.getElementById("sec-body-admin_roster") || document.getElementById("settings-body");
    if (!body || !isCurrentUserAdmin()) return;

    let rosterUsers = [];
    try {
      const res = await request("/api/auth/admins");
      rosterUsers = Array.isArray(res && res.users) ? res.users : [];
    } catch (err) {
      if (!document.body.contains(body)) return;
      body.innerHTML = `<div class="card"><div class="empty-state">${escapeHtml((err && err.message) || "加载管理员名单失败")}</div></div>`;
      return;
    }
    if (state.view !== "settings" || !document.body.contains(body)) return;

    const selectedSet = new Set(rosterUsers.filter((u) => u.is_admin).map((u) => u.username));
    let dropdownOpen = false;
    let searchKw = "";

    body.innerHTML = `
      <div class="card">
        <div class="card-header">
          <h2 class="card-title">管理员名单 ${renderInfoTip("管理员可查看后台活跃定时任务、系统运行日志、配置 GitHub 反馈仓库以及管理管理员名单。内置主管理员与当前登录账号受保护，不可移除。")}</h2>
          <span class="badge badge-draft" id="admin-ms-count-badge">已选 ${selectedSet.size} 人</span>
        </div>
        <p class="page-sub" style="margin:0 0 12px">从当前系统已注册用户名中选择授予管理员权限的账号，保存后立即生效。</p>

        <div class="admin-ms-wrap" id="admin-ms-wrap">
          <div class="admin-ms-trigger" id="admin-ms-trigger" role="combobox" aria-haspopup="listbox" aria-expanded="false" tabindex="0">
            <div class="admin-ms-tags" id="admin-ms-tags"></div>
            <svg class="admin-ms-chevron" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 6l4 4 4-4"/></svg>
          </div>

          <div class="admin-ms-dropdown hidden" id="admin-ms-dropdown" role="listbox" aria-multiselectable="true" aria-label="选择管理员用户名">
            <div class="admin-ms-search-row">
              <input type="text" id="admin-ms-search" class="input admin-ms-search" placeholder="搜索用户名或昵称…" autocomplete="off" />
            </div>
            <div class="admin-ms-options" id="admin-ms-options"></div>
          </div>
        </div>

        <div class="form-row" style="justify-content:space-between;align-items:center;margin-top:14px">
          <span class="page-sub" style="margin:0;font-size:12px">共 ${rosterUsers.length} 个系统账号</span>
          <button type="button" class="btn btn-primary btn-sm" id="btn-save-admin-roster">保存管理员名单</button>
        </div>
      </div>
    `;

    const wrapEl = document.getElementById("admin-ms-wrap");
    const triggerEl = document.getElementById("admin-ms-trigger");
    const tagsEl = document.getElementById("admin-ms-tags");
    const dropdownEl = document.getElementById("admin-ms-dropdown");
    const searchEl = document.getElementById("admin-ms-search");
    const optionsEl = document.getElementById("admin-ms-options");
    const countBadge = document.getElementById("admin-ms-count-badge");

    // Remove any stale portaled dropdown from a prior render of Settings
    document.querySelectorAll("body > .admin-ms-dropdown.is-portal").forEach((el) => el.remove());

    const positionDropdown = () => {
      if (!dropdownEl || !triggerEl || !dropdownOpen) return;
      const rect = triggerEl.getBoundingClientRect();
      const margin = 10;
      const width = Math.min(Math.max(rect.width, 240), window.innerWidth - margin * 2);
      let left = rect.left;
      if (left + width > window.innerWidth - margin) {
        left = Math.max(margin, window.innerWidth - width - margin);
      }
      if (left < margin) left = margin;

      const dropHeight = Math.min(dropdownEl.scrollHeight || 296, 300);
      const spaceBelow = window.innerHeight - rect.bottom - margin;
      const spaceAbove = rect.top - margin;
      let top = rect.bottom + 6;
      if (spaceBelow < Math.min(dropHeight, 180) && spaceAbove > spaceBelow) {
        top = Math.max(margin, rect.top - dropHeight - 6);
      }

      dropdownEl.style.left = `${Math.round(left)}px`;
      dropdownEl.style.top = `${Math.round(top)}px`;
      dropdownEl.style.width = `${Math.round(width)}px`;
    };

    const onReposition = () => {
      if (!document.body.contains(wrapEl)) {
        cleanupListeners();
        if (dropdownEl && dropdownEl.parentNode === document.body) dropdownEl.remove();
        return;
      }
      if (dropdownOpen) positionDropdown();
    };

    const cleanupListeners = () => {
      window.removeEventListener("scroll", onReposition, true);
      window.removeEventListener("resize", onReposition);
    };

    const setDropdown = (open) => {
      dropdownOpen = Boolean(open);
      if (dropdownEl) {
        if (dropdownOpen) {
          const inModal = Boolean(wrapEl && wrapEl.closest(".modal-overlay, .confirm-overlay, .agent-drawer-overlay"));
          dropdownEl.classList.add("is-portal");
          dropdownEl.classList.toggle("is-in-modal", inModal);
          if (dropdownEl.parentNode !== document.body) {
            document.body.appendChild(dropdownEl);
          }
          dropdownEl.classList.remove("hidden");
          positionDropdown();
          window.addEventListener("scroll", onReposition, true);
          window.addEventListener("resize", onReposition);
        } else {
          dropdownEl.classList.add("hidden");
          dropdownEl.classList.remove("is-portal", "is-in-modal");
          dropdownEl.style.left = "";
          dropdownEl.style.top = "";
          dropdownEl.style.width = "";
          cleanupListeners();
          if (wrapEl && document.body.contains(wrapEl) && dropdownEl.parentNode !== wrapEl) {
            wrapEl.appendChild(dropdownEl);
          }
        }
      }
      if (wrapEl) wrapEl.classList.toggle("is-open", dropdownOpen);
      if (triggerEl) triggerEl.setAttribute("aria-expanded", dropdownOpen ? "true" : "false");
      if (dropdownOpen && searchEl) {
        setTimeout(() => {
          positionDropdown();
          searchEl.focus({ preventScroll: true });
        }, 20);
      }
    };

    const renderTags = () => {
      if (!tagsEl) return;
      const ordered = rosterUsers.filter((u) => selectedSet.has(u.username));
      if (countBadge) countBadge.textContent = `已选 ${ordered.length} 人`;
      if (!ordered.length) {
        tagsEl.innerHTML = `<span class="admin-ms-placeholder">点击选择系统管理员用户名…</span>`;
        return;
      }
      tagsEl.innerHTML = ordered
        .map(
          (u) => `
          <span class="admin-ms-tag ${u.is_locked ? "is-locked" : ""}" title="${u.is_locked ? escapeHtml(u.lock_reason || "受保护账号") : escapeHtml(u.display_name || u.username)}">
            <span>${escapeHtml(u.username)}</span>
            ${
              u.is_locked
                ? `<span class="admin-ms-lock" aria-label="受保护">•</span>`
                : `<button type="button" class="admin-ms-tag-rm" data-rm-admin="${escapeHtml(u.username)}" aria-label="移除 ${escapeHtml(u.username)}">×</button>`
            }
          </span>`
        )
        .join("");

      tagsEl.querySelectorAll("[data-rm-admin]").forEach((btn) => {
        btn.onclick = (e) => {
          e.stopPropagation();
          const uname = btn.dataset.rmAdmin;
          selectedSet.delete(uname);
          renderTags();
          renderOptions();
        };
      });
      if (dropdownOpen) requestAnimationFrame(positionDropdown);
    };

    const renderOptions = () => {
      if (!optionsEl) return;
      const kw = searchKw.trim().toLowerCase();
      const filtered = rosterUsers.filter((u) => {
        if (!kw) return true;
        return u.username.toLowerCase().includes(kw) || (u.display_name || "").toLowerCase().includes(kw);
      });
      if (!filtered.length) {
        optionsEl.innerHTML = `<div class="admin-ms-empty">未匹配到对应用户名</div>`;
        return;
      }
      optionsEl.innerHTML = filtered
        .map((u) => {
          const checked = selectedSet.has(u.username);
          const showNick = u.display_name && u.display_name !== u.username;
          return `
            <button type="button" class="admin-ms-opt ${checked ? "is-selected" : ""} ${u.is_locked ? "is-locked" : ""}" role="option" aria-selected="${checked ? "true" : "false"}" data-opt-admin="${escapeHtml(u.username)}">
              <span class="admin-ms-check" aria-hidden="true">${checked ? "✓" : ""}</span>
              <span class="admin-ms-opt-main">
                <strong>${escapeHtml(u.username)}</strong>
                ${showNick ? `<small>${escapeHtml(u.display_name)}</small>` : ""}
              </span>
              ${u.is_locked ? `<span class="badge badge-draft">${escapeHtml(u.lock_reason || "受保护")}</span>` : ""}
            </button>
          `;
        })
        .join("");

      optionsEl.querySelectorAll("[data-opt-admin]").forEach((btn) => {
        btn.onclick = (e) => {
          e.stopPropagation();
          const uname = btn.dataset.optAdmin;
          const uObj = rosterUsers.find((x) => x.username === uname);
          if (!uObj || uObj.is_locked) return;
          if (selectedSet.has(uname)) selectedSet.delete(uname);
          else selectedSet.add(uname);
          renderTags();
          renderOptions();
        };
      });
    };

    renderTags();
    renderOptions();

    if (triggerEl) {
      triggerEl.onclick = () => setDropdown(!dropdownOpen);
      triggerEl.onkeydown = (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          setDropdown(!dropdownOpen);
        } else if (e.key === "Escape") {
          setDropdown(false);
        }
      };
    }

    if (searchEl) {
      searchEl.oninput = () => {
        searchKw = searchEl.value || "";
        renderOptions();
      };
      searchEl.onclick = (e) => e.stopPropagation();
    }

    const onOutsideClick = (e) => {
      if (!document.body.contains(wrapEl)) {
        document.removeEventListener("click", onOutsideClick);
        cleanupListeners();
        if (dropdownEl && dropdownEl.parentNode === document.body) dropdownEl.remove();
        return;
      }
      if (dropdownOpen && !wrapEl.contains(e.target) && !(dropdownEl && dropdownEl.contains(e.target))) {
        setDropdown(false);
      }
    };
    document.addEventListener("click", onOutsideClick);

    const saveBtn = document.getElementById("btn-save-admin-roster");
    if (saveBtn) {
      saveBtn.onclick = async () => {
        saveBtn.disabled = true;
        saveBtn.textContent = "保存中…";
        try {
          const res = await request("/api/auth/admins", {
            method: "PUT",
            body: JSON.stringify({ usernames: Array.from(selectedSet) }),
          });
          rosterUsers = Array.isArray(res && res.users) ? res.users : rosterUsers;
          selectedSet.clear();
          rosterUsers.filter((u) => u.is_admin).forEach((u) => selectedSet.add(u.username));
          renderTags();
          renderOptions();
          setDropdown(false);
          toast(`管理员名单已更新（共 ${selectedSet.size} 位管理员）`, "success");
        } catch (err) {
          toast((err && err.message) || "保存管理员名单失败", "error");
        } finally {
          saveBtn.disabled = false;
          saveBtn.textContent = "保存管理员名单";
        }
      };
    }
  }

  async function renderSchedulerJobsSettingsTab(targetEl = null) {
    const body = targetEl || document.getElementById("sec-body-scheduler_jobs") || document.getElementById("settings-body");
    if (!body || !isCurrentUserAdmin()) return;
    let jobs = state.schedulerJobs || [];
    try {
      const sRes = await request("/api/settings");
      if (sRes && Array.isArray(sRes.scheduler_jobs)) {
        jobs = sRes.scheduler_jobs;
        state.schedulerJobs = jobs;
      }
    } catch {}
    if (state.view !== "settings" || !document.body.contains(body)) return;
    body.innerHTML = `
      <div class="card">
        <div class="card-header">
          <h2 class="card-title">后台活跃定时任务 ${renderInfoTip("展示当前 APScheduler 正在调度的自动规划、复盘、提醒与备份任务")}</h2>
          <div style="display:flex;align-items:center;gap:8px">
            <span class="badge badge-draft">${jobs.length} 个活跃任务</span>
            <button type="button" class="btn btn-sm" id="btn-refresh-sched-jobs">刷新状态</button>
          </div>
        </div>
        ${
          jobs.length
            ? `<div class="sched-jobs-list">
                ${jobs
                  .map(
                    (j) => `
                  <div class="comment-item" style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap">
                    <code>${escapeHtml(j.id)}</code>
                    <span style="font-size:12px;color:var(--text-muted);font-variant-numeric:tabular-nums">下次触发：${escapeHtml(j.next_run_time || "未调度")}</span>
                  </div>`
                  )
                  .join("")}
              </div>`
            : `<p class="page-sub" style="margin:0">暂无活跃定时任务</p>`
        }
      </div>
    `;
    const refBtn = document.getElementById("btn-refresh-sched-jobs");
    if (refBtn) refBtn.onclick = () => renderSchedulerJobsSettingsTab(body);
  }

  async function renderLogsSettingsTab(targetEl = null) {
    const body = targetEl || document.getElementById("sec-body-logs") || document.getElementById("settings-body");
    if (!body) return;
    body.innerHTML = `
      <div class="card">
        <div class="card-header">
          <h2 class="card-title">系统运行日志 ${renderInfoTip("已自动脱敏密钥与敏感字段，便于定位接口与同步异常")}</h2>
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

  function renderScheduleSettingsTab(targetEl = null) {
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

    const body = targetEl || document.getElementById("sec-body-schedule") || document.getElementById("settings-body");
    if (!body) return;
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

  function renderNotificationsSettingsTab(targetEl = null) {
    const ncfg = state.appSettings.notification_config || {};
    const defRem = ncfg.default_remind_before_minutes === null ? "none" : String(ncfg.default_remind_before_minutes ?? 15);
    const lanPrefer = ncfg.lan_prefer_in_app !== false;
    const webPushEnabled = ncfg.web_push_enabled !== false;
    const barkEnabled = Boolean(ncfg.bark_enabled);
    const body = targetEl || document.getElementById("sec-body-notifications") || document.getElementById("settings-body");
    if (!body) return;
    body.innerHTML = `
      <div class="card" style="margin-bottom:16px">
        <div class="card-header">
          <h2 class="card-title">本机系统级推送 ${renderInfoTip("基于 PWA Web Push，无需打开 App 也能收到锁屏提醒")}</h2>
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

  function renderGeneralSettingsTab(targetEl = null) {
    const s = state.appSettings || {};
    const syncCfg = s.sync_config || state.syncConfig || { auto_sync_enabled: true, interval_minutes: 3 };
    const autoSyncOn = syncCfg.auto_sync_enabled !== false;
    const syncMins = Math.max(1, Math.min(120, Number(syncCfg.interval_minutes) || 3));
    const body = targetEl || document.getElementById("sec-body-general") || document.getElementById("settings-body");
    if (!body) return;

    const curTz = (s.timezone || "Asia/Shanghai").trim();
    const tzCatalog = [
      { val: "Asia/Shanghai", label: "Asia/Shanghai (UTC+8 中国标准时间)" },
      { val: "Asia/Hong_Kong", label: "Asia/Hong_Kong (UTC+8 香港时间)" },
      { val: "Asia/Taipei", label: "Asia/Taipei (UTC+8 台北时间)" },
      { val: "Asia/Singapore", label: "Asia/Singapore (UTC+8 新加坡时间)" },
      { val: "Asia/Tokyo", label: "Asia/Tokyo (UTC+9 东京时间)" },
      { val: "Asia/Seoul", label: "Asia/Seoul (UTC+9 首尔时间)" },
      { val: "Australia/Sydney", label: "Australia/Sydney (UTC+10/+11 悉尼)" },
      { val: "Europe/London", label: "Europe/London (UTC+0/+1 伦敦)" },
      { val: "Europe/Berlin", label: "Europe/Berlin (UTC+1/+2 柏林)" },
      { val: "America/New_York", label: "America/New_York (UTC-5/-4 纽约)" },
      { val: "America/Chicago", label: "America/Chicago (UTC-6/-5 芝加哥)" },
      { val: "America/Los_Angeles", label: "America/Los_Angeles (UTC-8/-7 洛杉矶)" },
      { val: "UTC", label: "UTC (协调世界时)" },
    ];
    if (curTz && !tzCatalog.some((t) => t.val === curTz)) {
      tzCatalog.unshift({ val: curTz, label: `${curTz} (当前自定义)` });
    }

    body.innerHTML = `
      <div class="card" style="margin-bottom:16px">
        <div class="card-header">
          <h2 class="card-title" style="display:inline-flex;align-items:center;gap:6px">
            <span>数据自动拉取与手动同步</span>
            ${renderInfoTip("多端（Mac 桌面端 / 网页端 / iPhone）同时使用时，按设定间隔静默拉取最新数据，编辑输入或弹窗打开时自动跳过不打扰")}
          </h2>
          <span class="badge ${autoSyncOn ? "badge-done" : "badge-draft"}">${autoSyncOn ? `每 ${syncMins} 分钟自动拉取` : "已关闭自动拉取"}</span>
        </div>
        ${state.lastDataSyncAt ? `<div style="font-size:12px;color:var(--text-faint);margin-bottom:10px">上次同步：<code>${escapeHtml(state.lastDataSyncAt)}</code></div>` : ""}
        <label style="display:flex;align-items:center;gap:8px;font-size:13px;color:var(--text-strong);cursor:pointer;margin-bottom:12px">
          <input type="checkbox" id="gen-auto-sync-en" ${autoSyncOn ? "checked" : ""} />
          <span>启用定时自动拉取最新云端数据</span>
        </label>
        <div class="form-row" style="align-items:center;margin-bottom:12px">
          <div class="form-group" style="max-width:170px;margin-bottom:0">
            <label class="field-label" style="display:inline-flex;align-items:center;gap:5px">
              <span>拉取时间间隔</span>
              ${renderInfoTip("单位为分钟，可填 1–120")}
            </label>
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
        <div class="form-group">
          <label class="field-label" for="gen-tz">时区</label>
          ${
            window.ClothoComponents
              ? window.ClothoComponents.renderSelect({
                  id: "gen-tz",
                  value: curTz,
                  options: tzCatalog.map((t) => ({ value: t.val, label: t.label })),
                })
              : `<select id="gen-tz" class="select">${tzCatalog.map((t) => `<option value="${escapeHtml(t.val)}" ${t.val === curTz ? "selected" : ""}>${escapeHtml(t.label)}</option>`).join("")}</select>`
          }
        </div>
        <div class="grid-2">
          <div class="form-group"><label class="field-label">每日开工时间</label><div id="gen-ws-slot"></div></div>
          <div class="form-group"><label class="field-label">午休时段</label>
            <div class="form-row" style="flex-wrap:nowrap">
              <div id="gen-ls-slot" style="flex:1"></div>
              <span style="color:var(--text-faint)">–</span>
              <div id="gen-le-slot" style="flex:1"></div>
            </div>
          </div>
        </div>
        <div class="grid-2">
          <div class="form-group"><label class="field-label">每日收工时间</label><div id="gen-we-slot"></div></div>
          <div class="form-group"><label class="field-label">晚休时段</label>
            <div class="form-row" style="flex-wrap:nowrap">
              <div id="gen-ebs-slot" style="flex:1"></div>
              <span style="color:var(--text-faint)">–</span>
              <div id="gen-ebe-slot" style="flex:1"></div>
            </div>
          </div>
        </div>
        <div class="form-group">
          <div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;margin-bottom:5px">
            <label class="field-label" style="margin-bottom:0;display:inline-flex;align-items:center;gap:5px">
              <span>SOP 助理人设与规划风格</span>
              ${renderInfoTip("作为系统提示词（System Prompt），决定 AI 拟定目标、三档计划、动态重排与周期复盘的表达风格与纪律")}
            </label>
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
    window.NotionPickers.mountTimePicker("gen-ebs-slot", {
      id: "gen-ebs",
      value: s.evening_break_start || "18:00",
      quickTimes: ["17:30", "18:00", "18:30", "19:00"],
    });
    window.NotionPickers.mountTimePicker("gen-ebe-slot", {
      id: "gen-ebe",
      value: s.evening_break_end || "19:30",
      quickTimes: ["19:00", "19:30", "20:00", "20:30"],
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
      if (state.view === "settings" && document.getElementById("sec-body-general")) renderGeneralSettingsTab();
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
            evening_break_start: document.getElementById("gen-ebs").value,
            evening_break_end: document.getElementById("gen-ebe").value,
            sop_persona: document.getElementById("gen-persona").value.trim(),
          }),
        });
        toast("个人作息与人设已保存", "success");
        renderSettingsView();
      } catch (err) { toast(err.message, "error"); }
    };
  }

  async function renderStorageSyncSettingsTab(targetEl = null) {
    const body = targetEl || document.getElementById("sec-body-storage_sync") || document.getElementById("settings-body");
    if (!body) return;
    const store = window.ClothoLocalStore;
    if (!store || !store.isAvailable()) {
      body.innerHTML = `<div class="card"><div class="empty-state">当前浏览器环境不支持 IndexedDB 本地存储。</div></div>`;
      return;
    }
    const [stats, remoteCfgRaw] = await Promise.all([
      store.getStorageStats(),
      request("/api/sync/remote/config").catch(() => null),
    ]);
    const hostLower = (window.location.hostname || "").toLowerCase();
    const isLocalHost = hostLower === "127.0.0.1" || hostLower === "localhost" || hostLower === "::1";
    const remoteCfg = Object.assign(
      {
        connected: false,
        server_url: "https://clotho-server.top",
        default_server_url: "https://clotho-server.top",
        username: "",
        display_name: "",
        connected_at: "",
        last_pull_at: "",
        last_push_at: "",
        last_sync_at: "",
        last_sync_summary: {},
        local_counts: null,
        is_local_runtime: isLocalHost,
      },
      remoteCfgRaw || {}
    );
    const isLocalRuntime = Boolean(remoteCfg.is_local_runtime || isLocalHost);
    const isCloudSync = stats.mode === "cloud_sync";
    const fmtBytes = (b) => {
      const n = Number(b || 0);
      if (n <= 0) return "< 1 KB";
      if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
      return `${(n / (1024 * 1024)).toFixed(2)} MB`;
    };
    const rawLastSync = (isLocalRuntime && remoteCfg.last_sync_at) || stats.lastSyncAt || "";
    const lastSyncText = rawLastSync ? String(rawLastSync).replace("T", " ").slice(0, 19) : "尚未同步";
    const runtimeBadge = isLocalRuntime
      ? `<span class="badge badge-done">本地 SQLite 运行中</span>`
      : `<span class="badge badge-done">直连云端工作区</span>`;
    const cloudConnBadge = isLocalRuntime
      ? remoteCfg.connected
        ? `<span class="badge badge-done">已连接云端 · ${escapeHtml(remoteCfg.username || "已登录")}</span>`
        : `<span class="badge badge-todo">未绑定云端账号</span>`
      : stats.persisted
        ? `<span class="badge badge-done">持久化已锁定</span>`
        : `<span class="badge badge-todo">浏览器常规缓存</span>`;

    const lc = remoteCfg.local_counts || {};
    const kpiHtml = isLocalRuntime
      ? `
        <div class="storage-kpi-strip">
          <div class="storage-kpi-item">
            <span class="storage-kpi-label">本地 SQLite 日程</span>
            <strong class="storage-kpi-val">${lc.tasks ?? 0}</strong>
          </div>
          <div class="storage-kpi-item">
            <span class="storage-kpi-label">目标 / 计划草案</span>
            <strong class="storage-kpi-val">${lc.goals ?? 0} / ${lc.plan_drafts ?? 0}</strong>
          </div>
          <div class="storage-kpi-item">
            <span class="storage-kpi-label">复盘 / AI 模型</span>
            <strong class="storage-kpi-val">${lc.reviews ?? 0} / ${lc.llm_providers ?? 0}</strong>
          </div>
          <div class="storage-kpi-item">
            <span class="storage-kpi-label">记忆 / 排程版本</span>
            <strong class="storage-kpi-val">${lc.user_memories ?? 0} / ${lc.schedule_versions ?? 0}</strong>
          </div>
        </div>
      `
      : `
        <div class="storage-kpi-strip">
          <div class="storage-kpi-item">
            <span class="storage-kpi-label">本地日程</span>
            <strong class="storage-kpi-val">${stats.counts.tasks}</strong>
          </div>
          <div class="storage-kpi-item">
            <span class="storage-kpi-label">目标 / 计划草案</span>
            <strong class="storage-kpi-val">${stats.counts.goals} / ${stats.counts.drafts}</strong>
          </div>
          <div class="storage-kpi-item">
            <span class="storage-kpi-label">记忆 / 排程版本</span>
            <strong class="storage-kpi-val">${stats.counts.memories} / ${stats.counts.schedule_versions}</strong>
          </div>
          <div class="storage-kpi-item">
            <span class="storage-kpi-label">待同步队列 · 占用</span>
            <strong class="storage-kpi-val">${stats.counts.outbox} · ${escapeHtml(fmtBytes(stats.estimatedBytes))}</strong>
          </div>
        </div>
      `;

    const prefillUser = (remoteCfg.username || (state.userProfile && state.userProfile.username) || "").trim();
    const remotePanelHtml = isLocalRuntime
      ? remoteCfg.connected
        ? `
          <div class="cloud-sync-connected-bar">
            <div class="cloud-sync-conn-info">
              <span class="cloud-sync-dot" aria-hidden="true"></span>
              <div>
                <div class="cloud-sync-conn-title">远程云同步服务器：<strong>${escapeHtml(remoteCfg.server_url)}</strong></div>
                <div class="cloud-sync-conn-sub">
                  已绑定云端账号 <code>${escapeHtml(remoteCfg.username)}</code>
                  ${remoteCfg.last_pull_at ? ` · 最近拉取 ${escapeHtml(String(remoteCfg.last_pull_at).replace("T", " ").slice(0, 19))}` : ""}
                  ${remoteCfg.last_push_at ? ` · 最近推送 ${escapeHtml(String(remoteCfg.last_push_at).replace("T", " ").slice(0, 19))}` : ""}
                </div>
              </div>
            </div>
            <button type="button" class="btn btn-sm" id="btn-cloud-sync-disconnect">断开账号</button>
          </div>
        `
        : `
          <div class="cloud-sync-bind-box" id="cloud-sync-bind-box">
            <div class="cloud-sync-bind-head">
              <strong>绑定云端 Clotho 账号（真正拉取 / 同步至本地 SQLite）</strong>
              <span class="page-sub" style="margin:0;font-size:12px">当前处于桌面纯本地 SQLite 模式，连接 <code>${escapeHtml(remoteCfg.server_url)}</code> 后可将云端历史完整落盘到本地，或双向同步。</span>
            </div>
            <div class="cloud-sync-bind-grid">
              <div class="form-group" style="margin:0">
                <label class="field-label" for="inp-cloud-sync-url">云端服务器地址</label>
                <input type="url" id="inp-cloud-sync-url" class="input" value="${escapeHtml(remoteCfg.server_url || "https://clotho-server.top")}" placeholder="https://clotho-server.top" />
              </div>
              <div class="form-group" style="margin:0">
                <label class="field-label" for="inp-cloud-sync-user">云端用户名</label>
                <input type="text" id="inp-cloud-sync-user" class="input" value="${escapeHtml(prefillUser)}" placeholder="你在 clotho-server.top 的用户名" autocomplete="username" />
              </div>
              <div class="form-group" style="margin:0">
                <label class="field-label" for="inp-cloud-sync-pass">云端密码</label>
                <input type="password" id="inp-cloud-sync-pass" class="input" placeholder="输入云端登录密码（仅用于换取加密令牌）" autocomplete="current-password" />
              </div>
            </div>
            <div class="cloud-sync-bind-actions">
              <button type="button" class="btn btn-primary btn-sm" id="btn-cloud-connect-and-pull">连接云端并拉取全部历史</button>
              <button type="button" class="btn btn-sm" id="btn-cloud-connect-only">仅绑定云端账号</button>
            </div>
          </div>
        `
      : "";

    body.innerHTML = `
      <div class="card">
        <div class="card-header">
          <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
            <h3 class="card-title">本地存储引擎与云同步策略</h3>
            ${renderInfoTip("桌面端默认采用本地 SQLite 极速落盘运行；绑定云端账号（默认 https://clotho-server.top）后，可拉取云端全部历史到本地，或开启自动双向增量同步实现电脑与手机多端互通。")}
          </div>
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
            ${runtimeBadge}
            ${cloudConnBadge}
            <span class="storage-sync-meta">最近同步：${escapeHtml(lastSyncText)}</span>
          </div>
        </div>

        ${remotePanelHtml}

        <div class="storage-mode-grid">
          <button type="button" class="storage-mode-card ${!isCloudSync ? "active" : ""}" data-storage-mode="local" id="btn-storage-mode-local">
            <div class="storage-mode-top">
              <span class="storage-mode-title">纯本地存储（默认）</span>
              <span class="badge ${!isCloudSync ? "badge-done" : "badge-todo"}">${!isCloudSync ? "当前使用" : "可切换"}</span>
            </div>
            <div class="storage-mode-desc">数据仅写入当前设备的本地数据库（SQLite / IndexedDB），离线也能随时查阅与勾选，不自动向云端推送本地变更。</div>
          </button>

          <button type="button" class="storage-mode-card ${isCloudSync ? "active" : ""}" data-storage-mode="cloud_sync" id="btn-storage-mode-cloud">
            <div class="storage-mode-top">
              <span class="storage-mode-title">本地优先 + 云端双向同步</span>
              <span class="badge ${isCloudSync ? "badge-done" : "badge-todo"}">${isCloudSync ? "当前使用" : "可选开启"}</span>
            </div>
            <div class="storage-mode-desc">保留本地 0ms 秒开与离线读写体验，同时自动与云端服务器（<code>${escapeHtml(remoteCfg.server_url)}</code>）双向同步，多端无缝衔接。</div>
          </button>
        </div>

        ${kpiHtml}

        <div class="storage-actions-row">
          <button type="button" class="btn btn-primary btn-sm" id="btn-local-pull-cloud">从云端拉取全部历史到本地</button>
          <button type="button" class="btn btn-sm" id="btn-local-sync-delta">立即双向同步本地与云端</button>
          <button type="button" class="btn btn-sm" id="btn-local-export-snap">导出本地快照 (.clotho.json)</button>
          <button type="button" class="btn btn-sm" id="btn-local-import-snap">导入本地快照恢复</button>
          <button type="button" class="btn btn-sm" id="btn-local-bind-folder">${stats.localFolderBound ? "已绑定本地备份目录（重选）" : "绑定本地自动备份目录"}</button>
          <input type="file" id="inp-local-import-snap" accept=".json,.clotho.json" style="display:none" />
        </div>
      </div>
    `;

    const doConnectCloud = async ({ pullAfter = false } = {}) => {
      const urlEl = body.querySelector("#inp-cloud-sync-url");
      const userEl = body.querySelector("#inp-cloud-sync-user");
      const passEl = body.querySelector("#inp-cloud-sync-pass");
      const serverUrl = (urlEl ? urlEl.value : remoteCfg.server_url || "https://clotho-server.top").trim();
      const username = (userEl ? userEl.value : "").trim();
      const password = passEl ? passEl.value : "";
      if (!username || !password) {
        toast("请先填写你在云端的用户名和密码", "error");
        if (!username && userEl) userEl.focus();
        else if (passEl) passEl.focus();
        return;
      }
      const btnA = body.querySelector("#btn-cloud-connect-and-pull");
      const btnB = body.querySelector("#btn-cloud-connect-only");
      if (btnA) btnA.disabled = true;
      if (btnB) btnB.disabled = true;
      if (pullAfter && btnA) btnA.textContent = "连接并拉取中…";
      else if (btnB) btnB.textContent = "连接中…";
      try {
        await request("/api/sync/remote/connect", {
          method: "POST",
          body: JSON.stringify({ server_url: serverUrl, username, password }),
        });
        if (pullAfter) {
          const pulled = await request("/api/sync/remote/pull", {
            method: "POST",
            body: JSON.stringify({ replace_existing: false }),
          });
          await store.pullFullSnapshotFromCloud(request).catch(() => null);
          const lcNext = (pulled && pulled.local_counts) || {};
          toast(
            `已连接 ${serverUrl} 并落盘到本地（日程 ${lcNext.tasks || 0}、目标 ${lcNext.goals || 0}、草案 ${lcNext.plan_drafts || 0}、AI 模型 ${lcNext.llm_providers || 0}）`,
            "success"
          );
          if (typeof refreshGlobalStatus === "function") {
            refreshGlobalStatus({ deferJobs: true }).catch(() => null);
          }
        } else {
          toast(`已成功连接云端服务器 ${serverUrl}`, "success");
        }
        renderStorageSyncSettingsTab(body);
      } catch (err) {
        toast(err.message || "云端连接失败", "error");
        if (btnA) {
          btnA.disabled = false;
          btnA.textContent = "连接云端并拉取全部历史";
        }
        if (btnB) {
          btnB.disabled = false;
          btnB.textContent = "仅绑定云端账号";
        }
      }
    };

    const connectPullBtn = body.querySelector("#btn-cloud-connect-and-pull");
    if (connectPullBtn) connectPullBtn.onclick = () => doConnectCloud({ pullAfter: true });
    const connectOnlyBtn = body.querySelector("#btn-cloud-connect-only");
    if (connectOnlyBtn) connectOnlyBtn.onclick = () => doConnectCloud({ pullAfter: false });

    const disconnectBtn = body.querySelector("#btn-cloud-sync-disconnect");
    if (disconnectBtn) {
      disconnectBtn.onclick = async () => {
        disconnectBtn.disabled = true;
        try {
          await request("/api/sync/remote/disconnect", { method: "POST" });
          toast("已断开远程云同步账号（本地数据保留不受影响）", "success");
          renderStorageSyncSettingsTab(body);
        } catch (err) {
          toast(err.message || "断开失败", "error");
          disconnectBtn.disabled = false;
        }
      };
    }

    body.querySelectorAll("[data-storage-mode]").forEach((btn) => {
      btn.onclick = async () => {
        const nextMode = btn.dataset.storageMode === "cloud_sync" ? "cloud_sync" : "local";
        store.setStorageMode(nextMode);
        if (nextMode === "cloud_sync") {
          if (isLocalRuntime) {
            if (!remoteCfg.connected) {
              toast("已开启云端双向同步模式，请先在上方绑定你的云端账号", "info");
              const passEl = body.querySelector("#inp-cloud-sync-pass");
              if (passEl) passEl.focus();
            } else {
              toast("已开启「本地优先 + 云端双向同步」，正在与云端同步…", "success");
              await request("/api/sync/remote/sync", { method: "POST" }).catch(() => null);
              await store.pullFullSnapshotFromCloud(request).catch(() => null);
            }
          } else {
            toast("已切换为「本地优先 + 云端双向同步」，正在同步变更…", "success");
            await store.pushOutboxToCloud(request).catch(() => null);
            await store.pullDeltaFromCloud(request).catch(() => null);
          }
        } else {
          toast("已切换为「纯本地存储（默认）」", "success");
        }
        renderStorageSyncSettingsTab(body);
      };
    });

    const pullBtn = body.querySelector("#btn-local-pull-cloud");
    if (pullBtn) {
      pullBtn.onclick = async () => {
        if (isLocalRuntime && !remoteCfg.connected) {
          toast("请先在上方登录你的云端账号（默认 https://clotho-server.top）后再拉取历史", "info");
          const passEl = body.querySelector("#inp-cloud-sync-pass");
          if (passEl) passEl.focus();
          return;
        }
        pullBtn.disabled = true;
        pullBtn.textContent = "拉取中…";
        try {
          if (isLocalRuntime) {
            const pulled = await request("/api/sync/remote/pull", {
              method: "POST",
              body: JSON.stringify({ replace_existing: false }),
            });
            await store.pullFullSnapshotFromCloud(request).catch(() => null);
            const lcNext = (pulled && pulled.local_counts) || {};
            toast(
              `已从 ${pulled.server_url || remoteCfg.server_url} 拉取并写入本地 SQLite（合并 ${pulled.applied || 0} 条，当前日程 ${lcNext.tasks || 0}、目标 ${lcNext.goals || 0}、草案 ${lcNext.plan_drafts || 0}）`,
              "success"
            );
            if (typeof refreshGlobalStatus === "function") {
              refreshGlobalStatus({ deferJobs: true }).catch(() => null);
            }
          } else {
            const snap = await store.pullFullSnapshotFromCloud(request);
            const cnt = snap && snap.counts ? snap.counts : {};
            toast(`已将云端全部历史缓存到本地（日程 ${cnt.tasks || 0}、目标 ${cnt.goals || 0}、草案 ${cnt.plan_drafts || 0}）`, "success");
          }
          renderStorageSyncSettingsTab(body);
        } catch (err) {
          toast(err.message || "拉取失败", "error");
          pullBtn.disabled = false;
          pullBtn.textContent = "从云端拉取全部历史到本地";
        }
      };
    }

    const deltaBtn = body.querySelector("#btn-local-sync-delta");
    if (deltaBtn) {
      deltaBtn.onclick = async () => {
        if (isLocalRuntime && !remoteCfg.connected) {
          toast("请先在上方登录你的云端账号（默认 https://clotho-server.top）后再同步", "info");
          const passEl = body.querySelector("#inp-cloud-sync-pass");
          if (passEl) passEl.focus();
          return;
        }
        deltaBtn.disabled = true;
        deltaBtn.textContent = "同步中…";
        try {
          if (isLocalRuntime) {
            const res = await request("/api/sync/remote/sync", { method: "POST" });
            await store.pullFullSnapshotFromCloud(request).catch(() => null);
            const pulledN = (res && res.pulled && res.pulled.applied) || 0;
            const pushedN = (res && res.pushed && res.pushed.applied) || 0;
            toast(`双向同步完成（从云端拉取 ${pulledN} 条、推送本地 ${pushedN} 条至 ${res.server_url || remoteCfg.server_url}）`, "success");
            if (typeof refreshGlobalStatus === "function") {
              refreshGlobalStatus({ deferJobs: true }).catch(() => null);
            }
          } else {
            const pushed = await store.pushOutboxToCloud(request);
            await store.pullDeltaFromCloud(request);
            toast(`增量同步完成（推送 ${pushed.applied || 0} 条，拉取最新云端变更成功）`, "success");
          }
          renderStorageSyncSettingsTab(body);
        } catch (err) {
          toast(err.message || "双向同步失败", "error");
          deltaBtn.disabled = false;
          deltaBtn.textContent = "立即双向同步本地与云端";
        }
      };
    }

    const expBtn = body.querySelector("#btn-local-export-snap");
    if (expBtn) {
      expBtn.onclick = async () => {
        try {
          await store.exportLocalSnapshotFile();
          toast("已导出本地快照文件 (.clotho.json)", "success");
        } catch (err) {
          toast(err.message || "导出失败", "error");
        }
      };
    }

    const impBtn = body.querySelector("#btn-local-import-snap");
    const impInput = body.querySelector("#inp-local-import-snap");
    if (impBtn && impInput) {
      impBtn.onclick = () => impInput.click();
      impInput.onchange = async () => {
        const file = impInput.files && impInput.files[0];
        if (!file) return;
        try {
          const text = await file.text();
          const parsed = JSON.parse(text);
          await store.importLocalSnapshotObject(parsed);
          toast("已从本地快照恢复数据到 IndexedDB", "success");
          renderStorageSyncSettingsTab(body);
        } catch (err) {
          toast(err.message || "快照文件解析失败", "error");
        } finally {
          impInput.value = "";
        }
      };
    }

    const folderBtn = body.querySelector("#btn-local-bind-folder");
    if (folderBtn) {
      folderBtn.onclick = async () => {
        try {
          const name = await store.bindLocalBackupFolder();
          toast(`已绑定本地自动备份目录：${name}，已写入最新快照`, "success");
          renderStorageSyncSettingsTab(body);
        } catch (err) {
          if (err && err.name === "AbortError") return;
          toast(err.message || "绑定目录失败", "error");
        }
      };
    }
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



  return {
    renderSettingsView,
    renderModelsSettingsTab,
    renderAppearanceSettingsTab,
    renderTrashView,
    openTrashDetailModal,
    openNotificationsModal,
    syncExistingWebPushSubscriptionSilently,
  };
};
