/* Clotho Dynamic Theme Engine: Pale-Gold Starfield & Winter Snowfall
 * - Supports instant switching between "stars" (星星主题) and "snow" (下雪主题)
 * - Background canvas (#clotho-starfield) renders pure Notion Dark/Light sky + ambient stars/snow
 * - Foreground pointer-events-none overlay (#clotho-fx-overlay) renders interactive physics:
 *   1) Stars & snow softly land and form a shallow layer atop visible Liquid Glass module containers
 *   2) When shallow accumulation reaches capacity, excess particles spill off into free-fall:
 *      - Stars slide & accelerate with luminous pale-gold comet trails
 *      - Snowflakes detach and drift down slowly with gentle sinusoidal air flutter
 *   3) Typing anywhere in the app triggers an elastic tremor & mini-hop on settled stars/snow,
 *      shaking loose a few particles to cascade down
 */
window.ClothoStarfield = (() => {
  const MAX_BRIGHT_STARS = 82;
  const MIN_BRIGHT_STARS = 6;
  const AMBIENT_STARS = 56;
  const BG_SNOW_COUNT = 74;

  // Pale light gold palette for stars
  const STAR_GOLD_DARK = ["#e8d19b", "#dcc182", "#f2e2bc", "#d2b470", "#ead7a8"];
  const STAR_GOLD_LIGHT = ["#c4a35c", "#b59348", "#d2b676", "#a88740", "#c9aa65"];

  // Crisp frost-white / winter ice-blue palette for snow (clearly visible on both Dark & Light!)
  const SNOW_DARK = ["#ffffff", "#edf6ff", "#d8ecff", "#f5faff", "#cde4ff"];
  const SNOW_LIGHT = ["#7ca7dc", "#93b9e6", "#6692cc", "#a7c6ea", "#84addd"];

  const SHELF_SELECTOR =
    ".glass-panel, .card, .okr-card, .kpi-card, .draft-composer-bar, .task-item, .sidebar, .topbar-module:not(.topbar-mode-switch), .mobile-tabbar, .login-card";
  const BIN_W = 14;
  const DOC_PAD = 420;
  const MAX_PILE_STARS = 6.5;
  const MAX_PILE_SNOW = 8.5;
  const MAX_SETTLED_TOTAL = 240;

  let canvas = null;
  let ctx = null;
  let fxCanvas = null;
  let fxCtx = null;
  let docWrap = null;
  let docCanvas = null;
  let docCtx = null;
  let docHeight = 0;
  let docOriginY = 0;
  let docDpr = 1;
  let width = 0;
  let height = 0;
  let dpr = 1;
  let rafId = null;

  const _savedBgMode = localStorage.getItem("clotho_bg_effect");
  let mode = _savedBgMode === "snow" || _savedBgMode === "off" ? _savedBgMode : "stars";
  const reducedMotionMq = window.matchMedia ? window.matchMedia("(prefers-reduced-motion: reduce)") : null;
  let userMotionPref = localStorage.getItem("clotho_bg_motion") === "static" ? "static" : "on";

  function isMotionPaused() {
    return userMotionPref === "static" || Boolean(reducedMotionMq && reducedMotionMq.matches);
  }

  function renderStaticFrame() {
    if (!ctx || width === 0 || height === 0) return;
    const dark = isDark();
    if (fxCtx) fxCtx.clearRect(0, 0, width, height);
    if (docCtx && docCanvas) docCtx.clearRect(0, 0, width, docHeight || height);
    if (mode === "snow") {
      drawBackgroundSnow(0, dark);
    } else {
      drawBackgroundStars(0, 0, dark);
    }
  }

  function syncLoopState() {
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
    if (mode === "off") {
      fgFalling = [];
      settled = [];
      sliding = [];
      dustMotes = [];
      if (ctx && width && height) ctx.clearRect(0, 0, width, height);
      if (fxCtx && width && height) fxCtx.clearRect(0, 0, width, height);
      if (docCtx && docCanvas) docCtx.clearRect(0, 0, width, docHeight || height);
      if (canvas) canvas.style.display = "none";
      if (fxCanvas) fxCanvas.style.display = "none";
      if (docCanvas) docCanvas.style.display = "none";
      return;
    }
    if (canvas) canvas.style.display = "";
    if (fxCanvas) fxCanvas.style.display = "";
    if (docCanvas) docCanvas.style.display = "";
    if (document.hidden) return;
    if (isMotionPaused()) {
      fgFalling = [];
      settled = [];
      sliding = [];
      dustMotes = [];
      renderStaticFrame();
      return;
    }
    rafId = requestAnimationFrame(drawFrame);
  }

  function setMotionEnabled(enabled) {
    userMotionPref = enabled ? "on" : "static";
    try {
      localStorage.setItem("clotho_bg_motion", userMotionPref);
    } catch {}
    syncLoopState();
  }
  let completionRatio = 0;
  let completedCount = 0;
  let totalCount = 0;
  let targetBrightCount = MIN_BRIGHT_STARS;

  // Pointer state
  let pointerActive = false;
  let targetMouseX = 0;
  let targetMouseY = 0;
  let mouseX = 0;
  let mouseY = 0;
  let normX = 0;
  let normY = 0;
  let smoothNormX = 0;
  let smoothNormY = 0;

  // Background pools
  let ambientStars = [];
  let brightStars = [];
  let meteors = [];
  let dustMotes = [];
  let bgSnowflakes = [];
  let nextMeteorAt = 0;
  let lastMoteTs = 0;

  // Interactive shelf & foreground physics pools
  let shelves = []; // [{ el, left, right, top, width, record, isDocFlow, rect }]
  let shelfMap = new WeakMap(); // el -> { bins, displayBins, binCount, displayOpacity, displayBaseH, isDocFlow }
  let lastShelfScan = 0;
  let lastScrollScanY = 0;
  let lastPhysicsNow = 0;
  let lastRenderT = 0;
  let fgFalling = [];
  let settled = [];
  let sliding = [];
  let lastFgSpawn = 0;
  let lastTypingPulse = 0;
  let activeTypingUntil = 0;
  let activeTypingShelfEl = null;

  function isDark() {
    return document.documentElement.getAttribute("data-theme") === "dark";
  }

  function seededRand(seed) {
    const x = Math.sin(seed * 12.9898 + 78.233) * 43758.5453;
    return x - Math.floor(x);
  }

  function buildPools() {
    ambientStars = [];
    for (let i = 0; i < AMBIENT_STARS; i++) {
      ambientStars.push({
        x: seededRand(i + 11),
        y: seededRand(i + 101),
        r: 1.15 + seededRand(i + 211) * 1.35,
        depth: 0.14 + seededRand(i + 307) * 0.28,
        phase: seededRand(i + 409) * Math.PI * 2,
        speed: 0.35 + seededRand(i + 503) * 0.75,
        colorIdx: i % STAR_GOLD_DARK.length,
        isMiniStar: i % 3 === 0,
      });
    }

    brightStars = [];
    for (let i = 0; i < MAX_BRIGHT_STARS; i++) {
      const isEightPoint = seededRand(i * 3 + 353) > 0.62;
      brightStars.push({
        idx: i,
        x: 0.04 + seededRand(i * 3 + 17) * 0.92,
        y: 0.04 + seededRand(i * 3 + 59) * 0.92,
        size: isEightPoint
          ? 5.2 + seededRand(i * 3 + 97) * 4.2
          : 4.0 + seededRand(i * 3 + 97) * 3.8,
        depth: 0.32 + seededRand(i * 3 + 149) * 0.62,
        phase: seededRand(i * 3 + 223) * Math.PI * 2,
        speed: 0.75 + seededRand(i * 3 + 281) * 1.15,
        colorIdx: i % STAR_GOLD_DARK.length,
        points: isEightPoint ? 8 : 4,
        tilt: (seededRand(i * 3 + 419) - 0.5) * 0.16,
        currentAlpha: i < MIN_BRIGHT_STARS ? 1 : 0,
      });
    }

    bgSnowflakes = [];
    for (let i = 0; i < BG_SNOW_COUNT; i++) {
      const depth = 0.12 + seededRand(i * 5 + 31) * 0.88;
      // Snow particle radius from delicate 1px up to previous max (~4.8px)
      const flakeR = 1.0 + Math.pow(seededRand(i * 5 + 53), 1.45) * 3.8;
      bgSnowflakes.push({
        x: seededRand(i * 5 + 7) * (width || 1280),
        y: seededRand(i * 5 + 19) * (height || 800),
        r: flakeR,
        vy: 0.28 + depth * 0.78,
        swayAmp: 0.28 + seededRand(i * 5 + 43) * 0.65,
        swaySpeed: 0.5 + seededRand(i * 5 + 67) * 0.9,
        phase: seededRand(i * 5 + 89) * Math.PI * 2,
        rot: seededRand(i * 5 + 103) * Math.PI * 2,
        rotSpeed: (seededRand(i * 5 + 127) - 0.5) * 0.022,
        depth,
        crystal: flakeR >= 2.4 && i % 3 === 0,
        colorIdx: i % SNOW_DARK.length,
      });
    }
  }

  function ensureFxOverlayCanvas() {
    if (!fxCanvas || !fxCanvas.isConnected) {
      fxCanvas = document.getElementById("clotho-fx-overlay");
      if (!fxCanvas) {
        fxCanvas = document.createElement("canvas");
        fxCanvas.id = "clotho-fx-overlay";
        fxCanvas.setAttribute("aria-hidden", "true");
        fxCanvas.style.cssText =
          "position:fixed;inset:0;width:100vw;height:100vh;pointer-events:none;z-index:135;";
        document.body.appendChild(fxCanvas);
      }
      fxCtx = fxCanvas.getContext("2d");
    }
    ensureDocOverlayCanvas();
  }

  function ensureDocOverlayCanvas() {
    const appShell = document.getElementById("app-shell");
    if (!appShell || appShell.classList.contains("hidden")) return false;
    if (docWrap && docWrap.isConnected && docCanvas && docCanvas.isConnected && appShell.contains(docWrap)) {
      return true;
    }
    docWrap = document.getElementById("clotho-doc-fx-wrap");
    if (!docWrap) {
      docWrap = document.createElement("div");
      docWrap.id = "clotho-doc-fx-wrap";
      docWrap.setAttribute("aria-hidden", "true");
      docWrap.style.cssText =
        "position:absolute;inset:0;overflow:hidden;pointer-events:none;z-index:40;";
    }
    if (docWrap.parentElement !== appShell) {
      appShell.appendChild(docWrap);
    }
    docCanvas = document.getElementById("clotho-doc-fx");
    if (!docCanvas) {
      docCanvas = document.createElement("canvas");
      docCanvas.id = "clotho-doc-fx";
      docCanvas.setAttribute("aria-hidden", "true");
      docCanvas.style.cssText =
        "position:absolute;left:0;top:0;pointer-events:none;display:block;";
    }
    if (docCanvas.parentElement !== docWrap) {
      docWrap.appendChild(docCanvas);
    }
    docCtx = docCanvas.getContext("2d");
    sizeDocCanvas();
    recenterDocCanvas(true);
    return Boolean(docCtx);
  }

  function sizeDocCanvas() {
    if (!docCanvas || !docCtx || !width || !height) return;
    docHeight = Math.max(height, height + DOC_PAD * 2);
    docDpr = width * docHeight * dpr * dpr > 12000000 ? Math.min(dpr, 1.5) : dpr;
    docCanvas.width = Math.floor(width * docDpr);
    docCanvas.height = Math.floor(docHeight * docDpr);
    docCanvas.style.width = `${width}px`;
    docCanvas.style.height = `${docHeight}px`;
    docCtx.setTransform(docDpr, 0, 0, docDpr, 0, 0);
  }

  function recenterDocCanvas(force = false) {
    if (!docCanvas || !docCanvas.isConnected) return false;
    const scrollY = window.scrollY || window.pageYOffset || 0;
    const nearTop = scrollY < docOriginY + 90 && docOriginY > 0;
    const nearBottom = scrollY + height > docOriginY + docHeight - 90;
    if (force || nearTop || nearBottom) {
      const nextOrigin = Math.max(0, Math.round(scrollY - DOC_PAD));
      if (force || nextOrigin !== docOriginY) {
        docOriginY = nextOrigin;
        docCanvas.style.top = `${docOriginY}px`;
        return true;
      }
    }
    return false;
  }

  function resize() {
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    width = window.innerWidth;
    height = window.innerHeight;
    if (canvas && ctx) {
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
    if (fxCanvas && fxCtx) {
      fxCanvas.width = Math.floor(width * dpr);
      fxCanvas.height = Math.floor(height * dpr);
      fxCanvas.style.width = `${width}px`;
      fxCanvas.style.height = `${height}px`;
      fxCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
    ensureDocOverlayCanvas();
    sizeDocCanvas();
    recenterDocCanvas(true);
    refreshShelves(true);
  }

  /* ---------- Shape Drawing Helpers ---------- */
  function traceSmoothFourStar(c, outerR, waistRatio) {
    const w = outerR * waistRatio;
    c.beginPath();
    c.moveTo(0, -outerR);
    c.quadraticCurveTo(w, -w, outerR, 0);
    c.quadraticCurveTo(w, w, 0, outerR);
    c.quadraticCurveTo(-w, w, -outerR, 0);
    c.quadraticCurveTo(-w, -w, 0, -outerR);
    c.closePath();
  }

  function drawSmoothStar(c, x, y, outerR, alpha, color, points, tilt, dark) {
    c.save();
    c.translate(x, y);
    c.rotate(tilt);

    const haloR = outerR * 1.9;
    const halo = c.createRadialGradient(0, 0, 0, 0, 0, haloR);
    halo.addColorStop(0, color + (dark ? "44" : "30"));
    halo.addColorStop(0.5, color + (dark ? "14" : "0d"));
    halo.addColorStop(1, "rgba(0,0,0,0)");
    c.globalAlpha = alpha;
    c.fillStyle = halo;
    c.beginPath();
    c.arc(0, 0, haloR, 0, Math.PI * 2);
    c.fill();

    if (points === 8) {
      c.save();
      c.rotate(Math.PI / 4);
      c.globalAlpha = alpha * 0.76;
      c.fillStyle = color;
      traceSmoothFourStar(c, outerR * 0.68, 0.22);
      c.fill();
      c.restore();
    }

    c.globalAlpha = alpha;
    c.fillStyle = color;
    traceSmoothFourStar(c, outerR, points === 8 ? 0.2 : 0.18);
    c.fill();

    c.globalAlpha = Math.min(1, alpha * 0.88);
    c.fillStyle = dark ? "#fffcf2" : color;
    c.beginPath();
    c.arc(0, 0, Math.max(0.7, outerR * 0.15), 0, Math.PI * 2);
    c.fill();
    c.restore();
  }

  function drawSnowflake(c, x, y, r, alpha, color, rot, crystal, dark) {
    c.save();
    c.translate(x, y);
    c.rotate(rot);
    c.globalAlpha = alpha;

    if (crystal && r >= 2.6) {
      c.strokeStyle = color;
      c.lineWidth = Math.max(0.85, r * 0.2);
      c.lineCap = "round";
      for (let k = 0; k < 3; k++) {
        c.save();
        c.rotate((k * Math.PI) / 3);
        c.beginPath();
        c.moveTo(-r, 0);
        c.lineTo(r, 0);
        // Tiny crystalline side branches
        const b = r * 0.52;
        const br = r * 0.28;
        c.moveTo(b, 0);
        c.lineTo(b + br * 0.6, -br * 0.7);
        c.moveTo(b, 0);
        c.lineTo(b + br * 0.6, br * 0.7);
        c.moveTo(-b, 0);
        c.lineTo(-b - br * 0.6, -br * 0.7);
        c.moveTo(-b, 0);
        c.lineTo(-b - br * 0.6, br * 0.7);
        c.stroke();
        c.restore();
      }
      c.fillStyle = dark ? "#ffffff" : "#eef6ff";
      c.beginPath();
      c.arc(0, 0, Math.max(0.7, r * 0.22), 0, Math.PI * 2);
      c.fill();
    } else {
      const grad = c.createRadialGradient(0, 0, 0, 0, 0, r * 1.35);
      grad.addColorStop(0, dark ? "#ffffff" : color);
      grad.addColorStop(0.55, color + (dark ? "cc" : "aa"));
      grad.addColorStop(1, "rgba(255,255,255,0)");
      c.fillStyle = grad;
      c.beginPath();
      c.arc(0, 0, r * 1.35, 0, Math.PI * 2);
      c.fill();
    }
    c.restore();
  }

  /* ---------- Interactive Container Shelves & Accumulation ---------- */
  function isDocumentFlowShelf(el) {
    const appShell = document.getElementById("app-shell");
    if (!appShell || appShell.classList.contains("hidden") || !appShell.contains(el)) {
      return false;
    }
    let cur = el;
    while (cur && cur !== appShell && cur !== document.body) {
      const cs = getComputedStyle(cur);
      if (cs.position === "fixed" || cs.position === "sticky") return false;
      if (
        cur !== el &&
        (cs.overflowY === "auto" || cs.overflowY === "scroll") &&
        cur.scrollHeight > cur.clientHeight + 2
      ) {
        return false;
      }
      cur = cur.parentElement;
    }
    return true;
  }

  function getOrCreateShelfRecord(el, binCount, isDocFlow) {
    let record = shelfMap.get(el);
    if (!record) {
      record = {
        bins: new Float32Array(binCount),
        displayBins: new Float32Array(binCount),
        binCount,
        displayOpacity: 0,
        displayBaseH: 0,
        isDocFlow,
      };
      shelfMap.set(el, record);
      return record;
    }
    record.isDocFlow = isDocFlow;
    if (record.binCount !== binCount) {
      const nextBins = new Float32Array(binCount);
      const nextDisp = new Float32Array(binCount);
      const oldN = record.binCount;
      for (let b = 0; b < binCount; b++) {
        const srcIdx = Math.min(oldN - 1, Math.floor((b / binCount) * oldN));
        nextBins[b] = record.bins[srcIdx] || 0;
        nextDisp[b] = record.displayBins[srcIdx] || 0;
      }
      record.bins = nextBins;
      record.displayBins = nextDisp;
      record.binCount = binCount;
    }
    return record;
  }

  function addSnowToBins(rec, binIdx, addH, maxPile) {
    if (!rec || !rec.bins || rec.binCount <= 0) return;
    const weights = [
      [0, 1.0],
      [-1, 0.56],
      [1, 0.56],
      [-2, 0.22],
      [2, 0.22],
    ];
    for (let k = 0; k < weights.length; k++) {
      const idx = binIdx + weights[k][0];
      if (idx >= 0 && idx < rec.binCount) {
        rec.bins[idx] = Math.min(maxPile, rec.bins[idx] + addH * weights[k][1]);
      }
    }
  }

  function removeSnowFromBins(rec, binIdx, subH) {
    if (!rec || !rec.bins || rec.binCount <= 0) return;
    const weights = [
      [0, 1.0],
      [-1, 0.45],
      [1, 0.45],
    ];
    for (let k = 0; k < weights.length; k++) {
      const idx = binIdx + weights[k][0];
      if (idx >= 0 && idx < rec.binCount) {
        rec.bins[idx] = Math.max(0, rec.bins[idx] - subH * weights[k][1]);
      }
    }
  }

  function isElementVisiblyRendered(el) {
    if (!el || !el.isConnected) return false;
    let cur = el;
    let depth = 0;
    while (cur && cur !== document.body && cur !== document.documentElement && depth < 14) {
      const cs = getComputedStyle(cur);
      if (cs.display === "none" || cs.visibility === "hidden" || cs.visibility === "collapse") {
        return false;
      }
      if (parseFloat(cs.opacity) < 0.08) {
        return false;
      }
      // Collapsed drawers/popovers use pointer-events:none on themselves (topbar wrapper has pointer-events:none, so only check el itself)
      if (cur === el && cs.pointerEvents === "none") {
        return false;
      }
      cur = cur.parentElement;
      depth += 1;
    }
    return true;
  }

  function refreshShelves(force = false) {
    const now = performance.now();
    const scrollY = window.scrollY || window.pageYOffset || 0;
    if (!force && now - lastShelfScan < 260 && Math.abs(scrollY - lastScrollScanY) < 160) return;
    lastShelfScan = now;
    lastScrollScanY = scrollY;

    ensureDocOverlayCanvas();

    const modalOverlay = document.getElementById("modal-overlay");
    const modalOpen = modalOverlay && !modalOverlay.classList.contains("hidden");
    const selector = modalOpen ? ".modal-dialog" : SHELF_SELECTOR;
    const nodes = document.querySelectorAll(selector);
    const seen = new Set();
    const next = [];

    const considerEl = (el) => {
      if (!el || !el.isConnected || seen.has(el)) return;
      seen.add(el);
      const csPos = el.offsetParent ? "" : getComputedStyle(el).position;
      if (!el.offsetParent && csPos !== "fixed") return;
      if (!isElementVisiblyRendered(el)) return;
      const rect = el.getBoundingClientRect();
      if (rect.width < 64 || rect.height < 28) return;
      if (rect.right < 12 || rect.left > width - 12) return;

      const isDocFlow = Boolean(docCtx) && isDocumentFlowShelf(el);
      const padY = isDocFlow ? DOC_PAD : 16;
      if (rect.top < -padY || rect.top > height + padY) return;

      const inset = Math.min(14, rect.width * 0.12);
      const left = Math.max(0, rect.left + inset);
      const right = Math.min(width, rect.right - inset);
      const span = right - left;
      if (span < 32) return;

      const binCount = Math.max(3, Math.ceil(span / BIN_W));
      const record = getOrCreateShelfRecord(el, binCount, isDocFlow);
      next.push({
        el,
        left,
        right,
        top: rect.top,
        width: span,
        bins: record.bins,
        record,
        binCount,
        isDocFlow,
        rect,
        docLeft: left,
        docRight: right,
        docTop: rect.top,
      });
    };

    for (let i = 0; i < nodes.length; i++) {
      considerEl(nodes[i]);
    }
    // Keep any connected & visible container that still holds settled particles within buffer range;
    // prune settled particles whose container became hidden (e.g. collapsed mobile drafts drawer!)
    for (let i = settled.length - 1; i >= 0; i--) {
      const pEl = settled[i].el;
      if (!isElementVisiblyRendered(pEl)) {
        const rec = shelfMap.get(pEl);
        if (rec) {
          rec.bins.fill(0);
          rec.displayBins.fill(0);
          rec.displayOpacity = 0;
          rec.displayBaseH = 0;
        }
        settled.splice(i, 1);
        continue;
      }
      considerEl(pEl);
    }

    shelves = next;
  }

  function syncShelfRects() {
    const frameRects = new Map();
    const docRect =
      docCanvas && docCanvas.isConnected ? docCanvas.getBoundingClientRect() : null;

    for (let i = shelves.length - 1; i >= 0; i--) {
      const sh = shelves[i];
      if (!sh.el || !sh.el.isConnected) {
        shelves.splice(i, 1);
        continue;
      }
      if (!isElementVisiblyRendered(sh.el)) {
        sh.hidden = true;
        if (sh.record) {
          sh.record.bins.fill(0);
          sh.record.displayBins.fill(0);
          sh.record.displayOpacity = 0;
          sh.record.displayBaseH = 0;
        }
        continue;
      }
      const rect = sh.el.getBoundingClientRect();
      frameRects.set(sh.el, rect);
      sh.rect = rect;
      if (rect.width < 32 || rect.height < 16) {
        sh.hidden = true;
        continue;
      }
      sh.hidden = false;
      const inset = Math.min(14, rect.width * 0.12);
      const left = Math.max(0, rect.left + inset);
      const right = Math.min(width, rect.right - inset);
      sh.left = left;
      sh.right = right;
      sh.top = rect.top;
      sh.width = Math.max(0, right - left);
      if (sh.isDocFlow && docRect) {
        sh.docLeft = left - docRect.left;
        sh.docRight = right - docRect.left;
        sh.docTop = rect.top - docRect.top;
      } else {
        sh.docLeft = left;
        sh.docRight = right;
        sh.docTop = rect.top;
      }
    }
    return { frameRects, docRect };
  }

  function drawSnowbankRidge(targetCtx, left, right, topY, rec, dark) {
    if (!rec || rec.displayOpacity <= 0.004) return;
    const n = rec.binCount;
    if (n <= 0 || right - left < 16) return;

    let maxH = rec.displayBaseH;
    for (let b = 0; b < n; b++) {
      if (rec.displayBaseH + rec.displayBins[b] > maxH) {
        maxH = rec.displayBaseH + rec.displayBins[b];
      }
    }
    if (maxH <= 0.08) return;

    const span = right - left;
    const pts = [];
    for (let b = 0; b < n; b++) {
      const edgeT = Math.min(1, Math.min(b + 0.65, n - 0.35 - b) / 1.9);
      const smoothEdge = edgeT * edgeT * (3 - 2 * edgeT);
      const h = (rec.displayBaseH + rec.displayBins[b] * 0.82) * smoothEdge;
      const x = left + ((b + 0.5) / n) * span;
      pts.push({ x, y: topY - h });
    }

    targetCtx.save();
    targetCtx.globalAlpha = Math.max(0, Math.min(1, rec.displayOpacity));

    // Trace one continuous C1-smooth quadratic snowbank curve with gently tapered ends
    const traceRidgeTop = () => {
      targetCtx.moveTo(left, topY + 0.6);
      targetCtx.quadraticCurveTo(
        left + (pts[0].x - left) * 0.5,
        pts[0].y,
        pts[0].x,
        pts[0].y
      );
      for (let i = 0; i < pts.length - 1; i++) {
        const cur = pts[i];
        const nxt = pts[i + 1];
        const midX = (cur.x + nxt.x) * 0.5;
        const midY = (cur.y + nxt.y) * 0.5;
        targetCtx.quadraticCurveTo(cur.x, cur.y, midX, midY);
      }
      const last = pts[pts.length - 1];
      targetCtx.quadraticCurveTo(
        last.x + (right - last.x) * 0.5,
        last.y,
        right,
        topY + 0.6
      );
    };

    targetCtx.beginPath();
    traceRidgeTop();
    targetCtx.lineTo(right, topY + 1.0);
    targetCtx.lineTo(left, topY + 1.0);
    targetCtx.closePath();

    if (dark) {
      const whiteness = Math.min(1, rec.displayOpacity);
      const rVal = Math.round(236 + whiteness * 19);
      const gVal = Math.round(244 + whiteness * 11);
      targetCtx.fillStyle = `rgb(${rVal}, ${gVal}, 255)`;
      targetCtx.fill();
    } else {
      targetCtx.fillStyle = "#ffffff";
      targetCtx.fill();
      targetCtx.beginPath();
      traceRidgeTop();
      targetCtx.strokeStyle = "rgba(148, 184, 224, 0.52)";
      targetCtx.lineWidth = 0.9;
      targetCtx.stroke();
    }
    targetCtx.restore();
  }

  function spawnForegroundParticle() {
    const isSnow = mode === "snow";
    const maxFalling = isSnow ? 42 : 22;
    if (fgFalling.length >= maxFalling) return;

    const palette = isSnow ? (isDark() ? SNOW_DARK : SNOW_LIGHT) : (isDark() ? STAR_GOLD_DARK : STAR_GOLD_LIGHT);
    // Snowflakes span from crisp 1.0px micro-snow up to max 4.6px crystal flakes
    const snowSize = 1.0 + Math.pow(Math.random(), 1.5) * 3.6;
    fgFalling.push({
      x: Math.random() * width,
      y: -10 - Math.random() * 26,
      vx: isSnow ? (Math.random() - 0.5) * 0.35 : (Math.random() - 0.5) * 0.3,
      vy: isSnow ? 0.52 + Math.random() * 0.68 : 0.72 + Math.random() * 0.65,
      size: isSnow ? snowSize : 2.3 + Math.random() * 2.1,
      rot: Math.random() * Math.PI * 2,
      rotSpeed: (Math.random() - 0.5) * (isSnow ? 0.025 : 0.04),
      phase: Math.random() * Math.PI * 2,
      crystal: isSnow && snowSize >= 2.3 && Math.random() > 0.4,
      color: palette[Math.floor(Math.random() * palette.length)],
      alpha: isSnow ? 0.78 + Math.random() * 0.22 : 0.68 + Math.random() * 0.28,
      ignoreShelfEl: null,
    });
  }

  function spawnSlidingFromShelf(x, y, shelf, size, color, crystal, initialVx = 0, initialVy = 0) {
    const isSnow = mode === "snow";
    // Nudge slightly toward nearest shelf edge or gently downward
    const dir = initialVx !== 0 ? Math.sign(initialVx) : (x - shelf.left < shelf.right - x ? -1 : 1);
    sliding.push({
      mode,
      x,
      y: y + 1.5,
      vx: isSnow ? dir * (0.25 + Math.random() * 0.45) : dir * (0.65 + Math.random() * 1.15),
      vy: isSnow ? Math.max(0.2, initialVy) : Math.max(0.85, initialVy),
      size,
      color,
      crystal,
      rot: Math.random() * Math.PI * 2,
      rotSpeed: (Math.random() - 0.5) * (isSnow ? 0.03 : 0.09),
      phase: Math.random() * Math.PI * 2,
      life: 0,
      maxLife: isSnow ? 220 + Math.random() * 90 : 95 + Math.random() * 45,
      trail: [{ x, y }],
    });
  }

  function triggerTypingShake(activeEl) {
    if (isMotionPaused()) return;
    const now = performance.now();
    if (now - lastTypingPulse < 40) return;
    lastTypingPulse = now;
    activeTypingUntil = now + 2200;

    let focusX = width * 0.5;
    let focusY = height * 0.45;
    let focusEl = null;
    if (activeEl && typeof activeEl.getBoundingClientRect === "function") {
      const r = activeEl.getBoundingClientRect();
      if (r.width > 0 || r.height > 0) {
        focusX = r.left + r.width * 0.5;
        focusY = r.top + r.height * 0.5;
        focusEl = activeEl.closest ? activeEl.closest(SHELF_SELECTOR) : null;
      }
    }
    activeTypingShelfEl = focusEl;
    if (!settled.length) return;

    const isSnow = mode === "snow";
    for (let i = settled.length - 1; i >= 0; i--) {
      const p = settled[i];
      if (!p.el || !p.el.isConnected) {
        settled.splice(i, 1);
        continue;
      }
      const rect = p.el.getBoundingClientRect();
      const px = rect.left + p.offsetX;
      const py = rect.top - p.restLift + p.yOffset;
      const dist = Math.hypot(px - focusX, py - focusY);
      const isSameContainer = focusEl && p.el === focusEl;
      const proximity = isSameContainer ? 1.4 : Math.max(0.42, 1.15 - dist / 560);

      // Lateral directional hop: biased toward nearest container edge so continuous typing visibly hops particles off!
      const edgeDir = p.offsetX < rect.width * 0.5 ? -1 : 1;
      const lateralDir = Math.random() < 0.72 ? edgeDir : -edgeDir;
      const hopPower = (1.9 + Math.random() * 2.2) * proximity;
      const lateralSpeed = (1.1 + Math.random() * 2.1) * proximity * lateralDir;
      p.vy = -hopPower;
      p.vx = lateralSpeed;

      // Also gradually thin the snowbank under hopped particles & shake loose top particles
      const rec = shelfMap.get(p.el);
      const detachChance = (isSameContainer ? 0.24 : 0.11) * (p.restLift > 2.0 ? 1.35 : 0.85);
      if (Math.random() < detachChance && sliding.length < 85) {
        if (rec && p.binIdx >= 0 && p.binIdx < rec.bins.length) {
          removeSnowFromBins(rec, p.binIdx, Math.max(1.1, p.size * 0.62));
        }
        settled.splice(i, 1);
        spawnSlidingFromShelf(
          px,
          py,
          { left: rect.left, right: rect.right },
          p.size,
          p.color,
          p.crystal,
          lateralSpeed * 0.75,
          isSnow ? 0.22 : 0.95
        );
      } else if (rec && p.binIdx >= 0 && p.binIdx < rec.bins.length) {
        // Slightly compact/scatter bin height on every hop so continuous typing visibly thins the ridge
        removeSnowFromBins(rec, p.binIdx, isSameContainer ? 0.24 : 0.1);
      }
    }
  }

  function spawnMeteor(now) {
    const fromTop = Math.random() > 0.25;
    const startX = fromTop ? width * (0.12 + Math.random() * 0.85) : width * (0.72 + Math.random() * 0.28);
    const startY = fromTop ? -12 + Math.random() * (height * 0.26) : height * (0.08 + Math.random() * 0.38);
    const goLeft = Math.random() > 0.35;
    const angle = goLeft ? Math.PI * (0.72 + Math.random() * 0.12) : Math.PI * (0.16 + Math.random() * 0.12);
    const speed = 5.2 + Math.random() * 3.8;
    meteors.push({
      x: startX,
      y: startY,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed,
      len: 76 + Math.random() * 68,
      life: 0,
      maxLife: 54 + Math.random() * 34,
      headSize: 3.3 + Math.random() * 2.1,
    });
    const baseGap = 1550 - completionRatio * 450;
    nextMeteorAt = now + baseGap + Math.random() * 1150;
  }

  function drawBackgroundStars(now, t, dark) {
    const palette = dark ? STAR_GOLD_DARK : STAR_GOLD_LIGHT;
    // Keep particle canvas transparent so html/body theme background crossfades smoothly in sync
    ctx.clearRect(0, 0, width, height);

    // Ambient micro stars
    ctx.save();
    for (let i = 0; i < ambientStars.length; i++) {
      const s = ambientStars[i];
      const sx = s.x * width - smoothNormX * 14 * s.depth;
      const sy = s.y * height - smoothNormY * 14 * s.depth;
      const tw = 0.35 + 0.65 * (0.5 + 0.5 * Math.sin(t * s.speed + s.phase));
      ctx.globalAlpha = dark ? tw * 0.28 : tw * 0.24;
      ctx.fillStyle = palette[s.colorIdx];
      if (s.isMiniStar) {
        ctx.save();
        ctx.translate(sx, sy);
        traceSmoothFourStar(ctx, s.r * 1.45, 0.22);
        ctx.fill();
        ctx.restore();
      } else {
        ctx.beginPath();
        ctx.arc(sx, sy, s.r * 0.55, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.restore();

    // Completion-driven bright stars
    const litPositions = [];
    for (let i = 0; i < brightStars.length; i++) {
      const s = brightStars[i];
      const desired = i < targetBrightCount ? 1 : 0;
      s.currentAlpha += (desired - s.currentAlpha) * 0.045;
      if (s.currentAlpha < 0.015) continue;

      let sx = s.x * width - smoothNormX * 32 * s.depth;
      let sy = s.y * height - smoothNormY * 32 * s.depth;
      let boost = 0;

      if (pointerActive) {
        const dx = sx - mouseX;
        const dy = sy - mouseY;
        const dist = Math.hypot(dx, dy);
        if (dist < 175) {
          const proximity = 1 - dist / 175;
          boost = proximity;
          sx += (dx / (dist + 1)) * proximity * 7 * s.depth;
          sy += (dy / (dist + 1)) * proximity * 7 * s.depth;
        }
      }

      const breathe = 0.88 + 0.16 * Math.sin(t * s.speed + s.phase);
      const twinkle = 0.66 + 0.34 * Math.sin(t * s.speed + s.phase);
      const alpha = Math.min(1, s.currentAlpha * (dark ? twinkle * 0.9 + boost * 0.3 : twinkle * 0.7 + boost * 0.3));
      const outerR = s.size * breathe * (1 + boost * 0.28);
      const color = palette[s.colorIdx];
      const slowTilt = s.tilt + Math.sin(t * 0.35 + s.phase) * 0.06;

      litPositions.push({ x: sx, y: sy, alpha, boost });
      drawSmoothStar(ctx, sx, sy, outerR, alpha, color, s.points, slowTilt, dark);
    }

    // Hover constellations
    if (pointerActive && litPositions.length) {
      ctx.save();
      ctx.lineWidth = 0.65;
      for (let i = 0; i < litPositions.length; i++) {
        const a = litPositions[i];
        if (a.boost <= 0.06) continue;
        ctx.strokeStyle = dark
          ? `rgba(255, 255, 255, ${(a.boost * 0.18 * a.alpha).toFixed(3)})`
          : `rgba(55, 53, 47, ${(a.boost * 0.14 * a.alpha).toFixed(3)})`;
        ctx.beginPath();
        ctx.moveTo(mouseX, mouseY);
        ctx.lineTo(a.x, a.y);
        ctx.stroke();

        for (let j = i + 1; j < litPositions.length; j++) {
          const b = litPositions[j];
          if (b.boost <= 0.06) continue;
          const d = Math.hypot(a.x - b.x, a.y - b.y);
          if (d < 130) {
            const lineA = (1 - d / 130) * Math.min(a.alpha, b.alpha) * (dark ? 0.16 : 0.12);
            ctx.strokeStyle = dark
              ? `rgba(255, 255, 255, ${lineA.toFixed(3)})`
              : `rgba(55, 53, 47, ${lineA.toFixed(3)})`;
            ctx.beginPath();
            ctx.moveTo(a.x, a.y);
            ctx.lineTo(b.x, b.y);
            ctx.stroke();
          }
        }
      }
      ctx.restore();
    }

    // Shooting stars
    if (now >= nextMeteorAt && meteors.length < 3) {
      spawnMeteor(now);
    }
    if (meteors.length) {
      ctx.save();
      ctx.lineCap = "round";
      for (let i = meteors.length - 1; i >= 0; i--) {
        const m = meteors[i];
        m.x += m.vx;
        m.y += m.vy;
        m.life += 1;
        if (m.life >= m.maxLife || m.x < -160 || m.x > width + 160 || m.y > height + 160) {
          meteors.splice(i, 1);
          continue;
        }
        const progress = m.life / m.maxLife;
        const fade = Math.sin(progress * Math.PI);
        const alpha = fade * (dark ? 0.72 : 0.52);
        const speed = Math.hypot(m.vx, m.vy) || 1;
        const tx = m.x - (m.vx / speed) * m.len;
        const ty = m.y - (m.vy / speed) * m.len;

        const coreGrad = ctx.createLinearGradient(m.x, m.y, tx, ty);
        coreGrad.addColorStop(
          0,
          dark ? `rgba(232, 209, 155, ${alpha.toFixed(3)})` : `rgba(181, 147, 72, ${alpha.toFixed(3)})`
        );
        coreGrad.addColorStop(
          0.4,
          dark ? `rgba(255, 255, 255, ${(alpha * 0.28).toFixed(3)})` : `rgba(80, 78, 72, ${(alpha * 0.2).toFixed(3)})`
        );
        coreGrad.addColorStop(1, "rgba(0,0,0,0)");
        ctx.strokeStyle = coreGrad;
        ctx.lineWidth = 1.25;
        ctx.beginPath();
        ctx.moveTo(m.x, m.y);
        ctx.lineTo(tx, ty);
        ctx.stroke();

        drawSmoothStar(ctx, m.x, m.y, m.headSize, alpha * 0.95, dark ? "#e8d19b" : "#b89348", 4, 0, dark);
      }
      ctx.restore();
    }
  }

  function drawBackgroundSnow(t, dark) {
    // Keep snow canvas transparent so html/body theme background crossfades smoothly in sync
    ctx.clearRect(0, 0, width, height);

    const palette = dark ? SNOW_DARK : SNOW_LIGHT;
    for (let i = 0; i < bgSnowflakes.length; i++) {
      const f = bgSnowflakes[i];
      const wind = Math.sin(t * f.swaySpeed + f.phase) * f.swayAmp + smoothNormX * 0.35 * f.depth;
      f.x += wind;
      f.y += f.vy;
      f.rot += f.rotSpeed;

      if (f.y > height + 14) {
        f.y = -12;
        f.x = Math.random() * width;
      }
      if (f.x < -14) f.x = width + 12;
      if (f.x > width + 14) f.x = -12;

      const alpha = dark ? 0.32 + f.depth * 0.56 : 0.28 + f.depth * 0.45;
      drawSnowflake(ctx, f.x, f.y, f.r, alpha, palette[f.colorIdx], f.rot, f.crystal, dark);
    }
  }

  function renderAnchoredLayers(frameRects, docRect, t, dark) {
    const isSnow = mode === "snow";
    const maxPile = isSnow ? MAX_PILE_SNOW : MAX_PILE_STARS;

    // 1. Draw smooth snowbanks (doc-flow shelves on GPU-scrolled docCtx, fixed shelves on fxCtx)
    if (isSnow && shelves.length) {
      for (let sIdx = 0; sIdx < shelves.length; sIdx++) {
        const sh = shelves[sIdx];
        if (sh.hidden || !sh.record) continue;
        if (sh.isDocFlow && docCtx && docRect) {
          if (sh.docTop < -30 || sh.docTop > docHeight + 30) continue;
          drawSnowbankRidge(docCtx, sh.docLeft, sh.docRight, sh.docTop, sh.record, dark);
        } else {
          if (sh.top < -24 || sh.top > height + 24) continue;
          drawSnowbankRidge(fxCtx, sh.left, sh.right, sh.top, sh.record, dark);
        }
      }
    }

    // 2. Draw settled particles onto their matching layer (docCtx for scrolling cards -> 0ms scroll lag!)
    for (let i = 0; i < settled.length; i++) {
      const p = settled[i];
      if (!p.el || !p.el.isConnected) continue;
      let rect = frameRects.get(p.el);
      if (!rect) {
        if (!isElementVisiblyRendered(p.el)) continue;
        rect = p.el.getBoundingClientRect();
        frameRects.set(p.el, rect);
      }
      if (rect.width < 30) continue;

      const rec = shelfMap.get(p.el);
      const useDocLayer = Boolean(rec && rec.isDocFlow && docCtx && docRect);
      const visualLift =
        isSnow && rec
          ? Math.min(
              maxPile,
              Math.min(
                p.restLift,
                rec.displayBaseH + ((rec.displayBins && rec.displayBins[p.binIdx]) || 0) * 0.85 + 0.55
              )
            )
          : p.restLift;

      if (useDocLayer) {
        const px = rect.left - docRect.left + p.offsetX;
        const py = rect.top - docRect.top - visualLift + p.yOffset;
        if (py < -28 || py > docHeight + 28) continue;
        if (isSnow) {
          drawSnowflake(docCtx, px, py, p.size * 0.88, p.alpha * 0.92, p.color, p.rot, p.crystal, dark);
        } else {
          const tw = 0.72 + 0.28 * Math.sin(t * 2.4 + p.phase);
          drawSmoothStar(docCtx, px, py, p.size * 0.95, p.alpha * tw, p.color, 4, p.rot, dark);
        }
      } else {
        if (rect.top < -24 || rect.top > height + 24) continue;
        const px = rect.left + p.offsetX;
        const py = rect.top - visualLift + p.yOffset;
        if (isSnow) {
          drawSnowflake(fxCtx, px, py, p.size * 0.88, p.alpha * 0.92, p.color, p.rot, p.crystal, dark);
        } else {
          const tw = 0.72 + 0.28 * Math.sin(t * 2.4 + p.phase);
          drawSmoothStar(fxCtx, px, py, p.size * 0.95, p.alpha * tw, p.color, 4, p.rot, dark);
        }
      }
    }
  }

  function repaintOnScrollSync(recenteredDoc) {
    if (!fxCtx) return;
    const { frameRects, docRect } = syncShelfRects();
    const dark = isDark();
    if (docCtx && recenteredDoc) {
      docCtx.clearRect(0, 0, width, docHeight);
    }
    fxCtx.clearRect(0, 0, width, height);
    // Repaint fixed/inner-scrolled shelves (and doc layer if it recentered) immediately with zero lag
    if (recenteredDoc) {
      renderAnchoredLayers(frameRects, docRect, lastRenderT, dark);
    } else {
      const isSnow = mode === "snow";
      const maxPile = isSnow ? MAX_PILE_SNOW : MAX_PILE_STARS;
      if (isSnow) {
        for (let sIdx = 0; sIdx < shelves.length; sIdx++) {
          const sh = shelves[sIdx];
          if (sh.hidden || sh.isDocFlow || !sh.record) continue;
          if (sh.top < -24 || sh.top > height + 24) continue;
          drawSnowbankRidge(fxCtx, sh.left, sh.right, sh.top, sh.record, dark);
        }
      }
      for (let i = 0; i < settled.length; i++) {
        const p = settled[i];
        if (!p.el || !p.el.isConnected) continue;
        const rec = shelfMap.get(p.el);
        if (rec && rec.isDocFlow && docCtx) continue;
        const rect = frameRects.get(p.el) || p.el.getBoundingClientRect();
        if (rect.width < 30 || rect.top < -24 || rect.top > height + 24) continue;
        const visualLift =
          isSnow && rec
            ? Math.min(maxPile, Math.min(p.restLift, rec.displayBaseH + ((rec.displayBins && rec.displayBins[p.binIdx]) || 0) * 0.85 + 0.55))
            : p.restLift;
        const px = rect.left + p.offsetX;
        const py = rect.top - visualLift + p.yOffset;
        if (isSnow) {
          drawSnowflake(fxCtx, px, py, p.size * 0.88, p.alpha * 0.92, p.color, p.rot, p.crystal, dark);
        } else {
          const tw = 0.72 + 0.28 * Math.sin(lastRenderT * 2.4 + p.phase);
          drawSmoothStar(fxCtx, px, py, p.size * 0.95, p.alpha * tw, p.color, 4, p.rot, dark);
        }
      }
    }
    // Re-draw airborne falling & sliding particles on fxCtx so they don't blink during scroll
    const isSnow = mode === "snow";
    for (let i = 0; i < fgFalling.length; i++) {
      const p = fgFalling[i];
      if (isSnow) {
        drawSnowflake(fxCtx, p.x, p.y, p.size, p.alpha, p.color, p.rot, p.crystal, dark);
      } else {
        drawSmoothStar(fxCtx, p.x, p.y, p.size, p.alpha, p.color, 4, p.rot, dark);
      }
    }
  }

  function handleScrollEvent(e) {
    const recentered = recenterDocCanvas(false);
    const scrollY = window.scrollY || window.pageYOffset || 0;
    if (Math.abs(scrollY - lastScrollScanY) > 160) {
      refreshShelves(true);
    }
    const isWindowScroll =
      !e ||
      e.target === document ||
      e.target === window ||
      e.target === document.documentElement ||
      e.target === document.body;
    // Document-flow cards move on GPU compositor via docCanvas; repaint immediately if recentered or inner scroll
    if (recentered || !isWindowScroll) {
      repaintOnScrollSync(recentered);
    }
  }

  function drawForegroundPhysics(now, t, dark) {
    if (!fxCtx) return;
    lastRenderT = t;
    const dtMs = lastPhysicsNow ? Math.min(48, Math.max(4, now - lastPhysicsNow)) : 16.67;
    lastPhysicsNow = now;
    const dtScale = dtMs / 16.67;

    ensureDocOverlayCanvas();
    recenterDocCanvas(false);
    refreshShelves(false);
    const { frameRects, docRect } = syncShelfRects();

    fxCtx.clearRect(0, 0, width, height);
    if (docCtx) {
      docCtx.clearRect(0, 0, width, docHeight);
    }

    const isSnow = mode === "snow";
    const maxPile = isSnow ? MAX_PILE_SNOW : MAX_PILE_STARS;
    const spawnGap = isSnow ? 150 : 280;
    if (now - lastFgSpawn >= spawnGap) {
      lastFgSpawn = now;
      spawnForegroundParticle();
    }

    // 1. Update & draw foreground falling particles -> settle on visible shelves or overflow!
    for (let i = fgFalling.length - 1; i >= 0; i--) {
      const p = fgFalling[i];
      const prevY = p.y;
      if (isSnow) {
        p.x += p.vx + Math.sin(t * 1.9 + p.phase) * 0.48;
      } else {
        p.x += p.vx + Math.sin(t * 1.1 + p.phase) * 0.16;
      }
      p.y += p.vy;
      p.rot += p.rotSpeed;

      if (p.y > height + 20 || p.x < -30 || p.x > width + 30) {
        fgFalling.splice(i, 1);
        continue;
      }

      // Check shelf top collision (only shelves currently inside viewport)
      let landed = false;
      for (let sIdx = 0; sIdx < shelves.length; sIdx++) {
        const sh = shelves[sIdx];
        if (sh.hidden || sh.el === p.ignoreShelfEl) continue;
        if (sh.top < 4 || sh.top > height - 10) continue;
        if (p.x < sh.left || p.x > sh.right) continue;
        const binIdx = Math.min(sh.binCount - 1, Math.max(0, Math.floor((p.x - sh.left) / BIN_W)));
        const pileH = sh.bins[binIdx];
        const surfaceY = sh.top - (isSnow ? (sh.record ? sh.record.displayBaseH + sh.record.displayBins[binIdx] * 0.8 : pileH) : pileH);

        if (prevY <= surfaceY + 2 && p.y >= surfaceY - 1.5) {
          // While actively typing, slow down re-accumulation on the active shelf so user sees snow/stars gradually clear
          const isTypingCooling = now < activeTypingUntil && (sh.el === activeTypingShelfEl || Math.random() < 0.65);
          if (pileH >= maxPile || settled.length >= MAX_SETTLED_TOTAL || isTypingCooling) {
            // Overflow or vibrating shelf -> free-fall slide off (stars with comet tail / snow slow flutter)
            spawnSlidingFromShelf(p.x, surfaceY, sh, p.size, p.color, p.crystal, p.vx, isSnow ? 0.25 : 0.95);
            fgFalling.splice(i, 1);
            landed = true;
            break;
          } else {
            // Settle softly on top edge of container; snowbanks swell smoothly over time!
            const addH = isSnow ? Math.max(0.55, p.size * 0.42) : 1.35 + Math.random() * 0.7;
            const restLift = Math.min(maxPile, pileH + addH * 0.45);
            if (isSnow && sh.record) {
              addSnowToBins(sh.record, binIdx, addH, maxPile);
            } else {
              sh.bins[binIdx] = Math.min(maxPile, pileH + addH);
            }
            const rect = sh.rect || sh.el.getBoundingClientRect();
            settled.push({
              el: sh.el,
              offsetX: p.x - rect.left,
              restLift,
              yOffset: 0,
              vy: 0,
              vx: 0,
              size: p.size,
              rot: p.rot,
              color: p.color,
              crystal: p.crystal,
              alpha: p.alpha,
              phase: p.phase,
              binIdx,
              bornAt: now,
            });
            fgFalling.splice(i, 1);
            landed = true;
            break;
          }
        }
      }
      if (landed) continue;

      if (isSnow) {
        drawSnowflake(fxCtx, p.x, p.y, p.size, p.alpha, p.color, p.rot, p.crystal, dark);
      } else {
        drawSmoothStar(fxCtx, p.x, p.y, p.size, p.alpha, p.color, 4, p.rot, dark);
      }
    }

    // 2. Update settled particles' hop physics + count current snowflakes per container
    const settledCountMap = new Map();
    for (let i = settled.length - 1; i >= 0; i--) {
      const p = settled[i];
      if (!p.el || !p.el.isConnected) {
        settled.splice(i, 1);
        continue;
      }

      if (p.vy !== 0 || p.yOffset < 0 || Math.abs(p.vx) > 0.04) {
        let rect = frameRects.get(p.el);
        if (!rect) {
          rect = p.el.getBoundingClientRect();
          frameRects.set(p.el, rect);
        }
        p.yOffset += p.vy;
        p.vy += isSnow ? 0.16 : 0.25;
        p.offsetX += p.vx;
        p.vx *= 0.94; // preserve visible horizontal hop arc!

        // If particle hops past the left or right edge of the container -> fall off smoothly!
        if (p.offsetX < 3 || p.offsetX > rect.width - 3) {
          const rec = shelfMap.get(p.el);
          if (rec && p.binIdx >= 0 && p.binIdx < rec.bins.length) {
            removeSnowFromBins(rec, p.binIdx, Math.max(0.95, p.size * 0.55));
          }
          const pxEdge = rect.left + p.offsetX;
          const pyEdge = rect.top - p.restLift + p.yOffset;
          settled.splice(i, 1);
          spawnSlidingFromShelf(
            pxEdge,
            pyEdge,
            { left: rect.left, right: rect.right },
            p.size,
            p.color,
            p.crystal,
            p.vx,
            isSnow ? 0.25 : Math.max(0.9, p.vy)
          );
          continue;
        }

        if (p.yOffset >= 0) {
          p.yOffset = 0;
          const rec = shelfMap.get(p.el);
          const inset = Math.min(14, rect.width * 0.12);
          if (rec && rec.binCount > 0) {
            const newBin = Math.min(rec.binCount - 1, Math.max(0, Math.floor((p.offsetX - inset) / BIN_W)));
            if (newBin !== p.binIdx && p.binIdx >= 0 && p.binIdx < rec.bins.length) {
              const shiftH = Math.min(rec.bins[p.binIdx], Math.max(0.6, p.size * 0.45));
              rec.bins[p.binIdx] = Math.max(0, rec.bins[p.binIdx] - shiftH);
              rec.bins[newBin] = Math.min(maxPile, rec.bins[newBin] + shiftH * 0.8);
              p.binIdx = newBin;
            }
          }
          if (Math.abs(p.vy) > 1.1) {
            p.vy = -p.vy * 0.34;
          } else {
            p.vy = 0;
            p.vx *= 0.5;
          }
        }
      }

      settledCountMap.set(p.el, (settledCountMap.get(p.el) || 0) + 1);
    }

    // 3. Smoothly ease snowbank height & 9-step transparency (90% -> 80% -> ... -> 0% transparent)
    if (isSnow && shelves.length) {
      const easeRate = 1 - Math.pow(1 - 0.045, dtScale);
      for (let sIdx = 0; sIdx < shelves.length; sIdx++) {
        const sh = shelves[sIdx];
        const rec = sh.record;
        if (!rec) continue;
        const flakeCount = settledCountMap.get(sh.el) || 0;
        // 0 flakes -> hidden; 1 flake -> 90% transparent (opacity 0.10), then 9 equal steps to 0% transparent (opacity 1.00) at 10+ flakes
        const targetOpacity =
          flakeCount <= 0 ? 0 : Math.min(1, 0.1 + Math.min(9, flakeCount - 1) * 0.1);
        rec.displayOpacity += (targetOpacity - rec.displayOpacity) * easeRate;
        if (targetOpacity === 0 && rec.displayOpacity < 0.004) rec.displayOpacity = 0;

        const targetBaseH =
          flakeCount > 0 ? Math.min(2.6, 0.85 + Math.min(10, flakeCount) * 0.175) : 0;
        rec.displayBaseH += (targetBaseH - rec.displayBaseH) * easeRate;
        if (targetBaseH === 0 && rec.displayBaseH < 0.02) rec.displayBaseH = 0;

        for (let b = 0; b < rec.binCount; b++) {
          const targetH = flakeCount > 0 ? rec.bins[b] : 0;
          rec.displayBins[b] += (targetH - rec.displayBins[b]) * easeRate;
          if (targetH === 0 && rec.displayBins[b] < 0.02) rec.displayBins[b] = 0;
        }
      }
    }

    // 4. Render snowbanks & settled stars/snowflakes on their zero-lag canvas layers
    renderAnchoredLayers(frameRects, docRect, t, dark);

    // 5. Update & draw overflowing/shaken-off sliding particles!
    for (let i = sliding.length - 1; i >= 0; i--) {
      const s = sliding[i];
      s.life += 1;
      if (s.mode === "stars") {
        // Star free-fall: smooth gravity acceleration + glowing golden comet tail
        s.vy += 0.22;
        s.vx *= 0.99;
        s.x += s.vx;
        s.y += s.vy;
        s.rot += s.rotSpeed;
        s.trail.push({ x: s.x, y: s.y });
        if (s.trail.length > 12) s.trail.shift();

        if (s.life >= s.maxLife || s.y > height + 30) {
          sliding.splice(i, 1);
          continue;
        }
        const fade = Math.max(0, 1 - s.life / s.maxLife);
        // Draw glowing comet tail
        if (s.trail.length > 1) {
          fxCtx.save();
          fxCtx.lineCap = "round";
          for (let k = 1; k < s.trail.length; k++) {
            const frac = k / s.trail.length;
            const prev = s.trail[k - 1];
            const cur = s.trail[k];
            fxCtx.strokeStyle = dark
              ? `rgba(236, 212, 152, ${(frac * fade * 0.72).toFixed(3)})`
              : `rgba(186, 148, 70, ${(frac * fade * 0.6).toFixed(3)})`;
            fxCtx.lineWidth = Math.max(0.6, frac * s.size * 0.78);
            fxCtx.beginPath();
            fxCtx.moveTo(prev.x, prev.y);
            fxCtx.lineTo(cur.x, cur.y);
            fxCtx.stroke();
          }
          fxCtx.restore();
        }
        drawSmoothStar(fxCtx, s.x, s.y, s.size * 1.05, fade * 0.95, s.color, 4, s.rot, dark);
      } else {
        // Snow free-fall: gentle air-drag slow terminal velocity + leisurely flutter sway
        s.vy = Math.min(1.02, s.vy + 0.022);
        s.vx *= 0.96;
        s.x += s.vx + Math.sin(t * 2.5 + s.phase) * 0.62;
        s.y += s.vy;
        s.rot += s.rotSpeed;

        if (s.life >= s.maxLife || s.y > height + 24) {
          sliding.splice(i, 1);
          continue;
        }
        const fade = Math.max(0, 1 - Math.pow(s.life / s.maxLife, 2));
        drawSnowflake(fxCtx, s.x, s.y, s.size * 1.04, fade * 0.9, s.color, s.rot, s.crystal, dark);
      }
    }
  }

  function drawFrame(now) {
    if (!ctx || width === 0 || height === 0) {
      rafId = requestAnimationFrame(drawFrame);
      return;
    }

    const t = now * 0.001;
    const dark = isDark();

    mouseX += (targetMouseX - mouseX) * 0.085;
    mouseY += (targetMouseY - mouseY) * 0.085;
    smoothNormX += (normX - smoothNormX) * 0.055;
    smoothNormY += (normY - smoothNormY) * 0.055;

    if (mode === "snow") {
      drawBackgroundSnow(t, dark);
    } else {
      drawBackgroundStars(now, t, dark);
    }

    // Mouse dust motes (stars or frost sparkles)
    if (dustMotes.length) {
      ctx.save();
      for (let i = dustMotes.length - 1; i >= 0; i--) {
        const m = dustMotes[i];
        m.x += m.vx;
        m.y += m.vy;
        m.life += 1;
        if (m.life >= m.maxLife) {
          dustMotes.splice(i, 1);
          continue;
        }
        const a = (1 - m.life / m.maxLife) * (dark ? 0.58 : 0.44);
        if (mode === "snow") {
          drawSnowflake(ctx, m.x, m.y, m.r * 1.7, a, dark ? "#e8f4ff" : "#7fa9dc", m.life * 0.04, false, dark);
        } else {
          ctx.save();
          ctx.translate(m.x, m.y);
          ctx.globalAlpha = a;
          ctx.fillStyle = dark ? "#e8d19b" : "#b8954c";
          traceSmoothFourStar(ctx, m.r * 2.1, 0.22);
          ctx.fill();
          ctx.restore();
        }
      }
      ctx.restore();
    }

    // Interactive shelf accumulation, trail/flutter overflow & typing tremor
    drawForegroundPhysics(now, t, dark);

    if (!document.hidden && !isMotionPaused()) {
      rafId = requestAnimationFrame(drawFrame);
    } else {
      rafId = null;
    }
  }

  function updateHud() {
    const pct = totalCount > 0 ? Math.round(completionRatio * 100) : 0;
    const hudText = document.getElementById("starfield-hud-text");
    if (hudText) {
      if (mode === "snow") {
        hudText.textContent =
          totalCount > 0
            ? `❄️ 冬日飘雪 · 今日完成 ${pct}%`
            : `❄️ 冬日飘雪 · 轻雪落檐互动中`;
      } else {
        hudText.textContent =
          totalCount > 0
            ? `✦ 今日星光 ${pct}% · ${targetBrightCount} 颗亮星`
            : `✦ 星空待点亮 · ${targetBrightCount} 颗启明星`;
      }
    }
  }

  function setMode(nextMode) {
    const normalized = nextMode === "snow" || nextMode === "off" ? nextMode : "stars";
    const changed = normalized !== mode;
    mode = normalized;
    localStorage.setItem("clotho_bg_effect", mode);
    if (mode === "off") {
      shelfMap = new WeakMap();
      syncLoopState();
      const hud = document.getElementById("starfield-hud");
      if (hud) hud.style.display = "none";
      return;
    }
    const hud = document.getElementById("starfield-hud");
    if (hud) hud.style.display = "";
    if (changed) {
      fgFalling = [];
      settled = [];
      sliding = [];
      shelfMap = new WeakMap();
      if (docCtx) docCtx.clearRect(0, 0, width, docHeight);
      refreshShelves(true);
      if (!isMotionPaused()) {
        for (let i = 0; i < (mode === "snow" ? 18 : 10); i++) {
          spawnForegroundParticle();
          if (fgFalling.length) {
            fgFalling[fgFalling.length - 1].y = Math.random() * Math.max(200, height * 0.45);
          }
        }
      } else {
        renderStaticFrame();
      }
      syncLoopState();
    }
    updateHud();
  }

  function setCompletionRatio(done, total) {
    completedCount = Math.max(0, Number(done) || 0);
    totalCount = Math.max(0, Number(total) || 0);
    completionRatio = totalCount > 0 ? Math.max(0, Math.min(1, completedCount / totalCount)) : 0;
    targetBrightCount = Math.round(MIN_BRIGHT_STARS + completionRatio * (MAX_BRIGHT_STARS - MIN_BRIGHT_STARS));
    updateHud();
  }

  function init() {
    canvas = document.getElementById("clotho-starfield");
    if (!canvas) return;
    ctx = canvas.getContext("2d");
    if (!ctx) return;

    ensureFxOverlayCanvas();
    buildPools();
    resize();
    targetMouseX = width * 0.5;
    targetMouseY = height * 0.35;
    mouseX = targetMouseX;
    mouseY = targetMouseY;
    nextMeteorAt = performance.now() + 500;

    // Seed gentle initial falling particles so containers start catching stars/snow right away
    for (let i = 0; i < (mode === "snow" ? 14 : 8); i++) {
      spawnForegroundParticle();
      if (fgFalling.length) {
        fgFalling[fgFalling.length - 1].y = Math.random() * Math.max(180, height * 0.35);
      }
    }

    window.addEventListener("resize", resize, { passive: true });
    window.addEventListener("scroll", handleScrollEvent, { passive: true, capture: true });
    window.addEventListener(
      "pointermove",
      (e) => {
        pointerActive = true;
        targetMouseX = e.clientX;
        targetMouseY = e.clientY;
        normX = width ? (e.clientX / width - 0.5) * 2 : 0;
        normY = height ? (e.clientY / height - 0.5) * 2 : 0;

        const now = performance.now();
        if (now - lastMoteTs > 60 && dustMotes.length < 20) {
          lastMoteTs = now;
          dustMotes.push({
            x: e.clientX + (Math.random() - 0.5) * 8,
            y: e.clientY + (Math.random() - 0.5) * 8,
            vx: (Math.random() - 0.5) * 0.42,
            vy: mode === "snow" ? 0.15 + Math.random() * 0.35 : -0.18 - Math.random() * 0.38,
            r: 0.9 + Math.random() * 0.9,
            life: 0,
            maxLife: 24 + Math.random() * 16,
          });
        }
      },
      { passive: true }
    );
    window.addEventListener("mouseleave", () => {
      pointerActive = false;
      normX = 0;
      normY = 0;
    });

    // Trigger joyful tremor & hop on settled stars/snow whenever the user types
    document.addEventListener(
      "input",
      (e) => {
        triggerTypingShake(e.target);
      },
      { passive: true, capture: true }
    );
    document.addEventListener(
      "keydown",
      (e) => {
        if (e.metaKey || e.ctrlKey || e.altKey) return;
        if (e.key && (e.key.length === 1 || e.key === "Backspace" || e.key === "Enter")) {
          triggerTypingShake(e.target);
        }
      },
      { passive: true, capture: true }
    );

    updateHud();
    document.addEventListener("visibilitychange", syncLoopState);
    if (reducedMotionMq && reducedMotionMq.addEventListener) {
      reducedMotionMq.addEventListener("change", syncLoopState);
    }
    syncLoopState();
  }

  return {
    init,
    setMode,
    getMode: () => mode,
    setMotionEnabled,
    isMotionPaused,
    getUserMotionPref: () => userMotionPref,
    setCompletionRatio,
    triggerTypingShake,
    refreshShelves: () => refreshShelves(true),
    getState: () => ({
      mode,
      motionPaused: isMotionPaused(),
      completedCount,
      totalCount,
      completionRatio,
      targetBrightCount,
      settledCount: settled.length,
    }),
  };
})();
