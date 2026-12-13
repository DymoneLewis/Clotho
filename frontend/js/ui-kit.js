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
      return { hasBar: true, base, gain: Math.max(0, target - base), target };
    }
    // 2. Base + delta: "当前 30% ... +20%"
    const curM = /(?:当前|原有|原进度|目前|已有)\s*(\d{1,3})\s*%/.exec(str);
    const deltaM = /\+\s*(\d{1,3})\s*%/.exec(str);
    if (curM && deltaM) {
      const base = Math.max(0, Math.min(100, Number(curM[1])));
      const gain = Math.max(0, Math.min(100 - base, Number(deltaM[1])));
      return { hasBar: true, base, gain, target: base + gain };
    }
    // 3. Delta only: "+20%" -> render as pure XP gain segment from 0
    if (deltaM) {
      const gain = Math.max(4, Math.min(100, Number(deltaM[1])));
      return { hasBar: true, base: 0, gain, target: gain };
    }
    // 4. Target percentage only: "推进至 60%" / "预计 45%"
    const singleM = /(\d{1,3})\s*%/.exec(str);
    if (singleM) {
      const target = Math.max(4, Math.min(100, Number(singleM[1])));
      return { hasBar: true, base: 0, gain: target, target };
    }
    return { hasBar: false, base: 0, gain: 0, target: 0 };
  }

  function renderXpProgressBarHtml(prog) {
    if (!prog || !prog.hasBar) return "";
    const base = Math.max(0, Math.min(100, prog.base));
    const gain = Math.max(0, Math.min(100 - base, prog.gain));
    const target = Math.min(100, base + gain);
    const legendParts = [];
    if (base > 0) {
      legendParts.push(`<span class="xp-legend-base"><i class="xp-dot-base"></i>原进度 ${base}%</span>`);
    }
    if (gain > 0) {
      legendParts.push(`<span class="xp-legend-gain"><i class="xp-dot-gain"></i>本次 +${gain}%</span>`);
    }
    legendParts.push(`<span class="xp-legend-target">预计 ${target}%</span>`);
    return `
      <div class="xp-bar-wrap">
        <div class="xp-bar-track" role="progressbar" aria-valuenow="${target}" aria-valuemin="0" aria-valuemax="100">
          ${base > 0 ? `<span class="xp-bar-base" style="width:${base}%"></span>` : ""}
          ${gain > 0 ? `<span class="xp-bar-gain" style="left:${base}%;width:${gain}%"></span>` : ""}
        </div>
        <div class="xp-bar-legend">${legendParts.join("")}</div>
      </div>`;
  }

  function renderForecastUlHtml(rawForecast) {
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
        const sepM = /^([^：:]{2,26})[：:]\s*(.+)$/.exec(item);
        if (sepM) {
          title = sepM[1].trim();
          desc = sepM[2].trim();
        } else {
          const bracketM = /^[【\[]([^】\]]{1,18})[】\]]\s*(.+)$/.exec(item);
          if (bracketM) {
            title = bracketM[1].trim();
            desc = bracketM[2].trim();
          } else {
            const clauseM = /^([^，,（(]{2,20})[，,]\s*(.+)$/.exec(item);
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
        const progressLine =
          desc ||
          (prog.hasBar
            ? prog.base > 0
              ? `当前 ${prog.base}% → 预计 ${prog.target}%（+${prog.gain}%）`
              : `预计推进 +${prog.gain}%`
            : "按本档方案稳步推进");

        return `
          <div class="draft-comp-row is-forecast">
            <div class="draft-comp-title-line">${escapeHtml(title)}</div>
            <div class="draft-comp-desc-line">${escapeHtml(progressLine)}</div>
            ${renderXpProgressBarHtml(prog)}
          </div>`;
      })
      .join("")}</div>`;
  }

  function renderEstimatedDurationHtml(rawText, fallbackText) {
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

    const mainHtml = `<div class="draft-comp-list">${mainItems
      .map((pt) => {
        let title = "";
        let desc = "";
        const parenM = /^([^（(]{2,28})[（(]([^）)]+)[）)]\s*(.*)$/.exec(pt);
        const colonM = /^([^：:]{2,24})[：:]\s*(.+)$/.exec(pt);
        if (parenM) {
          title = parenM[1].trim();
          desc = [parenM[2].trim(), parenM[3].trim()].filter(Boolean).join(" · ");
        } else if (colonM) {
          title = colonM[1].trim();
          desc = colonM[2].trim();
        } else {
          const splitM = /^([^，,]{2,22})[，,]\s*(.+)$/.exec(pt);
          if (splitM) {
            title = splitM[1].trim();
            desc = splitM[2].trim();
          } else {
            title = pt;
            desc = "";
          }
        }
        const prog = parseProgressDelta(pt);
        const durationBadgeM = /(约?\s*\d+(?:\.\d+)?\s*(?:天|周|个月|月|小时|h|小时\/周|周内|天内))/.exec(pt);
        const durationBadge = !prog.hasBar && durationBadgeM ? durationBadgeM[1].replace(/\s+/g, "") : "";

        return `
          <div class="draft-comp-row is-duration">
            <div class="draft-comp-title-line">${escapeHtml(title)}</div>
            ${desc ? `<div class="draft-comp-desc-line">${escapeHtml(desc)}</div>` : ""}
            ${prog.hasBar ? renderXpProgressBarHtml(prog) : durationBadge ? `<div class="draft-comp-progress-row"><span class="draft-comp-pace-pill">预估周期 · ${escapeHtml(durationBadge)}</span></div>` : ""}
          </div>`;
      })
      .join("")}</div>`;

    const caveatHtml = caveatItems.length
      ? `
        <div class="draft-caveat-box">
          <div class="draft-caveat-title">需要注意</div>
          <ul class="draft-caveat-list">
            ${caveatItems.map((c) => `<li>${escapeHtml(c)}</li>`).join("")}
          </ul>
        </div>`
      : "";

    return mainHtml + caveatHtml;
  }

  function renderStructuredPointsHtml(rawText, fallbackText) {
    const text = String(rawText || fallbackText || "").trim();
    if (!text) return "";
    // Never split inside parentheses so "(工作日每天 3 小时画画 + 1 小时运动，双日约 20 分钟)" stays intact
    const chunks = splitOutsideParens(text, /[;\uFF1B\u3002\r\n]/);
    const items = chunks.length > 0 ? chunks : [text];
    return `<div class="draft-comp-list">${items
      .map((pt) => {
        const parenM = /^([^（(]{2,28})[（(]([^）)]+)[）)]\s*(.*)$/.exec(pt);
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
        const colonM = /^([^：:]{2,20})[：:]\s*(.+)$/.exec(pt);
        if (colonM) {
          return `
            <div class="draft-comp-row">
              <div class="draft-comp-title-line">${escapeHtml(colonM[1].trim())}</div>
              <div class="draft-comp-desc-line">${escapeHtml(colonM[2].trim())}</div>
            </div>`;
        }
        return `
          <div class="draft-comp-row">
            <div class="draft-comp-desc-line">${escapeHtml(pt)}</div>
          </div>`;
      })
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
    headerTip = "",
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
              ${renderEstimatedDurationHtml(activeVariant.estimated_completion_time, "按当前周期节奏达成")}
            </div>
            <div class="draft-mode-forecast-cell is-full-row">
              <div class="draft-mode-forecast-label"><span>目标推进预测</span><span class="draft-mode-kv-pill">量化预期</span></div>
              ${renderForecastUlHtml(activeVariant.goal_progress_forecast)}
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
    renderInfoTip,
    splitDraftTitleAndSubtitle,
    splitTaskTagAndTitle,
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
