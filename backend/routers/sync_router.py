from __future__ import annotations

import json
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, Field

import backend.database as _db_mod
from backend.auth import require_auth, require_auth_payload
from backend.database import new_id, utc_now_iso
from backend.services.cloud_sync_service import (
    DEFAULT_CLOUD_SERVER_URL,
    connect_remote_cloud,
    disconnect_remote_cloud,
    export_workspace_snapshot,
    get_remote_sync_status,
    merge_workspace_snapshot,
    pull_from_remote_cloud,
    push_to_remote_cloud,
    sync_with_remote_cloud,
)
from backend.services.execution_log_service import attach_execution_logs_to_tasks
from backend.services.focus_service import get_focus_status
from backend.services.llm_router import llm_router
from backend.services.memory_service import list_memories
from backend.services.schedule_version_service import list_schedule_versions
from backend.services.sop_engine import get_local_now

router = APIRouter(prefix="/api", tags=["sync_bootstrap"], dependencies=[Depends(require_auth)])


def _safe_json(raw: Any, default: Any) -> Any:
    if isinstance(raw, (dict, list)):
        return raw
    try:
        v = json.loads(raw or "")
        return v if v is not None else default
    except Exception:
        return default


def _serialize_task(r: Dict[str, Any]) -> Dict[str, Any]:
    d = dict(r)
    d["is_locked"] = bool(d.get("is_locked"))
    d["sub_items"] = _safe_json(d.pop("sub_items_json", "[]"), [])
    return d


@router.get("/bootstrap")
def get_workspace_bootstrap(
    date: Optional[str] = Query(default=None),
    auth_payload: dict = Depends(require_auth_payload),
):
    """Single-round-trip aggregated workspace bootstrap payload (reduces cross-border RTT dramatically)."""
    tz_name = _db_mod.db.get_setting("timezone", "Asia/Shanghai")
    today_s = (date or "").strip() or get_local_now(tz_name).strftime("%Y-%m-%d")
    cur_year = today_s[:4]

    with _db_mod.db.session() as conn:
        today_tasks = [
            _serialize_task(dict(r))
            for r in conn.execute(
                """
                SELECT * FROM tasks
                WHERE deleted_at = '' AND status != 'cancelled' AND scheduled_date = ?
                ORDER BY CASE WHEN start_time = '' THEN 1 ELSE 0 END, start_time ASC, created_at ASC
                """,
                (today_s,),
            ).fetchall()
        ]
        all_recent_tasks = [
            _serialize_task(dict(r))
            for r in conn.execute(
                """
                SELECT * FROM tasks
                WHERE deleted_at = '' AND status != 'cancelled'
                ORDER BY scheduled_date DESC, start_time ASC
                LIMIT 200
                """
            ).fetchall()
        ]
        attach_execution_logs_to_tasks(today_tasks, conn=conn)
        attach_execution_logs_to_tasks(all_recent_tasks, conn=conn)
        goals = [
            dict(r)
            for r in conn.execute(
                "SELECT * FROM goals WHERE deleted_at = '' AND is_draft = 0 ORDER BY level ASC, period_key DESC, updated_at DESC LIMIT 80"
            ).fetchall()
        ]
        for g in goals:
            g["key_results"] = [
                dict(kr)
                for kr in conn.execute(
                    "SELECT * FROM key_results WHERE goal_id = ? ORDER BY sort_order ASC",
                    (g["id"],),
                ).fetchall()
            ]
        goal_tags = [
            dict(r)
            for r in conn.execute(
                "SELECT * FROM goal_tags WHERE year_key = ? AND deleted_at = '' ORDER BY created_at ASC",
                (cur_year,),
            ).fetchall()
        ]
        drafts = [
            dict(r)
            for r in conn.execute(
                "SELECT * FROM plan_drafts WHERE deleted_at = '' ORDER BY updated_at DESC LIMIT 40"
            ).fetchall()
        ]
        reviews = [
            dict(r)
            for r in conn.execute(
                "SELECT id, level, period_key, title, completion_rate, p0_rate, total_tasks, completed_tasks, metrics_json, model_used, created_at FROM reviews WHERE deleted_at = '' ORDER BY created_at DESC LIMIT 30"
            ).fetchall()
        ]
        for rv in reviews:
            rv["metrics"] = _safe_json(rv.pop("metrics_json", "{}"), {})

        all_settings = _db_mod.db.get_all_settings()

    uid = str(auth_payload.get("uid") or "").strip()
    sub = str(auth_payload.get("sub") or "owner").strip()
    profile_obj: Dict[str, Any] = {"username": sub}
    with _db_mod.db.auth_session() as aconn:
        urow = aconn.execute("SELECT id, username, display_name, email, bio, role FROM users WHERE id = ?", (uid,)).fetchone() if uid else None
        if not urow:
            urow = aconn.execute("SELECT id, username, display_name, email, bio, role FROM users WHERE lower(username) = lower(?)", (sub,)).fetchone()
        if urow:
            profile_obj = dict(urow)

    return {
        "ok": True,
        "server_time": utc_now_iso(),
        "date": today_s,
        "profile": profile_obj,
        "settings": all_settings,
        "providers": llm_router.list_providers(include_secret=False),
        "today_tasks": today_tasks,
        "tasks": all_recent_tasks,
        "goals": goals,
        "goal_tags": goal_tags,
        "drafts": drafts,
        "reviews": reviews,
        "schedule_versions": list_schedule_versions(today_s),
        "memories": list_memories(),
        "focus": get_focus_status(),
    }


@router.get("/sync/snapshot")
def get_full_sync_snapshot(include_secrets: bool = Query(default=False)):
    """Full user workspace export for migrating cloud data into local SQLite, IndexedDB, or backups."""
    return export_workspace_snapshot(include_secrets=include_secrets)


class MergeSnapshotRequest(BaseModel):
    schema_version: int = Field(default=2)
    data: Dict[str, List[Dict[str, Any]]] = Field(default_factory=dict)
    settings: Dict[str, Any] = Field(default_factory=dict)
    replace_existing: bool = Field(default=False)


@router.post("/sync/merge_snapshot")
def merge_sync_snapshot(body: MergeSnapshotRequest):
    """Idempotent LWW merge of workspace tables and settings into this server's SQLite DB."""
    return merge_workspace_snapshot(
        {"data": body.data, "settings": body.settings},
        replace_existing=body.replace_existing,
    )


class RemoteCloudConnectRequest(BaseModel):
    server_url: str = Field(default=DEFAULT_CLOUD_SERVER_URL, max_length=256)
    username: str = Field(..., min_length=1, max_length=64)
    password: str = Field(..., min_length=1, max_length=128)


class RemoteCloudPullRequest(BaseModel):
    replace_existing: bool = Field(default=False)


@router.get("/sync/remote/config")
def remote_sync_config(request: Request):
    """Return remote cloud sync connection status, server URL, and local SQLite entity counts."""
    status = get_remote_sync_status()
    host = (request.headers.get("host") or request.url.hostname or "").lower()
    is_local_runtime = host.startswith("127.0.0.1") or host.startswith("localhost") or host.startswith("[::1]")
    status["is_local_runtime"] = is_local_runtime
    return status


@router.post("/sync/remote/connect")
def remote_sync_connect(body: RemoteCloudConnectRequest, request: Request):
    """Authenticate against remote Clotho cloud server (default https://clotho-server.top) and save encrypted token."""
    try:
        status = connect_remote_cloud(
            server_url=body.server_url,
            username=body.username,
            password=body.password,
            current_host_header=request.headers.get("host") or "",
        )
        host = (request.headers.get("host") or "").lower()
        status["is_local_runtime"] = host.startswith("127.0.0.1") or host.startswith("localhost") or host.startswith("[::1]")
        return status
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except PermissionError as exc:
        raise HTTPException(status_code=401, detail=str(exc))
    except RuntimeError as exc:
        raise HTTPException(status_code=502, detail=str(exc))


@router.post("/sync/remote/disconnect")
def remote_sync_disconnect(request: Request):
    status = disconnect_remote_cloud()
    host = (request.headers.get("host") or "").lower()
    status["is_local_runtime"] = host.startswith("127.0.0.1") or host.startswith("localhost") or host.startswith("[::1]")
    return status


@router.post("/sync/remote/pull")
def remote_sync_pull(request: Request, body: Optional[RemoteCloudPullRequest] = None):
    """Pull full history from remote Clotho cloud server directly into local SQLite."""
    try:
        return pull_from_remote_cloud(
            replace_existing=bool(body and body.replace_existing),
            current_host_header=request.headers.get("host") or "",
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except PermissionError as exc:
        raise HTTPException(status_code=401, detail=str(exc))
    except RuntimeError as exc:
        raise HTTPException(status_code=502, detail=str(exc))


@router.post("/sync/remote/push")
def remote_sync_push(request: Request):
    """Push local SQLite workspace changes up to the connected remote Clotho cloud server."""
    try:
        return push_to_remote_cloud(current_host_header=request.headers.get("host") or "")
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except PermissionError as exc:
        raise HTTPException(status_code=401, detail=str(exc))
    except RuntimeError as exc:
        raise HTTPException(status_code=502, detail=str(exc))


@router.post("/sync/remote/sync")
def remote_sync_bidirectional(request: Request):
    """Bidirectional LWW sync between local SQLite and connected remote Clotho cloud server."""
    try:
        return sync_with_remote_cloud(current_host_header=request.headers.get("host") or "")
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except PermissionError as exc:
        raise HTTPException(status_code=401, detail=str(exc))
    except RuntimeError as exc:
        raise HTTPException(status_code=502, detail=str(exc))


@router.get("/sync/delta")
def get_incremental_sync_delta(since: str = Query(default="")):
    """Lightweight incremental pull returning only entities modified since `since` ISO timestamp."""
    s = (since or "").strip()
    out: Dict[str, List[Dict[str, Any]]] = {}
    ts_tables = {
        "tasks": "updated_at",
        "task_execution_logs": "updated_at",
        "life_state_logs": "updated_at",
        "state_decision_audits": "updated_at",
        "goals": "updated_at",
        "key_results": "updated_at",
        "plan_drafts": "updated_at",
        "reviews": "created_at",
        "schedule_versions": "created_at",
        "user_memories": "updated_at",
        "focus_sessions": "created_at",
        "agent_sessions": "updated_at",
    }
    with _db_mod.db.session() as conn:
        for tbl, col in ts_tables.items():
            try:
                if s:
                    rows = conn.execute(f"SELECT * FROM {tbl} WHERE {col} >= ? ORDER BY {col} ASC LIMIT 300", (s,)).fetchall()
                else:
                    rows = conn.execute(f"SELECT * FROM {tbl} ORDER BY {col} DESC LIMIT 200").fetchall()
                out[tbl] = [dict(r) for r in rows]
            except Exception:
                out[tbl] = []
    return {
        "ok": True,
        "since": s,
        "server_time": utc_now_iso(),
        "delta": out,
    }


class SyncPushOperation(BaseModel):
    entity: str = Field(..., pattern="^(tasks|task|user_memories|memory|settings)$")
    op: str = Field(default="upsert", pattern="^(upsert|delete)$")
    id: str = Field(default="", max_length=80)
    payload: Dict[str, Any] = Field(default_factory=dict)
    updated_at: str = Field(default="")


class SyncPushRequest(BaseModel):
    operations: List[SyncPushOperation] = Field(default_factory=list, max_length=200)


@router.post("/sync/push")
def push_local_sync_batch(body: SyncPushRequest):
    """Idempotent LWW batch merge of local IndexedDB outbox mutations to cloud SQLite."""
    now = utc_now_iso()
    applied = 0
    skipped = 0

    with _db_mod.db.session() as conn:
        for item in body.operations:
            ent = "tasks" if item.entity in ("tasks", "task") else ("user_memories" if item.entity in ("user_memories", "memory") else item.entity)
            p = item.payload or {}
            oid = (item.id or str(p.get("id") or "")).strip()
            ts = (item.updated_at or str(p.get("updated_at") or "") or now).strip()

            if ent == "tasks":
                if not oid:
                    oid = new_id("tsk")
                existing = conn.execute("SELECT updated_at FROM tasks WHERE id = ?", (oid,)).fetchone()
                if existing and existing["updated_at"] and existing["updated_at"] > ts:
                    skipped += 1
                    continue
                if item.op == "delete":
                    conn.execute("UPDATE tasks SET deleted_at = ?, updated_at = ? WHERE id = ?", (ts, ts, oid))
                    applied += 1
                    continue
                sub_json = json.dumps(p.get("sub_items") or [], ensure_ascii=False)
                if existing:
                    conn.execute(
                        """
                        UPDATE tasks
                        SET title = ?, description = ?, priority = ?, scheduled_date = ?,
                            start_time = ?, end_time = ?, duration_minutes = ?, status = ?,
                            is_locked = ?, defer_reason = ?, progress_note = ?,
                            sub_items_json = ?, deleted_at = ?, updated_at = ?
                        WHERE id = ?
                        """,
                        (
                            str(p.get("title") or ""),
                            str(p.get("description") or ""),
                            str(p.get("priority") or "P1"),
                            str(p.get("scheduled_date") or ""),
                            str(p.get("start_time") or ""),
                            str(p.get("end_time") or ""),
                            int(p.get("duration_minutes") or 30),
                            str(p.get("status") or "todo"),
                            1 if p.get("is_locked") else 0,
                            str(p.get("defer_reason") or ""),
                            str(p.get("progress_note") or ""),
                            sub_json,
                            str(p.get("deleted_at") or ""),
                            ts,
                            oid,
                        ),
                    )
                else:
                    conn.execute(
                        """
                        INSERT INTO tasks (
                            id, title, description, priority, plan_level, scheduled_date,
                            start_time, end_time, duration_minutes, remind_before_minutes,
                            remind_at, reminder_sent_at, status, is_locked, defer_reason,
                            progress_note, completed_at, deleted_at,
                            recurrence_rule, recurrence_series_id, recurrence_end_date,
                            schedule_mode, time_slot_label, sub_items_json,
                            goal_id, notion_page_id, created_at, updated_at
                        )
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, '', '', ?, ?, ?, ?, '', ?, '', '', '', 'strict', '', ?, ?, '', ?, ?)
                        """,
                        (
                            oid,
                            str(p.get("title") or "未命名任务"),
                            str(p.get("description") or ""),
                            str(p.get("priority") or "P1"),
                            str(p.get("plan_level") or "day"),
                            str(p.get("scheduled_date") or ""),
                            str(p.get("start_time") or ""),
                            str(p.get("end_time") or ""),
                            int(p.get("duration_minutes") or 30),
                            str(p.get("status") or "todo"),
                            1 if p.get("is_locked") else 0,
                            str(p.get("defer_reason") or ""),
                            str(p.get("progress_note") or ""),
                            str(p.get("deleted_at") or ""),
                            sub_json,
                            p.get("goal_id"),
                            str(p.get("created_at") or ts),
                            ts,
                        ),
                    )
                applied += 1

            elif ent == "user_memories":
                if not oid:
                    oid = new_id("mem")
                existing = conn.execute("SELECT updated_at FROM user_memories WHERE id = ?", (oid,)).fetchone()
                if existing and existing["updated_at"] and existing["updated_at"] > ts:
                    skipped += 1
                    continue
                if item.op == "delete":
                    conn.execute("UPDATE user_memories SET deleted_at = ?, is_active = 0, updated_at = ? WHERE id = ?", (ts, ts, oid))
                    applied += 1
                    continue
                tags_json = json.dumps(p.get("trigger_tags") or [], ensure_ascii=False)
                srule_json = json.dumps(p.get("structured_rule") or p.get("structured") or {}, ensure_ascii=False)
                raw_cat = str(p.get("category") or "general").strip()
                safe_cat = raw_cat if raw_cat in ("buffer", "energy_window", "block_rule", "habit_constraint", "general") else "general"
                raw_scope = str(p.get("scope") or "all").strip()
                safe_scope = raw_scope if raw_scope in ("all", "schedule", "plan", "goal") else "all"
                if existing:
                    conn.execute(
                        """
                        UPDATE user_memories
                        SET category = ?, scope = ?, trigger_tags_json = ?, rule_text = ?,
                            structured_rule_json = ?, is_active = ?, deleted_at = ?, updated_at = ?
                        WHERE id = ?
                        """,
                        (
                            safe_cat,
                            safe_scope,
                            tags_json,
                            str(p.get("rule_text") or ""),
                            srule_json,
                            1 if p.get("is_active", True) else 0,
                            str(p.get("deleted_at") or ""),
                            ts,
                            oid,
                        ),
                    )
                else:
                    conn.execute(
                        """
                        INSERT INTO user_memories (
                            id, category, scope, trigger_tags_json, rule_text, structured_rule_json,
                            source_type, source_text, is_active, hit_count, last_used_at, deleted_at, created_at, updated_at
                        )
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, '', '', ?, ?)
                        """,
                        (
                            oid,
                            safe_cat,
                            safe_scope,
                            tags_json,
                            str(p.get("rule_text") or ""),
                            srule_json,
                            str(p.get("source_type") or "manual"),
                            str(p.get("source_text") or ""),
                            1 if p.get("is_active", True) else 0,
                            str(p.get("created_at") or ts),
                            ts,
                        ),
                    )
                applied += 1

            elif ent == "settings":
                for k, v in p.items():
                    if k in ("timezone", "work_start", "work_end", "lunch_start", "lunch_end", "dinner_start", "dinner_end", "appearance_config"):
                        _db_mod.db.set_setting(k, v)
                applied += 1

    return {"ok": True, "applied": applied, "skipped": skipped, "server_time": utc_now_iso()}
