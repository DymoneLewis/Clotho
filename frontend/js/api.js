/* Clotho Cross-Platform Native Bridge (iOS WKWebView + Future Android WebView) */
window.ClothoNativeBridge = (() => {
  function isIOSNative() {
    return Boolean(window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.clothoNative);
  }
  function isAndroidNative() {
    return Boolean(window.ClothoAndroidBridge && typeof window.ClothoAndroidBridge.postMessage === "function");
  }
  function isNativeApp() {
    return isIOSNative() || isAndroidNative();
  }
  function post(action, payload = {}) {
    const msg = Object.assign({ action }, payload);
    try {
      if (isIOSNative()) {
        window.webkit.messageHandlers.clothoNative.postMessage(msg);
      } else if (isAndroidNative()) {
        window.ClothoAndroidBridge.postMessage(JSON.stringify(msg));
      }
    } catch {
      // Ignore bridge errors when running in standard web browser
    }
  }
  let _deepLinkHandler = null;
  let _pendingDeepLink = "";

  return {
    isNativeApp,
    isIOSNative,
    isAndroidNative,
    post,
    syncAuthToken: (token) => post("authToken", { token: token || "" }),
    syncReminders: () => post("syncReminders"),
    refreshWidgets: () => post("refreshWidgets"),
    setModalOpen: (open) => post("modalState", { open: Boolean(open) }),
    showLocalNotification: (title, body, url = "/") => post("localNotification", { title, body, url }),
    haptic: (style = "light") => post("haptic", { style }),
    openServerSettings: () => post("openServerSettings"),
    registerDeepLinkHandler: (fn) => {
      _deepLinkHandler = typeof fn === "function" ? fn : null;
      if (_deepLinkHandler && _pendingDeepLink) {
        const pending = _pendingDeepLink;
        _pendingDeepLink = "";
        try { _deepLinkHandler(pending); } catch {}
      }
    },
    handleDeepLink: (rawUrl) => {
      const s = String(rawUrl || "").trim();
      if (!s) return;
      if (_deepLinkHandler) {
        try { _deepLinkHandler(s); } catch {}
      } else {
        _pendingDeepLink = s;
      }
    },
  };
})();

/* Clotho API Client, Security Guard & WebCrypto AES-256-GCM Transport Layer */
window.ClothoAPI = (() => {
  const TOKEN_KEY = "clotho_jwt";
  const LEGACY_TOKEN_KEY = "temposop_jwt";
  const PASSPHRASE_KEY = "clotho_custom_crypto_pass";

  const CRYPTO_EXCLUDED_PREFIXES = [
    "/api/health",
    "/api/auth/login",
    "/api/auth/register",
    "/api/auth/logout",
    "/api/security/config",
    "/api/security/verify-passphrase",
    "/api/export/download",
    "/api/system/logs/download",
  ];

  const _cryptoState = {
    enabled: false,
    saltB64: "",
    iterations: 100000,
    keyPromise: null,
    keyCacheSig: "",
  };

  function getCookie(name) {
    const m = document.cookie.match(new RegExp(`(?:^|; )${name}=([^;]*)`));
    return m ? decodeURIComponent(m[1]) : "";
  }

  function getToken() {
    return localStorage.getItem(TOKEN_KEY) || localStorage.getItem(LEGACY_TOKEN_KEY) || "";
  }

  function setToken(token) {
    if (token) {
      localStorage.setItem(TOKEN_KEY, token);
      localStorage.removeItem(LEGACY_TOKEN_KEY);
    } else {
      localStorage.removeItem(TOKEN_KEY);
      localStorage.removeItem(LEGACY_TOKEN_KEY);
    }
    if (window.ClothoNativeBridge) {
      window.ClothoNativeBridge.syncAuthToken(token || "");
    }
  }

  function getStoredPassphrase() {
    return localStorage.getItem(PASSPHRASE_KEY) || "";
  }

  function setStoredPassphrase(pass) {
    if (pass) {
      localStorage.setItem(PASSPHRASE_KEY, pass);
    } else {
      localStorage.removeItem(PASSPHRASE_KEY);
    }
    _cryptoState.keyPromise = null;
    _cryptoState.keyCacheSig = "";
  }

  function bytesToB64(bytes) {
    let bin = "";
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return window.btoa(bin);
  }

  function b64ToBytes(b64) {
    const bin = window.atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
    return out;
  }

  async function deriveWebCryptoKey(passphrase, saltB64, iterations) {
    if (!window.crypto || !window.crypto.subtle) {
      throw new Error("当前浏览器环境不支持 WebCrypto（请使用 HTTPS 访问）。");
    }
    const enc = new TextEncoder();
    const baseKey = await window.crypto.subtle.importKey(
      "raw",
      enc.encode(passphrase),
      { name: "PBKDF2" },
      false,
      ["deriveKey"]
    );
    return window.crypto.subtle.deriveKey(
      {
        name: "PBKDF2",
        salt: b64ToBytes(saltB64),
        iterations: Number(iterations) || 100000,
        hash: "SHA-256",
      },
      baseKey,
      { name: "AES-GCM", length: 256 },
      false,
      ["encrypt", "decrypt"]
    );
  }

  function configureTransportCrypto({ enabled = false, salt_b64 = "", pbkdf2_iterations = 100000, passphrase = null } = {}) {
    if (passphrase !== null) setStoredPassphrase(passphrase);
    _cryptoState.enabled = Boolean(enabled);
    _cryptoState.saltB64 = salt_b64 || "";
    _cryptoState.iterations = Number(pbkdf2_iterations) || 100000;
    const pass = getStoredPassphrase();
    const sig = `${_cryptoState.enabled}|${_cryptoState.saltB64}|${_cryptoState.iterations}|${pass}`;
    if (sig !== _cryptoState.keyCacheSig) {
      _cryptoState.keyCacheSig = sig;
      _cryptoState.keyPromise = null;
    }
  }

  function clearTransportCrypto() {
    _cryptoState.enabled = false;
    _cryptoState.saltB64 = "";
    _cryptoState.keyPromise = null;
    _cryptoState.keyCacheSig = "";
  }

  async function getActiveTransportKey() {
    if (!_cryptoState.enabled || !_cryptoState.saltB64) return null;
    const pass = getStoredPassphrase();
    if (!pass || !window.crypto || !window.crypto.subtle) return null;
    if (!_cryptoState.keyPromise) {
      _cryptoState.keyPromise = deriveWebCryptoKey(pass, _cryptoState.saltB64, _cryptoState.iterations);
    }
    return _cryptoState.keyPromise;
  }

  function isTransportCryptoEligible(path) {
    if (!path || !path.startsWith("/api/")) return false;
    if (path.endsWith("/download") || path.endsWith(".ics")) return false;
    return !CRYPTO_EXCLUDED_PREFIXES.some((p) => path.startsWith(p));
  }

  async function encryptTransportBody(key, bodyStr) {
    const iv = window.crypto.getRandomValues(new Uint8Array(12));
    const data = new TextEncoder().encode(bodyStr);
    const cipherBuf = await window.crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, data);
    return JSON.stringify({
      _enc: "v1",
      iv: bytesToB64(iv),
      ct: bytesToB64(new Uint8Array(cipherBuf)),
    });
  }

  async function decryptTransportEnvelope(key, envelope) {
    const iv = b64ToBytes(envelope.iv);
    const ct = b64ToBytes(envelope.ct);
    const plainBuf = await window.crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, ct);
    const text = new TextDecoder().decode(plainBuf);
    return JSON.parse(text);
  }

  async function request(path, options = {}) {
    const method = (options.method || "GET").toUpperCase();
    const headers = Object.assign(
      {
        "Content-Type": "application/json",
        "X-Requested-With": "ClothoApp",
      },
      options.headers || {}
    );
    const token = getToken();
    if (token) headers["Authorization"] = `Bearer ${token}`;
    if (method !== "GET" && method !== "HEAD") {
      const csrf = getCookie("clotho_csrf");
      if (csrf) headers["X-Clotho-CSRF"] = csrf;
    }

    let finalBody = options.body;
    let activeKey = null;
    if (isTransportCryptoEligible(path)) {
      try {
        activeKey = await getActiveTransportKey();
      } catch {
        activeKey = null;
      }
      if (activeKey) {
        headers["X-Clotho-Accept-Encrypted"] = "1";
        if (typeof finalBody === "string" && finalBody.length > 0 && method !== "GET" && method !== "HEAD") {
          finalBody = await encryptTransportBody(activeKey, finalBody);
          headers["X-Clotho-Encrypted"] = "1";
        }
      }
    }

    let resp;
    try {
      resp = await fetch(path, {
        ...options,
        method,
        body: finalBody,
        headers,
        credentials: "include",
        cache: "no-store",
      });
    } catch (netErr) {
      // Offline / network-failure Local-First fallback from IndexedDB!
      if (method === "GET" && window.ClothoLocalStore && (!options.signal || !options.signal.aborted)) {
        const localData = await window.ClothoLocalStore.readOfflineFallback(path);
        if (localData) return localData;
      } else if (method !== "GET" && window.ClothoLocalStore && typeof window.ClothoLocalStore.applyOfflineMutation === "function") {
        const localRes = await window.ClothoLocalStore.applyOfflineMutation(path, method, options.body);
        if (localRes) return localRes;
      }
      throw netErr;
    }

    if (resp.status === 401 && !path.includes("/api/auth/login")) {
      setToken("");
      window.dispatchEvent(new CustomEvent("clotho:unauthorized"));
      throw new Error("登录状态已过期，请重新登录。");
    }

    const contentType = resp.headers.get("content-type") || "";
    let data = contentType.includes("application/json") ? await resp.json() : await resp.text();
    if (resp.headers.get("x-clotho-encrypted") === "1" && data && data._enc === "v1" && activeKey) {
      try {
        data = await decryptTransportEnvelope(activeKey, data);
      } catch {
        throw new Error("响应密文解密失败，请检查「系统设置 → 安全与加密」中的自定义密文是否与云端一致。");
      }
    }

    if (!resp.ok) {
      const detail = (data && data.detail) || (typeof data === "string" ? data : "请求失败");
      throw new Error(detail);
    }
    if (window.ClothoLocalStore && data && typeof data === "object") {
      window.ClothoLocalStore.mirrorApiResponse(path, method, data);
    }
    if (
      window.ClothoNativeBridge &&
      window.ClothoNativeBridge.isNativeApp() &&
      method !== "GET" &&
      (path.includes("/api/tasks") ||
        path.includes("/api/reschedule/apply") ||
        path.includes("/approve") ||
        path.includes("/api/life-state") ||
        path.includes("/api/focus"))
    ) {
      if (path.includes("/api/tasks") || path.includes("/api/reschedule/apply") || path.includes("/approve")) {
        window.ClothoNativeBridge.syncReminders();
      }
      window.ClothoNativeBridge.refreshWidgets();
      window.ClothoNativeBridge.haptic("light");
    }
    return data;
  }

  async function downloadAuthenticated(path, fallbackFilename = "clotho-export.bin") {
    const headers = { "X-Requested-With": "ClothoApp" };
    const token = getToken();
    if (token) headers["Authorization"] = `Bearer ${token}`;
    const resp = await fetch(path, { headers, credentials: "include", cache: "no-store" });
    if (!resp.ok) {
      let msg = "下载失败";
      try {
        const j = await resp.json();
        if (j && j.detail) msg = j.detail;
      } catch {}
      throw new Error(msg);
    }
    const cd = resp.headers.get("content-disposition") || "";
    const match = /filename="?([^";]+)"?/i.exec(cd);
    const filename = (match && match[1]) || fallbackFilename;
    const blob = await resp.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    return filename;
  }

  function escapeHtml(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function sanitizeUrl(url) {
    const s = String(url || "").trim();
    if (!s) return "";
    if (/^(https?:|mailto:|webcal:|obsidian:|\/|#)/i.test(s)) return s;
    return "";
  }

  function renderMarkdown(md) {
    const lines = String(md || "").split("\n");
    let html = "";
    let inList = false;

    const inlineFmt = (s) =>
      escapeHtml(s)
        .replace(/`([^`]+)`/g, "<code>$1</code>")
        .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
        .replace(/\*([^*]+)\*/g, "<em>$1</em>");

    const isTableRow = (l) => {
      const s = l.trim();
      return s.startsWith("|") && s.endsWith("|") && (s.match(/\|/g) || []).length >= 2;
    };
    const isTableSep = (l) => {
      if (!isTableRow(l)) return false;
      const cells = l.trim().slice(1, -1).split("|").map((c) => c.trim());
      return cells.length > 0 && cells.every((c) => /^:?-{2,}:?$/.test(c));
    };
    const splitCells = (l) => l.trim().slice(1, -1).split("|").map((c) => c.trim());

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].trimEnd();
      if (!line.trim()) {
        if (inList) {
          html += "</ul>";
          inList = false;
        }
        continue;
      }

      // GFM Markdown Table -> crisp Notion-style HTML table
      if (isTableRow(line) && i + 1 < lines.length && isTableSep(lines[i + 1])) {
        if (inList) { html += "</ul>"; inList = false; }
        const headers = splitCells(line);
        i += 2;
        const bodyRows = [];
        while (i < lines.length && isTableRow(lines[i])) {
          if (!isTableSep(lines[i])) bodyRows.push(splitCells(lines[i]));
          i++;
        }
        i -= 1; // compensate outer loop increment

        const thHtml = headers.map((h) => `<th>${inlineFmt(h)}</th>`).join("");
        const trHtml = bodyRows
          .map((row) => {
            const cells = headers.map((_, idx) => `<td>${inlineFmt(row[idx] || "")}</td>`).join("");
            return `<tr>${cells}</tr>`;
          })
          .join("");
        html += `<div class="md-table-wrap"><table class="md-table"><thead><tr>${thHtml}</tr></thead><tbody>${trHtml}</tbody></table></div>`;
        continue;
      }

      if (line.startsWith("### ")) {
        if (inList) { html += "</ul>"; inList = false; }
        html += `<h3>${inlineFmt(line.slice(4))}</h3>`;
      } else if (line.startsWith("## ")) {
        if (inList) { html += "</ul>"; inList = false; }
        html += `<h2>${inlineFmt(line.slice(3))}</h2>`;
      } else if (line.startsWith("# ")) {
        if (inList) { html += "</ul>"; inList = false; }
        html += `<h1>${inlineFmt(line.slice(2))}</h1>`;
      } else if (/^[-*]\s+/.test(line)) {
        if (!inList) { html += "<ul>"; inList = true; }
        html += `<li>${inlineFmt(line.replace(/^[-*]\s+/, ""))}</li>`;
      } else if (/^\d+\.\s+/.test(line)) {
        if (!inList) { html += "<ul>"; inList = true; }
        html += `<li>${inlineFmt(line.replace(/^\d+\.\s+/, ""))}</li>`;
      } else {
        if (inList) { html += "</ul>"; inList = false; }
        html += `<p>${inlineFmt(line)}</p>`;
      }
    }
    if (inList) html += "</ul>";
    return html || "<p class='empty-state'>暂无内容</p>";
  }

  function todayStr(offsetDays = 0) {
    const d = new Date();
    d.setDate(d.getDate() + offsetDays);
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `${y}-${m}-${day}`;
  }

  function nowHHMM(offsetMinutes = 0) {
    const d = new Date(Date.now() + offsetMinutes * 60000);
    return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  }

  async function requestStream(path, { method = "POST", body = null, signal = undefined, onEvent = null } = {}) {
    const headers = {
      "Content-Type": "application/json",
      "Accept": "text/event-stream",
      "X-Requested-With": "ClothoApp",
    };
    const token = getToken();
    if (token) headers["Authorization"] = `Bearer ${token}`;
    const csrf = getCookie("clotho_csrf");
    if (csrf) headers["X-Clotho-CSRF"] = csrf;

    let finalBody = body;
    if (isTransportCryptoEligible(path) && typeof finalBody === "string" && finalBody.length > 0) {
      try {
        const activeKey = await getActiveTransportKey();
        if (activeKey) {
          finalBody = await encryptTransportBody(activeKey, finalBody);
          headers["X-Clotho-Encrypted"] = "1";
        }
      } catch {
        // Fallback to plain JSON when crypto key is not configured
      }
    }

    const resp = await fetch(path, {
      method,
      body: finalBody,
      headers,
      signal,
      credentials: "include",
      cache: "no-store",
    });

    if (resp.status === 401) {
      setToken("");
      window.dispatchEvent(new CustomEvent("clotho:unauthorized"));
      throw new Error("登录状态已过期，请重新登录。");
    }
    if (!resp.ok) {
      const txt = await resp.text().catch(() => "");
      let detail = txt || "流式请求失败";
      try {
        const j = JSON.parse(txt);
        if (j && j.detail) detail = j.detail;
      } catch {}
      throw new Error(detail);
    }

    const reader = resp.body && resp.body.getReader ? resp.body.getReader() : null;
    if (!reader) {
      throw new Error("当前浏览器不支持流式读取。");
    }
    const decoder = new TextDecoder("utf-8");
    let buffer = "";
    let finalDone = null;

    const dispatchFrame = (frameText) => {
      const lines = frameText.split(/\r?\n/);
      let evName = "message";
      const dataLines = [];
      for (const ln of lines) {
        if (ln.startsWith("event:")) evName = ln.slice(6).trim();
        else if (ln.startsWith("data:")) dataLines.push(ln.slice(5).trim());
      }
      if (!dataLines.length) return;
      let parsed = dataLines.join("\n");
      try {
        parsed = JSON.parse(parsed);
      } catch {}
      if (evName === "done") finalDone = parsed;
      if (evName === "error") {
        throw new Error((parsed && parsed.detail) || "生成回复失败");
      }
      if (typeof onEvent === "function") onEvent(evName, parsed);
    };

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let sepIdx;
        while ((sepIdx = buffer.indexOf("\n\n")) !== -1) {
          const frame = buffer.slice(0, sepIdx).trim();
          buffer = buffer.slice(sepIdx + 2);
          if (frame) dispatchFrame(frame);
        }
      }
      if (buffer.trim()) dispatchFrame(buffer.trim());
    } finally {
      try {
        reader.releaseLock();
      } catch {}
    }
    return finalDone;
  }

  return {
    getToken,
    setToken,
    request,
    requestStream,
    downloadAuthenticated,
    escapeHtml,
    sanitizeUrl,
    renderMarkdown,
    todayStr,
    nowHHMM,
    crypto: {
      configureTransportCrypto,
      clearTransportCrypto,
      getStoredPassphrase,
      setStoredPassphrase,
      isTransportReady: () => Boolean(_cryptoState.enabled && _cryptoState.saltB64 && getStoredPassphrase()),
    },
  };
})();
