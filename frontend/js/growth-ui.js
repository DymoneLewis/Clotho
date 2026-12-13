/* Clotho — Growth Profile: 10,000-Hour Skill Tree, Real-World Benchmarks, Co-Created Achievements & Plan Challenges */
window.ClothoGrowthUI = function initClothoGrowthUI(ctx) {
  const { request, escapeHtml } = window.ClothoAPI;
  const {
    CLOSE_ICON_BTN,
    renderInfoTip,
    renderXpProgressBarHtml,
    showConfirmDialog,
    toast,
    openModal,
    closeModal,
  } = window.ClothoUI;
  const { state, isNavStale, switchView } = ctx;

  const RARITY_LABEL = {
    common: "基础",
    rare: "稀有",
    epic: "史诗",
    legendary: "传奇",
  };

  function formatShortDate(isoStr) {
    if (!isoStr) return "";
    return String(isoStr).slice(0, 10);
  }

  function openRulesModal(xpRules = []) {
    openModal(
      `
      <div class="card-header">
        <h2 class="card-title">成长档案与一万小时规则说明</h2>
        ${CLOSE_ICON_BTN}
      </div>
      <div class="growth-rules-modal">
        <p class="page-sub" style="margin:0 0 12px">
          Clotho 的成长体系遵循 <strong>Hamari 成就框架</strong>、<strong>SDT 自我决定理论</strong> 与 <strong>一万小时定律</strong>：不搞断签惩罚、不靠刷单灌水，只记录你在现实世界中的真实投入与复利。
        </p>
        <div class="field-label" style="margin-bottom:6px">硬核 XP 获取与防刷上限</div>
        <div class="growth-rules-table">
          ${(xpRules || [])
            .map(
              (r) => `
            <div class="growth-rules-row">
              <strong>${escapeHtml(r.action)}</strong>
              <span class="growth-rules-xp">${escapeHtml(r.xp)}</span>
              <span class="growth-rules-cap">${escapeHtml(r.cap)}</span>
            </div>`
            )
            .join("")}
        </div>
        <div class="field-label" style="margin:14px 0 6px">技能树 6 阶一万小时阶梯（按目标标签独立累计）</div>
        <div class="growth-rules-table">
          <div class="growth-rules-row"><strong>I · 破冰立意</strong><span>≥ 3 项日程 &amp; ≥ 2h</span><span>建立活跃 OKR 起步</span></div>
          <div class="growth-rules-row"><strong>II · 基础成习</strong><span>≥ 15 项日程 &amp; ≥ 15h</span><span>跨过新手阻力期</span></div>
          <div class="growth-rules-row"><strong>III · 独当一面</strong><span>≥ 80 项 &amp; ≥ 200h</span><span>KR 均进度 ≥ 50%</span></div>
          <div class="growth-rules-row"><strong>IV · 专业稳态</strong><span>≥ 300 项 &amp; ≥ 1,000h</span><span>KR 均进度 ≥ 80%</span></div>
          <div class="growth-rules-row"><strong>V · 行业资深</strong><span>≥ 1,000 项 &amp; ≥ 3,500h</span><span>达成 ≥ 1 项年度 KR</span></div>
          <div class="growth-rules-row"><strong>VI · 万时宗师</strong><span>≥ 10,000 小时专注</span><span>一万小时定律殿堂</span></div>
        </div>
        <div class="field-label" style="margin:14px 0 6px">全服动态共创成就与留名规则</div>
        <p class="page-sub" style="margin:0">
          当任意用户在某一领域的真实产出或专注跨越经典关口（如达成 1,000 张速写、单领域专注 50h/200h/1,000h、连续晨间专注等），系统将自动铸造全新成就并<strong>永久铭刻首位诞生者昵称</strong>，同时进入全服探索图鉴；你的私人日程正文绝不会对外展示，也可随时开启匿名留名。
        </p>
      </div>
    `,
      { closeOnBackdrop: true, wide: true }
    );
    const closeBtn = document.getElementById("m-close");
    if (closeBtn) closeBtn.onclick = closeModal;
  }

  function openEquipTitleModal(availableTitles, currentTitle, onEquipped) {
    openModal(
      `
      <div class="card-header">
        <h2 class="card-title">选择佩戴的现实阶段称号</h2>
        ${CLOSE_ICON_BTN}
      </div>
      <p class="page-sub" style="margin:0 0 12px">你可以从各目标领域当前的现实阶段称号中挑选 1 个展示在成长档案顶部：</p>
      <div class="growth-title-picker-list">
        ${(availableTitles || [])
          .map(
            (t) => `
          <button type="button" class="growth-title-pick-btn ${t === currentTitle ? "is-active" : ""}" data-pick-title="${escapeHtml(t)}">
            <span>${escapeHtml(t)}</span>
            ${t === currentTitle ? `<span class="badge badge-approved">当前佩戴</span>` : `<span class="badge badge-draft">点击佩戴</span>`}
          </button>`
          )
          .join("")}
      </div>
    `,
      { closeOnBackdrop: true }
    );
    const closeBtn = document.getElementById("m-close");
    if (closeBtn) closeBtn.onclick = closeModal;
    document.querySelectorAll("[data-pick-title]").forEach((btn) => {
      btn.onclick = async () => {
        try {
          await request("/api/growth/equip-title", {
            method: "POST",
            body: JSON.stringify({ title: btn.dataset.pickTitle }),
          });
          closeModal();
          toast(`已佩戴称号「${btn.dataset.pickTitle}」`, "success");
          if (typeof onEquipped === "function") onEquipped();
        } catch (err) {
          toast(err.message, "error");
        }
      };
    });
  }

  function openCreateContractModal(tags, onCreated) {
    const tagOpts = [{ value: "", label: "不限领域（自主契约）" }].concat(
      (tags || []).map((t) => ({ value: t, label: t }))
    );
    const tagSelectHtml = window.ClothoComponents
      ? window.ClothoComponents.renderSelect({ id: "ctr-tag", value: tags[0] || "", options: tagOpts })
      : `<select id="ctr-tag" class="select">${tagOpts.map((o) => `<option value="${escapeHtml(o.value)}">${escapeHtml(o.label)}</option>`).join("")}</select>`;
    const pubSwitchHtml = window.ClothoComponents
      ? window.ClothoComponents.renderSwitch({
          id: "ctr-public",
          label: "达成后铸造进全服成就图鉴并留名",
          hint: "仅公开成就标题与领域，绝不泄露个人日程细节",
          checked: true,
        })
      : `<label><input type="checkbox" id="ctr-public" checked /> 达成后公开留名</label>`;

    openModal(
      `
      <div class="card-header">
        <h2 class="card-title">立下个人传奇契约</h2>
        ${CLOSE_ICON_BTN}
      </div>
      <p class="page-sub" style="margin:0 0 12px">自主设定一个真正让你心潮澎湃的大里程碑（最多同时进行 3 项），兑现后将点亮专属传奇徽章。</p>
      <div class="form-group">
        <label class="field-label">契约名称 *</label>
        <input id="ctr-title" class="input" placeholder="例如：独立发布第一款 iOS App / 完成 1000 张速写本" />
      </div>
      <div class="form-row">
        <div class="form-group" style="flex:1">
          <label class="field-label">所属领域标签</label>
          ${tagSelectHtml}
        </div>
        <div class="form-group" style="flex:1">
          <label class="field-label">验收标尺（选填）</label>
          <input id="ctr-metric" class="input" placeholder="例如：App Store 成功上架 / 满 1000 张打卡" />
        </div>
      </div>
      <div class="form-group">
        <label class="field-label">现实意义说明（选填）</label>
        <textarea id="ctr-desc" class="textarea" rows="2" placeholder="写下这件事对你意味着什么，达成后将刻在成就说明里…"></textarea>
      </div>
      ${pubSwitchHtml}
      <div class="form-row" style="justify-content:flex-end">
        <button type="button" class="btn btn-primary" id="ctr-save-btn">立下契约</button>
      </div>
    `,
      { closeOnBackdrop: true }
    );
    const closeBtn = document.getElementById("m-close");
    if (closeBtn) closeBtn.onclick = closeModal;
    document.getElementById("ctr-save-btn").onclick = async () => {
      const title = (document.getElementById("ctr-title")?.value || "").trim();
      if (!title) return toast("请输入契约名称", "error");
      try {
        await request("/api/growth/contracts", {
          method: "POST",
          body: JSON.stringify({
            title,
            tag_name: document.getElementById("ctr-tag")?.value || "",
            target_metric: (document.getElementById("ctr-metric")?.value || "").trim(),
            description: (document.getElementById("ctr-desc")?.value || "").trim(),
            is_public: Boolean(document.getElementById("ctr-public")?.checked),
          }),
        });
        closeModal();
        toast(`已立下传奇契约「${title}」`, "success");
        if (typeof onCreated === "function") onCreated();
      } catch (err) {
        toast(err.message, "error");
      }
    };
  }

  async function renderGrowthView(navCtx = null) {
    const seq = navCtx ? navCtx.navSeq : state._navSeq;
    const signal = navCtx ? navCtx.signal : undefined;
    const container = document.getElementById("view-container");
    if (!container) return;

    let snap = null;
    try {
      snap = await request("/api/growth/overview", signal ? { signal } : {});
    } catch (err) {
      if ((err && err.name === "AbortError") || isNavStale({ navSeq: seq }, "growth")) return;
      container.innerHTML = `<div class="glass-panel"><div class="empty-state">加载成长档案失败：${escapeHtml(err.message || "未知错误")}</div></div>`;
      return;
    }
    if (isNavStale({ navSeq: seq }, "growth")) return;

    const s = (snap && snap.summary) || {};
    const branches = Array.isArray(snap && snap.branches) ? snap.branches : [];
    const achievements = Array.isArray(snap && snap.achievements) ? snap.achievements : [];
    const activeChallenges = Array.isArray(snap && snap.challenges) ? snap.challenges : [];
    const completedChallenges = Array.isArray(snap && snap.completed_challenges) ? snap.completed_challenges : [];
    const contracts = Array.isArray(snap && snap.contracts) ? snap.contracts : [];
    const xpRules = Array.isArray(snap && snap.xp_rules) ? snap.xp_rules : [];
    const xpBd = s.xp_breakdown || {};

    if (!state.growthActiveTab) state.growthActiveTab = "tree";
    if (!state.growthAchFilter) state.growthAchFilter = "relevant";
    if (!state.growthSelectedNodeMap) state.growthSelectedNodeMap = {};

    const activeTab = state.growthActiveTab;

    const renderTreeTabHtml = () => {
      if (!branches.length) {
        return `<div class="glass-panel"><div class="empty-state">暂无目标标签分支，前往「目标制定」创建带标签的目标即可开启你的一万小时技能树。</div></div>`;
      }
      return `
        <div class="growth-tab-toolbar">
          <div class="growth-tab-toolbar-hint">每条目标标签遵循一万小时定律 6 阶成长（<code>2h → 15h → 200h → 1,000h → 3,500h → 10,000h</code>），点击任意节点查看精确达成差值</div>
          <button type="button" class="btn btn-sm" id="btn-growth-refresh-all-bm">AI 校准全部现实阶段</button>
        </div>
        <div class="skill-tree-grid">
          ${branches
            .map((b) => {
              const color = b.color || "#3b82f6";
              const nodes = Array.isArray(b.nodes) ? b.nodes : [];
              const bm = b.benchmark || {};
              const defaultSelIdx = Math.max(0, nodes.findIndex((n) => !n.unlocked));
              const selIdx =
                state.growthSelectedNodeMap[b.tag] !== undefined
                  ? state.growthSelectedNodeMap[b.tag]
                  : defaultSelIdx === -1
                  ? nodes.length - 1
                  : defaultSelIdx;
              const selNode = nodes[selIdx] || nodes[0];
              const isEquipped = bm.stage_title && bm.stage_title === s.equipped_title;

              return `
                <div class="skill-branch-card glass-panel" style="--branch-accent:${escapeHtml(color)}" data-branch-tag="${escapeHtml(b.tag)}">
                  <div class="skill-branch-head">
                    <div class="skill-branch-title-wrap">
                      <span class="skill-branch-dot" style="background:${escapeHtml(color)}"></span>
                      <span class="skill-branch-name">${escapeHtml(b.tag)}</span>
                      <span class="skill-branch-lv">${b.focus_hours || 0}h · ${b.completed_tasks || 0}次</span>
                    </div>
                    <div style="display:flex;align-items:center;gap:6px">
                      <span class="skill-branch-xp">已点亮 ${b.lit_nodes || 0}/${nodes.length} 阶</span>
                      <button type="button" class="btn btn-ghost btn-sm btn-bm-refresh-one" data-bm-tag="${escapeHtml(b.tag)}" title="用 AI 重新校准该领域的现实行业阶段">校准</button>
                    </div>
                  </div>

                  <div class="growth-benchmark-box">
                    <div class="growth-bm-top">
                      <span class="growth-bm-stage">${escapeHtml(bm.stage_title || b.level_title || "")}</span>
                      <div style="display:flex;align-items:center;gap:6px">
                        <span class="badge ${bm.source === "ai" ? "badge-approved" : "badge-draft"}">${bm.source === "ai" ? "AI 现实校准" : "万时标尺"}</span>
                        ${
                          !isEquipped && bm.stage_title
                            ? `<button type="button" class="chip-btn btn-quick-equip" data-equip-title="${escapeHtml(bm.stage_title)}" style="height:22px;padding:0 8px;font-size:11px">佩戴</button>`
                            : isEquipped
                            ? `<span class="badge badge-done">已佩戴</span>`
                            : ""
                        }
                      </div>
                    </div>
                    ${bm.industry_context ? `<div class="growth-bm-ctx">${escapeHtml(bm.industry_context)}</div>` : ""}
                    ${bm.next_milestone ? `<div class="growth-bm-next">下一现实坐标：${escapeHtml(bm.next_milestone)}</div>` : ""}
                  </div>

                  <div class="skill-node-track is-6stage" role="list" aria-label="${escapeHtml(b.tag)} 六阶技能节点">
                    ${nodes
                      .map(
                        (n, idx) => `
                        <button type="button" class="skill-node ${n.unlocked ? "is-unlocked" : ""} ${idx === selIdx ? "is-selected" : ""}" data-node-tag="${escapeHtml(b.tag)}" data-node-idx="${idx}" role="listitem" title="${escapeHtml(n.requirement)}">
                          ${idx > 0 ? `<span class="skill-node-connector ${n.unlocked ? "is-unlocked" : ""}"></span>` : ""}
                          <span class="skill-node-dot">${n.unlocked ? "✦" : escapeHtml(n.roman || String(idx + 1))}</span>
                          <span class="skill-node-label">${escapeHtml(n.title)}</span>
                        </button>`
                      )
                      .join("")}
                  </div>

                  ${
                    selNode
                      ? `
                    <div class="growth-node-detail-bar">
                      <div class="growth-node-detail-top">
                        <strong>第 ${escapeHtml(selNode.roman || "")} 阶 · ${escapeHtml(selNode.title)}</strong>
                        <span class="badge ${selNode.unlocked ? "badge-done" : "badge-draft"}">${selNode.unlocked ? "✓ 已点亮" : `${selNode.progress_pct || 0}%`}</span>
                      </div>
                      <div class="growth-node-detail-req">条件：${escapeHtml(selNode.requirement)}</div>
                      <div class="growth-node-detail-gap">${selNode.unlocked ? "该阶段已稳固达成，继续向更高万时里程碑进发！" : `当前差值：${escapeHtml(selNode.shortfall)}`}</div>
                    </div>`
                      : ""
                  }

                  <div class="skill-branch-foot">
                    <span>分支累计 ${b.xp || 0} XP · 活跃目标 ${b.goals_count || 0} 项 · KR 均进度 ${b.avg_progress || 0}%</span>
                  </div>
                </div>`;
            })
            .join("")}
        </div>`;
    };

    const renderAchievementsTabHtml = () => {
      const f = state.growthAchFilter;
      let filtered = achievements;
      if (f === "relevant") filtered = achievements.filter((a) => a.is_relevant);
      else if (f === "discovered") filtered = achievements.filter((a) => a.is_discoverer);
      else if (f === "contracts") filtered = [];

      const activeContracts = contracts.filter((c) => c.status === "active");
      const doneContracts = contracts.filter((c) => c.status === "completed");

      const contractsHtml = `
        <div class="growth-contracts-wrap">
          <div class="growth-tab-toolbar" style="margin-bottom:10px">
            <div class="growth-tab-toolbar-hint">自主设定最多 3 个个人传奇契约，达成后可铸造进全服成就图鉴并永久留名</div>
            <button type="button" class="btn btn-primary btn-sm" id="btn-growth-new-contract" ${activeContracts.length >= 3 ? "disabled" : ""}>+ 立下传奇契约 (${activeContracts.length}/3)</button>
          </div>
          ${
            activeContracts.length
              ? `<div class="challenge-list">
                  ${activeContracts
                    .map(
                      (c) => `
                    <div class="challenge-card glass-panel">
                      <div class="challenge-main">
                        <div class="challenge-meta-row">
                          ${c.tag_name ? `<span class="task-goal-tag-pill">${escapeHtml(c.tag_name)}</span>` : ""}
                          <span class="badge badge-draft">${c.is_public ? "达成后全服留名" : "仅个人私藏"}</span>
                          ${c.target_metric ? `<span class="challenge-dur">验收：${escapeHtml(c.target_metric)}</span>` : ""}
                        </div>
                        <div class="challenge-title">${escapeHtml(c.title)}</div>
                        ${c.description ? `<div class="challenge-desc">${escapeHtml(c.description)}</div>` : ""}
                      </div>
                      <div class="challenge-actions">
                        <button type="button" class="btn btn-primary btn-sm btn-ctr-complete" data-ctr-id="${escapeHtml(c.id)}">达成并点亮</button>
                        <button type="button" class="btn btn-ghost btn-sm btn-ctr-del" data-ctr-id="${escapeHtml(c.id)}">移除</button>
                      </div>
                    </div>`
                    )
                    .join("")}
                </div>`
              : `<div class="glass-panel"><div class="empty-state" style="padding:20px">还没有立下个人传奇契约，点击右上角写下你今年最想兑现的一件大事吧。</div></div>`
          }
          ${
            doneContracts.length
              ? `<details class="eco-guide-details" style="margin-top:12px">
                  <summary>已兑现的个人传奇契约 (${doneContracts.length})</summary>
                  <div class="challenge-done-list">
                    ${doneContracts.map((c) => `<div class="challenge-done-row"><span>✦ ${escapeHtml(c.title)}</span><span>${formatShortDate(c.completed_at)}</span></div>`).join("")}
                  </div>
                </details>`
              : ""
          }
        </div>`;

      const achGridHtml = filtered.length
        ? `<div class="ach-grid">
            ${filtered
              .map((a) => {
                const pct = Math.max(0, Math.min(100, Math.round(((a.current || 0) / Math.max(1, a.target || 1)) * 100)));
                const rarityLbl = RARITY_LABEL[a.rarity] || "稀有";
                const discovererHtml = a.discovered_by_name
                  ? `<div class="ach-discoverer-plaque ${a.is_discoverer ? "is-me" : ""}">
                       <span>✦ 由用户 <strong>${escapeHtml(a.discovered_by_name)}</strong>${a.discovered_at ? ` 于 ${formatShortDate(a.discovered_at)}` : ""} 首次诞生</span>
                       <span>全服 ${a.unlock_count || 1} 人达成${a.total_users > 1 ? ` (${a.unlock_rate_pct}%)` : ""}</span>
                     </div>`
                  : `<div class="ach-discoverer-plaque is-virgin"><span>✦ 虚位以待 · 成为全服首位诞生者并永久留名</span></div>`;

                return `
                  <div class="ach-card glass-panel is-rarity-${escapeHtml(a.rarity || "rare")} ${a.unlocked ? "is-unlocked" : ""} ${a.is_mystery ? "is-mystery" : ""}">
                    <div class="ach-card-top">
                      <span class="ach-rarity-pill is-${escapeHtml(a.rarity || "rare")}">${escapeHtml(rarityLbl)}</span>
                      <span class="task-goal-tag-pill">${escapeHtml(a.domain || "综合")}</span>
                      <span class="ach-xp">+${a.xp || 20} XP</span>
                    </div>
                    <div class="ach-title-line">
                      <span class="ach-badge-icon">${a.unlocked ? "✦" : a.is_mystery ? "?" : "○"}</span>
                      <span class="ach-title">${escapeHtml(a.title)}</span>
                    </div>
                    <div class="ach-desc">${escapeHtml(a.description)}</div>
                    ${a.real_world_meaning ? `<div class="ach-meaning">${escapeHtml(a.real_world_meaning)}</div>` : ""}
                    ${discovererHtml}
                    ${
                      a.kind === "core"
                        ? `<div class="ach-progress-row">
                             <div class="ach-bar"><span style="width:${pct}%"></span></div>
                             <span class="ach-count">${a.unlocked ? `已点亮 · 第${a.my_rank || 1}位` : `${a.current || 0}/${a.target || 1}`}</span>
                           </div>`
                        : `<div class="ach-progress-row">
                             <span class="ach-count">${a.unlocked ? `✓ 已点亮 · 全服第 ${a.my_rank || 1} 位达成` : "探索线索 · 达成对应里程碑即可揭晓"}</span>
                           </div>`
                    }
                  </div>`;
              })
              .join("")}
          </div>`
        : f !== "contracts"
        ? `<div class="glass-panel"><div class="empty-state" style="padding:24px">${f === "discovered" ? "你还没有诞生属于自己的创世成就。当你的真实产出跨过关键里程碑，系统将自动铸造并铭刻你的名字！" : "暂无符合当前筛选的成就。"}</div></div>`
        : "";

      return `
        <div class="growth-tab-toolbar">
          <div class="growth-filter-pills" role="tablist">
            <button type="button" class="chip-btn ${f === "relevant" ? "active" : ""}" data-ach-filter="relevant">与我相关 (${achievements.filter((a) => a.is_relevant).length})</button>
            <button type="button" class="chip-btn ${f === "all" ? "active" : ""}" data-ach-filter="all">全服图鉴 (${achievements.length})</button>
            <button type="button" class="chip-btn ${f === "discovered" ? "active" : ""}" data-ach-filter="discovered">我诞生的成就 (${s.discovered_by_me || 0})</button>
            <button type="button" class="chip-btn ${f === "contracts" ? "active" : ""}" data-ach-filter="contracts">个人传奇契约 (${activeContracts.length})</button>
          </div>
          ${f !== "contracts" ? `<button type="button" class="btn btn-sm" id="btn-growth-quick-contract">+ 立下传奇契约</button>` : ""}
        </div>
        ${f === "contracts" ? contractsHtml : achGridHtml}
      `;
    };

    const renderChallengesTabHtml = () => {
      return `
        <div class="growth-tab-toolbar">
          <div class="growth-tab-toolbar-hint">每次生成或采纳计划后自动伴生 3 个微挑战；可随时「换一个」或按需「领取入今日日程」，在日程里标为「已完成」后自动结算（每周最多计入 3 次 XP 奖励）</div>
          <button type="button" class="btn btn-primary btn-sm" id="btn-growth-gen-ch">补充 / 刷新微挑战</button>
        </div>
        ${
          activeChallenges.length
            ? `<div class="challenge-list">
                ${activeChallenges
                  .map((c) => {
                    const isClaimed = Boolean(c.linked_task_id);
                    return `
                    <div class="challenge-card glass-panel ${isClaimed ? "is-claimed" : ""}" data-ch-id="${escapeHtml(c.id)}">
                      <div class="challenge-main">
                        <div class="challenge-meta-row">
                          ${c.tag_name ? `<span class="task-goal-tag-pill">${escapeHtml(c.tag_name)}</span>` : ""}
                          <span class="challenge-xp-pill">+${c.reward_xp || 20} XP</span>
                          <span class="challenge-dur">约 ${c.duration_minutes || 30} 分钟</span>
                          ${c.source_kr_title ? `<span class="badge badge-draft">关联 KR：${escapeHtml(c.source_kr_title)}</span>` : ""}
                          ${isClaimed ? `<span class="badge badge-approved">已入今日日程 · 完结自动结算</span>` : ""}
                        </div>
                        <div class="challenge-title">${escapeHtml(c.title)}</div>
                        ${c.description ? `<div class="challenge-desc">${escapeHtml(c.description)}</div>` : ""}
                      </div>
                      <div class="challenge-actions">
                        ${
                          isClaimed
                            ? `<button type="button" class="btn btn-sm btn-ch-goto-today">去日程推进 →</button>
                               <button type="button" class="btn btn-primary btn-sm btn-ch-complete" data-ch-id="${escapeHtml(c.id)}">手动结算</button>`
                            : `<button type="button" class="btn btn-primary btn-sm btn-ch-claim" data-ch-id="${escapeHtml(c.id)}">领取入今日日程</button>
                               <button type="button" class="btn btn-sm btn-ch-swap" data-ch-id="${escapeHtml(c.id)}">换一个</button>`
                        }
                        <button type="button" class="btn btn-ghost btn-sm btn-ch-dismiss" data-ch-id="${escapeHtml(c.id)}">跳过</button>
                      </div>
                    </div>`;
                  })
                  .join("")}
              </div>`
            : `<div class="glass-panel"><div class="empty-state" style="padding:24px">当前没有待领取的微挑战。去「计划拟定」生成一份新计划会自动伴生 3 个专属微挑战，或点右上角按需派发。</div></div>`
        }
        ${
          completedChallenges.length
            ? `<details class="eco-guide-details" style="margin-top:14px">
                <summary>已达成的微挑战记录 (${completedChallenges.length})</summary>
                <div class="challenge-done-list">
                  ${completedChallenges
                    .map(
                      (c) => `
                    <div class="challenge-done-row">
                      <span>✓ ${escapeHtml(c.title)}</span>
                      <span class="challenge-xp-pill">+${c.reward_xp || 20} XP · ${formatShortDate(c.completed_at)}</span>
                    </div>`
                    )
                    .join("")}
                </div>
              </details>`
            : ""
        }
      `;
    };

    const nextNeedXp = Math.max(0, (s.next_level_xp || 200) - (s.level_xp || 0));

    container.innerHTML = `
      <div class="notion-page-header growth-page-header">
        <div class="growth-page-head-row">
          <div class="growth-page-head-copy">
            <h1 class="page-title">成长档案</h1>
            <p class="page-sub growth-page-sub">以一万小时定律为标尺记录你在现实领域的真实积累，并把每一次突破铭刻进全服成就图鉴</p>
          </div>
          <div class="form-row growth-page-actions">
            <button type="button" class="btn btn-sm" id="btn-growth-privacy" title="控制诞生全服成就时展示昵称还是匿名">${s.achievement_anonymous ? "留名方式：匿名探索者" : `留名方式：${escapeHtml(s.credit_name || "公开昵称")}`}</button>
            <button type="button" class="btn btn-sm" id="btn-growth-rules">成长规则说明</button>
          </div>
        </div>
      </div>

      <div class="glass-panel growth-hero-card" style="margin-bottom:18px">
        <div class="skill-hero-top">
          <div class="growth-identity-block">
            <div class="skill-level-badge">
              <span class="skill-level-num">Lv.${s.level || 1}</span>
              <span class="skill-level-title">${escapeHtml(s.equipped_title || "启蒙起步期")}</span>
            </div>
            ${
              (s.available_titles || []).length > 1
                ? `<button type="button" class="btn btn-ghost btn-sm" id="btn-growth-equip-title">切换称号</button>`
                : ""
            }
          </div>
          <div class="skill-hero-xp-col">
            <div class="skill-hero-xp-head">
              <strong>总成长值 ${s.total_xp || 0} XP ${renderInfoTip(`日程 ${xpBd.tasks_xp || 0} XP · 微挑战 ${xpBd.challenges_xp || 0} XP · 复盘 ${xpBd.reviews_xp || 0} XP · 成就 ${xpBd.achievements_xp || 0} XP`)}</strong>
              <span>距 Lv.${(s.level || 1) + 1} 还需 ${nextNeedXp} XP</span>
            </div>
            ${renderXpProgressBarHtml(
              { hasBar: true, base: s.level_pct || 0, target: s.level_pct || 0 },
              { leftLabel: `本级 ${s.level_xp || 0} / ${s.next_level_xp || 200} XP`, rightLabel: `${s.level_pct || 0}%` }
            )}
          </div>
        </div>
        <div class="skill-kpi-strip">
          <div class="skill-kpi-pill"><span>累计深度专注</span><strong>${s.total_focus_hours || 0} h</strong></div>
          <div class="skill-kpi-pill"><span>已点亮万时节点</span><strong>${s.lit_nodes || 0} / ${s.total_nodes || 0}</strong></div>
          <div class="skill-kpi-pill"><span>我诞生的创世成就</span><strong>${s.discovered_by_me || 0} 枚</strong></div>
          <div class="skill-kpi-pill"><span>已解锁成就图鉴</span><strong>${s.unlocked_achievements || 0} / ${s.total_achievements || 0}</strong></div>
        </div>
      </div>

      <div class="notion-tabs" id="growth-tabs-bar" style="margin-bottom:16px">
        <button type="button" class="notion-tab ${activeTab === "tree" ? "active" : ""}" data-gtab="tree">领域技能树 (${branches.length})</button>
        <button type="button" class="notion-tab ${activeTab === "achievements" ? "active" : ""}" data-gtab="achievements">全服成就图鉴 (${s.unlocked_achievements || 0}/${s.total_achievements || 0})</button>
        <button type="button" class="notion-tab ${activeTab === "challenges" ? "active" : ""}" data-gtab="challenges">计划微挑战 (${activeChallenges.length})</button>
      </div>

      <div id="growth-tab-body">
        ${activeTab === "tree" ? renderTreeTabHtml() : activeTab === "achievements" ? renderAchievementsTabHtml() : renderChallengesTabHtml()}
      </div>
    `;

    // Bind top actions
    const rulesBtn = document.getElementById("btn-growth-rules");
    if (rulesBtn) rulesBtn.onclick = () => openRulesModal(xpRules);

    const equipBtn = document.getElementById("btn-growth-equip-title");
    if (equipBtn) {
      equipBtn.onclick = () =>
        openEquipTitleModal(s.available_titles || [], s.equipped_title || "", () => renderGrowthView());
    }

    const privBtn = document.getElementById("btn-growth-privacy");
    if (privBtn) {
      privBtn.onclick = async () => {
        const nextAnon = !s.achievement_anonymous;
        try {
          await request("/api/growth/privacy", {
            method: "POST",
            body: JSON.stringify({ achievement_anonymous: nextAnon }),
          });
          toast(nextAnon ? "已切换为匿名留名（新诞生成就将显示「匿名探索者」）" : "已开启昵称留名", "success");
          renderGrowthView();
        } catch (err) {
          toast(err.message, "error");
        }
      };
    }

    // Bind main tabs
    container.querySelectorAll("#growth-tabs-bar [data-gtab]").forEach((btn) => {
      btn.onclick = () => {
        state.growthActiveTab = btn.dataset.gtab;
        renderGrowthView();
      };
    });

    // Bind Tree tab interactions
    container.querySelectorAll("[data-node-tag]").forEach((nodeBtn) => {
      nodeBtn.onclick = () => {
        state.growthSelectedNodeMap[nodeBtn.dataset.nodeTag] = Number(nodeBtn.dataset.nodeIdx || 0);
        renderGrowthView();
      };
    });

    container.querySelectorAll(".btn-quick-equip").forEach((btn) => {
      btn.onclick = async () => {
        try {
          await request("/api/growth/equip-title", {
            method: "POST",
            body: JSON.stringify({ title: btn.dataset.equipTitle }),
          });
          toast(`已佩戴称号「${btn.dataset.equipTitle}」`, "success");
          renderGrowthView();
        } catch (err) {
          toast(err.message, "error");
        }
      };
    });

    const refAllBtn = document.getElementById("btn-growth-refresh-all-bm");
    if (refAllBtn) {
      refAllBtn.onclick = async () => {
        refAllBtn.disabled = true;
        refAllBtn.textContent = "AI 校准中…";
        try {
          await request("/api/growth/benchmarks/refresh", { method: "POST", body: JSON.stringify({}) });
          toast("已完成全部领域现实阶段评估校准", "success");
          renderGrowthView();
        } catch (err) {
          toast(err.message, "error");
          refAllBtn.disabled = false;
          refAllBtn.textContent = "AI 校准全部现实阶段";
        }
      };
    }

    container.querySelectorAll(".btn-bm-refresh-one").forEach((btn) => {
      btn.onclick = async () => {
        btn.disabled = true;
        btn.textContent = "校准中";
        try {
          await request("/api/growth/benchmarks/refresh", {
            method: "POST",
            body: JSON.stringify({ tag: btn.dataset.bmTag }),
          });
          toast(`已完成「${btn.dataset.bmTag}」现实阶段校准`, "success");
          renderGrowthView();
        } catch (err) {
          toast(err.message, "error");
          btn.disabled = false;
          btn.textContent = "校准";
        }
      };
    });

    // Bind Achievements tab interactions
    container.querySelectorAll("[data-ach-filter]").forEach((btn) => {
      btn.onclick = () => {
        state.growthAchFilter = btn.dataset.achFilter;
        renderGrowthView();
      };
    });

    const openCtrModal = () =>
      openCreateContractModal(
        branches.map((b) => b.tag),
        () => {
          state.growthAchFilter = "contracts";
          renderGrowthView();
        }
      );
    const newCtrBtn = document.getElementById("btn-growth-new-contract");
    if (newCtrBtn) newCtrBtn.onclick = openCtrModal;
    const quickCtrBtn = document.getElementById("btn-growth-quick-contract");
    if (quickCtrBtn) quickCtrBtn.onclick = openCtrModal;

    container.querySelectorAll(".btn-ctr-complete").forEach((btn) => {
      btn.onclick = async () => {
        btn.disabled = true;
        try {
          const res = await request(`/api/growth/contracts/${encodeURIComponent(btn.dataset.ctrId)}/complete`, {
            method: "POST",
          });
          toast(
            res.minted
              ? `✦ 传奇契约已兑现，并成功铸造进全服图鉴（由 ${res.minted.discovered_by_name} 诞生）！`
              : "✦ 传奇契约已兑现！",
            "success"
          );
          renderGrowthView();
        } catch (err) {
          toast(err.message, "error");
          btn.disabled = false;
        }
      };
    });

    container.querySelectorAll(".btn-ctr-del").forEach((btn) => {
      btn.onclick = async () => {
        const ok = await showConfirmDialog({
          title: "移除该传奇契约？",
          message: "移除后可随时重新立下新的个人契约。",
          confirmText: "确认移除",
          danger: true,
        });
        if (!ok) return;
        try {
          await request(`/api/growth/contracts/${encodeURIComponent(btn.dataset.ctrId)}`, { method: "DELETE" });
          renderGrowthView();
        } catch (err) {
          toast(err.message, "error");
        }
      };
    });

    // Bind Challenges tab interactions
    const genChBtn = document.getElementById("btn-growth-gen-ch");
    if (genChBtn) {
      genChBtn.onclick = async () => {
        genChBtn.disabled = true;
        genChBtn.textContent = "派发中…";
        try {
          const res = await request("/api/growth/challenges/generate", {
            method: "POST",
            body: JSON.stringify({ count: 3, replace_unclaimed: activeChallenges.length >= 3 }),
          });
          toast(`已准备 ${(res.created || []).length} 个专属微挑战`, "success");
          renderGrowthView();
        } catch (err) {
          toast(err.message, "error");
          genChBtn.disabled = false;
          genChBtn.textContent = "补充 / 刷新微挑战";
        }
      };
    }

    container.querySelectorAll(".btn-ch-claim").forEach((btn) => {
      btn.onclick = async () => {
        btn.disabled = true;
        try {
          await request(`/api/growth/challenges/${encodeURIComponent(btn.dataset.chId)}/claim`, { method: "POST" });
          toast("已领取并加入今日日程！在日程里标为「已完成」后自动结算 XP", "success");
          renderGrowthView();
        } catch (err) {
          toast(err.message, "error");
          btn.disabled = false;
        }
      };
    });

    container.querySelectorAll(".btn-ch-swap").forEach((btn) => {
      btn.onclick = async () => {
        btn.disabled = true;
        try {
          await request(`/api/growth/challenges/${encodeURIComponent(btn.dataset.chId)}/swap`, { method: "POST" });
          toast("已为你换一条新的微挑战", "success");
          renderGrowthView();
        } catch (err) {
          toast(err.message, "error");
          btn.disabled = false;
        }
      };
    });

    container.querySelectorAll(".btn-ch-goto-today").forEach((btn) => {
      btn.onclick = () => switchView("today");
    });

    container.querySelectorAll(".btn-ch-complete").forEach((btn) => {
      btn.onclick = async () => {
        btn.disabled = true;
        try {
          const res = await request(`/api/growth/challenges/${encodeURIComponent(btn.dataset.chId)}/complete`, {
            method: "POST",
          });
          toast(`✦ 微挑战已完成！+${res.xp_earned || 20} XP`, "success");
          renderGrowthView();
        } catch (err) {
          toast(err.message, "error");
          btn.disabled = false;
        }
      };
    });

    container.querySelectorAll(".btn-ch-dismiss").forEach((btn) => {
      btn.onclick = async () => {
        try {
          await request(`/api/growth/challenges/${encodeURIComponent(btn.dataset.chId)}`, { method: "DELETE" });
          renderGrowthView();
        } catch (err) {
          toast(err.message, "error");
        }
      };
    });
  }

  return {
    renderGrowthView,
  };
};
