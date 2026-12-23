from __future__ import annotations

from datetime import datetime, timezone
from typing import Any, Dict, Optional

import backend.database as _db_mod
from backend.database import new_id, utc_now_iso

# Clotho Silk Cultivation Tiers (1 minute focus = 1 meter of Thread of Fate)
SILK_TIERS = [
    {"tier": 1, "name": "微光初丝", "min_meters": 0, "next_meters": 600, "desc": "初纺星丝，温和单色粒子汇聚计时"},
    {"tier": 2, "name": "银辉经纬", "min_meters": 600, "next_meters": 6000, "desc": "累计专注 10h 解锁：双层星轨与轻盈拖尾"},
    {"tier": 3, "name": "鎏金织锦", "min_meters": 6000, "next_meters": 60000, "desc": "累计专注 100h 解锁：鎏金/冰晶双色流光与星芒涟漪"},
    {"tier": 4, "name": "星河长卷", "min_meters": 60000, "next_meters": 600000, "desc": "累计专注 1,000h 解锁：星河粒子场与大师收尾光丝"},
]


def _parse_iso(ts: str) -> Optional[datetime]:
    if not ts:
        return None
    try:
        dt = datetime.fromisoformat(ts.replace("Z", "+00:00"))
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt
    except Exception:
        return None


def _compute_live_elapsed_seconds(row: Dict[str, Any]) -> int:
    base = int(row.get("elapsed_seconds") or 0)
    if row.get("status") != "running":
        return base
    started = _parse_iso(row.get("started_at") or "")
    if not started:
        return base
    delta = int((datetime.now(timezone.utc) - started).total_seconds())
    return max(base, base + max(0, delta))


def get_silk_profile() -> Dict[str, Any]:
    with _db_mod.db.session() as conn:
        agg = conn.execute(
            """
            SELECT COALESCE(SUM(silk_meters), 0) AS total_m,
                   COALESCE(SUM(actual_minutes), 0) AS total_min,
                   COUNT(*) AS cnt
            FROM focus_sessions
            WHERE status = 'completed'
            """
        ).fetchone()
    total_m = round(float(agg["total_m"] or 0), 1)
    total_min = round(float(agg["total_min"] or 0), 1)
    cnt = int(agg["cnt"] or 0)

    active_tier = SILK_TIERS[0]
    for t in SILK_TIERS:
        if total_m >= t["min_meters"]:
            active_tier = t
    span = max(1.0, active_tier["next_meters"] - active_tier["min_meters"])
    pct = min(100, max(0, int(round(((total_m - active_tier["min_meters"]) / span) * 100))))

    prefs = _db_mod.db.get_setting(
        "focus_clock_prefs",
        {"default_mode": "pomodoro", "pomodoro_minutes": 25, "break_minutes": 5},
    )
    return {
        "total_silk_meters": total_m,
        "total_focus_minutes": total_min,
        "total_focus_hours": round(total_min / 60.0, 1),
        "completed_sessions": cnt,
        "tier": active_tier["tier"],
        "tier_name": active_tier["name"],
        "tier_desc": active_tier["desc"],
        "next_tier_meters": active_tier["next_meters"],
        "progress_pct": pct,
        "prefs": prefs if isinstance(prefs, dict) else {"default_mode": "pomodoro", "pomodoro_minutes": 25, "break_minutes": 5},
    }


def _serialize_focus(row: Dict[str, Any]) -> Dict[str, Any]:
    d = dict(row)
    d["live_elapsed_seconds"] = _compute_live_elapsed_seconds(d)
    return d


def get_focus_status() -> Dict[str, Any]:
    with _db_mod.db.session() as conn:
        active = conn.execute(
            "SELECT * FROM focus_sessions WHERE status IN ('running', 'paused') ORDER BY started_at DESC LIMIT 1"
        ).fetchone()
    return {
        "active_session": _serialize_focus(dict(active)) if active else None,
        "silk": get_silk_profile(),
    }


def start_focus_session(
    *,
    task_id: Optional[str] = None,
    task_title: str = "",
    tag_name: str = "",
    mode: str = "pomodoro",
    planned_minutes: int = 25,
    session_id: str = "",
) -> Dict[str, Any]:
    eff_mode = mode if mode in ("countup", "countdown", "pomodoro") else "pomodoro"
    eff_mins = max(1, min(240, int(planned_minutes or 25)))
    now = utc_now_iso()

    with _db_mod.db.session() as conn:
        # Cancel any stale running/paused session so only 1 active focus clock runs at once
        conn.execute(
            "UPDATE focus_sessions SET status = 'cancelled', ended_at = ? WHERE status IN ('running', 'paused')",
            (now,),
        )
        resolved_title = str(task_title or "").strip()
        resolved_tag = str(tag_name or "").strip()
        if task_id:
            trow = conn.execute("SELECT id, title, duration_minutes, goal_id FROM tasks WHERE id = ? AND deleted_at = ''", (task_id,)).fetchone()
            if trow:
                if not resolved_title:
                    resolved_title = str(trow["title"] or "")
                conn.execute(
                    "UPDATE tasks SET status = 'in_progress', updated_at = ? WHERE id = ? AND status IN ('todo', 'deferred', 'interrupted')",
                    (now, task_id),
                )
                if not resolved_tag and trow["goal_id"]:
                    grow = conn.execute("SELECT tag FROM goals WHERE id = ?", (trow["goal_id"],)).fetchone()
                    if grow and grow["tag"]:
                        resolved_tag = str(grow["tag"])
            else:
                task_id = None

        fid = new_id("fcs")
        conn.execute(
            """
            INSERT INTO focus_sessions (
                id, task_id, session_id, task_title, tag_name, mode, status,
                planned_minutes, actual_minutes, elapsed_seconds,
                started_at, paused_at, ended_at, reflection_note, silk_meters, created_at
            )
            VALUES (?, ?, ?, ?, ?, ?, 'running', ?, 0, 0, ?, '', '', '', 0, ?)
            """,
            (fid, task_id, session_id or "", resolved_title or "专注时刻", resolved_tag, eff_mode, eff_mins, now, now),
        )
        row = conn.execute("SELECT * FROM focus_sessions WHERE id = ?", (fid,)).fetchone()

    # Persist user's preferred clock mode
    prefs = _db_mod.db.get_setting("focus_clock_prefs", {})
    if not isinstance(prefs, dict):
        prefs = {}
    prefs["default_mode"] = eff_mode
    if eff_mode == "pomodoro":
        prefs["pomodoro_minutes"] = eff_mins
    _db_mod.db.set_setting("focus_clock_prefs", prefs)

    return {"focus_session": _serialize_focus(dict(row)), "silk": get_silk_profile()}


def pause_or_resume_focus_session(focus_id: str, action: str) -> Dict[str, Any]:
    now = utc_now_iso()
    with _db_mod.db.session() as conn:
        row = conn.execute("SELECT * FROM focus_sessions WHERE id = ?", (focus_id,)).fetchone()
        if not row:
            raise KeyError("未找到该专注计时记录。")
        rec = dict(row)
        if action == "pause" and rec["status"] == "running":
            elapsed = _compute_live_elapsed_seconds(rec)
            conn.execute(
                "UPDATE focus_sessions SET status = 'paused', elapsed_seconds = ?, paused_at = ? WHERE id = ?",
                (elapsed, now, focus_id),
            )
        elif action == "resume" and rec["status"] == "paused":
            conn.execute(
                "UPDATE focus_sessions SET status = 'running', started_at = ?, paused_at = '' WHERE id = ?",
                (now, focus_id),
            )
        updated = conn.execute("SELECT * FROM focus_sessions WHERE id = ?", (focus_id,)).fetchone()
    return {"focus_session": _serialize_focus(dict(updated)), "silk": get_silk_profile()}


def finish_focus_session(
    focus_id: str,
    *,
    reflection_note: str = "",
    task_status: Optional[str] = None,
    elapsed_seconds_override: Optional[int] = None,
    cancel: bool = False,
) -> Dict[str, Any]:
    now = utc_now_iso()
    linked_task_id: Optional[str] = None
    final_status_applied: Optional[str] = None

    with _db_mod.db.session() as conn:
        row = conn.execute("SELECT * FROM focus_sessions WHERE id = ?", (focus_id,)).fetchone()
        if not row:
            raise KeyError("未找到该专注计时记录。")
        rec = dict(row)
        linked_task_id = rec.get("task_id")
        elapsed = (
            max(0, int(elapsed_seconds_override))
            if elapsed_seconds_override is not None
            else _compute_live_elapsed_seconds(rec)
        )
        # Ensure at least 1 minute of silk on genuine completion so user gets visual cultivation feedback
        actual_mins = 0.0 if cancel else max(1.0, round(elapsed / 60.0, 1))
        silk_m = 0.0 if cancel else actual_mins
        next_f_status = "cancelled" if cancel else "completed"
        clean_note = str(reflection_note or "").strip()[:500]

        conn.execute(
            """
            UPDATE focus_sessions
            SET status = ?, elapsed_seconds = ?, actual_minutes = ?, silk_meters = ?,
                reflection_note = ?, ended_at = ?
            WHERE id = ?
            """,
            (next_f_status, elapsed, actual_mins, silk_m, clean_note, now, focus_id),
        )

        # Auto-capture completed Focus Clock session as an actual execution log segment on the linked task
        if not cancel and linked_task_id:
            try:
                from backend.services.execution_log_service import record_focus_session_execution_log

                record_focus_session_execution_log(
                    conn,
                    task_id=str(linked_task_id),
                    focus_session_id=focus_id,
                    started_at_iso=str(rec.get("started_at") or ""),
                    ended_at_iso=now,
                    actual_minutes=actual_mins,
                    note=clean_note,
                )
            except Exception:
                pass

        if not cancel and linked_task_id and (task_status or clean_note):
            trow = conn.execute("SELECT * FROM tasks WHERE id = ? AND deleted_at = ''", (linked_task_id,)).fetchone()
            if trow:
                next_t_status = (
                    task_status
                    if task_status in ("todo", "in_progress", "interrupted", "done", "deferred_done", "deferred")
                    else trow["status"]
                )
                prev_note = str(trow["progress_note"] or "").strip()
                merged_note = f"{prev_note}\n{clean_note}".strip() if (prev_note and clean_note and clean_note not in prev_note) else (clean_note or prev_note)
                comp_at = now if (next_t_status in ("done", "deferred_done") and not trow["completed_at"]) else (trow["completed_at"] or "")
                conn.execute(
                    "UPDATE tasks SET status = ?, progress_note = ?, completed_at = ?, updated_at = ? WHERE id = ?",
                    (next_t_status, merged_note, comp_at, now, linked_task_id),
                )
                final_status_applied = next_t_status

        updated = conn.execute("SELECT * FROM focus_sessions WHERE id = ?", (focus_id,)).fetchone()

    growth_events: Dict[str, Any] = {}
    if not cancel and linked_task_id and final_status_applied in ("done", "deferred_done"):
        try:
            from backend.services.growth_service import handle_task_completed_growth
            growth_events = handle_task_completed_growth(linked_task_id)
        except Exception:
            growth_events = {}

    return {
        "focus_session": _serialize_focus(dict(updated)),
        "silk": get_silk_profile(),
        "task_status_applied": final_status_applied,
        "growth_events": growth_events,
    }
