/* ============================================================================
   Clotho — Notion-style Smooth Date Picker & Time Picker Components
   Zero dependencies, smart viewport anchoring (Mac) & bottom sheet (iPhone)
   ============================================================================ */

window.NotionPickers = (() => {
  const WEEKDAYS = ["一", "二", "三", "四", "五", "六", "日"];
  const WEEKDAY_CN = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
  const registry = new Map();
  let activePopover = null;
  let activeCleanup = null;

  function pad2(n) {
    return String(Math.max(0, Math.floor(Number(n) || 0))).padStart(2, "0");
  }

  function parseYMD(str) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(str || "").trim());
    if (!m) {
      const now = new Date();
      return { y: now.getFullYear(), m: now.getMonth() + 1, d: now.getDate() };
    }
    return { y: Number(m[1]), m: Number(m[2]), d: Number(m[3]) };
  }

  function formatYMD(y, m, d) {
    return `${y}-${pad2(m)}-${pad2(d)}`;
  }

  function dateOffsetYMD(offsetDays) {
    const d = new Date();
    d.setDate(d.getDate() + offsetDays);
    return formatYMD(d.getFullYear(), d.getMonth() + 1, d.getDate());
  }

  function nextMondayYMD() {
    const d = new Date();
    const day = d.getDay(); // 0 Sun .. 6 Sat
    const add = day === 0 ? 1 : 8 - day;
    d.setDate(d.getDate() + add);
    return formatYMD(d.getFullYear(), d.getMonth() + 1, d.getDate());
  }

  function getLangCode() {
    return (window.ClothoI18n && window.ClothoI18n.getLang && window.ClothoI18n.getLang()) || "zh-CN";
  }

  function getWeekdaysHeader() {
    const lang = getLangCode();
    if (lang === "en") return ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"];
    if (lang === "ja") return ["月", "火", "水", "木", "金", "土", "日"];
    return WEEKDAYS;
  }

  function getWeekdayNames() {
    const lang = getLangCode();
    if (lang === "en") return ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
    if (lang === "ja") return ["日", "月", "火", "水", "木", "金", "土"];
    if (lang === "zh-TW") return ["週日", "週一", "週二", "週三", "週四", "週五", "週六"];
    return WEEKDAY_CN;
  }

  function friendlyDateLabel(ymd) {
    const lang = getLangCode();
    if (!ymd) {
      if (lang === "en") return "Pick date";
      if (lang === "ja") return "日付を選択";
      if (lang === "zh-TW") return "選擇日期";
      return "选择日期";
    }
    const today = dateOffsetYMD(0);
    const tomorrow = dateOffsetYMD(1);
    const yesterday = dateOffsetYMD(-1);
    const { y, m, d } = parseYMD(ymd);
    const dt = new Date(y, m - 1, d);
    const wd = getWeekdayNames()[dt.getDay()];
    const curYear = new Date().getFullYear();
    if (lang === "en") {
      const mNames = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
      const short = curYear === y ? `${mNames[m - 1]} ${d}` : `${mNames[m - 1]} ${d}, ${y}`;
      if (ymd === today) return `Today · ${short}`;
      if (ymd === tomorrow) return `Tomorrow · ${short}`;
      if (ymd === yesterday) return `Yesterday · ${short}`;
      return `${short} (${wd})`;
    }
    if (lang === "ja") {
      const short = curYear === y ? `${m}月${d}日` : `${y}年${m}月${d}日`;
      if (ymd === today) return `今日 · ${m}月${d}日`;
      if (ymd === tomorrow) return `明日 · ${m}月${d}日`;
      if (ymd === yesterday) return `昨日 · ${m}月${d}日`;
      return `${short} (${wd})`;
    }
    const short = curYear === y ? `${m}月${d}日` : `${y}年${m}月${d}日`;
    if (ymd === today) return `今天 · ${m}月${d}日`;
    if (ymd === tomorrow) return `明天 · ${m}月${d}日`;
    if (ymd === yesterday) return `昨天 · ${m}月${d}日`;
    return `${short} ${wd}`;
  }

  function parseHM(str) {
    const m = /^(\d{1,2}):(\d{1,2})$/.exec(String(str || "").trim());
    if (!m) return { h: 9, m: 0 };
    return {
      h: Math.max(0, Math.min(23, Number(m[1]))),
      m: Math.max(0, Math.min(59, Number(m[2]))),
    };
  }

  function formatHM(h, m) {
    return `${pad2(h)}:${pad2(m)}`;
  }

  function addMinutesHM(hm, delta) {
    const { h, m } = parseHM(hm);
    let total = h * 60 + m + delta;
    total = ((total % 1440) + 1440) % 1440;
    return formatHM(Math.floor(total / 60), total % 60);
  }

  function diffMinutesHM(startHM, endHM) {
    const s = parseHM(startHM);
    const e = parseHM(endHM);
    return e.h * 60 + e.m - (s.h * 60 + s.m);
  }

  function nowRoundedHM(step = 5) {
    const d = new Date();
    const mins = Math.ceil(d.getMinutes() / step) * step;
    let h = d.getHours();
    let m = mins;
    if (m >= 60) {
      h = (h + 1) % 24;
      m = 0;
    }
    return formatHM(h, m);
  }

  function closePopover() {
    if (activeCleanup) {
      activeCleanup();
      activeCleanup = null;
    }
    if (activePopover) {
      activePopover.remove();
      activePopover = null;
    }
  }

  function positionPopover(pop, anchorEl) {
    const isMobile = window.innerWidth <= 640;
    if (isMobile) {
      pop.classList.add("np-sheet");
      return;
    }
    const rect = anchorEl.getBoundingClientRect();
    const popRect = pop.getBoundingClientRect();
    const margin = 8;

    let top = rect.bottom + 6;
    if (top + popRect.height > window.innerHeight - margin) {
      const above = rect.top - popRect.height - 6;
      top = above >= margin ? above : Math.max(margin, window.innerHeight - popRect.height - margin);
    }

    let left = rect.left;
    if (left + popRect.width > window.innerWidth - margin) {
      left = Math.max(margin, rect.right - popRect.width);
    }
    if (left < margin) left = margin;

    pop.style.top = `${Math.round(top)}px`;
    pop.style.left = `${Math.round(left)}px`;
  }

  function openAnchoredPopover(anchorEl, contentEl) {
    closePopover();

    const inModal = Boolean(
      anchorEl &&
        typeof anchorEl.closest === "function" &&
        anchorEl.closest(".modal-overlay, .confirm-overlay, .agent-drawer-overlay")
    );
    const backdrop = document.createElement("div");
    backdrop.className = inModal ? "np-backdrop is-in-modal" : "np-backdrop";

    const pop = document.createElement("div");
    pop.className = "np-popover";
    pop.appendChild(contentEl);
    backdrop.appendChild(pop);
    document.body.appendChild(backdrop);

    positionPopover(pop, anchorEl);

    const onBackdropDown = (e) => {
      if (e.target === backdrop) closePopover();
    };
    const onKeyDown = (e) => {
      if (e.key === "Escape") closePopover();
    };
    const onResize = () => {
      if (window.innerWidth > 640 && activePopover) {
        pop.classList.remove("np-sheet");
        positionPopover(pop, anchorEl);
      }
    };

    backdrop.addEventListener("mousedown", onBackdropDown);
    document.addEventListener("keydown", onKeyDown);
    window.addEventListener("resize", onResize);

    activePopover = backdrop;
    activeCleanup = () => {
      backdrop.removeEventListener("mousedown", onBackdropDown);
      document.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("resize", onResize);
    };

    return pop;
  }

  // =========================================================================
  // TIME PICKER
  // =========================================================================
  function mountTimePicker(containerOrId, options = {}) {
    const container =
      typeof containerOrId === "string" ? document.getElementById(containerOrId) : containerOrId;
    if (!container) return null;

    const id = options.id || container.dataset.pickerId || `tp_${Math.random().toString(36).slice(2, 8)}`;
    const compact = Boolean(options.compact);
    const quickTimes = options.quickTimes || ["09:00", "10:30", "14:00", "20:00", "21:30"];
    const step = options.minuteStep || 5;
    let value = options.value || "09:00";

    container.innerHTML = `
      <div class="np-trigger-wrap">
        <input type="hidden" id="${id}" value="${value}" />
        <button type="button" class="np-trigger ${compact ? "np-compact" : ""}" aria-label="${options.label || "选择时间"}">
          <svg class="np-icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5">
            <circle cx="8" cy="8" r="6"/>
            <path d="M8 4.6V8l2.4 1.4" stroke-linecap="round" stroke-linejoin="round"/>
          </svg>
          <span class="np-val np-mono">${value}</span>
          <svg class="np-chev" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.5">
            <path d="M3 4.5L6 7.5L9 4.5" stroke-linecap="round" stroke-linejoin="round"/>
          </svg>
        </button>
      </div>
    `;

    const hiddenInput = container.querySelector(`#${id}`);
    const triggerBtn = container.querySelector(".np-trigger");
    const valSpan = container.querySelector(".np-val");

    const setValue = (newVal, silent = false) => {
      const { h, m } = parseHM(newVal);
      value = formatHM(h, m);
      hiddenInput.value = value;
      valSpan.textContent = value;
      if (!silent) {
        hiddenInput.dispatchEvent(new Event("change", { bubbles: true }));
        if (typeof options.onChange === "function") options.onChange(value);
      }
    };

    const open = () => {
      let cur = parseHM(value);
      const wrap = document.createElement("div");
      wrap.className = "np-time-panel";

      const hoursHtml = Array.from({ length: 24 }, (_, h) => {
        const hh = pad2(h);
        return `<button type="button" class="np-col-item ${h === cur.h ? "selected" : ""}" data-h="${h}">${hh}</button>`;
      }).join("");

      const minutesList = [];
      for (let m = 0; m < 60; m += step) minutesList.push(m);
      if (!minutesList.includes(cur.m)) {
        minutesList.push(cur.m);
        minutesList.sort((a, b) => a - b);
      }
      const minsHtml = minutesList
        .map((m) => `<button type="button" class="np-col-item ${m === cur.m ? "selected" : ""}" data-m="${m}">${pad2(m)}</button>`)
        .join("");

      wrap.innerHTML = `
        <div class="np-panel-top">
          <div class="np-inline-edit">
            <input type="text" class="np-direct-input np-mono" value="${value}" maxlength="5" placeholder="HH:MM" />
            <div class="np-nudge-group">
              <button type="button" class="np-mini-btn" data-nudge="-15">-15m</button>
              <button type="button" class="np-mini-btn" data-nudge="15">+15m</button>
              <button type="button" class="np-mini-btn" data-now="1">此刻</button>
            </div>
          </div>
          <div class="np-quick-row">
            ${quickTimes.map((qt) => `<button type="button" class="np-quick-chip ${qt === value ? "active" : ""}" data-qt="${qt}">${qt}</button>`).join("")}
          </div>
        </div>
        <div class="np-time-cols">
          <div class="np-col-wrap">
            <div class="np-col-head">时</div>
            <div class="np-col-scroll" id="np-hours-col">${hoursHtml}</div>
          </div>
          <div class="np-col-divider"></div>
          <div class="np-col-wrap">
            <div class="np-col-head">分</div>
            <div class="np-col-scroll" id="np-mins-col">${minsHtml}</div>
          </div>
        </div>
        <div class="np-panel-footer">
          <span class="np-footer-hint">支持滚轮滑动或直接输入</span>
          <button type="button" class="btn btn-primary btn-sm np-done-btn">完成</button>
        </div>
      `;

      openAnchoredPopover(triggerBtn, wrap);

      const directInput = wrap.querySelector(".np-direct-input");
      const hoursCol = wrap.querySelector("#np-hours-col");
      const minsCol = wrap.querySelector("#np-mins-col");

      const syncSelectionUI = (scrollIntoView = false) => {
        directInput.value = formatHM(cur.h, cur.m);
        hoursCol.querySelectorAll(".np-col-item").forEach((b) => {
          const active = Number(b.dataset.h) === cur.h;
          b.classList.toggle("selected", active);
          if (active && scrollIntoView) b.scrollIntoView({ block: "center", behavior: "instant" });
        });
        minsCol.querySelectorAll(".np-col-item").forEach((b) => {
          const active = Number(b.dataset.m) === cur.m;
          b.classList.toggle("selected", active);
          if (active && scrollIntoView) b.scrollIntoView({ block: "center", behavior: "instant" });
        });
        wrap.querySelectorAll(".np-quick-chip").forEach((c) => {
          c.classList.toggle("active", c.dataset.qt === formatHM(cur.h, cur.m));
        });
      };

      requestAnimationFrame(() => syncSelectionUI(true));

      hoursCol.addEventListener("click", (e) => {
        const btn = e.target.closest("[data-h]");
        if (!btn) return;
        cur.h = Number(btn.dataset.h);
        setValue(formatHM(cur.h, cur.m));
        syncSelectionUI(false);
      });

      minsCol.addEventListener("click", (e) => {
        const btn = e.target.closest("[data-m]");
        if (!btn) return;
        cur.m = Number(btn.dataset.m);
        setValue(formatHM(cur.h, cur.m));
        syncSelectionUI(false);
      });

      wrap.querySelectorAll("[data-qt]").forEach((btn) => {
        btn.onclick = () => {
          cur = parseHM(btn.dataset.qt);
          setValue(btn.dataset.qt);
          closePopover();
        };
      });

      wrap.querySelectorAll("[data-nudge]").forEach((btn) => {
        btn.onclick = () => {
          const next = addMinutesHM(formatHM(cur.h, cur.m), Number(btn.dataset.nudge));
          cur = parseHM(next);
          setValue(next);
          syncSelectionUI(true);
        };
      });

      wrap.querySelector("[data-now]").onclick = () => {
        const nowStr = nowRoundedHM(5);
        cur = parseHM(nowStr);
        setValue(nowStr);
        syncSelectionUI(true);
      };

      directInput.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          const raw = directInput.value.replace(/[^\d:]/g, "");
          let candidate = raw;
          if (/^\d{4}$/.test(raw)) candidate = `${raw.slice(0, 2)}:${raw.slice(2)}`;
          else if (/^\d{1,2}$/.test(raw)) candidate = `${pad2(raw)}:00`;
          if (/^\d{1,2}:\d{1,2}$/.test(candidate)) {
            cur = parseHM(candidate);
            setValue(formatHM(cur.h, cur.m));
          }
          closePopover();
        }
      });

      directInput.addEventListener("blur", () => {
        const raw = directInput.value.replace(/[^\d:]/g, "");
        let candidate = raw;
        if (/^\d{4}$/.test(raw)) candidate = `${raw.slice(0, 2)}:${raw.slice(2)}`;
        if (/^\d{1,2}:\d{1,2}$/.test(candidate)) {
          cur = parseHM(candidate);
          setValue(formatHM(cur.h, cur.m));
          syncSelectionUI(true);
        }
      });

      wrap.querySelector(".np-done-btn").onclick = closePopover;
    };

    triggerBtn.addEventListener("click", open);

    const api = {
      id,
      getValue: () => value,
      setValue,
      open,
    };
    registry.set(id, api);
    return api;
  }

  // =========================================================================
  // DATE PICKER
  // =========================================================================
  function mountDatePicker(containerOrId, options = {}) {
    const container =
      typeof containerOrId === "string" ? document.getElementById(containerOrId) : containerOrId;
    if (!container) return null;

    const id = options.id || container.dataset.pickerId || `dp_${Math.random().toString(36).slice(2, 8)}`;
    const compact = Boolean(options.compact);
    let value = options.value || dateOffsetYMD(0);

    container.innerHTML = `
      <div class="np-trigger-wrap">
        <input type="hidden" id="${id}" value="${value}" />
        <button type="button" class="np-trigger ${compact ? "np-compact" : ""}" aria-label="${options.label || "选择日期"}">
          <svg class="np-icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5">
            <rect x="2.2" y="3" width="11.6" height="10.8" rx="2"/>
            <path d="M2.2 6.4h11.6M5.2 1.8v2.2M10.8 1.8v2.2"/>
          </svg>
          <span class="np-val">${friendlyDateLabel(value)}</span>
          <svg class="np-chev" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.5">
            <path d="M3 4.5L6 7.5L9 4.5" stroke-linecap="round" stroke-linejoin="round"/>
          </svg>
        </button>
      </div>
    `;

    const hiddenInput = container.querySelector(`#${id}`);
    const triggerBtn = container.querySelector(".np-trigger");
    const valSpan = container.querySelector(".np-val");

    const setValue = (newVal, silent = false) => {
      const { y, m, d } = parseYMD(newVal);
      value = formatYMD(y, m, d);
      hiddenInput.value = value;
      valSpan.textContent = friendlyDateLabel(value);
      if (!silent) {
        hiddenInput.dispatchEvent(new Event("change", { bubbles: true }));
        if (typeof options.onChange === "function") options.onChange(value);
      }
    };

    const open = () => {
      const parsed = parseYMD(value);
      let viewY = parsed.y;
      let viewM = parsed.m; // 1..12

      const wrap = document.createElement("div");
      wrap.className = "np-date-panel";

      const renderCalendar = () => {
        const today = dateOffsetYMD(0);
        const firstDay = new Date(viewY, viewM - 1, 1);
        const startOffset = (firstDay.getDay() + 6) % 7; // Monday = 0
        const daysInMonth = new Date(viewY, viewM, 0).getDate();
        const prevMonthDays = new Date(viewY, viewM - 1, 0).getDate();

        const cells = [];
        for (let i = startOffset - 1; i >= 0; i--) {
          const d = prevMonthDays - i;
          const pm = viewM === 1 ? 12 : viewM - 1;
          const py = viewM === 1 ? viewY - 1 : viewY;
          cells.push({ ymd: formatYMD(py, pm, d), day: d, outside: true });
        }
        for (let d = 1; d <= daysInMonth; d++) {
          cells.push({ ymd: formatYMD(viewY, viewM, d), day: d, outside: false });
        }
        let nextDay = 1;
        while (cells.length < 42) {
          const nm = viewM === 12 ? 1 : viewM + 1;
          const ny = viewM === 12 ? viewY + 1 : viewY;
          cells.push({ ymd: formatYMD(ny, nm, nextDay), day: nextDay, outside: true });
          nextDay++;
        }

        const lang = getLangCode();
        const qLabels =
          lang === "en"
            ? { today: "Today", tmr: "Tomorrow", day2: "+2 Days", nextMon: "Next Mon", prev: "Prev month", next: "Next month", ym: `${viewY}-${pad2(viewM)}` }
            : lang === "ja"
            ? { today: "今日", tmr: "明日", day2: "明後日", nextMon: "来週月曜", prev: "前月", next: "翌月", ym: `${viewY}年 ${viewM}月` }
            : lang === "zh-TW"
            ? { today: "今天", tmr: "明天", day2: "後天", nextMon: "下週一", prev: "上個月", next: "下個月", ym: `${viewY}年 ${viewM}月` }
            : { today: "今天", tmr: "明天", day2: "后天", nextMon: "下周一", prev: "上个月", next: "下个月", ym: `${viewY}年 ${viewM}月` };

        wrap.innerHTML = `
          <div class="np-quick-row" style="margin-bottom:10px">
            <button type="button" class="np-quick-chip ${value === today ? "active" : ""}" data-qd="${today}">${qLabels.today}</button>
            <button type="button" class="np-quick-chip ${value === dateOffsetYMD(1) ? "active" : ""}" data-qd="${dateOffsetYMD(1)}">${qLabels.tmr}</button>
            <button type="button" class="np-quick-chip ${value === dateOffsetYMD(2) ? "active" : ""}" data-qd="${dateOffsetYMD(2)}">${qLabels.day2}</button>
            <button type="button" class="np-quick-chip ${value === nextMondayYMD() ? "active" : ""}" data-qd="${nextMondayYMD()}">${qLabels.nextMon}</button>
          </div>
          <div class="np-cal-head">
            <button type="button" class="ghost-icon-btn np-cal-prev" title="${qLabels.prev}">‹</button>
            <strong class="np-cal-month">${qLabels.ym}</strong>
            <button type="button" class="ghost-icon-btn np-cal-next" title="${qLabels.next}">›</button>
          </div>
          <div class="np-cal-weekdays">
            ${getWeekdaysHeader().map((w) => `<span>${w}</span>`).join("")}
          </div>
          <div class="np-cal-grid">
            ${cells
              .map((c) => {
                const classes = ["np-cal-day"];
                if (c.outside) classes.push("outside");
                if (c.ymd === today) classes.push("is-today");
                if (c.ymd === value) classes.push("selected");
                return `<button type="button" class="${classes.join(" ")}" data-ymd="${c.ymd}">${c.day}</button>`;
              })
              .join("")}
          </div>
        `;

        wrap.querySelector(".np-cal-prev").onclick = () => {
          viewM -= 1;
          if (viewM < 1) { viewM = 12; viewY -= 1; }
          renderCalendar();
        };
        wrap.querySelector(".np-cal-next").onclick = () => {
          viewM += 1;
          if (viewM > 12) { viewM = 1; viewY += 1; }
          renderCalendar();
        };
        wrap.querySelectorAll("[data-qd]").forEach((btn) => {
          btn.onclick = () => {
            setValue(btn.dataset.qd);
            closePopover();
          };
        });
        wrap.querySelectorAll("[data-ymd]").forEach((btn) => {
          btn.onclick = () => {
            setValue(btn.dataset.ymd);
            closePopover();
          };
        });
      };

      renderCalendar();
      openAnchoredPopover(triggerBtn, wrap);
    };

    triggerBtn.addEventListener("click", open);

    const api = {
      id,
      getValue: () => value,
      setValue,
      open,
    };
    registry.set(id, api);
    return api;
  }

  return {
    mountTimePicker,
    mountDatePicker,
    setValue: (id, val, silent = false) => {
      const p = registry.get(id);
      if (p) p.setValue(val, silent);
    },
    getValue: (id) => {
      const p = registry.get(id);
      return p ? p.getValue() : (document.getElementById(id)?.value || "");
    },
    addMinutesHM,
    diffMinutesHM,
    parseHM,
    formatHM,
    closePopover,
  };
})();
