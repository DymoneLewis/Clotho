/* ============================================================================
   Clotho — Reusable Common UI Component Library (Zero Build Dependencies)
   Unifies: Select, DatePicker, TimePicker, TimeRangePicker, ChipMultiSelect,
   SegmentedSwitch, and Sticky TocRail (with Scrollspy + Compact Toggle)
   ============================================================================ */
window.ClothoComponents = (() => {
  const esc = (s) => (window.ClothoAPI && window.ClothoAPI.escapeHtml ? window.ClothoAPI.escapeHtml(s) : String(s ?? ""));
  const tr = (key, fallback, vars) =>
    window.ClothoI18n && typeof window.ClothoI18n.t === "function"
      ? window.ClothoI18n.t(key, fallback, vars)
      : fallback;

  // =========================================================================
  // 1. Unified Dropdown Selector (ClothoSelect)
  // =========================================================================
  function renderSelectOptionsHtml(options = [], currentValue = "", placeholder = "") {
    const out = [];
    if (placeholder) {
      out.push(`<option value="" ${currentValue === "" || currentValue == null ? "selected" : ""}>${esc(placeholder)}</option>`);
    }
    const groups = new Map();
    const ungrouped = [];
    (options || []).forEach((opt) => {
      if (typeof opt === "string" || typeof opt === "number") {
        ungrouped.push({ value: String(opt), label: String(opt) });
      } else if (opt && typeof opt === "object") {
        const item = {
          value: opt.value == null ? "" : String(opt.value),
          label: opt.label == null ? String(opt.value ?? "") : String(opt.label),
          disabled: Boolean(opt.disabled),
          group: opt.group || "",
        };
        if (item.group) {
          if (!groups.has(item.group)) groups.set(item.group, []);
          groups.get(item.group).push(item);
        } else {
          ungrouped.push(item);
        }
      }
    });
    const curStr = currentValue == null ? "" : String(currentValue);
    const renderOpt = (o) =>
      `<option value="${esc(o.value)}" ${o.value === curStr ? "selected" : ""} ${o.disabled ? "disabled" : ""}>${esc(o.label)}</option>`;

    ungrouped.forEach((o) => out.push(renderOpt(o)));
    groups.forEach((list, grpLabel) => {
      out.push(`<optgroup label="${esc(grpLabel)}">${list.map(renderOpt).join("")}</optgroup>`);
    });
    return out.join("");
  }

  function renderSelect(opts = {}) {
    const {
      id = "",
      name = "",
      value = "",
      options = [],
      placeholder = "",
      size = "md",
      disabled = false,
      ariaLabel = "",
      className = "",
      style = "",
      dataAttrs = {},
    } = opts;
    const sizeCls = size === "sm" ? "cc-select-sm" : "";
    const cls = ["select", "cc-select", sizeCls, className].filter(Boolean).join(" ");
    const dataStr = Object.entries(dataAttrs || {})
      .map(([k, v]) => `data-${esc(k)}="${esc(v)}"`)
      .join(" ");
    return `
      <select
        ${id ? `id="${esc(id)}"` : ""}
        ${name ? `name="${esc(name)}"` : ""}
        class="${cls}"
        ${ariaLabel ? `aria-label="${esc(ariaLabel)}"` : ""}
        ${disabled ? "disabled" : ""}
        ${style ? `style="${esc(style)}"` : ""}
        ${dataStr}
      >${renderSelectOptionsHtml(options, value, placeholder)}</select>
    `;
  }

  function mountSelect(slotOrId, opts = {}) {
    const slot = typeof slotOrId === "string" ? document.getElementById(slotOrId) : slotOrId;
    if (!slot) return null;
    slot.innerHTML = renderSelect(opts);
    const el = slot.querySelector("select");
    if (!el) return null;
    if (typeof opts.onChange === "function") {
      el.addEventListener("change", () => opts.onChange(el.value, el));
    }
    return {
      el,
      getValue: () => el.value,
      setValue: (v, silent = false) => {
        el.value = v == null ? "" : String(v);
        if (!silent && typeof opts.onChange === "function") opts.onChange(el.value, el);
      },
      setOptions: (nextOptions, nextValue) => {
        const targetVal = nextValue !== undefined ? nextValue : el.value;
        el.innerHTML = renderSelectOptionsHtml(nextOptions, targetVal, opts.placeholder || "");
        if (targetVal !== undefined) el.value = String(targetVal);
      },
      setDisabled: (flag) => {
        el.disabled = Boolean(flag);
      },
    };
  }

  // =========================================================================
  // 2. Unified DatePicker, TimePicker & TimeRangePicker
  // =========================================================================
  function mountDatePicker(slotOrId, opts = {}) {
    if (!window.NotionPickers) return null;
    return window.NotionPickers.mountDatePicker(slotOrId, opts);
  }

  function mountTimePicker(slotOrId, opts = {}) {
    if (!window.NotionPickers) return null;
    return window.NotionPickers.mountTimePicker(slotOrId, opts);
  }

  function mountTimeRangePicker(opts = {}) {
    const {
      startSlot,
      endSlot,
      startId = "cc-start-time",
      endId = "cc-end-time",
      startValue = "09:30",
      endValue = "10:30",
      durationInput = null,
      durationChipsSelector = "",
      startQuickTimes = ["09:00", "09:30", "10:30", "14:00", "16:00", "20:00"],
      endQuickTimes = ["10:00", "11:00", "12:00", "15:00", "17:30", "21:30"],
      onChange = null,
    } = opts;
    if (!window.NotionPickers) return null;

    const durEl = typeof durationInput === "string" ? document.getElementById(durationInput) : durationInput;
    const syncChips = (mins) => {
      if (!durationChipsSelector) return;
      document.querySelectorAll(durationChipsSelector).forEach((c) => {
        c.classList.toggle("active", Number(c.dataset.dur) === Number(mins));
      });
    };

    let endPicker = null;
    const startPicker = window.NotionPickers.mountTimePicker(startSlot, {
      id: startId,
      value: startValue,
      quickTimes: startQuickTimes,
      onChange: (newStart) => {
        if (durEl && endPicker) {
          const mins = Math.max(5, Number(durEl.value || 60));
          endPicker.setValue(window.NotionPickers.addMinutesHM(newStart, mins), true);
        }
        if (typeof onChange === "function") {
          onChange({
            start: newStart,
            end: endPicker ? endPicker.getValue() : endValue,
            duration: durEl ? Number(durEl.value || 60) : window.NotionPickers.diffMinutesHM(newStart, endPicker ? endPicker.getValue() : endValue),
          });
        }
      },
    });

    endPicker = window.NotionPickers.mountTimePicker(endSlot, {
      id: endId,
      value: endValue,
      quickTimes: endQuickTimes,
      onChange: (newEnd) => {
        const diff = window.NotionPickers.diffMinutesHM(startPicker.getValue(), newEnd);
        if (diff > 0 && durEl) {
          durEl.value = String(diff);
          syncChips(diff);
        }
        if (typeof onChange === "function") {
          onChange({ start: startPicker.getValue(), end: newEnd, duration: diff });
        }
      },
    });

    if (durEl) {
      durEl.addEventListener("input", () => {
        const mins = Math.max(5, Number(durEl.value || 60));
        endPicker.setValue(window.NotionPickers.addMinutesHM(startPicker.getValue(), mins), true);
        syncChips(mins);
        if (typeof onChange === "function") {
          onChange({ start: startPicker.getValue(), end: endPicker.getValue(), duration: mins });
        }
      });
    }
    if (durationChipsSelector) {
      document.querySelectorAll(durationChipsSelector).forEach((chip) => {
        chip.addEventListener("click", () => {
          const mins = Number(chip.dataset.dur);
          if (durEl) durEl.value = String(mins);
          endPicker.setValue(window.NotionPickers.addMinutesHM(startPicker.getValue(), mins), true);
          syncChips(mins);
          if (typeof onChange === "function") {
            onChange({ start: startPicker.getValue(), end: endPicker.getValue(), duration: mins });
          }
        });
      });
    }

    return {
      startPicker,
      endPicker,
      getStart: () => (startPicker ? startPicker.getValue() : ""),
      getEnd: () => (endPicker ? endPicker.getValue() : ""),
      getDuration: () => window.NotionPickers.diffMinutesHM(startPicker.getValue(), endPicker.getValue()),
      setRange: (s, e, silent = true) => {
        if (startPicker && s) startPicker.setValue(s, silent);
        if (endPicker && e) endPicker.setValue(e, silent);
      },
    };
  }

  // =========================================================================
  // 3. Reusable Chip Multi-Select (with Disabled/Unconfigured State)
  // =========================================================================
  function renderChipMultiSelect(opts = {}) {
    const {
      id = "",
      items = [], // [{ value, label, checked, disabled, badge, hint, iconHtml }]
      emptyHint = "",
      className = "",
    } = opts;
    if (!items.length) {
      return emptyHint ? `<div class="cc-chip-empty">${esc(emptyHint)}</div>` : "";
    }
    const itemsHtml = items
      .map((item) => {
        const isDisabled = Boolean(item.disabled);
        const isChecked = !isDisabled && Boolean(item.checked);
        const cls = [
          "cc-sync-chip",
          isChecked ? "is-selected" : "",
          isDisabled ? "is-disabled" : "",
        ]
          .filter(Boolean)
          .join(" ");
        return `
          <button
            type="button"
            class="${cls}"
            data-chip-val="${esc(item.value)}"
            aria-pressed="${isChecked ? "true" : "false"}"
            ${isDisabled ? 'disabled aria-disabled="true"' : ""}
            ${item.hint ? `title="${esc(item.hint)}"` : ""}
          >
            ${item.iconHtml ? `<span class="cc-sync-chip-icon" aria-hidden="true">${item.iconHtml}</span>` : ""}
            <span class="cc-sync-chip-label">${esc(item.label)}</span>
            ${item.badge ? `<span class="cc-sync-chip-badge ${isDisabled ? "is-unconfigured" : ""}">${esc(item.badge)}</span>` : ""}
          </button>`;
      })
      .join("");
    return `<div ${id ? `id="${esc(id)}"` : ""} class="cc-chip-multi-group ${esc(className)}" role="group">${itemsHtml}</div>`;
  }

  function bindChipMultiSelect(containerOrId, onChange = null) {
    const root = typeof containerOrId === "string" ? document.getElementById(containerOrId) : containerOrId;
    if (!root) return null;
    const getValues = () =>
      Array.from(root.querySelectorAll(".cc-sync-chip.is-selected:not(.is-disabled)")).map((b) => b.dataset.chipVal);

    root.querySelectorAll(".cc-sync-chip").forEach((btn) => {
      btn.addEventListener("click", () => {
        if (btn.disabled || btn.classList.contains("is-disabled")) return;
        const next = !btn.classList.contains("is-selected");
        btn.classList.toggle("is-selected", next);
        btn.setAttribute("aria-pressed", next ? "true" : "false");
        if (typeof onChange === "function") onChange(getValues(), btn.dataset.chipVal, next);
      });
    });

    return {
      el: root,
      getValues,
      setValues: (vals = []) => {
        const set = new Set((vals || []).map(String));
        root.querySelectorAll(".cc-sync-chip:not(.is-disabled)").forEach((btn) => {
          const on = set.has(btn.dataset.chipVal);
          btn.classList.toggle("is-selected", on);
          btn.setAttribute("aria-pressed", on ? "true" : "false");
        });
      },
    };
  }

  // =========================================================================
  // 3b. Reusable Single-Select Button Group & Apple-Style Switch
  // =========================================================================
  function renderButtonGroup(opts = {}) {
    const { id = "", options = [], value = "", ariaLabel = "", className = "" } = opts;
    const cur = String(value ?? "");
    return `
      <div ${id ? `id="${esc(id)}"` : ""} class="cc-btn-group ${esc(className)}" role="radiogroup" ${ariaLabel ? `aria-label="${esc(ariaLabel)}"` : ""}>
        ${(options || [])
          .map((o) => {
            const v = String(o.value ?? "");
            const active = v === cur;
            return `<button type="button" class="cc-btn-opt ${active ? "active" : ""}" data-opt-val="${esc(v)}" role="radio" aria-checked="${active ? "true" : "false"}">${esc(o.label)}</button>`;
          })
          .join("")}
      </div>`;
  }

  function bindButtonGroup(containerOrId, onChange = null) {
    const root = typeof containerOrId === "string" ? document.getElementById(containerOrId) : containerOrId;
    if (!root) return null;
    const getValue = () => {
      const act = root.querySelector(".cc-btn-opt.active");
      return act ? String(act.dataset.optVal ?? "") : "";
    };
    const setValue = (val, silent = false) => {
      const target = String(val ?? "");
      root.querySelectorAll(".cc-btn-opt").forEach((btn) => {
        const isAct = String(btn.dataset.optVal ?? "") === target;
        btn.classList.toggle("active", isAct);
        btn.setAttribute("aria-checked", isAct ? "true" : "false");
      });
      if (!silent && typeof onChange === "function") onChange(target);
    };
    root.querySelectorAll(".cc-btn-opt").forEach((btn) => {
      btn.addEventListener("click", () => setValue(btn.dataset.optVal ?? "", false));
    });
    return { el: root, getValue, setValue };
  }

  function renderSwitch(opts = {}) {
    const { id = "", label = "", hint = "", checked = false, className = "" } = opts;
    return `
      <label class="cc-switch-row ${esc(className)}" ${id ? `for="${esc(id)}"` : ""}>
        <span class="cc-switch-copy">
          <span class="cc-switch-label">${esc(label)}</span>
          ${hint ? `<span class="cc-switch-hint">${esc(hint)}</span>` : ""}
        </span>
        <span class="cc-switch">
          <input type="checkbox" ${id ? `id="${esc(id)}"` : ""} class="cc-switch-input" role="switch" ${checked ? "checked" : ""} />
          <span class="cc-switch-track" aria-hidden="true"><span class="cc-switch-thumb"></span></span>
        </span>
      </label>`;
  }

  // =========================================================================
  // 4. Reusable Apple Segmented Switch
  // =========================================================================
  function renderSegmented(opts = {}) {
    const { id = "", options = [], value = "", ariaLabel = "", className = "" } = opts;
    const cur = String(value ?? "");
    return `
      <div ${id ? `id="${esc(id)}"` : ""} class="apple-segmented ${esc(className)}" role="tablist" ${ariaLabel ? `aria-label="${esc(ariaLabel)}"` : ""}>
        ${(options || [])
          .map(
            (o) =>
              `<button type="button" class="apple-seg-btn ${String(o.value) === cur ? "active" : ""}" data-seg-val="${esc(o.value)}" role="tab" aria-selected="${String(o.value) === cur ? "true" : "false"}">${esc(o.label)}</button>`
          )
          .join("")}
      </div>
    `;
  }

  function bindSegmented(containerOrId, onChange = null) {
    const root = typeof containerOrId === "string" ? document.getElementById(containerOrId) : containerOrId;
    if (!root) return null;
    const setValue = (val, silent = false) => {
      const target = String(val ?? "");
      root.querySelectorAll("[data-seg-val]").forEach((btn) => {
        const act = btn.dataset.segVal === target;
        btn.classList.toggle("active", act);
        btn.setAttribute("aria-selected", act ? "true" : "false");
      });
      if (!silent && typeof onChange === "function") onChange(target);
    };
    root.querySelectorAll("[data-seg-val]").forEach((btn) => {
      btn.addEventListener("click", () => setValue(btn.dataset.segVal, false));
    });
    return {
      el: root,
      getValue: () => root.querySelector(".apple-seg-btn.active")?.dataset.segVal || "",
      setValue,
    };
  }

  // =========================================================================
  // 5. Reusable Sticky TOC Rail (Settings, Plan Drafts, OKR Goals, Reviews)
  // =========================================================================
  const _activeTocCleanups = new Map();

  function destroyToc(key = "default") {
    const fn = _activeTocCleanups.get(key);
    if (typeof fn === "function") {
      try {
        fn();
      } catch {
        // ignore
      }
      _activeTocCleanups.delete(key);
    }
  }

  function estimateHeadingPx(label) {
    const str = String(label || "").trim();
    let px = 0;
    for (let i = 0; i < str.length; i++) {
      px += str.charCodeAt(i) > 255 ? 12.5 : 6.8;
    }
    return px;
  }

  function computeTocBarWidthPx(label) {
    // 30% of visual heading length, clamped to keep minimal bars crisp and right-aligned
    const raw = Math.round(estimateHeadingPx(label) * 0.3);
    return Math.max(10, Math.min(44, raw));
  }

  function renderTocRailHtml(opts = {}) {
    const {
      title = tr("toc.title", "本页目录"),
      items = [], // [{ id, label, level: 1|2, meta?: string }]
      railId = "",
      compact = false,
      className = "",
    } = opts;
    if (!items.length) return "";

    const rowsHtml = items
      .map((it, idx) => {
        const w = computeTocBarWidthPx(it.label);
        return `
        <button
          type="button"
          class="cc-toc-line-btn ${it.level >= 2 ? "is-sub" : ""} ${idx === 0 ? "active" : ""}"
          data-toc-target="${esc(it.id)}"
          aria-current="${idx === 0 ? "true" : "false"}"
          aria-label="${esc(it.label)}"
        >
          <span class="cc-toc-bar" style="width:${w}px" aria-hidden="true"></span>
          <span class="cc-toc-pill">
            <span class="cc-toc-label">${esc(it.label)}</span>
            ${it.meta ? `<span class="cc-toc-meta">${esc(it.meta)}</span>` : ""}
          </span>
        </button>`;
      })
      .join("");

    return `
      <aside ${railId ? `id="${esc(railId)}"` : ""} class="cc-toc-rail ${compact ? "is-compact" : ""} ${esc(className)}" aria-label="${esc(title)}">
        <nav class="cc-toc-line-list">${rowsHtml}</nav>
      </aside>
    `;
  }

  function collectHeadingsFromContainer(containerEl, opts = {}) {
    if (!containerEl) return [];
    const {
      prefix = "toc-h",
      selector = "h1, h2, h3",
      skipSelector = "[data-toc-skip]",
    } = opts;
    const nodes = Array.from(containerEl.querySelectorAll(selector));
    const items = [];
    let seq = 0;
    nodes.forEach((node) => {
      if (skipSelector && node.closest(skipSelector)) return;
      const text = (node.textContent || "").replace(/\s+/g, " ").trim();
      if (!text) return;
      seq += 1;
      if (!node.id) {
        node.id = `${prefix}-${seq}`;
      }
      const tag = node.tagName.toLowerCase();
      const level = tag === "h3" ? 2 : 1;
      items.push({ id: node.id, label: text, level });
    });
    return items;
  }

  function mountTocRail(mountOrId, opts = {}) {
    const mountEl = typeof mountOrId === "string" ? document.getElementById(mountOrId) : mountOrId;
    const key = opts.key || (mountEl && mountEl.id) || "default";
    destroyToc(key);
    if (!mountEl) return null;

    const items = (opts.items || []).filter((it) => it && it.id && it.label);
    if (!items.length) {
      mountEl.innerHTML = "";
      mountEl.classList.add("hidden");
      return null;
    }

    mountEl.classList.remove("hidden");
    const offsetTop = Number(opts.offsetTop || 92);
    const title = opts.title || tr("toc.title", "本页目录");

    // Render sticky desktop rail + compact inline collapsible details for narrower viewports
    mountEl.innerHTML = `
      <details class="cc-toc-mobile-bar">
        <summary class="cc-toc-mobile-summary">
          <span class="cc-toc-mobile-icon" aria-hidden="true">☰</span>
          <span>${esc(title)}</span>
          <span class="cc-toc-count">${items.length}</span>
        </summary>
        <div class="cc-toc-mobile-list">
          ${items
            .map(
              (it, idx) => `
              <button type="button" class="cc-toc-item ${it.level >= 2 ? "is-sub" : ""} ${idx === 0 ? "active" : ""}" data-toc-target="${esc(it.id)}">
                <span class="cc-toc-label">${esc(it.label)}</span>
                ${it.meta ? `<span class="cc-toc-meta">${esc(it.meta)}</span>` : ""}
              </button>`
            )
            .join("")}
        </div>
      </details>
      ${renderTocRailHtml({ title, items, compact: Boolean(opts.compact), className: opts.className || "" })}
    `;

    const allBtns = Array.from(mountEl.querySelectorAll("[data-toc-target]"));
    const mobileDetails = mountEl.querySelector(".cc-toc-mobile-bar");

    const setActive = (targetId) => {
      allBtns.forEach((b) => {
        const act = b.dataset.tocTarget === targetId;
        b.classList.toggle("active", act);
        b.setAttribute("aria-current", act ? "true" : "false");
      });
    };

    allBtns.forEach((btn) => {
      btn.addEventListener("click", () => {
        const targetId = btn.dataset.tocTarget;
        const targetEl = document.getElementById(targetId);
        if (targetEl) {
          const top = targetEl.getBoundingClientRect().top + window.scrollY - offsetTop;
          window.scrollTo({ top: Math.max(0, top), behavior: "smooth" });
          setActive(targetId);
          if (mobileDetails && mobileDetails.open) mobileDetails.open = false;
        }
      });
    });

    const onScroll = () => {
      if (!document.body.contains(mountEl)) {
        destroyToc(key);
        return;
      }
      if (typeof opts.isActiveView === "function" && !opts.isActiveView()) {
        destroyToc(key);
        return;
      }
      let current = items[0] ? items[0].id : "";
      for (const it of items) {
        const el = document.getElementById(it.id);
        if (!el) continue;
        const rect = el.getBoundingClientRect();
        if (rect.top <= offsetTop + 52) current = it.id;
      }
      if (current) setActive(current);
    };

    window.addEventListener("scroll", onScroll, { passive: true });
    _activeTocCleanups.set(key, () => {
      window.removeEventListener("scroll", onScroll);
    });

    return {
      setActive,
      destroy: () => destroyToc(key),
    };
  }

  return {
    renderSelectOptionsHtml,
    renderSelect,
    mountSelect,
    mountDatePicker,
    mountTimePicker,
    mountTimeRangePicker,
    renderChipMultiSelect,
    bindChipMultiSelect,
    renderButtonGroup,
    bindButtonGroup,
    renderSwitch,
    renderSegmented,
    bindSegmented,
    renderTocRailHtml,
    collectHeadingsFromContainer,
    mountTocRail,
    destroyToc,
  };
})();
