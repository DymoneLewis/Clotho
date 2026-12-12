from __future__ import annotations

import difflib
import json
import re
from datetime import date, datetime, timedelta
from typing import Any, Dict, List, Optional, Tuple
from zoneinfo import ZoneInfo

from backend.database import DEFAULT_SOP_PERSONA, Database, db, new_id, utc_now_iso
from backend.services.llm_router import LLMRouter, extract_json_payload, llm_router

PRIORITY_RANK = {"P0": 0, "P1": 1, "P2": 2}

RESCHEDULE_CATEGORY_CN = {
    "urgent_interrupt": "紧急插入/打断",
    "early_finish": "任务提前结束",
    "late_start": "起晚/开工推迟",
    "energy_low": "精力/状态不佳",
    "future_adjust": "未来日程微调",
    "manual_adjust": "常规动态重排",
}


def classify_reschedule_event(
    situation: str,
    after_tasks: List[Dict[str, Any]],
    new_tasks: List[Dict[str, Any]],
) -> str:
    sit = (situation or "").strip()
    has_urgent = any((x.get("kind") or "") == "urgent" for x in new_tasks)
    has_interrupted = any((x.get("new_status") or x.get("status")) == "interrupted" for x in after_tasks)
    has_early_done = any(
        (x.get("new_status") or x.get("status")) == "done" and (x.get("old_status") or "") == "in_progress"
        for x in after_tasks
    )
    if has_urgent or has_interrupted or any(k in sit for k in ("紧急", "插入", "打断", "加会", "突发", "线上")):
        return "urgent_interrupt"
    if has_early_done or "提前" in sit:
        return "early_finish"
    if any(k in sit for k in ("起晚", "迟到", "推迟", "刚醒", "晚起")):
        return "late_start"
    if any(k in sit for k in ("精力", "状态不佳", "疲劳", "累", "不舒服")):
        return "energy_low"
    if any(k in sit for k in ("未来", "挪到", "改期", "调整")):
        return "future_adjust"
    return "manual_adjust"


def _normalize_task_title(title: str) -> str:
    s = (title or "").strip().lower()
    # Strip common DDL / action prefixes and bracketed tags
    s = re.sub(r"[\[【(（].*?[\]】)）]", "", s)
    s = re.sub(r"^(ddl|截止|完成|推进|继续|处理|跟进|落实|执行|进行)\s*[:：\-—]?\s*", "", s)
    s = re.sub(r"[\s\-—_:：,，.。!！?？/\\]+", "", s)
    return s


def task_titles_highly_similar(title_a: str, title_b: str) -> bool:
    """Detect whether two task titles on the same day describe the same deliverable/DDL."""
    na = _normalize_task_title(title_a)
    nb = _normalize_task_title(title_b)
    if not na or not nb:
        return False
    if na == nb:
        return True
    shorter, longer = (na, nb) if len(na) <= len(nb) else (nb, na)
    if len(shorter) >= 4 and shorter in longer:
        return True
    if difflib.SequenceMatcher(None, na, nb).ratio() >= 0.62:
        return True
    if len(na) >= 3 and len(nb) >= 3:
        ba = {na[i : i + 2] for i in range(len(na) - 1)}
        bb = {nb[i : i + 2] for i in range(len(nb) - 1)}
        if ba and bb and (len(ba & bb) / len(ba | bb)) >= 0.55:
            return True
    return False


def _merge_ddl_description(existing_desc: str, new_desc: str, existing_level: str) -> str:
    """Merge day execution description while preserving the original DDL milestone requirement."""
    e_desc = (existing_desc or "").strip()
    n_desc = (new_desc or "").strip()
    ddl_tag = "年度 DDL" if existing_level == "year" else "月度 DDL" if existing_level == "month" else "原日程"
    marker = f"【{ddl_tag} 要求】"
    if not e_desc:
        return n_desc
    if not n_desc:
        return e_desc if marker in e_desc or existing_level not in ("month", "year") else f"{marker}{e_desc}"
    if e_desc in n_desc:
        return n_desc
    if n_desc in e_desc:
        return e_desc
    if existing_level in ("month", "year"):
        ddl_part = e_desc if marker in e_desc else f"{marker}{e_desc}"
        return f"{n_desc}\n{ddl_part}"
    return f"{n_desc}\n{e_desc}"


def get_local_now(tz_name: str = "Asia/Shanghai") -> datetime:
    try:
        tz = ZoneInfo(tz_name)
    except Exception:
        tz = ZoneInfo("Asia/Shanghai")
    return datetime.now(tz)


def parse_hhmm(value: str) -> Optional[int]:
    if not value or ":" not in value:
        return None
    parts = value.strip().split(":")
    if len(parts) != 2:
        return None
    try:
        h = int(parts[0])
        m = int(parts[1])
        if 0 <= h <= 23 and 0 <= m <= 59:
            return h * 60 + m
    except ValueError:
        return None
    return None


def format_hhmm(minutes: int) -> str:
    clamped = max(0, min(23 * 60 + 59, minutes))
    return f"{clamped // 60:02d}:{clamped % 60:02d}"


def next_period_key(level: str, now: Optional[datetime] = None) -> str:
    ref = now or get_local_now()
    if level == "day":
        return (ref + timedelta(days=1)).strftime("%Y-%m-%d")
    if level == "week":
        next_week = ref + timedelta(days=7)
        iso_year, iso_week, _ = next_week.isocalendar()
        return f"{iso_year}-W{iso_week:02d}"
    if level == "month":
        if ref.month == 12:
            return f"{ref.year + 1}-01"
        return f"{ref.year}-{ref.month + 1:02d}"
    if level == "year":
        return str(ref.year + 1)
    return ref.strftime("%Y-%m-%d")


def current_period_key(level: str, now: Optional[datetime] = None) -> str:
    ref = now or get_local_now()
    if level == "day":
        return ref.strftime("%Y-%m-%d")
    if level == "week":
        iso_year, iso_week, _ = ref.isocalendar()
        return f"{iso_year}-W{iso_week:02d}"
    if level == "month":
        return ref.strftime("%Y-%m")
    if level == "year":
        return str(ref.year)
    return ref.strftime("%Y-%m-%d")


def period_date_range(level: str, period_key: str) -> Tuple[str, str]:
    """Return inclusive (start_date, end_date) in YYYY-MM-DD for a period key."""
    if level == "day":
        return period_key, period_key
    if level == "week":
        # Format YYYY-Www
        year_str, week_str = period_key.split("-W")
        start = date.fromisocalendar(int(year_str), int(week_str), 1)
        end = start + timedelta(days=6)
        return start.isoformat(), end.isoformat()
    if level == "month":
        year_str, month_str = period_key.split("-")
        y, m = int(year_str), int(month_str)
        start = date(y, m, 1)
        if m == 12:
            end = date(y, 12, 31)
        else:
            end = date(y, m + 1, 1) - timedelta(days=1)
        return start.isoformat(), end.isoformat()
    if level == "year":
        y = int(period_key)
        return f"{y}-01-01", f"{y}-12-31"
    return period_key, period_key


def validate_and_fix_schedule(
    kept_tasks: List[Dict[str, Any]],
    locked_tasks: List[Dict[str, Any]],
    window_start: str,
    window_end: str,
    lunch_start: str = "12:00",
    lunch_end: str = "13:30",
    target_date: str = "",
    pinned_tasks: Optional[List[Dict[str, Any]]] = None,
) -> Tuple[List[Dict[str, Any]], List[Dict[str, Any]], List[str]]:
    """
    Deterministic safety net after LLM rescheduling:
    - Preserves pinned_tasks (e.g. already-started in_progress tasks, even if start_time < window_start).
    - Guarantees locked_tasks (fixed meetings & urgent inserts) stay at their exact times.
    - Ensures kept tasks have valid non-overlapping slots within [window_start, window_end].
    - If a task still overflows window_end, moves lowest-priority overflowing tasks to overflow_deferred.
    """
    start_min = parse_hhmm(window_start) or 9 * 60
    end_min = parse_hhmm(window_end) or 22 * 60
    lunch_s = parse_hhmm(lunch_start)
    lunch_e = parse_hhmm(lunch_end)

    occupied: List[Tuple[int, int]] = []
    final_items: List[Dict[str, Any]] = []
    warnings: List[str] = []

    # 0. Place pinned tasks first (in-progress tasks whose start_time is already in the past)
    for pt in pinned_tasks or []:
        s = parse_hhmm(pt.get("start_time", ""))
        e = parse_hhmm(pt.get("end_time", ""))
        item = dict(pt)
        if s is not None and e is not None and e > s:
            occupied.append((s, e))
            item["duration_minutes"] = e - s
        if target_date and not item.get("scheduled_date"):
            item["scheduled_date"] = target_date
        final_items.append(item)

    # 1. Place locked tasks next (fixed meetings & locked urgent inserts)
    for lt in locked_tasks:
        s = parse_hhmm(lt.get("start_time", ""))
        e = parse_hhmm(lt.get("end_time", ""))
        item = dict(lt)
        if s is not None and e is not None and e > s:
            occupied.append((s, e))
            item["duration_minutes"] = e - s
        if target_date and not item.get("scheduled_date"):
            item["scheduled_date"] = target_date
        final_items.append(item)

    # Reserve lunch break only if no locked event covers it and window spans across it
    blocked = list(occupied)
    if lunch_s is not None and lunch_e is not None and lunch_e > lunch_s and start_min < lunch_s < end_min:
        blocked.append((lunch_s, lunch_e))
    blocked.sort()

    def is_free(s: int, e: int, intervals: List[Tuple[int, int]]) -> bool:
        if s < start_min or e > end_min or e <= s:
            return False
        for bs, be in intervals:
            if not (e <= bs or s >= be):
                return False
        return True

    def find_earliest_slot(duration: int, preferred_start: int, intervals: List[Tuple[int, int]]) -> Optional[Tuple[int, int]]:
        cursor = max(start_min, preferred_start)
        sorted_iv = sorted(intervals)
        # First try from preferred_start onward, then from window_start
        for start_try in (cursor, start_min):
            pos = start_try
            while pos + duration <= end_min:
                conflict = None
                for bs, be in sorted_iv:
                    if not (pos + duration <= bs or pos >= be):
                        conflict = (bs, be)
                        break
                if conflict is None:
                    return pos, pos + duration
                pos = max(pos + 5, conflict[1])
        return None

    # Sort movable tasks by priority (P0 first) then proposed start time
    def sort_key(item: Dict[str, Any]) -> Tuple[int, int]:
        prio = PRIORITY_RANK.get(item.get("priority", "P1"), 1)
        ps = parse_hhmm(item.get("start_time", "")) or start_min
        return (prio, ps)

    ordered = sorted(kept_tasks, key=sort_key)
    overflow_deferred: List[Dict[str, Any]] = []

    for task in ordered:
        duration = max(15, int(task.get("duration_minutes") or 30))
        prop_s = parse_hhmm(task.get("start_time", ""))
        prop_e = parse_hhmm(task.get("end_time", ""))
        if prop_s is not None and prop_e is not None and prop_e > prop_s:
            duration = prop_e - prop_s

        chosen_slot: Optional[Tuple[int, int]] = None
        if prop_s is not None and is_free(prop_s, prop_s + duration, blocked):
            chosen_slot = (prop_s, prop_s + duration)
        else:
            chosen_slot = find_earliest_slot(duration, prop_s or start_min, blocked)
            # If still tight, allow using lunch window for P0 tasks
            if chosen_slot is None and task.get("priority") == "P0":
                chosen_slot = find_earliest_slot(duration, start_min, occupied)
                if chosen_slot:
                    warnings.append(f"为保障 P0 任务「{task['title']}」，已压缩午休缓冲时段。")

        if chosen_slot is None:
            deferred_copy = dict(task)
            deferred_copy["action"] = "defer"
            deferred_copy["defer_reason"] = deferred_copy.get("defer_reason") or "当日可用时间不足，优先保障高优任务"
            overflow_deferred.append(deferred_copy)
            warnings.append(f"时间窗不足，任务「{task['title']}」({task.get('priority', 'P1')}) 已顺延至次日。")
        else:
            s, e = chosen_slot
            occupied.append((s, e))
            blocked.append((s, e))
            updated = dict(task)
            updated["start_time"] = format_hhmm(s)
            updated["end_time"] = format_hhmm(e)
            updated["duration_minutes"] = e - s
            if target_date:
                updated["scheduled_date"] = target_date
            updated["action"] = "keep"
            final_items.append(updated)

    final_items.sort(key=lambda x: parse_hhmm(x.get("start_time", "")) or 24 * 60)
    return final_items, overflow_deferred, warnings


def normalize_kr_weights(krs: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """Ensure KR weights are clean integers summing to exactly 100."""
    if not krs:
        return []
    n = len(krs)
    raw: List[float] = []
    for kr in krs:
        try:
            w = float(kr.get("weight", 0) or 0)
        except (TypeError, ValueError):
            w = 0.0
        raw.append(max(0.0, w))

    total = sum(raw)
    if total <= 0:
        base = 100 // n
        rem = 100 - base * n
        weights = [base + (1 if i < rem else 0) for i in range(n)]
    else:
        weights = [max(1, int(round(w * 100.0 / total))) for w in raw]
        diff = 100 - sum(weights)
        if diff != 0:
            # Apply rounding adjustment to the largest weight item
            idx = max(range(n), key=lambda i: weights[i])
            weights[idx] = max(1, weights[idx] + diff)

    normalized: List[Dict[str, Any]] = []
    for idx, kr in enumerate(krs):
        item = dict(kr)
        item["weight"] = weights[idx]
        normalized.append(item)
    return normalized


def compute_objective_progress(krs: List[Dict[str, Any]]) -> Optional[int]:
    """Weighted rollup of Key Result progresses (0-100)."""
    if not krs:
        return None
    total_w = sum(max(0, int(kr.get("weight", 0) or 0)) for kr in krs)
    if total_w > 0:
        weighted = sum(
            max(0, min(100, int(kr.get("progress", 0) or 0))) * max(0, int(kr.get("weight", 0) or 0))
            for kr in krs
        )
        return int(round(weighted / total_w))
    avg = sum(max(0, min(100, int(kr.get("progress", 0) or 0))) for kr in krs) / len(krs)
    return int(round(avg))


class SOPEngine:
    def __init__(self, database: Optional[Database] = None, router: Optional[LLMRouter] = None) -> None:
        self.db = database or db
        self.llm = router or llm_router

    def _get_persona(self) -> str:
        return self.db.get_setting("sop_persona", DEFAULT_SOP_PERSONA) or DEFAULT_SOP_PERSONA

    def _allow_model_fallback(self) -> bool:
        routing = self.db.get_setting("model_routing", {}) or {}
        return bool(routing.get("allow_fallback", False))

    @staticmethod
    def _extract_raw_task_list(obj: Any) -> List[Any]:
        if not isinstance(obj, dict):
            return []
        for key in ("tasks", "task_list", "schedule", "deliverables", "items", "plan_tasks"):
            val = obj.get(key)
            if isinstance(val, list) and len(val) > 0:
                return val
        return []

    @staticmethod
    def _extract_tasks_from_markdown_fallback(level: str, period_key: str, md_text: str) -> List[Dict[str, Any]]:
        """Last-resort deterministic parser: recover structured tasks from Markdown tables or bullet lines if LLM omitted JSON tasks."""
        if not md_text or not md_text.strip():
            return []
        tasks: List[Dict[str, Any]] = []
        seen_titles: set = set()
        default_due = period_key if level == "day" else ""
        if level in ("week", "month", "year"):
            try:
                _, default_due = period_date_range(level, period_key)
            except Exception:
                default_due = ""

        def _push(title: str, priority: str = "P1", start_t: str = "", end_t: str = "", due: str = "", desc: str = "") -> None:
            t = re.sub(r"^[\*\-\•\d\.\)\s【\[]+|[\*\s]+$", "", title).strip()
            t = re.sub(r"\*\*(.+?)\*\*", r"\1", t).strip()
            if not t or len(t) < 2 or t in seen_titles:
                return
            if t in ("时间", "时段", "任务", "事项", "优先级", "截止日期", "交付物", "描述", "备注", "目标"):
                return
            seen_titles.add(t)
            pr = priority.upper() if priority and priority.upper() in ("P0", "P1", "P2") else "P1"
            tasks.append(
                {
                    "title": t[:120],
                    "description": desc[:240],
                    "priority": pr,
                    "scheduled_date": period_key if level == "day" else (due or default_due),
                    "due_date": "" if level == "day" else (due or default_due),
                    "start_time": start_t if level == "day" else "",
                    "end_time": end_t if level == "day" else "",
                    "duration_minutes": 60,
                    "is_locked": False,
                }
            )

        for raw_line in md_text.splitlines():
            line = raw_line.strip()
            if not line or line.startswith("#"):
                continue
            # 1) Markdown table row: | 09:30-11:00 | P0 | Task Title | Desc |
            if line.startswith("|") and line.endswith("|") and not re.match(r"^\|[\s:\-|]+\|$", line):
                cells = [c.strip() for c in line.strip("|").split("|")]
                if len(cells) >= 2:
                    joined = " ".join(cells)
                    tm = re.search(r"(\d{1,2}:\d{2})\s*[-~–—至]\s*(\d{1,2}:\d{2})", joined)
                    dm = re.search(r"(\d{4}-\d{2}-\d{2})", joined)
                    pm = re.search(r"\b(P[012])\b", joined, re.I)
                    if tm or dm or pm:
                        # Pick the best title cell (not pure time/date/priority)
                        title_cell = ""
                        desc_parts = []
                        for c in cells:
                            c_clean = re.sub(r"\*\*(.+?)\*\*", r"\1", c).strip()
                            if not c_clean or re.fullmatch(r"(?:P[012]|\d{1,2}:\d{2}\s*[-~–—至]\s*\d{1,2}:\d{2}|\d{4}-\d{2}-\d{2}|\d+\s*(?:分钟|min|h|小时))", c_clean, re.I):
                                continue
                            if not title_cell:
                                title_cell = c_clean
                            else:
                                desc_parts.append(c_clean)
                        if title_cell:
                            _push(
                                title_cell,
                                priority=pm.group(1) if pm else "P1",
                                start_t=tm.group(1).zfill(5) if tm else "",
                                end_t=tm.group(2).zfill(5) if tm else "",
                                due=dm.group(1) if dm else default_due,
                                desc="；".join(desc_parts),
                            )
                continue

            # 2) Bullet / numbered line with time range or priority or date
            if re.match(r"^(?:[-*•]|\d+[.、)])\s+", line):
                body = re.sub(r"^(?:[-*•]|\d+[.、)])\s+", "", line).strip()
                tm = re.search(r"(\d{1,2}:\d{2})\s*[-~–—至]\s*(\d{1,2}:\d{2})", body)
                dm = re.search(r"(\d{4}-\d{2}-\d{2})", body)
                pm = re.search(r"\b(P[012])\b", body, re.I)
                if tm or dm or pm:
                    cleaned = body
                    if tm:
                        cleaned = cleaned.replace(tm.group(0), " ")
                    if pm:
                        cleaned = re.sub(r"[\[\(（【]?\b" + pm.group(1) + r"\b[\]\)）】]?", " ", cleaned, flags=re.I)
                    cleaned = re.sub(r"(?:截止|DDL)[:：\s]*" + (dm.group(1) if dm else "NOMATCH"), " ", cleaned)
                    cleaned = re.sub(r"\s{2,}", " ", cleaned).strip(" -—:：|·")
                    parts = re.split(r"[：:]\s+", cleaned, maxsplit=1)
                    title_part = parts[0].strip() if parts else cleaned
                    desc_part = parts[1].strip() if len(parts) > 1 else ""
                    _push(
                        title_part,
                        priority=pm.group(1) if pm else "P1",
                        start_t=tm.group(1).zfill(5) if tm else "",
                        end_t=tm.group(2).zfill(5) if tm else "",
                        due=dm.group(1) if dm else default_due,
                        desc=desc_part,
                    )
        return tasks[:15]

    @staticmethod
    def _normalize_draft_tasks(level: str, period_key: str, raw_tasks: List[Any]) -> List[Dict[str, Any]]:
        """
        Enforce time granularity rules:
        - day plans keep scheduled_date + start_time + end_time
        - week / month / year plans only use due_date (also stored in scheduled_date) and strip exact clock times.
        """
        default_due = period_key if level == "day" else ""
        if level in ("week", "month", "year"):
            try:
                _, end_d = period_date_range(level, period_key)
                default_due = end_d
            except Exception:
                default_due = ""

        cleaned: List[Dict[str, Any]] = []
        for raw in raw_tasks or []:
            if isinstance(raw, str) and raw.strip():
                raw = {"title": raw.strip(), "priority": "P1"}
            if not isinstance(raw, dict):
                continue
            item = dict(raw)
            title = str(item.get("title") or item.get("name") or item.get("task") or item.get("content") or "").strip()
            if not title:
                continue
            item["title"] = title
            pr = str(item.get("priority") or "P1").strip().upper()
            item["priority"] = pr if pr in ("P0", "P1", "P2") else "P1"
            if level in ("week", "month", "year"):
                due = str(item.get("due_date") or item.get("scheduled_date") or default_due).strip()
                item["due_date"] = due
                item["scheduled_date"] = due
                item["start_time"] = ""
                item["end_time"] = ""
                item["is_locked"] = False
            else:
                sched = str(item.get("scheduled_date") or item.get("due_date") or period_key).strip()
                item["scheduled_date"] = sched
            cleaned.append(item)
        return cleaned

    def _gather_planning_context(self, level: str, period_key: str) -> Dict[str, Any]:
        tz_name = self.db.get_setting("timezone", "Asia/Shanghai")
        now = get_local_now(tz_name)
        parent_level_map = {"day": "week", "week": "month", "month": "year", "year": None}
        parent_level = parent_level_map.get(level)

        # Derive matching year / month / week period keys & target date range
        related_periods: Dict[str, str] = {}
        target_start, target_end = "", ""
        try:
            target_start, target_end = period_date_range(level, period_key)
            ref_d = date.fromisoformat(target_start)
            iso_y, iso_w, _ = ref_d.isocalendar()
            related_periods = {
                "year": str(ref_d.year),
                "month": f"{ref_d.year}-{ref_d.month:02d}",
                "week": f"{iso_y}-W{iso_w:02d}",
            }
        except Exception:
            related_periods = {"year": str(now.year), "month": now.strftime("%Y-%m")}

        parent_period_key = related_periods.get(parent_level) if parent_level else None

        with self.db.session() as conn:
            active_goals = [
                dict(r)
                for r in conn.execute(
                    "SELECT id, title, description, level, period_key, progress, status FROM goals WHERE status = 'active' AND deleted_at = '' ORDER BY level, period_key DESC LIMIT 30"
                ).fetchall()
            ]
            if active_goals:
                gids = [g["id"] for g in active_goals]
                placeholders = ",".join("?" for _ in gids)
                kr_rows = conn.execute(
                    f"SELECT goal_id, title, metric_name, criteria, weight, progress, target_value, current_value, unit FROM key_results WHERE goal_id IN ({placeholders}) ORDER BY sort_order ASC",
                    gids,
                ).fetchall()
                kr_map: Dict[str, List[Dict[str, Any]]] = {}
                for kr in kr_rows:
                    kr_map.setdefault(kr["goal_id"], []).append(dict(kr))
                for g in active_goals:
                    g["key_results"] = kr_map.get(g["id"], [])

            recent_reviews = [
                dict(r)
                for r in conn.execute(
                    "SELECT title, level, period_key, completion_rate, p0_rate, markdown_content FROM reviews WHERE deleted_at = '' ORDER BY created_at DESC LIMIT 3"
                ).fetchall()
            ]
            open_tasks = [
                dict(r)
                for r in conn.execute(
                    "SELECT id, title, priority, scheduled_date, start_time, end_time, duration_minutes, status, is_locked, defer_reason, progress_note FROM tasks WHERE deleted_at = '' AND status IN ('todo', 'in_progress', 'interrupted', 'deferred') ORDER BY scheduled_date DESC, priority ASC LIMIT 40"
                ).fetchall()
            ]

            # 1. Fetch higher-dimension parent plan (e.g. week plan for day, month plan for week, year plan for month)
            parent_plan: Optional[Dict[str, Any]] = None
            if parent_level and parent_period_key:
                p_draft = conn.execute(
                    """
                    SELECT id, title, level, period_key, status, current_version
                    FROM plan_drafts
                    WHERE level = ? AND period_key = ? AND current_version > 0
                    ORDER BY CASE WHEN status = 'approved' THEN 0 ELSE 1 END, updated_at DESC
                    LIMIT 1
                    """,
                    (parent_level, parent_period_key),
                ).fetchone()
                if p_draft:
                    p_ver = conn.execute(
                        "SELECT version, summary, markdown_content, structured_json FROM draft_versions WHERE draft_id = ? ORDER BY version DESC LIMIT 1",
                        (p_draft["id"],),
                    ).fetchone()
                    if p_ver:
                        try:
                            p_struct = json.loads(p_ver["structured_json"] or "{}")
                        except json.JSONDecodeError:
                            p_struct = {}
                        parent_plan = {
                            "title": p_draft["title"],
                            "level": p_draft["level"],
                            "period_key": p_draft["period_key"],
                            "status": p_draft["status"],
                            "version": p_ver["version"],
                            "summary": p_ver["summary"],
                            "markdown_excerpt": (p_ver["markdown_content"] or "")[:1800],
                            "tasks": (p_struct.get("tasks") or [])[:25],
                            "goals": (p_struct.get("goals") or [])[:10],
                        }

            # 2. Fetch actual execution progress across elapsed dates inside the parent period
            elapsed_progress: Dict[str, Any] = {}
            if parent_level and parent_period_key and target_start:
                try:
                    p_start, _ = period_date_range(parent_level, parent_period_key)
                    elapsed_end_d = date.fromisoformat(target_start) - timedelta(days=1)
                    elapsed_end = elapsed_end_d.isoformat()
                    if elapsed_end >= p_start:
                        elapsed_rows = [
                            dict(r)
                            for r in conn.execute(
                                """
                                SELECT id, title, priority, scheduled_date, status, defer_reason, progress_note
                                FROM tasks
                                WHERE scheduled_date >= ? AND scheduled_date <= ?
                                ORDER BY scheduled_date ASC, priority ASC
                                """,
                                (p_start, elapsed_end),
                            ).fetchall()
                        ]
                        done_list = [t for t in elapsed_rows if t["status"] in ("done", "deferred_done")]
                        unfinished_list = [t for t in elapsed_rows if t["status"] in ("todo", "in_progress", "interrupted", "deferred")]
                        p0_all = [t for t in elapsed_rows if t["priority"] == "P0" and t["status"] != "cancelled"]
                        p0_done = [t for t in p0_all if t["status"] in ("done", "deferred_done")]
                        total_cnt = len(elapsed_rows)
                        elapsed_progress = {
                            "parent_period": parent_period_key,
                            "elapsed_range": {"start": p_start, "end": elapsed_end},
                            "total_tasks": total_cnt,
                            "completed_count": len(done_list),
                            "unfinished_count": len(unfinished_list),
                            "completion_rate": round((len(done_list) / total_cnt) * 100, 1) if total_cnt else 0.0,
                            "p0_completed": len(p0_done),
                            "p0_total": len(p0_all),
                            "completed_tasks": [
                                {
                                    "title": t["title"],
                                    "priority": t["priority"],
                                    "date": t["scheduled_date"],
                                    "status": t["status"],
                                    "progress_note": t.get("progress_note", ""),
                                }
                                for t in done_list[:20]
                            ],
                            "unfinished_or_deferred_tasks": [
                                {
                                    "title": t["title"],
                                    "priority": t["priority"],
                                    "date": t["scheduled_date"],
                                    "status": t["status"],
                                    "defer_reason": t["defer_reason"],
                                    "progress_note": t.get("progress_note", ""),
                                }
                                for t in unfinished_list[:20]
                            ],
                        }
                except Exception:
                    elapsed_progress = {}

            # 3. For week/month plans, also include sibling earlier plans in the same parent period
            prior_sibling_plans: List[Dict[str, Any]] = []
            if level in ("week", "month") and parent_period_key:
                sib_rows = conn.execute(
                    """
                    SELECT id, title, period_key, status, current_version
                    FROM plan_drafts
                    WHERE level = ? AND period_key < ? AND current_version > 0
                    ORDER BY period_key DESC
                    LIMIT 3
                    """,
                    (level, period_key),
                ).fetchall()
                for sr in sib_rows:
                    sv = conn.execute(
                        "SELECT summary FROM draft_versions WHERE draft_id = ? ORDER BY version DESC LIMIT 1",
                        (sr["id"],),
                    ).fetchone()
                    prior_sibling_plans.append(
                        {
                            "title": sr["title"],
                            "period_key": sr["period_key"],
                            "status": sr["status"],
                            "summary": sv["summary"] if sv else "",
                        }
                    )

            # 4. Existing tasks & DDLs already scheduled on the target date/range (to prevent duplicate same-day DDL schedules)
            existing_target_tasks: List[Dict[str, Any]] = []
            if target_start and target_end:
                existing_target_tasks = [
                    dict(r)
                    for r in conn.execute(
                        """
                        SELECT id, title, description, priority, plan_level, scheduled_date, start_time, end_time,
                               duration_minutes, status, progress_note, goal_id
                        FROM tasks
                        WHERE scheduled_date >= ? AND scheduled_date <= ? AND status != 'cancelled'
                        ORDER BY scheduled_date ASC, CASE WHEN plan_level IN ('year','month') THEN 0 ELSE 1 END, priority ASC
                        """,
                        (target_start, target_end),
                    ).fetchall()
                ]
            same_day_ddl_tasks = [
                t for t in existing_target_tasks if t.get("plan_level") in ("month", "year")
            ]

        matched_okrs = [
            g
            for g in active_goals
            if g.get("period_key") in related_periods.values() or g.get("period_key") == period_key
        ]

        seven_days_ago = (now.date() - timedelta(days=7)).isoformat()
        today_iso = now.date().isoformat()
        recent_7d_reschedule_dataset = self.get_reschedule_analytics(
            start_date=seven_days_ago,
            end_date=today_iso,
            limit=15,
        )

        return {
            "now": now.strftime("%Y-%m-%d %H:%M (%A)"),
            "timezone": tz_name,
            "work_start": self.db.get_setting("work_start", "09:00"),
            "work_end": self.db.get_setting("work_end", "22:00"),
            "lunch_start": self.db.get_setting("lunch_start", "12:00"),
            "lunch_end": self.db.get_setting("lunch_end", "13:30"),
            "target_level": level,
            "target_period": period_key,
            "target_date_range": {"start": target_start, "end": target_end},
            "related_periods": related_periods,
            "parent_level": parent_level,
            "parent_period_key": parent_period_key,
            "parent_plan": parent_plan,
            "elapsed_progress": elapsed_progress,
            "prior_sibling_plans": prior_sibling_plans,
            "existing_target_tasks": existing_target_tasks,
            "same_day_ddl_tasks": same_day_ddl_tasks,
            "recent_7d_reschedule_dataset": recent_7d_reschedule_dataset,
            "matched_okrs": matched_okrs,
            "active_goals": active_goals,
            "open_or_deferred_tasks": open_tasks,
            "recent_reviews": [
                {
                    "title": r["title"],
                    "period_key": r["period_key"],
                    "completion_rate": r["completion_rate"],
                    "summary_excerpt": r["markdown_content"][:600],
                }
                for r in recent_reviews
            ],
        }

    MAX_ANNUAL_TAGS = 12

    def _year_key_from_period(self, period_key: str) -> str:
        pk = str(period_key or "").strip()
        m = re.match(r"^(\d{4})", pk)
        if m:
            return m.group(1)
        tz_name = self.db.get_setting("timezone", "Asia/Shanghai")
        return str(get_local_now(tz_name).year)

    @staticmethod
    def _clean_tag_name(raw: Any) -> str:
        s = str(raw or "").strip()
        s = re.sub(r"^[#＃\s]+", "", s)
        s = re.sub(r"[\r\n\t]+", " ", s).strip()
        return s[:16]

    def _list_year_tag_names_conn(self, conn, year_key: str) -> List[str]:
        rows = conn.execute(
            "SELECT name FROM goal_tags WHERE year_key = ? AND deleted_at = '' ORDER BY created_at ASC, name ASC",
            (year_key,),
        ).fetchall()
        return [r["name"] for r in rows]

    def list_year_tag_names(self, year_key: str) -> List[str]:
        with self.db.session() as conn:
            return self._list_year_tag_names_conn(conn, year_key)

    def register_annual_tags(self, conn, year_key: str, candidates: List[Any]) -> List[str]:
        """Insert cleaned unique tag names into goal_tags for year_key, strictly capped at MAX_ANNUAL_TAGS (12)."""
        existing = self._list_year_tag_names_conn(conn, year_key)
        existing_set = set(existing)
        now = utc_now_iso()
        for raw in candidates:
            name = self._clean_tag_name(raw)
            if not name or name in existing_set:
                continue
            if len(existing_set) >= self.MAX_ANNUAL_TAGS:
                break
            prev_del = conn.execute(
                "SELECT id FROM goal_tags WHERE year_key = ? AND name = ? AND deleted_at != ''",
                (year_key, name),
            ).fetchone()
            if prev_del:
                conn.execute("UPDATE goal_tags SET deleted_at = '', updated_at = ? WHERE id = ?", (now, prev_del["id"]))
            else:
                conn.execute(
                    "INSERT OR IGNORE INTO goal_tags (id, year_key, name, deleted_at, created_at, updated_at) VALUES (?, ?, ?, '', ?, ?)",
                    (new_id("tag"), year_key, name, now, now),
                )
            existing_set.add(name)
            existing.append(name)
        return existing

    @staticmethod
    def _match_existing_tag(raw_tag: str, pool: List[str]) -> str:
        if not pool:
            return ""
        cand = str(raw_tag or "").strip()
        if not cand:
            return ""
        if cand in pool:
            return cand
        for t in pool:
            if cand in t or t in cand:
                return t
        # Overlap by character similarity
        cand_chars = set(cand)
        best = ""
        best_score = 0
        for t in pool:
            score = len(cand_chars & set(t))
            if score > best_score:
                best_score = score
                best = t
        return best if best_score >= 1 else ""

    def _enforce_tag_pool(self, raw_tag: Any, pool: List[str], *, allow_empty: bool = True) -> str:
        cleaned = self._clean_tag_name(raw_tag)
        if not cleaned:
            return ""
        if not pool:
            return cleaned if not allow_empty else ""
        if cleaned in pool:
            return cleaned
        return self._match_existing_tag(cleaned, pool)

    async def auto_tag_annual_goal(self, goal_id: str, provider_id: Optional[str] = None) -> Dict[str, Any]:
        """Generate concise abstract domain tags via AI for an annual goal's KRs (adding to that year's pool up to 12)."""
        with self.db.session() as conn:
            g = conn.execute("SELECT * FROM goals WHERE id = ?", (goal_id,)).fetchone()
            if not g or g["level"] != "year":
                return {"updated": 0}
            goal_dict = dict(g)
            krs = [
                dict(r)
                for r in conn.execute(
                    "SELECT id, title, metric_name, criteria, tag FROM key_results WHERE goal_id = ? ORDER BY sort_order ASC",
                    (goal_id,),
                ).fetchall()
            ]
            yk = self._year_key_from_period(goal_dict.get("period_key", ""))
            existing_tags = self._list_year_tag_names_conn(conn, yk)

        remaining_slots = max(0, self.MAX_ANNUAL_TAGS - len(existing_tags))
        system_prompt = f"""{self._get_persona()}

请你为用户的【{yk} 年度 OKR 及其各条 KR】提炼高度抽象、简洁直观的**领域标签（tag，2-6个汉字）**。
示例：
- 「完成色彩作业 / 每周临摹速写」 → 「画画」
- 「跳舞、健身、每天饮水、控制体脂」 → 「身体健康」
- 「独立主导核心项目上线 / 考取专业认证」 → 「职业发展」

严格规则：
1. 当前 {yk} 年已有标签池：{existing_tags or '（暂无）'}，年度标签上限为 {self.MAX_ANNUAL_TAGS} 个（最多还可新增 {remaining_slots} 个）。
2. 优先复用语义一致的已有标签；若已有标签池已满，则必须全部从已有标签池中选择。
3. 标签必须是高度抽象的大类关键词（2-6字），严禁太具体，严禁包含 emoji。

请严格输出合法 JSON：
{{
  "objective_tag": "目标标签",
  "kr_tags": [
    {{"kr_id": "原样返回kr_id", "tag": "高度抽象领域标签"}}
  ]
}}"""

        payload = {
            "year_key": yk,
            "existing_tags": existing_tags,
            "remaining_new_tag_slots": remaining_slots,
            "goal": {"title": goal_dict["title"], "description": goal_dict["description"]},
            "key_results": [{"kr_id": k["id"], "title": k["title"], "metric_name": k["metric_name"], "criteria": k["criteria"]} for k in krs],
        }
        try:
            llm_res = await self.llm.chat(
                messages=[
                    {"role": "system", "content": system_prompt},
                    {"role": "user", "content": json.dumps(payload, ensure_ascii=False, indent=2)},
                ],
                role="planning",
                temperature=0.2,
                expect_json=True,
                provider_id=provider_id,
                timeout=45.0,
                max_retries=1,
                allow_fallback=self._allow_model_fallback(),
            )
            parsed = extract_json_payload(llm_res.content)
        except Exception:
            return {"updated": 0}

        kr_tag_map = {}
        for item in (parsed.get("kr_tags") or []):
            kid = str(item.get("kr_id") or "").strip()
            tname = self._clean_tag_name(item.get("tag"))
            if kid and tname:
                kr_tag_map[kid] = tname
        obj_tag_raw = self._clean_tag_name(parsed.get("objective_tag") or (next(iter(kr_tag_map.values()), "")))

        now_iso = utc_now_iso()
        updated = 0
        with self.db.session() as conn:
            self.register_annual_tags(conn, yk, [obj_tag_raw] + list(kr_tag_map.values()))
            pool = self._list_year_tag_names_conn(conn, yk)
            obj_tag = self._enforce_tag_pool(obj_tag_raw, pool, allow_empty=True)
            if obj_tag and not goal_dict.get("tag"):
                conn.execute("UPDATE goals SET tag = ?, updated_at = ? WHERE id = ?", (obj_tag, now_iso, goal_id))
            for k in krs:
                if k.get("tag"):
                    continue
                chosen = self._enforce_tag_pool(kr_tag_map.get(k["id"], "") or obj_tag, pool, allow_empty=True)
                if chosen:
                    conn.execute("UPDATE key_results SET tag = ?, updated_at = ? WHERE id = ?", (chosen, now_iso, k["id"]))
                    updated += 1
        return {"updated": updated, "year_key": yk}

    async def backfill_goal_tags(
        self,
        year_key: str,
        *,
        force: bool = False,
        provider_id: Optional[str] = None,
    ) -> Dict[str, Any]:
        """AI backfill concise abstract tags for existing legacy goals & KRs in year_key (max 12 tags per year)."""
        yk = self._year_key_from_period(year_key)
        with self.db.session() as conn:
            goals = [
                dict(r)
                for r in conn.execute(
                    "SELECT id, title, description, level, period_key, tag FROM goals WHERE period_key LIKE ? AND deleted_at = '' AND status != 'archived' ORDER BY CASE level WHEN 'year' THEN 0 WHEN 'month' THEN 1 ELSE 2 END, period_key DESC",
                    (f"{yk}%",),
                ).fetchall()
            ]
            goal_ids = [g["id"] for g in goals]
            krs_by_goal: Dict[str, List[Dict[str, Any]]] = {gid: [] for gid in goal_ids}
            if goal_ids:
                placeholders = ",".join("?" for _ in goal_ids)
                for kr in conn.execute(
                    f"SELECT id, goal_id, title, metric_name, criteria, tag FROM key_results WHERE goal_id IN ({placeholders}) ORDER BY sort_order ASC",
                    goal_ids,
                ).fetchall():
                    krs_by_goal.setdefault(kr["goal_id"], []).append(dict(kr))
            existing_tags = self._list_year_tag_names_conn(conn, yk)

        target_goals = []
        for g in goals:
            g_krs = krs_by_goal.get(g["id"], [])
            need_krs = [k for k in g_krs if force or not (k.get("tag") or "").strip()]
            need_goal = force or not (g.get("tag") or "").strip()
            if need_goal or need_krs:
                target_goals.append(
                    {
                        "goal_id": g["id"],
                        "level": g["level"],
                        "period_key": g["period_key"],
                        "title": g["title"],
                        "description": (g.get("description") or "")[:120],
                        "current_tag": g.get("tag") or "",
                        "key_results": [
                            {"kr_id": k["id"], "title": k["title"], "metric_name": k["metric_name"], "current_tag": k.get("tag") or ""}
                            for k in g_krs
                        ],
                    }
                )

        if not target_goals:
            return {
                "year_key": yk,
                "tags": existing_tags,
                "updated_goals": 0,
                "updated_krs": 0,
                "model_used": "",
            }

        remaining_slots = max(0, self.MAX_ANNUAL_TAGS - len(existing_tags))
        system_prompt = f"""{self._get_persona()}

请你为用户的【{yk} 年历史 OKR 目标与 KR】统一梳理并补充高度抽象的**领域标签（tag，2-6个汉字）**，以便生成简洁直观的目标关键词云图。

示例：
- 「完成色彩作业 / 素描临摹」 → 「画画」
- 「跳舞、健身、每天饮水、控制体脂」 → 「身体健康」
- 「阅读技术书籍 / 考取专业证书」 → 「学习成长」
- 「主导核心项目上线 / 推进系统架构」 → 「职业发展」

严格规则：
1. 本年度（{yk}）标签总数绝对不能超过 **{self.MAX_ANNUAL_TAGS} 个**。
2. 已有标签池：{existing_tags or '（暂无）'}（最多还可新增 {remaining_slots} 个新标签）。
3. 先合并语义相近的目标为少量高度抽象的大类标签（通常 4–10 个即可，不超过 12 个），再将所有年度、月度、周度目标和每条 KR 精准映射到这些标签上。
4. 严禁使用 emoji，标签长度严格控制在 2–6 个汉字。

请严格输出合法 JSON：
{{
  "tags": ["画画", "身体健康", "职业发展"],
  "goal_mappings": [
    {{
      "goal_id": "原样返回goal_id",
      "tag": "所属标签",
      "kr_tags": [
        {{"kr_id": "原样返回kr_id", "tag": "所属标签"}}
      ]
    }}
  ]
}}"""

        llm_res = await self.llm.chat(
            messages=[
                {"role": "system", "content": system_prompt},
                {
                    "role": "user",
                    "content": json.dumps(
                        {
                            "year_key": yk,
                            "existing_tags": existing_tags,
                            "max_total_tags": self.MAX_ANNUAL_TAGS,
                            "goals": target_goals[:50],
                        },
                        ensure_ascii=False,
                        indent=2,
                    ),
                },
            ],
            role="planning",
            temperature=0.2,
            expect_json=True,
            provider_id=provider_id,
            timeout=90.0,
            max_retries=2,
            allow_fallback=self._allow_model_fallback(),
        )
        parsed = extract_json_payload(llm_res.content)
        proposed_tags = [self._clean_tag_name(t) for t in (parsed.get("tags") or []) if self._clean_tag_name(t)]
        mappings = parsed.get("goal_mappings") or []
        for gm in mappings:
            if gm.get("tag"):
                proposed_tags.append(self._clean_tag_name(gm.get("tag")))
            for kt in (gm.get("kr_tags") or []):
                if kt.get("tag"):
                    proposed_tags.append(self._clean_tag_name(kt.get("tag")))

        now_iso = utc_now_iso()
        updated_goals = 0
        updated_krs = 0
        with self.db.session() as conn:
            pool = self.register_annual_tags(conn, yk, proposed_tags)
            for gm in mappings:
                gid = str(gm.get("goal_id") or "").strip()
                if not gid:
                    continue
                g_tag = self._enforce_tag_pool(gm.get("tag"), pool, allow_empty=True)
                if g_tag:
                    if force:
                        cur = conn.execute("UPDATE goals SET tag = ?, updated_at = ? WHERE id = ?", (g_tag, now_iso, gid))
                    else:
                        cur = conn.execute("UPDATE goals SET tag = ?, updated_at = ? WHERE id = ? AND tag = ''", (g_tag, now_iso, gid))
                    updated_goals += cur.rowcount
                for kt in (gm.get("kr_tags") or []):
                    kid = str(kt.get("kr_id") or "").strip()
                    k_tag = self._enforce_tag_pool(kt.get("tag") or g_tag, pool, allow_empty=True)
                    if kid and k_tag:
                        if force:
                            cur = conn.execute("UPDATE key_results SET tag = ?, updated_at = ? WHERE id = ?", (k_tag, now_iso, kid))
                        else:
                            cur = conn.execute("UPDATE key_results SET tag = ?, updated_at = ? WHERE id = ? AND tag = ''", (k_tag, now_iso, kid))
                        updated_krs += cur.rowcount
            final_tags = self._list_year_tag_names_conn(conn, yk)

        return {
            "year_key": yk,
            "tags": final_tags,
            "updated_goals": updated_goals,
            "updated_krs": updated_krs,
            "model_used": llm_res.model_used,
        }

    async def extract_okr_krs(
        self,
        raw_text: str,
        objective_title: str = "",
        level: str = "month",
        period_key: str = "",
        provider_id: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Extract structured OKR Key Results (metrics, criteria, target/unit, weights summing to 100%, and abstract category tags) from prose."""
        level_cn = {"year": "年度", "month": "月度", "week": "周度"}.get(level, "周期")
        yk = self._year_key_from_period(period_key)
        existing_tags = self.list_year_tag_names(yk)
        remaining_slots = max(0, self.MAX_ANNUAL_TAGS - len(existing_tags))

        if level == "year":
            tag_rule = (
                f"4. 为每条 KR 和 Objective 提炼一个高度抽象的**领域标签（tag，2-6个汉字，不要太具体）**，例如：「完成色彩作业」→「画画」，「跳舞、健身、每天饮水」→「身体健康」，「主导核心版本上线」→「职业发展」。"
                f"当前 {yk} 年已有标签池：{existing_tags or '（暂无）'}，本年度标签上限为 {self.MAX_ANNUAL_TAGS} 个（还可新增 {remaining_slots} 个）。优先复用语义相同的已有标签；若需要新类别且未超上限则新增，严禁超过上限。"
            )
        else:
            if existing_tags:
                tag_rule = (
                    f"4. 为每条 KR 和 Objective 从 {yk} 年**现有标签池**中选择最贴切的标签自动回填：`{existing_tags}`。"
                    f"严禁自造池外新标签；请务必从上述列表中精准匹配。"
                )
            else:
                tag_rule = (
                    "4. 当前年度尚未建立标签池，请为每条 KR 提炼一个简洁的 2-6 字高度抽象标签（如「画画」「身体健康」「职业发展」），若无法归类可留空。"
                )

        system_prompt = f"""{self._get_persona()}

你是一位精通 OKR 方法论（Objectives & Key Results）的个人效率专家。
用户会输入一段关于【{level_cn}目标】的自然语言想法（周期：{period_key or '当前周期'}）。
请你从中提炼出一个清晰的 Objective 标题（若用户已提供则可保留或适度凝练），以及 **2 到 5 条可量化、可验收的关键结果（Key Results）**，并为每条 KR 分配合理的**整数权重（所有权重之和必须等于 100）**以及**高度凝练的目标标签（tag）**。

请严格输出一个合法 JSON 对象：
{{
  "objective_title": "清晰有力的 Objective 标题",
  "objective_tag": "高度抽象的领域标签（2-6字）",
  "rationale": "用 1-2 句话解释你为什么这样拆解 KR 以及核心权重分配的依据",
  "key_results": [
    {{
      "title": "KR 简短标题（例如：核心产品顺利上线并稳定运行）",
      "tag": "抽象领域标签（如：画画 / 身体健康 / 职业发展）",
      "metric_name": "量化指标名（例如：连续稳定运行天数 / 体重 / 深度产出篇数）",
      "criteria": "清晰可验收的衡量标准（包含基线、目标与验收方式）",
      "target_value": 100,
      "current_value": 0,
      "unit": "%",
      "weight": 40
    }}
  ]
}}

要求：
1. 每条 KR 必须是**结果导向**而非待办清单，包含具体数字或明确可判定的验收标准。
2. 权重分配应体现优先级差异（最重要、最核心的 KR 权重更高），所有 KR 权重之和必须等于 100。
3. target_value 必须是正数（如无显式数字则用 100 搭配单位 "%"）。
{tag_rule}"""

        user_prompt = (
            f"用户已填写的 Objective 标题：{objective_title or '（尚未填写，请帮我提炼）'}\n"
            f"目标层级与周期：{level_cn} / {period_key or '未指定'}\n"
            f"{yk} 年现有标签池：{existing_tags}\n\n"
            f"用户输入的原始描述：\n{raw_text.strip()}"
        )

        llm_res = await self.llm.chat(
            messages=[
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": user_prompt},
            ],
            role="planning",
            temperature=0.3,
            expect_json=True,
            provider_id=provider_id,
            timeout=60.0,
            max_retries=2,
            allow_fallback=self._allow_model_fallback(),
        )

        parsed = extract_json_payload(llm_res.content)
        raw_krs = parsed.get("key_results") or []
        cleaned_krs: List[Dict[str, Any]] = []
        pool_set = set(existing_tags)
        for idx, kr in enumerate(raw_krs):
            title = str(kr.get("title") or "").strip()
            if not title:
                continue
            try:
                target_val = float(kr.get("target_value", 100) or 100)
                if target_val <= 0:
                    target_val = 100.0
            except (TypeError, ValueError):
                target_val = 100.0
            try:
                curr_val = float(kr.get("current_value", 0) or 0)
            except (TypeError, ValueError):
                curr_val = 0.0
            raw_tag = self._clean_tag_name(kr.get("tag") or parsed.get("objective_tag") or "")
            if level != "year" and existing_tags:
                final_tag = raw_tag if raw_tag in pool_set else self._match_existing_tag(raw_tag, existing_tags)
            else:
                final_tag = raw_tag
            cleaned_krs.append(
                {
                    "title": title,
                    "tag": final_tag,
                    "metric_name": str(kr.get("metric_name") or "").strip(),
                    "criteria": str(kr.get("criteria") or "").strip(),
                    "target_value": target_val,
                    "current_value": max(0.0, curr_val),
                    "unit": str(kr.get("unit") or "%").strip()[:16] or "%",
                    "weight": kr.get("weight", 0),
                    "progress": 0,
                    "sort_order": idx,
                }
            )

        if not cleaned_krs:
            raise ValueError("AI 未能从输入文本中提炼出有效的 Key Results，请补充更多具体细节后再试。")

        normalized_krs = normalize_kr_weights(cleaned_krs)
        obj_tag_raw = self._clean_tag_name(parsed.get("objective_tag") or (normalized_krs[0].get("tag") if normalized_krs else ""))
        if level != "year" and existing_tags:
            obj_tag = obj_tag_raw if obj_tag_raw in pool_set else self._match_existing_tag(obj_tag_raw, existing_tags)
        else:
            obj_tag = obj_tag_raw

        return {
            "objective_title": (parsed.get("objective_title") or objective_title or "").strip(),
            "objective_tag": obj_tag,
            "rationale": (parsed.get("rationale") or "").strip(),
            "key_results": normalized_krs,
            "weight_total": sum(k["weight"] for k in normalized_krs),
            "model_used": llm_res.model_used,
        }

    def _set_goal_extraction_state(
        self,
        goal_id: str,
        *,
        status: str,
        progress: int,
        step: str,
        error: str = "",
        model: Optional[str] = None,
        rationale: Optional[str] = None,
    ) -> None:
        now_iso = utc_now_iso()
        fields = {
            "extraction_status": status,
            "extraction_progress": max(0, min(100, progress)),
            "extraction_step": step,
            "extraction_error": error,
            "updated_at": now_iso,
        }
        if model is not None:
            fields["extraction_model"] = model
        if rationale is not None:
            fields["ai_rationale"] = rationale
        set_sql = ", ".join(f"{k} = ?" for k in fields.keys())
        with self.db.session() as conn:
            conn.execute(f"UPDATE goals SET {set_sql} WHERE id = ?", list(fields.values()) + [goal_id])

    async def run_okr_extraction_job(
        self,
        goal_id: str,
        raw_text: str,
        objective_title: str = "",
        level: str = "month",
        period_key: str = "",
        provider_id: Optional[str] = None,
        replace_title_if_auto: bool = False,
    ) -> None:
        """Background async worker: extract KRs -> update OKR DB & Notion -> push notification."""
        from backend.services.notifier import notifier
        from backend.services.notion_sync import notion_sync

        try:
            self._set_goal_extraction_state(
                goal_id,
                status="running",
                progress=25,
                step="正在调用 AI 模型提炼 KR 指标、衡量标准与权重…",
            )
            result = await self.extract_okr_krs(
                raw_text=raw_text,
                objective_title=objective_title,
                level=level,
                period_key=period_key,
                provider_id=provider_id,
            )

            self._set_goal_extraction_state(
                goal_id,
                status="running",
                progress=75,
                step="已获取提炼结果，正在写入 OKR 与关键结果数据…",
                model=result["model_used"],
                rationale=result["rationale"],
            )

            krs = result["key_results"]
            now_iso = utc_now_iso()
            final_title = objective_title.strip()
            if replace_title_if_auto or not final_title:
                final_title = result["objective_title"] or final_title or "未命名 OKR"

            # 1. Update OKR & KRs in database first (auto-register annual tags up to 12/year)
            yk = self._year_key_from_period(period_key)
            with self.db.session() as conn:
                existing = conn.execute("SELECT id, level FROM goals WHERE id = ?", (goal_id,)).fetchone()
                if not existing:
                    return
                g_level = existing["level"] or level
                if g_level == "year":
                    self.register_annual_tags(conn, yk, [result.get("objective_tag", "")] + [kr.get("tag", "") for kr in krs])
                pool = self._list_year_tag_names_conn(conn, yk)
                obj_tag = self._enforce_tag_pool(result.get("objective_tag", ""), pool, allow_empty=True)
                conn.execute(
                    """
                    UPDATE goals
                    SET title = ?, description = ?, tag = ?, ai_rationale = ?, extraction_model = ?, updated_at = ?
                    WHERE id = ?
                    """,
                    (final_title, raw_text.strip(), obj_tag, result["rationale"], result["model_used"], now_iso, goal_id),
                )
                conn.execute("DELETE FROM key_results WHERE goal_id = ?", (goal_id,))
                for idx, kr in enumerate(krs):
                    kr_tag = self._enforce_tag_pool(kr.get("tag", "") or obj_tag, pool, allow_empty=True)
                    conn.execute(
                        """
                        INSERT INTO key_results (id, goal_id, title, metric_name, criteria, tag, target_value, current_value, unit, weight, progress, sort_order, created_at, updated_at)
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                        """,
                        (
                            new_id("kr"),
                            goal_id,
                            kr["title"],
                            kr.get("metric_name", ""),
                            kr.get("criteria", ""),
                            kr_tag,
                            float(kr.get("target_value", 100.0)),
                            float(kr.get("current_value", 0.0)),
                            kr.get("unit", "%") or "%",
                            int(kr.get("weight", 0)),
                            int(kr.get("progress", 0)),
                            idx,
                            now_iso,
                            now_iso,
                        ),
                    )
                rolled = compute_objective_progress(krs)
                if rolled is not None:
                    conn.execute("UPDATE goals SET progress = ? WHERE id = ?", (rolled, goal_id))

            # 2. Best-effort Notion sync if enabled
            self._set_goal_extraction_state(
                goal_id,
                status="running",
                progress=90,
                step="OKR 数据已更新，正在同步留痕（如已开启 Notion）…",
                model=result["model_used"],
                rationale=result["rationale"],
            )
            cfg = notion_sync.get_config(include_token=False)
            if cfg.get("enabled") and cfg.get("auto_sync"):
                try:
                    await notion_sync.sync_goal(goal_id)
                except Exception:
                    pass

            # 3. Mark completed BEFORE notifying user
            self._set_goal_extraction_state(
                goal_id,
                status="done",
                progress=100,
                step=f"提炼完成（共 {len(krs)} 条 KR，权重合计 100%），可审核调整后发布",
                model=result["model_used"],
                rationale=result["rationale"],
            )

            # 4. Push notification to user
            await notifier.notify(
                title=f"Clotho：OKR 提炼完成 — {final_title}",
                body=f"已为你提炼出 {len(krs)} 条关键结果并分配权重（{result['model_used']}），可打开「年/月/周目标」审阅并二次调整。",
                url="/#goals",
            )
        except Exception as exc:
            err_msg = str(exc)
            self._set_goal_extraction_state(
                goal_id,
                status="failed",
                progress=0,
                step="AI 提炼失败，请查看报错详情或切换模型后重试",
                error=err_msg,
            )
            try:
                await notifier.notify(
                    title="Clotho：OKR 后台提炼失败",
                    body=f"目标《{objective_title or '草稿 OKR'}》提炼失败：{err_msg[:140]}",
                    url="/#goals",
                )
            except Exception:
                pass

    async def run_weekly_okr_decomposition_job(
        self,
        week_goal_id: str,
        month_goal_id: str,
        week_period_key: str,
        user_focus: str = "",
        provider_id: Optional[str] = None,
    ) -> None:
        """Decompose a Monthly OKR into a concrete, weighted Weekly OKR draft asynchronously."""
        from backend.services.notifier import notifier
        from backend.services.notion_sync import notion_sync

        try:
            self._set_goal_extraction_state(
                week_goal_id,
                status="running",
                progress=20,
                step="正在读取月度 OKR 与各 KR 进度缺口…",
            )
            with self.db.session() as conn:
                mg = conn.execute("SELECT * FROM goals WHERE id = ?", (month_goal_id,)).fetchone()
                if not mg:
                    raise ValueError("未找到对应的月度 OKR。")
                month_goal = dict(mg)
                month_krs = [
                    dict(r)
                    for r in conn.execute(
                        "SELECT title, tag, metric_name, criteria, target_value, current_value, unit, weight, progress FROM key_results WHERE goal_id = ? ORDER BY sort_order ASC",
                        (month_goal_id,),
                    ).fetchall()
                ]
                sibling_weeks = [
                    dict(r)
                    for r in conn.execute(
                        "SELECT title, period_key, progress FROM goals WHERE parent_id = ? AND id != ? ORDER BY period_key ASC",
                        (month_goal_id, week_goal_id),
                    ).fetchall()
                ]
                yk = self._year_key_from_period(week_period_key or month_goal.get("period_key", ""))
                existing_tags = self._list_year_tag_names_conn(conn, yk)

            self._set_goal_extraction_state(
                week_goal_id,
                status="running",
                progress=45,
                step=f"正在调用 AI 将月度 OKR 拆解为 {week_period_key} 周度 OKR 与权重…",
            )

            tag_instruction = (
                f"4. 必须从 {yk} 年现有标签池 {existing_tags} 中为每条周度 KR 精准选择最匹配的 `tag` 回填（严禁自造池外新标签）。"
                if existing_tags
                else "4. 若父级月度 KR 已有 tag 则沿用其 tag，否则可留空。"
            )
            system_prompt = f"""{self._get_persona()}

你正在将用户的【月度 OKR】拆解为【{week_period_key} 周度 OKR】。
要求：
1. 必须紧扣月度 OKR 中高权重或进度滞后的 KR，提出本周一周内可落地、可验收的周度 Objective 和 2–4 条周度 KR。
2. 所有周度 KR 的整数权重之和必须等于 100。
3. 语言客观精炼，不要空话。
{tag_instruction}

请严格输出合法 JSON：
{{
  "objective_title": "清晰的周度 Objective 标题",
  "objective_tag": "从现有标签池选择的标签",
  "rationale": "1-2 句话说明本周聚焦哪些月度 KR 缺口及权重分配依据",
  "key_results": [
    {{
      "title": "周度 KR 标题",
      "tag": "从现有标签池选择的标签",
      "metric_name": "量化指标名",
      "criteria": "本周可验收的明确衡量标准",
      "target_value": 100,
      "current_value": 0,
      "unit": "%",
      "weight": 50
    }}
  ]
}}"""

            user_prompt = json.dumps(
                {
                    "target_week": week_period_key,
                    "available_tags": existing_tags,
                    "month_okr": {
                        "title": month_goal["title"],
                        "tag": month_goal.get("tag", ""),
                        "period_key": month_goal["period_key"],
                        "progress": month_goal["progress"],
                        "description": month_goal["description"],
                        "key_results": month_krs,
                    },
                    "other_weeks_under_this_month": sibling_weeks,
                    "user_focus": user_focus or "无额外指定，请优先补齐高权重与滞后月度 KR。",
                },
                ensure_ascii=False,
                indent=2,
            )

            llm_res = await self.llm.chat(
                messages=[
                    {"role": "system", "content": system_prompt},
                    {"role": "user", "content": user_prompt},
                ],
                role="planning",
                temperature=0.25,
                expect_json=True,
                provider_id=provider_id,
                timeout=60.0,
                max_retries=2,
                allow_fallback=self._allow_model_fallback(),
            )

            parsed = extract_json_payload(llm_res.content)
            raw_krs = parsed.get("key_results") or []
            cleaned_krs: List[Dict[str, Any]] = []
            for idx, kr in enumerate(raw_krs):
                t = str(kr.get("title") or "").strip()
                if not t:
                    continue
                try:
                    tv = float(kr.get("target_value", 100) or 100)
                    if tv <= 0:
                        tv = 100.0
                except (TypeError, ValueError):
                    tv = 100.0
                cleaned_krs.append(
                    {
                        "title": t,
                        "tag": self._enforce_tag_pool(kr.get("tag") or parsed.get("objective_tag") or month_goal.get("tag", ""), existing_tags, allow_empty=True),
                        "metric_name": str(kr.get("metric_name") or "").strip(),
                        "criteria": str(kr.get("criteria") or "").strip(),
                        "target_value": tv,
                        "current_value": 0.0,
                        "unit": str(kr.get("unit") or "%").strip()[:16] or "%",
                        "weight": kr.get("weight", 0),
                        "progress": 0,
                        "sort_order": idx,
                    }
                )
            if not cleaned_krs:
                raise ValueError("AI 未生成有效的周度 KR，请重试。")

            norm_krs = normalize_kr_weights(cleaned_krs)
            final_title = (parsed.get("objective_title") or f"{week_period_key} 推进「{month_goal['title']}」").strip()
            final_tag = self._enforce_tag_pool(
                parsed.get("objective_tag") or (norm_krs[0].get("tag") if norm_krs else "") or month_goal.get("tag", ""),
                existing_tags,
                allow_empty=True,
            )
            rationale = (parsed.get("rationale") or "").strip()
            now_iso = utc_now_iso()

            with self.db.session() as conn:
                conn.execute(
                    """
                    UPDATE goals
                    SET title = ?, description = ?, tag = ?, ai_rationale = ?, extraction_model = ?, updated_at = ?
                    WHERE id = ?
                    """,
                    (final_title, f"拆解自月度 OKR：{month_goal['title']}", final_tag, rationale, llm_res.model_used, now_iso, week_goal_id),
                )
                conn.execute("DELETE FROM key_results WHERE goal_id = ?", (week_goal_id,))
                for idx, kr in enumerate(norm_krs):
                    conn.execute(
                        """
                        INSERT INTO key_results (id, goal_id, title, metric_name, criteria, tag, target_value, current_value, unit, weight, progress, sort_order, created_at, updated_at)
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                        """,
                        (
                            new_id("kr"),
                            week_goal_id,
                            kr["title"],
                            kr["metric_name"],
                            kr["criteria"],
                            kr.get("tag", ""),
                            kr["target_value"],
                            0.0,
                            kr["unit"],
                            kr["weight"],
                            0,
                            idx,
                            now_iso,
                            now_iso,
                        ),
                    )

            cfg = notion_sync.get_config(include_token=False)
            if cfg.get("enabled") and cfg.get("auto_sync"):
                try:
                    await notion_sync.sync_goal(week_goal_id)
                except Exception:
                    pass

            self._set_goal_extraction_state(
                week_goal_id,
                status="done",
                progress=100,
                step=f"周度 OKR 拆解完成（{len(norm_krs)} 条 KR，权重 100%），请审阅发布",
                model=llm_res.model_used,
                rationale=rationale,
            )
            await notifier.notify(
                title=f"Clotho：{week_period_key} 周度 OKR 拆解完成",
                body=f"已根据月度 OKR《{month_goal['title']}》拆解生成《{final_title}》（{len(norm_krs)} 条 KR），请审阅并发布。",
                url="/#goals",
            )
        except Exception as exc:
            err_msg = str(exc)
            self._set_goal_extraction_state(
                week_goal_id,
                status="failed",
                progress=0,
                step="周度 OKR 拆解失败，请查看报错后重试",
                error=err_msg,
            )

    async def run_annual_goal_wizard_step(
        self,
        *,
        period_key: str,
        user_input: str,
        current_draft: Optional[Dict[str, Any]] = None,
        answers: Optional[List[Dict[str, Any]]] = None,
        round_num: int = 1,
        provider_id: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Interactive AI Annual Goal Wizard: generates/refines an annual OKR + open-ended multiple-choice decision questions."""
        answers_list = answers or []
        is_refine = bool(current_draft)
        yk = self._year_key_from_period(period_key)
        existing_tags = self.list_year_tag_names(yk)
        remaining_slots = max(0, self.MAX_ANNUAL_TAGS - len(existing_tags))
        system_prompt = f"""{self._get_persona()}

你正在通过【交互式开放选择题】帮用户共创并打磨一份高度可落地的【{period_key} 年度 OKR 目标】。

工作流规则（严格遵守）：
1. 根据用户的原始诉求{ '以及上一版草案和用户的最新决策回答' if is_refine else '' }，产出一版清晰、有定量 KR 且权重和严格等于 100 的年度目标草案（`draft`）。
2. 同时为每条 KR 提炼一个高度抽象的**领域标签（tag，2-6个汉字）**，例如：「完成色彩作业」→「画画」，「跳舞/健身/饮水」→「身体健康」，「主导项目上线」→「职业发展」。当前 {yk} 年已有标签池：{existing_tags or '（暂无）'}，本年度标签上限为 {self.MAX_ANNUAL_TAGS} 个（剩余可新增 {remaining_slots} 个），优先复用语义一致的已有标签。
3. 同时识别当前年度目标中**最需要用户拍板决策的 2–3 个关键分歧点**（例如：核心投入重心、目标激进程度、量化交付标准、时间/精力边界），转化为**开放性选择题**（`questions`），每题给出 3–4 个具体、有区分度的候选选项（前端也会提供自定义输入框让用户自由补充）。
4. 严禁空洞鸡汤、严禁在标题或选项中使用任何 emoji。
5. 若当前已是第 2 轮及以上且目标边界、指标和节奏已经非常清晰，可将 `ready_to_confirm` 设为 `true`（同时仍可给出 1–2 个可选微调问题）。

请严格输出合法 JSON：
{{
  "draft": {{
    "title": "年度核心目标（Objective，简洁有力，20字以内）",
    "tag": "核心领域标签（2-6字）",
    "description": "年度目标背景与核心边界说明（2-3句话）",
    "period_key": "{period_key}",
    "rationale": "本轮目标设计与调整逻辑（1-2句话）",
    "key_results": [
      {{
        "title": "关键结果名称",
        "tag": "抽象领域标签（如：画画 / 身体健康 / 职业发展）",
        "metric_name": "核心衡量指标（如：产出篇数/上线版本数/营收/考试分数）",
        "criteria": "明确验收标准",
        "target_value": 100,
        "unit": "%",
        "weight": 40
      }}
    ]
  }},
  "questions": [
    {{
      "id": "q1",
      "question": "需要用户拍板的决策问题（具体明确）",
      "hint": "简短说明不同选择的取舍影响",
      "allow_multi": false,
      "options": ["选项A：具体方向或标准", "选项B：具体方向或标准", "选项C：具体方向或标准"]
    }}
  ],
  "ready_to_confirm": false
}}"""

        user_payload: Dict[str, Any] = {
            "period_key": period_key,
            "round_num": round_num,
            "user_input": user_input.strip(),
        }
        if current_draft:
            user_payload["previous_draft"] = current_draft
        if answers_list:
            user_payload["user_decision_answers"] = answers_list

        llm_res = await self.llm.chat(
            messages=[
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": json.dumps(user_payload, ensure_ascii=False, indent=2)},
            ],
            role="planning",
            temperature=0.35,
            expect_json=True,
            provider_id=provider_id,
            timeout=90.0,
            max_retries=2,
            allow_fallback=self._allow_model_fallback(),
        )
        parsed = extract_json_payload(llm_res.content)
        raw_draft = parsed.get("draft") if isinstance(parsed.get("draft"), dict) else {}
        raw_krs = raw_draft.get("key_results") or []
        norm_krs: List[Dict[str, Any]] = []
        for idx, kr in enumerate(raw_krs[:6]):
            k_title = str(kr.get("title") or "").strip()
            if not k_title:
                continue
            try:
                t_val = float(kr.get("target_value", 100) or 100)
            except (TypeError, ValueError):
                t_val = 100.0
            try:
                wt = max(1, int(round(float(kr.get("weight", 0) or 0))))
            except (TypeError, ValueError):
                wt = 25
            norm_krs.append(
                {
                    "title": k_title,
                    "tag": self._clean_tag_name(kr.get("tag") or raw_draft.get("tag") or ""),
                    "metric_name": str(kr.get("metric_name") or "达成度").strip(),
                    "criteria": str(kr.get("criteria") or "达到目标值").strip(),
                    "target_value": t_val,
                    "current_value": 0.0,
                    "unit": str(kr.get("unit") or "%").strip() or "%",
                    "weight": wt,
                }
            )
        if not norm_krs:
            norm_krs = [
                {
                    "title": f"完成「{user_input.strip()[:18]}」核心年度里程碑",
                    "metric_name": "核心里程碑完成率",
                    "criteria": "按季度节点完成全部关键交付物",
                    "target_value": 100.0,
                    "current_value": 0.0,
                    "unit": "%",
                    "weight": 100,
                }
            ]
        # Normalize KR weights strictly to 100
        w_sum = sum(k["weight"] for k in norm_krs)
        if w_sum != 100 and w_sum > 0:
            scaled = [max(1, int(round(k["weight"] * 100 / w_sum))) for k in norm_krs]
            diff = 100 - sum(scaled)
            scaled[0] = max(1, scaled[0] + diff)
            for k, sw in zip(norm_krs, scaled):
                k["weight"] = sw

        norm_questions: List[Dict[str, Any]] = []
        for idx, q in enumerate((parsed.get("questions") or [])[:4]):
            q_text = str(q.get("question") or "").strip()
            opts = [str(o).strip() for o in (q.get("options") or []) if str(o).strip()][:5]
            if not q_text:
                continue
            norm_questions.append(
                {
                    "id": str(q.get("id") or f"q{idx + 1}"),
                    "question": q_text,
                    "hint": str(q.get("hint") or "").strip(),
                    "allow_multi": bool(q.get("allow_multi", False)),
                    "options": opts,
                }
            )

        draft_out = {
            "title": str(raw_draft.get("title") or raw_draft.get("objective_title") or user_input.strip()[:24] or f"{period_key} 年度核心目标").strip(),
            "tag": self._clean_tag_name(raw_draft.get("tag") or (norm_krs[0].get("tag") if norm_krs else "")),
            "description": str(raw_draft.get("description") or user_input.strip()).strip(),
            "period_key": period_key,
            "rationale": str(raw_draft.get("rationale") or "").strip(),
            "key_results": norm_krs,
        }
        return {
            "draft": draft_out,
            "questions": norm_questions,
            "round_num": round_num,
            "ready_to_confirm": bool(parsed.get("ready_to_confirm", round_num >= 2)),
            "model_used": llm_res.model_used,
        }

    async def run_monthly_okr_decomposition_job(
        self,
        *,
        month_goal_id: str,
        year_goal_id: str,
        month_period_key: str,
        user_focus: str = "",
        provider_id: Optional[str] = None,
    ) -> None:
        """Async background worker: decompose an Annual OKR into a concrete Monthly OKR draft."""
        from backend.services.notifier import notifier

        try:
            self._set_goal_extraction_state(
                month_goal_id,
                status="running",
                progress=22,
                step=f"正在读取年度 OKR 及当前各月推进情况…",
            )
            with self.db.session() as conn:
                yg_row = conn.execute("SELECT * FROM goals WHERE id = ?", (year_goal_id,)).fetchone()
                if not yg_row:
                    raise ValueError("未找到对应的年度 OKR。")
                yg = dict(yg_row)
                year_krs = [
                    dict(r)
                    for r in conn.execute(
                        "SELECT * FROM key_results WHERE goal_id = ? ORDER BY sort_order ASC", (year_goal_id,)
                    ).fetchall()
                ]
                sibling_months = [
                    dict(r)
                    for r in conn.execute(
                        "SELECT id, title, period_key, progress FROM goals WHERE parent_id = ? AND level = 'month' AND id != ? ORDER BY period_key ASC",
                        (year_goal_id, month_goal_id),
                    ).fetchall()
                ]
                yk = self._year_key_from_period(month_period_key or yg.get("period_key", ""))
                existing_tags = self._list_year_tag_names_conn(conn, yk)

            self._set_goal_extraction_state(
                month_goal_id,
                status="running",
                progress=50,
                step=f"正在调用 AI 拆解 {month_period_key} 月度 OKR 与定量 KR…",
            )
            tag_rule_m = (
                f"4. 必须从 {yk} 年现有标签池 {existing_tags} 中为每条月度 KR 和 Objective 选择最匹配的 `tag` 回填（严禁自造池外新标签）。"
                if existing_tags
                else "4. 若年度 KR 已有 tag 则沿用其 tag，否则可留空。"
            )
            system_prompt = f"""{self._get_persona()}

你正在将用户的【年度 OKR】拆解为【{month_period_key} 月度 OKR 草案】。
规则：
1. 必须紧扣年度 Objective 和进度滞后/高权重的年度 KR，制定本月切实可完成的月度 Objective 与 2–4 条可量化月度 KR。
2. 所有月度 KR 权重之和必须严格等于 100。
3. 严禁使用 emoji，语言客观精炼。
{tag_rule_m}

请严格输出合法 JSON：
{{
  "objective_title": "{month_period_key} 月度聚焦目标标题（20字以内）",
  "objective_tag": "从现有标签池选择的标签",
  "description": "本月推进范围与承接年度 KR 说明",
  "rationale": "拆解逻辑与权重分配理由（1-2句话）",
  "key_results": [
    {{
      "title": "月度关键结果名称",
      "tag": "从现有标签池选择的标签",
      "metric_name": "衡量指标",
      "criteria": "明确验收标准",
      "target_value": 100,
      "unit": "%",
      "weight": 40
    }}
  ]
}}"""
            user_prompt = json.dumps(
                {
                    "month_period_key": month_period_key,
                    "available_tags": existing_tags,
                    "annual_goal": yg,
                    "annual_key_results": year_krs,
                    "other_monthly_goals": sibling_months,
                    "user_focus": user_focus or "请结合年度 KR 权重与当前缺口给出务实月度里程碑。",
                },
                ensure_ascii=False,
                indent=2,
            )
            llm_res = await self.llm.chat(
                messages=[
                    {"role": "system", "content": system_prompt},
                    {"role": "user", "content": user_prompt},
                ],
                role="planning",
                temperature=0.3,
                expect_json=True,
                provider_id=provider_id,
                timeout=90.0,
                max_retries=2,
                allow_fallback=self._allow_model_fallback(),
            )
            parsed = extract_json_payload(llm_res.content)
            raw_krs = parsed.get("key_results") or []
            norm_krs = []
            for kr in raw_krs[:5]:
                kt = str(kr.get("title") or "").strip()
                if not kt:
                    continue
                try:
                    tv = float(kr.get("target_value", 100) or 100)
                except (TypeError, ValueError):
                    tv = 100.0
                try:
                    wt = max(1, int(round(float(kr.get("weight", 25) or 25))))
                except (TypeError, ValueError):
                    wt = 25
                norm_krs.append(
                    {
                        "title": kt,
                        "tag": self._enforce_tag_pool(kr.get("tag") or parsed.get("objective_tag") or yg.get("tag", ""), existing_tags, allow_empty=True),
                        "metric_name": str(kr.get("metric_name") or "完成度").strip(),
                        "criteria": str(kr.get("criteria") or "达到月度目标").strip(),
                        "target_value": tv,
                        "unit": str(kr.get("unit") or "%").strip() or "%",
                        "weight": wt,
                    }
                )
            if not norm_krs:
                raise ValueError("AI 未返回有效的月度 KR 列表。")
            w_sum = sum(k["weight"] for k in norm_krs)
            if w_sum != 100 and w_sum > 0:
                scaled = [max(1, int(round(k["weight"] * 100 / w_sum))) for k in norm_krs]
                scaled[0] = max(1, scaled[0] + (100 - sum(scaled)))
                for k, sw in zip(norm_krs, scaled):
                    k["weight"] = sw

            now_iso = utc_now_iso()
            obj_title = str(parsed.get("objective_title") or f"{month_period_key} 推进「{yg['title'][:18]}」").strip()
            obj_tag = self._enforce_tag_pool(
                parsed.get("objective_tag") or (norm_krs[0].get("tag") if norm_krs else "") or yg.get("tag", ""),
                existing_tags,
                allow_empty=True,
            )
            obj_desc = str(parsed.get("description") or f"拆解自年度 OKR：{yg['title']}").strip()
            rationale = str(parsed.get("rationale") or "").strip()
            with self.db.session() as conn:
                conn.execute(
                    """
                    UPDATE goals
                    SET title = ?, description = ?, tag = ?, ai_rationale = ?,
                        extraction_status = 'done', extraction_progress = 100,
                        extraction_step = ?, extraction_error = '', extraction_model = ?, updated_at = ?
                    WHERE id = ?
                    """,
                    (
                        obj_title,
                        obj_desc,
                        obj_tag,
                        rationale,
                        f"已从年度 OKR 拆解生成 {len(norm_krs)} 条月度 KR，待审阅发布",
                        llm_res.model_used,
                        now_iso,
                        month_goal_id,
                    ),
                )
                conn.execute("DELETE FROM key_results WHERE goal_id = ?", (month_goal_id,))
                for idx, kr in enumerate(norm_krs):
                    conn.execute(
                        """
                        INSERT INTO key_results (id, goal_id, title, metric_name, criteria, tag, target_value, current_value, unit, weight, progress, sort_order, created_at, updated_at)
                        VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?, 0, ?, ?, ?)
                        """,
                        (
                            new_id("kr"),
                            month_goal_id,
                            kr["title"],
                            kr["metric_name"],
                            kr["criteria"],
                            kr.get("tag", ""),
                            kr["target_value"],
                            kr["unit"],
                            kr["weight"],
                            idx,
                            now_iso,
                            now_iso,
                        ),
                    )
            try:
                await notifier.notify(
                    title=f"月度 OKR 拆解完成：{obj_title}",
                    body=f"已生成 {len(norm_krs)} 条月度 KR，请前往目标制定页审阅发布。",
                    category="okr",
                )
            except Exception:
                pass
        except Exception as exc:
            err_msg = str(exc) or "月度 OKR 拆解异常"
            self._set_goal_extraction_state(
                month_goal_id,
                status="failed",
                progress=0,
                step="月度 OKR 拆解失败，请查看报错后重试",
                error=err_msg,
            )

    @staticmethod
    def _pacing_mode_meta(mode: str) -> Dict[str, str]:
        table = {
            "hardcore": {
                "key": "hardcore",
                "label": "硬核模式",
                "intensity": "高强度 · 高密度推进",
                "desc": "最大化推进核心目标，排满高价值专注块，压缩缓冲，全力冲刺里程碑",
            },
            "normal": {
                "key": "normal",
                "label": "普通模式",
                "intensity": "均衡节奏 · 稳步推进",
                "desc": "兼顾核心 P0 目标与必要弹性缓冲，保持可持续稳定产出",
            },
            "relaxed": {
                "key": "relaxed",
                "label": "休闲模式",
                "intensity": "轻量低压力 · 仅保核心",
                "desc": "低密度轻量安排，仅保留最关键的 1–2 项核心事项，预留充裕休息与留白",
            },
        }
        return table.get(mode, table["normal"])

    @staticmethod
    def _normalize_forecast_items(raw_val: Any, fallback_list: List[str]) -> List[str]:
        items: List[str] = []
        if isinstance(raw_val, list):
            for x in raw_val:
                s = str(x or "").strip().lstrip("-*•· ")
                if s:
                    items.append(s)
        elif isinstance(raw_val, str) and raw_val.strip():
            text = raw_val.strip()
            parts = [p.strip().lstrip("-*•· ") for p in re.split(r"[\r\n]+|[；;]+", text) if p.strip()]
            if len(parts) == 1 and "、" in parts[0]:
                parts = [p.strip().lstrip("-*•· ") for p in parts[0].split("、") if p.strip()]
            items = [p for p in parts if p]
        return items or list(fallback_list)

    def _ensure_three_mode_variants(
        self,
        *,
        level: str,
        period_key: str,
        parsed: Dict[str, Any],
        default_mode: str,
    ) -> Dict[str, Dict[str, Any]]:
        """Normalize LLM `mode_variants` into guaranteed 3-tier variants (hardcore / normal / relaxed) with non-empty tasks."""
        raw_variants = parsed.get("mode_variants") if isinstance(parsed.get("mode_variants"), dict) else {}
        base_goals = parsed.get("goals") if isinstance(parsed.get("goals"), list) else []
        base_summary = str(parsed.get("summary") or "").strip()
        base_md = str(parsed.get("markdown") or base_summary).strip()

        # Gather base tasks from top-level -> any non-empty variant -> markdown fallback
        base_tasks = self._normalize_draft_tasks(level, period_key, self._extract_raw_task_list(parsed))
        if not base_tasks:
            for mk in (default_mode, "normal", "hardcore", "relaxed"):
                rv_probe = raw_variants.get(mk)
                cand = self._normalize_draft_tasks(level, period_key, self._extract_raw_task_list(rv_probe))
                if cand:
                    base_tasks = cand
                    break
        if not base_tasks:
            # Last resort: parse tasks directly out of Markdown content
            md_candidates = [base_md] + [
                str((raw_variants.get(mk) or {}).get("markdown") or "")
                for mk in ("normal", "hardcore", "relaxed")
                if isinstance(raw_variants.get(mk), dict)
            ]
            for md_cand in md_candidates:
                parsed_md_tasks = self._extract_tasks_from_markdown_fallback(level, period_key, md_cand)
                if parsed_md_tasks:
                    base_tasks = self._normalize_draft_tasks(level, period_key, parsed_md_tasks)
                    break

        period_unit = {"day": "天", "week": "周", "month": "月", "year": "年"}.get(level, "周期")
        defaults_forecast = {
            "hardcore": {
                "goal_progress_forecast": [f"核心高优目标：预计本{period_unit}强力推进 +25%~35%"],
                "estimated_completion_time": f"按此硬核节奏约 2–3 个{period_unit}即可达成主要阶段目标",
            },
            "normal": {
                "goal_progress_forecast": [f"核心高优目标：预计本{period_unit}稳步推进 +15%~22%"],
                "estimated_completion_time": f"按此均衡节奏约 4–5 个{period_unit}达成全部阶段目标",
            },
            "relaxed": {
                "goal_progress_forecast": [f"核心高优目标：预计本{period_unit}轻量推进 +8%~12%"],
                "estimated_completion_time": f"按此休闲节奏约 6–8 个{period_unit}稳妥达成阶段目标",
            },
        }

        variants: Dict[str, Dict[str, Any]] = {}
        for mk in ("hardcore", "normal", "relaxed"):
            meta = self._pacing_mode_meta(mk)
            rv = raw_variants.get(mk) if isinstance(raw_variants.get(mk), dict) else {}
            v_md = str(rv.get("markdown") or base_md).strip()
            v_summary = str(rv.get("summary") or (f"【{meta['label']}】{base_summary}" if base_summary else meta["desc"])).strip()
            v_goals = rv.get("goals") if (isinstance(rv.get("goals"), list) and len(rv.get("goals")) > 0) else list(base_goals)

            # Strictly prefer variant's own non-empty tasks; if empty, extract from variant's own markdown; else derive from base_tasks!
            v_tasks = self._normalize_draft_tasks(level, period_key, self._extract_raw_task_list(rv))
            if not v_tasks and v_md and v_md != base_md:
                v_tasks = self._normalize_draft_tasks(
                    level, period_key, self._extract_tasks_from_markdown_fallback(level, period_key, v_md)
                )
            if not v_tasks and base_tasks:
                if mk == "relaxed":
                    v_tasks = [t for t in base_tasks if t.get("priority") == "P0"][:3] or base_tasks[: max(1, len(base_tasks) // 2)]
                elif mk == "hardcore":
                    v_tasks = list(base_tasks)
                else:
                    v_tasks = [t for t in base_tasks if t.get("priority") in ("P0", "P1")] or list(base_tasks)

            forecast_items = self._normalize_forecast_items(
                rv.get("goal_progress_forecast"),
                defaults_forecast[mk]["goal_progress_forecast"],
            )
            variants[mk] = {
                "mode": mk,
                "label": meta["label"],
                "intensity": str(rv.get("intensity") or meta["intensity"]).strip(),
                "goal_progress_forecast": forecast_items,
                "estimated_completion_time": str(rv.get("estimated_completion_time") or defaults_forecast[mk]["estimated_completion_time"]).strip(),
                "summary": v_summary,
                "markdown": v_md,
                "goals": v_goals,
                "tasks": v_tasks,
            }
        return variants

    def _build_draft_prompts(
        self,
        level: str,
        resolved_period: str,
        context: Dict[str, Any],
        user_focus: str,
        pacing_mode: str = "normal",
        priority_keywords: Optional[List[str]] = None,
    ) -> Tuple[str, str]:
        level_cn = {"year": "年度", "month": "月度", "week": "周度", "day": "每日"}[level]
        parent_cn_map = {"day": "周计划", "week": "月计划", "month": "年计划", "year": "长期方向"}
        parent_cn = parent_cn_map[level]
        t_range = context.get("target_date_range") or {}
        range_desc = f"{t_range.get('start', resolved_period)} ~ {t_range.get('end', resolved_period)}"
        mode_meta = self._pacing_mode_meta(pacing_mode)
        kw_list = [str(k).strip() for k in (priority_keywords or []) if str(k).strip()]
        kw_note = (
            "用户按重要度依次点选的本周期核心目标关键词（排在越前越优先）："
            + " > ".join(f"{i + 1}.{k}" for i, k in enumerate(kw_list))
            if kw_list
            else ""
        )

        if level == "day":
            task_schema_block = f"""  "tasks": [
    {{
      "title": "具体可执行任务名称",
      "description": "执行要点与验收标准（注明关联的周计划/KR；若承接当日 DDL，必须保留原 DDL 的交付与进展要求，将同步至 Notion Calendar 描述）",
      "priority": "P0 或 P1 或 P2",
      "scheduled_date": "{resolved_period}",
      "start_time": "HH:MM（日计划必须填具体开始时间，如 09:30）",
      "end_time": "HH:MM（日计划必须填具体结束时间，如 11:00）",
      "duration_minutes": 60,
      "is_locked": false,
      "goal_title": "所属目标标题（可为空）",
      "merge_ddl_task_id": "若本任务对应 same_day_ddl_tasks 或 existing_target_tasks 中已有的同日事务/DDL，填其 id 以便合并排期避免重复，否则留空字符串"
    }}
  ]"""
            granularity_rules = f"""1. **先承接上级周计划与本周已度过日期的进展**：重点阅读 `parent_plan`（本周计划）与 `elapsed_progress`（本周已度过日期已完成/未完成任务及 `progress_note`），避免重复安排已完成事项，优先补齐本周进度滞后或未闭环的高优项。
2. **精确到日时间块**：确保所有 `start_time` / `end_time` 精确、不重叠，并尊重作息与午休（{context['work_start']}~{context['work_end']}，午休 {context['lunch_start']}~{context['lunch_end']}）。
3. **紧扣 OKR 缺口与用户点选优先级**：优先推进用户点选的高优关键词与当周/当月高权重 KR。
4. **同日 DDL 严禁重复排重（保留 DDL 进展要求）**：仔细检查 `same_day_ddl_tasks` 和 `existing_target_tasks`！若当天已有某事务的 DDL 或高度相似的日程，**绝对不要为同一件事生成两条相似日程**——应只输出一条正常带起止时间块的日程，通过 `merge_ddl_task_id` 关联原 DDL，并在 `description` 中完整保留原 DDL 要求的交付标准与既有进展。
5. **参考近 1 周动态重排数据自校准排期**：重点分析 `recent_7d_reschedule_dataset`，自适应控制缓冲。"""
            section3_title = "## 三、今日精确时间块排期（含起止时间与优先级）"
        else:
            task_schema_block = f"""  "tasks": [
    {{
      "title": "具体可执行任务或阶段交付物名称",
      "description": "交付标准与执行要点（注明关联的上级{parent_cn}/KR）",
      "priority": "P0 或 P1 或 P2",
      "due_date": "YYYY-MM-DD（必须是截止日期，落在 {range_desc} 内，不要安排具体几点几分）",
      "scheduled_date": "YYYY-MM-DD（同 due_date）",
      "start_time": "",
      "end_time": "",
      "duration_minutes": 60,
      "is_locked": false,
      "goal_title": "所属目标标题（可为空）"
    }}
  ]"""
            granularity_rules = f"""1. **必须参考高维度上级计划与已度过日期的实际进展**：重点阅读 `parent_plan`（上级{parent_cn}）、`elapsed_progress` 与 `prior_sibling_plans`，明确本周期应承接的上级拆解目标与待补齐缺口。
2. **严禁精确到某天几点几分**：{level_cn}计划只定**目标、交付物、优先级与截止日期（due_date）**，所有任务的 `start_time` 和 `end_time` 必须为空字符串 `""`，只需设定合理的 `due_date`（落在 `{range_desc}` 范围内）。
3. **紧扣 OKR 高权重 KR 与用户点选优先级**：Markdown 与任务清单都要清晰列出每项交付物的截止日期与验收标准。
4. **参考近 1 周动态重排数据控制排期负荷**：检查 `recent_7d_reschedule_dataset`，自适应留出弹性冗余。"""
            section3_title = f"## 三、本周期关键交付物与截止日期清单（仅定截止日，不排具体时段）"

        system_prompt = f"""{self._get_persona()}

你正在为用户拟定【{level_cn}目标与执行计划草案】（目标周期：{resolved_period}，日期范围：{range_desc}，用户偏好主模式：{mode_meta['label']}）。
核心要求：
- **必须同时生成三档推进模式（`mode_variants`）供用户对比选择**：
  1. `hardcore`（硬核模式）：高强度高密度，尽可能排满核心推进与延伸冲刺任务；
  2. `normal`（普通模式）：均衡稳健节奏，兼顾 P0/P1 推进与合理缓冲；
  3. `relaxed`（休闲模式）：轻量低压力，仅保最关键的 1–2 项 P0 核心事项，留足休息空间。
- 每一档模式都必须明确给出：
  - `goal_progress_forecast`：如果采用该模式，本周期各项目标预计可推进多少（具体量化描述）；
  - `estimated_completion_time`：按该模式节奏，达成当前阶段全部目标预计需要多久；
  - 对应密度的独立 `tasks` 列表和精炼 `markdown`。
- 顶层的 `summary` / `markdown` / `goals` / `tasks` 应与用户偏好的 `{pacing_mode}`（{mode_meta['label']}）保持一致。
- 严禁在标题或文案中使用多余 emoji。

请严格输出一个合法 JSON 对象，字段如下：
{{
  "title": "草案标题，例如 {resolved_period} {level_cn}执行计划草案",
  "summary": "2-3句话客观总结上级{parent_cn}要求、已度过日期进展差距与本周期核心推进策略",
  "markdown": "面向用户的清晰 Markdown 计划书（对应 {mode_meta['label']}），包含：\\n## 一、上级{parent_cn}、已度过进展与 OKR 盘点\\n## 二、本周期核心推进策略与优先级\\n{section3_title}\\n## 四、待你审阅拍板的问题",
  "goals": [
    {{
      "title": "目标名称",
      "description": "可衡量的交付标准/KR",
      "level": "year 或 month 或 week（当 target_level 为 day 时本数组可为空）",
      "period_key": "{resolved_period}",
      "parent_goal_title": "对应的上级目标标题（可为空）"
    }}
  ],
{task_schema_block},
  "mode_variants": {{
    "hardcore": {{
      "intensity": "高强度 · 高密度冲刺",
      "goal_progress_forecast": ["目标A/标签A：预计本周期推进 +30%", "目标B/标签B：预计本周期推进 +20%"],
      "estimated_completion_time": "按硬核模式达成目标预计所需时长",
      "summary": "硬核模式摘要",
      "markdown": "硬核模式精炼计划书",
      "goals": [],
      "tasks": [{{ "title": "硬核模式必填的具体结构化任务（字段格式同顶层 tasks，严禁留空数组）", "priority": "P0", "scheduled_date": "{resolved_period}", "start_time": "", "end_time": "", "duration_minutes": 60 }}]
    }},
    "normal": {{
      "intensity": "均衡节奏 · 稳步推进",
      "goal_progress_forecast": ["目标A/标签A：预计本周期推进 +20%", "目标B/标签B：预计本周期推进 +15%"],
      "estimated_completion_time": "按普通模式达成目标预计所需时长",
      "summary": "普通模式摘要",
      "markdown": "普通模式精炼计划书",
      "goals": [],
      "tasks": [{{ "title": "普通模式必填的具体结构化任务（字段格式同顶层 tasks，严禁留空数组）", "priority": "P0", "scheduled_date": "{resolved_period}", "start_time": "", "end_time": "", "duration_minutes": 60 }}]
    }},
    "relaxed": {{
      "intensity": "轻量低压力 · 仅保核心",
      "goal_progress_forecast": ["目标A/标签A：预计本周期推进 +10%"],
      "estimated_completion_time": "按休闲模式达成目标预计所需时长",
      "summary": "休闲模式摘要",
      "markdown": "休闲模式精炼计划书",
      "goals": [],
      "tasks": [{{ "title": "休闲模式必填的核心保底结构化任务（字段格式同顶层 tasks，严禁留空数组）", "priority": "P0", "scheduled_date": "{resolved_period}", "start_time": "", "end_time": "", "duration_minutes": 60 }}]
    }}
  }}
}}

核心原则：
{granularity_rules}"""

        user_parts = [
            f"当前工作区上下文（含上级{parent_cn}、已度过日期进展、关联 OKR 与未完成任务，JSON）：\n{json.dumps(context, ensure_ascii=False, indent=2)}",
            f"用户偏好的推进模式：{mode_meta['label']}（{mode_meta['desc']}），请同时生成 hardcore / normal / relaxed 三档完整对比方案。",
        ]
        if kw_note:
            user_parts.append(kw_note)
        user_parts.append(
            f"用户补充的特别诉求：{user_focus or f'无额外指定，请结合上级{parent_cn}、已度过日期进展和当期 OKR 进度给出务实推进计划。'}"
        )
        return system_prompt, "\n\n".join(user_parts)

    def _set_draft_gen_state(
        self,
        draft_id: str,
        *,
        status: str,
        progress: int,
        step: str,
        error: str = "",
    ) -> None:
        with self.db.session() as conn:
            conn.execute(
                """
                UPDATE plan_drafts
                SET gen_status = ?, gen_progress = ?, gen_step = ?, gen_error = ?, updated_at = ?
                WHERE id = ?
                """,
                (status, max(0, min(100, progress)), step, error, utc_now_iso(), draft_id),
            )

    async def run_draft_generation_job(
        self,
        draft_id: str,
        level: str,
        period_key: str,
        user_focus: str = "",
        provider_id: Optional[str] = None,
        pacing_mode: str = "normal",
        priority_keywords: Optional[List[str]] = None,
    ) -> None:
        """Async background worker for Plan Draft generation summarizing relevant OKRs & progress (with 3 pacing modes)."""
        from backend.services.notifier import notifier
        from backend.services.notion_sync import notion_sync

        level_cn = {"year": "年度", "month": "月度", "week": "周度", "day": "每日"}[level]
        norm_mode = pacing_mode if pacing_mode in ("hardcore", "normal", "relaxed") else "normal"
        try:
            self._set_draft_gen_state(
                draft_id,
                status="running",
                progress=20,
                step=f"正在汇总 {period_key} 关联的 OKR 与当前进度…",
            )
            context = self._gather_planning_context(level, period_key)
            matched_cnt = len(context.get("matched_okrs") or [])
            system_prompt, user_prompt = self._build_draft_prompts(
                level,
                period_key,
                context,
                user_focus,
                pacing_mode=norm_mode,
                priority_keywords=priority_keywords,
            )

            self._set_draft_gen_state(
                draft_id,
                status="running",
                progress=45,
                step=f"已读取 {matched_cnt} 条关联 OKR，正在调用 AI 生成硬核/普通/休闲三档{level_cn}计划方案…",
            )
            llm_res = await self.llm.chat(
                messages=[
                    {"role": "system", "content": system_prompt},
                    {"role": "user", "content": user_prompt},
                ],
                role="planning",
                temperature=0.4,
                expect_json=True,
                provider_id=provider_id,
                timeout=110.0,
                max_retries=2,
                allow_fallback=self._allow_model_fallback(),
            )

            self._set_draft_gen_state(
                draft_id,
                status="running",
                progress=80,
                step="已产出三档计划方案，正在写入草案版本与结构化任务清单…",
            )
            parsed = extract_json_payload(llm_res.content)
            title = parsed.get("title") or f"{period_key} {level_cn}计划草案"
            mode_variants = self._ensure_three_mode_variants(
                level=level,
                period_key=period_key,
                parsed=parsed,
                default_mode=norm_mode,
            )
            active_var = mode_variants[norm_mode]
            summary = parsed.get("summary") or active_var["summary"]
            markdown = parsed.get("markdown") or active_var["markdown"]
            top_tasks = self._normalize_draft_tasks(level, period_key, self._extract_raw_task_list(parsed)) or active_var["tasks"]
            structured = {
                "goals": parsed.get("goals") or active_var["goals"],
                "tasks": top_tasks,
                "summary": summary,
                "pacing_mode": norm_mode,
                "default_pacing_mode": norm_mode,
                "selected_mode": norm_mode,
                "priority_keywords": priority_keywords or [],
                "mode_variants": mode_variants,
            }

            now_iso = utc_now_iso()
            with self.db.session() as conn:
                existing = conn.execute("SELECT current_version FROM plan_drafts WHERE id = ?", (draft_id,)).fetchone()
                if not existing:
                    return
                next_ver = max(1, int(existing["current_version"] or 0) + 1) if int(existing["current_version"] or 0) > 0 else 1
                conn.execute(
                    """
                    INSERT OR REPLACE INTO draft_versions (id, draft_id, version, summary, diff_notes, markdown_content, structured_json, model_used, created_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        new_id("ver"),
                        draft_id,
                        next_ver,
                        summary,
                        f"基于当期 OKR 与进度生成 (v{next_ver})",
                        markdown,
                        json.dumps(structured, ensure_ascii=False),
                        llm_res.model_used,
                        now_iso,
                    ),
                )
                conn.execute(
                    "UPDATE plan_drafts SET title = ?, current_version = ?, updated_at = ? WHERE id = ?",
                    (title, next_ver, now_iso, draft_id),
                )

            self._set_draft_gen_state(
                draft_id,
                status="running",
                progress=92,
                step="草案已保存，正在同步留痕至 Notion…",
            )
            cfg = notion_sync.get_config(include_token=False)
            if cfg.get("enabled") and cfg.get("auto_sync"):
                try:
                    await notion_sync.sync_draft(draft_id)
                except Exception:
                    pass

            self._set_draft_gen_state(
                draft_id,
                status="done",
                progress=100,
                step="草案已生成，请审阅正文并留下调整建议",
            )
            await notifier.notify(
                title=f"Clotho：{level_cn}计划草案已生成（{period_key}）",
                body=f"AI 已结合当期 OKR 进度为你起草《{title}》，请打开审阅并提出调整意见。",
                url="/#drafts",
            )
        except Exception as exc:
            err_msg = str(exc)
            self._set_draft_gen_state(
                draft_id,
                status="failed",
                progress=0,
                step="计划草案生成失败，请查看报错或重试",
                error=err_msg,
            )
            try:
                await notifier.notify(
                    title=f"Clotho：{level_cn}计划草案生成失败",
                    body=f"周期 {period_key} 草案生成失败：{err_msg[:140]}",
                    url="/#drafts",
                )
            except Exception:
                pass

    async def run_draft_revision_job(
        self,
        draft_id: str,
        provider_id: Optional[str] = None,
    ) -> None:
        """Async background worker for revising an existing plan draft from user comments."""
        from backend.services.notifier import notifier
        from backend.services.notion_sync import notion_sync

        try:
            self._set_draft_gen_state(
                draft_id,
                status="running",
                progress=30,
                step="正在阅读你的审阅评论并重新编排计划草案…",
            )
            updated = await self.revise_plan_draft(draft_id=draft_id, new_comment=None, provider_id=provider_id)
            self._set_draft_gen_state(
                draft_id,
                status="running",
                progress=90,
                step=f"已生成新版 v{updated['current_version']}，正在同步 Notion…",
            )
            cfg = notion_sync.get_config(include_token=False)
            if cfg.get("enabled") and cfg.get("auto_sync"):
                try:
                    await notion_sync.sync_draft(draft_id)
                except Exception:
                    pass
            self._set_draft_gen_state(
                draft_id,
                status="done",
                progress=100,
                step=f"已根据你的建议修订为 v{updated['current_version']}，请继续审阅或采纳",
            )
            await notifier.notify(
                title=f"Clotho：草案已修订为 v{updated['current_version']}",
                body=f"《{updated['title']}》已按你的评论完成调整，请打开确认是否采纳。",
                url="/#drafts",
            )
        except Exception as exc:
            err_msg = str(exc)
            self._set_draft_gen_state(
                draft_id,
                status="failed",
                progress=0,
                step="草案修订失败，请查看报错后重试",
                error=err_msg,
            )

    async def generate_plan_draft(
        self,
        level: str,
        period_key: Optional[str] = None,
        user_focus: str = "",
        provider_id: Optional[str] = None,
        pacing_mode: str = "normal",
        priority_keywords: Optional[List[str]] = None,
    ) -> Dict[str, Any]:
        tz_name = self.db.get_setting("timezone", "Asia/Shanghai")
        now = get_local_now(tz_name)
        resolved_period = period_key or next_period_key(level, now)
        norm_mode = pacing_mode if pacing_mode in ("hardcore", "normal", "relaxed") else "normal"
        context = self._gather_planning_context(level, resolved_period)

        level_cn = {"year": "年度", "month": "月度", "week": "周度", "day": "每日"}[level]
        system_prompt, user_prompt = self._build_draft_prompts(
            level,
            resolved_period,
            context,
            user_focus,
            pacing_mode=norm_mode,
            priority_keywords=priority_keywords,
        )

        llm_res = await self.llm.chat(
            messages=[
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": user_prompt},
            ],
            role="planning",
            temperature=0.4,
            expect_json=True,
            provider_id=provider_id,
            timeout=110.0,
            max_retries=2,
            allow_fallback=self._allow_model_fallback(),
        )

        parsed = extract_json_payload(llm_res.content)
        title = parsed.get("title") or f"{resolved_period} {level_cn}计划草案"
        mode_variants = self._ensure_three_mode_variants(
            level=level,
            period_key=resolved_period,
            parsed=parsed,
            default_mode=norm_mode,
        )
        active_var = mode_variants[norm_mode]
        summary = parsed.get("summary") or active_var["summary"]
        markdown = parsed.get("markdown") or active_var["markdown"]
        top_tasks = self._normalize_draft_tasks(level, resolved_period, self._extract_raw_task_list(parsed)) or active_var["tasks"]
        structured = {
            "goals": parsed.get("goals") or active_var["goals"],
            "tasks": top_tasks,
            "summary": summary,
            "pacing_mode": norm_mode,
            "default_pacing_mode": norm_mode,
            "selected_mode": norm_mode,
            "priority_keywords": priority_keywords or [],
            "mode_variants": mode_variants,
        }

        now_iso = utc_now_iso()
        draft_id = new_id("drf")
        ver_id = new_id("ver")
        with self.db.session() as conn:
            conn.execute(
                """
                INSERT INTO plan_drafts (id, title, level, period_key, status, current_version, notion_page_id, created_at, updated_at)
                VALUES (?, ?, ?, ?, 'draft', 1, '', ?, ?)
                """,
                (draft_id, title, level, resolved_period, now_iso, now_iso),
            )
            conn.execute(
                """
                INSERT INTO draft_versions (id, draft_id, version, summary, diff_notes, markdown_content, structured_json, model_used, created_at)
                VALUES (?, ?, 1, ?, '初始版本 (v1)', ?, ?, ?, ?)
                """,
                (
                    ver_id,
                    draft_id,
                    summary,
                    markdown,
                    json.dumps(structured, ensure_ascii=False),
                    llm_res.model_used,
                    now_iso,
                ),
            )

        return self.get_draft_detail(draft_id)

    async def revise_plan_draft(
        self,
        draft_id: str,
        new_comment: Optional[str] = None,
        provider_id: Optional[str] = None,
    ) -> Dict[str, Any]:
        draft = self.get_draft_detail(draft_id)
        if not draft:
            raise ValueError("未找到指定计划草案。")
        if draft.get("status") == "approved":
            raise ValueError("该计划草案已采纳入库，不再支持评论或修订。")

        now_iso = utc_now_iso()
        if new_comment and new_comment.strip():
            with self.db.session() as conn:
                conn.execute(
                    """
                    INSERT INTO draft_comments (id, draft_id, version, author, content, resolved, created_at)
                    VALUES (?, ?, ?, 'user', ?, 0, ?)
                    """,
                    (new_id("cmt"), draft_id, draft["current_version"], new_comment.strip(), now_iso),
                )
            draft = self.get_draft_detail(draft_id)

        unresolved = [c for c in draft["comments"] if not c["resolved"]]
        if not unresolved:
            raise ValueError("请先添加至少一条审阅评论，再让 AI 修订草案。")

        latest = draft["latest_version"]
        comments_text = "\n".join(f"- [v{c['version']}] {c['content']}" for c in unresolved)
        granularity_hint = (
            "注意：本草案为周/月/年计划，每项任务只需设定截止日期 `due_date`（同 `scheduled_date`），严禁精确到具体几点几分，`start_time` 与 `end_time` 必须为空字符串 `\"\"`。"
            if draft["level"] in ("week", "month", "year")
            else "注意：本草案为日计划，需保留清晰且不重叠的起止时间块 `start_time` / `end_time`。"
        )

        system_prompt = f"""{self._get_persona()}

你正在根据用户的审阅评论修订一份【{draft['level']} 计划草案】（周期：{draft['period_key']}，当前版本 v{draft['current_version']}）。
{granularity_hint}
请严格响应用户的每一条评论，输出更新后的完整 JSON 对象：
{{
  "title": "草案标题",
  "summary": "新版核心摘要",
  "diff_notes": "逐条说明相对于 v{draft['current_version']} 做了哪些具体调整以及如何回应用户评论",
  "markdown": "修订后的完整 Markdown 计划书",
  "goals": [ ... ],
  "tasks": [ ... ]
}}"""

        user_prompt = (
            f"当前版本 v{draft['current_version']} 结构化内容：\n{json.dumps(latest['structured'], ensure_ascii=False, indent=2)}\n\n"
            f"当前版本 Markdown：\n{latest['markdown_content']}\n\n"
            f"用户的审阅评论与修改意见：\n{comments_text}"
        )

        llm_res = await self.llm.chat(
            messages=[
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": user_prompt},
            ],
            role="planning",
            temperature=0.15,
            expect_json=True,
            provider_id=provider_id,
            timeout=90.0,
            max_retries=2,
            allow_fallback=self._allow_model_fallback(),
        )

        parsed = extract_json_payload(llm_res.content)
        next_ver = draft["current_version"] + 1
        title = parsed.get("title") or draft["title"]
        summary = parsed.get("summary") or latest["summary"]
        diff_notes = parsed.get("diff_notes") or "已根据用户评论更新草案。"
        markdown = parsed.get("markdown") or latest["markdown_content"]
        prev_struct = latest.get("structured") or {}
        raw_tasks = self._extract_raw_task_list(parsed)
        norm_tasks = self._normalize_draft_tasks(draft["level"], draft["period_key"], raw_tasks)
        if not norm_tasks:
            norm_tasks = self._normalize_draft_tasks(
                draft["level"],
                draft["period_key"],
                self._extract_tasks_from_markdown_fallback(draft["level"], draft["period_key"], markdown),
            )
        if not norm_tasks:
            norm_tasks = self._normalize_draft_tasks(draft["level"], draft["period_key"], prev_struct.get("tasks") or [])
        parsed_for_modes = dict(parsed)
        parsed_for_modes["tasks"] = norm_tasks
        parsed_for_modes["markdown"] = markdown
        parsed_for_modes["summary"] = summary
        if "goals" not in parsed_for_modes:
            parsed_for_modes["goals"] = prev_struct.get("goals") or []
        norm_mode = str(prev_struct.get("pacing_mode") or "normal")
        mode_variants = self._ensure_three_mode_variants(
            level=draft["level"],
            period_key=draft["period_key"],
            parsed=parsed_for_modes,
            default_mode=norm_mode,
        )
        structured = {
            "goals": parsed_for_modes["goals"],
            "tasks": norm_tasks,
            "summary": summary,
            "pacing_mode": norm_mode,
            "default_pacing_mode": norm_mode,
            "selected_mode": norm_mode,
            "mode_variants": mode_variants,
        }

        updated_iso = utc_now_iso()
        with self.db.session() as conn:
            conn.execute(
                """
                INSERT INTO draft_versions (id, draft_id, version, summary, diff_notes, markdown_content, structured_json, model_used, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    new_id("ver"),
                    draft_id,
                    next_ver,
                    summary,
                    diff_notes,
                    markdown,
                    json.dumps(structured, ensure_ascii=False),
                    llm_res.model_used,
                    updated_iso,
                ),
            )
            conn.execute(
                "UPDATE plan_drafts SET title = ?, current_version = ?, updated_at = ? WHERE id = ?",
                (title, next_ver, updated_iso, draft_id),
            )
            conn.execute(
                "UPDATE draft_comments SET resolved = 1 WHERE draft_id = ? AND resolved = 0",
                (draft_id,),
            )

        return self.get_draft_detail(draft_id)

    def approve_plan_draft(self, draft_id: str, selected_mode: Optional[str] = None) -> Dict[str, Any]:
        draft = self.get_draft_detail(draft_id)
        if not draft:
            raise ValueError("未找到指定计划草案。")
        if draft.get("status") == "approved":
            raise ValueError("该计划草案已采纳入库，请勿重复采纳。")

        latest = draft["latest_version"]
        structured = dict(latest.get("structured") or {})
        variants = structured.get("mode_variants") if isinstance(structured.get("mode_variants"), dict) else {}
        chosen_mode = selected_mode if (selected_mode and selected_mode in variants) else None
        if chosen_mode:
            var_obj = variants[chosen_mode]
            proposed_goals = var_obj.get("goals") or structured.get("goals") or []
            proposed_tasks = self._normalize_draft_tasks(
                draft["level"], draft["period_key"], var_obj.get("tasks") or structured.get("tasks") or []
            )
            structured["selected_mode"] = chosen_mode
            with self.db.session() as conn:
                conn.execute(
                    "UPDATE draft_versions SET structured_json = ?, markdown_content = ? WHERE id = ?",
                    (
                        json.dumps(structured, ensure_ascii=False),
                        var_obj.get("markdown") or latest.get("markdown_content") or "",
                        latest["id"],
                    ),
                )
        else:
            proposed_goals = structured.get("goals") or []
            proposed_tasks = self._normalize_draft_tasks(
                draft["level"], draft["period_key"], structured.get("tasks") or []
            )
        now_iso = utc_now_iso()

        created_goals: List[Dict[str, Any]] = []
        created_tasks: List[Dict[str, Any]] = []
        title_to_goal_id: Dict[str, str] = {}

        with self.db.session() as conn:
            # Load existing goals for parent/title mapping
            for row in conn.execute("SELECT id, title FROM goals").fetchall():
                title_to_goal_id[row["title"].strip()] = row["id"]

            for g in proposed_goals:
                g_title = (g.get("title") or "").strip()
                g_level = g.get("level") or (draft["level"] if draft["level"] in ("year", "month", "week") else "week")
                if not g_title or g_level not in ("year", "month", "week"):
                    continue
                parent_id = title_to_goal_id.get((g.get("parent_goal_title") or "").strip())
                gid = new_id("gol")
                period = g.get("period_key") or draft["period_key"]
                conn.execute(
                    """
                    INSERT INTO goals (id, title, description, level, period_key, parent_id, status, progress, notion_page_id, created_at, updated_at)
                    VALUES (?, ?, ?, ?, ?, ?, 'active', 0, '', ?, ?)
                    """,
                    (gid, g_title, g.get("description") or "", g_level, period, parent_id, now_iso, now_iso),
                )
                title_to_goal_id[g_title] = gid
                created_goals.append({"id": gid, "title": g_title, "level": g_level, "period_key": period})

            # Week plans serve ONLY as day-plan reference — do NOT push them into tasks / Notion Calendar
            ntf_cfg = self.db.get_setting("notification_config", {}) or {}
            default_rem_mins = ntf_cfg.get("default_remind_before_minutes", 15)
            if draft["level"] != "week":
                for t in proposed_tasks:
                    t_title = (t.get("title") or "").strip()
                    if not t_title:
                        continue
                    priority = t.get("priority", "P1")
                    if priority not in ("P0", "P1", "P2"):
                        priority = "P1"
                    sched_date = t.get("due_date") or t.get("scheduled_date") or (draft["period_key"] if draft["level"] == "day" else "")
                    start_t = t.get("start_time") or "" if draft["level"] == "day" else ""
                    end_t = t.get("end_time") or "" if draft["level"] == "day" else ""
                    duration = max(15, int(t.get("duration_minutes") or 45))
                    if start_t and not end_t:
                        s_min = parse_hhmm(start_t)
                        if s_min is not None:
                            end_t = format_hhmm(s_min + duration)
                    # Auto-attach default reminder so approved day schedules / year-month DDLs actually push on time
                    rem_mins: Optional[int] = None
                    rem_at = ""
                    if draft["level"] == "day" and sched_date and start_t and default_rem_mins is not None and int(default_rem_mins) >= 0:
                        rem_mins = int(default_rem_mins)
                        try:
                            anchor = datetime.strptime(f"{sched_date} {start_t}", "%Y-%m-%d %H:%M")
                            rem_at = (anchor - timedelta(minutes=rem_mins)).strftime("%Y-%m-%d %H:%M")
                        except ValueError:
                            rem_mins, rem_at = None, ""
                    elif draft["level"] in ("month", "year") and sched_date and default_rem_mins is not None and int(default_rem_mins) >= 0:
                        # Default DDL reminder: 1 day before at 09:00
                        rem_mins = 1440
                        try:
                            anchor = datetime.strptime(f"{sched_date} 09:00", "%Y-%m-%d %H:%M")
                            rem_at = (anchor - timedelta(minutes=rem_mins)).strftime("%Y-%m-%d %H:%M")
                        except ValueError:
                            rem_mins, rem_at = None, ""

                    goal_id = title_to_goal_id.get((t.get("goal_title") or "").strip())
                    new_desc = (t.get("description") or t.get("notes") or "").strip()

                    # Deduplicate same-day DDL or highly similar existing task on the same date:
                    # keep normal day schedule slot while preserving the DDL's deliverable requirement & existing progress_note!
                    matched_existing = None
                    explicit_merge_id = str(t.get("merge_ddl_task_id") or t.get("existing_task_id") or "").strip()
                    if sched_date:
                        same_day_rows = [
                            dict(r)
                            for r in conn.execute(
                                """
                                SELECT * FROM tasks
                                WHERE scheduled_date = ? AND status != 'cancelled'
                                ORDER BY CASE WHEN plan_level IN ('year', 'month') THEN 0 ELSE 1 END, created_at ASC
                                """,
                                (sched_date,),
                            ).fetchall()
                        ]
                        if explicit_merge_id:
                            for r in same_day_rows:
                                if r["id"] == explicit_merge_id:
                                    matched_existing = r
                                    break
                        if matched_existing is None:
                            for r in same_day_rows:
                                if task_titles_highly_similar(r["title"], t_title):
                                    matched_existing = r
                                    break

                    if matched_existing is not None:
                        ex_id = matched_existing["id"]
                        ex_level = matched_existing.get("plan_level") or "day"
                        merged_desc = _merge_ddl_description(
                            matched_existing.get("description") or "",
                            new_desc,
                            ex_level,
                        )
                        # Preserve higher priority between existing DDL and day task
                        ex_prio = matched_existing.get("priority") or "P1"
                        eff_prio = priority if PRIORITY_RANK.get(priority, 1) < PRIORITY_RANK.get(ex_prio, 1) else ex_prio
                        eff_goal_id = matched_existing.get("goal_id") or goal_id
                        # Schedule concrete time block when day plan merges a DDL (or keep existing slot if incoming is empty)
                        eff_start = start_t or matched_existing.get("start_time") or ""
                        eff_end = end_t or matched_existing.get("end_time") or ""
                        eff_dur = duration if start_t else int(matched_existing.get("duration_minutes") or duration)
                        eff_level = "day" if draft["level"] == "day" else ex_level
                        eff_rem_mins = rem_mins if rem_mins is not None else matched_existing.get("remind_before_minutes")
                        eff_rem_at = rem_at or matched_existing.get("remind_at") or ""
                        eff_locked = 1 if (matched_existing.get("is_locked") or (draft["level"] == "day" and t.get("is_locked"))) else 0

                        conn.execute(
                            """
                            UPDATE tasks
                            SET title = ?, description = ?, priority = ?, plan_level = ?,
                                start_time = ?, end_time = ?, duration_minutes = ?,
                                remind_before_minutes = ?, remind_at = ?, reminder_sent_at = '',
                                is_locked = ?, goal_id = ?, updated_at = ?
                            WHERE id = ?
                            """,
                            (
                                t_title if draft["level"] == "day" else matched_existing["title"],
                                merged_desc,
                                eff_prio,
                                eff_level,
                                eff_start,
                                eff_end,
                                eff_dur,
                                eff_rem_mins,
                                eff_rem_at,
                                eff_locked,
                                eff_goal_id,
                                now_iso,
                                ex_id,
                            ),
                        )
                        created_tasks.append(
                            {
                                "id": ex_id,
                                "title": t_title if draft["level"] == "day" else matched_existing["title"],
                                "priority": eff_prio,
                                "plan_level": eff_level,
                                "scheduled_date": sched_date,
                                "remind_at": eff_rem_at,
                                "merged_from_existing": True,
                                "merged_from_ddl": ex_level in ("month", "year"),
                            }
                        )
                        continue

                    tid = new_id("tsk")
                    conn.execute(
                        """
                        INSERT INTO tasks (id, title, description, priority, plan_level, scheduled_date, start_time, end_time, duration_minutes, remind_before_minutes, remind_at, reminder_sent_at, status, is_locked, defer_reason, goal_id, notion_page_id, created_at, updated_at)
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', 'todo', ?, '', ?, '', ?, ?)
                        """,
                        (
                            tid,
                            t_title,
                            new_desc,
                            priority,
                            draft["level"],
                            sched_date,
                            start_t,
                            end_t,
                            duration,
                            rem_mins,
                            rem_at,
                            1 if (draft["level"] == "day" and t.get("is_locked")) else 0,
                            goal_id,
                            now_iso,
                            now_iso,
                        ),
                    )
                    created_tasks.append(
                        {
                            "id": tid,
                            "title": t_title,
                            "priority": priority,
                            "plan_level": draft["level"],
                            "scheduled_date": sched_date,
                            "remind_at": rem_at,
                        }
                    )

            conn.execute(
                "UPDATE plan_drafts SET status = 'approved', updated_at = ? WHERE id = ?",
                (now_iso, draft_id),
            )

        return {
            "draft": self.get_draft_detail(draft_id),
            "created_goals": created_goals,
            "created_tasks": created_tasks,
        }

    def get_draft_detail(self, draft_id: str) -> Optional[Dict[str, Any]]:
        with self.db.session() as conn:
            d = conn.execute("SELECT * FROM plan_drafts WHERE id = ?", (draft_id,)).fetchone()
            if not d:
                return None
            versions_rows = conn.execute(
                "SELECT * FROM draft_versions WHERE draft_id = ? ORDER BY version DESC", (draft_id,)
            ).fetchall()
            comments_rows = conn.execute(
                "SELECT * FROM draft_comments WHERE draft_id = ? ORDER BY created_at ASC", (draft_id,)
            ).fetchall()

        versions = []
        for vr in versions_rows:
            versions.append(
                {
                    "id": vr["id"],
                    "version": vr["version"],
                    "summary": vr["summary"],
                    "diff_notes": vr["diff_notes"],
                    "markdown_content": vr["markdown_content"],
                    "structured": json.loads(vr["structured_json"] or "{}"),
                    "model_used": vr["model_used"],
                    "created_at": vr["created_at"],
                }
            )
        comments = [
            {
                "id": c["id"],
                "version": c["version"],
                "author": c["author"],
                "content": c["content"],
                "resolved": bool(c["resolved"]),
                "created_at": c["created_at"],
            }
            for c in comments_rows
        ]
        return {
            "id": d["id"],
            "title": d["title"],
            "level": d["level"],
            "period_key": d["period_key"],
            "status": d["status"],
            "current_version": d["current_version"],
            "gen_status": d["gen_status"],
            "gen_step": d["gen_step"],
            "gen_progress": d["gen_progress"],
            "gen_error": d["gen_error"],
            "user_focus": d["user_focus"],
            "notion_page_id": d["notion_page_id"],
            "created_at": d["created_at"],
            "updated_at": d["updated_at"],
            "latest_version": versions[0] if versions else None,
            "versions": versions,
            "comments": comments,
        }

    async def propose_reschedule(
        self,
        situation: str,
        target_date: Optional[str] = None,
        new_start_time: Optional[str] = None,
        work_end_time: Optional[str] = None,
        provider_id: Optional[str] = None,
    ) -> Dict[str, Any]:
        tz_name = self.db.get_setting("timezone", "Asia/Shanghai")
        now = get_local_now(tz_name)
        day_str = target_date or now.strftime("%Y-%m-%d")
        win_start = new_start_time or now.strftime("%H:%M")
        win_end = work_end_time or self.db.get_setting("work_end", "22:00")
        lunch_start = self.db.get_setting("lunch_start", "12:00")
        lunch_end = self.db.get_setting("lunch_end", "13:30")

        with self.db.session() as conn:
            day_tasks = [
                dict(r)
                for r in conn.execute(
                    "SELECT * FROM tasks WHERE scheduled_date = ? AND deleted_at = '' ORDER BY start_time ASC, priority ASC",
                    (day_str,),
                ).fetchall()
            ]

        in_progress_tasks = [t for t in day_tasks if t["status"] == "in_progress"]
        todo_tasks = [t for t in day_tasks if t["status"] == "todo"]
        done_tasks = [t for t in day_tasks if t["status"] in ("done", "deferred_done", "interrupted")]
        locked_tasks = [t for t in todo_tasks if t["is_locked"]]
        movable_tasks = [t for t in todo_tasks if not t["is_locked"]]

        is_fresh_mode = not in_progress_tasks and not movable_tasks
        now_hm = now.strftime("%H:%M")
        tomorrow_str = (datetime.strptime(day_str, "%Y-%m-%d") + timedelta(days=1)).strftime("%Y-%m-%d")

        if is_fresh_mode:
            with self.db.session() as conn:
                active_goals = [
                    dict(r)
                    for r in conn.execute(
                        """
                        SELECT id, title, level, period_key, progress, description
                        FROM goals
                        WHERE status = 'active' AND is_draft = 0
                        ORDER BY updated_at DESC LIMIT 12
                        """
                    ).fetchall()
                ]
            system_prompt = f"""{self._get_persona()}

你正在处理用户的【AI 智能排程 · 新建今日日程清单】（目标日期：{day_str}，可用时间窗：{win_start}~{win_end}，系统当前时钟：{now_hm}）。

当前日期暂无可重排的待办或进行中日程，请根据用户输入的安排描述（`situation`），结合其活跃目标（`active_goals`）与已锁定事件（`locked_events`），直接规划一份可执行、时间块不重叠的今日日程清单：
1. 必须优先落实用户在 `situation` 中明确提到的所有事项、时间节点与约束；若用户描述较宽泛，可结合 `active_goals` 合理拆解 3–6 项具体可执行的时间块任务。
2. 所有新建任务写入 `new_tasks`（`kind: "planned"`，明确标注 `priority` 为 `P0`/`P1`/`P2`、具体 `start_time`/`end_time`、`duration_minutes` 与简洁可执行的 `description`）。
3. 严禁与 `locked_events` 时间重叠；尽量尊重午休 `{lunch_start}~{lunch_end}`，把高价值 P0 任务排在精力最佳时段。
4. 仅当用户明确说明某事项有固定不可移动时间（如会议/外出/预约）时才将 `is_locked` 设为 `true`，普通任务设 `false`。

请严格输出一个合法 JSON 对象：
{{
  "rationale": "用 1-2 句话说明今日日程的整体排布逻辑",
  "in_progress_updates": [],
  "new_tasks": [
    {{
      "title": "具体任务标题",
      "description": "简洁执行要点与预期产出",
      "priority": "P0/P1/P2",
      "start_time": "HH:MM",
      "end_time": "HH:MM",
      "duration_minutes": 60,
      "status": "todo",
      "is_locked": false,
      "kind": "planned",
      "note": "新建日程安排"
    }}
  ],
  "kept_tasks": [],
  "deferred_tasks": []
}}"""
            user_prompt = json.dumps(
                {
                    "situation": situation,
                    "target_date": day_str,
                    "current_reference_time": win_start,
                    "available_window": {"start": win_start, "end": win_end},
                    "lunch_break": {"start": lunch_start, "end": lunch_end},
                    "locked_events": locked_tasks,
                    "completed_or_interrupted_tasks": [
                        {"id": t["id"], "title": t["title"], "status": t["status"], "start_time": t["start_time"], "end_time": t["end_time"]}
                        for t in done_tasks
                    ],
                    "active_goals": active_goals,
                },
                ensure_ascii=False,
                indent=2,
            )
        else:
            system_prompt = f"""{self._get_persona()}

你正在处理用户的【状态感知 · 突发日程动态重排】（目标日期：{day_str}，当前参考时间：{win_start}，系统当前时钟：{now_hm}）。

核心铁律（必须严格遵守）：
1. **严格保护进行中任务（`in_progress_tasks`）**：
   - 进行中任务已经开始，**绝对不要随意改动它的 `start_time`**，也不要把它大幅推后或顺延！
   - 对进行中任务的变更必须写在 `in_progress_updates` 中。
2. **场景 A — 当前进行中任务提前结束**：
   - 若用户说当前进行的任务提前结束了，**仅修改该进行中任务的 `end_time` 为结束时间（如 `{win_start}`）并将 `new_status` 设为 `"done"`**；
   - 保持其原 `start_time` 不变；除非用户要求把后续任务整体提前，否则**不要打乱其他未来任务（`upcoming_tasks`）的原有时间**！
3. **场景 B — 未来某个任务时间调整**：
   - 若用户只调整了未来某个/某些未开始任务的时间，**保持 `in_progress_tasks` 原封不动**，只修改被调整的未来任务以及与之直接时间冲突的未来任务，其余无关任务保持原时间不变。
4. **场景 C — 当前插入紧急事务（打断进行中任务并拆分续做）**：
   - 若用户表示当前插入了紧急事务且此时有 `in_progress` 任务正在进行：
     a) 在 `in_progress_updates` 中将该进行中任务的 `end_time` 截断为紧急事务开始时间（保持原 `start_time` 不变），将 `new_status` 设为 `"interrupted"`（被打断），并在 `note` 说明“被紧急事务打断，未完成部分已拆分续做”；
     b) 在 `new_tasks` 中新增 **紧急事务**（`kind: "urgent"`, `priority: "P0"`, `is_locked: true`, `status: "in_progress"` 或 `"todo"`）；
     c) 在 `new_tasks` 中把原进行中任务**剩余未完成的部分**拆成一条新任务（`kind: "split_continuation"`, `title: "原任务名（续）"`, `split_from_task_id: 原任务id`, `priority` 继承原任务, `duration_minutes` = 原任务剩余未完成时长，排在紧急事务结束后继续推进！）；
     d) 仅顺延或微调因此发生时间冲突的后续未来任务。
5. **通用约束**：
   - 绝对不能移动 `locked_events`（已锁定事件）。
   - 优先保障 P0 任务在可用时间窗 `[{win_start}, {win_end}]` 内完成；尽量尊重午休 `{lunch_start}~{lunch_end}`；时间不够时果断将低优任务放入 `deferred_tasks`。

请严格输出一个合法 JSON 对象：
{{
  "rationale": "用 2-3 句话简明说明本次调整逻辑（是否修改了进行中任务、是否拆分续做、如何保障 P0）",
  "in_progress_updates": [
    {{
      "id": "原进行中任务id",
      "end_time": "HH:MM（提前结束填结束时间；被打断填截断时间；不变填原结束时间）",
      "new_status": "in_progress 或 done 或 interrupted",
      "description": "更新后的任务描述与执行要点（若内容/范围/阶段有变化请同步更新；未变动可保留原 description）",
      "note": "简短变更说明（如：提前结束 / 被紧急事务打断，已拆分剩余45分钟续做 / 保持不变）"
    }}
  ],
  "new_tasks": [
    {{
      "title": "新增紧急事务标题 或 原任务名（续）",
      "description": "执行要点（若为拆分续做请注明承接未完成部分）",
      "priority": "P0/P1/P2",
      "start_time": "HH:MM",
      "end_time": "HH:MM",
      "duration_minutes": 45,
      "status": "todo 或 in_progress",
      "is_locked": false,
      "kind": "urgent 或 split_continuation",
      "split_from_task_id": "若为拆分续做则填原进行中任务id，否则为空字符串",
      "note": "来源说明"
    }}
  ],
  "kept_tasks": [
    {{
      "id": "原未开始任务id",
      "title": "任务名",
      "description": "更新后的任务描述与执行要点（若用户情况描述涉及该日程内容变更、时长压缩或拆解重点，必须同步更新；未变动可保留原 description）",
      "priority": "P0/P1/P2",
      "start_time": "HH:MM",
      "end_time": "HH:MM",
      "duration_minutes": 60,
      "note": "调整说明（未变动可填 保持原时段）"
    }}
  ],
  "deferred_tasks": [
    {{
      "id": "原未开始任务id",
      "title": "任务名",
      "priority": "P1/P2",
      "defer_to_date": "{tomorrow_str}",
      "defer_reason": "简短原因"
    }}
  ]
}}"""

            user_prompt = json.dumps(
                {
                    "situation": situation,
                    "target_date": day_str,
                    "current_reference_time": win_start,
                    "available_window": {"start": win_start, "end": win_end},
                    "lunch_break": {"start": lunch_start, "end": lunch_end},
                    "in_progress_tasks": in_progress_tasks,
                    "locked_events": locked_tasks,
                    "upcoming_tasks": movable_tasks,
                    "completed_or_interrupted_tasks": [
                        {"id": t["id"], "title": t["title"], "status": t["status"], "start_time": t["start_time"], "end_time": t["end_time"]}
                        for t in done_tasks
                    ],
                },
                ensure_ascii=False,
                indent=2,
            )

        llm_res = await self.llm.chat(
            messages=[
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": user_prompt},
            ],
            role="reschedule",
            temperature=0.15,
            expect_json=True,
            provider_id=provider_id,
            allow_fallback=self._allow_model_fallback(),
        )

        parsed = extract_json_payload(llm_res.content)
        in_prog_by_id = {t["id"]: t for t in in_progress_tasks}
        movable_by_id = {t["id"]: t for t in movable_tasks}

        # 1. Process in_progress_updates (ALWAYS preserve original start_time!)
        pinned_in_progress: List[Dict[str, Any]] = []
        seen_in_prog = set()
        for ipu in parsed.get("in_progress_updates") or []:
            tid = ipu.get("id")
            if tid in in_prog_by_id and tid not in seen_in_prog:
                seen_in_prog.add(tid)
                orig = dict(in_prog_by_id[tid])
                orig["old_status"] = orig["status"]
                new_st = (ipu.get("new_status") or ipu.get("status") or "in_progress").strip()
                if new_st not in ("in_progress", "done", "interrupted"):
                    new_st = "in_progress"
                orig["status"] = new_st
                orig["new_status"] = new_st
                # Preserve start_time strictly; only allow end_time adjustment (> start_time)
                s_min = parse_hhmm(orig.get("start_time", ""))
                prop_end = (ipu.get("end_time") or orig.get("end_time") or "").strip()
                e_min = parse_hhmm(prop_end)
                if s_min is not None and e_min is not None and e_min > s_min:
                    orig["end_time"] = format_hhmm(e_min)
                    orig["duration_minutes"] = e_min - s_min
                if ipu.get("description") is not None and str(ipu.get("description")).strip():
                    orig["description"] = str(ipu.get("description")).strip()
                orig["note"] = ipu.get("note") or ""
                pinned_in_progress.append(orig)

        # Backwards compatibility: check if LLM placed an in_progress task inside kept_tasks
        for kt in parsed.get("kept_tasks") or []:
            tid = kt.get("id")
            if tid in in_prog_by_id and tid not in seen_in_prog:
                seen_in_prog.add(tid)
                orig = dict(in_prog_by_id[tid])
                orig["old_status"] = orig["status"]
                new_st = (kt.get("new_status") or kt.get("status") or "in_progress").strip()
                if new_st not in ("in_progress", "done", "interrupted"):
                    new_st = "in_progress"
                orig["status"] = new_st
                orig["new_status"] = new_st
                s_min = parse_hhmm(orig.get("start_time", ""))
                prop_end = (kt.get("end_time") or orig.get("end_time") or "").strip()
                e_min = parse_hhmm(prop_end)
                if s_min is not None and e_min is not None and e_min > s_min:
                    orig["end_time"] = format_hhmm(e_min)
                    orig["duration_minutes"] = e_min - s_min
                if kt.get("description") is not None and str(kt.get("description")).strip():
                    orig["description"] = str(kt.get("description")).strip()
                orig["note"] = kt.get("note") or ""
                pinned_in_progress.append(orig)

        # Any in_progress task untouched by LLM stays completely intact!
        for tid, orig in in_prog_by_id.items():
            if tid not in seen_in_prog:
                kept_ip = dict(orig)
                kept_ip["old_status"] = kept_ip["status"]
                kept_ip["new_status"] = kept_ip["status"]
                kept_ip["note"] = kept_ip.get("note") or "进行中保持不变"
                pinned_in_progress.append(kept_ip)

        # 2. Process new_tasks (urgent inserts + split continuations)
        locked_with_urgent: List[Dict[str, Any]] = [dict(t) for t in locked_tasks]
        llm_kept: List[Dict[str, Any]] = []
        for idx, nt in enumerate(parsed.get("new_tasks") or []):
            nt_title = str(nt.get("title") or "").strip()
            if not nt_title:
                continue
            default_prio = "P1" if is_fresh_mode else "P0"
            nt_prio = str(nt.get("priority") or default_prio).strip()
            if nt_prio not in ("P0", "P1", "P2"):
                nt_prio = default_prio
            nt_st = str(nt.get("status") or "todo").strip()
            if nt_st not in ("todo", "in_progress"):
                nt_st = "todo"
            nt_s = str(nt.get("start_time") or "").strip()
            nt_e = str(nt.get("end_time") or "").strip()
            nt_dur = max(10, int(nt.get("duration_minutes") or 30))
            s_m = parse_hhmm(nt_s)
            e_m = parse_hhmm(nt_e)
            if s_m is not None and e_m is not None and e_m > s_m:
                nt_dur = e_m - s_m
            elif s_m is not None and e_m is None:
                nt_e = format_hhmm(s_m + nt_dur)
            default_kind = "planned" if is_fresh_mode else ("split_continuation" if nt.get("split_from_task_id") else "urgent")
            kind = str(nt.get("kind") or default_kind).strip()
            default_note = (
                "AI 智能排程新建"
                if kind == "planned"
                else ("紧急插入事务" if kind == "urgent" else "被打断任务拆分续做")
            )
            new_item = {
                "temp_id": f"new_{idx + 1}",
                "is_new": True,
                "kind": kind,
                "split_from_task_id": str(nt.get("split_from_task_id") or "").strip(),
                "title": nt_title,
                "description": str(nt.get("description") or "").strip(),
                "priority": nt_prio,
                "scheduled_date": day_str,
                "start_time": nt_s,
                "end_time": nt_e,
                "duration_minutes": nt_dur,
                "status": nt_st,
                "is_locked": bool(nt.get("is_locked") or (kind == "urgent" and not is_fresh_mode)),
                "note": str(nt.get("note") or default_note).strip(),
            }
            if new_item["is_locked"] and nt_s and nt_e:
                locked_with_urgent.append(new_item)
            else:
                llm_kept.append(new_item)

        # 3. Process future movable todo tasks
        llm_deferred: List[Dict[str, Any]] = []
        seen_ids = set()

        for kt in parsed.get("kept_tasks") or []:
            tid = kt.get("id")
            if tid in movable_by_id and tid not in seen_ids:
                seen_ids.add(tid)
                merged = dict(movable_by_id[tid])
                merged["start_time"] = kt.get("start_time") or merged["start_time"]
                merged["end_time"] = kt.get("end_time") or merged["end_time"]
                merged["duration_minutes"] = int(kt.get("duration_minutes") or merged["duration_minutes"])
                if kt.get("description") is not None and str(kt.get("description")).strip():
                    merged["description"] = str(kt.get("description")).strip()
                merged["note"] = kt.get("note") or ""
                llm_kept.append(merged)

        for dt in parsed.get("deferred_tasks") or []:
            tid = dt.get("id")
            if tid in movable_by_id and tid not in seen_ids:
                seen_ids.add(tid)
                merged = dict(movable_by_id[tid])
                merged["action"] = "defer"
                merged["defer_to_date"] = dt.get("defer_to_date") or tomorrow_str
                merged["defer_reason"] = dt.get("defer_reason") or situation
                if dt.get("description") is not None and str(dt.get("description")).strip():
                    merged["description"] = str(dt.get("description")).strip()
                llm_deferred.append(merged)

        # Safety check: any movable task omitted by LLM is preserved at its original slot
        for tid, orig in movable_by_id.items():
            if tid not in seen_ids:
                llm_kept.append(dict(orig))

        validated_all, overflow_deferred, warnings = validate_and_fix_schedule(
            kept_tasks=llm_kept,
            locked_tasks=locked_with_urgent,
            window_start=win_start,
            window_end=win_end,
            lunch_start=lunch_start,
            lunch_end=lunch_end,
            target_date=day_str,
            pinned_tasks=pinned_in_progress,
        )

        validated_existing: List[Dict[str, Any]] = []
        validated_new: List[Dict[str, Any]] = []
        for item in validated_all:
            if item.get("is_new"):
                validated_new.append(item)
            else:
                validated_existing.append(item)

        for ov in overflow_deferred:
            if ov.get("is_new"):
                # Split continuation overflowing today -> keep as new task deferred to tomorrow
                ov["scheduled_date"] = tomorrow_str
                ov["start_time"] = ""
                ov["end_time"] = ""
                ov["note"] = (ov.get("note") or "") + f"（今日时间不足，安排至 {tomorrow_str}）"
                validated_new.append(ov)
            else:
                ov["defer_to_date"] = tomorrow_str
                llm_deferred.append(ov)

        return {
            "mode": "create" if is_fresh_mode else "reschedule",
            "target_date": day_str,
            "situation": situation,
            "window_start": win_start,
            "window_end": win_end,
            "rationale": parsed.get("rationale")
            or ("已根据你的需求与目标生成今日日程清单。" if is_fresh_mode else "已结合进行中任务状态完成动态重排，优先保障 P0 任务。"),
            "before_tasks": day_tasks,
            "after_tasks": validated_existing,
            "new_tasks": validated_new,
            "deferred_tasks": llm_deferred,
            "done_tasks": done_tasks,
            "warnings": warnings,
            "model_used": llm_res.model_used,
        }

    def apply_reschedule(
        self,
        after_tasks: List[Dict[str, Any]],
        deferred_tasks: List[Dict[str, Any]],
        new_tasks: Optional[List[Dict[str, Any]]] = None,
        *,
        deleted_tasks: Optional[List[Dict[str, Any]]] = None,
        job_id: Optional[str] = None,
        target_date: Optional[str] = None,
        situation: Optional[str] = None,
        window_start: Optional[str] = None,
        window_end: Optional[str] = None,
        model_used: Optional[str] = None,
    ) -> List[str]:
        now_iso = utc_now_iso()
        affected_ids: List[str] = []
        ntf_cfg = self.db.get_setting("notification_config", {}) or {}
        default_rem_mins = ntf_cfg.get("default_remind_before_minutes", 15)
        tz_name = self.db.get_setting("timezone", "Asia/Shanghai")
        resolved_date = (target_date or "").strip()
        resolved_sit = (situation or "").strip()
        resolved_ws = (window_start or "").strip()
        resolved_we = (window_end or "").strip()
        resolved_model = (model_used or "").strip()
        new_list = list(new_tasks or [])
        del_list = list(deleted_tasks or [])

        with self.db.session() as conn:
            if job_id:
                jrow = conn.execute(
                    "SELECT target_date, situation, new_start_time, work_end_time, model_used, proposal_json FROM reschedule_jobs WHERE id = ?",
                    (job_id,),
                ).fetchone()
                if jrow:
                    try:
                        jprop = json.loads(jrow["proposal_json"] or "{}")
                    except Exception:
                        jprop = {}
                    resolved_date = resolved_date or jrow["target_date"] or jprop.get("target_date") or ""
                    resolved_sit = resolved_sit or jrow["situation"] or jprop.get("situation") or ""
                    resolved_ws = resolved_ws or jprop.get("window_start") or jrow["new_start_time"] or ""
                    resolved_we = resolved_we or jprop.get("window_end") or jrow["work_end_time"] or ""
                    resolved_model = resolved_model or jrow["model_used"] or jprop.get("model_used") or ""

            for t in after_tasks:
                tid = t.get("id")
                if not tid:
                    continue
                s_time = (t.get("start_time") or "").strip()
                e_time = (t.get("end_time") or "").strip()
                dur = int(t.get("duration_minutes") or 30)
                if s_time and e_time and ":" in s_time and ":" in e_time:
                    try:
                        sh, sm = map(int, s_time.split(":"))
                        eh, em = map(int, e_time.split(":"))
                        diff = (eh * 60 + em) - (sh * 60 + sm)
                        if diff > 0:
                            dur = diff
                    except ValueError:
                        pass
                new_date = t.get("scheduled_date", "")
                new_status = (t.get("new_status") or t.get("status") or "").strip()
                valid_statuses = ("todo", "in_progress", "interrupted", "done", "deferred_done", "deferred", "cancelled")
                existing_row = conn.execute(
                    "SELECT remind_before_minutes, status FROM tasks WHERE id = ?", (tid,)
                ).fetchone()
                if not existing_row:
                    continue
                eff_status = new_status if new_status in valid_statuses else existing_row["status"]

                remind_update_sql = ""
                remind_params: List[Any] = []
                if existing_row["remind_before_minutes"] is not None and new_date and eff_status in ("todo", "in_progress"):
                    try:
                        anchor = datetime.strptime(f"{new_date} {s_time or '09:00'}", "%Y-%m-%d %H:%M")
                        new_remind = (anchor - timedelta(minutes=int(existing_row["remind_before_minutes"]))).strftime(
                            "%Y-%m-%d %H:%M"
                        )
                        remind_update_sql = ", remind_at = ?, reminder_sent_at = ''"
                        remind_params = [new_remind]
                    except ValueError:
                        pass
                progress_sql = ""
                progress_params: List[Any] = []
                if t.get("progress_note") is not None and str(t.get("progress_note")).strip():
                    progress_sql = ", progress_note = ?"
                    progress_params = [str(t.get("progress_note")).strip()]
                desc_sql = ""
                desc_params: List[Any] = []
                if "description" in t and t.get("description") is not None:
                    desc_sql = ", description = ?"
                    desc_params = [str(t.get("description")).strip()]
                conn.execute(
                    f"""
                    UPDATE tasks
                    SET scheduled_date = ?, start_time = ?, end_time = ?, duration_minutes = ?, status = ?{remind_update_sql}{progress_sql}{desc_sql}, updated_at = ?
                    WHERE id = ?
                    """,
                    [new_date, s_time, e_time, dur, eff_status]
                    + remind_params
                    + progress_params
                    + desc_params
                    + [now_iso, tid],
                )
                affected_ids.append(tid)

            for nt in new_tasks or []:
                nt_title = str(nt.get("title") or "").strip()
                if not nt_title:
                    continue
                nt_prio = str(nt.get("priority") or "P0").strip()
                if nt_prio not in ("P0", "P1", "P2"):
                    nt_prio = "P0"
                nt_status = str(nt.get("status") or "todo").strip()
                if nt_status not in ("todo", "in_progress", "interrupted", "done", "deferred_done", "deferred", "cancelled"):
                    nt_status = "todo"
                s_time = str(nt.get("start_time") or "").strip()
                e_time = str(nt.get("end_time") or "").strip()
                dur = max(10, int(nt.get("duration_minutes") or 30))
                if s_time and e_time and ":" in s_time and ":" in e_time:
                    try:
                        sh, sm = map(int, s_time.split(":"))
                        eh, em = map(int, e_time.split(":"))
                        diff = (eh * 60 + em) - (sh * 60 + sm)
                        if diff > 0:
                            dur = diff
                    except ValueError:
                        pass
                sched_date = str(nt.get("scheduled_date") or "").strip()
                # Inherit goal_id if split from an existing task
                goal_id = nt.get("goal_id") or None
                split_from = str(nt.get("split_from_task_id") or "").strip()
                if not goal_id and split_from:
                    parent_row = conn.execute("SELECT goal_id FROM tasks WHERE id = ?", (split_from,)).fetchone()
                    if parent_row:
                        goal_id = parent_row["goal_id"]
                rem_mins: Optional[int] = None
                rem_at = ""
                if sched_date and s_time and default_rem_mins is not None and int(default_rem_mins) >= 0:
                    rem_mins = int(default_rem_mins)
                    try:
                        anchor = datetime.strptime(f"{sched_date} {s_time}", "%Y-%m-%d %H:%M")
                        rem_at = (anchor - timedelta(minutes=rem_mins)).strftime("%Y-%m-%d %H:%M")
                    except ValueError:
                        rem_mins, rem_at = None, ""
                new_tid = new_id("tsk")
                conn.execute(
                    """
                    INSERT INTO tasks (
                        id, title, description, priority, plan_level, scheduled_date, start_time, end_time,
                        duration_minutes, remind_before_minutes, remind_at, reminder_sent_at,
                        status, is_locked, defer_reason, goal_id, notion_page_id, created_at, updated_at
                    )
                    VALUES (?, ?, ?, ?, 'day', ?, ?, ?, ?, ?, ?, '', ?, ?, '', ?, '', ?, ?)
                    """,
                    (
                        new_tid,
                        nt_title,
                        str(nt.get("description") or nt.get("note") or "").strip(),
                        nt_prio,
                        sched_date,
                        s_time,
                        e_time,
                        dur,
                        rem_mins,
                        rem_at,
                        nt_status,
                        1 if nt.get("is_locked") else 0,
                        goal_id,
                        now_iso,
                        now_iso,
                    ),
                )
                affected_ids.append(new_tid)

            for dt in deferred_tasks:
                tid = dt.get("id")
                if not tid:
                    continue
                new_date = dt.get("defer_to_date") or dt.get("scheduled_date") or ""
                reason = dt.get("defer_reason") or "动态重排顺延"
                p_note = str(dt.get("progress_note") or "").strip()
                extra_sql = ""
                extra_params: List[Any] = []
                if p_note:
                    extra_sql += ", progress_note = ?"
                    extra_params.append(p_note)
                if "description" in dt and dt.get("description") is not None:
                    extra_sql += ", description = ?"
                    extra_params.append(str(dt.get("description")).strip())
                conn.execute(
                    f"""
                    UPDATE tasks
                    SET scheduled_date = ?, start_time = '', end_time = '', status = 'deferred', defer_reason = ?{extra_sql}, updated_at = ?
                    WHERE id = ?
                    """,
                    [new_date, reason] + extra_params + [now_iso, tid],
                )
                affected_ids.append(tid)

            deleted_records: List[Dict[str, str]] = []
            for del_item in del_list:
                del_reason = str(del_item.get("delete_reason") or "").strip()
                if not del_reason:
                    continue
                del_tid = str(del_item.get("id") or "").strip()
                del_title = str(del_item.get("title") or "").strip()
                if del_tid:
                    existing_del = conn.execute("SELECT title FROM tasks WHERE id = ?", (del_tid,)).fetchone()
                    if existing_del:
                        del_title = del_title or existing_del["title"]
                        conn.execute(
                            """
                            UPDATE tasks
                            SET status = 'cancelled', defer_reason = ?, start_time = '', end_time = '', remind_at = '', updated_at = ?
                            WHERE id = ?
                            """,
                            (f"重排删除：{del_reason}", now_iso, del_tid),
                        )
                deleted_records.append(
                    {
                        "id": del_tid,
                        "title": del_title or "未命名日程",
                        "delete_reason": del_reason,
                    }
                )

            # Record structured reschedule dataset event in `reschedule_events`
            if affected_ids or deferred_tasks or new_list or deleted_records:
                if not resolved_date:
                    for item in list(after_tasks) + list(new_list) + list(deferred_tasks) + list(del_list):
                        d_cand = (item.get("scheduled_date") or "").strip()
                        if d_cand:
                            resolved_date = d_cand
                            break
                if not resolved_date:
                    resolved_date = get_local_now(tz_name).strftime("%Y-%m-%d")
                if not resolved_sit:
                    reasons = [str(d.get("defer_reason") or "").strip() for d in deferred_tasks if d.get("defer_reason")]
                    if not reasons and deleted_records:
                        reasons = [f"删除日程：{d['title']}（{d['delete_reason']}）" for d in deleted_records]
                    resolved_sit = reasons[0] if reasons else "动态重排调整日程"

                urgent_cnt = sum(1 for x in new_list if (x.get("kind") or "") == "urgent")
                split_cnt = sum(1 for x in new_list if (x.get("kind") or "") != "urgent")
                int_cnt = sum(1 for x in after_tasks if (x.get("new_status") or x.get("status")) == "interrupted")
                early_cnt = sum(
                    1
                    for x in after_tasks
                    if (x.get("new_status") or x.get("status")) == "done" and (x.get("old_status") or "") == "in_progress"
                )
                category = classify_reschedule_event(resolved_sit, after_tasks, new_list)
                conn.execute(
                    """
                    INSERT INTO reschedule_events (
                        id, job_id, target_date, situation, category, window_start, window_end,
                        kept_count, deferred_count, new_urgent_count, split_continuation_count,
                        interrupted_count, early_finished_count, deleted_count, affected_task_ids_json,
                        deferred_titles_json, new_titles_json, deleted_tasks_json, model_used, created_at
                    )
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        new_id("rse"),
                        str(job_id or ""),
                        resolved_date,
                        resolved_sit[:500],
                        category,
                        resolved_ws,
                        resolved_we,
                        len(after_tasks),
                        len(deferred_tasks),
                        urgent_cnt,
                        split_cnt,
                        int_cnt,
                        early_cnt,
                        len(deleted_records),
                        json.dumps(affected_ids, ensure_ascii=False),
                        json.dumps([str(x.get("title") or "") for x in deferred_tasks if x.get("title")], ensure_ascii=False),
                        json.dumps([str(x.get("title") or "") for x in new_list if x.get("title")], ensure_ascii=False),
                        json.dumps(deleted_records, ensure_ascii=False),
                        resolved_model,
                        now_iso,
                    ),
                )
        return affected_ids

    def get_reschedule_analytics(
        self,
        start_date: Optional[str] = None,
        end_date: Optional[str] = None,
        limit: int = 20,
    ) -> Dict[str, Any]:
        clauses: List[str] = []
        params: List[Any] = []
        if start_date:
            clauses.append("target_date >= ?")
            params.append(start_date)
        if end_date:
            clauses.append("target_date <= ?")
            params.append(end_date)
        where_sql = f"WHERE {' AND '.join(clauses)}" if clauses else ""

        with self.db.session() as conn:
            rows = [
                dict(r)
                for r in conn.execute(
                    f"SELECT * FROM reschedule_events {where_sql} ORDER BY target_date DESC, created_at DESC",
                    params,
                ).fetchall()
            ]

        cat_counts: Dict[str, int] = {}
        total_affected = 0
        total_deferred = 0
        total_urgent = 0
        total_split = 0
        total_interrupted = 0
        total_early = 0
        total_deleted = 0
        daily_counts: Dict[str, int] = {}
        events_out: List[Dict[str, Any]] = []

        for r in rows:
            cat = r.get("category") or "manual_adjust"
            cat_cn = RESCHEDULE_CATEGORY_CN.get(cat, "常规动态重排")
            cat_counts[cat_cn] = cat_counts.get(cat_cn, 0) + 1
            try:
                aff_ids = json.loads(r.get("affected_task_ids_json") or "[]")
            except Exception:
                aff_ids = []
            try:
                def_titles = json.loads(r.get("deferred_titles_json") or "[]")
            except Exception:
                def_titles = []
            try:
                new_titles = json.loads(r.get("new_titles_json") or "[]")
            except Exception:
                new_titles = []
            try:
                del_tasks_list = json.loads(r.get("deleted_tasks_json") or "[]")
            except Exception:
                del_tasks_list = []

            total_affected += len(aff_ids) or (int(r.get("kept_count") or 0) + int(r.get("deferred_count") or 0))
            total_deferred += int(r.get("deferred_count") or 0)
            total_urgent += int(r.get("new_urgent_count") or 0)
            total_split += int(r.get("split_continuation_count") or 0)
            total_interrupted += int(r.get("interrupted_count") or 0)
            total_early += int(r.get("early_finished_count") or 0)
            total_deleted += int(r.get("deleted_count") or len(del_tasks_list))
            dkey = r.get("target_date") or ""
            if dkey:
                daily_counts[dkey] = daily_counts.get(dkey, 0) + 1

            if len(events_out) < limit:
                events_out.append(
                    {
                        "id": r["id"],
                        "job_id": r.get("job_id", ""),
                        "target_date": dkey,
                        "situation": r.get("situation", ""),
                        "category": cat,
                        "category_cn": cat_cn,
                        "window_start": r.get("window_start", ""),
                        "window_end": r.get("window_end", ""),
                        "kept_count": int(r.get("kept_count") or 0),
                        "deferred_count": int(r.get("deferred_count") or 0),
                        "new_urgent_count": int(r.get("new_urgent_count") or 0),
                        "split_continuation_count": int(r.get("split_continuation_count") or 0),
                        "interrupted_count": int(r.get("interrupted_count") or 0),
                        "early_finished_count": int(r.get("early_finished_count") or 0),
                        "deleted_count": int(r.get("deleted_count") or len(del_tasks_list)),
                        "deferred_titles": def_titles,
                        "new_titles": new_titles,
                        "deleted_tasks": del_tasks_list,
                        "model_used": r.get("model_used", ""),
                        "created_at": r.get("created_at", ""),
                    }
                )

        return {
            "date_range": {"start": start_date or "", "end": end_date or ""},
            "total_events": len(rows),
            "total_affected_tasks": total_affected,
            "total_deferred_by_reschedule": total_deferred,
            "total_urgent_inserted": total_urgent,
            "total_split_continuations": total_split,
            "total_interrupted": total_interrupted,
            "total_early_finished": total_early,
            "total_deleted_by_reschedule": total_deleted,
            "category_breakdown": cat_counts,
            "daily_counts": daily_counts,
            "events": events_out,
        }

    def _set_reschedule_job_state(
        self,
        job_id: str,
        *,
        status: str,
        progress: int,
        step: str,
        error: str = "",
        model_used: Optional[str] = None,
        proposal: Optional[Dict[str, Any]] = None,
    ) -> None:
        fields: Dict[str, Any] = {
            "status": status,
            "progress": max(0, min(100, progress)),
            "step": step,
            "error": error,
            "updated_at": utc_now_iso(),
        }
        if model_used is not None:
            fields["model_used"] = model_used
        if proposal is not None:
            fields["proposal_json"] = json.dumps(proposal, ensure_ascii=False)
        set_sql = ", ".join(f"{k} = ?" for k in fields.keys())
        with self.db.session() as conn:
            conn.execute(f"UPDATE reschedule_jobs SET {set_sql} WHERE id = ?", list(fields.values()) + [job_id])

    @staticmethod
    def _inflate_reschedule_job(row: Dict[str, Any]) -> Dict[str, Any]:
        item = dict(row)
        raw = item.pop("proposal_json", "{}") or "{}"
        try:
            proposal = json.loads(raw) if raw else {}
        except json.JSONDecodeError:
            proposal = {}
        item["proposal"] = proposal if isinstance(proposal, dict) else {}
        return item

    def list_reschedule_jobs(self, target_date: Optional[str] = None, limit: int = 20) -> List[Dict[str, Any]]:
        with self.db.session() as conn:
            if target_date:
                rows = conn.execute(
                    """
                    SELECT * FROM reschedule_jobs
                    WHERE target_date = ?
                    ORDER BY created_at DESC
                    LIMIT ?
                    """,
                    (target_date.strip(), limit),
                ).fetchall()
            else:
                rows = conn.execute(
                    """
                    SELECT * FROM reschedule_jobs
                    ORDER BY CASE WHEN status IN ('pending', 'running') THEN 0 ELSE 1 END, created_at DESC
                    LIMIT ?
                    """,
                    (limit,),
                ).fetchall()
        return [self._inflate_reschedule_job(dict(r)) for r in rows]

    def get_reschedule_job(self, job_id: str) -> Optional[Dict[str, Any]]:
        with self.db.session() as conn:
            row = conn.execute("SELECT * FROM reschedule_jobs WHERE id = ?", (job_id,)).fetchone()
        return self._inflate_reschedule_job(dict(row)) if row else None

    async def run_reschedule_job(
        self,
        job_id: str,
        situation: str,
        target_date: str,
        new_start_time: Optional[str] = None,
        work_end_time: Optional[str] = None,
        provider_id: Optional[str] = None,
    ) -> None:
        """Async background worker for generating a tracked reschedule proposal without losing or mixing runs."""
        from backend.services.notifier import notifier

        try:
            self._set_reschedule_job_state(
                job_id,
                status="running",
                progress=25,
                step=f"正在读取 {target_date} 当日日程、P0 优先级与已锁定事件…",
            )
            self._set_reschedule_job_state(
                job_id,
                status="running",
                progress=50,
                step="正在调用 AI 计算动态重排方案（优先保障 P0 与锁定事件）…",
            )
            proposal = await self.propose_reschedule(
                situation=situation,
                target_date=target_date,
                new_start_time=new_start_time,
                work_end_time=work_end_time,
                provider_id=provider_id,
            )
            after_cnt = len(proposal.get("after_tasks") or [])
            new_cnt = len(proposal.get("new_tasks") or [])
            defer_cnt = len(proposal.get("deferred_tasks") or [])
            new_part = f"、新增/拆分 {new_cnt} 项" if new_cnt else ""
            self._set_reschedule_job_state(
                job_id,
                status="done",
                progress=100,
                step=f"方案已生成（调整/保留 {after_cnt} 项{new_part}、顺延 {defer_cnt} 项），可点击查看并决定是否采纳",
                model_used=proposal.get("model_used", ""),
                proposal=proposal,
            )
            await notifier.notify(
                title=f"Clotho：动态重排方案已生成（{target_date}）",
                body=f"场景「{situation[:32]}」重排就绪：保留 {after_cnt} 项{new_part}、顺延 {defer_cnt} 项，请在「日程安排」选择是否采纳。",
                url="/#today",
            )
        except Exception as exc:
            err_msg = str(exc)
            self._set_reschedule_job_state(
                job_id,
                status="failed",
                progress=0,
                step="重排方案生成失败，请查看报错",
                error=err_msg,
            )
            try:
                await notifier.notify(
                    title=f"Clotho：动态重排方案生成失败（{target_date}）",
                    body=f"场景「{situation[:32]}」失败：{err_msg[:120]}",
                    url="/#today",
                )
            except Exception:
                pass

    def compute_dashboard_metrics(self, level: str = "week", period_key: Optional[str] = None) -> Dict[str, Any]:
        tz_name = self.db.get_setting("timezone", "Asia/Shanghai")
        now = get_local_now(tz_name)
        resolved_period = period_key or current_period_key(level, now)
        start_d, end_d = period_date_range(level, resolved_period)

        with self.db.session() as conn:
            tasks = [
                dict(r)
                for r in conn.execute(
                    "SELECT * FROM tasks WHERE scheduled_date >= ? AND scheduled_date <= ? AND deleted_at = '' ORDER BY scheduled_date ASC, start_time ASC",
                    (start_d, end_d),
                ).fetchall()
            ]
            if level == "day":
                goals = [
                    dict(r)
                    for r in conn.execute(
                        "SELECT * FROM goals WHERE status = 'active' ORDER BY level ASC, updated_at DESC LIMIT 12"
                    ).fetchall()
                ]
            else:
                goals = [
                    dict(r)
                    for r in conn.execute(
                        "SELECT * FROM goals WHERE level = ? AND period_key = ? ORDER BY created_at ASC",
                        (level, resolved_period),
                    ).fetchall()
                ]
                if not goals:
                    goals = [
                        dict(r)
                        for r in conn.execute(
                            "SELECT * FROM goals WHERE status = 'active' ORDER BY level ASC, updated_at DESC LIMIT 12"
                        ).fetchall()
                    ]

        active_pool = [t for t in tasks if t["status"] != "cancelled"]
        total = len(active_pool)
        done = [t for t in active_pool if t["status"] in ("done", "deferred_done")]
        deferred_done = [t for t in active_pool if t["status"] == "deferred_done"]
        deferred = [t for t in active_pool if t["status"] == "deferred"]
        p0_all = [t for t in active_pool if t["priority"] == "P0"]
        p0_done = [t for t in p0_all if t["status"] in ("done", "deferred_done")]

        completion_rate = round((len(done) / total) * 100, 1) if total else 0.0
        p0_rate = round((len(p0_done) / len(p0_all)) * 100, 1) if p0_all else 0.0
        focus_minutes = sum(int(t["duration_minutes"] or 0) for t in done)

        # Daily trend buckets
        trend_map: Dict[str, Dict[str, int]] = {}
        for t in active_pool:
            dkey = t["scheduled_date"]
            if dkey not in trend_map:
                trend_map[dkey] = {"total": 0, "done": 0, "p0_done": 0}
            trend_map[dkey]["total"] += 1
            if t["status"] in ("done", "deferred_done"):
                trend_map[dkey]["done"] += 1
                if t["priority"] == "P0":
                    trend_map[dkey]["p0_done"] += 1

        trend = [
            {"date": k, "total": v["total"], "done": v["done"], "p0_done": v["p0_done"]}
            for k, v in sorted(trend_map.items())
        ]

        defer_reasons: Dict[str, int] = {}
        for t in deferred:
            reason = (t.get("defer_reason") or "未填写原因").strip()
            defer_reasons[reason] = defer_reasons.get(reason, 0) + 1

        priority_breakdown = {
            p: {
                "total": len([t for t in active_pool if t["priority"] == p]),
                "done": len([t for t in done if t["priority"] == p]),
            }
            for p in ("P0", "P1", "P2")
        }

        reschedule_analytics = self.get_reschedule_analytics(start_date=start_d, end_date=end_d, limit=25)

        return {
            "level": level,
            "period_key": resolved_period,
            "date_range": {"start": start_d, "end": end_d},
            "total_tasks": total,
            "completed_tasks": len(done),
            "deferred_done_tasks": len(deferred_done),
            "deferred_tasks": len(deferred),
            "completion_rate": completion_rate,
            "p0_total": len(p0_all),
            "p0_completed": len(p0_done),
            "p0_rate": p0_rate,
            "focus_minutes": focus_minutes,
            "priority_breakdown": priority_breakdown,
            "trend": trend,
            "defer_reasons": defer_reasons,
            "reschedule_analytics": reschedule_analytics,
            "goals": goals,
            "tasks": tasks,
        }

    async def generate_period_review(
        self,
        level: str,
        period_key: Optional[str] = None,
        provider_id: Optional[str] = None,
    ) -> Dict[str, Any]:
        if level not in ("week", "month", "year"):
            raise ValueError("复盘层级仅支持 week / month / year。")
        metrics = self.compute_dashboard_metrics(level=level, period_key=period_key)
        resolved_period = metrics["period_key"]
        level_cn = {"week": "周度", "month": "月度", "year": "年度"}[level]

        # Load active formal OKRs and their KRs for review evaluation & write-back
        with self.db.session() as conn:
            active_okrs = [
                dict(r)
                for r in conn.execute(
                    "SELECT id, title, level, period_key, progress, status FROM goals WHERE deleted_at = '' AND is_draft = 0 AND status = 'active' ORDER BY level ASC, period_key DESC LIMIT 25"
                ).fetchall()
            ]
            okr_ids = [g["id"] for g in active_okrs]
            kr_by_id: Dict[str, Dict[str, Any]] = {}
            kr_by_goal: Dict[str, List[Dict[str, Any]]] = {}
            if okr_ids:
                placeholders = ",".join("?" for _ in okr_ids)
                for kr in conn.execute(
                    f"SELECT * FROM key_results WHERE goal_id IN ({placeholders}) ORDER BY sort_order ASC",
                    okr_ids,
                ).fetchall():
                    kr_d = dict(kr)
                    kr_by_id[kr_d["id"]] = kr_d
                    kr_by_goal.setdefault(kr_d["goal_id"], []).append(kr_d)
            for g in active_okrs:
                g["key_results"] = kr_by_goal.get(g["id"], [])

        system_prompt = f"""你是一位极度克制、数据导向的客观复盘分析器。
你正在生成【{level_cn}复盘总结】（周期：{resolved_period}），并依据本周期各项日程的**实际执行结果与进展记录（`progress_note`）**客观复盘并回写 OKR/KR 进度。

严格写作纪律（必须遵守）：
1. **零废话**：严禁任何鸡汤、表扬、鼓励、情绪形容词、套话、说教或重复性背景铺垫。
2. **纯客观事实（以 `progress_note` 为核心依据）**：
   - 每个日程的 `progress_note`（用户填写的完成结果、阶段性产出、中断/延期进展）是最直接的一手事实输入；复盘内容与 OKR 评估必须优先引用和归纳其中的具体产出与量化进展。
   - 仅输出精确数据、已验证的完成/阶段性产出、具体中断或顺延阻塞事实与可核查的进度变化。
3. **表格格式规范**：Markdown 表格每行严格以 `|` 开头和结尾，分隔行用 `| --- | --- |`，单元格内禁止换行符。

请严格输出一个合法 JSON 对象：
{{
  "markdown": "精炼客观的中文 Markdown 复盘报告，严格包含以下 5 个紧凑小节：\\n## 一、核心数据\\n（1 张 Markdown 表格：指标 | 数值，含任务总数、已完成、总完成率、P0 达成率、专注时长、中断数、顺延数、动态重排次数、紧急插队数）\\n## 二、已完成事项与进展\\n（按优先级列出客观完成的事实清单，结合 `progress_note` 写出关键产出，每条 ≤ 1 句，不加评价）\\n## 三、未完成、顺延与动态重排记录\\n（1. Markdown 表格：任务 | 状态 | 优先级 | 进展与归因，整合 `interrupted_items` 与 `deferred_items`；2. 客观汇总 `reschedule_analytics` 中的本周期动态重排次数、主要触发类别、紧急插队/拆分续做情况与受影响日程；若均无则写「无」）\\n## 四、OKR 进度评估\\n（Markdown 表格：关键结果 | 权重 | 原进度 | 新进度 | 客观依据，明确引用相关日程的 `progress_note` 事实）\\n## 五、下周期可执行调整\\n（结合动态重排高频诱因与未闭环项，仅列 2–3 条具体动作，每条 ≤ 28 字）",
  "brief_30s": {{
    "best_win": "本周期做得最好的 1 件事（客观事实，≤ 36 字）",
    "main_blocker": "拖慢节奏的 1 个主要原因（客观事实，≤ 36 字；无则写无明显阻滞）",
    "next_tiny_action": "下周期只需改动的 1 个具体小动作（≤ 36 字）"
  }},
  "kr_updates": [
    {{
      "kr_id": "原 KR 的 id（必须来自输入的 key_results）",
      "new_current_value": 2,
      "new_progress": 50,
      "evidence": "客观事实依据（引用关键日程进展，≤ 30 字）"
    }}
  ],
  "goal_updates": [
    {{
      "goal_id": "仅针对没有拆解 KR 的旧目标 id",
      "new_progress": 40,
      "evidence": "客观依据"
    }}
  ]
}}

原则：
1. 若某条 KR 在本周期没有已完成任务或带有明确量化进展的 `progress_note` 作为支撑证据，不要虚报进度（保持原值或省略）。
2. 若被打断（`interrupted_items`）或延期（`deferred_items`）的日程在 `progress_note` 中记录了明确的阶段性实质成果，可客观计入对应的阶段进度，并在 `evidence` 中注明。
3. `new_progress` 必须为 0–100 的整数；若目标有定量 `target_value`，`new_current_value` 与 `new_progress` 需一致。"""

        interrupted_tasks_list = [t for t in metrics["tasks"] if t["status"] == "interrupted"]
        compact_metrics = {
            "period_key": resolved_period,
            "date_range": metrics["date_range"],
            "total_tasks": metrics["total_tasks"],
            "completed_tasks": metrics["completed_tasks"],
            "deferred_done_tasks": metrics.get("deferred_done_tasks", 0),
            "interrupted_tasks": len(interrupted_tasks_list),
            "deferred_tasks": metrics["deferred_tasks"],
            "completion_rate": metrics["completion_rate"],
            "p0_total": metrics["p0_total"],
            "p0_completed": metrics["p0_completed"],
            "p0_rate": metrics["p0_rate"],
            "focus_minutes": metrics["focus_minutes"],
            "defer_reasons": metrics["defer_reasons"],
            "reschedule_analytics": metrics.get("reschedule_analytics", {}),
            "active_okrs": active_okrs,
            "completed_tasks_detail": [
                {
                    "title": t["title"],
                    "priority": t["priority"],
                    "status": t["status"],
                    "goal_id": t.get("goal_id"),
                    "scheduled_date": t.get("scheduled_date", ""),
                    "description": t.get("description", ""),
                    "defer_reason": t.get("defer_reason", ""),
                    "progress_note": t.get("progress_note", ""),
                    "completed_at": t.get("completed_at", ""),
                }
                for t in metrics["tasks"]
                if t["status"] in ("done", "deferred_done")
            ][:35],
            "interrupted_items": [
                {
                    "title": t["title"],
                    "priority": t["priority"],
                    "goal_id": t.get("goal_id"),
                    "scheduled_date": t.get("scheduled_date", ""),
                    "progress_note": t.get("progress_note", ""),
                }
                for t in interrupted_tasks_list
            ][:20],
            "deferred_items": [
                {
                    "title": t["title"],
                    "priority": t["priority"],
                    "goal_id": t.get("goal_id"),
                    "scheduled_date": t.get("scheduled_date", ""),
                    "reason": t["defer_reason"],
                    "progress_note": t.get("progress_note", ""),
                }
                for t in metrics["tasks"]
                if t["status"] == "deferred"
            ][:20],
        }

        llm_res = await self.llm.chat(
            messages=[
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": json.dumps(compact_metrics, ensure_ascii=False, indent=2)},
            ],
            role="planning",
            temperature=0.15,
            expect_json=True,
            provider_id=provider_id,
            timeout=90.0,
            max_retries=2,
            allow_fallback=self._allow_model_fallback(),
        )

        # Parse structured JSON if returned; gracefully fall back to raw markdown
        kr_updates_raw: List[Dict[str, Any]] = []
        goal_updates_raw: List[Dict[str, Any]] = []
        brief_30s_raw: Dict[str, Any] = {}
        try:
            parsed = extract_json_payload(llm_res.content)
            report_md = str(parsed.get("markdown") or llm_res.content).strip()
            kr_updates_raw = parsed.get("kr_updates") or []
            goal_updates_raw = parsed.get("goal_updates") or []
            if isinstance(parsed.get("brief_30s"), dict):
                brief_30s_raw = parsed["brief_30s"]
        except ValueError:
            report_md = llm_res.content.strip()

        # Build guaranteed 30-second brief fallback for Agent mode
        best_win = str(brief_30s_raw.get("best_win") or "").strip()
        if not best_win:
            if metrics["completed_tasks"] > 0:
                best_win = f"完成了 {metrics['completed_tasks']}/{metrics['total_tasks']} 件事（完成率 {metrics['completion_rate']}%），重点 P0 达成 {metrics['p0_rate']}%"
            else:
                best_win = "已经开始记录日程了，下周期先从每天啃下 1 件最重要的事起手"
        main_blocker = str(brief_30s_raw.get("main_blocker") or "").strip()
        if not main_blocker:
            defer_reasons = metrics.get("defer_reasons") or {}
            if defer_reasons:
                top_reason = max(defer_reasons.items(), key=lambda kv: kv[1])
                main_blocker = f"最常打乱节奏的是「{top_reason[0]}」（发生了 {top_reason[1]} 次）"
            elif metrics["deferred_tasks"] > 0:
                main_blocker = f"这周期有 {metrics['deferred_tasks']} 件事往后挪了，单天排得有点满"
            else:
                main_blocker = "这段时间整体走得挺顺，没有明显卡壳的地方"
        next_tiny_action = str(brief_30s_raw.get("next_tiny_action") or "").strip()
        if not next_tiny_action:
            if metrics["completion_rate"] < 65:
                next_tiny_action = "下周期每天只留 2–3 件核心事，留出两成空档应付突发"
            else:
                next_tiny_action = "保持现在的手感，继续把最难的那件事放上午精力最好的时候做"
        brief_30s = {
            "best_win": best_win,
            "main_blocker": main_blocker,
            "next_tiny_action": next_tiny_action,
        }

        # Write back KR & Objective progress into SQLite
        now_iso = utc_now_iso()
        okr_writebacks: List[Dict[str, Any]] = []
        updated_goal_ids: List[str] = []
        touched_goal_set = set()
        goal_by_id = {g["id"]: g for g in active_okrs}

        with self.db.session() as conn:
            for item in kr_updates_raw:
                kr_id = str(item.get("kr_id") or "").strip()
                if kr_id not in kr_by_id:
                    continue
                kr = kr_by_id[kr_id]
                old_pct = int(kr["progress"] or 0)
                try:
                    new_pct = max(0, min(100, int(round(float(item.get("new_progress", old_pct))))))
                except (TypeError, ValueError):
                    new_pct = old_pct
                new_cur = kr["current_value"]
                if item.get("new_current_value") is not None:
                    try:
                        new_cur = max(0.0, float(item["new_current_value"]))
                    except (TypeError, ValueError):
                        pass
                conn.execute(
                    "UPDATE key_results SET current_value = ?, progress = ?, updated_at = ? WHERE id = ?",
                    (new_cur, new_pct, now_iso, kr_id),
                )
                touched_goal_set.add(kr["goal_id"])
                okr_writebacks.append(
                    {
                        "type": "kr",
                        "goal_id": kr["goal_id"],
                        "kr_id": kr_id,
                        "title": kr["title"],
                        "old_progress": old_pct,
                        "new_progress": new_pct,
                        "new_current_value": new_cur,
                        "unit": kr.get("unit", "%"),
                        "evidence": str(item.get("evidence") or "").strip(),
                    }
                )

            # Recalculate weighted Objective progress for every touched goal
            for gid in touched_goal_set:
                krs_now = [
                    dict(r)
                    for r in conn.execute("SELECT weight, progress FROM key_results WHERE goal_id = ?", (gid,)).fetchall()
                ]
                rolled = compute_objective_progress(krs_now)
                if rolled is not None:
                    new_status = "completed" if rolled >= 100 else "active"
                    conn.execute(
                        "UPDATE goals SET progress = ?, status = CASE WHEN status IN ('paused','archived') THEN status ELSE ? END, updated_at = ? WHERE id = ?",
                        (rolled, new_status, now_iso, gid),
                    )
                    updated_goal_ids.append(gid)

            # Fallback updates for legacy goals without KRs
            for item in goal_updates_raw:
                gid = str(item.get("goal_id") or "").strip()
                if gid not in goal_by_id or kr_by_goal.get(gid):
                    continue
                old_pct = int(goal_by_id[gid]["progress"] or 0)
                try:
                    new_pct = max(0, min(100, int(round(float(item.get("new_progress", old_pct))))))
                except (TypeError, ValueError):
                    continue
                new_status = "completed" if new_pct >= 100 else "active"
                conn.execute(
                    "UPDATE goals SET progress = ?, status = CASE WHEN status IN ('paused','archived') THEN status ELSE ? END, updated_at = ? WHERE id = ?",
                    (new_pct, new_status, now_iso, gid),
                )
                if gid not in updated_goal_ids:
                    updated_goal_ids.append(gid)
                okr_writebacks.append(
                    {
                        "type": "goal",
                        "goal_id": gid,
                        "title": goal_by_id[gid]["title"],
                        "old_progress": old_pct,
                        "new_progress": new_pct,
                        "evidence": str(item.get("evidence") or "").strip(),
                    }
                )

            if okr_writebacks:
                wb_lines = ["\n\n## OKR 进度自动回写记录"]
                for wb in okr_writebacks:
                    ev = f"（依据：{wb['evidence']}）" if wb.get("evidence") else ""
                    wb_lines.append(f"- **{wb['title']}**：{wb['old_progress']}% → **{wb['new_progress']}%**{ev}")
                report_md += "\n".join(wb_lines)

            compact_metrics["okr_writebacks"] = okr_writebacks
            compact_metrics["brief_30s"] = brief_30s
            title = f"{resolved_period} {level_cn}复盘总结"
            rid = new_id("rev")
            conn.execute(
                """
                INSERT INTO reviews (id, title, level, period_key, completion_rate, p0_rate, total_tasks, completed_tasks, metrics_json, markdown_content, model_used, notion_page_id, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', ?)
                """,
                (
                    rid,
                    title,
                    level,
                    resolved_period,
                    metrics["completion_rate"],
                    metrics["p0_rate"],
                    metrics["total_tasks"],
                    metrics["completed_tasks"],
                    json.dumps(compact_metrics, ensure_ascii=False),
                    report_md,
                    llm_res.model_used,
                    now_iso,
                ),
            )
            row = conn.execute("SELECT * FROM reviews WHERE id = ?", (rid,)).fetchone()

        result_dict = dict(row)
        result_dict["okr_writebacks"] = okr_writebacks
        result_dict["updated_goal_ids"] = updated_goal_ids
        result_dict["brief_30s"] = brief_30s
        return result_dict

    def _set_review_job_state(
        self,
        job_id: str,
        *,
        status: str,
        progress: int,
        step: str,
        error: str = "",
        title: Optional[str] = None,
        period_key: Optional[str] = None,
        model_used: Optional[str] = None,
        review_id: Optional[str] = None,
        writeback_count: Optional[int] = None,
        notion_warning: Optional[str] = None,
    ) -> None:
        fields: Dict[str, Any] = {
            "status": status,
            "progress": max(0, min(100, int(progress))),
            "step": step,
            "error": error,
            "updated_at": utc_now_iso(),
        }
        if title is not None:
            fields["title"] = title
        if period_key is not None:
            fields["period_key"] = period_key
        if model_used is not None:
            fields["model_used"] = model_used
        if review_id is not None:
            fields["review_id"] = review_id
        if writeback_count is not None:
            fields["writeback_count"] = int(writeback_count)
        if notion_warning is not None:
            fields["notion_warning"] = notion_warning
        set_sql = ", ".join(f"{k} = ?" for k in fields.keys())
        with self.db.session() as conn:
            conn.execute(f"UPDATE review_jobs SET {set_sql} WHERE id = ?", list(fields.values()) + [job_id])

    def list_review_jobs(self, limit: int = 20) -> List[Dict[str, Any]]:
        with self.db.session() as conn:
            rows = conn.execute(
                """
                SELECT * FROM review_jobs
                ORDER BY CASE WHEN status IN ('pending', 'running') THEN 0 ELSE 1 END, created_at DESC
                LIMIT ?
                """,
                (limit,),
            ).fetchall()
        return [dict(r) for r in rows]

    def get_review_job(self, job_id: str) -> Optional[Dict[str, Any]]:
        with self.db.session() as conn:
            row = conn.execute("SELECT * FROM review_jobs WHERE id = ?", (job_id,)).fetchone()
        return dict(row) if row else None

    async def run_review_job(
        self,
        job_id: str,
        level: str,
        period_key: Optional[str] = None,
        provider_id: Optional[str] = None,
    ) -> None:
        """Async background worker for period review generation + OKR writeback + optional Notion sync."""
        from backend.services.notifier import notifier
        from backend.services.notion_sync import notion_sync

        level_cn = {"week": "周", "month": "月", "year": "年"}.get(level, level)
        try:
            self._set_review_job_state(
                job_id,
                status="running",
                progress=22,
                step=f"正在汇总本{level_cn}日程产出、重排记录与活跃 OKR…",
            )
            self._set_review_job_state(
                job_id,
                status="running",
                progress=48,
                step=f"正在调用 AI 客观评估{level_cn}度执行情况并计算 OKR 回写…",
            )
            review = await self.generate_period_review(
                level=level,
                period_key=period_key,
                provider_id=provider_id,
            )
            wb_count = len(review.get("okr_writebacks") or [])
            notion_warning = ""
            cfg = notion_sync.get_config(include_token=False)
            if cfg["enabled"] and cfg["auto_sync"]:
                self._set_review_job_state(
                    job_id,
                    status="running",
                    progress=84,
                    step="复盘与 OKR 回写已完成，正在同步归档至 Notion…",
                    title=review.get("title", ""),
                    period_key=review.get("period_key", ""),
                    model_used=review.get("model_used", ""),
                    review_id=review["id"],
                    writeback_count=wb_count,
                )
                try:
                    await notion_sync.sync_review(review["id"])
                    for gid in review.get("updated_goal_ids") or []:
                        await notion_sync.sync_goal(gid)
                except Exception as exc:
                    notion_warning = str(exc)

            done_step = (
                f"复盘已生成并自动回写 {wb_count} 条 OKR/KR 进度"
                if wb_count > 0
                else "复盘报告已生成并归档"
            )
            self._set_review_job_state(
                job_id,
                status="done",
                progress=100,
                step=done_step,
                title=review.get("title", ""),
                period_key=review.get("period_key", ""),
                model_used=review.get("model_used", ""),
                review_id=review["id"],
                writeback_count=wb_count,
                notion_warning=notion_warning,
            )
            try:
                await notifier.notify(
                    title=f"📊 {review.get('title', level_cn + '复盘')} 已生成",
                    body=done_step,
                    category="review",
                )
            except Exception:
                pass
        except Exception as exc:
            err_msg = str(exc) or "复盘生成异常"
            self._set_review_job_state(
                job_id,
                status="failed",
                progress=100,
                step="复盘生成失败，请查看报错或切换模型后重试",
                error=err_msg,
            )


sop_engine = SOPEngine()
