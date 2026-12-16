/* Clotho — Native IndexedDB Local-First Storage Engine (Default Pure Local + Optional Cloud Sync) */
window.ClothoLocalStore = (() => {
  const DB_NAME = "clotho_local_db_v1";
  const DB_VERSION = 1;
  const MODE_KEY = "clotho_storage_mode"; // "local" (default) | "cloud_sync"
  const STORES = [
    "kv",
    "tasks",
    "goals",
    "drafts",
    "reviews",
    "memories",
    "schedule_versions",
    "outbox",
  ];

  let _dbPromise = null;
  let _persisted = false;
  let _dirHandle = null;

  function getStorageMode() {
    try {
      const m = localStorage.getItem(MODE_KEY);
      return m === "cloud_sync" ? "cloud_sync" : "local";
    } catch {
      return "local";
    }
  }

  function setStorageMode(mode) {
    const norm = mode === "cloud_sync" ? "cloud_sync" : "local";
    try {
      localStorage.setItem(MODE_KEY, norm);
    } catch {}
    return norm;
  }

  function isAvailable() {
    return typeof window !== "undefined" && Boolean(window.indexedDB);
  }

  function _openDb() {
    if (!isAvailable()) return Promise.reject(new Error("IndexedDB unavailable"));
    if (_dbPromise) return _dbPromise;
    _dbPromise = new Promise((resolve, reject) => {
      const req = window.indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = (ev) => {
        const db = ev.target.result;
        STORES.forEach((name) => {
          if (!db.objectStoreNames.contains(name)) {
            const keyPath = name === "kv" ? "key" : "id";
            db.createObjectStore(name, { keyPath });
          }
        });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error("Failed to open IndexedDB"));
    });
    return _dbPromise;
  }

  async function requestPersistence() {
    try {
      if (navigator.storage && navigator.storage.persisted) {
        _persisted = await navigator.storage.persisted();
        if (!_persisted && navigator.storage.persist) {
          _persisted = await navigator.storage.persist();
        }
      }
    } catch {}
    return _persisted;
  }

  async function _tx(storeName, mode, fn) {
    const db = await _openDb();
    return new Promise((resolve, reject) => {
      const t = db.transaction(storeName, mode);
      const st = t.objectStore(storeName);
      let result;
      try {
        result = fn(st);
      } catch (err) {
        reject(err);
        return;
      }
      t.oncomplete = () => resolve(result && "result" in result ? result.result : result);
      t.onerror = () => reject(t.error || new Error("IndexedDB tx error"));
    });
  }

  async function kvGet(key, fallback = null) {
    if (!isAvailable()) return fallback;
    try {
      const rec = await _tx("kv", "readonly", (st) => st.get(key));
      return rec ? rec.value : fallback;
    } catch {
      return fallback;
    }
  }

  async function kvSet(key, value) {
    if (!isAvailable()) return;
    try {
      await _tx("kv", "readwrite", (st) => st.put({ key, value, updated_at: new Date().toISOString() }));
    } catch {}
  }

  async function getAll(storeName) {
    if (!isAvailable()) return [];
    try {
      const rows = await _tx(storeName, "readonly", (st) => st.getAll());
      return Array.isArray(rows) ? rows : [];
    } catch {
      return [];
    }
  }

  async function putMany(storeName, items = [], { clearFirst = false } = {}) {
    if (!isAvailable()) return;
    const db = await _openDb();
    return new Promise((resolve, reject) => {
      const t = db.transaction(storeName, "readwrite");
      const st = t.objectStore(storeName);
      if (clearFirst) st.clear();
      (items || []).forEach((it) => {
        if (it && it.id) st.put(it);
      });
      t.oncomplete = () => resolve();
      t.onerror = () => reject(t.error);
    });
  }

  async function putOne(storeName, item) {
    if (!isAvailable() || !item || !item.id) return item;
    await _tx(storeName, "readwrite", (st) => st.put(item));
    return item;
  }

  async function enqueueOutbox(entity, op, id, payload = {}) {
    if (!isAvailable()) return;
    const now = new Date().toISOString();
    const rec = {
      id: `${entity}:${id || Math.random().toString(36).slice(2, 10)}`,
      entity,
      op,
      target_id: id || "",
      payload,
      updated_at: now,
    };
    await putOne("outbox", rec);
  }

  async function hydrateFromBootstrapPayload(boot) {
    if (!boot || !isAvailable()) return;
    await Promise.all([
      Array.isArray(boot.tasks) ? putMany("tasks", boot.tasks) : Promise.resolve(),
      Array.isArray(boot.goals) ? putMany("goals", boot.goals) : Promise.resolve(),
      Array.isArray(boot.drafts) ? putMany("drafts", boot.drafts) : Promise.resolve(),
      Array.isArray(boot.reviews) ? putMany("reviews", boot.reviews) : Promise.resolve(),
      Array.isArray(boot.memories) ? putMany("memories", boot.memories) : Promise.resolve(),
      Array.isArray(boot.schedule_versions) ? putMany("schedule_versions", boot.schedule_versions) : Promise.resolve(),
      boot.settings ? kvSet("settings", boot.settings) : Promise.resolve(),
      kvSet("last_sync_at", boot.server_time || new Date().toISOString()),
      kvSet("hydrated_at", new Date().toISOString()),
    ]);
  }

  async function hydrateIfEmpty(requestFn) {
    if (!isAvailable()) return null;
    requestPersistence();
    const hydratedAt = await kvGet("hydrated_at", "");
    if (hydratedAt) return null;
    try {
      const boot = await requestFn("/api/bootstrap");
      await hydrateFromBootstrapPayload(boot);
      return boot;
    } catch {
      return null;
    }
  }

  async function pullFullSnapshotFromCloud(requestFn) {
    const snap = await requestFn("/api/sync/snapshot");
    const d = (snap && snap.data) || {};
    await Promise.all([
      putMany("tasks", d.tasks || [], { clearFirst: true }),
      putMany("goals", d.goals || [], { clearFirst: true }),
      putMany("drafts", d.plan_drafts || [], { clearFirst: true }),
      putMany("reviews", d.reviews || [], { clearFirst: true }),
      putMany("memories", d.user_memories || [], { clearFirst: true }),
      putMany("schedule_versions", d.schedule_versions || [], { clearFirst: true }),
      kvSet("settings", snap.settings || {}),
      kvSet("last_sync_at", snap.server_time || new Date().toISOString()),
      kvSet("hydrated_at", new Date().toISOString()),
    ]);
    return snap;
  }

  async function pushOutboxToCloud(requestFn) {
    const pending = await getAll("outbox");
    if (!pending.length) {
      return { ok: true, applied: 0, skipped: 0, remaining: 0 };
    }
    const operations = pending.map((p) => ({
      entity: p.entity,
      op: p.op,
      id: p.target_id,
      payload: p.payload || {},
      updated_at: p.updated_at || new Date().toISOString(),
    }));
    const res = await requestFn("/api/sync/push", {
      method: "POST",
      body: JSON.stringify({ operations }),
    });
    await putMany("outbox", [], { clearFirst: true });
    if (res && res.server_time) await kvSet("last_sync_at", res.server_time);
    return Object.assign({ remaining: 0 }, res);
  }

  async function pullDeltaFromCloud(requestFn) {
    const since = await kvGet("last_sync_at", "");
    const res = await requestFn(`/api/sync/delta?since=${encodeURIComponent(since || "")}`);
    const delta = (res && res.delta) || {};
    await Promise.all([
      Array.isArray(delta.tasks) && delta.tasks.length ? putMany("tasks", delta.tasks) : Promise.resolve(),
      Array.isArray(delta.goals) && delta.goals.length ? putMany("goals", delta.goals) : Promise.resolve(),
      Array.isArray(delta.plan_drafts) && delta.plan_drafts.length ? putMany("drafts", delta.plan_drafts) : Promise.resolve(),
      Array.isArray(delta.reviews) && delta.reviews.length ? putMany("reviews", delta.reviews) : Promise.resolve(),
      Array.isArray(delta.user_memories) && delta.user_memories.length ? putMany("memories", delta.user_memories) : Promise.resolve(),
      Array.isArray(delta.schedule_versions) && delta.schedule_versions.length ? putMany("schedule_versions", delta.schedule_versions) : Promise.resolve(),
    ]);
    if (res && res.server_time) await kvSet("last_sync_at", res.server_time);
    return res;
  }

  async function getStorageStats() {
    const [tasks, goals, drafts, reviews, memories, versions, outbox, lastSyncAt, hydratedAt] = await Promise.all([
      getAll("tasks"),
      getAll("goals"),
      getAll("drafts"),
      getAll("reviews"),
      getAll("memories"),
      getAll("schedule_versions"),
      getAll("outbox"),
      kvGet("last_sync_at", ""),
      kvGet("hydrated_at", ""),
    ]);
    let estimatedBytes = 0;
    try {
      if (navigator.storage && navigator.storage.estimate) {
        const est = await navigator.storage.estimate();
        estimatedBytes = Number(est.usage || 0);
      }
    } catch {}
    return {
      mode: getStorageMode(),
      persisted: _persisted,
      indexedDbReady: isAvailable(),
      localFolderBound: Boolean(_dirHandle),
      lastSyncAt,
      hydratedAt,
      estimatedBytes,
      counts: {
        tasks: tasks.filter((x) => !x.deleted_at).length,
        goals: goals.filter((x) => !x.deleted_at).length,
        drafts: drafts.filter((x) => !x.deleted_at).length,
        reviews: reviews.filter((x) => !x.deleted_at).length,
        memories: memories.filter((x) => !x.deleted_at).length,
        schedule_versions: versions.length,
        outbox: outbox.length,
      },
    };
  }

  async function buildLocalSnapshotObject() {
    const [tasks, goals, drafts, reviews, memories, versions, settings] = await Promise.all([
      getAll("tasks"),
      getAll("goals"),
      getAll("drafts"),
      getAll("reviews"),
      getAll("memories"),
      getAll("schedule_versions"),
      kvGet("settings", {}),
    ]);
    return {
      app: "Clotho",
      schema_version: 1,
      exported_at: new Date().toISOString(),
      storage_mode: getStorageMode(),
      settings,
      data: { tasks, goals, plan_drafts: drafts, reviews, user_memories: memories, schedule_versions: versions },
    };
  }

  async function exportLocalSnapshotFile() {
    const snap = await buildLocalSnapshotObject();
    const blob = new Blob([JSON.stringify(snap, null, 2)], { type: "application/json;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `clotho-local-snapshot-${new Date().toISOString().slice(0, 10)}.clotho.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return snap;
  }

  async function importLocalSnapshotObject(snap) {
    if (!snap || typeof snap !== "object" || !snap.data) {
      throw new Error("无效的 Clotho 本地快照文件格式。");
    }
    const d = snap.data;
    await Promise.all([
      Array.isArray(d.tasks) ? putMany("tasks", d.tasks, { clearFirst: true }) : Promise.resolve(),
      Array.isArray(d.goals) ? putMany("goals", d.goals, { clearFirst: true }) : Promise.resolve(),
      Array.isArray(d.plan_drafts) ? putMany("drafts", d.plan_drafts, { clearFirst: true }) : Promise.resolve(),
      Array.isArray(d.reviews) ? putMany("reviews", d.reviews, { clearFirst: true }) : Promise.resolve(),
      Array.isArray(d.user_memories) ? putMany("memories", d.user_memories, { clearFirst: true }) : Promise.resolve(),
      Array.isArray(d.schedule_versions) ? putMany("schedule_versions", d.schedule_versions, { clearFirst: true }) : Promise.resolve(),
      snap.settings ? kvSet("settings", snap.settings) : Promise.resolve(),
      kvSet("hydrated_at", new Date().toISOString()),
    ]);
    return getStorageStats();
  }

  async function bindLocalBackupFolder() {
    if (typeof window.showDirectoryPicker !== "function") {
      throw new Error("当前浏览器暂不支持本地目录直写，请使用 Chrome / Edge 桌面版或点击「导出本地快照」。");
    }
    _dirHandle = await window.showDirectoryPicker({ mode: "readwrite" });
    await writeSnapshotToBoundFolder();
    return _dirHandle.name || "已绑定目录";
  }

  async function writeSnapshotToBoundFolder() {
    if (!_dirHandle) return false;
    const snap = await buildLocalSnapshotObject();
    const fileHandle = await _dirHandle.getFileHandle("clotho-local-backup.clotho.json", { create: true });
    const writable = await fileHandle.createWritable();
    await writable.write(JSON.stringify(snap, null, 2));
    await writable.close();
    return true;
  }

  // Mirror successful API responses into local IndexedDB (keeps local store always hot for 0ms reads & offline!)
  async function mirrorApiResponse(path, method, data) {
    if (!isAvailable() || !data || typeof data !== "object") return;
    try {
      const m = String(method || "GET").toUpperCase();
      if (m === "GET") {
        if (path.startsWith("/api/tasks") && Array.isArray(data.tasks)) {
          await putMany("tasks", data.tasks);
        } else if (path.startsWith("/api/goals") && Array.isArray(data.goals)) {
          await putMany("goals", data.goals);
        } else if (path.startsWith("/api/drafts") && Array.isArray(data.drafts)) {
          await putMany("drafts", data.drafts);
        } else if (path.startsWith("/api/reviews") && Array.isArray(data.reviews)) {
          await putMany("reviews", data.reviews);
        } else if (path.startsWith("/api/memories") && Array.isArray(data.memories)) {
          await putMany("memories", data.memories);
        } else if (path.startsWith("/api/schedule/versions") && Array.isArray(data.versions)) {
          await putMany("schedule_versions", data.versions);
        } else if (path.startsWith("/api/bootstrap")) {
          await hydrateFromBootstrapPayload(data);
        }
      } else {
        if (data.task && data.task.id) await putOne("tasks", data.task);
        if (data.memory && data.memory.id) await putOne("memories", data.memory);
        if (data.goal && data.goal.id) await putOne("goals", data.goal);
        if (data.version && data.version.id) await putOne("schedule_versions", data.version);
        if (_dirHandle) writeSnapshotToBoundFolder().catch(() => null);
      }
    } catch {}
  }

  // Offline / Local fallback reader when network is unreachable
  async function readOfflineFallback(path) {
    if (!isAvailable()) return null;
    try {
      if (path.startsWith("/api/tasks")) {
        const u = new URL(path, window.location.origin);
        const dt = u.searchParams.get("scheduled_date");
        const all = (await getAll("tasks")).filter((t) => !t.deleted_at && t.status !== "cancelled");
        return { tasks: dt ? all.filter((t) => t.scheduled_date === dt) : all, _from_local: true };
      }
      if (path.startsWith("/api/goals")) {
        const all = (await getAll("goals")).filter((g) => !g.deleted_at);
        return { goals: all, _from_local: true };
      }
      if (path.startsWith("/api/memories")) {
        const all = (await getAll("memories")).filter((m) => !m.deleted_at);
        return { memories: all, bootstrapped: [], _from_local: true };
      }
      if (path.startsWith("/api/drafts") && !path.includes("/api/drafts/")) {
        const all = (await getAll("drafts")).filter((d) => !d.deleted_at);
        return { drafts: all, _from_local: true };
      }
      if (path.startsWith("/api/reviews") && !path.includes("/api/reviews/")) {
        const all = (await getAll("reviews")).filter((r) => !r.deleted_at);
        return { reviews: all, _from_local: true };
      }
      if (path.startsWith("/api/schedule/versions")) {
        const u = new URL(path, window.location.origin);
        const dt = u.searchParams.get("date");
        const all = await getAll("schedule_versions");
        const filtered = (dt ? all.filter((v) => v.scheduled_date === dt) : all).sort((a, b) => (b.version_num || 0) - (a.version_num || 0));
        return { date: dt || "", versions: filtered, _from_local: true };
      }
    } catch {}
    return null;
  }

  // Offline / Local fallback mutation for core CRUD when network is unreachable (queues to outbox)
  async function applyOfflineMutation(path, method, rawBody) {
    if (!isAvailable()) return null;
    try {
      const m = String(method || "").toUpperCase();
      let payload = {};
      if (typeof rawBody === "string" && rawBody.trim()) {
        try { payload = JSON.parse(rawBody); } catch {}
      } else if (rawBody && typeof rawBody === "object") {
        payload = rawBody;
      }
      const taskPatch = /^\/api\/tasks\/([^/?]+)$/.exec(path);
      if (taskPatch && m === "PATCH") {
        const tid = decodeURIComponent(taskPatch[1]);
        const all = await getAll("tasks");
        const existing = all.find((x) => x.id === tid) || { id: tid };
        const updated = Object.assign({}, existing, payload, { updated_at: new Date().toISOString() });
        await putOne("tasks", updated);
        await enqueueOutbox("tasks", "upsert", tid, updated);
        if (_dirHandle) writeSnapshotToBoundFolder().catch(() => null);
        return { ok: true, task: updated, _from_local: true, _queued_outbox: true };
      }
      const memPatch = /^\/api\/memories\/([^/?]+)$/.exec(path);
      if (memPatch && (m === "PATCH" || m === "DELETE")) {
        const mid = decodeURIComponent(memPatch[1]);
        const all = await getAll("memories");
        const existing = all.find((x) => x.id === mid) || { id: mid };
        const updated = Object.assign(
          {},
          existing,
          m === "DELETE" ? { deleted_at: new Date().toISOString(), is_active: false } : payload,
          { updated_at: new Date().toISOString() }
        );
        await putOne("memories", updated);
        await enqueueOutbox("user_memories", m === "DELETE" ? "delete" : "upsert", mid, updated);
        if (_dirHandle) writeSnapshotToBoundFolder().catch(() => null);
        return { ok: true, memory: updated, _from_local: true, _queued_outbox: true };
      }
    } catch {}
    return null;
  }

  return {
    getStorageMode,
    setStorageMode,
    isAvailable,
    requestPersistence,
    kvGet,
    kvSet,
    getAll,
    putOne,
    putMany,
    enqueueOutbox,
    hydrateIfEmpty,
    hydrateFromBootstrapPayload,
    pullFullSnapshotFromCloud,
    pushOutboxToCloud,
    pullDeltaFromCloud,
    getStorageStats,
    exportLocalSnapshotFile,
    importLocalSnapshotObject,
    bindLocalBackupFolder,
    writeSnapshotToBoundFolder,
    mirrorApiResponse,
    readOfflineFallback,
    applyOfflineMutation,
  };
})();
