from __future__ import annotations

import json
from typing import Any, Dict, List, Optional

import backend.database as _db_mod
from backend.database import new_id, utc_now_iso


def _snapshot_tasks_for_date(conn, scheduled_date: str) -> List[Dict[str, Any]]:
    rows = conn.execute(
        """
        SELECT id, title, description, priority, plan_level, scheduled_date,
               start_time, end_time, duration_minutes, status, is_locked,
               defer_reason, progress_note, schedule_mode, time_slot_label,
               sub_items_json, goal_id
        FROM tasks
        WHERE deleted_at = '' AND status != 'cancelled' AND scheduled_date = ?
        ORDER BY CASE WHEN start_time = '' THEN 1 ELSE 0 END, start_time ASC, created_at ASC
        """,
        (scheduled_date,),
    ).fetchall()
    return [dict(r) for r in rows]


def ensure_baseline_version(scheduled_date: str, label: str = "初始排期") -> Optional[Dict[str, Any]]:
    """Ensure a day has a v1 baseline version snapshot before any reschedule mutates it."""
    if not scheduled_date:
        return None
    with _db_mod.db.session() as conn:
        exists = conn.execute(
            "SELECT COUNT(*) AS c FROM schedule_versions WHERE scheduled_date = ?",
            (scheduled_date,),
        ).fetchone()["c"]
        if exists > 0:
            return None
        snap = _snapshot_tasks_for_date(conn, scheduled_date)
        if not snap:
            return None
        vid = new_id("scv")
        now = utc_now_iso()
        conn.execute(
            """
            INSERT INTO schedule_versions (id, scheduled_date, version_num, label, trigger_source, change_summary, tasks_snapshot_json, created_at)
            VALUES (?, ?, 1, ?, 'baseline', ?, ?, ?)
            """,
            (vid, scheduled_date, label, f"初始共 {len(snap)} 项日程", json.dumps(snap, ensure_ascii=False), now),
        )
        row = conn.execute("SELECT * FROM schedule_versions WHERE id = ?", (vid,)).fetchone()
    return _serialize_version(row)


def record_schedule_version(
    scheduled_date: str,
    *,
    label: str = "日程重排",
    trigger_source: str = "manual_reschedule",
    change_summary: str = "",
) -> Dict[str, Any]:
    """Record a new immutable schedule version snapshot (v1, v2, v3...) for the given date."""
    now = utc_now_iso()
    with _db_mod.db.session() as conn:
        max_row = conn.execute(
            "SELECT COALESCE(MAX(version_num), 0) AS mx FROM schedule_versions WHERE scheduled_date = ?",
            (scheduled_date,),
        ).fetchone()
        next_num = int(max_row["mx"] or 0) + 1
        snap = _snapshot_tasks_for_date(conn, scheduled_date)
        vid = new_id("scv")
        summary = change_summary.strip() or f"共 {len(snap)} 项日程"
        conn.execute(
            """
            INSERT INTO schedule_versions (id, scheduled_date, version_num, label, trigger_source, change_summary, tasks_snapshot_json, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                vid,
                scheduled_date,
                next_num,
                (label or "日程重排")[:40],
                trigger_source,
                summary[:160],
                json.dumps(snap, ensure_ascii=False),
                now,
            ),
        )
        row = conn.execute("SELECT * FROM schedule_versions WHERE id = ?", (vid,)).fetchone()
    return _serialize_version(row)


def _serialize_version(row: Dict[str, Any]) -> Dict[str, Any]:
    d = dict(row)
    try:
        tasks = json.loads(d.pop("tasks_snapshot_json", "[]") or "[]")
    except Exception:
        tasks = []
    d["tasks"] = tasks
    d["task_count"] = len(tasks)
    return d


def list_schedule_versions(scheduled_date: str) -> List[Dict[str, Any]]:
    with _db_mod.db.session() as conn:
        rows = conn.execute(
            "SELECT * FROM schedule_versions WHERE scheduled_date = ? ORDER BY version_num DESC",
            (scheduled_date,),
        ).fetchall()
    return [_serialize_version(r) for r in rows]


def restore_schedule_version(version_id: str) -> Dict[str, Any]:
    """Restore a day's schedule to a historical snapshot AND record a fresh version so history is lossless."""
    now = utc_now_iso()
    with _db_mod.db.session() as conn:
        row = conn.execute("SELECT * FROM schedule_versions WHERE id = ?", (version_id,)).fetchone()
        if not row:
            raise KeyError("未找到该日程历史版本。")
        ver = _serialize_version(row)
        target_date = ver["scheduled_date"]
        snap_tasks: List[Dict[str, Any]] = ver["tasks"]
        snap_ids = {t["id"] for t in snap_tasks if t.get("id")}

        # Cancel active tasks on target_date that were NOT present in the target snapshot
        current_rows = conn.execute(
            "SELECT id FROM tasks WHERE deleted_at = '' AND status != 'cancelled' AND scheduled_date = ?",
            (target_date,),
        ).fetchall()
        for r in current_rows:
            if r["id"] not in snap_ids:
                conn.execute(
                    "UPDATE tasks SET status = 'cancelled', updated_at = ? WHERE id = ?",
                    (now, r["id"]),
                )

        # Upsert/restore each task from the snapshot
        for t in snap_tasks:
            tid = t.get("id") or new_id("tsk")
            ex = conn.execute("SELECT id FROM tasks WHERE id = ?", (tid,)).fetchone()
            if ex:
                conn.execute(
                    """
                    UPDATE tasks
                    SET title = ?, description = ?, priority = ?, scheduled_date = ?,
                        start_time = ?, end_time = ?, duration_minutes = ?,
                        status = ?, is_locked = ?, defer_reason = ?, progress_note = ?,
                        deleted_at = '', updated_at = ?
                    WHERE id = ?
                    """,
                    (
                        t.get("title", ""),
                        t.get("description", ""),
                        t.get("priority", "P1"),
                        target_date,
                        t.get("start_time", ""),
                        t.get("end_time", ""),
                        int(t.get("duration_minutes") or 30),
                        t.get("status", "todo"),
                        int(t.get("is_locked") or 0),
                        t.get("defer_reason", ""),
                        t.get("progress_note", ""),
                        now,
                        tid,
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
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, '', '', ?, ?, ?, ?, '', '', '', '', '', ?, ?, ?, ?, '', ?, ?)
                    """,
                    (
                        tid,
                        t.get("title", ""),
                        t.get("description", ""),
                        t.get("priority", "P1"),
                        t.get("plan_level", "day"),
                        target_date,
                        t.get("start_time", ""),
                        t.get("end_time", ""),
                        int(t.get("duration_minutes") or 30),
                        t.get("status", "todo"),
                        int(t.get("is_locked") or 0),
                        t.get("defer_reason", ""),
                        t.get("progress_note", ""),
                        t.get("schedule_mode", "strict"),
                        t.get("time_slot_label", ""),
                        t.get("sub_items_json", "[]"),
                        t.get("goal_id"),
                        now,
                        now,
                    ),
                )

    new_ver = record_schedule_version(
        target_date,
        label=f"恢复自 v{ver['version_num']}",
        trigger_source="rollback",
        change_summary=f"已回滚至 v{ver['version_num']}（{ver['label']}），共 {len(snap_tasks)} 项日程",
    )
    return {
        "ok": True,
        "scheduled_date": target_date,
        "restored_from": ver["version_num"],
        "version": new_ver,
        "versions": list_schedule_versions(target_date),
    }
