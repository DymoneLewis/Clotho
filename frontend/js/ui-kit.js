/* Clotho — Shared UI Kit, Reusable Components, Icons & Date/Period Helpers */
(() => {
  const { escapeHtml, todayStr } = window.ClothoAPI;

  const VIEW_TITLES = {
    today: "日程安排",
    weekly_planner: "周计划",
    life_state: "生活状态",
    drafts: "计划拟定",
    goals: "目标制定",
    dashboard: "执行看板",
    reviews: "周期复盘",
    growth: "成长档案",
    trash: "废弃箱",
    guide: "使用指南",
    feedback: "意见反馈",
    settings: "系统设置",
  };

  const LEVEL_CN = {
    year: "年度",
    month: "月度",
    week: "周度",
    day: "每日",
  };

  const TASK_STATUS_CN = {
    todo: "未开始",
    in_progress: "进行中",
    interrupted: "被打断",
    partially_completed: "部分完成",
    deferred: "已延期",
    skipped: "已跳过",
    expired: "已过期",
    deferred_done: "延期完成",
    done: "已完成",
  };

  const PACING_MODE_META = {
    hardcore: { label: "硬核模式", desc: "高密度深度推进，全速冲刺核心目标" },
    normal: { label: "普通模式", desc: "稳健可持续节奏，兼顾核心推进与缓冲" },
    relaxed: { label: "休闲模式", desc: "轻量保底推进，只保留关键 P0 留足恢复" },
  };

  const ICONS = {
    close: (size = 15) =>
      `<svg width="${size}" height="${size}" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8"/></svg>`,
    info: (size = 13) =>
      `<svg width="${size}" height="${size}" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="8" cy="8" r="6.2"/><path d="M8 7.2v3.6"/><circle cx="8" cy="4.9" r="0.65" fill="currentColor" stroke="none"/></svg>`,
    trash: (size = 13) =>
      `<svg width="${size}" height="${size}" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 4.2h11M5.8 4.2V2.9a.7.7 0 0 1 .7-.7h3a.7.7 0 0 1 .7.7v1.3M3.8 4.2l.7 8.9a1.1 1.1 0 0 0 1.1 1h4.8a1.1 1.1 0 0 0 1.1-1l.7-8.9"/></svg>`,
    send: (size = 15) =>
      `<svg width="${size}" height="${size}" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17.5 2.5L9.2 10.8"/><path d="M17.5 2.5L12.2 17.5L9.2 10.8L2.5 7.8L17.5 2.5Z"/></svg>`,
    tag: (size = 14) =>
      `<svg width="${size}" height="${size}" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 8.5V3.5a1 1 0 0 1 1-1h5l5.3 5.3a1.4 1.4 0 0 1 0 2l-3.5 3.5a1.4 1.4 0 0 1-2 0L2.5 8.5z"/><circle cx="5.5" cy="5.5" r="0.9" fill="currentColor" stroke="none"/></svg>`,
    lock: (size = 16) =>
      `<svg width="${size}" height="${size}" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="7" width="10" height="7" rx="1.6"/><path d="M5.2 7V5a2.8 2.8 0 1 1 5.6 0v2"/></svg>`,
    listView: (size = 15) =>
      `<svg width="${size}" height="${size}" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5.5 4h8M5.5 8h8M5.5 12h8"/><circle cx="2.7" cy="4" r="0.9" fill="currentColor" stroke="none"/><circle cx="2.7" cy="8" r="0.9" fill="currentColor" stroke="none"/><circle cx="2.7" cy="12" r="0.9" fill="currentColor" stroke="none"/></svg>`,
    docView: (size = 15) =>
      `<svg width="${size}" height="${size}" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 2.2h5.2L12.8 5.8v8a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V3.2a1 1 0 0 1 1-1Z"/><path d="M9 2.2V6h3.8M5.4 8.6h5.2M5.4 11.2h3.6"/></svg>`,
  };

  function renderInfoTip(text, align = "center") {
    const clean = String(text || "").trim();
    if (!clean) return "";
    const alignCls = align === "right" ? "is-align-right" : align === "left" ? "is-align-left" : "";
    return `<span class="info-tip-trigger ${alignCls}" tabindex="0" role="note" aria-label="${escapeHtml(clean)}">${ICONS.info(13)}<span class="info-tip-popover" role="tooltip">${escapeHtml(clean)}</span></span>`;
  }

  function splitDraftTitleAndSubtitle(rawTitle, explicitSubtitle = "") {
    const titleStr = String(rawTitle || "").trim();
    const subStr = String(explicitSubtitle || "").trim();
    if (subStr) return { title: titleStr || "计划草案", subtitle: subStr };
    if (!titleStr) return { title: "计划草案", subtitle: "" };
    const m = /^(.{2,26}?)\s*(?:：|:|—|--|\s-\s|｜|\|)\s*(.{4,})$/.exec(titleStr);
    if (m) {
      return { title: m[1].trim(), subtitle: m[2].trim() };
    }
    return { title: titleStr, subtitle: "" };
  }

  function splitTaskTagAndTitle(rawTitle, fallbackTag = "") {
    const str = String(rawTitle || "").trim();
    let tag = String(fallbackTag || "").trim();
    let title = str;
    const m1 = /^(?:\[|【)\s*([^\]】：:]{1,18})\s*[:：]\s*(.+?)\s*(?:\]|】)?$/.exec(str);
    if (m1 && m1[2].trim()) {
      tag = m1[1].trim();
      title = m1[2].trim();
    } else {
      const m2 = /^(?:\[|【)\s*([^\]】]{1,18})\s*(?:\]|】)\s*[:：\-—]?\s*(.+)$/.exec(str);
      if (m2 && m2[2].trim()) {
        tag = m2[1].trim();
        title = m2[2].trim();
      }
    }
    return { tag, title };
  }

  const CLOSE_ICON_BTN = `<button type="button" class="modal-close-btn" id="m-close" aria-label="关闭" title="关闭">${ICONS.close(15)}</button>`;

  function swapPanePreservingScroll(pane, updateFn) {
    if (!pane) return;
    const prevY = window.scrollY || document.documentElement.scrollTop || 0;
    const prevH = pane.offsetHeight;
    if (prevH > 0) pane.style.minHeight = `${prevH}px`;
    updateFn();
    if ((window.scrollY || document.documentElement.scrollTop || 0) !== prevY) {
      window.scrollTo({ top: prevY, behavior: "instant" });
    }
    requestAnimationFrame(() => {
      pane.style.minHeight = "";
    });
  }

  function showConfirmDialog({
    title = "确认操作",
    message = "",
    detail = "",
    confirmText = "确认",
    cancelText = "取消",
    danger = true,
  } = {}) {
    return new Promise((resolve) => {
      const prev = document.getElementById("clotho-confirm-overlay");
      if (prev) prev.remove();

      const prevFocus = document.activeElement;
      const overlay = document.createElement("div");
      overlay.id = "clotho-confirm-overlay";
      overlay.className = "confirm-overlay";
      overlay.setAttribute("role", "alertdialog");
      overlay.setAttribute("aria-modal", "true");
      overlay.setAttribute("aria-labelledby", "clotho-confirm-title");
      overlay.innerHTML = `
        <div class="confirm-dialog">
          <h3 class="confirm-title" id="clotho-confirm-title">${escapeHtml(title)}</h3>
          ${message ? `<p class="confirm-message">${escapeHtml(message)}</p>` : ""}
          ${detail ? `<div class="confirm-detail">${escapeHtml(detail)}</div>` : ""}
          <div class="confirm-actions">
            <button type="button" class="btn btn-sm" id="clotho-confirm-cancel">${escapeHtml(cancelText)}</button>
            <button type="button" class="btn btn-sm ${danger ? "btn-danger-solid" : "btn-primary"}" id="clotho-confirm-ok">${escapeHtml(confirmText)}</button>
          </div>
        </div>
      `;
      document.body.appendChild(overlay);
      const appShell = document.getElementById("app-shell");
      if (appShell) appShell.inert = true;

      const cleanup = (result) => {
        document.removeEventListener("keydown", onKey);
        overlay.remove();
        const modalOpen = !document.getElementById("modal-overlay")?.classList.contains("hidden");
        if (appShell && !modalOpen) appShell.inert = false;
        if (prevFocus && typeof prevFocus.focus === "function" && document.contains(prevFocus)) {
          prevFocus.focus();
        }
        resolve(result);
      };
      const onKey = (e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          cleanup(false);
        }
      };
      document.addEventListener("keydown", onKey);
      overlay.onclick = (e) => { if (e.target === overlay) cleanup(false); };
      overlay.querySelector("#clotho-confirm-cancel").onclick = () => cleanup(false);
      overlay.querySelector("#clotho-confirm-ok").onclick = () => cleanup(true);
      const initFocusBtn = danger
        ? overlay.querySelector("#clotho-confirm-cancel")
        : overlay.querySelector("#clotho-confirm-ok");
      if (initFocusBtn) initFocusBtn.focus();
    });
  }

  function showDiscardReasonDialog({
    title = "确认废弃并记录原因",
    message = "",
    detail = "填写的废弃原因会沉淀到你的个人优化数据集，后续 AI 生成计划草案或重排日程时将优先参考避坑。",
    placeholder = "请简述为什么废弃这份 AI 方案（例如：排期太满缓冲不够、任务拆解过细、误挪了固定事项等）",
    quickReasons = [
      "节奏过密、缓冲时间不足",
      "任务拆解粒度不符合预期",
      "与实际固定安排冲突",
      "优先级排序不准确",
    ],
    confirmText = "确认废弃并记录原因",
    cancelText = "取消",
  } = {}) {
    return new Promise((resolve) => {
      const prev = document.getElementById("clotho-confirm-overlay");
      if (prev) prev.remove();

      const prevFocus = document.activeElement;
      const overlay = document.createElement("div");
      overlay.id = "clotho-confirm-overlay";
      overlay.className = "confirm-overlay";
      overlay.setAttribute("role", "alertdialog");
      overlay.setAttribute("aria-modal", "true");
      overlay.setAttribute("aria-labelledby", "clotho-discard-title");
      overlay.innerHTML = `
        <div class="confirm-dialog" style="max-width:480px">
          <h3 class="confirm-title" id="clotho-discard-title">${escapeHtml(title)}</h3>
          ${message ? `<p class="confirm-message">${escapeHtml(message)}</p>` : ""}
          ${detail ? `<div class="confirm-detail">${escapeHtml(detail)}</div>` : ""}
          ${
            Array.isArray(quickReasons) && quickReasons.length
              ? `<div class="discard-reason-chips">
                   ${quickReasons
                     .map((r) => `<button type="button" class="discard-reason-chip" data-quick-reason="${escapeHtml(r)}">${escapeHtml(r)}</button>`)
                     .join("")}
                 </div>`
              : ""
          }
          <div class="form-group" style="margin-top:10px">
            <label class="field-label" for="clotho-discard-reason-input">废弃原因 *</label>
            <textarea id="clotho-discard-reason-input" class="textarea" rows="3" placeholder="${escapeHtml(placeholder)}" required></textarea>
            <div class="form-error hidden" id="clotho-discard-err" style="margin-top:4px">请先填写废弃原因再确认。</div>
          </div>
          <div class="confirm-actions">
            <button type="button" class="btn btn-sm" id="clotho-discard-cancel">${escapeHtml(cancelText)}</button>
            <button type="button" class="btn btn-sm btn-danger-solid" id="clotho-discard-ok">${escapeHtml(confirmText)}</button>
          </div>
        </div>
      `;
      document.body.appendChild(overlay);
      const appShell = document.getElementById("app-shell");
      if (appShell) appShell.inert = true;

      const ta = overlay.querySelector("#clotho-discard-reason-input");
      const errEl = overlay.querySelector("#clotho-discard-err");

      overlay.querySelectorAll("[data-quick-reason]").forEach((chip) => {
        chip.onclick = () => {
          const val = chip.dataset.quickReason || "";
          const cur = ta.value.trim();
          if (!cur) ta.value = val;
          else if (!cur.includes(val)) ta.value = `${cur}；${val}`;
          errEl.classList.add("hidden");
          ta.focus();
        };
      });

      const cleanup = (result) => {
        document.removeEventListener("keydown", onKey);
        overlay.remove();
        const modalOpen = !document.getElementById("modal-overlay")?.classList.contains("hidden");
        if (appShell && !modalOpen) appShell.inert = false;
        if (prevFocus && typeof prevFocus.focus === "function" && document.contains(prevFocus)) {
          prevFocus.focus();
        }
        resolve(result);
      };
      const onKey = (e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          cleanup(null);
        }
      };
      document.addEventListener("keydown", onKey);
      overlay.onclick = (e) => { if (e.target === overlay) cleanup(null); };
      overlay.querySelector("#clotho-discard-cancel").onclick = () => cleanup(null);
      overlay.querySelector("#clotho-discard-ok").onclick = () => {
        const reason = ta.value.trim();
        if (!reason) {
          errEl.classList.remove("hidden");
          ta.focus();
          return;
        }
        cleanup({ confirmed: true, reason });
      };
      if (ta) ta.focus();
    });
  }

  async function copyText(text) {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return;
    }
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    document.execCommand("copy");
    ta.remove();
  }

  function toast(msg, type = "") {
    const host = document.getElementById("toast-container");
    if (!host) return;
    const el = document.createElement("div");
    el.className = `toast ${type}`;

    if (type === "error") {
      el.setAttribute("role", "alert");
      const text = String(msg || "发生未知错误");
      el.innerHTML = `
        <div class="toast-error-title">
          <span>报错信息</span>
          <button type="button" class="modal-close-btn toast-close-btn" aria-label="关闭" title="关闭" style="width:24px;height:24px">
            ${ICONS.close(13)}
          </button>
        </div>
        <div class="toast-error-msg">${escapeHtml(text)}</div>
        <div class="toast-error-actions">
          <button type="button" class="btn btn-sm toast-copy-btn">复制报错</button>
        </div>
      `;
      const copyBtn = el.querySelector(".toast-copy-btn");
      copyBtn.onclick = async () => {
        try {
          await copyText(text);
          copyBtn.textContent = "已复制 ✓";
          setTimeout(() => { copyBtn.textContent = "复制报错"; }, 1800);
        } catch {
          copyBtn.textContent = "复制失败，请手动选中";
        }
      };
      el.querySelector(".toast-close-btn").onclick = () => el.remove();
      host.appendChild(el);
      return;
    }

    el.textContent = msg;
    host.appendChild(el);
    setTimeout(() => el.remove(), 3400);
  }

  let _modalPrevFocus = null;
  let _modalKeyHandler = null;
  const _onModalCloseCallbacks = [];

  function onModalClose(fn) {
    if (typeof fn === "function") _onModalCloseCallbacks.push(fn);
  }

  function openModal(html, { closeOnBackdrop = true, wide = false, xl = false } = {}) {
    const overlay = document.getElementById("modal-overlay");
    const dialog = document.getElementById("modal-dialog");
    const appShell = document.getElementById("app-shell");
    if (overlay.classList.contains("hidden")) {
      _modalPrevFocus = document.activeElement;
    }
    overlay.dataset.closeOnBackdrop = closeOnBackdrop ? "1" : "0";
    dialog.classList.toggle("wide", Boolean(wide) && !xl);
    dialog.classList.toggle("xl", Boolean(xl));
    const pinnedCloseHtml = `
      <button type="button" class="modal-close-btn modal-pinned-close" id="m-close" aria-label="关闭弹窗" title="关闭">
        ${ICONS.close(15)}
      </button>
    `;
    const tmp = document.createElement("div");
    tmp.innerHTML = html;
    // Remove legacy inline close buttons so only the pinned top-right icon remains
    tmp.querySelectorAll(".modal-close-btn").forEach((b) => b.remove());
    const firstChild = tmp.firstElementChild;
    const hasHeader = Boolean(firstChild && firstChild.classList.contains("card-header"));

    dialog.innerHTML = "";
    dialog.insertAdjacentHTML("beforeend", pinnedCloseHtml);
    if (hasHeader) {
      dialog.appendChild(firstChild);
    }
    const scrollBody = document.createElement("div");
    scrollBody.className = "modal-scroll-body";
    while (tmp.firstChild) {
      scrollBody.appendChild(tmp.firstChild);
    }
    dialog.appendChild(scrollBody);

    const pinnedBtn = dialog.querySelector("#m-close");
    if (pinnedBtn) pinnedBtn.onclick = closeModal;

    const heading = dialog.querySelector("h1, h2, h3, .card-title");
    if (heading) {
      if (!heading.id) heading.id = "clotho-modal-heading";
      dialog.setAttribute("aria-labelledby", heading.id);
    } else {
      dialog.removeAttribute("aria-labelledby");
    }

    if (appShell) appShell.inert = true;
    overlay.classList.remove("hidden");
    if (window.ClothoNativeBridge && typeof window.ClothoNativeBridge.setModalOpen === "function") {
      window.ClothoNativeBridge.setModalOpen(true);
    }

    if (_modalKeyHandler) document.removeEventListener("keydown", _modalKeyHandler);
    _modalKeyHandler = (e) => {
      if (document.getElementById("clotho-confirm-overlay")) return;
      if (e.key === "Escape") {
        e.preventDefault();
        closeModal();
        return;
      }
      if (e.key === "Tab") {
        const focusables = Array.from(
          dialog.querySelectorAll('a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), [tabindex]:not([tabindex="-1"])')
        ).filter((el) => el.offsetParent !== null);
        if (!focusables.length) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (e.shiftKey && (document.activeElement === first || document.activeElement === dialog)) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener("keydown", _modalKeyHandler);
    requestAnimationFrame(() => {
      const autoTarget = dialog.querySelector("input:not([type='hidden']):not([disabled]), textarea:not([disabled]), button:not(#m-close):not([disabled])") || dialog;
      if (autoTarget && typeof autoTarget.focus === "function") autoTarget.focus();
    });
  }

  function closeModal() {
    _onModalCloseCallbacks.forEach((cb) => {
      try { cb(); } catch {}
    });
    const overlay = document.getElementById("modal-overlay");
    const dialog = document.getElementById("modal-dialog");
    const appShell = document.getElementById("app-shell");
    if (_modalKeyHandler) {
      document.removeEventListener("keydown", _modalKeyHandler);
      _modalKeyHandler = null;
    }
    if (overlay) {
      overlay.classList.add("hidden");
      overlay.dataset.closeOnBackdrop = "1";
    }
    if (dialog) {
      dialog.classList.remove("wide", "xl");
      dialog.innerHTML = "";
    }
    if (appShell && !document.getElementById("clotho-confirm-overlay")) {
      appShell.inert = false;
    }
    if (window.ClothoNativeBridge && typeof window.ClothoNativeBridge.setModalOpen === "function") {
      window.ClothoNativeBridge.setModalOpen(false);
    }
    const target = _modalPrevFocus;
    _modalPrevFocus = null;
    if (target && typeof target.focus === "function" && document.contains(target)) {
      target.focus();
    }
  }

  // ---------- Rich Text Box (Markdown-aware contenteditable) ----------
  function renderRichTextBoxHtml(idPrefix, placeholder) {
    return `
      <div class="rte-box" id="${idPrefix}-box">
        <div
          id="${idPrefix}"
          class="rte-editor"
          contenteditable="true"
          data-placeholder="${escapeHtml(placeholder || "")}"
          aria-label="${escapeHtml(placeholder || "富文本输入框")}"
        ></div>
        <div class="rte-toolbar-br" role="toolbar" aria-label="富文本格式工具栏">
          <button type="button" class="rte-btn" data-rte-cmd="bold" data-rte-target="${idPrefix}" title="加粗 (**文字**)" aria-label="加粗">
            <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4.5 3h4.2a2.4 2.4 0 0 1 0 4.8H4.5V3z"/><path d="M4.5 7.8h4.8a2.6 2.6 0 0 1 0 5.2H4.5V7.8z"/></svg>
          </button>
          <button type="button" class="rte-btn" data-rte-cmd="highlight" data-rte-target="${idPrefix}" title="高亮重点 (==文字==)" aria-label="高亮">
            <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M9.8 2.8l3.4 3.4-6.2 6.2H3.6V9l6.2-6.2z"/><path d="M2.5 14h11"/></svg>
          </button>
          <button type="button" class="rte-btn" data-rte-cmd="ul" data-rte-target="${idPrefix}" title="无序列表 (- 条目)" aria-label="无序列表">
            <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><circle cx="3" cy="4.2" r="0.9" fill="currentColor" stroke="none"/><circle cx="3" cy="8" r="0.9" fill="currentColor" stroke="none"/><circle cx="3" cy="11.8" r="0.9" fill="currentColor" stroke="none"/><path d="M6 4.2h7.5M6 8h7.5M6 11.8h7.5"/></svg>
          </button>
          <button type="button" class="rte-btn" data-rte-cmd="ol" data-rte-target="${idPrefix}" title="有序列表 (1. 条目)" aria-label="有序列表">
            <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 3.2h1v3M2.3 6.2h1.6M2.2 10.2c0-.6.5-1 1.1-1s1 .4 1 .9c0 .4-.2.7-.7 1l-1.4 1.1h2.2"/><path d="M6.5 4.5h7M6.5 8h7M6.5 11.5h7"/></svg>
          </button>
        </div>
      </div>`;
  }

  function bindRichTextBox(idPrefix) {
    const box = document.getElementById(`${idPrefix}-box`);
    const editor = document.getElementById(idPrefix);
    if (!box || !editor) return;
    editor.addEventListener("keyup", (e) => {
      if (e.key !== " ") return;
      const sel = window.getSelection();
      if (!sel || !sel.rangeCount || !sel.isCollapsed) return;
      const node = sel.anchorNode;
      if (!node || node.nodeType !== 3) return;
      const txt = node.nodeValue || "";
      if (txt === "- " || txt === "* ") {
        node.nodeValue = "";
        document.execCommand("insertUnorderedList", false, null);
      } else if (txt === "1. ") {
        node.nodeValue = "";
        document.execCommand("insertOrderedList", false, null);
      }
    });
    box.querySelectorAll(`[data-rte-target="${idPrefix}"]`).forEach((btn) => {
      btn.onmousedown = (e) => e.preventDefault();
      btn.onclick = () => {
        editor.focus();
        const cmd = btn.dataset.rteCmd;
        if (cmd === "bold") {
          document.execCommand("bold", false, null);
        } else if (cmd === "ul") {
          document.execCommand("insertUnorderedList", false, null);
        } else if (cmd === "ol") {
          document.execCommand("insertOrderedList", false, null);
        } else if (cmd === "highlight") {
          const sel = window.getSelection();
          if (sel && sel.rangeCount > 0 && !sel.isCollapsed) {
            const range = sel.getRangeAt(0);
            if (editor.contains(range.commonAncestorContainer)) {
              const parentMark =
                range.commonAncestorContainer.nodeType === 1
                  ? range.commonAncestorContainer.closest("mark")
                  : range.commonAncestorContainer.parentElement && range.commonAncestorContainer.parentElement.closest("mark");
              if (parentMark && editor.contains(parentMark)) {
                const txt = document.createTextNode(parentMark.textContent || "");
                parentMark.parentNode.replaceChild(txt, parentMark);
              } else {
                const mark = document.createElement("mark");
                mark.textContent = range.toString();
                range.deleteContents();
                range.insertNode(mark);
                sel.collapseToEnd();
              }
            }
          } else {
            document.execCommand("insertHTML", false, "<mark>重点</mark>&nbsp;");
          }
        }
      };
    });
  }

  function setRichTextContent(idPrefix, plainText) {
    const editor = document.getElementById(idPrefix);
    if (!editor) return;
    editor.textContent = plainText || "";
  }

  function getRichTextAsMarkdown(idPrefix) {
    const editor = document.getElementById(idPrefix);
    if (!editor) return "";
    function walk(node, listCtx = null) {
      if (node.nodeType === 3) return node.nodeValue || "";
      if (node.nodeType !== 1) return "";
      const tag = node.tagName.toLowerCase();
      if (tag === "br") return "\n";
      if (tag === "strong" || tag === "b") {
        const inner = Array.from(node.childNodes).map((c) => walk(c, listCtx)).join("").trim();
        return inner ? `**${inner}**` : "";
      }
      if (tag === "mark") {
        const inner = Array.from(node.childNodes).map((c) => walk(c, listCtx)).join("").trim();
        return inner ? `==${inner}==` : "";
      }
      if (tag === "ul") {
        return "\n" + Array.from(node.children)
          .filter((c) => c.tagName.toLowerCase() === "li")
          .map((li) => `- ${Array.from(li.childNodes).map((c) => walk(c, "ul")).join("").trim()}`)
          .filter((l) => l.length > 2)
          .join("\n") + "\n";
      }
      if (tag === "ol") {
        let idx = 1;
        return "\n" + Array.from(node.children)
          .filter((c) => c.tagName.toLowerCase() === "li")
          .map((li) => `${idx++}. ${Array.from(li.childNodes).map((c) => walk(c, "ol")).join("").trim()}`)
          .filter((l) => l.length > 3)
          .join("\n") + "\n";
      }
      const inner = Array.from(node.childNodes).map((c) => walk(c, listCtx)).join("");
      if (tag === "div" || tag === "p") return inner + "\n";
      return inner;
    }
    return walk(editor)
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  }

  // ---------- Unified 3-Mode Pacing Tabs + Componentized Forecast Renderer ----------
  function splitOutsideParens(rawText, delimiters = /[;\uFF1B\u3002\r\n]/) {
    const str = String(rawText || "").trim();
    if (!str) return [];
    const out = [];
    let buf = "";
    let depth = 0;
    for (let i = 0; i < str.length; i++) {
      const ch = str[i];
      if (ch === "(" || ch === "（" || ch === "[" || ch === "【") {
        depth += 1;
        buf += ch;
      } else if (ch === ")" || ch === "）" || ch === "]" || ch === "】") {
        depth = Math.max(0, depth - 1);
        buf += ch;
      } else if (depth === 0 && delimiters.test(ch)) {
        const piece = buf.replace(/^[-*•·]\s*/, "").trim();
        if (piece) out.push(piece);
        buf = "";
      } else {
        buf += ch;
      }
    }
    const tail = buf.replace(/^[-*•·]\s*/, "").trim();
    if (tail) out.push(tail);
    return out;
  }

  function parseProgressDelta(text) {
    const str = String(text || "");
    // 1. Explicit range: "30% → 55%", "从 20% 提升至 45%", "20%-45%", "20% 到 45%"
    const rangeM = /(\d{1,3})\s*%\s*(?:→|->|=>|~|至|到|—|-)\s*(\d{1,3})\s*%/.exec(str);
    if (rangeM) {
      const base = Math.max(0, Math.min(100, Number(rangeM[1])));
      const target = Math.max(base, Math.min(100, Number(rangeM[2])));
      return { hasBar: true, hasExplicitBase: true, isDeltaOnly: false, base, gain: Math.max(0, target - base), target };
    }
    // 2. Base + delta: "当前 30% ... +20%"
    const curM = /(?:当前|原有|原进度|目前|已有)\s*(\d{1,3})\s*%/.exec(str);
    const deltaM = /\+\s*(\d{1,3})\s*%/.exec(str);
    if (curM && deltaM) {
      const base = Math.max(0, Math.min(100, Number(curM[1])));
      const gain = Math.max(0, Math.min(100 - base, Number(deltaM[1])));
      return { hasBar: true, hasExplicitBase: true, isDeltaOnly: false, base, gain, target: base + gain };
    }
    // 3. Delta only: "+20%" -> gain known, base may be enriched from goalsList
    if (deltaM) {
      const gain = Math.max(1, Math.min(100, Number(deltaM[1])));
      return { hasBar: true, hasExplicitBase: false, isDeltaOnly: true, base: 0, gain, target: gain };
    }
    // 4. Target percentage only: "推进至 60%" / "预计 45%"
    const singleM = /(\d{1,3})\s*%/.exec(str);
    if (singleM) {
      const target = Math.max(1, Math.min(100, Number(singleM[1])));
      return { hasBar: true, hasExplicitBase: false, isDeltaOnly: false, base: 0, gain: target, target };
    }
    return { hasBar: false, hasExplicitBase: false, isDeltaOnly: false, base: 0, gain: 0, target: 0 };
  }

  function matchGoalInitialProgress(titleText, goalsList) {
    if (!Array.isArray(goalsList) || !goalsList.length || !titleText) return null;
    const clean = String(titleText).replace(/[^\u4e00-\u9fa5a-zA-Z0-9]/g, "").toLowerCase();
    if (!clean) return null;
    let best = null;
    let bestScore = 0;
    for (const g of goalsList) {
      const gTitle = String(g.title || "").replace(/[^\u4e00-\u9fa5a-zA-Z0-9]/g, "").toLowerCase();
      const gTag = String(g.tag_name || g.tag || "").replace(/[^\u4e00-\u9fa5a-zA-Z0-9]/g, "").toLowerCase();
      let score = 0;
      if (gTitle && (clean.includes(gTitle) || gTitle.includes(clean))) {
        score = Math.min(clean.length, gTitle.length) * 3;
      } else if (gTag && (clean.includes(gTag) || gTag.includes(clean))) {
        score = gTag.length * 2;
      } else if (gTitle) {
        // Count shared 2-grams for fuzzy CJK overlap
        let shared = 0;
        for (let i = 0; i < clean.length - 1; i++) {
          if (gTitle.includes(clean.slice(i, i + 2))) shared += 1;
        }
        if (shared >= 2) score = shared;
      }
      if (score > bestScore) {
        bestScore = score;
        best = g;
      }
    }
    if (!best) return null;
    const rawPct = Number(best.progress_pct ?? best.progress ?? 0);
    return Number.isFinite(rawPct) ? Math.max(0, Math.min(100, Math.round(rawPct))) : 0;
  }

  function renderXpProgressBarHtml(prog, opts = {}) {
    if (!prog || !prog.hasBar) return "";
    const base = Math.max(0, Math.min(100, Number(prog.base ?? 0)));
    const rawTarget = prog.target !== undefined ? Number(prog.target) : base + Number(prog.gain ?? 0);
    const target = Math.max(0, Math.min(100, rawTarget));
    const isDrop = target < base;
    const gainWidth = isDrop ? base : target;
    const baseWidth = isDrop ? target : base;
    const showLegend = opts.showLegend !== false;
    const sizeCls = opts.size === "sm" ? "is-sm" : "";
    const leftLabel = opts.leftLabel !== undefined ? opts.leftLabel : `当前 ${base}%`;
    const rightLabel = opts.rightLabel !== undefined ? opts.rightLabel : `预计 ${target}%`;
    return `
      <div class="xp-bar-wrap ${sizeCls}">
        <div class="xp-bar-track" role="progressbar" aria-valuenow="${target}" aria-valuemin="0" aria-valuemax="100">
          ${gainWidth > baseWidth ? `<span class="xp-bar-gain ${isDrop ? "is-drop" : ""}" style="width:${gainWidth}%"></span>` : ""}
          ${baseWidth > 0 ? `<span class="xp-bar-base" style="width:${baseWidth}%"></span>` : ""}
        </div>
        ${
          showLegend
            ? `<div class="xp-bar-legend">
                 <span class="xp-legend-base"><i class="xp-dot-base"></i>${escapeHtml(leftLabel)}</span>
                 <span class="xp-legend-target">${escapeHtml(rightLabel)}</span>
               </div>`
            : ""
        }
      </div>`;
  }

  function isRedundantForecastProgressClause(clause) {
    const s = String(clause || "").trim();
    if (!s) return true;
    // Strip pure/redundant progress restatements like "预计本周推进20%", "本周预计推进至60%", "预计达成+15%"
    const stripped = s
      .replace(/(?:当前|原有|原进度|目前|已有|本次|本周|本月|本季|今年|今日|今天|预计|预期|目标|进度|推进|达成|提升|增长|可达|将|可|约|至|到|为|\+|→|->|=>|~|—|-|\s|\d{1,3}%)+/g, "")
      .replace(/[，,。.;；:：()（）\[\]【】]/g, "")
      .trim();
    return stripped.length <= 1;
  }

  function extractForecastDetailBullets(desc) {
    const raw = String(desc || "").trim();
    if (!raw) return [];
    const bullets = [];
    // 1. Extract parenthetical detail text, e.g. "预计推进至 45%（完成色彩作业 2 幅、补齐速写 3 张）"
    const parenMatches = [];
    const stripped = raw.replace(/[（(]([^）)]+)[）)]/g, (_, inner) => {
      if (inner && inner.trim()) parenMatches.push(inner.trim());
      return " ";
    });
    parenMatches.forEach((inner) => {
      if (isRedundantForecastProgressClause(inner)) return;
      splitOutsideParens(inner, /[，,、;；\r\n]/).forEach((s) => {
        const clean = s.replace(/^(?:通过|包括|涵盖|实现|主要)[：:]?\s*/, "").trim();
        if (clean && !isRedundantForecastProgressClause(clean) && !bullets.includes(clean)) {
          bullets.push(clean);
        }
      });
    });
    // 2. Also strip leading progress phrasing from outer text and see if meaningful non-redundant detail remains
    const remainder = stripped
      .replace(/^(?:当前|原有|原进度|目前|已有)\s*\d{1,3}\s*%\s*(?:→|->|=>|~|至|到|—|-)?\s*/g, "")
      .replace(/^(?:预计|预期|本周|本月|本季|今日|本次|目标|进度|推进|达成|提升|增长|可达|将|可|约)+(?:\s*(?:推进|达成|提升|至|到|进度|目标|为|约))*\s*[+\-]?\d{1,3}\s*%\s*/g, "")
      .replace(/[+\-]?\d{1,3}\s*%\s*(?:→|->|=>|~|至|到|—|-)\s*\d{1,3}\s*%/g, "")
      .replace(/^[，,。.;；:：\-\s]+/, "")
      .trim();
    if (remainder && !isRedundantForecastProgressClause(remainder)) {
      splitOutsideParens(remainder, /[，,、;；\r\n]/).forEach((s) => {
        const clean = s.trim();
        if (clean && !isRedundantForecastProgressClause(clean) && !bullets.includes(clean)) {
          bullets.push(clean);
        }
      });
    }
    return bullets;
  }

  function renderForecastUlHtml(rawForecast, goalsList = []) {
    let list = [];
    if (Array.isArray(rawForecast)) {
      list = rawForecast.map((x) => String(x || "").trim()).filter(Boolean);
    } else if (typeof rawForecast === "string" && rawForecast.trim()) {
      const parts = splitOutsideParens(rawForecast, /[;\uFF1B\r\n]/);
      list = parts.length === 1 && parts[0].includes("、") && !/[（(]/.test(parts[0])
        ? parts[0].split("、").map((s) => s.trim()).filter(Boolean)
        : parts;
    }
    if (!list.length) list = ["稳步推进当前周期核心 OKR"];

    return `<div class="draft-comp-list">${list
      .map((item) => {
        // Parse "标题：进度说明" or "[标签] 标题 进度说明"
        let title = "";
        let desc = item;
        const sepM = /^([^：:]{2,28})[：:]\s*(.+)$/.exec(item);
        if (sepM) {
          title = sepM[1].trim();
          desc = sepM[2].trim();
        } else {
          const bracketM = /^[【\[]([^】\]]{1,18})[】\]]\s*(.+)$/.exec(item);
          if (bracketM) {
            title = bracketM[1].trim();
            desc = bracketM[2].trim();
          } else {
            const clauseM = /^([^，,（(]{2,22})[，,]\s*(.+)$/.exec(item);
            if (clauseM) {
              title = clauseM[1].trim();
              desc = clauseM[2].trim();
            } else {
              title = item;
              desc = "";
            }
          }
        }
        const prog = parseProgressDelta(item);
        if (prog.hasBar && !prog.hasExplicitBase) {
          const matchedBase = matchGoalInitialProgress(title, goalsList);
          if (matchedBase !== null) {
            if (prog.isDeltaOnly) {
              prog.base = matchedBase;
              prog.target = Math.min(100, matchedBase + prog.gain);
              prog.gain = Math.max(0, prog.target - prog.base);
            } else if (prog.target >= matchedBase) {
              prog.base = matchedBase;
              prog.gain = Math.max(0, prog.target - matchedBase);
            }
          }
        }

        const headlineHtml = prog.hasBar
          ? `<div class="draft-forecast-headline">
               <span class="draft-forecast-headline-main">预计目标达成进度 <strong>+${prog.gain}%</strong></span>
             </div>`
          : `<div class="draft-forecast-headline"><span class="draft-forecast-headline-main">按本档方案稳步推进</span></div>`;

        const detailBullets = extractForecastDetailBullets(desc);
        const detailUlHtml = detailBullets.length
          ? `<ul class="draft-forecast-detail-ul">${detailBullets.map((b) => `<li>${escapeHtml(b)}</li>`).join("")}</ul>`
          : "";

        return `
          <div class="draft-comp-row is-forecast">
            <div class="draft-comp-title-line">${escapeHtml(title)}</div>
            ${headlineHtml}
            ${detailUlHtml}
            ${renderXpProgressBarHtml(prog)}
          </div>`;
      })
      .join("")}</div>`;
  }

  function assessDurationRisk(rawText, modeKey, explicitRisk) {
    const src = String(explicitRisk || rawText || "").trim();
    const explicitStr = String(explicitRisk || "").trim();
    const highRe = /延至|延期|超期|来不及|压线|高风险|大幅落后|完不成|难以按期|排满|严重滞后/;
    const medRe = /仍需|偏紧|紧凑|缓冲|风险|注意|吃紧|加速|冲刺|依赖|前提|若|可能延迟|略滞后/;
    if (highRe.test(src)) {
      return {
        level: "high",
        label: "高风险",
        reason: explicitStr || "存在延期或压线冲刺压力，建议优先保住 P0 核心目标，必要时裁剪次要项。",
      };
    }
    if (medRe.test(src) || modeKey === "relaxed" || modeKey === "hardcore") {
      let defaultReason = "需保持稳定投入频次，避免连续顺延导致周期末端堆积。";
      if (modeKey === "relaxed") {
        defaultReason = "当前为轻松保底节奏，若核心目标截止期临近，后期可能存在进度缺口。";
      } else if (modeKey === "hardcore") {
        defaultReason = "高强度排布可缩短达成周期，但需注意精力波动与中途断档风险。";
      }
      return {
        level: "med",
        label: "中风险",
        reason: explicitStr || defaultReason,
      };
    }
    return {
      level: "low",
      label: "低风险",
      reason: explicitStr || "投入密度与目标截止周期匹配度较高，按节奏执行大概率可按期达成。",
    };
  }

  function renderEstimatedDurationHtml(rawText, fallbackText, modeKey = "normal", explicitRisk = "") {
    const text = String(rawText || fallbackText || "").trim();
    if (!text) return "";
    const chunks = splitOutsideParens(text, /[;\uFF1B\u3002\r\n]/);
    const items = chunks.length > 0 ? chunks : [text];

    const caveatRe = /^(?:注意|特别注意|提示|前提|建议|风险|补充|说明|若|如果|需注意|需预留|弹性|缓冲|注意留白|提醒)|(?:注意|需注意|请留意|风险在于|前提是|否则|建议预留)/;
    const mainItems = [];
    const caveatItems = [];

    items.forEach((pt) => {
      const cleanPt = pt.trim();
      if (!cleanPt) return;
      if (caveatRe.test(cleanPt) && items.length > 1) {
        caveatItems.push(cleanPt.replace(/^(?:注意|特别注意|提示|补充说明|提醒)[：:]\s*/, ""));
      } else {
        mainItems.push(cleanPt);
      }
    });

    if (!mainItems.length && caveatItems.length) {
      mainItems.push(caveatItems.shift());
    }

    const predSplitRe = /^(.{2,36}?)[，,\s]*((?:预计|仍需|还需|需要|约需|耗时|大概|大约|将需|需延至|周期|共需|至少需|大约需|可于|将在|需至).+)$/;

    const mainHtml = `<div class="draft-comp-list">${mainItems
      .map((pt) => {
        let title = "";
        let desc = "";
        const colonM = /^([^：:]{2,28})[：:]\s*(.+)$/.exec(pt);
        const predM = !colonM ? predSplitRe.exec(pt) : null;
        const parenM = !colonM && !predM ? /^([^（(]{2,28})[（(]([^）)]+)[）)]\s*(.*)$/.exec(pt) : null;
        if (colonM) {
          title = colonM[1].trim();
          desc = colonM[2].trim();
        } else if (predM && predM[1].trim().length >= 2) {
          title = predM[1].replace(/[，,\-\s]+$/, "").trim();
          desc = predM[2].trim();
        } else if (parenM) {
          title = parenM[1].trim();
          desc = [parenM[2].trim(), parenM[3].trim()].filter(Boolean).join(" · ");
        } else {
          const splitM = /^([^，,]{2,24})[，,]\s*(.+)$/.exec(pt);
          if (splitM) {
            title = splitM[1].trim();
            desc = splitM[2].trim();
          } else {
            title = pt;
            desc = "";
          }
        }
        const prog = parseProgressDelta(pt);
        const durationBadgeM = /(约?\s*\d+(?:\.\d+)?(?:\s*[–\-~]\s*\d+(?:\.\d+)?)?\s*(?:天|周|个月|月|小时|h|小时\/周|周内|天内))/.exec(pt);
        const durationBadge = !prog.hasBar && durationBadgeM ? durationBadgeM[1].replace(/\s+/g, "") : "";

        return `
          <div class="draft-comp-row is-duration">
            <div class="draft-comp-title-line">${escapeHtml(title)}</div>
            ${desc ? `<div class="draft-comp-desc-line">${escapeHtml(desc)}</div>` : ""}
            ${prog.hasBar ? renderXpProgressBarHtml(prog) : durationBadge ? `<div class="draft-comp-progress-row"><span class="draft-comp-pace-pill">预估周期 · ${escapeHtml(durationBadge)}</span></div>` : ""}
          </div>`;
      })
      .join("")}</div>`;

    const risk = assessDurationRisk(text, modeKey, explicitRisk);
    const riskHtml = `
      <div class="draft-risk-box is-${risk.level}">
        <div class="draft-risk-head">
          <span class="draft-risk-title">按期达成风险评估</span>
          <span class="draft-risk-badge is-${risk.level}">${escapeHtml(risk.label)}</span>
        </div>
        <div class="draft-risk-desc">${escapeHtml(risk.reason)}</div>
      </div>`;

    const caveatHtml = caveatItems.length
      ? `
        <div class="draft-caveat-box">
          <div class="draft-caveat-title">需要注意</div>
          <ul class="draft-caveat-list">
            ${caveatItems.map((c) => `<li>${escapeHtml(c)}</li>`).join("")}
          </ul>
        </div>`
      : "";

    return mainHtml + riskHtml + caveatHtml;
  }

  function renderStructuredPointsHtml(rawText, fallbackText) {
    const text = String(rawText || fallbackText || "").trim();
    if (!text) return "";
    // Never split inside parentheses so "(工作日每天 3 小时画画 + 1 小时运动，双日约 20 分钟)" stays intact
    const chunks = splitOutsideParens(text, /[;\uFF1B\u3002\r\n]/);
    const items = chunks.length > 0 ? chunks : [text];
    return `<div class="draft-comp-list">${items
      .map((pt) => {
        // Always split conclusion and detail onto 2 clean lines — never "结论：细节" inline
        const colonM = /^([^：:]{2,30})[：:]\s*(.+)$/.exec(pt);
        if (colonM) {
          return `
            <div class="draft-comp-row">
              <div class="draft-comp-title-line">${escapeHtml(colonM[1].trim())}</div>
              <div class="draft-comp-desc-line">${escapeHtml(colonM[2].trim())}</div>
            </div>`;
        }
        const parenM = /^([^（(]{2,30})[（(]([^）)]+)[）)]\s*(.*)$/.exec(pt);
        if (parenM) {
          const head = parenM[1].trim();
          const detail = parenM[2].trim();
          const rest = parenM[3].trim();
          return `
            <div class="draft-comp-row">
              <div class="draft-comp-title-line">${escapeHtml(head)}</div>
              <div class="draft-comp-desc-line">${escapeHtml([detail, rest].filter(Boolean).join(" · "))}</div>
            </div>`;
        }
        const dashM = /^(.{2,26}?)\s*(?:——|—|\s-\s)\s*(.+)$/.exec(pt);
        if (dashM) {
          return `
            <div class="draft-comp-row">
              <div class="draft-comp-title-line">${escapeHtml(dashM[1].trim())}</div>
              <div class="draft-comp-desc-line">${escapeHtml(dashM[2].trim())}</div>
            </div>`;
        }
        const commaM = /^([^，,]{3,24})[，,]\s*(.{6,})$/.exec(pt);
        if (commaM) {
          return `
            <div class="draft-comp-row">
              <div class="draft-comp-title-line">${escapeHtml(commaM[1].trim())}</div>
              <div class="draft-comp-desc-line">${escapeHtml(commaM[2].trim())}</div>
            </div>`;
        }
        return `
          <div class="draft-comp-row">
            <div class="draft-comp-title-line">${escapeHtml(pt)}</div>
          </div>`;
      })
      .join("")}</div>`;
  }

  function groupDraftTasksByGranularity(tasks, level = "week") {
    const list = Array.isArray(tasks) ? tasks : [];
    if (!list.length) return [];
    const normLevel = String(level || "week").toLowerCase();
    const groupsMap = new Map();
    const pushTo = (key, label, sublabel, order, task) => {
      if (!groupsMap.has(key)) {
        groupsMap.set(key, { key, label, sublabel: sublabel || "", order, tasks: [] });
      }
      groupsMap.get(key).tasks.push(task);
    };

    const parseYMD = (raw) => {
      const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(raw || "").trim());
      if (!m) return null;
      return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    };

    if (normLevel === "day") {
      list.forEach((t) => {
        const st = String(t.start_time || "").trim();
        const hm = /^(\d{1,2}):(\d{2})$/.exec(st);
        const hint = `${t.title || ""} ${t.description || ""}`;
        if (hm) {
          const h = Number(hm[1]);
          if (h < 12) pushTo("morning", "上午", "06:00 – 12:00", 0, t);
          else if (h < 18) pushTo("afternoon", "下午", "12:00 – 18:00", 1, t);
          else pushTo("evening", "晚上", "18:00 – 24:00", 2, t);
        } else if (/上午|早上|清晨|早间/.test(hint)) {
          pushTo("morning", "上午", "06:00 – 12:00", 0, t);
        } else if (/下午|午后|午间/.test(hint)) {
          pushTo("afternoon", "下午", "12:00 – 18:00", 1, t);
        } else if (/晚上|晚间|夜间|睡前/.test(hint)) {
          pushTo("evening", "晚上", "18:00 – 24:00", 2, t);
        } else {
          pushTo("flex", "全天 / 灵活时段", "", 3, t);
        }
      });
    } else if (normLevel === "week") {
      const wdNames = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"];
      list.forEach((t) => {
        const dt = parseYMD(t.scheduled_date || t.due_date);
        if (dt) {
          const wd = (dt.getDay() + 6) % 7;
          const dateTag = `${dt.getMonth() + 1}/${dt.getDate()}`;
          pushTo(`wd-${wd}`, wdNames[wd], dateTag, wd, t);
        } else {
          const hint = `${t.title || ""} ${t.description || ""}`;
          const wdM = /(周一|周二|周三|周四|周五|周六|周日|星期一|星期二|星期三|星期四|星期五|星期六|星期日)/.exec(hint);
          if (wdM) {
            const norm = wdM[1].replace("星期", "周");
            const wd = Math.max(0, wdNames.indexOf(norm));
            pushTo(`wd-${wd}`, wdNames[wd], "", wd, t);
          } else {
            pushTo("wd-flex", "本周灵活待排", "", 7, t);
          }
        }
      });
    } else if (normLevel === "month") {
      list.forEach((t) => {
        const dt = parseYMD(t.scheduled_date || t.due_date);
        if (dt) {
          const wk = getIsoWeekKey(dt);
          const info = isoWeekInfo(wk);
          const wom = Math.ceil(dt.getDate() / 7);
          pushTo(wk, `第 ${wom} 周`, `${wk}${info.range ? ` · ${info.range}` : ""}`, dt.getFullYear() * 100 + Number(wk.slice(-2)), t);
        } else {
          const hint = `${t.title || ""} ${t.description || ""}`;
          const wM = /第\s*([1-5一二三四五])\s*周/.exec(hint);
          if (wM) {
            const mapCn = { "一": 1, "二": 2, "三": 3, "四": 4, "五": 5 };
            const n = mapCn[wM[1]] || Number(wM[1]) || 1;
            pushTo(`w-${n}`, `第 ${n} 周`, "", n, t);
          } else {
            pushTo("w-flex", "本月灵活安排", "", 999999, t);
          }
        }
      });
    } else if (normLevel === "year") {
      list.forEach((t) => {
        const dt = parseYMD(t.scheduled_date || t.due_date);
        if (dt) {
          const y = dt.getFullYear();
          const m = dt.getMonth() + 1;
          const mk = `${y}-${String(m).padStart(2, "0")}`;
          pushTo(mk, `${y}年 ${m}月`, "", y * 100 + m, t);
        } else {
          const hint = `${t.title || ""} ${t.description || ""}`;
          const mM = /(\d{1,2})\s*月/.exec(hint);
          if (mM) {
            const m = Math.max(1, Math.min(12, Number(mM[1])));
            pushTo(`m-${m}`, `${m}月`, "", m, t);
          } else {
            pushTo("y-flex", "全年持续推进", "", 999999, t);
          }
        }
      });
    } else {
      list.forEach((t) => pushTo("all", "任务清单", "", 0, t));
    }

    return Array.from(groupsMap.values()).sort((a, b) => a.order - b.order);
  }

  function renderThreeModeTabsHtml({
    variants,
    activeMode,
    fallbackTasksCount = 0,
    modeAttr = "data-draft-view-mode",
    extraBtnAttrs = "",
    countSuffix = " 项任务",
    headerText = "",
    headerTip = "",
    marginTop = "",
    goalsList = [],
  } = {}) {
    if (!variants || typeof variants !== "object") return "";
    const modeKeys = ["hardcore", "normal", "relaxed"].filter((m) => variants[m]);
    if (!modeKeys.length) return "";
    const resolvedMode = modeKeys.includes(activeMode) ? activeMode : modeKeys[0];
    const activeVariant = variants[resolvedMode] || {};
    const activeIdx = Math.max(0, modeKeys.indexOf(resolvedMode));
    const activeCornerClass =
      activeIdx === 0 ? "active-first" : activeIdx === modeKeys.length - 1 ? "active-last" : "active-mid";
    const modeLabel = activeVariant.label || (PACING_MODE_META[resolvedMode] || {}).label || "普通模式";

    return `
      <div class="draft-mode-switcher"${marginTop ? ` style="margin-top:${marginTop}"` : ""}>
        ${
          headerText
            ? `<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-bottom:8px">
                 <span style="font-size:14px;font-weight:650;color:var(--text-strong)">${escapeHtml(headerText)}</span>
                 ${headerTip ? renderInfoTip(headerTip) : ""}
               </div>`
            : ""
        }
        <div class="draft-mode-tabs" role="tablist" aria-label="三档推进方案">
          ${modeKeys
            .map((m, idx) => {
              const v = variants[m];
              const isAct = m === resolvedMode;
              const tCnt = Array.isArray(v.tasks) && v.tasks.length ? v.tasks.length : fallbackTasksCount;
              const leftFillet = isAct && idx > 0
                ? `<svg class="draft-tab-fillet is-left" width="10" height="10" viewBox="0 0 10 10" aria-hidden="true"><path d="M10 0 A10 10 0 0 1 0 10 L10 10 Z" fill="var(--surface)"/><path d="M9.5 0 A9.5 9.5 0 0 1 0 9.5" fill="none" stroke="var(--text-strong)" stroke-width="1"/></svg>`
                : "";
              const rightFillet = isAct && idx < modeKeys.length - 1
                ? `<svg class="draft-tab-fillet is-right" width="10" height="10" viewBox="0 0 10 10" aria-hidden="true"><path d="M0 0 A10 10 0 0 0 10 10 L0 10 Z" fill="var(--surface)"/><path d="M0.5 0 A9.5 9.5 0 0 0 10 9.5" fill="none" stroke="var(--text-strong)" stroke-width="1"/></svg>`
                : "";
              return `
                <button type="button" class="draft-mode-tab ${isAct ? "active" : ""}" ${modeAttr}="${m}" ${extraBtnAttrs} role="tab" aria-selected="${isAct ? "true" : "false"}">
                  ${leftFillet}
                  ${rightFillet}
                  <span class="draft-mode-tab-title">
                    <span>${escapeHtml(v.label || (PACING_MODE_META[m] || {}).label || m)}</span>
                    <span class="draft-mode-kv-pill">${tCnt}${escapeHtml(countSuffix)}</span>
                  </span>
                  <span class="draft-mode-tab-sub">${escapeHtml(v.intensity || (PACING_MODE_META[m] || {}).desc || "")}</span>
                </button>`;
            })
            .join("")}
        </div>
        <div class="draft-mode-card-body ${activeCornerClass}" role="tabpanel">
          <div class="draft-mode-forecast-grid">
            <div class="draft-mode-forecast-cell">
              <div class="draft-mode-forecast-label"><span>方案说明</span><span class="draft-mode-kv-pill">${escapeHtml(modeLabel)}</span></div>
              ${renderStructuredPointsHtml(activeVariant.summary || activeVariant.intensity, (PACING_MODE_META[resolvedMode] || {}).desc)}
            </div>
            <div class="draft-mode-forecast-cell">
              <div class="draft-mode-forecast-label"><span>预计达成时长</span><span class="draft-mode-kv-pill">周期预估</span></div>
              ${renderEstimatedDurationHtml(activeVariant.estimated_completion_time, "按当前周期节奏达成", resolvedMode, activeVariant.completion_risk || activeVariant.risk_assessment || "")}
            </div>
            <div class="draft-mode-forecast-cell is-full-row">
              <div class="draft-mode-forecast-label"><span>目标推进预测</span><span class="draft-mode-kv-pill">量化预期</span></div>
              ${renderForecastUlHtml(activeVariant.goal_progress_forecast, goalsList)}
            </div>
          </div>
        </div>
      </div>
    `;
  }

  // ---------- Date & Period Option Builders ----------
  function buildWeekOptions(count = 8) {
    const list = [];
    const now = new Date();
    const dayNum = (now.getDay() + 6) % 7;
    const thisMon = new Date(now.getFullYear(), now.getMonth(), now.getDate() - dayNum);
    for (let i = 0; i < count; i++) {
      const mon = new Date(thisMon.getTime() + i * 7 * 86400000);
      const sun = new Date(mon.getTime() + 6 * 86400000);
      const thu = new Date(mon.getTime() + 3 * 86400000);
      const firstThu = new Date(thu.getFullYear(), 0, 4);
      const week = 1 + Math.round(((thu - firstThu) / 86400000 - 3 + ((firstThu.getDay() + 6) % 7)) / 7);
      const key = `${thu.getFullYear()}-W${String(week).padStart(2, "0")}`;
      const prefix = i === 0 ? "本周" : i === 1 ? "下周" : `${i}周后`;
      const range = `${mon.getMonth() + 1}/${mon.getDate()}–${sun.getMonth() + 1}/${sun.getDate()}`;
      list.push({ key, label: `${prefix} · ${key} (${range})` });
    }
    return list;
  }

  function buildMonthOptions(count = 12) {
    const list = [];
    const now = new Date();
    for (let i = 0; i < count; i++) {
      const d = new Date(now.getFullYear(), now.getMonth() + i, 1);
      const y = d.getFullYear();
      const m = d.getMonth() + 1;
      const key = `${y}-${String(m).padStart(2, "0")}`;
      const prefix = i === 0 ? "本月" : i === 1 ? "次月" : "";
      list.push({ key, label: `${prefix ? prefix + " · " : ""}${y}年 ${m}月` });
    }
    return list;
  }

  function buildYearOptions() {
    const y = new Date().getFullYear();
    return [
      { key: String(y), label: `今年 · ${y}年` },
      { key: String(y + 1), label: `明年 · ${y + 1}年` },
      { key: String(y + 2), label: `${y + 2}年` },
    ];
  }

  function getTimeGreeting() {
    const h = new Date().getHours();
    if (h < 6) return "夜深了";
    if (h < 12) return "早上好";
    if (h < 14) return "中午好";
    if (h < 18) return "下午好";
    return "晚上好";
  }

  function isoWeekInfo(weekKey) {
    const m = /^(\d{4})-W(\d{2})$/.exec(String(weekKey || "").trim());
    if (!m) return { monthKey: "未归类", label: weekKey || "未知周", range: "" };
    const y = Number(m[1]);
    const w = Number(m[2]);
    const jan4 = new Date(y, 0, 4);
    const jan4Dow = (jan4.getDay() + 6) % 7;
    const week1Mon = new Date(y, 0, 4 - jan4Dow);
    const mon = new Date(week1Mon.getTime() + (w - 1) * 7 * 86400000);
    const thu = new Date(mon.getTime() + 3 * 86400000);
    const sun = new Date(mon.getTime() + 6 * 86400000);
    const monthKey = `${thu.getFullYear()}-${String(thu.getMonth() + 1).padStart(2, "0")}`;
    const range = `${mon.getMonth() + 1}/${mon.getDate()}–${sun.getMonth() + 1}/${sun.getDate()}`;
    return { monthKey, label: `${weekKey}（${range}）`, range };
  }

  function formatMonthTitle(monthKey) {
    const m = /^(\d{4})-(\d{2})$/.exec(String(monthKey || ""));
    if (!m) return monthKey || "未归类月份";
    return `${m[1]}年 ${Number(m[2])}月`;
  }

  function getIsoWeekKey(dt) {
    const d = new Date(dt.getFullYear(), dt.getMonth(), dt.getDate());
    const dayNum = (d.getDay() + 6) % 7;
    d.setDate(d.getDate() - dayNum + 3);
    const firstThu = new Date(d.getFullYear(), 0, 4);
    const firstDayNum = (firstThu.getDay() + 6) % 7;
    firstThu.setDate(firstThu.getDate() - firstDayNum + 3);
    const week = 1 + Math.round((d - firstThu) / (7 * 86400000));
    return `${d.getFullYear()}-W${String(week).padStart(2, "0")}`;
  }

  function defaultPeriodForAgentLevel(level) {
    const today = todayStr(0);
    if (level === "year") return today.slice(0, 4);
    if (level === "month") return today.slice(0, 7);
    if (level === "week") return getIsoWeekKey(new Date());
    return today;
  }

  function formatLocalHHMM(isoStr) {
    if (!isoStr) return "";
    const dt = new Date(isoStr);
    if (Number.isNaN(dt.getTime())) return String(isoStr).slice(11, 16);
    const pad = (n) => String(n).padStart(2, "0");
    return `${pad(dt.getHours())}:${pad(dt.getMinutes())}:${pad(dt.getSeconds())}`;
  }

  // ---------- Global Bento Box Spotlight & Staggered Deal Entrance Engine ----------
  const BENTO_CARD_SELECTOR = [
    ".glass-panel",
    ".card",
    ".notion-callout",
    ".draft-composer-bar",
    ".agent-now-focus-bar",
    ".agent-workspace:not(.is-today-momentum) .agent-chat-stage",
    ".agent-history-orb",
    ".agent-composer-box",
    ".momentum-quick-chip",
    ".kpi-card",
    ".goal-card",
    ".draft-card-item",
    ".draft-doc-panel",
    ".review-detail-pane",
    ".rev-kpi-card",
    ".rev-okr-card",
    ".rev-acc-card",
    ".rev-wb-card",
    ".ach-card",
    ".challenge-card",
    ".skill-branch-card",
    ".guide-mod-card",
    ".provider-card",
    ".theme-mode-card",
    ".mem-settings-row",
    ".trash-item",
    ".task-item",
    ".tl-card",
    ".agent-icebreaker-card",
    ".agent-draft-card",
    ".agent-workload-card",
    ".agent-rc-kpi-card",
    ".agent-questions-wrap",
  ].join(", ");

  const BENTO_NO_LIFT_SELECTOR = [
    ".notion-callout",
    ".draft-composer-bar",
    ".agent-now-focus-bar",
    ".draft-doc-panel",
    ".review-detail-pane",
    ".draft-list-pane",
    ".agent-workspace:not(.is-today-momentum) .agent-chat-stage",
    ".agent-history-orb",
    ".agent-composer-box",
    ".momentum-quick-chip",
    ".settings-toc-rail",
    ".task-item",
    ".tl-card",
    ".resched-split-pane",
  ].join(", ");

  // Elements that have structural pseudo-elements or shouldn't get ::before/::after Bento overlay, only stagger
  const BENTO_STAGGER_ONLY_SELECTOR = ".agent-history-orb, .agent-now-focus-bar:not(.is-calm)";

  let _globalBentoBound = false;

  function initGlobalBentoEngine() {
    if (_globalBentoBound) return;
    const vc = document.getElementById("view-container");
    if (!vc) return;
    _globalBentoBound = true;

    let rafId = 0;
    let lastEvt = null;

    const updateAllSpotlights = () => {
      rafId = 0;
      if (!lastEvt) return;
      const cx = lastEvt.clientX;
      const cy = lastEvt.clientY;
      const vh = window.innerHeight || 900;
      const nodes = vc.querySelectorAll(".clotho-bento");
      for (let i = 0; i < nodes.length; i += 1) {
        const el = nodes[i];
        const r = el.getBoundingClientRect();
        if (r.width === 0 || r.height === 0 || r.bottom < -220 || r.top > vh + 220) continue;
        el.style.setProperty("--bx", `${(cx - r.left).toFixed(1)}px`);
        el.style.setProperty("--by", `${(cy - r.top).toFixed(1)}px`);
      }
    };

    vc.addEventListener("pointermove", (e) => {
      if (e.pointerType === "touch") return;
      lastEvt = e;
      vc.classList.add("is-bento-pointer-active");
      if (!rafId) rafId = requestAnimationFrame(updateAllSpotlights);
    });
    vc.addEventListener("pointerleave", () => {
      vc.classList.remove("is-bento-pointer-active");
    });
  }

  function applyViewBentoEffects(rootEl = null, { stagger = true, baseDelayMs = 0 } = {}) {
    initGlobalBentoEngine();
    const target = rootEl || document.getElementById("view-container");
    if (!target) return;
    const reduced = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const doStagger = Boolean(stagger && !reduced);

    const rawNodes = Array.from(target.querySelectorAll(BENTO_CARD_SELECTOR));
    let idx = 0;
    for (const el of rawNodes) {
      // Skip dashboard's dedicated bento tiles (handled by .dash-bento-grid) and modal interiors
      if (el.classList.contains("bento-tile") || el.closest(".dash-bento-grid") || el.closest(".modal-dialog")) {
        continue;
      }
      if (!el.matches(BENTO_STAGGER_ONLY_SELECTOR)) {
        el.classList.add("clotho-bento");
        if (el.matches(BENTO_NO_LIFT_SELECTOR)) {
          el.classList.add("no-bento-lift");
        }
      }
      if (doStagger) {
        // Allow children inside .agent-chat-stage (icebreaker cards / composer) to cascade after the stage itself
        const parentStagger = el.parentElement ? el.parentElement.closest(".clotho-stagger-in") : null;
        if (parentStagger && !parentStagger.classList.contains("agent-chat-stage")) {
          continue;
        }
        const stepIdx = Math.min(idx, 14);
        el.style.setProperty("--bento-i", String(stepIdx));
        el.style.setProperty("--bento-base-delay", `${Math.max(0, Number(baseDelayMs) || 0)}ms`);
        el.classList.remove("clotho-stagger-in");
        void el.offsetWidth;
        el.classList.add("clotho-stagger-in");
        const clearCls = () => {
          el.classList.remove("clotho-stagger-in");
          el.style.removeProperty("--bento-base-delay");
        };
        el.addEventListener("animationend", clearCls, { once: true });
        setTimeout(clearCls, (Number(baseDelayMs) || 0) + 460 + stepIdx * 42 + 90);
        idx += 1;
      }
    }
  }

  window.ClothoUI = {
    VIEW_TITLES,
    LEVEL_CN,
    TASK_STATUS_CN,
    PACING_MODE_META,
    ICONS,
    CLOSE_ICON_BTN,
    renderInfoTip,
    splitDraftTitleAndSubtitle,
    splitTaskTagAndTitle,
    swapPanePreservingScroll,
    showConfirmDialog,
    showDiscardReasonDialog,
    copyText,
    toast,
    openModal,
    closeModal,
    onModalClose,
    renderRichTextBoxHtml,
    bindRichTextBox,
    setRichTextContent,
    getRichTextAsMarkdown,
    renderXpProgressBarHtml,
    renderForecastUlHtml,
    renderStructuredPointsHtml,
    renderThreeModeTabsHtml,
    groupDraftTasksByGranularity,
    buildWeekOptions,
    buildMonthOptions,
    buildYearOptions,
    getTimeGreeting,
    getIsoWeekKey,
    defaultPeriodForAgentLevel,
    isoWeekInfo,
    formatMonthTitle,
    formatLocalHHMM,
    initGlobalBentoEngine,
    applyViewBentoEffects,
  };
})();
