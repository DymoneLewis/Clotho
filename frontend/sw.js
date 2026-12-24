const CACHE_NAME = "clotho-v147.1";
const ASSETS = [
  "/",
  "/css/tokens.css",
  "/css/layout.css",
  "/css/components.css",
  "/css/views.css",
  "/css/weekly-planner.css",
  "/css/md-import.css",
  "/css/agent.css",
  "/js/theme-boot.js",
  "/js/i18n.js",
  "/js/starfield.js",
  "/js/local-store.js",
  "/js/api.js",
  "/js/pickers.js",
  "/js/components.js",
  "/js/ui-kit.js",
  "/js/execution-logs-ui.js",
  "/js/life-state-ui.js",
  "/js/weekly-planner-ui.js",
  "/js/md-import-ui.js",
  "/js/focus-clock.js",
  "/js/agent-ui.js",
  "/js/analytics-ui.js",
  "/js/growth-ui.js",
  "/js/settings-ui.js",
  "/js/guide.js",
  "/js/feedback-ui.js",
  "/js/app.js",
  "/manifest.json",
  "/icons/icon.svg",
  "/icons/icon-192.png",
  "/icons/ClothoLogo-text-black.png",
  "/icons/ClothoLogo-text-white.png",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(ASSETS)).catch(() => null)
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET" || req.url.includes("/api/")) {
    return;
  }
  const url = new URL(req.url);
  const isVersionedAsset =
    Boolean(url.searchParams.get("v")) &&
    (url.pathname.startsWith("/css/") || url.pathname.startsWith("/js/") || url.pathname.startsWith("/icons/"));

  if (isVersionedAsset) {
    event.respondWith(
      caches.match(req).then((cached) => {
        if (cached) return cached;
        return fetch(req).then((res) => {
          if (res && res.ok) {
            const clone = res.clone();
            caches.open(CACHE_NAME).then((c) => c.put(req, clone)).catch(() => null);
          }
          return res;
        });
      })
    );
    return;
  }

  event.respondWith(
    fetch(req)
      .then((res) => {
        const clone = res.clone();
        caches.open(CACHE_NAME).then((c) => c.put(req, clone)).catch(() => null);
        return res;
      })
      .catch(() => caches.match(req))
  );
});

self.addEventListener("push", (event) => {
  let payload = { title: "Clotho 提醒", body: "你有一条新的规划提醒", url: "/" };
  try {
    if (event.data) {
      payload = Object.assign(payload, event.data.json());
    }
  } catch (e) {
    if (event.data) payload.body = event.data.text();
  }
  event.waitUntil(
    self.registration.showNotification(payload.title, {
      body: payload.body,
      icon: "/icons/icon-192.png",
      badge: "/icons/icon-192.png",
      tag: payload.tag || `clotho-${Date.now()}`,
      renotify: true,
      vibrate: [120, 60, 120],
      data: { url: payload.url || "/" },
    })
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const targetUrl = (event.notification.data && event.notification.data.url) || "/";
  event.waitUntil(
    clients.matchAll({ type: "window", includeUncontrolled: true }).then((list) => {
      for (const client of list) {
        if ("focus" in client) {
          client.navigate(targetUrl);
          return client.focus();
        }
      }
      if (clients.openWindow) return clients.openWindow(targetUrl);
    })
  );
});
