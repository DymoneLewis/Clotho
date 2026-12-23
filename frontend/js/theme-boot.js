/* Synchronous pre-paint theme bootstrap (CSP-safe external script) */
(() => {
  try {
    const savedMode = localStorage.getItem("clotho_theme_mode");
    const legacySaved = localStorage.getItem("clotho_theme") || localStorage.getItem("temposop_theme");
    const mode =
      savedMode === "light" || savedMode === "dark" || savedMode === "system"
        ? savedMode
        : legacySaved === "dark" || legacySaved === "light"
        ? legacySaved
        : "system";
    const sysDark = window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches;
    const resolved = mode === "system" ? (sysDark ? "dark" : "light") : mode;
    const rawBg = localStorage.getItem("clotho_bg_effect");
    const bgEffect = rawBg === "snow" || rawBg === "off" ? rawBg : "stars";
    const glassEnabled = localStorage.getItem("clotho_liquid_glass_enabled") !== "0";

    const html = document.documentElement;
    html.setAttribute("data-theme", resolved);
    html.setAttribute("data-bg-effect", bgEffect);
    html.setAttribute("data-liquid-glass", glassEnabled ? "on" : "off");
    html.style.colorScheme = resolved;
    const canvasColor =
      resolved === "dark" ? (bgEffect === "snow" ? "#151a24" : "#191919") : bgEffect === "snow" ? "#f6faff" : "#ffffff";
    html.style.backgroundColor = canvasColor;
    const metaTheme = document.getElementById("meta-theme-color") || document.querySelector('meta[name="theme-color"]');
    if (metaTheme) metaTheme.setAttribute("content", canvasColor);

    const savedOp = parseFloat(localStorage.getItem("clotho_glass_opacity") || "0.58");
    const alpha = Math.max(0.15, Math.min(0.95, Number.isFinite(savedOp) ? savedOp : 0.58));
    const blurPx = Number((2 + ((alpha - 0.15) / 0.8) * 14).toFixed(1));
    html.style.setProperty("--glass-alpha", String(Number(alpha.toFixed(2))));
    html.style.setProperty("--glass-alpha-strong", String(Math.min(0.96, alpha + 0.18).toFixed(2)));
    html.style.setProperty("--glass-blur-px", `${blurPx}px`);
    html.style.setProperty("--glass-blur-strong-px", `${Number((blurPx + 4).toFixed(1))}px`);

    const msgHandlers = window.webkit && window.webkit.messageHandlers;
    if (msgHandlers && msgHandlers.clothoDesktop) {
      html.classList.add("is-macos-desktop");
      msgHandlers.clothoDesktop.postMessage({
        action: "theme",
        mode,
        resolved,
        bgEffect,
      });
    }
    if (msgHandlers && msgHandlers.clothoNative) {
      html.classList.add("is-ios-native");
      msgHandlers.clothoNative.postMessage({
        action: "theme",
        mode,
        resolved,
        bgEffect,
      });
    }
  } catch {
    // Ignore storage errors in restricted contexts
  }
})();
