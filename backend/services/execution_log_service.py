"""Task Actual Execution Time Logs service.

Supports recording multiple actual execution time segments per task (including
arbitrary past dates and cross-midnight intervals), soft overlap detection,
Focus Clock auto-capture, natural-language extraction, and fast batch enrichment.
"""

from __future__ import annotations

import re
from datetime import date, datetime, timedelta
from typing import Any, Dict, Iterable, List, Optional, Tuple
from zoneinfo import ZoneInfo

import backend.database as _db_mod
from backend.database import new_id, utc_now_iso

VALID_EXEC_SOURCES = ("manual", "focus_clock", "agent")
_DATE_RE = re.compile(r"^(\d{4})-(\d{2})-(\d{2})$")
_HHMM_RE = re.compile(r"^(\d{1,2}):(\d{2})$")


def normalize_execution_date(raw: Optional[str], fallback: Optional[str] = None) -> str:
    val = (raw or "").strip()[:10]
    if not val and fallback:
        val = fallback.strip()[:10]
    m = _DATE_RE.match(val)
    if not m:
        raise ValueError("执行日期格式应为 YYYY-MM-DD（例如 2026-12-22）。")
    try:
        datetime(int(m.group(1)), int(m.group(2)), int(m.group(3)))
    except ValueError:
        raise ValueError(f"无效的执行日期：{val}")
    return val


def normalize_hhmm(raw: Optional[str]) -> str:
    val = (raw or "").strip()
    if not val:
        return ""
    m = _HHMM_RE.match(val)
    if not m:
        raise ValueError(f"时间格式应为 HH:MM（例如 14:30），当前值：{val}")
    hh = int(m.group(1))
    mm = int(m.group(2))
    if hh < 0 or hh > 23 or mm < 0 or mm > 59:
        raise ValueError(f"时间超出有效范围：{val}")
    return f"{hh:02d}:{mm:02d}"


def hhmm_to_minutes(hhmm: str) -> Optional[int]:
    if not hhmm:
        return None
    m = _HHMM_RE.match(hhmm.strip())
    if not m:
        return None
    return int(m.group(1)) * 60 + int(m.group(2))


def compute_segment_duration(
    start_time: str,
    end_time: str,
    explicit_duration: Optional[int] = None,
) -> Tuple[int, bool]:
    """Return (duration_minutes, crosses_midnight).

    - When both start_time and end_time are provided:
      - If end > start: normal interval (end - start)
      - If end < start: cross-midnight interval (1440 - start + end), capped at 12h (720m)
      - If end == start: raise ValueError unless explicit_duration provided
    - When times are omitted: requires explicit_duration in [1, 720].
    """
    s_min = hhmm_to_minutes(start_time)
    e_min = hhmm_to_minutes(end_time)

    if s_min is not None and e_min is not None:
        if e_min > s_min:
            dur = e_min - s_min
            crosses = False
        elif e_min < s_min:
            dur = (1440 - s_min) + e_min
            crosses = True
            if dur > 720:
                raise ValueError("结束时间早于开始时间且跨午夜超过 12 小时，请检查起止时间或拆分为多段记录。")
        else:
            if explicit_duration and int(explicit_duration) >= 1:
                dur = min(720, int(explicit_duration))
                crosses = False
            else:
                raise ValueError("结束时间不能与开始时间相同。")
        return max(1, min(720, dur)), crosses

    if (s_min is not None) != (e_min is not None):
        raise ValueError("请同时填写开始时间和结束时间，或两者都留空仅填时长。")

    if explicit_duration is None or int(explicit_duration) < 1:
        raise ValueError("请填写起止时间，或至少填写 1 分钟以上的执行时长。")
    return max(1, min(720, int(explicit_duration))), False


def serialize_execution_log(row: Any) -> Dict[str, Any]:
    d = dict(row)
    st = str(d.get("start_time") or "")
    et = str(d.get("end_time") or "")
    s_min = hhmm_to_minutes(st)
    e_min = hhmm_to_minutes(et)
    crosses = bool(s_min is not None and e_min is not None and e_min < s_min)
    return {
        "id": str(d.get("id") or ""),
        "task_id": str(d.get("task_id") or ""),
        "execution_date": str(d.get("execution_date") or ""),
        "start_time": st,
        "end_time": et,
        "duration_minutes": max(0, int(d.get("duration_minutes") or 0)),
        "crosses_midnight": crosses,
        "source": str(d.get("source") or "manual"),
        "focus_session_id": str(d.get("focus_session_id") or ""),
        "note": str(d.get("note") or ""),
        "created_at": str(d.get("created_at") or ""),
        "updated_at": str(d.get("updated_at") or ""),
    }


def _intervals_for_segment(start_time: str, end_time: str) -> List[Tuple[int, int]]:
    s_min = hhmm_to_minutes(start_time)
    e_min = hhmm_to_minutes(end_time)
    if s_min is None or e_min is None:
        return []
    if e_min > s_min:
        return [(s_min, e_min)]
    if e_min < s_min:
        return [(s_min, 1440)]
    return []


def detect_soft_overlaps(
    conn: Any,
    execution_date: str,
    start_time: str,
    end_time: str,
    exclude_id: str = "",
) -> List[Dict[str, Any]]:
    """Detect same-day execution log overlaps as soft warnings (never hard-blocks)."""
    target_spans = _intervals_for_segment(start_time, end_time)
    if not target_spans:
        return []

    rows = conn.execute(
        """
        SELECT l.id, l.task_id, l.execution_date, l.start_time, l.end_time, l.duration_minutes,
               COALESCE(t.title, '') AS task_title
        FROM task_execution_logs l
        LEFT JOIN tasks t ON t.id = l.task_id
        WHERE l.execution_date = ?
          AND l.deleted_at = ''
          AND l.start_time != ''
          AND l.end_time != ''
          AND (? = '' OR l.id != ?)
        ORDER BY l.start_time ASC
        """,
        (execution_date, exclude_id, exclude_id),
    ).fetchall()

    warnings: List[Dict[str, Any]] = []
    for r in rows:
        other_spans = _intervals_for_segment(str(r["start_time"]), str(r["end_time"]))
        overlapped = False
        for a1, a2 in target_spans:
            for b1, b2 in other_spans:
                if a1 < b2 and b1 < a2:
                    overlapped = True
                    break
            if overlapped:
                break
        if overlapped:
            warnings.append(
                {
                    "log_id": str(r["id"]),
                    "task_id": str(r["task_id"]),
                    "task_title": str(r["task_title"] or "关联日程"),
                    "execution_date": str(r["execution_date"]),
                    "start_time": str(r["start_time"]),
                    "end_time": str(r["end_time"]),
                    "message": f"与 {r['execution_date']} {r['start_time']}–{r['end_time']}（{r['task_title'] or '另一日程'}）存在时间重叠（已保留）",
                }
            )
    return warnings


def _build_task_summary(conn: Any, task_id: str) -> Dict[str, Any]:
    trow = conn.execute(
        "SELECT id, title, scheduled_date, start_time, end_time, duration_minutes FROM tasks WHERE id = ?",
        (task_id,),
    ).fetchone()
    if not trow:
        raise LookupError("未找到对应日程任务。")
    rows = conn.execute(
        """
        SELECT * FROM task_execution_logs
        WHERE task_id = ? AND deleted_at = ''
        ORDER BY execution_date ASC, CASE WHEN start_time = '' THEN 1 ELSE 0 END, start_time ASC, created_at ASC
        """,
        (task_id,),
    ).fetchall()
    logs = [serialize_execution_log(r) for r in rows]
    planned = max(0, int(trow["duration_minutes"] or 0))
    actual = sum(x["duration_minutes"] for x in logs)
    return {
        "task_id": str(trow["id"]),
        "task_title": str(trow["title"] or ""),
        "scheduled_date": str(trow["scheduled_date"] or ""),
        "planned_minutes": planned,
        "actual_duration_minutes": actual,
        "variance_minutes": actual - planned if logs else 0,
        "execution_logs_count": len(logs),
        "execution_logs": logs,
    }


def list_task_execution_logs(task_id: str) -> Dict[str, Any]:
    with _db_mod.db.session() as conn:
        return _build_task_summary(conn, task_id)


def create_execution_logs(
    task_id: str,
    entries: List[Dict[str, Any]],
    default_source: str = "manual",
) -> Dict[str, Any]:
    if not entries:
        raise ValueError("请至少提供一条执行时间段。")
    now = utc_now_iso()
    created: List[Dict[str, Any]] = []
    overlap_warnings: List[Dict[str, Any]] = []

    with _db_mod.db.session() as conn:
        trow = conn.execute(
            "SELECT id, scheduled_date FROM tasks WHERE id = ? AND deleted_at = ''",
            (task_id,),
        ).fetchone()
        if not trow:
            raise LookupError("未找到对应日程任务。")
        fallback_date = str(trow["scheduled_date"] or "") or now[:10]

        for item in entries:
            exec_date = normalize_execution_date(item.get("execution_date"), fallback=fallback_date)
            st = normalize_hhmm(item.get("start_time"))
            et = normalize_hhmm(item.get("end_time"))
            exp_dur = item.get("duration_minutes")
            dur, _ = compute_segment_duration(st, et, int(exp_dur) if exp_dur is not None else None)
            src = str(item.get("source") or default_source or "manual").strip()
            if src not in VALID_EXEC_SOURCES:
                src = "manual"
            note = str(item.get("note") or "").strip()[:500]
            focus_sid = str(item.get("focus_session_id") or "").strip()[:80]

            warns = detect_soft_overlaps(conn, exec_date, st, et)
            if warns:
                overlap_warnings.extend(warns)

            lid = new_id("exl")
            conn.execute(
                """
                INSERT INTO task_execution_logs (
                    id, task_id, execution_date, start_time, end_time,
                    duration_minutes, source, focus_session_id, note,
                    deleted_at, created_at, updated_at
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '', ?, ?)
                """,
                (lid, task_id, exec_date, st, et, dur, src, focus_sid, note, now, now),
            )
            row = conn.execute("SELECT * FROM task_execution_logs WHERE id = ?", (lid,)).fetchone()
            created.append(serialize_execution_log(row))

        conn.execute("UPDATE tasks SET updated_at = ? WHERE id = ?", (now, task_id))
        summary = _build_task_summary(conn, task_id)

    return {
        "ok": True,
        "created": created,
        "overlap_warnings": overlap_warnings,
        "summary": summary,
    }


def update_execution_log(
    task_id: str,
    log_id: str,
    updates: Dict[str, Any],
) -> Dict[str, Any]:
    now = utc_now_iso()
    with _db_mod.db.session() as conn:
        row = conn.execute(
            "SELECT * FROM task_execution_logs WHERE id = ? AND task_id = ? AND deleted_at = ''",
            (log_id, task_id),
        ).fetchone()
        if not row:
            raise LookupError("未找到该执行时间记录。")
        cur = dict(row)

        exec_date = (
            normalize_execution_date(updates.get("execution_date"))
            if "execution_date" in updates and updates.get("execution_date") is not None
            else str(cur["execution_date"])
        )
        st = (
            normalize_hhmm(updates.get("start_time"))
            if "start_time" in updates and updates.get("start_time") is not None
            else str(cur["start_time"] or "")
        )
        et = (
            normalize_hhmm(updates.get("end_time"))
            if "end_time" in updates and updates.get("end_time") is not None
            else str(cur["end_time"] or "")
        )
        exp_dur = updates.get("duration_minutes") if "duration_minutes" in updates else None
        if st and et:
            dur, _ = compute_segment_duration(st, et, int(exp_dur) if exp_dur is not None else None)
        else:
            fallback_dur = int(exp_dur) if exp_dur is not None else int(cur.get("duration_minutes") or 0)
            dur, _ = compute_segment_duration(st, et, fallback_dur)
        note = (
            str(updates.get("note") or "").strip()[:500]
            if "note" in updates and updates.get("note") is not None
            else str(cur.get("note") or "")
        )

        warns = detect_soft_overlaps(conn, exec_date, st, et, exclude_id=log_id)
        conn.execute(
            """
            UPDATE task_execution_logs
            SET execution_date = ?, start_time = ?, end_time = ?,
                duration_minutes = ?, note = ?, updated_at = ?
            WHERE id = ?
            """,
            (exec_date, st, et, dur, note, now, log_id),
        )
        conn.execute("UPDATE tasks SET updated_at = ? WHERE id = ?", (now, task_id))
        updated_row = conn.execute("SELECT * FROM task_execution_logs WHERE id = ?", (log_id,)).fetchone()
        summary = _build_task_summary(conn, task_id)

    return {
        "ok": True,
        "log": serialize_execution_log(updated_row),
        "overlap_warnings": warns,
        "summary": summary,
    }


def delete_execution_log(task_id: str, log_id: str) -> Dict[str, Any]:
    now = utc_now_iso()
    with _db_mod.db.session() as conn:
        row = conn.execute(
            "SELECT id FROM task_execution_logs WHERE id = ? AND task_id = ? AND deleted_at = ''",
            (log_id, task_id),
        ).fetchone()
        if not row:
            raise LookupError("未找到该执行时间记录。")
        conn.execute(
            "UPDATE task_execution_logs SET deleted_at = ?, updated_at = ? WHERE id = ?",
            (now, now, log_id),
        )
        conn.execute("UPDATE tasks SET updated_at = ? WHERE id = ?", (now, task_id))
        summary = _build_task_summary(conn, task_id)
    return {"ok": True, "summary": summary}


def list_execution_logs_by_range(start_date: str, end_date: str) -> List[Dict[str, Any]]:
    s_date = normalize_execution_date(start_date)
    e_date = normalize_execution_date(end_date)
    with _db_mod.db.session() as conn:
        rows = conn.execute(
            """
            SELECT l.*, t.title AS task_title, t.priority AS task_priority,
                   t.status AS task_status, t.scheduled_date AS task_scheduled_date,
                   t.start_time AS task_start_time, t.end_time AS task_end_time,
                   t.duration_minutes AS task_planned_minutes, t.goal_id AS task_goal_id
            FROM task_execution_logs l
            INNER JOIN tasks t ON t.id = l.task_id
            WHERE l.deleted_at = ''
              AND t.deleted_at = ''
              AND l.execution_date >= ?
              AND l.execution_date <= ?
            ORDER BY l.execution_date ASC, CASE WHEN l.start_time = '' THEN 1 ELSE 0 END, l.start_time ASC, l.created_at ASC
            """,
            (s_date, e_date),
        ).fetchall()

    out: List[Dict[str, Any]] = []
    for r in rows:
        item = serialize_execution_log(r)
        item["task_title"] = str(r["task_title"] or "")
        item["task_priority"] = str(r["task_priority"] or "P1")
        item["task_status"] = str(r["task_status"] or "todo")
        item["task_scheduled_date"] = str(r["task_scheduled_date"] or "")
        item["task_start_time"] = str(r["task_start_time"] or "")
        item["task_end_time"] = str(r["task_end_time"] or "")
        item["task_planned_minutes"] = int(r["task_planned_minutes"] or 0)
        item["task_goal_id"] = r["task_goal_id"]
        out.append(item)
    return out


def attach_execution_logs_to_tasks(
    tasks: List[Dict[str, Any]],
    conn: Optional[Any] = None,
) -> List[Dict[str, Any]]:
    """Batch-enrich task dicts with actual_duration_minutes, execution_logs_count & execution_logs."""
    if not tasks:
        return tasks
    task_ids = [str(t.get("id") or "") for t in tasks if t.get("id")]
    if not task_ids:
        return tasks

    def _run(c: Any) -> Dict[str, List[Dict[str, Any]]]:
        grouped: Dict[str, List[Dict[str, Any]]] = {}
        # SQLite parameter chunking (safe for > 500 tasks)
        for idx in range(0, len(task_ids), 400):
            chunk = task_ids[idx : idx + 400]
            ph = ",".join("?" for _ in chunk)
            rows = c.execute(
                f"""
                SELECT * FROM task_execution_logs
                WHERE task_id IN ({ph}) AND deleted_at = ''
                ORDER BY execution_date ASC, CASE WHEN start_time = '' THEN 1 ELSE 0 END, start_time ASC, created_at ASC
                """,
                tuple(chunk),
            ).fetchall()
            for r in rows:
                s = serialize_execution_log(r)
                grouped.setdefault(s["task_id"], []).append(s)
        return grouped

    if conn is not None:
        grouped = _run(conn)
    else:
        with _db_mod.db.session() as own_conn:
            grouped = _run(own_conn)

    for t in tasks:
        tid = str(t.get("id") or "")
        logs = grouped.get(tid, [])
        t["execution_logs"] = logs
        t["execution_logs_count"] = len(logs)
        t["actual_duration_minutes"] = sum(x["duration_minutes"] for x in logs)
    return tasks


def record_focus_session_execution_log(
    conn: Any,
    *,
    task_id: str,
    focus_session_id: str,
    started_at_iso: str,
    ended_at_iso: str,
    actual_minutes: float,
    note: str = "",
) -> Optional[Dict[str, Any]]:
    """Auto-persist a Focus Clock session as a task_execution_logs segment (deduplicated by focus_session_id)."""
    if not task_id or not focus_session_id:
        return None
    existing = conn.execute(
        "SELECT id FROM task_execution_logs WHERE focus_session_id = ? AND deleted_at = ''",
        (focus_session_id,),
    ).fetchone()
    if existing:
        return None

    trow = conn.execute("SELECT id, scheduled_date FROM tasks WHERE id = ? AND deleted_at = ''", (task_id,)).fetchone()
    if not trow:
        return None

    tz_name = _db_mod.db.get_setting("timezone", "Asia/Shanghai")
    try:
        tz = ZoneInfo(str(tz_name or "Asia/Shanghai"))
    except Exception:
        tz = ZoneInfo("Asia/Shanghai")

    def _parse_local(iso_s: str) -> Optional[datetime]:
        if not iso_s:
            return None
        try:
            dt = datetime.fromisoformat(iso_s.replace("Z", "+00:00"))
            if dt.tzinfo is None:
                return dt.replace(tzinfo=tz)
            return dt.astimezone(tz)
        except Exception:
            return None

    dur_mins = max(1, min(720, int(round(float(actual_minutes or 0)))))
    end_dt = _parse_local(ended_at_iso) or datetime.now(tz)
    start_dt = _parse_local(started_at_iso)
    if start_dt is None or start_dt >= end_dt:
        start_dt = end_dt - timedelta(minutes=dur_mins)

    exec_date = start_dt.strftime("%Y-%m-%d")
    start_hhmm = start_dt.strftime("%H:%M")
    end_hhmm = end_dt.strftime("%H:%M")
    if start_hhmm == end_hhmm:
        end_dt_adj = start_dt + timedelta(minutes=max(1, dur_mins))
        end_hhmm = end_dt_adj.strftime("%H:%M")

    lid = new_id("exl")
    now = utc_now_iso()
    clean_note = str(note or "").strip()[:500]
    conn.execute(
        """
        INSERT INTO task_execution_logs (
            id, task_id, execution_date, start_time, end_time,
            duration_minutes, source, focus_session_id, note,
            deleted_at, created_at, updated_at
        )
        VALUES (?, ?, ?, ?, ?, ?, 'focus_clock', ?, ?, '', ?, ?)
        """,
        (lid, task_id, exec_date, start_hhmm, end_hhmm, dur_mins, focus_session_id, clean_note, now, now),
    )
    conn.execute("UPDATE tasks SET updated_at = ? WHERE id = ?", (now, task_id))
    row = conn.execute("SELECT * FROM task_execution_logs WHERE id = ?", (lid,)).fetchone()
    return serialize_execution_log(row) if row else None


def parse_natural_execution_segments(
    text: str,
    local_now: datetime,
) -> List[Dict[str, Any]]:
    """Extract one or more actual execution segments from Chinese/English natural language.

    Examples:
    - "刚才 14:10-15:00 推进了这篇论文"
    - "昨天晚上 9点到10点半 画了速写"
    - "2026-12-20 09:30~11:00 和 14:00-15:20 做了两段"
    - "刚刚做了 45 分钟"
    """
    raw = (text or "").strip()
    if not raw:
        return []

    # Build ordered date anchors across the utterance so mixed-date phrases like
    # "昨晚 21:00-21:40 和今天 10:15-11:00" resolve each segment to its nearest preceding date!
    date_anchors: List[Tuple[int, date]] = []
    for dm in re.finditer(r"(\d{4})[-/年](\d{1,2})[-/月](\d{1,2})日?", raw):
        try:
            date_anchors.append((dm.start(), date(int(dm.group(1)), int(dm.group(2)), int(dm.group(3)))))
        except ValueError:
            pass
    for dm in re.finditer(r"(前天|昨天|昨晚|今天|今日|今晚|yesterday|today)", raw, re.IGNORECASE):
        tok = dm.group(1).lower()
        if tok == "前天":
            date_anchors.append((dm.start(), local_now.date() - timedelta(days=2)))
        elif tok in ("昨天", "昨晚", "yesterday"):
            date_anchors.append((dm.start(), local_now.date() - timedelta(days=1)))
        else:
            date_anchors.append((dm.start(), local_now.date()))
    date_anchors.sort(key=lambda pair: pair[0])

    default_date = date_anchors[0][1] if date_anchors else local_now.date()

    def _date_for_pos(pos: int) -> date:
        chosen = default_date
        for apos, adate in date_anchors:
            if apos <= pos:
                chosen = adate
            else:
                break
        return chosen

    is_evening_hint = bool(re.search(r"(晚上|今晚|昨晚|夜里|傍晚|下午|pm)", raw, re.IGNORECASE))

    def _norm_h(h: int, m: int, hint_pm: bool) -> str:
        if hint_pm and 1 <= h <= 11:
            h += 12
        h = max(0, min(23, h))
        m = max(0, min(59, m))
        return f"{h:02d}:{m:02d}"

    segments: List[Dict[str, Any]] = []

    # 1. Explicit HH:MM - HH:MM ranges (supports multiple ranges across different dates in one sentence!)
    for m in re.finditer(r"(\d{1,2})[:：](\d{2})\s*(?:[-–—~至到]|to)\s*(\d{1,2})[:：](\d{2})", raw, re.IGNORECASE):
        h1, m1, h2, m2 = int(m.group(1)), int(m.group(2)), int(m.group(3)), int(m.group(4))
        seg_date = _date_for_pos(m.start())
        local_prefix = raw[max(0, m.start() - 10) : m.start()]
        local_evening = bool(re.search(r"(晚上|今晚|昨晚|夜里|傍晚|下午|pm)", local_prefix, re.IGNORECASE))
        local_morning = bool(re.search(r"(上午|早上|早晨|清晨|中午|am)", local_prefix, re.IGNORECASE))
        use_pm = (local_evening or (is_evening_hint and not local_morning and len(date_anchors) <= 1)) and h1 < 12 and h2 < 12
        st = _norm_h(h1, m1, use_pm)
        et = _norm_h(h2, m2, use_pm)
        try:
            dur, _ = compute_segment_duration(st, et)
            segments.append(
                {
                    "execution_date": seg_date.isoformat(),
                    "start_time": st,
                    "end_time": et,
                    "duration_minutes": dur,
                }
            )
        except ValueError:
            continue

    # 2. Chinese colloquial "9点半到10点20" / "晚上9点到10点半"
    if not segments:
        cn_pat = re.compile(
            r"(上午|早上|中午|下午|傍晚|晚上|今晚|昨晚)?\s*(\d{1,2})\s*[点時时](半|(\d{1,2})分?)?\s*(?:[-–—~至到])\s*(上午|早上|中午|下午|傍晚|晚上)?\s*(\d{1,2})\s*[点時时](半|(\d{1,2})分?)?"
        )
        for m in cn_pat.finditer(raw):
            p1, h1_s, min1_raw, min1_num, p2, h2_s, min2_raw, min2_num = m.groups()
            seg_date = _date_for_pos(m.start())
            h1, h2 = int(h1_s), int(h2_s)
            m1 = 30 if min1_raw == "半" else (int(min1_num) if min1_num else 0)
            m2 = 30 if min2_raw == "半" else (int(min2_num) if min2_num else 0)
            pm1 = (p1 in ("下午", "傍晚", "晚上", "今晚", "昨晚")) or (not p1 and is_evening_hint)
            pm2 = (p2 in ("下午", "傍晚", "晚上")) or (not p2 and pm1)
            st = _norm_h(h1, m1, pm1)
            et = _norm_h(h2, m2, pm2)
            try:
                dur, _ = compute_segment_duration(st, et)
                segments.append(
                    {
                        "execution_date": seg_date.isoformat(),
                        "start_time": st,
                        "end_time": et,
                        "duration_minutes": dur,
                    }
                )
            except ValueError:
                continue

    # 3. Relative duration ("刚刚做了 45 分钟" / "推进了 1.5 小时")
    if not segments and re.search(r"(刚才|刚刚|刚|做了|推进了|写了|学了|练了|补录|记录)", raw):
        dur_mins: Optional[int] = None
        mh = re.search(r"(\d+(?:\.\d+)?)\s*(?:个?小时|h|hr|hours?)", raw, re.IGNORECASE)
        mm = re.search(r"(\d+)\s*(?:分钟|分|min|mins|m\b)", raw, re.IGNORECASE)
        if mh:
            dur_mins = int(round(float(mh.group(1)) * 60))
            if mm:
                dur_mins += int(mm.group(1))
        elif mm:
            dur_mins = int(mm.group(1))
        if dur_mins and 1 <= dur_mins <= 720:
            end_dt = local_now
            if default_date != local_now.date():
                # Past date without explicit clock time: record pure duration on that past date
                segments.append(
                    {
                        "execution_date": default_date.isoformat(),
                        "start_time": "",
                        "end_time": "",
                        "duration_minutes": dur_mins,
                    }
                )
            else:
                start_dt = end_dt - timedelta(minutes=dur_mins)
                segments.append(
                    {
                        "execution_date": start_dt.strftime("%Y-%m-%d"),
                        "start_time": start_dt.strftime("%H:%M"),
                        "end_time": end_dt.strftime("%H:%M"),
                        "duration_minutes": dur_mins,
                    }
                )

    return segments
