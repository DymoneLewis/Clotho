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


def time_band_index(minute: int) -> int:
    """Coarse time-of-day band: 0 = morning (<12:00), 1 = afternoon (12:00-18:00), 2 = evening (>=18:00)."""
    if minute < 12 * 60:
        return 0
    if minute < 18 * 60:
        return 1
    return 2


def find_nearest_free_slot(
    duration: int,
    preferred_start: Optional[int],
    intervals: List[Tuple[int, int]],
    start_min: int,
    end_min: int,
    *,
    anchor_start: Optional[int] = None,
    max_end: Optional[int] = None,
    cross_band_penalty: int = 180,
) -> Optional[Tuple[int, int]]:
    """Minimum-displacement free-slot search with strong same time-of-day band preference.
    Prevents afternoon tasks from jumping to morning slots and avoids domino shuffling.
    """
    eff_end = min(end_min, max_end) if max_end is not None else end_min
    if duration <= 0 or eff_end - start_min < duration:
        return None

    # Merge busy intervals within [start_min, eff_end]
    cleaned = sorted([(s, e) for s, e in intervals if e > s])
    merged: List[Tuple[int, int]] = []
    for s, e in cleaned:
        if not merged or s > merged[-1][1]:
            merged.append((s, e))
        else:
            merged[-1] = (merged[-1][0], max(merged[-1][1], e))

    gaps: List[Tuple[int, int]] = []
    cursor = start_min
    for bs, be in merged:
        if be <= start_min:
            continue
        if bs >= eff_end:
            break
        if bs > cursor:
            gaps.append((cursor, min(bs, eff_end)))
        cursor = max(cursor, be)
    if cursor < eff_end:
        gaps.append((cursor, eff_end))

    valid_gaps = [g for g in gaps if g[1] - g[0] >= duration]
    if not valid_gaps:
        return None

    target = preferred_start if preferred_start is not None else (anchor_start if anchor_start is not None else start_min)
    band_ref = anchor_start if anchor_start is not None else target
    ref_band = time_band_index(band_ref)

    best_slot: Optional[Tuple[int, int]] = None
    best_score: Optional[Tuple[int, int, int]] = None

    for gs, ge in valid_gaps:
        max_start = ge - duration
        cand_starts = {min(max(target, gs), max_start), gs}
        if anchor_start is not None:
            cand_starts.add(min(max(anchor_start, gs), max_start))
        for cs in cand_starts:
            if cs < gs or cs > max_start:
                continue
            dist = abs(cs - target)
            band_pen = 0 if time_band_index(cs) == ref_band else cross_band_penalty
            # Slight tie-breaker: prefer moving slightly later over jumping earlier on exact distance ties
            early_tie = 1 if cs < target else 0
            score = (dist + band_pen, early_tie, cs)
            if best_score is None or score < best_score:
                best_score = score
                best_slot = (cs, cs + duration)

    return best_slot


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
    anchor_slots: Optional[Dict[str, Tuple[int, int]]] = None,
    preserve_anchors: bool = True,
) -> Tuple[List[Dict[str, Any]], List[Dict[str, Any]], List[str]]:
    """
    Two-phase anchor-preserving deterministic scheduler:
    - Phase 0: Preserves pinned_tasks (in_progress) and locked_tasks (fixed meetings & urgent inserts).
    - Phase 1 (when preserve_anchors=True): Reserves valid, non-conflicting existing anchor slots FIRST
      so unaffected tasks are never displaced by colliding high-priority tasks (eliminating domino shuffles).
    - Phase 2: Places remaining affected / conflicting / new tasks via minimum-displacement search
      (preferring same morning/afternoon/evening band and smallest |new_start - orig_start|).
    - Overflow handling: If a P0 task still has no room, tries lunch/evening break first, then targeted
      deferral of the single lowest-priority overlapping Phase-1 task before giving up.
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
    break_intervals: List[Tuple[int, int]] = []
    if lunch_s is not None and lunch_e is not None and lunch_e > lunch_s and start_min < lunch_s < end_min:
        break_intervals.append((lunch_s, lunch_e))
    if eb_s is not None and eb_e is not None and eb_e > eb_s and start_min < eb_s < end_min:
        break_intervals.append((eb_s, eb_e))

    blocked = list(occupied) + list(break_intervals)
    blocked.sort()

    def is_free(s: int, e: int, intervals: List[Tuple[int, int]]) -> bool:
        if s < start_min or e > end_min or e <= s:
            return False
        for bs, be in intervals:
            if not (e <= bs or s >= be):
                return False
        return True

    def _task_duration_and_prop(task: Dict[str, Any]) -> Tuple[int, Optional[int], Optional[int]]:
        duration = max(15, int(task.get("duration_minutes") or 30))
        prop_s = parse_hhmm(task.get("start_time", ""))
        prop_e = parse_hhmm(task.get("end_time", ""))
        if prop_s is not None and prop_e is not None and prop_e > prop_s:
            duration = prop_e - prop_s
        return duration, prop_s, prop_e

    def _get_anchor_start(task: Dict[str, Any]) -> Optional[int]:
        tid = str(task.get("id") or "").strip()
        if anchor_slots and tid and tid in anchor_slots:
            return anchor_slots[tid][0]
        return parse_hhmm(task.get("start_time", ""))

    def _is_preserved_anchor_candidate(task: Dict[str, Any]) -> bool:
        if not preserve_anchors or task.get("is_new"):
            return False
        duration, prop_s, _ = _task_duration_and_prop(task)
        if prop_s is None or not is_free(prop_s, prop_s + duration, blocked):
            return False
        tid = str(task.get("id") or "").strip()
        if anchor_slots is not None:
            if not tid or tid not in anchor_slots:
                return False
            orig_s, _orig_e = anchor_slots[tid]
            # Exact anchor match OR gentle-compact forward shift (<= 30m within same time band)
            if prop_s == orig_s:
                return True
            if 0 < (orig_s - prop_s) <= 30 and time_band_index(prop_s) == time_band_index(orig_s):
                return True
            return False
        return True

    phase1_candidates: List[Dict[str, Any]] = []
    phase2_queue: List[Dict[str, Any]] = []
    for task in kept_tasks:
        if _is_preserved_anchor_candidate(task):
            phase1_candidates.append(task)
        else:
            phase2_queue.append(task)

    # Phase 1: Reserve valid non-conflicting existing anchors first (chronological, tie-break by priority)
    phase1_candidates.sort(
        key=lambda item: (
            parse_hhmm(item.get("start_time", "")) or start_min,
            PRIORITY_RANK.get(item.get("priority", "P1"), 1),
        )
    )
    phase1_placed_indices: List[int] = []
    for task in phase1_candidates:
        duration, prop_s, _ = _task_duration_and_prop(task)
        if prop_s is not None and is_free(prop_s, prop_s + duration, blocked):
            s, e = prop_s, prop_s + duration
            occupied.append((s, e))
            blocked.append((s, e))
            updated = dict(task)
            updated["start_time"] = format_hhmm(s)
            updated["end_time"] = format_hhmm(e)
            updated["duration_minutes"] = e - s
            if target_date:
                updated["scheduled_date"] = target_date
            updated["action"] = "keep"
            phase1_placed_indices.append(len(final_items))
            final_items.append(updated)
        else:
            # Mutually colliding Phase-1 tasks fall back to Phase 2 cleanly
            phase2_queue.append(task)

    # Phase 2: Place affected / conflicting / new tasks by priority, using minimum-displacement search
    def sort_key(item: Dict[str, Any]) -> Tuple[int, int]:
        prio = PRIORITY_RANK.get(item.get("priority", "P1"), 1)
        ps = parse_hhmm(item.get("start_time", ""))
        if ps is None:
            ps = _get_anchor_start(item)
        return (prio, ps if ps is not None else start_min)

    ordered = sorted(phase2_queue, key=sort_key)
    overflow_deferred: List[Dict[str, Any]] = []

    for task in ordered:
        duration, prop_s, _ = _task_duration_and_prop(task)
        anchor_s = _get_anchor_start(task)

        chosen_slot: Optional[Tuple[int, int]] = None
        if prop_s is not None and is_free(prop_s, prop_s + duration, blocked):
            chosen_slot = (prop_s, prop_s + duration)
        else:
            chosen_slot = find_nearest_free_slot(
                duration,
                prop_s if prop_s is not None else anchor_s,
                blocked,
                start_min,
                end_min,
                anchor_start=anchor_s,
            )
            # If still tight for P0, allow borrowing lunch/evening break before disturbing other tasks
            if chosen_slot is None and task.get("priority") == "P0":
                chosen_slot = find_nearest_free_slot(
                    duration,
                    prop_s if prop_s is not None else anchor_s,
                    occupied,
                    start_min,
                    end_min,
                    anchor_start=anchor_s,
                )
                if chosen_slot:
                    warnings.append(f"为保障 P0 任务「{task['title']}」，已压缩午休/晚休缓冲时段。")

            # Last-resort targeted P0 rescue: defer a single lowest-priority non-locked Phase-1 task
            if chosen_slot is None and task.get("priority") == "P0" and phase1_placed_indices:
                # Try evicting lowest priority (P2 then P1) whose removal creates room for this P0 task
                victim_candidates = sorted(
                    [idx for idx in phase1_placed_indices if final_items[idx] is not None and final_items[idx].get("priority") != "P0"],
                    key=lambda idx: (-PRIORITY_RANK.get(final_items[idx].get("priority", "P1"), 1), parse_hhmm(final_items[idx].get("start_time", "")) or 0),
                )
                for v_idx in victim_candidates:
                    v_item = final_items[v_idx]
                    vs = parse_hhmm(v_item.get("start_time", ""))
                    ve = parse_hhmm(v_item.get("end_time", ""))
                    if vs is None or ve is None:
                        continue
                    trial_blocked = [iv for iv in blocked if iv != (vs, ve)]
                    trial_slot = find_nearest_free_slot(
                        duration,
                        prop_s if prop_s is not None else anchor_s,
                        trial_blocked,
                        start_min,
                        end_min,
                        anchor_start=anchor_s,
                    )
                    if trial_slot is not None:
                        # Defer only this single victim so rest of day remains intact
                        chosen_slot = trial_slot
                        blocked = trial_blocked
                        occupied = [iv for iv in occupied if iv != (vs, ve)]
                        v_def = dict(v_item)
                        v_def["action"] = "defer"
                        v_def["defer_reason"] = f"为保障高优 P0 任务「{task['title']}」，定向顺延至次日"
                        overflow_deferred.append(v_def)
                        warnings.append(f"为保障 P0 任务「{task['title']}」，已定向顺延低优任务「{v_item['title']}」至次日。")
                        final_items[v_idx] = None
                        break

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

    final_items = [x for x in final_items if x is not None]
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


