/* Clotho — Zen Particle Focus Clock (命运织丝 · 正计时/倒计时/番茄钟 + 粒子汇聚成闪光命运之线特效) */
window.ClothoFocusClock = function initClothoFocusClock(ctx) {
  const { request, escapeHtml } = window.ClothoAPI;
  const { CLOSE_ICON_BTN, openModal, closeModal, toast } = window.ClothoUI;
  const { state, onFocusFinished } = ctx;

  const MODES = [
    { id: "pomodoro", label: "番茄钟", desc: "经典 25m 节律专注" },
    { id: "countdown", label: "倒计时", desc: "按任务时长倒数" },
    { id: "countup", label: "正计时", desc: "自由沉浸不设限" },
  ];

  let _activeSession = null; // server focus_session row
  let _silkProfile = null;
  let _minimized = false;
  let _rafId = null;
  let _tickInterval = null;
  let _elapsedSec = 0;
  let _isPaused = false;
  let _dissolving = false;
  let _dissolveStart = 0;
  let _particles = [];
  let _haloParticles = [];
  let _lastRenderedTimeStr = "";
  let _mouse = { x: -9999, y: -9999, active: false };
  let _origTitle = document.title;
  let _onChatCompleteHook = null;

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

  function _playSilkChime() {
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      const ac = new AudioCtx();
      const now = ac.currentTime;
      const notes = [523.25, 659.25, 783.99, 1046.5]; // C5 E5 G5 C6 gentle harp arpeggio
      notes.forEach((freq, idx) => {
        const osc = ac.createOscillator();
        const gain = ac.createGain();
        osc.type = "sine";
        osc.frequency.setValueAtTime(freq, now + idx * 0.11);
        gain.gain.setValueAtTime(0.0001, now + idx * 0.11);
        gain.gain.exponentialRampToValueAtTime(0.09, now + idx * 0.11 + 0.04);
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

  function _getParticlePalette() {
    const isDark = document.documentElement.getAttribute("data-theme") === "dark";
    const isSnow = (state.bgEffect || "stars") === "snow";
    const tier = (_silkProfile && _silkProfile.tier) || 1;
    if (isSnow) {
      return {
        bg: isDark ? "rgba(15, 22, 34, 0.95)" : "rgba(242, 248, 255, 0.96)",
        primary: isDark ? "#bfe4ff" : "#1d4f82",
        accent: tier >= 3 ? "#60a5fa" : isDark ? "#e0f2fe" : "#2563eb",
        silkCore: isDark ? "#ffffff" : "#1e40af",
        silkGlow: isDark ? "rgba(147, 197, 253, 0.92)" : "rgba(59, 130, 246, 0.75)",
      };
    }
    return {
      bg: isDark ? "rgba(14, 14, 17, 0.96)" : "rgba(248, 248, 250, 0.97)",
      primary: isDark ? "#f8fafc" : "#18181b",
      accent: tier >= 3 ? "#f5c451" : tier >= 2 ? "#cbd5e1" : isDark ? "#e2e8f0" : "#3f3f46",
      silkCore: isDark ? "#fff8dc" : "#18181b",
      silkGlow: isDark ? "rgba(250, 204, 107, 0.95)" : "rgba(217, 119, 6, 0.72)",
    };
  }

  function _sampleDigitTargets(timeStr, canvasW, canvasH) {
    const off = document.createElement("canvas");
    const boxW = Math.min(640, Math.max(300, Math.floor(canvasW * 0.62)));
    const boxH = Math.min(220, Math.max(110, Math.floor(boxW * 0.32)));
    off.width = boxW;
    off.height = boxH;
    const octx = off.getContext("2d");
    const fontSize = Math.floor(boxH * 0.72);
    octx.clearRect(0, 0, boxW, boxH);
    octx.fillStyle = "#ffffff";
    octx.font = `700 ${fontSize}px -apple-system, BlinkMacSystemFont, "SF Pro Display", "Inter", sans-serif`;
    octx.textAlign = "center";
    octx.textBaseline = "middle";
    octx.fillText(timeStr, boxW / 2, boxH / 2);

    const img = octx.getImageData(0, 0, boxW, boxH).data;
    const step = boxW > 460 ? 5 : 4;
    const pts = [];
    const offsetX = (canvasW - boxW) / 2;
    const offsetY = (canvasH - boxH) / 2 - 14;
    for (let y = 0; y < boxH; y += step) {
      for (let x = 0; x < boxW; x += step) {
        const a = img[(y * boxW + x) * 4 + 3];
        if (a > 128) {
          pts.push({ x: offsetX + x, y: offsetY + y });
        }
      }
    }
    // Cap neatly around 480 particles for silky 60fps across all devices
    if (pts.length > 480) {
      const stride = pts.length / 480;
      const slim = [];
      for (let i = 0; i < 480; i += 1) slim.push(pts[Math.floor(i * stride)]);
      return slim;
    }
    return pts;
  }

  function _syncParticleTargets(timeStr, canvasW, canvasH) {
    const targets = _sampleDigitTargets(timeStr, canvasW, canvasH);
    if (!targets.length) return;
    const cx = canvasW / 2;
    const cy = canvasH / 2 - 14;
    while (_particles.length < targets.length) {
      const ang = Math.random() * Math.PI * 2;
      const rad = 110 + Math.random() * 160;
      _particles.push({
        x: cx + Math.cos(ang) * rad,
        y: cy + Math.sin(ang) * rad,
        vx: 0,
        vy: 0,
        tx: cx,
        ty: cy,
        size: 1.5 + Math.random() * 1.4,
        phase: Math.random() * Math.PI * 2,
        isAccent: Math.random() < 0.28,
      });
    }
    if (_particles.length > targets.length) {
      _particles.length = targets.length;
    }
    for (let i = 0; i < targets.length; i += 1) {
      _particles[i].tx = targets[i].x;
      _particles[i].ty = targets[i].y;
    }
  }

  function _initHaloParticles(canvasW, canvasH) {
    const tier = (_silkProfile && _silkProfile.tier) || 1;
    const count = tier >= 3 ? 130 : 92;
    const cx = canvasW / 2;
    const cy = canvasH / 2 - 14;
    const baseR = Math.min(canvasW, canvasH) * 0.31;
    _haloParticles = [];
    for (let i = 0; i < count; i += 1) {
      const ang = (i / count) * Math.PI * 2;
      const rOff = (Math.random() - 0.5) * (tier >= 2 ? 24 : 12);
      _haloParticles.push({
        ang,
        radius: baseR + rOff,
        speed: (0.0022 + Math.random() * 0.0024) * (i % 3 === 0 ? -1 : 1),
        x: cx + Math.cos(ang) * (baseR + rOff),
        y: cy + Math.sin(ang) * (baseR + rOff),
        vx: 0,
        vy: 0,
        size: 1.2 + Math.random() * 1.5,
        phase: Math.random() * Math.PI * 2,
      });
    }
  }

  function _renderTopbarCapsule() {
    let cap = document.getElementById("clotho-focus-capsule");
    if (!_activeSession || !_minimized) {
      if (cap) cap.remove();
      return;
    }
    if (!cap) {
      cap = document.createElement("button");
      cap.type = "button";
      cap.id = "clotho-focus-capsule";
      cap.className = "focus-topbar-capsule";
      cap.title = "点击展开粒子专注时钟";
      cap.onclick = () => {
        _minimized = false;
        _renderTopbarCapsule();
        _mountZenOverlay();
      };
      const topRight = document.querySelector(".topbar-right");
      if (topRight) topRight.insertBefore(cap, topRight.firstChild);
      else document.body.appendChild(cap);
    }
    const timeStr = _formatMMSS(_getDisplaySeconds());
    cap.innerHTML = `
      <span class="focus-cap-dot ${_isPaused ? "is-paused" : ""}"></span>
      <span class="focus-cap-time">${escapeHtml(timeStr)}</span>
      <span class="focus-cap-title">${escapeHtml((_activeSession.task_title || "专注中").slice(0, 12))}</span>
    `;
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
  }

  function _mountZenOverlay() {
    if (!_activeSession) return;
    _unmountOverlayDom();

    const tierName = (_silkProfile && _silkProfile.tier_name) || "微光初丝";
    const totalMeters = (_silkProfile && _silkProfile.total_silk_meters) || 0;
    const modeObj = MODES.find((m) => m.id === _activeSession.mode) || MODES[0];

    const overlay = document.createElement("div");
    overlay.id = "clotho-focus-overlay";
    overlay.className = "focus-zen-overlay";
    overlay.setAttribute("role", "dialog");
    overlay.setAttribute("aria-modal", "true");
    overlay.setAttribute("aria-label", "Clotho 粒子专注时钟");
    overlay.innerHTML = `
      <canvas id="clotho-focus-canvas" class="focus-zen-canvas"></canvas>
      <div class="focus-zen-hud-top">
        <div class="focus-zen-silk-pill">
          <span class="focus-silk-star">✦</span>
          <strong>${escapeHtml(tierName)}</strong>
          <span>· 已织 ${totalMeters} 米星丝</span>
        </div>
        <div class="focus-zen-task-banner">
          <span class="badge badge-draft">${escapeHtml(modeObj.label)}</span>
          <span class="focus-zen-task-name">${escapeHtml(_activeSession.task_title || "专注时刻")}</span>
        </div>
        <div class="focus-zen-top-actions">
          <button type="button" class="btn btn-sm" id="btn-focus-minimize" title="最小化到顶栏继续计时">收起胶囊</button>
          <button type="button" class="btn btn-ghost btn-sm" id="btn-focus-abort" title="放弃本次计时">取消</button>
        </div>
      </div>

      <div class="focus-zen-hud-bottom" id="focus-zen-hud-bottom">
        <button type="button" class="btn btn-sm" id="btn-focus-toggle-pause">${_isPaused ? "继续专注" : "暂停"}</button>
        ${
          _activeSession.mode !== "countup"
            ? `<button type="button" class="btn btn-sm" id="btn-focus-plus5">+5 分钟</button>`
            : ""
        }
        <button type="button" class="btn btn-primary btn-sm" id="btn-focus-complete">完成并织丝结算</button>
      </div>
    `;
    document.body.appendChild(overlay);
    document.body.classList.add("focus-zen-open");

    const canvas = overlay.querySelector("#clotho-focus-canvas");
    const ctx2d = canvas.getContext("2d");

    const resize = () => {
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const w = window.innerWidth;
      const h = window.innerHeight;
      canvas.width = Math.floor(w * dpr);
      canvas.height = Math.floor(h * dpr);
      canvas.style.width = `${w}px`;
      canvas.style.height = `${h}px`;
      ctx2d.setTransform(dpr, 0, 0, dpr, 0, 0);
      _lastRenderedTimeStr = _formatMMSS(_getDisplaySeconds());
      _syncParticleTargets(_lastRenderedTimeStr, w, h);
      _initHaloParticles(w, h);
    };
    resize();

    const onResize = () => {
      if (!document.body.contains(overlay)) {
        window.removeEventListener("resize", onResize);
        return;
      }
      resize();
    };
    window.addEventListener("resize", onResize);

    overlay.addEventListener("pointermove", (e) => {
      _mouse.x = e.clientX;
      _mouse.y = e.clientY;
      _mouse.active = true;
    });
    overlay.addEventListener("pointerleave", () => {
      _mouse.active = false;
    });

    // Bind controls
    const minBtn = overlay.querySelector("#btn-focus-minimize");
    if (minBtn) {
      minBtn.onclick = () => {
        _minimized = true;
        if (_rafId) {
          cancelAnimationFrame(_rafId);
          _rafId = null;
        }
        _unmountOverlayDom();
        _renderTopbarCapsule();
      };
    }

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
        _renderTopbarCapsule();
        _updateDocumentTitle();
        try {
          await request(`/api/focus/${encodeURIComponent(fid)}/finish`, {
            method: "POST",
            body: JSON.stringify({ cancel: true }),
          });
        } catch {}
        toast("已取消本次计时", "info");
      };
    }

    const compBtn = overlay.querySelector("#btn-focus-complete");
    if (compBtn) {
      compBtn.onclick = () => triggerSilkThreadCompletion();
    }

    // Main 60fps Zen Particle Animation Loop
    const drawFrame = (ts) => {
      if (!document.body.contains(overlay)) return;
      const w = window.innerWidth;
      const h = window.innerHeight;
      const pal = _getParticlePalette();

      ctx2d.clearRect(0, 0, w, h);
      ctx2d.fillStyle = pal.bg;
      ctx2d.fillRect(0, 0, w, h);

      const cx = w / 2;
      const cy = h / 2 - 14;

      if (_dissolving) {
        // Signature Effect: Particles converge into ONE shimmering luminous Clotho silk line, then dissolve!
        const dt = ts - _dissolveStart;
        const gatherDur = 1150;
        const fadeDur = 850;
        const gatherT = Math.min(1, dt / gatherDur);
        const fadeT = dt > gatherDur ? Math.min(1, (dt - gatherDur) / fadeDur) : 0;
        const lineY = h / 2;
        const lineSpan = w * (0.68 + gatherT * 0.14 + fadeT * 0.12);
        const lineLeft = cx - lineSpan / 2;
        const alpha = Math.max(0, 1 - fadeT * fadeT);

        const allPts = _particles.concat(_haloParticles);
        const totalN = Math.max(1, allPts.length);
        for (let i = 0; i < totalN; i += 1) {
          const p = allPts[i];
          const frac = i / totalN;
          const targetX = lineLeft + frac * lineSpan;
          const targetY = lineY + Math.sin(frac * Math.PI * 6 + ts * 0.012) * (1 - gatherT) * 14;
          p.x += (targetX - p.x) * (0.14 + gatherT * 0.22);
          p.y += (targetY - p.y) * (0.14 + gatherT * 0.22);

          const sparkle = 0.65 + 0.35 * Math.sin(ts * 0.02 + p.phase * 3);
          ctx2d.globalAlpha = alpha * sparkle;
          ctx2d.fillStyle = i % 3 === 0 ? pal.silkCore : pal.accent;
          ctx2d.beginPath();
          ctx2d.arc(p.x, p.y, (p.size || 1.8) * (1 - fadeT * 0.55), 0, Math.PI * 2);
          ctx2d.fill();
        }

        // Draw the radiant horizontal Clotho Silk Thread forming along the center axis
        if (gatherT > 0.35) {
          const lineStrength = Math.min(1, (gatherT - 0.35) / 0.5) * alpha;
          ctx2d.save();
          ctx2d.globalAlpha = lineStrength;
          const grad = ctx2d.createLinearGradient(lineLeft, lineY, lineLeft + lineSpan, lineY);
          grad.addColorStop(0, "rgba(255,255,255,0)");
          grad.addColorStop(0.18, pal.silkGlow);
          grad.addColorStop(0.5, pal.silkCore);
          grad.addColorStop(0.82, pal.silkGlow);
          grad.addColorStop(1, "rgba(255,255,255,0)");

          // Soft outer luminous halo
          ctx2d.strokeStyle = grad;
          ctx2d.lineWidth = Math.max(1, (7 - fadeT * 5.5) * lineStrength);
          ctx2d.shadowColor = pal.silkGlow;
          ctx2d.shadowBlur = 22;
          ctx2d.beginPath();
          ctx2d.moveTo(lineLeft, lineY);
          ctx2d.lineTo(lineLeft + lineSpan, lineY);
          ctx2d.stroke();

          // Crisp radiant inner filament
          ctx2d.lineWidth = Math.max(0.8, 2.2 * (1 - fadeT * 0.6));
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

      // Active Focus Timer: update digit targets when second ticks
      const nowStr = _formatMMSS(_getDisplaySeconds());
      if (nowStr !== _lastRenderedTimeStr) {
        _lastRenderedTimeStr = nowStr;
        _syncParticleTargets(nowStr, w, h);
      }

      // Draw subtle circular orbital progress arc
      const progress = _getProgressRatio();
      const ringR = Math.min(w, h) * 0.31;
      ctx2d.save();
      ctx2d.strokeStyle = pal.accent;
      ctx2d.globalAlpha = 0.14;
      ctx2d.lineWidth = 1.5;
      ctx2d.beginPath();
      ctx2d.arc(cx, cy, ringR, 0, Math.PI * 2);
      ctx2d.stroke();

      ctx2d.globalAlpha = 0.72;
      ctx2d.lineWidth = 2.4;
      ctx2d.lineCap = "round";
      ctx2d.beginPath();
      ctx2d.arc(cx, cy, ringR, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * progress);
      ctx2d.stroke();
      ctx2d.restore();

      // Update & render orbital halo particles
      for (let i = 0; i < _haloParticles.length; i += 1) {
        const hp = _haloParticles[i];
        if (!_isPaused) hp.ang += hp.speed;
        const tx = cx + Math.cos(hp.ang) * hp.radius;
        const ty = cy + Math.sin(hp.ang) * hp.radius;
        hp.x += (tx - hp.x) * 0.08;
        hp.y += (ty - hp.y) * 0.08;
        const glow = 0.35 + 0.45 * Math.sin(ts * 0.003 + hp.phase);
        ctx2d.globalAlpha = glow;
        ctx2d.fillStyle = pal.accent;
        ctx2d.beginPath();
        ctx2d.arc(hp.x, hp.y, hp.size, 0, Math.PI * 2);
        ctx2d.fill();
      }

      // Update & render luminous clock digit particles
      for (let i = 0; i < _particles.length; i += 1) {
        const p = _particles[i];
        const wobbleX = Math.sin(ts * 0.0024 + p.phase) * 0.9;
        const wobbleY = Math.cos(ts * 0.0021 + p.phase) * 0.9;
        p.vx += (p.tx + wobbleX - p.x) * 0.095;
        p.vy += (p.ty + wobbleY - p.y) * 0.095;

        if (_mouse.active) {
          const dx = p.x - _mouse.x;
          const dy = p.y - _mouse.y;
          const d2 = dx * dx + dy * dy;
          if (d2 > 1 && d2 < 6800) {
            const f = (1 - Math.sqrt(d2) / 82) * 3.2;
            p.vx += (dx / Math.sqrt(d2)) * f;
            p.vy += (dy / Math.sqrt(d2)) * f;
          }
        }
        p.vx *= 0.78;
        p.vy *= 0.78;
        p.x += p.vx;
        p.y += p.vy;

        const pulse = 0.74 + 0.26 * Math.sin(ts * 0.004 + p.phase);
        ctx2d.globalAlpha = pulse;
        ctx2d.fillStyle = p.isAccent ? pal.accent : pal.primary;
        ctx2d.beginPath();
        ctx2d.arc(p.x, p.y, p.size, 0, Math.PI * 2);
        ctx2d.fill();
      }
      ctx2d.globalAlpha = 1;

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
      _renderTopbarCapsule();
      _mountZenOverlay();
    }
    const hudBot = document.getElementById("focus-zen-hud-bottom");
    if (hudBot) hudBot.style.opacity = "0";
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
    _renderTopbarCapsule();
    _updateDocumentTitle();

    if (!finishedSession) return;

    // If launched from Today Agent Chat, smoothly hand off reflection right inside chat!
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

    // Otherwise show a serene Reflection Check-in Modal to record thoughts & auto-update task status!
    const mins = Math.max(1, Math.round(finalElapsed / 60));
    openModal(
      `
      <div class="card-header">
        <h2 class="card-title">✦ 已织成 ${mins} 米星丝 · 记录本次感想</h2>
        ${CLOSE_ICON_BTN}
      </div>
      <div class="focus-reflect-modal">
        <p class="page-sub" style="margin:0 0 12px">
          刚完成「<strong>${escapeHtml(finishedSession.task_title || "专注时刻")}</strong>」的沉浸专注。写一句感想或点选状态，Clotho 会自动更新日程并沉淀成长值。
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
        toast(`✦ 织丝结算完成！累计 ${(_silkProfile && _silkProfile.total_silk_meters) || mins} 米星丝`, "success");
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
      if (_minimized) _renderTopbarCapsule();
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
    _renderTopbarCapsule();
    _updateDocumentTitle();
    _mountZenOverlay();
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
        <h2 class="card-title">✦ 开启命运织丝 · 粒子专注时钟</h2>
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
          <button type="button" class="btn btn-primary btn-sm" id="btn-focus-launch-go">进入沉浸粒子时钟</button>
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
    try {
      const st = await request("/api/focus/status");
      _silkProfile = st.silk || null;
      if (st && st.active_session && (st.active_session.status === "running" || st.active_session.status === "paused")) {
        _activeSession = st.active_session;
        _elapsedSec = Number(_activeSession.live_elapsed_seconds || 0);
        _isPaused = _activeSession.status === "paused";
        _minimized = true; // Restore gently as topbar capsule without hijacking screen on reload!
        _renderTopbarCapsule();
        _updateDocumentTitle();
        _startTickLoop();
      }
    } catch {}
  }

  return {
    openFocusLauncher,
    launchDirect,
    triggerSilkThreadCompletion,
    restoreActiveFocusClockIfRunning,
    isRunning: () => Boolean(_activeSession),
  };
};
