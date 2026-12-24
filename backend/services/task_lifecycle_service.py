from __future__ import annotations

from datetime import datetime, timedelta
from typing import Any, Dict, Optional, Tuple

from backend import database as _db_mod
from backend.database import utc_now_iso
from backend.services.sop_utils import format_hhmm, get_local_now, parse_hhmm


def expire_overdue_todo_tasks(db_instance: Any = None) -> int:
    """Automatically mark unstarted ('todo') tasks from previous local dates as 'expired' (已过期).
    Idempotent and timezone-aware: safe to call at 00:00 via scheduler AND lazily on read/review.
    """
    target_db = db_instance or _db_mod.db
    tz_name = target_db.get_setting("timezone", "Asia/Shanghai")
    today_str = get_local_now(tz_name).strftime("%Y-%m-%d")
    now_iso = utc_now_iso()
    with target_db.session() as conn:
        cur = conn.execute(
            """
            UPDATE tasks
            SET status = 'expired', updated_at = ?
            WHERE deleted_at = ''
              AND status = 'todo'
              AND scheduled_date != ''
              AND scheduled_date < ?
            """,
            (now_iso, today_str),
        )
        return int(cur.rowcount or 0)


def is_completion_mismatched_with_plan(
    task: Dict[str, Any],
    now_local: datetime,
    *,
    grace_minutes: int = 5,
) -> Tuple[bool, str]:
    """Check whether completing `task` at `now_local` deviates from its planned completion schedule.

    Returns (is_mismatched, reason_cn):
    - Completing on a different date than `scheduled_date` (late next-day or early prior-day) -> mismatched.
    - On the same date, if planned time window exists:
      * finishing past `planned_end + grace_minutes` -> mismatched (overdue / delayed completion).
      * finishing before `planned_start` -> mismatched (completed outside planned window).
    - Finishing inside `[planned_start, planned_end + grace_minutes]` on `scheduled_date`,
      or an all-day task completed on `scheduled_date` -> on-time (not mismatched).
    """
    sched_date = str(task.get("scheduled_date") or "").strip()[:10]
    if not sched_date:
        return False, ""

    now_date = now_local.strftime("%Y-%m-%d")
    now_min = now_local.hour * 60 + now_local.minute

    if now_date > sched_date:
        return True, f"计划日期为 {sched_date}，实际完成日期为 {now_date}"
    if now_date < sched_date:
        return True, f"计划日期为 {sched_date}，当前时间早于计划日期"

    start_str = str(task.get("start_time") or "").strip()
    end_str = str(task.get("end_time") or "").strip()
    s_min = parse_hhmm(start_str) if start_str else None
    e_min = parse_hhmm(end_str) if end_str else None

    if e_min is None and s_min is not None:
        dur = max(5, int(task.get("duration_minutes") or 30))
        e_min = min(24 * 60 - 1, s_min + dur)

    if e_min is not None and now_min > e_min + grace_minutes:
        return True, f"计划完成时刻 {format_hhmm(e_min)}，当前时刻 {format_hhmm(now_min)}（晚于计划）"

    if s_min is not None and now_min < s_min:
        return True, f"计划时段 {format_hhmm(s_min)}–{format_hhmm(e_min or s_min)}，当前时刻 {format_hhmm(now_min)}（不在计划时段内）"

    return False, ""


def build_continuation_title(orig_title: str) -> str:
    """Append '（续）' cleanly to an interrupted task's title without duplicating suffixes."""
    clean = str(orig_title or "").strip()
    if not clean:
        return "续做日程"
    if clean.endswith("（续）") or clean.endswith("(续)"):
        return clean
    return f"{clean}（续）"
