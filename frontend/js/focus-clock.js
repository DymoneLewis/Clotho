/* Clotho — 专注时钟 (Theme-Adaptive Particles + Liquid Glass Digit Morph + Momentum Layout + Bottom-Right Floating Orb) */
window.ClothoFocusClock = function initClothoFocusClock(ctx) {
  const { request, escapeHtml } = window.ClothoAPI;
  const { CLOSE_ICON_BTN, openModal, closeModal, toast } = window.ClothoUI;
  const { state, onFocusFinished } = ctx;

  const MODES = [
    { id: "pomodoro", label: "番茄钟", desc: "经典 25m 节律专注" },
    { id: "countdown", label: "倒计时", desc: "按任务时长倒数" },
    { id: "countup", label: "正计时", desc: "自由沉浸不设限" },
  ];

  let _orbMounted = false;
  let _activeSession = null; // server focus_session row
  let _silkProfile = null;
  let _minimized = false;
  let _rafId = null;
  let _tickInterval = null;
  let _elapsedSec = 0;
  let _isPaused = false;
  let _dissolving = false;
  let _dissolveStart = 0;
  let _enterStart = 0;
  let _lastRenderedTimeStr = "";
  let _lastCanvasBgMode = "";
  let _mouse = { x: -9999, y: -9999, active: false };
  let _origTitle = document.title;
  let _onChatCompleteHook = null;

  // Theme particle pools
  let _enterParticles = []; // Page-shrinks-into-particles burst on enter
  let _snowFlakes = [];     // Snow theme: crystals drifting onto clock digits & attaching
  let _orbitStars = [];     // Stars theme: stars orbiting around clock
  let _clockAnchors = [];   // Sampled surface points on rendered clock digits
  let _clockRect = null;    // Cached bounding rect of #focus-lg-clock
  let _dissolvePts = [];    // Unified particles used for Silk Thread completion finale

  function _getThemeBgMode() {
    const attr = document.documentElement.getAttribute("data-bg-effect");
    if (attr === "snow" || attr === "stars" || attr === "off") return attr;
    if (state && (state.bgEffect === "snow" || state.bgEffect === "stars" || state.bgEffect === "off")) {
      return state.bgEffect;
    }
    return "stars";
  }

  function _isDarkTheme() {
    return document.documentElement.getAttribute("data-theme") === "dark";
  }

  function _formatMMSS(totalSec) {
    const s = Math.max(0, Math.floor(totalSec));
    const hrs = Math.floor(s / 3600);
    const mins = Math.floor((s % 3600) / 60);
    const secs = s % 60;
    const pad = (n) => String(n).padStart(2, "0");
    return hrs > 0 ? `${hrs}:${pad(mins)}:${pad(secs)}` : `${pad(mins)}:${pad(secs)}`;
  }

  function _getDisplaySeconds() {
    if (!_activeSession) return 0;
    if (_activeSession.mode === "countup") return _elapsedSec;
    const targetSec = Math.max(60, Number(_activeSession.planned_minutes || 25) * 60);
    return Math.max(0, targetSec - _elapsedSec);
  }

  function _getProgressRatio() {
    if (!_activeSession) return 0;
    if (_activeSession.mode === "countup") {
      return Math.min(1, (_elapsedSec % 1800) / 1800);
    }
    const targetSec = Math.max(60, Number(_activeSession.planned_minutes || 25) * 60);
    return Math.min(1, _elapsedSec / targetSec);
  }

  // Particle count scales steadily upward as focus time increases (noticeable within seconds, lush by 25m)
  function _getTargetParticleCount() {
    return Math.min(200, Math.round(18 + Math.sqrt(Math.max(0, _elapsedSec)) * 2.5 + _elapsedSec * 0.065));
  }

  function _playSilkChime() {
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      const ac = new AudioCtx();
      const now = ac.currentTime;
      const notes = [523.25, 659.25, 783.99, 1046.5];
      notes.forEach((freq, idx) => {
        const osc = ac.createOscillator();
        const gain = ac.createGain();
        osc.type = "sine";
        osc.frequency.setValueAtTime(freq, now + idx * 0.11);
        gain.gain.setValueAtTime(0.0001, now + idx * 0.11);
        gain.gain.exponentialRampToValueAtTime(0.085, now + idx * 0.11 + 0.04);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + idx * 0.11 + 0.85);
        osc.connect(gain);
        gain.connect(ac.destination);
        osc.start(now + idx * 0.11);
        osc.stop(now + idx * 0.11 + 0.9);
      });
      setTimeout(() => {
        try { ac.close(); } catch {}
      }, 1800);
    } catch {}
  }

  function _getPalette(bgMode) {
    const isDark = _isDarkTheme();
    const tier = (_silkProfile && _silkProfile.tier) || 1;
    if (bgMode === "snow") {
      return {
        flakeFill: isDark ? "#eef7ff" : "#5e92c2",
        flakeStroke: isDark ? "rgba(224, 242, 254, 0.95)" : "rgba(59, 114, 173, 0.92)",
        flakeGlow: isDark ? "rgba(186, 230, 253, 0.72)" : "rgba(125, 179, 232, 0.45)",
        silkCore: isDark ? "#ffffff" : "#1d4ed8",
        silkGlow: isDark ? "rgba(147, 197, 253, 0.92)" : "rgba(59, 130, 246, 0.72)",
      };
    }
    return {
      starColors: isDark
        ? ["#fff9e6", "#f8dfa0", "#e2e8f0", "#fde68a", "#ffffff"]
        : ["#27272a", "#9a6714", "#52525b", "#b47b1c", "#3f3f46"],
      starGlow: isDark
        ? (tier >= 3 ? "rgba(250, 204, 107, 0.75)" : "rgba(248, 250, 252, 0.55)")
        : "rgba(180, 123, 28, 0.35)",
      silkCore: isDark ? "#fff8dc" : "#18181b",
      silkGlow: isDark ? "rgba(250, 204, 107, 0.95)" : "rgba(217, 119, 6, 0.72)",
    };
  }

  // ---------- Unified Fixed Bottom-Right Floating Orb ----------
  function _pickDefaultFocusTask() {
    const tasks = Array.isArray(state && state.tasks) ? state.tasks : [];
    const active =
      tasks.find((t) => t.status === "in_progress") ||
      tasks.find((t) => t.status === "pending" || t.status === "not_started" || t.status === "todo") ||
      null;
    if (!active) return { taskId: null, taskTitle: "", durationMinutes: 25 };
    const cleanTitle = String(active.title || "").replace(/^\[[^\]]+?[:：]\s*/, "").replace(/\]$/, "").trim() || active.title || "";
    return {
      taskId: active.id || null,
      taskTitle: cleanTitle,
      durationMinutes: Number(active.duration_minutes || 25) || 25,
    };
  }

  function _renderFloatingOrb() {
    let wrap = document.getElementById("clotho-focus-orb-wrap");
    if (!_orbMounted) {
      if (wrap) wrap.remove();
      return;
    }

    if (!wrap) {
      wrap = document.createElement("div");
      wrap.id = "clotho-focus-orb-wrap";
      wrap.className = "focus-orb-wrap";
      wrap.innerHTML = `
        <span class="focus-orb-tooltip" id="clotho-focus-orb-tooltip" role="tooltip">专注时钟</span>
        <button type="button" id="clotho-focus-orb" class="focus-floating-orb" aria-label="打开专注时钟" title="专注时钟">
          <svg class="focus-orb-ring" viewBox="0 0 56 56" aria-hidden="true">
            <circle class="focus-orb-ring-bg" cx="28" cy="28" r="24" />
            <circle class="focus-orb-ring-fg" id="clotho-focus-orb-ring-fg" cx="28" cy="28" r="24" />
          </svg>
          <span class="focus-orb-inner" id="clotho-focus-orb-inner"></span>
        </button>
      `;
      document.body.appendChild(wrap);

      const btn = wrap.querySelector("#clotho-focus-orb");
      btn.onclick = () => {
        if (_activeSession) {
          _minimized = false;
          _renderFloatingOrb();
          _mountZenOverlay({ animatePageDissolve: true });
        } else {
          const def = _pickDefaultFocusTask();
          openFocusLauncher(def);
        }
      };
    }

    const btn = wrap.querySelector("#clotho-focus-orb");
    const inner = wrap.querySelector("#clotho-focus-orb-inner");
    const tip = wrap.querySelector("#clotho-focus-orb-tooltip");
    const ringFg = wrap.querySelector("#clotho-focus-orb-ring-fg");

    const isRunningMinimized = Boolean(_activeSession && _minimized);
    wrap.classList.toggle("is-running", isRunningMinimized);
    wrap.classList.toggle("is-paused", isRunningMinimized && _isPaused);
    wrap.classList.toggle("is-hidden-zen", Boolean(_activeSession && !_minimized));

    if (isRunningMinimized) {
      const timeStr = _formatMMSS(_getDisplaySeconds());
      const pct = _getProgressRatio();
      const circ = 2 * Math.PI * 24; // ~150.796
      if (ringFg) {
        ringFg.style.strokeDasharray = `${circ}`;
        ringFg.style.strokeDashoffset = `${circ * (1 - pct)}`;
      }
      const taskLabel = (_activeSession.task_title || "专注中").slice(0, 14);
      if (tip) tip.textContent = `${taskLabel} · 点击展开专注时钟`;
      if (btn) {
        btn.title = `${taskLabel} (${timeStr}) · 点击展开专注时钟`;
        btn.setAttribute("aria-label", `展开专注时钟，剩余 ${timeStr}`);
      }
      if (inner) {
        inner.innerHTML = `
          <span class="focus-orb-live-dot ${_isPaused ? "is-paused" : ""}" aria-hidden="true"></span>
          <span class="focus-orb-live-time">${escapeHtml(timeStr)}</span>
        `;
      }
    } else {
      if (ringFg) {
        ringFg.style.strokeDasharray = "151";
        ringFg.style.strokeDashoffset = "151";
      }
      if (tip) tip.textContent = "专注时钟";
      if (btn) {
        btn.title = "专注时钟";
        btn.setAttribute("aria-label", "打开专注时钟");
      }
      if (inner) {
        inner.innerHTML = `
          <svg class="focus-orb-clock-icon" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <circle cx="12" cy="12" r="8.5" />
            <path d="M12 7.5v4.8l3.2 1.9" />
            <path d="M9.5 2.5h5" />
          </svg>
        `;
      }
    }
  }

  function mountFocusOrb() {
    _orbMounted = true;
    _renderFloatingOrb();
  }

  function unmountFocusOrb() {
    _orbMounted = false;
    _stopLoops();
    _unmountOverlayDom();
    const wrap = document.getElementById("clotho-focus-orb-wrap");
    if (wrap) wrap.remove();
  }

  function _updateDocumentTitle() {
    if (_activeSession && !_dissolving) {
      document.title = `[${_formatMMSS(_getDisplaySeconds())}] ${_activeSession.task_title || "专注中"} · Clotho`;
    } else {
      document.title = _origTitle || "Clotho — 把想法，织进每一天的日程";
    }
  }

  function _stopLoops() {
    if (_rafId) {
      cancelAnimationFrame(_rafId);
      _rafId = null;
    }
    if (_tickInterval) {
      clearInterval(_tickInterval);
      _tickInterval = null;
    }
  }

  function _unmountOverlayDom() {
    const ov = document.getElementById("clotho-focus-overlay");
    if (ov) ov.remove();
    document.body.classList.remove("focus-zen-open");
    _renderFloatingOrb();
  }

  // ---------- Liquid Glass Digit Morph Renderer ----------
  function _renderLiquidGlassClock(clockEl, timeStr, animate) {
    if (!clockEl) return;
    const chars = Array.from(timeStr);
    const existingSlots = Array.from(clockEl.children);

    if (existingSlots.length !== chars.length) {
      clockEl.innerHTML = chars
        .map((ch, idx) => {
          const isColon = ch === ":";
          return `
            <span class="focus-lg-slot ${isColon ? "is-colon" : "is-digit"}" data-slot-idx="${idx}" data-char="${escapeHtml(ch)}">
              <span class="focus-lg-sheen" aria-hidden="true"></span>
              <span class="focus-lg-glyph-wrap">
                <span class="focus-lg-char is-current" data-ch="${escapeHtml(ch)}">${escapeHtml(ch)}</span>
              </span>
            </span>
          `;
        })
        .join("");
      return;
    }

    chars.forEach((ch, idx) => {
      const slot = existingSlots[idx];
      if (!slot) return;
      const prevChar = slot.getAttribute("data-char");
      if (prevChar === ch) return;
      slot.setAttribute("data-char", ch);

      const glyphWrap = slot.querySelector(".focus-lg-glyph-wrap") || slot;

      if (!animate) {
        const cur = glyphWrap.querySelector(".focus-lg-char.is-current");
        if (cur) {
          cur.textContent = ch;
          cur.setAttribute("data-ch", ch);
        }
        return;
      }

      // Clean any stale leaving nodes
      glyphWrap.querySelectorAll(".focus-lg-char.is-leaving").forEach((el) => el.remove());

      const oldEl = glyphWrap.querySelector(".focus-lg-char.is-current");
      if (oldEl) {
        oldEl.classList.remove("is-current", "is-entering");
        oldEl.classList.add("is-leaving");
        setTimeout(() => {
          if (oldEl.parentNode === glyphWrap) oldEl.remove();
        }, 460);
      }

      const newEl = document.createElement("span");
      newEl.className = "focus-lg-char is-current is-entering";
      newEl.setAttribute("data-ch", ch);
      newEl.textContent = ch;
      glyphWrap.appendChild(newEl);

      // Re-trigger Liquid Glass caustic sheen ripple on this digit slot
      slot.classList.remove("is-morphing");
      void slot.offsetWidth;
      slot.classList.add("is-morphing");
    });
  }

  // ---------- Sample Exact Glyph Surface Points of #focus-lg-clock (for Snow Attachment) ----------
  function _sampleClockGlyphAnchors(timeStr, clockEl) {
    if (!clockEl) return [];
    const rect = clockEl.getBoundingClientRect();
    if (!rect || rect.width < 20 || rect.height < 20) return [];
    _clockRect = rect;

    const cs = window.getComputedStyle(clockEl);
    const fontSize = parseFloat(cs.fontSize) || 108;
    const fontWeight = cs.fontWeight || "600";
    const fontFamily = cs.fontFamily || '-apple-system, BlinkMacSystemFont, "SF Pro Display", sans-serif';

    const w = Math.max(40, Math.ceil(rect.width));
    const h = Math.max(40, Math.ceil(rect.height));
    const off = document.createElement("canvas");
    off.width = w;
    off.height = h;
    const octx = off.getContext("2d");
    octx.clearRect(0, 0, w, h);
    octx.fillStyle = "#ffffff";
    octx.font = `${fontWeight} ${fontSize}px ${fontFamily}`;
    octx.textAlign = "center";
    octx.textBaseline = "middle";

    // Draw each character aligned to its actual DOM slot so snow attaches right onto each digit!
    const slots = Array.from(clockEl.querySelectorAll(".focus-lg-slot"));
    if (slots.length === timeStr.length) {
      slots.forEach((slot, idx) => {
        const sr = slot.getBoundingClientRect();
        const localX = sr.left - rect.left + sr.width / 2;
        const localY = sr.top - rect.top + sr.height / 2;
        octx.fillText(timeStr[idx], localX, localY);
      });
    } else {
      octx.fillText(timeStr, w / 2, h / 2);
    }

    const img = octx.getImageData(0, 0, w, h).data;
    const topEdges = [];
    const innerPts = [];
    const stepX = Math.max(3, Math.floor(w / 140));
    const stepY = Math.max(3, Math.floor(h / 45));
    const slotBounds = slots.map((s) => {
      const sr = s.getBoundingClientRect();
      return { left: sr.left - rect.left, right: sr.right - rect.left };
    });

    const getSlotIdx = (lx) => {
      for (let i = 0; i < slotBounds.length; i += 1) {
        if (lx >= slotBounds[i].left && lx <= slotBounds[i].right) return i;
      }
      return -1;
    };

    for (let x = 2; x < w - 2; x += stepX) {
      for (let y = 2; y < h - 2; y += stepY) {
        const a = img[(y * w + x) * 4 + 3];
        if (a > 120) {
          const aboveA = img[(Math.max(0, y - stepY) * w + x) * 4 + 3];
          const pt = {
            x: rect.left + x,
            y: rect.top + y,
            slotIdx: getSlotIdx(x),
            isTopEdge: aboveA <= 80,
          };
          if (pt.isTopEdge) topEdges.push(pt);
          else innerPts.push(pt);
        }
      }
    }

    // Prioritize top-edge points (70%) + stroke points (30%) so snow visibly perches on top & clings across digits
    const combined = topEdges.slice();
    const stride = Math.max(1, Math.floor(innerPts.length / Math.max(40, topEdges.length)));
    for (let i = 0; i < innerPts.length; i += stride) {
      combined.push(innerPts[i]);
    }
    return combined;
  }

  // ---------- Page-Shrinks-Into-Particles Burst (Captured Before #app-shell Shrinks) ----------
  function _capturePageDissolveParticles(bgMode) {
    if (bgMode === "off") return [];
    const w = window.innerWidth;
    const h = window.innerHeight;
    const cx = w / 2;
    const cy = h / 2 - 12;
    const appShell = document.getElementById("app-shell");
    const rects = [];

    if (appShell && !appShell.classList.contains("hidden")) {
      const selectors = ".sidebar, .topbar, .card, .momentum-hero, .agent-composer-box, .task-item, .dash-card, .agent-now-focus-bar";
      appShell.querySelectorAll(selectors).forEach((el) => {
        const r = el.getBoundingClientRect();
        if (r.width > 24 && r.height > 20 && r.bottom > 0 && r.top < h && r.right > 0 && r.left < w) {
          rects.push(r);
        }
      });
    }

    const total = 128;
    const pts = [];
    for (let i = 0; i < total; i += 1) {
      let sx;
      let sy;
      if (rects.length > 0) {
        const r = rects[i % rects.length];
        sx = r.left + Math.random() * r.width;
        sy = r.top + Math.random() * r.height;
      } else {
        sx = Math.random() * w;
        sy = Math.random() * h;
      }
      const ang = Math.atan2(sy - cy, sx - cx);
      const dist = Math.hypot(sx - cx, sy - cy);
      // Target point around the center clock
      const targetR = bgMode === "snow" ? 20 + Math.random() * 140 : 120 + Math.random() * 110;
      const targetAng = ang + (Math.random() - 0.5) * 0.9;
      pts.push({
        sx,
        sy,
        x: sx,
        y: sy,
        tx: cx + Math.cos(targetAng) * targetR,
        ty: cy + Math.sin(targetAng) * (targetR * 0.62),
        delay: Math.min(180, (dist / Math.max(w, h)) * 220 + Math.random() * 70),
        dur: 560 + Math.random() * 260,
        size: bgMode === "snow" ? 2.4 + Math.random() * 3.4 : 2.2 + Math.random() * 3.2,
        rot: Math.random() * Math.PI * 2,
        rotSpeed: (Math.random() - 0.5) * 0.08,
        colorIdx: i % 5,
      });
    }
    return pts;
  }

  // ---------- Snow Theme Particle Spawner & Renderer ----------
  function _pickSnowAnchor() {
    if (!_clockAnchors.length) {
      const cx = window.innerWidth / 2;
      const cy = window.innerHeight / 2 - 20;
      return { x: cx + (Math.random() - 0.5) * 260, y: cy + (Math.random() - 0.5) * 70, slotIdx: -1, isTopEdge: true };
    }
    // 70% prefer top-edge anchors so snow visibly rests on top of digits
    const preferTop = Math.random() < 0.7;
    if (preferTop) {
      const tops = _clockAnchors.filter((a) => a.isTopEdge);
      if (tops.length) return tops[Math.floor(Math.random() * tops.length)];
    }
    return _clockAnchors[Math.floor(Math.random() * _clockAnchors.length)];
  }

  function _createSnowflake(w, h, startAtTop = true) {
    const anchor = _pickSnowAnchor();
    const spreadX = anchor.x + (Math.random() - 0.5) * 180;
    const startX = Math.max(20, Math.min(w - 20, spreadX));
    const startY = startAtTop ? -12 - Math.random() * 140 : Math.random() * Math.max(80, anchor.y - 20);
    return {
      x: startX,
      y: startY,
      tx: anchor.x + (Math.random() - 0.5) * 3,
      ty: anchor.y + (Math.random() - 0.5) * 2,
      slotIdx: anchor.slotIdx,
      state: "falling", // "falling" | "attached" | "melting"
      vy: 0.72 + Math.random() * 0.92,
      swayAmp: 0.35 + Math.random() * 0.75,
      swaySpeed: 0.0014 + Math.random() * 0.0018,
      phase: Math.random() * Math.PI * 2,
      r: 2.6 + Math.random() * 4.0,
      rot: Math.random() * Math.PI * 2,
      rotSpeed: (Math.random() - 0.5) * 0.025,
      alpha: 0.01,
      targetAlpha: 0.65 + Math.random() * 0.33,
      attachedAt: 0,
      lifespan: 24000 + Math.random() * 26000,
    };
  }

  function _drawSnowflakeCrystal(ctx2d, x, y, r, rot, alpha, pal, isAttached) {
    ctx2d.save();
    ctx2d.translate(x, y);
    ctx2d.rotate(rot);
    ctx2d.globalAlpha = alpha;
    ctx2d.strokeStyle = pal.flakeStroke;
    ctx2d.fillStyle = pal.flakeFill;
    ctx2d.lineWidth = Math.max(0.8, r * 0.2);
    ctx2d.lineCap = "round";

    if (isAttached) {
      ctx2d.shadowColor = pal.flakeGlow;
      ctx2d.shadowBlur = r * 2.2;
    }

    // Crisp 6-branch dendritic snowflake crystal
    for (let b = 0; b < 6; b += 1) {
      ctx2d.save();
      ctx2d.rotate((b * Math.PI) / 3);
      ctx2d.beginPath();
      ctx2d.moveTo(0, 0);
      ctx2d.lineTo(0, -r);
      if (r >= 3.2) {
        const b1 = -r * 0.58;
        const arm = r * 0.34;
        ctx2d.moveTo(0, b1);
        ctx2d.lineTo(-arm * 0.75, b1 - arm * 0.68);
        ctx2d.moveTo(0, b1);
        ctx2d.lineTo(arm * 0.75, b1 - arm * 0.68);
      }
      ctx2d.stroke();
      ctx2d.restore();
    }

    // Tiny luminous core crystal
    ctx2d.beginPath();
    ctx2d.arc(0, 0, Math.max(0.7, r * 0.2), 0, Math.PI * 2);
    ctx2d.fill();
    ctx2d.restore();
  }

  // ---------- Stars Theme Particle Spawner & Renderer ----------
  function _createOrbitStar(w, h, idx, total) {
    const rect = _clockRect;
    const halfW = rect ? rect.width / 2 : 160;
    const halfH = rect ? rect.height / 2 : 60;
    const ringTier = Math.random(); // 0..1 radial spread from inner clock halo to outer celestial belt
    const minRx = halfW + 42;
    const maxRx = Math.min(w * 0.46, halfW + 255);
    const minRy = halfH + 54;
    const maxRy = Math.min(h * 0.42, halfH + 185);
    const rx = minRx + ringTier * Math.max(36, maxRx - minRx);
    const ry = minRy + ringTier * Math.max(36, maxRy - minRy);
    const angle = total > 0 ? (idx / total) * Math.PI * 2 + (Math.random() - 0.5) * 0.5 : Math.random() * Math.PI * 2;
    // Keplerian feel: outer rings orbit slightly slower
    const baseSpeed = (0.0042 - ringTier * 0.0022) * (idx % 5 === 0 ? -0.75 : 1);
    return {
      rx,
      ry,
      angle,
      speed: baseSpeed * (0.8 + Math.random() * 0.45),
      tilt: (Math.random() - 0.5) * 0.36,
      size: 2.6 + Math.pow(Math.random(), 1.35) * 5.2,
      points: Math.random() < 0.22 ? 8 : 4,
      phase: Math.random() * Math.PI * 2,
      twinkleSpeed: 0.0022 + Math.random() * 0.0032,
      colorIdx: idx % 5,
      bornAt: performance.now(),
      x: w / 2,
      y: h / 2,
      ox: 0,
      oy: 0,
    };
  }

  function _drawStarShape(ctx2d, x, y, outerR, points, rot, alpha, color, glowColor) {
    const innerR = outerR * (points === 8 ? 0.28 : 0.24);
    ctx2d.save();
    ctx2d.translate(x, y);
    ctx2d.rotate(rot);
    ctx2d.globalAlpha = alpha;
    ctx2d.fillStyle = color;
    if (outerR >= 4.2) {
      ctx2d.shadowColor = glowColor;
      ctx2d.shadowBlur = outerR * 2.4;
    }
    ctx2d.beginPath();
    const totalVerts = points * 2;
    for (let i = 0; i < totalVerts; i += 1) {
      const r = i % 2 === 0 ? outerR : innerR;
      const a = (i * Math.PI) / points - Math.PI / 2;
      const px = Math.cos(a) * r;
      const py = Math.sin(a) * r;
      if (i === 0) ctx2d.moveTo(px, py);
      else ctx2d.lineTo(px, py);
    }
    ctx2d.closePath();
    ctx2d.fill();
    ctx2d.restore();
  }

  // ---------- Main Full-Screen Momentum Focus Clock Overlay ----------
  function _mountZenOverlay({ animatePageDissolve = true } = {}) {
    if (!_activeSession) return;

    // Close any open floating theme picker card cleanly before shrinking page
    const themeCloseBtn = document.getElementById("btn-theme-picker-close");
    if (themeCloseBtn) themeCloseBtn.click();

    const bgMode = _getThemeBgMode();
    _enterParticles = animatePageDissolve ? _capturePageDissolveParticles(bgMode) : [];
    _enterStart = performance.now();
    _snowFlakes = [];
    _orbitStars = [];
    _clockAnchors = [];
    _lastCanvasBgMode = bgMode;

    const existing = document.getElementById("clotho-focus-overlay");
    if (existing) existing.remove();

    const tierName = (_silkProfile && _silkProfile.tier_name) || "微光初丝";
    const totalMeters = (_silkProfile && _silkProfile.total_silk_meters) || 0;
    const modeObj = MODES.find((m) => m.id === _activeSession.mode) || MODES[0];

    const overlay = document.createElement("div");
    overlay.id = "clotho-focus-overlay";
    overlay.className = "focus-zen-overlay";
    overlay.setAttribute("role", "dialog");
    overlay.setAttribute("aria-modal", "true");
    overlay.setAttribute("aria-label", "Clotho 专注时钟");
    overlay.innerHTML = `
      <svg class="focus-lg-svg-defs" width="0" height="0" aria-hidden="true" focusable="false">
        <defs>
          <!-- Pure outer-only theme glows: thresholded solidMask punches 100% of glow out of settled frosted digits without amplifying faint blur fringes during morph -->
          <filter id="focus-og-stars-dark" x="-50%" y="-50%" width="200%" height="200%" color-interpolation-filters="sRGB">
            <feComponentTransfer in="SourceAlpha" result="solidMask"><feFuncA type="linear" slope="8" intercept="-2.2"/></feComponentTransfer>
            <feGaussianBlur in="solidMask" stdDeviation="6.5" result="blur"/>
            <feFlood flood-color="#e2c574" flood-opacity="0.42" result="tint"/>
            <feComposite in="tint" in2="blur" operator="in" result="glow"/>
            <feComposite in="glow" in2="solidMask" operator="out" result="outerOnly"/>
            <feMerge><feMergeNode in="outerOnly"/><feMergeNode in="SourceGraphic"/></feMerge>
          </filter>
          <filter id="focus-og-stars-light" x="-50%" y="-50%" width="200%" height="200%" color-interpolation-filters="sRGB">
            <feComponentTransfer in="SourceAlpha" result="solidMask"><feFuncA type="linear" slope="8" intercept="-2.2"/></feComponentTransfer>
            <feGaussianBlur in="solidMask" stdDeviation="6" result="blur"/>
            <feFlood flood-color="#a88332" flood-opacity="0.34" result="tint"/>
            <feComposite in="tint" in2="blur" operator="in" result="glow"/>
            <feComposite in="glow" in2="solidMask" operator="out" result="outerOnly"/>
            <feMerge><feMergeNode in="outerOnly"/><feMergeNode in="SourceGraphic"/></feMerge>
          </filter>
          <filter id="focus-og-snow-dark" x="-50%" y="-50%" width="200%" height="200%" color-interpolation-filters="sRGB">
            <feComponentTransfer in="SourceAlpha" result="solidMask"><feFuncA type="linear" slope="8" intercept="-2.2"/></feComponentTransfer>
            <feGaussianBlur in="solidMask" stdDeviation="6.5" result="blur"/>
            <feFlood flood-color="#8cc8ff" flood-opacity="0.38" result="tint"/>
            <feComposite in="tint" in2="blur" operator="in" result="glow"/>
            <feComposite in="glow" in2="solidMask" operator="out" result="outerOnly"/>
            <feMerge><feMergeNode in="outerOnly"/><feMergeNode in="SourceGraphic"/></feMerge>
          </filter>
          <filter id="focus-og-snow-light" x="-50%" y="-50%" width="200%" height="200%" color-interpolation-filters="sRGB">
            <feComponentTransfer in="SourceAlpha" result="solidMask"><feFuncA type="linear" slope="8" intercept="-2.2"/></feComponentTransfer>
            <feGaussianBlur in="solidMask" stdDeviation="6" result="blur"/>
            <feFlood flood-color="#2c74c4" flood-opacity="0.30" result="tint"/>
            <feComposite in="tint" in2="blur" operator="in" result="glow"/>
            <feComposite in="glow" in2="solidMask" operator="out" result="outerOnly"/>
            <feMerge><feMergeNode in="outerOnly"/><feMergeNode in="SourceGraphic"/></feMerge>
          </filter>
          <filter id="focus-og-off-dark" x="-50%" y="-50%" width="200%" height="200%" color-interpolation-filters="sRGB">
            <feComponentTransfer in="SourceAlpha" result="solidMask"><feFuncA type="linear" slope="8" intercept="-2.2"/></feComponentTransfer>
            <feGaussianBlur in="solidMask" stdDeviation="6" result="blur"/>
            <feFlood flood-color="#e6ebf2" flood-opacity="0.28" result="tint"/>
            <feComposite in="tint" in2="blur" operator="in" result="glow"/>
            <feComposite in="glow" in2="solidMask" operator="out" result="outerOnly"/>
            <feMerge><feMergeNode in="outerOnly"/><feMergeNode in="SourceGraphic"/></feMerge>
          </filter>
          <filter id="focus-og-off-light" x="-50%" y="-50%" width="200%" height="200%" color-interpolation-filters="sRGB">
            <feComponentTransfer in="SourceAlpha" result="solidMask"><feFuncA type="linear" slope="8" intercept="-2.2"/></feComponentTransfer>
            <feGaussianBlur in="solidMask" stdDeviation="5.5" result="blur"/>
            <feFlood flood-color="#1d2229" flood-opacity="0.22" result="tint"/>
            <feComposite in="tint" in2="blur" operator="in" result="glow"/>
            <feComposite in="glow" in2="solidMask" operator="out" result="outerOnly"/>
            <feMerge><feMergeNode in="outerOnly"/><feMergeNode in="SourceGraphic"/></feMerge>
          </filter>
        </defs>
      </svg>
      <canvas id="clotho-focus-canvas" class="focus-zen-canvas" aria-hidden="true"></canvas>

      <div class="focus-zen-stage" id="focus-zen-stage">
        <div class="focus-zen-meta-pill">
          <span class="badge badge-draft">${escapeHtml(modeObj.label)}</span>
          <span class="focus-zen-silk-text">✦ ${escapeHtml(tierName)} · 已织 ${totalMeters} 米</span>
        </div>

        <div class="focus-lg-clock-wrap">
          <div id="focus-lg-clock" class="focus-lg-clock" aria-label="当前计时"></div>
        </div>

        <h2 class="focus-zen-headline">${escapeHtml(_activeSession.task_title || "专注时刻")}</h2>

        <div class="focus-zen-progress-track" aria-hidden="true">
          <div class="focus-zen-progress-fill" id="focus-zen-progress-fill"></div>
        </div>

        <div class="focus-zen-controls" id="focus-zen-controls">
          <button type="button" class="btn btn-sm focus-ctrl-btn" id="btn-focus-toggle-pause">${_isPaused ? "继续专注" : "暂停"}</button>
          ${
            _activeSession.mode !== "countup"
              ? `<button type="button" class="btn btn-sm focus-ctrl-btn" id="btn-focus-plus5">+5 分钟</button>`
              : ""
          }
          <button type="button" class="btn btn-sm focus-ctrl-btn" id="btn-focus-minimize" title="收起为右下角悬浮球并回到页面">收起</button>
          <button type="button" class="btn btn-primary btn-sm focus-ctrl-btn" id="btn-focus-complete">完成专注</button>
          <button type="button" class="btn btn-ghost btn-sm focus-ctrl-btn" id="btn-focus-abort" title="放弃本次计时">取消</button>
        </div>
      </div>
    `;
    document.body.appendChild(overlay);
    document.body.classList.add("focus-zen-open");
    _renderFloatingOrb();

    const canvas = overlay.querySelector("#clotho-focus-canvas");
    const ctx2d = canvas.getContext("2d");
    const clockEl = overlay.querySelector("#focus-lg-clock");
    const progressFill = overlay.querySelector("#focus-zen-progress-fill");

    _lastRenderedTimeStr = _formatMMSS(_getDisplaySeconds());
    _renderLiquidGlassClock(clockEl, _lastRenderedTimeStr, false);
    if (progressFill) {
      progressFill.style.transform = `scaleX(${_getProgressRatio()})`;
    }

    const syncClockGeometry = () => {
      if (!clockEl || !document.body.contains(overlay)) return;
      _clockRect = clockEl.getBoundingClientRect();
      _clockAnchors = _sampleClockGlyphAnchors(_lastRenderedTimeStr, clockEl);
    };

    const resize = () => {
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const w = window.innerWidth;
      const h = window.innerHeight;
      canvas.width = Math.floor(w * dpr);
      canvas.height = Math.floor(h * dpr);
      canvas.style.width = `${w}px`;
      canvas.style.height = `${h}px`;
      ctx2d.setTransform(dpr, 0, 0, dpr, 0, 0);
      syncClockGeometry();
    };
    resize();
    // Re-measure right after layout/transition settles so snow attaches cleanly to digit strokes
    requestAnimationFrame(() => syncClockGeometry());
    setTimeout(() => syncClockGeometry(), 360);

    const onResize = () => {
      if (!document.body.contains(overlay)) {
        window.removeEventListener("resize", onResize);
        return;
      }
      resize();
    };
    window.addEventListener("resize", onResize);

    const onKeyDown = (e) => {
      if (!document.body.contains(overlay)) {
        window.removeEventListener("keydown", onKeyDown);
        return;
      }
      if (e.key === "Escape" && !_dissolving) {
        e.preventDefault();
        _minimizeToOrb();
      }
    };
    window.addEventListener("keydown", onKeyDown);

    overlay.addEventListener("pointermove", (e) => {
      _mouse.x = e.clientX;
      _mouse.y = e.clientY;
      _mouse.active = true;
    });
    overlay.addEventListener("pointerleave", () => {
      _mouse.active = false;
    });

    const _minimizeToOrb = () => {
      _minimized = true;
      if (_rafId) {
        cancelAnimationFrame(_rafId);
        _rafId = null;
      }
      _unmountOverlayDom();
      _renderFloatingOrb();
    };

    const minBtn = overlay.querySelector("#btn-focus-minimize");
    if (minBtn) minBtn.onclick = _minimizeToOrb;

    const pauseBtn = overlay.querySelector("#btn-focus-toggle-pause");
    if (pauseBtn) {
      pauseBtn.onclick = async () => {
        if (!_activeSession || _dissolving) return;
        const action = _isPaused ? "resume" : "pause";
        try {
          const res = await request(`/api/focus/${encodeURIComponent(_activeSession.id)}/${action}`, { method: "POST" });
          _activeSession = res.focus_session || _activeSession;
          _isPaused = action === "pause";
          pauseBtn.textContent = _isPaused ? "继续专注" : "暂停";
        } catch (err) {
          toast((err && err.message) || "切换暂停状态失败", "error");
        }
      };
    }

    const plus5Btn = overlay.querySelector("#btn-focus-plus5");
    if (plus5Btn) {
      plus5Btn.onclick = () => {
        if (!_activeSession || _dissolving) return;
        _activeSession.planned_minutes = Math.min(240, Number(_activeSession.planned_minutes || 25) + 5);
        toast("已延长 5 分钟", "info");
      };
    }

    const abortBtn = overlay.querySelector("#btn-focus-abort");
    if (abortBtn) {
      abortBtn.onclick = async () => {
        if (!_activeSession || _dissolving) return;
        const fid = _activeSession.id;
        _stopLoops();
        _activeSession = null;
        _minimized = false;
        _unmountOverlayDom();
        _renderFloatingOrb();
        _updateDocumentTitle();
        try {
          await request(`/api/focus/${encodeURIComponent(fid)}/finish`, {
            method: "POST",
            body: JSON.stringify({ cancel: true }),
          });
        } catch {}
        toast("已取消本次专注", "info");
      };
    }

    const compBtn = overlay.querySelector("#btn-focus-complete");
    if (compBtn) {
      compBtn.onclick = () => triggerSilkThreadCompletion();
    }

    // Seed initial theme particles immediately (without waiting for second tick)
    const initTarget = _getTargetParticleCount();
    if (bgMode === "snow") {
      for (let i = 0; i < initTarget; i += 1) {
        _snowFlakes.push(_createSnowflake(window.innerWidth, window.innerHeight, false));
      }
    } else if (bgMode === "stars") {
      for (let i = 0; i < initTarget; i += 1) {
        _orbitStars.push(_createOrbitStar(window.innerWidth, window.innerHeight, i, initTarget));
      }
    }

    // Main 60fps Transparent Theme-Adaptive Particle Loop
    const drawFrame = (ts) => {
      if (!document.body.contains(overlay)) return;
      const w = window.innerWidth;
      const h = window.innerHeight;
      const curBgMode = _getThemeBgMode();
      const pal = _getPalette(curBgMode);

      // Transparent clear — reveals live Starry Sky / Snowfall / Static background underneath!
      ctx2d.clearRect(0, 0, w, h);

      // Handle live theme switches seamlessly
      if (curBgMode !== _lastCanvasBgMode) {
        _lastCanvasBgMode = curBgMode;
        _snowFlakes = [];
        _orbitStars = [];
        _enterParticles = [];
        syncClockGeometry();
      }

      const cx = _clockRect ? _clockRect.left + _clockRect.width / 2 : w / 2;
      const cy = _clockRect ? _clockRect.top + _clockRect.height / 2 : h / 2 - 20;

      // ---------- Finale: Luminous Silk Thread Convergence ----------
      if (_dissolving) {
        const dt = ts - _dissolveStart;
        if (curBgMode === "off") {
          // Static theme: clean quiet fade with zero particles
          if (dt >= 420) {
            _completeAfterDissolve();
            return;
          }
          _rafId = requestAnimationFrame(drawFrame);
          return;
        }

        const gatherDur = 1050;
        const fadeDur = 780;
        const gatherT = Math.min(1, dt / gatherDur);
        const fadeT = dt > gatherDur ? Math.min(1, (dt - gatherDur) / fadeDur) : 0;
        const lineY = h / 2;
        const lineSpan = w * (0.64 + gatherT * 0.16 + fadeT * 0.12);
        const lineLeft = w / 2 - lineSpan / 2;
        const alpha = Math.max(0, 1 - fadeT * fadeT);

        const totalN = Math.max(1, _dissolvePts.length);
        for (let i = 0; i < totalN; i += 1) {
          const p = _dissolvePts[i];
          const frac = i / totalN;
          const targetX = lineLeft + frac * lineSpan;
          const targetY = lineY + Math.sin(frac * Math.PI * 6 + ts * 0.012) * (1 - gatherT) * 14;
          p.x += (targetX - p.x) * (0.14 + gatherT * 0.22);
          p.y += (targetY - p.y) * (0.14 + gatherT * 0.22);

          const sparkle = 0.65 + 0.35 * Math.sin(ts * 0.02 + p.phase * 3);
          ctx2d.globalAlpha = alpha * sparkle;
          ctx2d.fillStyle = i % 3 === 0 ? pal.silkCore : pal.silkGlow;
          ctx2d.beginPath();
          ctx2d.arc(p.x, p.y, (p.size || 2) * (1 - fadeT * 0.55), 0, Math.PI * 2);
          ctx2d.fill();
        }

        if (gatherT > 0.34) {
          const lineStrength = Math.min(1, (gatherT - 0.34) / 0.5) * alpha;
          ctx2d.save();
          ctx2d.globalAlpha = lineStrength;
          const grad = ctx2d.createLinearGradient(lineLeft, lineY, lineLeft + lineSpan, lineY);
          grad.addColorStop(0, "rgba(255,255,255,0)");
          grad.addColorStop(0.18, pal.silkGlow);
          grad.addColorStop(0.5, pal.silkCore);
          grad.addColorStop(0.82, pal.silkGlow);
          grad.addColorStop(1, "rgba(255,255,255,0)");

          ctx2d.strokeStyle = grad;
          ctx2d.lineWidth = Math.max(1, (6.5 - fadeT * 5) * lineStrength);
          ctx2d.shadowColor = pal.silkGlow;
          ctx2d.shadowBlur = 22;
          ctx2d.beginPath();
          ctx2d.moveTo(lineLeft, lineY);
          ctx2d.lineTo(lineLeft + lineSpan, lineY);
          ctx2d.stroke();

          ctx2d.lineWidth = Math.max(0.8, 2 * (1 - fadeT * 0.6));
          ctx2d.strokeStyle = pal.silkCore;
          ctx2d.beginPath();
          ctx2d.moveTo(lineLeft + lineSpan * 0.08, lineY);
          ctx2d.lineTo(lineLeft + lineSpan * 0.92, lineY);
          ctx2d.stroke();
          ctx2d.restore();
        }
        ctx2d.globalAlpha = 1;

        if (dt >= gatherDur + fadeDur) {
          _completeAfterDissolve();
          return;
        }
        _rafId = requestAnimationFrame(drawFrame);
        return;
      }

      // ---------- Sync Liquid Glass Clock DOM on Time Change ----------
      const nowStr = _formatMMSS(_getDisplaySeconds());
      if (nowStr !== _lastRenderedTimeStr) {
        const prevStr = _lastRenderedTimeStr;
        _lastRenderedTimeStr = nowStr;
        _renderLiquidGlassClock(clockEl, nowStr, true);
        if (progressFill) {
          progressFill.style.transform = `scaleX(${_getProgressRatio()})`;
        }
        // Refresh glyph surface anchors for snow attachment; gently detach flakes only on changed digits!
        if (curBgMode === "snow") {
          const changedSlots = new Set();
          for (let i = 0; i < Math.max(prevStr.length, nowStr.length); i += 1) {
            if (prevStr[i] !== nowStr[i]) changedSlots.add(i);
          }
          syncClockGeometry();
          for (let i = 0; i < _snowFlakes.length; i += 1) {
            const f = _snowFlakes[i];
            if (f.state === "attached" && changedSlots.has(f.slotIdx)) {
              // Flutter loose and re-target the new digit
              const nextAnchor = _pickSnowAnchor();
              f.state = "falling";
              f.tx = nextAnchor.x + (Math.random() - 0.5) * 3;
              f.ty = nextAnchor.y + (Math.random() - 0.5) * 2;
              f.slotIdx = nextAnchor.slotIdx;
              f.y = Math.min(f.y - 12, f.ty - 36);
            }
          }
        }
      }

      // ---------- Render Page-Shrinks-Into-Particles Enter Swirl ----------
      if (_enterParticles.length > 0 && curBgMode !== "off") {
        const elapsedEnter = ts - _enterStart;
        let aliveCount = 0;
        for (let i = 0; i < _enterParticles.length; i += 1) {
          const ep = _enterParticles[i];
          const localT = (elapsedEnter - ep.delay) / ep.dur;
          if (localT >= 1) continue;
          aliveCount += 1;
          if (localT < 0) continue;
          // Cubic ease-in-out inward convergence with gentle swirl
          const ease = 1 - Math.pow(1 - localT, 3);
          const swirl = Math.sin(localT * Math.PI) * 26 * (i % 2 === 0 ? 1 : -1);
          const curX = ep.sx + (ep.tx - ep.sx) * ease + swirl * (1 - ease);
          const curY = ep.sy + (ep.ty - ep.sy) * ease - Math.sin(localT * Math.PI) * 18;
          const alpha = localT < 0.2 ? localT / 0.2 : Math.max(0, 1 - (localT - 0.2) / 0.8);
          ep.rot += ep.rotSpeed;
          if (curBgMode === "snow") {
            _drawSnowflakeCrystal(ctx2d, curX, curY, ep.size, ep.rot, alpha * 0.9, pal, false);
          } else {
            const col = pal.starColors[ep.colorIdx % pal.starColors.length];
            _drawStarShape(ctx2d, curX, curY, ep.size, 4, ep.rot, alpha * 0.92, col, pal.starGlow);
          }
        }
        if (aliveCount === 0) _enterParticles = [];
      }

      // ---------- Theme 3: Static ("off") -> Zero Particles ----------
      if (curBgMode === "off") {
        _rafId = requestAnimationFrame(drawFrame);
        return;
      }

      const desiredCount = _getTargetParticleCount();

      // ---------- Theme 1: Snow -> Snowflakes Drift Down & Attach Onto Time Digits ----------
      if (curBgMode === "snow") {
        if (!_clockAnchors.length) syncClockGeometry();

        // Grow snowflake population steadily as focus time increases
        while (_snowFlakes.length < desiredCount) {
          _snowFlakes.push(_createSnowflake(w, h, true));
        }

        let attachedCount = 0;
        for (let i = 0; i < _snowFlakes.length; i += 1) {
          if (_snowFlakes[i].state === "attached") attachedCount += 1;
        }
        const maxAttached = Math.floor(desiredCount * 0.68);

        for (let i = 0; i < _snowFlakes.length; i += 1) {
          const f = _snowFlakes[i];

          if (f.state === "falling") {
            f.alpha = Math.min(f.targetAlpha, f.alpha + 0.025);
            if (!_isPaused) {
              const dy = f.ty - f.y;
              const dx = f.tx - f.x;
              // Gently guide snowflake onto its digit anchor as it approaches the clock
              const pull = dy < 160 ? 0.032 : 0.008;
              const sway = Math.sin(ts * f.swaySpeed + f.phase) * f.swayAmp;
              f.x += dx * pull + sway;
              f.y += Math.max(0.55, Math.min(f.vy * 1.35, dy > 0 ? f.vy : f.vy * 1.4));
              f.rot += f.rotSpeed;

              // Pointer breeze pushes falling flakes softly
              if (_mouse.active) {
                const mdx = f.x - _mouse.x;
                const mdy = f.y - _mouse.y;
                const md2 = mdx * mdx + mdy * mdy;
                if (md2 > 1 && md2 < 6400) {
                  const md = Math.sqrt(md2);
                  f.x += (mdx / md) * (1 - md / 80) * 2.2;
                  f.y += (mdy / md) * (1 - md / 80) * 1.2;
                }
              }

              // Attach cleanly when reaching digit anchor (or respawn if passed below clock)
              if (Math.hypot(f.tx - f.x, f.ty - f.y) <= 6.5 && attachedCount < maxAttached) {
                f.state = "attached";
                f.attachedAt = ts;
                attachedCount += 1;
              } else if (f.y > h + 24 || (dy < -28 && attachedCount >= maxAttached)) {
                const fresh = _createSnowflake(w, h, true);
                _snowFlakes[i] = fresh;
                continue;
              }
            }
            _drawSnowflakeCrystal(ctx2d, f.x, f.y, f.r, f.rot, f.alpha, pal, false);
          } else if (f.state === "attached") {
            // Soft spring lock onto digit stroke + subtle frost sparkle
            f.x += (f.tx - f.x) * 0.18;
            f.y += (f.ty - f.y) * 0.18;
            const glint = 0.78 + 0.22 * Math.sin(ts * 0.0035 + f.phase);
            const age = ts - f.attachedAt;
            if (age > f.lifespan && attachedCount > Math.max(12, maxAttached - 8)) {
              f.state = "melting";
            }
            _drawSnowflakeCrystal(ctx2d, f.x, f.y, f.r * 0.94, f.rot, f.targetAlpha * glint, pal, true);
          } else {
            // Gentle melt-out then recycle to top so snow continuously falls
            f.alpha -= 0.015;
            if (f.alpha <= 0.02) {
              _snowFlakes[i] = _createSnowflake(w, h, true);
              continue;
            }
            _drawSnowflakeCrystal(ctx2d, f.x, f.y, f.r * 0.9, f.rot, f.alpha, pal, true);
          }
        }
      }

      // ---------- Theme 2: Stars -> Celestial Stars Orbiting Around the Clock ----------
      if (curBgMode === "stars") {
        while (_orbitStars.length < desiredCount) {
          _orbitStars.push(_createOrbitStar(w, h, _orbitStars.length, desiredCount));
        }

        for (let i = 0; i < _orbitStars.length; i += 1) {
          const s = _orbitStars[i];
          if (!_isPaused) s.angle += s.speed;

          // Tilted elliptical orbit around the centered Liquid Glass clock
          const ux = Math.cos(s.angle) * s.rx;
          const uy = Math.sin(s.angle) * s.ry;
          const cosT = Math.cos(s.tilt);
          const sinT = Math.sin(s.tilt);
          const tx = cx + ux * cosT - uy * sinT;
          const ty = cy + ux * sinT + uy * cosT;

          // Subtle pointer ripple
          if (_mouse.active) {
            const mdx = tx - _mouse.x;
            const mdy = ty - _mouse.y;
            const md2 = mdx * mdx + mdy * mdy;
            if (md2 > 1 && md2 < 8100) {
              const md = Math.sqrt(md2);
              const push = (1 - md / 90) * 18;
              s.ox += ((mdx / md) * push - s.ox) * 0.14;
              s.oy += ((mdy / md) * push - s.oy) * 0.14;
            } else {
              s.ox *= 0.92;
              s.oy *= 0.92;
            }
          } else {
            s.ox *= 0.92;
            s.oy *= 0.92;
          }

          s.x = tx + s.ox;
          s.y = ty + s.oy;

          // Smooth birth bloom for newly added stars as focus time grows
          const birthT = Math.min(1, (ts - s.bornAt) / 720);
          const birthScale = birthT < 1 ? 0.2 + 0.8 * (1 - Math.pow(1 - birthT, 3)) : 1;
          const depthScale = 0.82 + 0.24 * Math.sin(s.angle);
          const twinkle = 0.52 + 0.48 * Math.sin(ts * s.twinkleSpeed + s.phase);
          const col = pal.starColors[s.colorIdx % pal.starColors.length];

          _drawStarShape(
            ctx2d,
            s.x,
            s.y,
            s.size * birthScale * depthScale,
            s.points,
            s.angle * 0.35,
            birthT * twinkle,
            col,
            pal.starGlow
          );
        }
      }

      _rafId = requestAnimationFrame(drawFrame);
    };

    _rafId = requestAnimationFrame(drawFrame);
  }

  function triggerSilkThreadCompletion() {
    if (!_activeSession || _dissolving) return;
    _dissolving = true;
    _dissolveStart = performance.now();
    if (_tickInterval) {
      clearInterval(_tickInterval);
      _tickInterval = null;
    }
    _playSilkChime();
    if (_minimized) {
      _minimized = false;
      _renderFloatingOrb();
      _mountZenOverlay({ animatePageDissolve: false });
    }

    // Collect active theme particles (or generate a subtle burst around clock) to converge into the silk thread
    const w = window.innerWidth;
    const h = window.innerHeight;
    const cx = w / 2;
    const cy = h / 2;
    _dissolvePts = [];
    const bgMode = _getThemeBgMode();
    if (bgMode === "snow") {
      _snowFlakes.forEach((f) => {
        _dissolvePts.push({ x: f.x, y: f.y, size: Math.min(3.2, f.r * 0.65), phase: f.phase });
      });
    } else if (bgMode === "stars") {
      _orbitStars.forEach((s) => {
        _dissolvePts.push({ x: s.x, y: s.y, size: Math.min(3.2, s.size * 0.55), phase: s.phase });
      });
    }
    while (bgMode !== "off" && _dissolvePts.length < 90) {
      const a = Math.random() * Math.PI * 2;
      const r = 40 + Math.random() * 190;
      _dissolvePts.push({
        x: cx + Math.cos(a) * r,
        y: cy + Math.sin(a) * (r * 0.55),
        size: 1.8 + Math.random() * 1.4,
        phase: Math.random() * Math.PI * 2,
      });
    }

    const stage = document.getElementById("focus-zen-stage");
    if (stage) stage.classList.add("is-dissolving");
  }

  async function _completeAfterDissolve() {
    const finishedSession = _activeSession;
    const finalElapsed = _elapsedSec;
    const chatHook = _onChatCompleteHook;
    _stopLoops();
    _dissolving = false;
    _activeSession = null;
    _minimized = false;
    _onChatCompleteHook = null;
    _unmountOverlayDom();
    _renderFloatingOrb();
    _updateDocumentTitle();

    if (!finishedSession) return;

    if (typeof chatHook === "function") {
      try {
        const res = await request(`/api/focus/${encodeURIComponent(finishedSession.id)}/finish`, {
          method: "POST",
          body: JSON.stringify({ elapsed_seconds: finalElapsed, cancel: false }),
        });
        _silkProfile = res.silk || _silkProfile;
        chatHook({ focusSession: res.focus_session, silk: res.silk });
        return;
      } catch {}
    }

    const mins = Math.max(1, Math.round(finalElapsed / 60));
    openModal(
      `
      <div class="card-header">
        <h2 class="card-title">专注完成 · 已累计 ${mins} 分钟</h2>
        ${CLOSE_ICON_BTN}
      </div>
      <div class="focus-reflect-modal">
        <p class="page-sub" style="margin:0 0 12px">
          刚完成「<strong>${escapeHtml(finishedSession.task_title || "专注时刻")}</strong>」的专注。写一句感想或点选状态，Clotho 会自动更新日程并沉淀成长值。
        </p>
        <div class="focus-reflect-chips">
          <button type="button" class="chip-btn active" data-rf-status="done" data-rf-text="全部搞定，做得很顺手！">全部搞定</button>
          <button type="button" class="chip-btn" data-rf-status="in_progress" data-rf-text="推进了一大半，还剩收尾下次继续">推进大半</button>
          <button type="button" class="chip-btn" data-rf-status="interrupted" data-rf-text="中途有点卡住或被打断，待调整">中途卡住</button>
        </div>
        <div class="field" style="margin-top:10px">
          <label class="field-label" for="focus-reflect-ta">本次感想与进展（≥10 字额外 +3 XP）</label>
          <textarea id="focus-reflect-ta" class="textarea" rows="3" placeholder="例如：画完两张色稿，暗部色彩衔接更自然了，明天继续练冷暖对比…"></textarea>
        </div>
        <div class="form-row" style="justify-content:flex-end;margin-top:14px">
          <button type="button" class="btn btn-sm" id="btn-focus-reflect-skip">仅记录专注时长</button>
          <button type="button" class="btn btn-primary btn-sm" id="btn-focus-reflect-save">保存感想并更新状态</button>
        </div>
      </div>
      `
    );

    let chosenStatus = "done";
    const ta = document.getElementById("focus-reflect-ta");
    document.querySelectorAll("[data-rf-status]").forEach((btn) => {
      btn.onclick = () => {
        chosenStatus = btn.dataset.rfStatus || "done";
        document.querySelectorAll("[data-rf-status]").forEach((b) => b.classList.toggle("active", b === btn));
        if (ta && !ta.value.trim()) ta.value = btn.dataset.rfText || "";
      };
    });

    const commitFinish = async (withStatus) => {
      try {
        const res = await request(`/api/focus/${encodeURIComponent(finishedSession.id)}/finish`, {
          method: "POST",
          body: JSON.stringify({
            elapsed_seconds: finalElapsed,
            reflection_note: (ta ? ta.value : "").trim(),
            task_status: withStatus ? chosenStatus : null,
            cancel: false,
          }),
        });
        _silkProfile = res.silk || _silkProfile;
        closeModal();
        toast(`专注已结算，累计 ${(_silkProfile && _silkProfile.total_silk_meters) || mins} 米专注记录`, "success");
        if (typeof onFocusFinished === "function") onFocusFinished(res);
      } catch (err) {
        toast((err && err.message) || "结算失败", "error");
      }
    };

    document.getElementById("btn-focus-reflect-skip").onclick = () => commitFinish(false);
    document.getElementById("btn-focus-reflect-save").onclick = () => commitFinish(true);
  }

  function _startTickLoop() {
    if (_tickInterval) clearInterval(_tickInterval);
    _tickInterval = setInterval(() => {
      if (!_activeSession || _isPaused || _dissolving) return;
      _elapsedSec += 1;
      _updateDocumentTitle();
      if (_minimized) _renderFloatingOrb();
      if (_activeSession.mode !== "countup" && _getDisplaySeconds() <= 0) {
        triggerSilkThreadCompletion();
      }
    }, 1000);
  }

  async function launchDirect({ focusSession, silk, onChatComplete = null }) {
    if (!focusSession) return;
    _activeSession = focusSession;
    _silkProfile = silk || _silkProfile;
    _elapsedSec = Number(focusSession.live_elapsed_seconds || focusSession.elapsed_seconds || 0);
    _isPaused = focusSession.status === "paused";
    _minimized = false;
    _dissolving = false;
    _onChatCompleteHook = onChatComplete;
    _updateDocumentTitle();
    _mountZenOverlay({ animatePageDissolve: true });
    _startTickLoop();
  }

  async function openFocusLauncher({ taskId = null, taskTitle = "", durationMinutes = 25, sessionId = "", onChatComplete = null } = {}) {
    let statusRes = null;
    try {
      statusRes = await request("/api/focus/status");
    } catch {}
    _silkProfile = (statusRes && statusRes.silk) || { tier: 1, tier_name: "微光初丝", total_silk_meters: 0, progress_pct: 0, next_tier_meters: 600, prefs: {} };
    const prefs = _silkProfile.prefs || {};
    let selMode = prefs.default_mode || "pomodoro";
    let selMins = selMode === "countdown" ? Math.max(5, Number(durationMinutes || 30)) : Number(prefs.pomodoro_minutes || 25);

    openModal(
      `
      <div class="card-header">
        <h2 class="card-title">专注时钟</h2>
        ${CLOSE_ICON_BTN}
      </div>
      <div class="focus-launcher-body">
        <div class="focus-launcher-silk-bar">
          <div>
            <strong>${escapeHtml(_silkProfile.tier_name)}</strong>
            <span class="page-sub" style="margin-left:8px">已织 ${_silkProfile.total_silk_meters} 米星丝 · ${_silkProfile.tier_desc || ""}</span>
          </div>
          <span class="badge badge-draft">${_silkProfile.progress_pct || 0}%</span>
        </div>

        <div class="field" style="margin-top:12px">
          <label class="field-label">当前专注事项</label>
          <input type="text" id="focus-launch-title" class="input" value="${escapeHtml(taskTitle || "自由深度专注")}" placeholder="输入本次要专注的事情…" />
        </div>

        <div class="field" style="margin-top:12px">
          <label class="field-label">选择计时模式</label>
          <div class="focus-mode-grid">
            ${MODES.map(
              (m) => `
              <button type="button" class="focus-mode-card ${selMode === m.id ? "active" : ""}" data-fmode="${m.id}">
                <strong>${m.label}</strong>
                <small>${m.desc}</small>
              </button>`
            ).join("")}
          </div>
        </div>

        <div class="field" id="focus-dur-field" style="margin-top:12px;${selMode === "countup" ? "display:none" : ""}">
          <label class="field-label">专注时长（分钟）</label>
          <div class="form-row" style="gap:6px;flex-wrap:wrap">
            ${[15, 25, 45, 60]
              .map(
                (m) => `<button type="button" class="chip-btn ${selMins === m ? "active" : ""}" data-fmins="${m}">${m} 分钟</button>`
              )
              .join("")}
            <input type="number" id="focus-custom-mins" class="input" style="width:92px" min="1" max="240" value="${selMins}" />
          </div>
        </div>

        <div class="form-row" style="justify-content:flex-end;margin-top:16px">
          <button type="button" class="btn btn-sm" id="btn-focus-launch-cancel">取消</button>
          <button type="button" class="btn btn-primary btn-sm" id="btn-focus-launch-go">开启专注时钟</button>
        </div>
      </div>
      `
    );

    const durField = document.getElementById("focus-dur-field");
    const customInput = document.getElementById("focus-custom-mins");
    document.querySelectorAll("[data-fmode]").forEach((btn) => {
      btn.onclick = () => {
        selMode = btn.dataset.fmode;
        document.querySelectorAll("[data-fmode]").forEach((b) => b.classList.toggle("active", b === btn));
        if (durField) durField.style.display = selMode === "countup" ? "none" : "";
        if (selMode === "countdown" && durationMinutes && customInput) {
          selMins = Math.max(5, Number(durationMinutes));
          customInput.value = String(selMins);
        }
      };
    });
    document.querySelectorAll("[data-fmins]").forEach((btn) => {
      btn.onclick = () => {
        selMins = Number(btn.dataset.fmins || 25);
        if (customInput) customInput.value = String(selMins);
        document.querySelectorAll("[data-fmins]").forEach((b) => b.classList.toggle("active", b === btn));
      };
    });
    document.getElementById("btn-focus-launch-cancel").onclick = () => closeModal();
    document.getElementById("btn-focus-launch-go").onclick = async () => {
      const finalTitle = (document.getElementById("focus-launch-title").value || "").trim() || "自由深度专注";
      const finalMins = Math.max(1, Math.min(240, Number((customInput && customInput.value) || selMins || 25)));
      try {
        const res = await request("/api/focus/start", {
          method: "POST",
          body: JSON.stringify({
            task_id: taskId,
            task_title: finalTitle,
            mode: selMode,
            planned_minutes: finalMins,
            session_id: sessionId || "",
          }),
        });
        closeModal();
        await launchDirect({ focusSession: res.focus_session, silk: res.silk, onChatComplete });
      } catch (err) {
        toast((err && err.message) || "启动专注时钟失败", "error");
      }
    };
  }

  async function restoreActiveFocusClockIfRunning() {
    mountFocusOrb();
    try {
      const st = await request("/api/focus/status");
      _silkProfile = st.silk || null;
      if (st && st.active_session && (st.active_session.status === "running" || st.active_session.status === "paused")) {
        _activeSession = st.active_session;
        _elapsedSec = Number(_activeSession.live_elapsed_seconds || 0);
        _isPaused = _activeSession.status === "paused";
        _minimized = true; // Restore gently into bottom-right floating orb without hijacking screen on reload
        _renderFloatingOrb();
        _updateDocumentTitle();
        _startTickLoop();
      }
    } catch {}
  }

  function getDebugState() {
    const bgMode = _getThemeBgMode();
    return {
      running: Boolean(_activeSession),
      minimized: _minimized,
      bgMode,
      elapsedSec: _elapsedSec,
      targetParticleCount: _getTargetParticleCount(),
      snowCount: _snowFlakes.length,
      snowAttachedCount: _snowFlakes.filter((f) => f.state === "attached").length,
      starCount: _orbitStars.length,
    };
  }

  const api = {
    openFocusLauncher,
    launchDirect,
    triggerSilkThreadCompletion,
    restoreActiveFocusClockIfRunning,
    mountFocusOrb,
    unmountFocusOrb,
    isRunning: () => Boolean(_activeSession),
    getDebugState,
  };
  window.__clothoFocusClock = api;
  return api;
};
