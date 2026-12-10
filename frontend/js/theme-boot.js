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
    const bgEffect = localStorage.getItem("clotho_bg_effect") === "snow" ? "snow" : "stars";

    const html = document.documentElement;
    html.setAttribute("data-theme", resolved);
    html.setAttribute("data-bg-effect", bgEffect);
    html.style.colorScheme = resolved;
    html.style.backgroundColor =
      resolved === "dark" ? (bgEffect === "snow" ? "#161920" : "#191919") : bgEffect === "snow" ? "#f7faff" : "#ffffff";

    const savedOp = parseFloat(localStorage.getItem("clotho_glass_opacity") || "0.58");
    const alpha = Math.max(0.15, Math.min(0.95, Number.isFinite(savedOp) ? savedOp : 0.58));
    const blurPx = Number((2 + ((alpha - 0.15) / 0.8) * 14).toFixed(1));
    html.style.setProperty("--glass-alpha", String(Number(alpha.toFixed(2))));
    html.style.setProperty("--glass-alpha-strong", String(Math.min(0.96, alpha + 0.18).toFixed(2)));
    html.style.setProperty("--glass-blur-px", `${blurPx}px`);
    html.style.setProperty("--glass-blur-strong-px", `${Number((blurPx + 4).toFixed(1))}px`);

    if (window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.clothoDesktop) {
      window.webkit.messageHandlers.clothoDesktop.postMessage({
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
