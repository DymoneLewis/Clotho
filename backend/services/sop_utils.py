from __future__ import annotations

import difflib
import json
import re
from datetime import date, datetime, timedelta
from typing import Any, Dict, List, Optional, Tuple
from zoneinfo import ZoneInfo

from backend.database import DEFAULT_SOP_PERSONA, Database, db, new_id, utc_now_iso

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
    evening_break_start: str = "",
    evening_break_end: str = "",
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
    eb_s = parse_hhmm(evening_break_start) if evening_break_start else None
    eb_e = parse_hhmm(evening_break_end) if evening_break_end else None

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

    # Reserve lunch & evening break only if window spans across them
    blocked = list(occupied)
    if lunch_s is not None and lunch_e is not None and lunch_e > lunch_s and start_min < lunch_s < end_min:
        blocked.append((lunch_s, lunch_e))
    if eb_s is not None and eb_e is not None and eb_e > eb_s and start_min < eb_s < end_min:
        blocked.append((eb_s, eb_e))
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
                    warnings.append(f"为保障 P0 任务「{task['title']}」，已压缩午休/晚休缓冲时段。")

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


