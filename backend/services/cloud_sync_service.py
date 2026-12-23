"""True Local SQLite <-> Remote Clotho Cloud bidirectional sync service.

Allows a local Clotho instance (such as the standalone macOS Clotho.app running on
127.0.0.1) to authenticate against a remote Clotho cloud server (default
https://clotho-server.top), pull the full workspace history directly into local
SQLite, and perform idempotent LWW bidirectional sync across all workspace tables.
"""

from __future__ import annotations

import json
import os
import sqlite3
from typing import Any, Dict, List, Optional, Sequence, Tuple
from urllib.parse import urlparse

import httpx

import backend.database as _db_mod
from backend.config import settings
from backend.database import utc_now_iso

DEFAULT_CLOUD_SERVER_URL = os.getenv("CLOTHO_CLOUD_SERVER_URL", "https://clotho-server.top").strip().rstrip("/") or "https://clotho-server.top"
CLOUD_SYNC_CONFIG_KEY = "cloud_sync_config"

# Ordered list of user workspace tables synced between local SQLite and remote cloud.
SYNC_WORKSPACE_TABLES: Tuple[str, ...] = (
    "goals",
    "key_results",
    "goal_tags",
    "tasks",
    "task_execution_logs",
    "life_state_logs",
    "state_decision_audits",
    "plan_drafts",
    "draft_versions",
    "draft_comments",
    "reviews",
    "schedule_versions",
    "user_memories",
    "focus_sessions",
    "agent_sessions",
    "agent_messages",
    "user_challenges",
    "user_skill_benchmarks",
    "user_achievements",
    "local_achievements",
    "user_custom_milestones",
    "reschedule_events",
    "ai_discard_feedback",
    "llm_providers",
)

# Settings keys that belong strictly to the local server/instance and must NOT be overwritten by sync.
_NON_SYNC_SETTING_KEYS = {
    CLOUD_SYNC_CONFIG_KEY,
    "vault_config",
    "vapid_keys",
    "admin_usernames",
    "github_feedback_config",
}

# Settings dicts containing Fernet-encrypted fields that must be decrypted on export & re-encrypted on import.
_ENCRYPTED_SETTING_FIELDS: Dict[str, Tuple[str, str]] = {
    "notion_config": ("token_enc", "token_plain"),
    "apple_calendar_config": ("caldav_password_enc", "caldav_password_plain"),
}


def normalize_server_url(raw_url: Optional[str]) -> str:
    url = (raw_url or "").strip() or DEFAULT_CLOUD_SERVER_URL
    if not url.startswith(("http://", "https://")):
        url = f"https://{url}"
    url = url.rstrip("/")
    parsed = urlparse(url)
    if not parsed.scheme or not parsed.netloc:
        raise ValueError("云端服务器地址格式无效，请输入完整地址（例如 https://clotho-server.top）。")
    return url


def _is_same_local_endpoint(server_url: str, current_host_header: str = "") -> bool:
    parsed = urlparse(server_url)
    host = (parsed.hostname or "").lower()
    if host not in ("127.0.0.1", "localhost", "::1"):
        return False
    if not current_host_header:
        return True
    cur_parsed = urlparse(f"http://{current_host_header}")
    cur_host = (cur_parsed.hostname or "").lower()
    cur_port = cur_parsed.port or 80
    target_port = parsed.port or (443 if parsed.scheme == "https" else 80)
    return cur_host in ("127.0.0.1", "localhost", "::1") and cur_port == target_port


def _load_raw_cloud_config() -> Dict[str, Any]:
    raw = _db_mod.db.get_setting(CLOUD_SYNC_CONFIG_KEY, {})
    return dict(raw) if isinstance(raw, dict) else {}


def _save_raw_cloud_config(cfg: Dict[str, Any]) -> None:
    _db_mod.db.set_setting(CLOUD_SYNC_CONFIG_KEY, cfg)


def get_local_workspace_counts() -> Dict[str, int]:
    counts: Dict[str, int] = {}
    with _db_mod.db.session() as conn:
        for tbl in (
            "tasks",
            "task_execution_logs",
            "life_state_logs",
            "state_decision_audits",
            "goals",
            "plan_drafts",
            "reviews",
            "user_memories",
            "schedule_versions",
            "agent_sessions",
            "llm_providers",
        ):
            try:
                cols = {r["name"] for r in conn.execute(f"PRAGMA table_info({tbl})").fetchall()}
                if "deleted_at" in cols:
                    row = conn.execute(f"SELECT COUNT(*) AS c FROM {tbl} WHERE deleted_at = ''").fetchone()
                else:
                    row = conn.execute(f"SELECT COUNT(*) AS c FROM {tbl}").fetchone()
                counts[tbl] = int(row["c"]) if row else 0
            except Exception:
                counts[tbl] = 0
    return counts


def get_remote_sync_status() -> Dict[str, Any]:
    cfg = _load_raw_cloud_config()
    token_plain = settings.decrypt_secret(cfg.get("token_enc", "")) if cfg.get("token_enc") else ""
    connected = bool(token_plain)
    return {
        "ok": True,
        "connected": connected,
        "server_url": cfg.get("server_url") or DEFAULT_CLOUD_SERVER_URL,
        "default_server_url": DEFAULT_CLOUD_SERVER_URL,
        "username": cfg.get("username", "") if connected else "",
        "display_name": cfg.get("display_name", "") if connected else "",
        "connected_at": cfg.get("connected_at", "") if connected else "",
        "last_pull_at": cfg.get("last_pull_at", ""),
        "last_push_at": cfg.get("last_push_at", ""),
        "last_sync_at": cfg.get("last_sync_at", ""),
        "last_sync_summary": cfg.get("last_sync_summary") or {},
        "local_counts": get_local_workspace_counts(),
    }


def export_workspace_snapshot(include_secrets: bool = False) -> Dict[str, Any]:
    """Export all workspace tables and safe settings from the current user's SQLite DB."""
    data: Dict[str, List[Dict[str, Any]]] = {}
    with _db_mod.db.session() as conn:
        for tbl in SYNC_WORKSPACE_TABLES:
            try:
                rows = [dict(r) for r in conn.execute(f"SELECT * FROM {tbl}").fetchall()]
            except Exception:
                rows = []
            if tbl == "llm_providers":
                sanitized: List[Dict[str, Any]] = []
                for row in rows:
                    item = dict(row)
                    enc = str(item.get("api_key_enc") or "")
                    item["api_key_enc"] = ""
                    if include_secrets and enc:
                        plain = settings.decrypt_secret(enc)
                        if plain:
                            item["api_key_plain"] = plain
                    sanitized.append(item)
                rows = sanitized
            data[tbl] = rows

        raw_settings = _db_mod.db.get_all_settings()

    exported_settings: Dict[str, Any] = {}
    for k, v in (raw_settings or {}).items():
        if k in _NON_SYNC_SETTING_KEYS:
            continue
        if k in _ENCRYPTED_SETTING_FIELDS and isinstance(v, dict):
            enc_field, plain_field = _ENCRYPTED_SETTING_FIELDS[k]
            copied = dict(v)
            enc_val = str(copied.get(enc_field) or "")
            copied[enc_field] = ""
            if include_secrets and enc_val:
                plain_val = settings.decrypt_secret(enc_val)
                if plain_val:
                    copied[plain_field] = plain_val
            exported_settings[k] = copied
        else:
            exported_settings[k] = v

    return {
        "ok": True,
        "schema_version": 2,
        "server_time": utc_now_iso(),
        "settings": exported_settings,
        "counts": {k: len(v) for k, v in data.items()},
        "data": data,
    }


def _table_schema(conn, tbl: str) -> Tuple[List[str], List[str]]:
    """Return (all_column_names, primary_key_column_names) for a SQLite table."""
    info = conn.execute(f"PRAGMA table_info({tbl})").fetchall()
    cols = [str(r["name"]) for r in info]
    pks = [str(r["name"]) for r in sorted(info, key=lambda x: int(x["pk"] or 0)) if int(r["pk"] or 0) > 0]
    return cols, pks


def _extract_row_timestamp(row: Dict[str, Any]) -> str:
    for col in ("updated_at", "created_at", "completed_at", "unlocked_at"):
        val = row.get(col)
        if val:
            return str(val).strip()
    return ""


def merge_workspace_snapshot(
    snapshot: Dict[str, Any],
    *,
    replace_existing: bool = False,
) -> Dict[str, Any]:
    """Idempotently merge a remote snapshot into the active user's SQLite DB using LWW."""
    raw_data = snapshot.get("data") if isinstance(snapshot.get("data"), dict) else {}
    raw_settings = snapshot.get("settings") if isinstance(snapshot.get("settings"), dict) else {}

    applied_by_table: Dict[str, int] = {}
    skipped_by_table: Dict[str, int] = {}
    total_applied = 0
    total_skipped = 0

    with _db_mod.db.session() as conn:
        conn.execute("PRAGMA foreign_keys = OFF")
        try:
            for tbl in SYNC_WORKSPACE_TABLES:
                incoming_rows = raw_data.get(tbl)
                if not isinstance(incoming_rows, list) or not incoming_rows:
                    continue
                cols, pk_cols = _table_schema(conn, tbl)
                if not cols or not pk_cols:
                    continue
                col_set = set(cols)
                ts_col = "updated_at" if "updated_at" in col_set else ("created_at" if "created_at" in col_set else "")

                tbl_applied = 0
                tbl_skipped = 0

                for raw_row in incoming_rows:
                    if not isinstance(raw_row, dict):
                        continue
                    row = dict(raw_row)

                    # Re-encrypt provider API keys with this instance's local Fernet key
                    if tbl == "llm_providers":
                        plain_key = str(row.pop("api_key_plain", "") or "").strip()
                        if plain_key:
                            row["api_key_enc"] = settings.encrypt_secret(plain_key)
                        else:
                            # Preserve local encrypted key if same provider already exists locally
                            existing_key = conn.execute(
                                "SELECT api_key_enc FROM llm_providers WHERE id = ?",
                                (str(row.get("id") or ""),),
                            ).fetchone()
                            if existing_key and existing_key["api_key_enc"]:
                                row["api_key_enc"] = existing_key["api_key_enc"]
                            else:
                                row["api_key_enc"] = ""

                    # Ensure primary key values exist
                    if any(pk not in row or row[pk] in (None, "") for pk in pk_cols):
                        tbl_skipped += 1
                        continue

                    pk_where = " AND ".join(f"{pk} = ?" for pk in pk_cols)
                    pk_vals = [row[pk] for pk in pk_cols]

                    if not replace_existing:
                        existing = conn.execute(
                            f"SELECT * FROM {tbl} WHERE {pk_where}",
                            pk_vals,
                        ).fetchone()
                        if existing is not None:
                            if ts_col:
                                ex_ts = str(existing[ts_col] or "").strip()
                                in_ts = str(row.get(ts_col) or _extract_row_timestamp(row) or "").strip()
                                if ex_ts and in_ts and ex_ts > in_ts:
                                    tbl_skipped += 1
                                    continue
                                if ex_ts and not in_ts:
                                    tbl_skipped += 1
                                    continue

                    # Keep only columns present in local schema (forward/backward compatible)
                    insert_cols = [c for c in cols if c in row]
                    if not insert_cols:
                        tbl_skipped += 1
                        continue
                    placeholders = ", ".join("?" for _ in insert_cols)
                    col_list_sql = ", ".join(insert_cols)
                    values: List[Any] = []
                    for c in insert_cols:
                        val = row[c]
                        if isinstance(val, (dict, list)):
                            val = json.dumps(val, ensure_ascii=False)
                        elif isinstance(val, bool):
                            val = 1 if val else 0
                        values.append(val)

                    try:
                        conn.execute(
                            f"INSERT OR REPLACE INTO {tbl} ({col_list_sql}) VALUES ({placeholders})",
                            values,
                        )
                        tbl_applied += 1
                    except sqlite3.IntegrityError:
                        tbl_skipped += 1
                        continue

                if tbl_applied:
                    applied_by_table[tbl] = tbl_applied
                    total_applied += tbl_applied
                if tbl_skipped:
                    skipped_by_table[tbl] = tbl_skipped
                    total_skipped += tbl_skipped
        finally:
            conn.execute("PRAGMA foreign_keys = ON")

    settings_applied = 0
    for k, v in raw_settings.items():
        if k in _NON_SYNC_SETTING_KEYS:
            continue
        if k in _ENCRYPTED_SETTING_FIELDS and isinstance(v, dict):
            enc_field, plain_field = _ENCRYPTED_SETTING_FIELDS[k]
            existing_cfg = _db_mod.db.get_setting(k, {})
            existing_cfg = dict(existing_cfg) if isinstance(existing_cfg, dict) else {}
            merged_cfg = dict(v)
            plain_secret = str(merged_cfg.pop(plain_field, "") or "").strip()
            if plain_secret:
                merged_cfg[enc_field] = settings.encrypt_secret(plain_secret)
            elif existing_cfg.get(enc_field):
                merged_cfg[enc_field] = existing_cfg[enc_field]
            else:
                merged_cfg[enc_field] = ""
            _db_mod.db.set_setting(k, merged_cfg)
        else:
            _db_mod.db.set_setting(k, v)
        settings_applied += 1

    return {
        "ok": True,
        "applied": total_applied,
        "skipped": total_skipped,
        "settings_applied": settings_applied,
        "tables": applied_by_table,
        "skipped_tables": skipped_by_table,
        "local_counts": get_local_workspace_counts(),
        "server_time": utc_now_iso(),
    }


def _build_http_client(timeout: float = 30.0) -> httpx.Client:
    return httpx.Client(timeout=timeout, follow_redirects=True)


def connect_remote_cloud(
    *,
    server_url: str,
    username: str,
    password: str,
    current_host_header: str = "",
) -> Dict[str, Any]:
    """Authenticate against a remote Clotho server and store the encrypted cloud JWT locally."""
    norm_url = normalize_server_url(server_url)
    if _is_same_local_endpoint(norm_url, current_host_header):
        raise ValueError("云端同步地址不能指向当前本地服务本身，请填写云端服务器地址（例如 https://clotho-server.top）。")

    uname = (username or "").strip()
    pwd = password or ""
    if not uname or not pwd:
        raise ValueError("请输入云端账号的用户名和密码。")

    try:
        with _build_http_client(timeout=20.0) as client:
            resp = client.post(
                f"{norm_url}/api/auth/login",
                json={"username": uname, "password": pwd},
                headers={"Accept": "application/json"},
            )
    except httpx.TimeoutException:
        raise RuntimeError(f"连接云端服务器超时（{norm_url}），请检查网络后重试。")
    except httpx.HTTPError as exc:
        raise RuntimeError(f"无法连接到云端服务器（{norm_url}）：{exc}")

    if resp.status_code == 401:
        raise PermissionError(f"云端账号或密码错误，请确认你在 {norm_url} 使用的登录凭据。")
    if resp.status_code >= 400:
        detail = ""
        try:
            detail = str(resp.json().get("detail") or "")
        except Exception:
            detail = resp.text[:200]
        raise RuntimeError(f"云端登录失败（HTTP {resp.status_code}）：{detail or '请稍后重试'}")

    payload = resp.json() if resp.content else {}
    token = str(payload.get("token") or "").strip()
    if not token:
        raise RuntimeError("云端登录响应缺少访问令牌，请确认目标服务器版本正确。")

    user_info = payload.get("user") if isinstance(payload.get("user"), dict) else {}
    now = utc_now_iso()
    cfg = _load_raw_cloud_config()
    cfg.update(
        {
            "server_url": norm_url,
            "username": str(user_info.get("username") or uname),
            "display_name": str(user_info.get("display_name") or user_info.get("username") or uname),
            "token_enc": settings.encrypt_secret(token),
            "connected_at": now,
        }
    )
    _save_raw_cloud_config(cfg)
    return get_remote_sync_status()


def disconnect_remote_cloud() -> Dict[str, Any]:
    cfg = _load_raw_cloud_config()
    cfg["token_enc"] = ""
    cfg["username"] = ""
    cfg["display_name"] = ""
    cfg["connected_at"] = ""
    _save_raw_cloud_config(cfg)
    return get_remote_sync_status()


def _require_remote_credentials(current_host_header: str = "") -> Tuple[str, str, Dict[str, Any]]:
    cfg = _load_raw_cloud_config()
    norm_url = normalize_server_url(cfg.get("server_url") or DEFAULT_CLOUD_SERVER_URL)
    if _is_same_local_endpoint(norm_url, current_host_header):
        raise ValueError("云端同步地址不能指向本地自身，请先修改为云端地址（如 https://clotho-server.top）。")
    token = settings.decrypt_secret(cfg.get("token_enc", "")) if cfg.get("token_enc") else ""
    if not token:
        raise PermissionError("尚未连接云端账号，请先在下方登录你的云端 Clotho 账号后再同步。")
    return norm_url, token, cfg


def pull_from_remote_cloud(
    *,
    replace_existing: bool = False,
    current_host_header: str = "",
) -> Dict[str, Any]:
    """Fetch full snapshot from remote Clotho cloud and merge directly into local SQLite."""
    norm_url, token, cfg = _require_remote_credentials(current_host_header)
    try:
        with _build_http_client(timeout=45.0) as client:
            resp = client.get(
                f"{norm_url}/api/sync/snapshot",
                params={"include_secrets": "1"},
                headers={"Authorization": f"Bearer {token}", "Accept": "application/json"},
            )
    except httpx.TimeoutException:
        raise RuntimeError(f"从云端拉取数据超时（{norm_url}），请检查网络后重试。")
    except httpx.HTTPError as exc:
        raise RuntimeError(f"连接云端服务器失败（{norm_url}）：{exc}")

    if resp.status_code == 401:
        raise PermissionError("云端登录会话已失效，请重新登录云端账号后再拉取。")
    if resp.status_code >= 400:
        detail = ""
        try:
            detail = str(resp.json().get("detail") or "")
        except Exception:
            detail = resp.text[:200]
        raise RuntimeError(f"云端拉取失败（HTTP {resp.status_code}）：{detail or '请稍后重试'}")

    snap = resp.json()
    result = merge_workspace_snapshot(snap, replace_existing=replace_existing)
    now = utc_now_iso()
    cfg["last_pull_at"] = now
    cfg["last_sync_at"] = now
    cfg["last_sync_summary"] = {
        "mode": "pull",
        "applied": result["applied"],
        "skipped": result["skipped"],
        "settings_applied": result["settings_applied"],
        "tables": result["tables"],
        "at": now,
    }
    _save_raw_cloud_config(cfg)

    return {
        "ok": True,
        "server_url": norm_url,
        "applied": result["applied"],
        "skipped": result["skipped"],
        "settings_applied": result["settings_applied"],
        "tables": result["tables"],
        "counts": snap.get("counts") or {},
        "local_counts": result["local_counts"],
        "server_time": now,
        "status": get_remote_sync_status(),
    }


def _chunk_snapshot_payloads(snapshot: Dict[str, Any], max_bytes: int = 450_000) -> List[Dict[str, Any]]:
    """Split a full snapshot into size-bounded merge payloads so large histories never hit 413."""
    data = snapshot.get("data") if isinstance(snapshot.get("data"), dict) else {}
    settings_map = snapshot.get("settings") if isinstance(snapshot.get("settings"), dict) else {}
    chunks: List[Dict[str, Any]] = []

    current_data: Dict[str, List[Dict[str, Any]]] = {}
    current_size = 0

    def _flush(include_settings: bool = False) -> None:
        nonlocal current_data, current_size
        if current_data or include_settings:
            chunks.append(
                {
                    "schema_version": snapshot.get("schema_version", 2),
                    "data": current_data,
                    "settings": settings_map if include_settings else {},
                }
            )
            current_data = {}
            current_size = 0

    for tbl, rows in data.items():
        if not isinstance(rows, list) or not rows:
            continue
        for row in rows:
            row_bytes = len(json.dumps(row, ensure_ascii=False).encode("utf-8")) + 16
            if current_size > 0 and current_size + row_bytes > max_bytes:
                _flush(include_settings=False)
            current_data.setdefault(tbl, []).append(row)
            current_size += row_bytes

    _flush(include_settings=True)
    return chunks or [{"schema_version": 2, "data": {}, "settings": settings_map}]


def push_to_remote_cloud(*, current_host_header: str = "") -> Dict[str, Any]:
    """Push local SQLite workspace snapshot to remote Clotho cloud via LWW merge."""
    norm_url, token, cfg = _require_remote_credentials(current_host_header)
    local_snap = export_workspace_snapshot(include_secrets=True)
    chunks = _chunk_snapshot_payloads(local_snap)

    total_applied = 0
    total_skipped = 0
    total_settings = 0

    try:
        with _build_http_client(timeout=45.0) as client:
            for chunk in chunks:
                resp = client.post(
                    f"{norm_url}/api/sync/merge_snapshot",
                    json=chunk,
                    headers={"Authorization": f"Bearer {token}", "Accept": "application/json"},
                )
                if resp.status_code == 401:
                    raise PermissionError("云端登录会话已失效，请重新登录云端账号后再同步。")
                if resp.status_code == 404:
                    # Graceful fallback for older cloud servers without /api/sync/merge_snapshot
                    return _fallback_legacy_push(client, norm_url, token, cfg, local_snap)
                if resp.status_code >= 400:
                    detail = ""
                    try:
                        detail = str(resp.json().get("detail") or "")
                    except Exception:
                        detail = resp.text[:200]
                    raise RuntimeError(f"推送到云端失败（HTTP {resp.status_code}）：{detail or '请稍后重试'}")
                body = resp.json() if resp.content else {}
                total_applied += int(body.get("applied") or 0)
                total_skipped += int(body.get("skipped") or 0)
                total_settings += int(body.get("settings_applied") or 0)
    except (PermissionError, RuntimeError):
        raise
    except httpx.TimeoutException:
        raise RuntimeError(f"推送本地数据到云端超时（{norm_url}），请检查网络后重试。")
    except httpx.HTTPError as exc:
        raise RuntimeError(f"连接云端服务器失败（{norm_url}）：{exc}")

    now = utc_now_iso()
    cfg["last_push_at"] = now
    cfg["last_sync_at"] = now
    cfg["last_sync_summary"] = {
        "mode": "push",
        "applied": total_applied,
        "skipped": total_skipped,
        "settings_applied": total_settings,
        "at": now,
    }
    _save_raw_cloud_config(cfg)

    return {
        "ok": True,
        "server_url": norm_url,
        "applied": total_applied,
        "skipped": total_skipped,
        "settings_applied": total_settings,
        "server_time": now,
        "status": get_remote_sync_status(),
    }


def _fallback_legacy_push(
    client: httpx.Client,
    norm_url: str,
    token: str,
    cfg: Dict[str, Any],
    local_snap: Dict[str, Any],
) -> Dict[str, Any]:
    data = local_snap.get("data") or {}
    ops: List[Dict[str, Any]] = []
    for t in data.get("tasks") or []:
        ops.append(
            {
                "entity": "tasks",
                "op": "delete" if t.get("deleted_at") else "upsert",
                "id": str(t.get("id") or ""),
                "payload": t,
                "updated_at": str(t.get("updated_at") or ""),
            }
        )
    for m in data.get("user_memories") or []:
        ops.append(
            {
                "entity": "user_memories",
                "op": "delete" if m.get("deleted_at") else "upsert",
                "id": str(m.get("id") or ""),
                "payload": m,
                "updated_at": str(m.get("updated_at") or ""),
            }
        )
    applied = 0
    skipped = 0
    for i in range(0, len(ops), 150):
        batch = ops[i : i + 150]
        resp = client.post(
            f"{norm_url}/api/sync/push",
            json={"operations": batch},
            headers={"Authorization": f"Bearer {token}", "Accept": "application/json"},
        )
        if resp.status_code >= 400:
            raise RuntimeError(f"旧版云端推送失败（HTTP {resp.status_code}）。")
        body = resp.json() if resp.content else {}
        applied += int(body.get("applied") or 0)
        skipped += int(body.get("skipped") or 0)

    now = utc_now_iso()
    cfg["last_push_at"] = now
    cfg["last_sync_at"] = now
    _save_raw_cloud_config(cfg)
    return {
        "ok": True,
        "server_url": norm_url,
        "applied": applied,
        "skipped": skipped,
        "settings_applied": 0,
        "legacy_fallback": True,
        "server_time": now,
        "status": get_remote_sync_status(),
    }


def sync_with_remote_cloud(*, current_host_header: str = "") -> Dict[str, Any]:
    """Full bidirectional LWW sync: pull cloud updates into local SQLite, then push local updates to cloud."""
    pulled = pull_from_remote_cloud(replace_existing=False, current_host_header=current_host_header)
    pushed = push_to_remote_cloud(current_host_header=current_host_header)
    now = utc_now_iso()
    cfg = _load_raw_cloud_config()
    cfg["last_sync_at"] = now
    cfg["last_sync_summary"] = {
        "mode": "bidirectional",
        "pulled": pulled["applied"],
        "pushed": pushed["applied"],
        "at": now,
    }
    _save_raw_cloud_config(cfg)
    return {
        "ok": True,
        "server_url": pulled["server_url"],
        "pulled": pulled,
        "pushed": pushed,
        "local_counts": get_local_workspace_counts(),
        "server_time": now,
        "status": get_remote_sync_status(),
    }
