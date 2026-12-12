/* Clotho — Shared UI Kit, Reusable Components, Icons & Date/Period Helpers */
(() => {
  const { escapeHtml, todayStr } = window.ClothoAPI;

  const VIEW_TITLES = {
    today: "日程安排",
    drafts: "计划拟定",
    goals: "目标制定",
    dashboard: "执行看板",
    reviews: "周期复盘",
    trash: "废弃箱",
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
    deferred: "已延期",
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
    trash: (size = 13) =>
      `<svg width="${size}" height="${size}" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 4.2h11M5.8 4.2V2.9a.7.7 0 0 1 .7-.7h3a.7.7 0 0 1 .7.7v1.3M3.8 4.2l.7 8.9a1.1 1.1 0 0 0 1.1 1h4.8a1.1 1.1 0 0 0 1.1-1l.7-8.9"/></svg>`,
    send: (size = 15) =>
      `<svg width="${size}" height="${size}" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17.5 2.5L9.2 10.8"/><path d="M17.5 2.5L12.2 17.5L9.2 10.8L2.5 7.8L17.5 2.5Z"/></svg>`,
    tag: (size = 14) =>
      `<svg width="${size}" height="${size}" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 8.5V3.5a1 1 0 0 1 1-1h5l5.3 5.3a1.4 1.4 0 0 1 0 2l-3.5 3.5a1.4 1.4 0 0 1-2 0L2.5 8.5z"/><circle cx="5.5" cy="5.5" r="0.9" fill="currentColor" stroke="none"/></svg>`,
    lock: (size = 16) =>
      `<svg width="${size}" height="${size}" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="7" width="10" height="7" rx="1.6"/><path d="M5.2 7V5a2.8 2.8 0 1 1 5.6 0v2"/></svg>`,
  };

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
      <div class="modal-close-anchor">
        <button type="button" class="modal-close-btn modal-pinned-close" id="m-close" aria-label="关闭弹窗" title="关闭">
          ${ICONS.close(15)}
        </button>
      </div>
    `;
    dialog.innerHTML = pinnedCloseHtml + html;
    const allCloseBtns = dialog.querySelectorAll(".modal-close-btn");
    allCloseBtns.forEach((btn, idx) => {
      if (idx > 0) btn.remove();
    });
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

  // ---------- Unified 3-Mode Pacing Tabs + Forecast Renderer ----------
  function renderForecastUlHtml(rawForecast) {
    let list = [];
    if (Array.isArray(rawForecast)) {
      list = rawForecast.map((x) => String(x || "").trim()).filter(Boolean);
    } else if (typeof rawForecast === "string" && rawForecast.trim()) {
      const parts = rawForecast.split(/[\r\n]+|[；;]+/).map((s) => s.replace(/^[-*•·]\s*/, "").trim()).filter(Boolean);
      list = parts.length === 1 && parts[0].includes("、")
        ? parts[0].split("、").map((s) => s.trim()).filter(Boolean)
        : parts;
    }
    if (!list.length) list = ["稳步推进当前周期核心 OKR"];
    return `<ul class="draft-forecast-list">${list.map((it) => `<li>${escapeHtml(it)}</li>`).join("")}</ul>`;
  }

  function renderStructuredPointsHtml(rawText, fallbackText) {
    const text = String(rawText || fallbackText || "").trim();
    if (!text) return "";
    const chunks = text
      .split(/[\r\n]+|[；;。]+/)
      .map((s) => s.replace(/^[-*•·]\s*/, "").trim())
      .filter(Boolean);
    const items = chunks.length > 1
      ? chunks
      : text.includes("，") && text.length > 26
      ? text.split(/，+/).map((s) => s.trim()).filter(Boolean)
      : [text];
    return `<div class="draft-mode-kv-list">${items
      .map((pt) => `<div class="draft-mode-kv-item"><span class="draft-mode-kv-bullet"></span><span>${escapeHtml(pt)}</span></div>`)
      .join("")}</div>`;
  }

  function renderThreeModeTabsHtml({
    variants,
    activeMode,
    fallbackTasksCount = 0,
    modeAttr = "data-draft-view-mode",
    extraBtnAttrs = "",
    countSuffix = " 项任务",
    headerText = "",
    marginTop = "",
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
            ? `<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-bottom:8px">
                 <span style="font-size:13px;font-weight:650;color:var(--text-strong)">${escapeHtml(headerText)}</span>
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
              <div class="draft-mode-forecast-label"><span>目标推进预测</span><span class="draft-mode-kv-pill">量化预期</span></div>
              ${renderForecastUlHtml(activeVariant.goal_progress_forecast)}
            </div>
            <div class="draft-mode-forecast-cell">
              <div class="draft-mode-forecast-label"><span>预计达成目标所需时长</span><span class="draft-mode-kv-pill">周期预估</span></div>
              ${renderStructuredPointsHtml(activeVariant.estimated_completion_time, "按当前周期节奏达成")}
            </div>
            <div class="draft-mode-forecast-cell">
              <div class="draft-mode-forecast-label"><span>方案节奏说明</span><span class="draft-mode-kv-pill">${escapeHtml(modeLabel)}</span></div>
              ${renderStructuredPointsHtml(activeVariant.summary || activeVariant.intensity, (PACING_MODE_META[resolvedMode] || {}).desc)}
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

  window.ClothoUI = {
    VIEW_TITLES,
    LEVEL_CN,
    TASK_STATUS_CN,
    PACING_MODE_META,
    ICONS,
    CLOSE_ICON_BTN,
    swapPanePreservingScroll,
    showConfirmDialog,
    copyText,
    toast,
    openModal,
    closeModal,
    onModalClose,
    renderRichTextBoxHtml,
    bindRichTextBox,
    setRichTextContent,
    getRichTextAsMarkdown,
    renderForecastUlHtml,
    renderStructuredPointsHtml,
    renderThreeModeTabsHtml,
    buildWeekOptions,
    buildMonthOptions,
    buildYearOptions,
    getTimeGreeting,
    getIsoWeekKey,
    defaultPeriodForAgentLevel,
    isoWeekInfo,
    formatMonthTitle,
    formatLocalHHMM,
  };
})();
