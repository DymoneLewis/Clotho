from __future__ import annotations

from datetime import datetime, timedelta
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, Field

from backend.auth import require_auth
from backend import database as _db_mod
from backend.database import new_id, utc_now_iso
from backend.routers.router_helpers import try_notion
from backend.services.notifier import notifier
from backend.services.notion_sync import notion_sync
from backend.services.sop_engine import get_local_now
from backend.services.sop_utils import parse_hhmm
from backend.services.trash_service import trash_service

router = APIRouter(prefix="/api", tags=["tasks"], dependencies=[Depends(require_auth)])


# ---------- Tasks ----------
class TaskCreate(BaseModel):
    title: str = Field(..., min_length=1, max_length=200)
    description: str = ""
    priority: str = Field(default="P1", pattern="^(P0|P1|P2)$")
    plan_level: str = Field(default="day", pattern="^(day|week|month|year)$")
    scheduled_date: str = ""
    start_time: str = ""
    end_time: str = ""
    duration_minutes: int = Field(default=45, ge=5, le=720)
    remind_before_minutes: Optional[int] = Field(default=None, ge=0, le=43200)
    remind_at: str = ""
    progress_note: str = ""
    completed_at: str = ""
    is_locked: bool = False
    goal_id: Optional[str] = None


class TaskPatch(BaseModel):
    title: Optional[str] = None
    description: Optional[str] = None
    priority: Optional[str] = None
    plan_level: Optional[str] = None
    scheduled_date: Optional[str] = None
    start_time: Optional[str] = None
    end_time: Optional[str] = None
    duration_minutes: Optional[int] = None
    remind_before_minutes: Optional[int] = Field(default=None, ge=0, le=43200)
    remind_at: Optional[str] = None
    clear_reminder: bool = False
    status: Optional[str] = None
    is_locked: Optional[bool] = None
    defer_reason: Optional[str] = None
    progress_note: Optional[str] = None
    completed_at: Optional[str] = None
    goal_id: Optional[str] = None
    sync_notion: bool = False
    sync_targets: Optional[List[str]] = None


def normalize_completed_at(val: str) -> str:
    raw = (val or "").strip().replace("T", " ")[:16]
    if not raw:
        return ""
    for fmt in ("%Y-%m-%d %H:%M", "%Y-%m-%d"):
        try:
            dt = datetime.strptime(raw, fmt)
            return dt.strftime("%Y-%m-%d %H:%M") if fmt == "%Y-%m-%d %H:%M" else dt.strftime("%Y-%m-%d 00:00")
        except ValueError:
            continue
    raise HTTPException(status_code=400, detail="实际完成时间格式无效，请使用 YYYY-MM-DD HH:MM。")


def compute_remind_at(
    scheduled_date: str,
    start_time: str = "",
    remind_before_minutes: Optional[int] = None,
    custom_remind_at: str = "",
) -> str:
    """Compute local reminder wall-clock string 'YYYY-MM-DD HH:MM' from preset lead minutes or custom time."""
    custom = (custom_remind_at or "").strip().replace("T", " ")[:16]
    if custom:
        try:
            dt = datetime.strptime(custom, "%Y-%m-%d %H:%M")
            return dt.strftime("%Y-%m-%d %H:%M")
        except ValueError:
            raise HTTPException(status_code=400, detail="自定义提醒时间格式无效，请使用 YYYY-MM-DD HH:MM。")

    if remind_before_minutes is not None and remind_before_minutes >= 0 and scheduled_date:
        anchor_time = (start_time or "").strip() or "09:00"
        try:
            anchor = datetime.strptime(f"{scheduled_date.strip()} {anchor_time}", "%Y-%m-%d %H:%M")
        except ValueError:
            return ""
        target = anchor - timedelta(minutes=int(remind_before_minutes))
        return target.strftime("%Y-%m-%d %H:%M")
    return ""


@router.get("/tasks")
def list_tasks(
    scheduled_date: Optional[str] = None,
    date_from: Optional[str] = None,
    date_to: Optional[str] = None,
    status: Optional[str] = None,
):
    clauses = ["deleted_at = ''"]
    params: List[Any] = []
    if scheduled_date:
        clauses.append("scheduled_date = ?")
        params.append(scheduled_date)
    if date_from:
        clauses.append("scheduled_date >= ?")
        params.append(date_from)
    if date_to:
        clauses.append("scheduled_date <= ?")
        params.append(date_to)
    if status:
        clauses.append("status = ?")
        params.append(status)
    else:
        clauses.append("status != 'cancelled'")
    where = f"WHERE {' AND '.join(clauses)}" if clauses else ""
    with _db_mod.db.session() as conn:
        rows = conn.execute(
            f"SELECT * FROM tasks {where} ORDER BY scheduled_date ASC, CASE WHEN start_time = '' THEN '99:99' ELSE start_time END ASC, priority ASC",
            params,
        ).fetchall()
    return {"tasks": [dict(r) for r in rows]}


@router.post("/tasks")
async def create_task(payload: TaskCreate):
    tid = new_id("tsk")
    now = utc_now_iso()
    start_val = payload.start_time.strip()
    end_val = payload.end_time.strip()
    dur_val = payload.duration_minutes
    if start_val and end_val:
        s_min = parse_hhmm(start_val)
        e_min = parse_hhmm(end_val)
        if s_min is None or e_min is None:
            raise HTTPException(status_code=400, detail="时间格式无效，请使用 HH:MM。")
        if e_min <= s_min:
            raise HTTPException(status_code=400, detail="结束时间必须晚于开始时间。")
        dur_val = e_min - s_min

    remind_before = payload.remind_before_minutes
    if payload.remind_at.strip():
        remind_before = None
    remind_at_val = compute_remind_at(
        payload.scheduled_date,
        start_val,
        remind_before,
        payload.remind_at,
    )

    completed_at_val = normalize_completed_at(payload.completed_at)
    with _db_mod.db.session() as conn:
        conn.execute(
            """
            INSERT INTO tasks (id, title, description, priority, plan_level, scheduled_date, start_time, end_time, duration_minutes, remind_before_minutes, remind_at, reminder_sent_at, status, is_locked, defer_reason, progress_note, completed_at, goal_id, notion_page_id, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', 'todo', ?, '', ?, ?, ?, '', ?, ?)
            """,
            (
                tid,
                payload.title.strip(),
                payload.description,
                payload.priority,
                payload.plan_level,
                payload.scheduled_date,
                start_val,
                end_val,
                dur_val,
                remind_before,
                remind_at_val,
                1 if payload.is_locked else 0,
                payload.progress_note.strip(),
                completed_at_val,
                payload.goal_id,
                now,
                now,
            ),
        )
    notion_synced = False
    warning: Optional[str] = None
    cfg = notion_sync.get_config(include_token=False)
    if cfg["enabled"] and cfg["auto_sync"]:
        try:
            page_id = await notion_sync.sync_task(tid)
            notion_synced = bool(page_id)
        except Exception as exc:
            warning = str(exc)
    with _db_mod.db.session() as conn:
        row = dict(conn.execute("SELECT * FROM tasks WHERE id = ?", (tid,)).fetchone())
    return {"task": row, "notion_synced": notion_synced, "notion_warning": warning}


@router.patch("/tasks/{task_id}")
async def update_task(task_id: str, payload: TaskPatch):
    with _db_mod.db.session() as conn:
        row = conn.execute("SELECT * FROM tasks WHERE id = ?", (task_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="任务不存在。")
        existing = dict(row)
        updates: Dict[str, Any] = {}
        for field in (
            "title",
            "description",
            "priority",
            "plan_level",
            "scheduled_date",
            "start_time",
            "end_time",
            "duration_minutes",
            "status",
            "defer_reason",
            "progress_note",
            "completed_at",
            "goal_id",
        ):
            val = getattr(payload, field)
            if val is not None:
                if field == "completed_at":
                    updates[field] = normalize_completed_at(val)
                else:
                    updates[field] = val.strip() if isinstance(val, str) else val
        if payload.is_locked is not None:
            updates["is_locked"] = 1 if payload.is_locked else 0

        # Validate & auto-recalculate duration when start/end time changes
        eff_date = updates.get("scheduled_date", existing.get("scheduled_date") or "")
        eff_start = updates.get("start_time", existing.get("start_time") or "")
        eff_end = updates.get("end_time", existing.get("end_time") or "")
        if "start_time" in updates or "end_time" in updates:
            if eff_start and eff_end:
                s_min = parse_hhmm(eff_start)
                e_min = parse_hhmm(eff_end)
                if s_min is None or e_min is None:
                    raise HTTPException(status_code=400, detail="时间格式无效，请使用 HH:MM。")
                if e_min <= s_min:
                    raise HTTPException(status_code=400, detail="结束时间必须晚于开始时间。")
                if payload.duration_minutes is None:
                    updates["duration_minutes"] = e_min - s_min
            elif eff_start:
                if parse_hhmm(eff_start) is None:
                    raise HTTPException(status_code=400, detail="开始时间格式无效，请使用 HH:MM。")
            elif eff_end:
                if parse_hhmm(eff_end) is None:
                    raise HTTPException(status_code=400, detail="结束时间格式无效，请使用 HH:MM。")

        # Reminder update / auto-recomputation when schedule changes
        if payload.clear_reminder:
            updates["remind_before_minutes"] = None
            updates["remind_at"] = ""
            updates["reminder_sent_at"] = ""
        elif payload.remind_before_minutes is not None:
            updates["remind_before_minutes"] = payload.remind_before_minutes
            updates["remind_at"] = compute_remind_at(eff_date, eff_start, payload.remind_before_minutes)
            updates["reminder_sent_at"] = ""
        elif payload.remind_at is not None:
            custom_val = payload.remind_at.strip()
            if not custom_val:
                updates["remind_before_minutes"] = None
                updates["remind_at"] = ""
                updates["reminder_sent_at"] = ""
            else:
                updates["remind_before_minutes"] = None
                updates["remind_at"] = compute_remind_at(eff_date, eff_start, None, custom_val)
                updates["reminder_sent_at"] = ""
        elif ("scheduled_date" in updates or "start_time" in updates) and existing.get("remind_before_minutes") is not None:
            updates["remind_at"] = compute_remind_at(eff_date, eff_start, existing["remind_before_minutes"])
            updates["reminder_sent_at"] = ""

        updates["updated_at"] = utc_now_iso()
        set_sql = ", ".join(f"{k} = ?" for k in updates.keys())
        conn.execute(f"UPDATE tasks SET {set_sql} WHERE id = ?", list(updates.values()) + [task_id])

    notion_synced = False
    warning: Optional[str] = None
    sync_results: Dict[str, Any] = {}
    cfg = notion_sync.get_config(include_token=False)

    if payload.sync_targets is not None:
        from backend.services.integrations_service import integrations_service

        targets = [str(t).strip().lower() for t in payload.sync_targets if str(t).strip()]
        if "notion" in targets:
            if cfg["enabled"] and cfg["has_token"]:
                try:
                    page_id = await notion_sync.sync_task(task_id)
                    notion_synced = bool(page_id)
                    sync_results["notion"] = {"synced": notion_synced}
                except Exception as exc:
                    warning = str(exc)
                    sync_results["notion"] = {"synced": False, "warning": warning}
            else:
                sync_results["notion"] = {"synced": False, "warning": "Notion 尚未完成配置"}

        if "obsidian" in targets:
            obs_cfg = integrations_service.get_obsidian_config()
            if obs_cfg["enabled"] and obs_cfg["vault_path"]:
                try:
                    obs_res = integrations_service.sync_to_obsidian_vault()
                    sync_results["obsidian"] = {"synced": True, "mode": "vault_dir", "written_files": obs_res.get("written_files", 0)}
                except Exception as exc:
                    sync_results["obsidian"] = {"synced": False, "warning": str(exc)}
            elif obs_cfg["enabled"] and obs_cfg["vault_name"]:
                try:
                    target_day = eff_date or get_local_now(_db_mod.db.get_setting("timezone", "Asia/Shanghai")).strftime("%Y-%m-%d")
                    uri_res = integrations_service.build_obsidian_daily_uri(target_day)
                    sync_results["obsidian"] = {"synced": True, "mode": "uri", "uri": uri_res.get("uri", "")}
                except Exception as exc:
                    sync_results["obsidian"] = {"synced": False, "warning": str(exc)}
            else:
                sync_results["obsidian"] = {"synced": False, "warning": "Obsidian 尚未完成配置"}

        if "apple_calendar" in targets:
            ac_cfg = integrations_service.get_apple_calendar_config(include_secret=False)
            ac_ready = bool(
                ac_cfg["enabled"]
                and (
                    ac_cfg["mode"] in ("ics_feed", "both")
                    or (ac_cfg["caldav_username"] and ac_cfg["has_caldav_password"])
                )
            )
            if ac_ready:
                raw_ac = dict(_db_mod.db.get_setting("apple_calendar_config", {}) or {})
                raw_ac["last_synced_at"] = utc_now_iso()
                _db_mod.db.set_setting("apple_calendar_config", raw_ac)
                sync_results["apple_calendar"] = {"synced": True, "mode": ac_cfg["mode"]}
            else:
                sync_results["apple_calendar"] = {"synced": False, "warning": "苹果日历尚未完成配置"}
    elif cfg["enabled"] and (cfg["auto_sync"] or payload.sync_notion):
        try:
            page_id = await notion_sync.sync_task(task_id)
            notion_synced = bool(page_id)
            sync_results["notion"] = {"synced": notion_synced}
        except Exception as exc:
            warning = str(exc)
            sync_results["notion"] = {"synced": False, "warning": warning}

    with _db_mod.db.session() as conn:
        updated = dict(conn.execute("SELECT * FROM tasks WHERE id = ?", (task_id,)).fetchone())
    return {
        "task": updated,
        "notion_synced": notion_synced,
        "notion_warning": warning,
        "sync_results": sync_results,
    }


class BatchReminderRequest(BaseModel):
    scheduled_date: str = Field(..., min_length=8, max_length=20)
    remind_before_minutes: Optional[int] = Field(default=None, ge=0, le=43200)
    clear_reminder: bool = False


@router.post("/tasks/batch-reminder")
def batch_set_task_reminders(payload: BatchReminderRequest):
    """Apply (or clear) a reminder lead-time across all active tasks on a given date."""
    now_iso = utc_now_iso()
    updated_count = 0
    with _db_mod.db.session() as conn:
        rows = conn.execute(
            """
            SELECT id, scheduled_date, start_time
            FROM tasks
            WHERE scheduled_date = ? AND status IN ('todo', 'in_progress')
            """,
            (payload.scheduled_date.strip(),),
        ).fetchall()
        for r in rows:
            if payload.clear_reminder or payload.remind_before_minutes is None:
                conn.execute(
                    "UPDATE tasks SET remind_before_minutes = NULL, remind_at = '', reminder_sent_at = '', updated_at = ? WHERE id = ?",
                    (now_iso, r["id"]),
                )
            else:
                rem_at = compute_remind_at(r["scheduled_date"], r["start_time"], payload.remind_before_minutes)
                conn.execute(
                    "UPDATE tasks SET remind_before_minutes = ?, remind_at = ?, reminder_sent_at = '', updated_at = ? WHERE id = ?",
                    (payload.remind_before_minutes, rem_at, now_iso, r["id"]),
                )
            updated_count += 1
    return {"ok": True, "updated_count": updated_count}


@router.get("/mobile/upcoming-reminders")
def get_mobile_upcoming_reminders(request: Request, days: int = Query(default=7, ge=1, le=30)):
    """Return upcoming local schedule reminders for iOS/Android native local notification scheduling."""
    forwarded = request.headers.get("x-forwarded-for", "").strip()
    client_ip = forwarded.split(",")[0].strip() if forwarded else (request.client.host if request.client else "")
    if client_ip:
        notifier.record_mobile_heartbeat(
            client_ip,
            device_name=request.headers.get("user-agent", "")[:60],
            client_type="mobile_app",
        )
    tz_name = _db_mod.db.get_setting("timezone", "Asia/Shanghai")
    now_local = get_local_now(tz_name).replace(tzinfo=None, second=0, microsecond=0)
    end_local = now_local + timedelta(days=days)
    items: List[Dict[str, Any]] = []

    with _db_mod.db.session() as conn:
        rows = conn.execute(
            """
            SELECT id, title, description, priority, plan_level, scheduled_date,
                   start_time, end_time, remind_before_minutes, remind_at, status
            FROM tasks
            WHERE status IN ('todo', 'in_progress')
              AND remind_at != ''
            ORDER BY remind_at ASC
            """
        ).fetchall()

    for r in rows:
        raw_at = (r["remind_at"] or "").strip()[:16]
        try:
            rdt = datetime.strptime(raw_at, "%Y-%m-%d %H:%M")
        except ValueError:
            continue
        if rdt < now_local or rdt > end_local:
            continue
        items.append(
            {
                "id": r["id"],
                "title": r["title"],
                "description": r["description"] or "",
                "priority": r["priority"],
                "plan_level": r["plan_level"] or "day",
                "scheduled_date": r["scheduled_date"] or "",
                "start_time": r["start_time"] or "",
                "end_time": r["end_time"] or "",
                "remind_before_minutes": r["remind_before_minutes"],
                "remind_at": raw_at,
            }
        )

    return {
        "timezone": tz_name,
        "server_time": now_local.strftime("%Y-%m-%d %H:%M"),
        "reminders": items,
    }


@router.delete("/tasks/{task_id}")
async def delete_task(task_id: str):
    now = utc_now_iso()
    with _db_mod.db.session() as conn:
        row = conn.execute("SELECT id FROM tasks WHERE id = ? AND deleted_at = ''", (task_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="任务不存在。")
        conn.execute("UPDATE tasks SET deleted_at = ?, updated_at = ? WHERE id = ?", (now, now, task_id))
    return {"ok": True, "deprecated": True, "retention_days": trash_service.get_retention_days()}


