"""Deterministic Weekly Life Planner Engine (Time Budget + Constraint Solver + Diff + Optional LLM Rationale).

Core design principles (aligned with Clotho Weekly Life Planner PRD v1.0):
1. Compute 7-day disposable time, fixed commitments, buffer, and net task budget BEFORE scheduling.
2. Enforce all hard constraints strictly in Python (never overwrite locked/fixed events,
   never intrude on sleep/routines, never overlap tasks, never violate hard due dates or dependencies).
3. Never compress sleep or turn unfinished work into late-night crunch to hide overload.
4. Never silently drop tasks: every unplaced task is returned in `unscheduled_tasks` with an
   explicit reason and concrete user actions (split, defer to next week, lower priority, drop).
5. LLM is used only for natural-language rationale, goal prioritization hints, and risk explanation;
   the deterministic solver always has the final word on time slots and conflict verification.
"""

from __future__ import annotations

import copy
import json
from datetime import date, datetime, timedelta
from typing import Any, Dict, List, Optional, Tuple

import backend.database as _db_mod
from backend.database import new_id, utc_now_iso
from backend.services.life_state_decision import infer_task_cognitive_load
from backend.services.llm_router import extract_json_payload, llm_router
from backend.services.sop_utils import (
    PRIORITY_RANK,
    current_period_key,
    format_hhmm,
    get_local_now,
    parse_hhmm,
)

WEEKDAY_CN = {
    1: "周一",
    2: "周二",
    3: "周三",
    4: "周四",
    5: "周五",
    6: "周六",
    7: "周日",
}

TASK_KIND_META: Dict[str, Dict[str, Any]] = {
    "must": {"label": "必须完成", "weight": 400},
    "goal_advance": {"label": "重要推进", "weight": 260},
    "maintenance": {"label": "维护性任务", "weight": 150},
    "optional": {"label": "可选任务", "weight": 70},
}

WEEKLY_MODE_CONFIG: Dict[str, Dict[str, Any]] = {
    "normal": {
        "mode": "normal",
        "label": "正常模式",
        "desc": "状态稳定，按常规时间预算均衡推进各项目标",
        "load_ratio": 1.0,
        "buffer_ratio_floor": 0.15,
        "max_high_cog": 2,
        "max_block_minutes": 120,
        "allow_optional": True,
        "reserve_explore_minutes": 0,
    },
    "light": {
        "mode": "light",
        "label": "轻量模式",
        "desc": "时间偏紧或精力一般，缩减任务量，优先保留关键事项",
        "load_ratio": 0.72,
        "buffer_ratio_floor": 0.22,
        "max_high_cog": 1,
        "max_block_minutes": 60,
        "allow_optional": False,
        "reserve_explore_minutes": 0,
    },
    "recovery": {
        "mode": "recovery",
        "label": "恢复模式",
        "desc": "疲劳或压力较高，大幅降低负荷，保护固定承诺与恢复时间",
        "load_ratio": 0.45,
        "buffer_ratio_floor": 0.30,
        "max_high_cog": 1,
        "max_block_minutes": 45,
        "allow_optional": False,
        "reserve_explore_minutes": 0,
    },
    "exploration": {
        "mode": "exploration",
        "label": "探索模式",
        "desc": "为新方向与开放式创作预留自主时间，降低刚性交付压力",
        "load_ratio": 0.78,
        "buffer_ratio_floor": 0.20,
        "max_high_cog": 2,
        "max_block_minutes": 90,
        "allow_optional": True,
        "reserve_explore_minutes": 45,
    },
}

VALID_WEEKLY_MODES = tuple(WEEKLY_MODE_CONFIG.keys())


def _safe_json(raw: Any, default: Any) -> Any:
    if isinstance(raw, (dict, list)):
        return raw
    try:
        v = json.loads(raw or "")
        return v if v is not None else default
    except Exception:
        return default


def resolve_week_bounds(week_key: Optional[str] = None, tz_name: str = "Asia/Shanghai") -> Tuple[str, str, str, List[str]]:
    """Resolve week_key ('YYYY-Www' or 'YYYY-MM-DD' or empty) -> (iso_week_key, monday_iso, sunday_iso, [7 dates])."""
    raw = str(week_key or "").strip()
    monday: Optional[date] = None
    if raw:
        if "-W" in raw.upper():
            try:
                parts = raw.upper().split("-W")
                yr = int(parts[0])
                wk = int(parts[1])
                monday = date.fromisocalendar(yr, wk, 1)
            except Exception:
                monday = None
        else:
            try:
                d = datetime.strptime(raw[:10], "%Y-%m-%d").date()
                monday = d - timedelta(days=d.weekday())
            except Exception:
                monday = None

    if monday is None:
        local_today = get_local_now(tz_name).date()
        monday = local_today - timedelta(days=local_today.weekday())

    iso_yr, iso_wk, _ = monday.isocalendar()
    norm_key = f"{iso_yr}-W{iso_wk:02d}"
    dates = [(monday + timedelta(days=i)).isoformat() for i in range(7)]
    return norm_key, dates[0], dates[-1], dates


def _normalize_hhmm(val: Any, fallback: str) -> str:
    s = str(val or "").strip()
    m = parse_hhmm(s)
    if m is None:
        return fallback
    return format_hhmm(m)


def get_weekly_planner_profile(database=None) -> Dict[str, Any]:
    """Read structured weekly planner profile, seamlessly inheriting legacy work/lunch/evening break settings."""
    db_inst = database or _db_mod.db
    raw = db_inst.get_setting("weekly_planner_profile", None)
    legacy_ws = _normalize_hhmm(db_inst.get_setting("work_start", "09:00"), "09:00")
    legacy_we = _normalize_hhmm(db_inst.get_setting("work_end", "22:00"), "22:00")
    legacy_ls = _normalize_hhmm(db_inst.get_setting("lunch_start", "12:00"), "12:00")
    legacy_le = _normalize_hhmm(db_inst.get_setting("lunch_end", "13:30"), "13:30")
    legacy_es = _normalize_hhmm(db_inst.get_setting("evening_break_start", "18:00"), "18:00")
    legacy_ee = _normalize_hhmm(db_inst.get_setting("evening_break_end", "19:30"), "19:30")

    base: Dict[str, Any] = {
        "wake_time": "08:00",
        "sleep_time": "23:30",
        "work_start": legacy_ws,
        "work_end": legacy_we,
        "work_days": [1, 2, 3, 4, 5],
        "rest_days": [6, 7],
        "daily_active_work_hours": 6.0,
        "rest_day_active_hours": 2.0,
        "deep_work_windows": [["09:30", "12:00"], ["14:30", "17:00"]],
        "life_routines": [
            {"label": "午休与午餐", "start": legacy_ls, "end": legacy_le, "days": [1, 2, 3, 4, 5, 6, 7]},
            {"label": "晚餐与放松", "start": legacy_es, "end": legacy_ee, "days": [1, 2, 3, 4, 5, 6, 7]},
        ],
        "switch_cost_minutes": 10,
        "daily_buffer_ratio": 0.15,
        "max_high_cognitive_blocks_per_day": 2,
        "default_mode": "normal",
        "preferred_task_slots": {},
    }
    if isinstance(raw, dict):
        return normalize_weekly_planner_profile(raw, fallback=base)
    return base


def normalize_weekly_planner_profile(patch: Dict[str, Any], fallback: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    base = copy.deepcopy(fallback) if isinstance(fallback, dict) else get_weekly_planner_profile()
    out = dict(base)

    out["wake_time"] = _normalize_hhmm(patch.get("wake_time", out["wake_time"]), out["wake_time"])
    out["sleep_time"] = _normalize_hhmm(patch.get("sleep_time", out["sleep_time"]), out["sleep_time"])
    out["work_start"] = _normalize_hhmm(patch.get("work_start", out["work_start"]), out["work_start"])
    out["work_end"] = _normalize_hhmm(patch.get("work_end", out["work_end"]), out["work_end"])

    if "work_days" in patch and isinstance(patch["work_days"], list):
        wds = sorted({int(d) for d in patch["work_days"] if str(d).isdigit() and 1 <= int(d) <= 7})
        if wds:
            out["work_days"] = wds
            out["rest_days"] = [d for d in range(1, 8) if d not in wds]
    elif "rest_days" in patch and isinstance(patch["rest_days"], list):
        rds = sorted({int(d) for d in patch["rest_days"] if str(d).isdigit() and 1 <= int(d) <= 7})
        out["rest_days"] = rds
        out["work_days"] = [d for d in range(1, 8) if d not in rds]

    for num_k, lo, hi, default_v in (
        ("daily_active_work_hours", 1.0, 12.0, 6.0),
        ("rest_day_active_hours", 0.0, 10.0, 2.0),
        ("daily_buffer_ratio", 0.05, 0.5, 0.15),
    ):
        if num_k in patch and patch[num_k] is not None:
            try:
                out[num_k] = round(max(lo, min(hi, float(patch[num_k]))), 2)
            except (TypeError, ValueError):
                out[num_k] = out.get(num_k, default_v)

    for int_k, lo, hi, default_v in (
        ("switch_cost_minutes", 0, 30, 10),
        ("max_high_cognitive_blocks_per_day", 1, 5, 2),
    ):
        if int_k in patch and patch[int_k] is not None:
            try:
                out[int_k] = max(lo, min(hi, int(patch[int_k])))
            except (TypeError, ValueError):
                out[int_k] = out.get(int_k, default_v)

    dm = str(patch.get("default_mode", out.get("default_mode", "normal")) or "normal").strip().lower()
    out["default_mode"] = dm if dm in VALID_WEEKLY_MODES else "normal"

    if "deep_work_windows" in patch and isinstance(patch["deep_work_windows"], list):
        clean_dw: List[List[str]] = []
        for win in patch["deep_work_windows"][:4]:
            if isinstance(win, (list, tuple)) and len(win) == 2:
                sm = parse_hhmm(str(win[0]))
                em = parse_hhmm(str(win[1]))
                if sm is not None and em is not None and em > sm:
                    clean_dw.append([format_hhmm(sm), format_hhmm(em)])
        if clean_dw:
            out["deep_work_windows"] = clean_dw

    if "life_routines" in patch and isinstance(patch["life_routines"], list):
        clean_rt: List[Dict[str, Any]] = []
        for rt in patch["life_routines"][:8]:
            if not isinstance(rt, dict):
                continue
            sm = parse_hhmm(str(rt.get("start") or ""))
            em = parse_hhmm(str(rt.get("end") or ""))
            if sm is None or em is None or em <= sm:
                continue
            days = sorted({int(d) for d in (rt.get("days") or [1, 2, 3, 4, 5, 6, 7]) if str(d).isdigit() and 1 <= int(d) <= 7})
            clean_rt.append(
                {
                    "label": str(rt.get("label") or "生活例行").strip()[:30],
                    "start": format_hhmm(sm),
                    "end": format_hhmm(em),
                    "days": days or [1, 2, 3, 4, 5, 6, 7],
                }
            )
        out["life_routines"] = clean_rt

    if "preferred_task_slots" in patch and isinstance(patch["preferred_task_slots"], dict):
        valid_slots = {"morning", "afternoon", "evening", "any"}
        out["preferred_task_slots"] = {
            str(k).strip()[:20]: (str(v).strip().lower() if str(v).strip().lower() in valid_slots else "any")
            for k, v in patch["preferred_task_slots"].items()
            if str(k).strip()
        }

    return out


def save_weekly_planner_profile(patch: Dict[str, Any], database=None) -> Dict[str, Any]:
    db_inst = database or _db_mod.db
    current = get_weekly_planner_profile(db_inst)
    updated = normalize_weekly_planner_profile(patch, fallback=current)
    db_inst.set_setting("weekly_planner_profile", updated)
    return updated


def _merge_intervals(intervals: List[Tuple[int, int]]) -> List[Tuple[int, int]]:
    valid = sorted((s, e) for s, e in intervals if e > s)
    if not valid:
        return []
    merged = [valid[0]]
    for s, e in valid[1:]:
        ls, le = merged[-1]
        if s <= le:
            merged[-1] = (ls, max(le, e))
        else:
            merged.append((s, e))
    return merged


def _subtract_intervals(base: Tuple[int, int], blocked: List[Tuple[int, int]]) -> List[Tuple[int, int]]:
    bs, be = base
    if be <= bs:
        return []
    cur = bs
    free: List[Tuple[int, int]] = []
    for s, e in _merge_intervals(blocked):
        if e <= bs or s >= be:
            continue
        cs = max(bs, s)
        ce = min(be, e)
        if cs > cur:
            free.append((cur, cs))
        cur = max(cur, ce)
    if cur < be:
        free.append((cur, be))
    return free


def _day_active_window(profile: Dict[str, Any]) -> Tuple[int, int]:
    """Hard-protected waking work window: never earlier than wake+30m, never later than sleep-60m."""
    wake_m = parse_hhmm(profile.get("wake_time", "08:00"))
    sleep_m = parse_hhmm(profile.get("sleep_time", "23:30"))
    ws_m = parse_hhmm(profile.get("work_start", "09:00"))
    we_m = parse_hhmm(profile.get("work_end", "22:00"))

    if wake_m is None:
        wake_m = 8 * 60
    if sleep_m is None or sleep_m <= wake_m + 240:
        sleep_m = 23 * 60 + 30
    if ws_m is None:
        ws_m = wake_m + 30
    if we_m is None:
        we_m = sleep_m - 60

    earliest_safe = min(22 * 60, wake_m + 30)
    latest_safe = max(earliest_safe + 60, sleep_m - 60)

    start_m = max(earliest_safe, ws_m)
    end_m = min(latest_safe, we_m)
    if end_m <= start_m + 30:
        end_m = min(23 * 60, start_m + 180)
    return start_m, end_m


def _is_fixed_or_immutable(task: Dict[str, Any]) -> bool:
    if bool(task.get("is_locked")) or bool(task.get("is_fixed_event")):
        return True
    if str(task.get("status") or "").lower() in ("done", "deferred_done", "in_progress"):
        return True
    return False


def compute_weekly_time_budget(
    *,
    week_dates: List[str],
    profile: Dict[str, Any],
    fixed_events: List[Dict[str, Any]],
    mode: str = "normal",
    scheduled_items: Optional[List[Dict[str, Any]]] = None,
    candidate_tasks: Optional[List[Dict[str, Any]]] = None,
) -> Dict[str, Any]:
    """Deterministically compute 7-day & weekly time budgets before any task scheduling."""
    eff_mode = mode if mode in WEEKLY_MODE_CONFIG else "normal"
    mode_cfg = WEEKLY_MODE_CONFIG[eff_mode]
    day_start, day_end = _day_active_window(profile)
    work_days_set = set(profile.get("work_days") or [1, 2, 3, 4, 5])
    routines = profile.get("life_routines") or []
    buffer_ratio = max(float(profile.get("daily_buffer_ratio", 0.15)), float(mode_cfg["buffer_ratio_floor"]))
    work_cap_min = int(round(float(profile.get("daily_active_work_hours", 6.0)) * 60))
    rest_cap_min = int(round(float(profile.get("rest_day_active_hours", 2.0)) * 60))

    fixed_by_date: Dict[str, List[Dict[str, Any]]] = {d: [] for d in week_dates}
    for ev in fixed_events or []:
        dt = str(ev.get("scheduled_date") or ev.get("date") or "")[:10]
        if dt in fixed_by_date:
            fixed_by_date[dt].append(ev)

    planned_by_date: Dict[str, int] = {d: 0 for d in week_dates}
    for it in scheduled_items or []:
        if it.get("accepted") is False:
            continue
        if bool(it.get("is_locked")) or bool(it.get("is_fixed_event")):
            continue
        dt = str(it.get("date") or it.get("scheduled_date") or "")[:10]
        if dt in planned_by_date:
            planned_by_date[dt] += max(0, int(it.get("duration_minutes") or 0))

    day_budgets: List[Dict[str, Any]] = []
    tot_disp = 0
    tot_fixed = 0
    tot_buffer = 0
    tot_avail = 0
    tot_planned = 0

    for d_str in week_dates:
        wd = datetime.strptime(d_str, "%Y-%m-%d").date().isoweekday()
        is_work_day = wd in work_days_set

        routine_blocks: List[Tuple[int, int]] = []
        routine_spans: List[Dict[str, str]] = []
        for rt in routines:
            rt_days = rt.get("days") or [1, 2, 3, 4, 5, 6, 7]
            if wd not in rt_days:
                continue
            rs = parse_hhmm(rt.get("start", ""))
            re_ = parse_hhmm(rt.get("end", ""))
            if rs is not None and re_ is not None and re_ > rs:
                cs, ce = max(day_start, rs), min(day_end, re_)
                if ce > cs:
                    routine_blocks.append((cs, ce))
                    routine_spans.append({"label": rt.get("label", "休息"), "start": format_hhmm(cs), "end": format_hhmm(ce)})

        disposable_windows = _subtract_intervals((day_start, day_end), routine_blocks)
        day_disposable = sum(e - s for s, e in disposable_windows)

        day_fixed_evs = fixed_by_date.get(d_str) or []
        has_all_day_fixed = any(bool(ev.get("is_all_day")) and _is_fixed_or_immutable(ev) for ev in day_fixed_evs)

        fixed_intervals: List[Tuple[int, int]] = []
        for ev in day_fixed_evs:
            if bool(ev.get("is_all_day")):
                continue
            s = parse_hhmm(ev.get("start_time") or "")
            e = parse_hhmm(ev.get("end_time") or "")
            if s is not None and e is not None and e > s:
                fixed_intervals.append((s, e))

        if has_all_day_fixed:
            free_windows: List[Tuple[int, int]] = []
            fixed_mins = day_disposable
            raw_free_mins = 0
            buffer_mins = 0
            avail_task_mins = 0
        else:
            free_windows = _subtract_intervals((day_start, day_end), routine_blocks + fixed_intervals)
            raw_free_mins = sum(e - s for s, e in free_windows)
            fixed_mins = max(0, day_disposable - raw_free_mins)
            buffer_mins = max(int(round(raw_free_mins * buffer_ratio)), 15 if raw_free_mins >= 60 else 0)
            if mode_cfg["reserve_explore_minutes"] > 0 and raw_free_mins >= 120:
                buffer_mins = min(raw_free_mins, buffer_mins + int(mode_cfg["reserve_explore_minutes"]))
            base_cap = work_cap_min if is_work_day else rest_cap_min
            mode_cap = int(round(base_cap * float(mode_cfg["load_ratio"])))
            avail_task_mins = max(0, min(raw_free_mins - buffer_mins, mode_cap))

        planned_mins = planned_by_date.get(d_str, 0)
        tot_disp += day_disposable
        tot_fixed += fixed_mins
        tot_buffer += buffer_mins
        tot_avail += avail_task_mins
        tot_planned += planned_mins

        day_budgets.append(
            {
                "date": d_str,
                "weekday": wd,
                "weekday_cn": WEEKDAY_CN[wd],
                "is_work_day": is_work_day,
                "has_all_day_fixed": has_all_day_fixed,
                "window_start": format_hhmm(day_start),
                "window_end": format_hhmm(day_end),
                "total_disposable_minutes": day_disposable,
                "fixed_minutes": fixed_mins,
                "buffer_minutes": buffer_mins,
                "available_task_minutes": avail_task_mins,
                "planned_minutes": planned_mins,
                "remaining_minutes": max(0, avail_task_mins - planned_mins),
                "overflow_minutes": max(0, planned_mins - avail_task_mins),
                "free_windows": [[format_hhmm(s), format_hhmm(e)] for s, e in free_windows],
                "routines": routine_spans,
            }
        )

    cand_total = sum(
        max(15, int(t.get("duration_minutes") or 45))
        for t in (candidate_tasks or [])
        if not _is_fixed_or_immutable(t)
    )
    overflow_total = max(0, (cand_total - tot_avail) if candidate_tasks is not None else max(0, tot_planned - tot_avail))

    return {
        "mode": eff_mode,
        "mode_label": mode_cfg["label"],
        "total_disposable_minutes": tot_disp,
        "fixed_minutes": tot_fixed,
        "buffer_minutes": tot_buffer,
        "available_task_minutes": tot_avail,
        "planned_minutes": tot_planned,
        "candidate_total_minutes": cand_total,
        "remaining_minutes": max(0, tot_avail - tot_planned),
        "overflow_minutes": overflow_total,
        "days": day_budgets,
    }


def _topological_order_tasks(tasks: List[Dict[str, Any]], score_map: Dict[str, float]) -> Tuple[List[Dict[str, Any]], List[Dict[str, Any]]]:
    """Kahn topological sort honoring depends_on; cycles are reported cleanly rather than hanging."""
    by_id = {str(t["id"]): t for t in tasks}
    in_deg: Dict[str, int] = {tid: 0 for tid in by_id}
    children: Dict[str, List[str]] = {tid: [] for tid in by_id}

    for tid, t in by_id.items():
        deps = [str(d) for d in (t.get("depends_on") or []) if str(d) in by_id and str(d) != tid]
        in_deg[tid] = len(deps)
        for d in deps:
            children[d].append(tid)

    ready = [tid for tid, deg in in_deg.items() if deg == 0]
    ordered: List[Dict[str, Any]] = []
    while ready:
        ready.sort(key=lambda x: (-score_map.get(x, 0.0), x))
        cur = ready.pop(0)
        ordered.append(by_id[cur])
        for ch in children[cur]:
            in_deg[ch] -= 1
            if in_deg[ch] == 0:
                ready.append(ch)

    cycle_conflicts: List[Dict[str, Any]] = []
    if len(ordered) < len(by_id):
        placed = {str(t["id"]) for t in ordered}
        rem = [t for tid, t in by_id.items() if tid not in placed]
        rem.sort(key=lambda t: -score_map.get(str(t["id"]), 0.0))
        ordered.extend(rem)
        cycle_conflicts.append(
            {
                "type": "dependency_cycle",
                "severity": "warning",
                "task_ids": [str(t["id"]) for t in rem],
                "message": f"检测到循环依赖（{'、'.join(t['title'] for t in rem[:3])}），已按优先级降级排序，请核对依赖关系。",
            }
        )
    return ordered, cycle_conflicts


def _slot_preference_score(
    *,
    day_str: str,
    day_idx: int,
    start_m: int,
    end_m: int,
    task: Dict[str, Any],
    cog_load: str,
    profile: Dict[str, Any],
    day_cog_counts: Dict[str, int],
    day_goal_counts: Dict[str, Dict[str, int]],
    day_planned_mins: Dict[str, int],
    day_avail_mins: Dict[str, int],
    preferred_day: str = "",
) -> float:
    score = 100.0
    # 1. Preferred day hint (from LLM or user's existing scheduled_date)
    if preferred_day and day_str == preferred_day:
        score += 24.0
    # 2. Deep work window alignment for high-cognitive tasks
    deep_wins = []
    for win in profile.get("deep_work_windows") or []:
        if isinstance(win, (list, tuple)) and len(win) == 2:
            ws, we = parse_hhmm(win[0]), parse_hhmm(win[1])
            if ws is not None and we is not None and we > ws:
                deep_wins.append((ws, we))
    in_deep = any(start_m >= ws and end_m <= we for ws, we in deep_wins)
    if cog_load == "high":
        score += 28.0 if in_deep else -10.0
    elif cog_load == "low" and in_deep:
        score -= 8.0  # preserve deep work slots for high-cognitive work

    # 3. Preferred tag time-of-day slot
    tag_pref_map = profile.get("preferred_task_slots") or {}
    goal_tag = str(task.get("goal_tag") or "").strip()
    pref_band = tag_pref_map.get(goal_tag, "any") if goal_tag else "any"
    if pref_band == "morning" and start_m < 12 * 60:
        score += 18.0
    elif pref_band == "afternoon" and 12 * 60 <= start_m < 18 * 60:
        score += 18.0
    elif pref_band == "evening" and start_m >= 18 * 60:
        score += 18.0

    # 4. Spread load & goals evenly across the week (avoid cramming Monday & leaving Thu/Fri empty)
    avail = max(1, day_avail_mins.get(day_str, 1))
    fill_ratio = day_planned_mins.get(day_str, 0) / float(avail)
    score -= fill_ratio * 26.0

    gid = str(task.get("goal_id") or "")
    if gid:
        same_goal_today = day_goal_counts.get(day_str, {}).get(gid, 0)
        score -= same_goal_today * 12.0

    # 5. Penalize crowding high-cog tasks on the same day
    if cog_load == "high":
        score -= day_cog_counts.get(day_str, 0) * 20.0

    # 6. Slight preference for earlier days when due_date is tight
    due = str(task.get("due_date") or "")[:10]
    if due:
        score -= day_idx * 2.5

    # 7. Prefer clean start times (aligned to 15-min marks) and earlier in chosen window
    score -= (start_m - 8 * 60) * 0.005
    return score


def _find_contiguous_slot(
    *,
    free_windows: List[Tuple[int, int]],
    occupied: List[Tuple[int, int]],
    duration: int,
    switch_cost: int,
    min_start_min: int = 0,
) -> Optional[Tuple[int, int]]:
    """Find earliest valid slot of length `duration` respecting `occupied` + `switch_cost` gap."""
    padded_occ = [(max(0, s - switch_cost), min(24 * 60, e + switch_cost)) for s, e in occupied]
    for ws, we in free_windows:
        if we - ws < duration:
            continue
        sub_free = _subtract_intervals((max(ws, min_start_min), we), padded_occ)
        for fs, fe in sub_free:
            # Round start up to nearest 5 min for crisp calendar blocks
            aligned_s = fs if fs % 5 == 0 else fs + (5 - (fs % 5))
            if aligned_s + duration <= fe:
                return aligned_s, aligned_s + duration
    return None


def validate_weekly_schedule(
    *,
    schedule_items: List[Dict[str, Any]],
    fixed_events: List[Dict[str, Any]],
    profile: Dict[str, Any],
    week_dates: List[str],
    budget: Optional[Dict[str, Any]] = None,
) -> List[Dict[str, Any]]:
    """Independent hard/soft constraint verifier run after every solve and every manual edit."""
    conflicts: List[Dict[str, Any]] = []
    day_start, day_end = _day_active_window(profile)
    active_items = [it for it in (schedule_items or []) if it.get("accepted") is not False]

    by_date: Dict[str, List[Dict[str, Any]]] = {d: [] for d in week_dates}
    for it in active_items:
        dt = str(it.get("date") or it.get("scheduled_date") or "")[:10]
        if dt in by_date:
            by_date[dt].append(it)

    # 1. Overlap & sleep-window checks per day
    item_end_map: Dict[str, Tuple[str, int]] = {}
    item_start_map: Dict[str, Tuple[str, int]] = {}
    for d_str, items in by_date.items():
        parsed: List[Tuple[int, int, Dict[str, Any]]] = []
        for it in items:
            if bool(it.get("is_all_day")):
                continue
            s = parse_hhmm(it.get("start_time") or "")
            e = parse_hhmm(it.get("end_time") or "")
            if s is None or e is None or e <= s:
                continue
            parsed.append((s, e, it))
            tid = str(it.get("task_id") or it.get("id") or "")
            if tid:
                prev_end = item_end_map.get(tid)
                if prev_end is None or (d_str, e) > prev_end:
                    item_end_map[tid] = (d_str, e)
                prev_start = item_start_map.get(tid)
                if prev_start is None or (d_str, s) < prev_start:
                    item_start_map[tid] = (d_str, s)

            if not _is_fixed_or_immutable(it) and (s < day_start or e > day_end):
                conflicts.append(
                    {
                        "type": "sleep_intrusion",
                        "severity": "error",
                        "date": d_str,
                        "task_ids": [tid],
                        "message": f"「{it.get('title')}」({it.get('start_time')}–{it.get('end_time')}) 超出了安全清醒工作窗 ({format_hhmm(day_start)}–{format_hhmm(day_end)})，请避免压缩睡眠。",
                    }
                )

        parsed.sort(key=lambda x: (x[0], x[1]))
        for i in range(len(parsed)):
            s1, e1, it1 = parsed[i]
            for j in range(i + 1, len(parsed)):
                s2, e2, it2 = parsed[j]
                if s2 >= e1:
                    break
                locked_hit = _is_fixed_or_immutable(it1) or _is_fixed_or_immutable(it2)
                conflicts.append(
                    {
                        "type": "locked_override" if locked_hit else "overlap",
                        "severity": "error",
                        "date": d_str,
                        "task_ids": [str(it1.get("task_id") or it1.get("id") or ""), str(it2.get("task_id") or it2.get("id") or "")],
                        "message": f"{d_str} 时间冲突：「{it1.get('title')}」({it1.get('start_time')}–{it1.get('end_time')}) 与 「{it2.get('title')}」({it2.get('start_time')}–{it2.get('end_time')}) 重叠。",
                    }
                )

    # 2. Hard due_date & dependency order checks
    for it in active_items:
        dt = str(it.get("date") or "")[:10]
        due = str(it.get("due_date") or "")[:10]
        tid = str(it.get("task_id") or it.get("id") or "")
        if due and dt and dt > due:
            conflicts.append(
                {
                    "type": "deadline_miss",
                    "severity": "error",
                    "date": dt,
                    "task_ids": [tid],
                    "message": f"「{it.get('title')}」安排在 {dt}，已晚于硬性截止日期 {due}。",
                }
            )
        deps = it.get("depends_on") or []
        my_start = item_start_map.get(tid)
        for dep_id in deps:
            dep_end = item_end_map.get(str(dep_id))
            if dep_end and my_start and my_start < dep_end:
                conflicts.append(
                    {
                        "type": "dependency_violation",
                        "severity": "error",
                        "date": dt,
                        "task_ids": [tid, str(dep_id)],
                        "message": f"「{it.get('title')}」排在了前置依赖任务完成之前，请调整先后顺序。",
                    }
                )

    # 3. Daily budget overload warning
    if budget and isinstance(budget.get("days"), list):
        for db_day in budget["days"]:
            if int(db_day.get("overflow_minutes") or 0) > 0:
                conflicts.append(
                    {
                        "type": "daily_overload",
                        "severity": "warning",
                        "date": db_day["date"],
                        "task_ids": [],
                        "message": f"{db_day['date']}（{db_day['weekday_cn']}）计划任务超出当日可用预算 {db_day['overflow_minutes']} 分钟，建议调整或拆分。",
                    }
                )

    return conflicts


def solve_weekly_schedule(
    *,
    week_dates: List[str],
    profile: Dict[str, Any],
    mode: str,
    fixed_events: List[Dict[str, Any]],
    candidate_tasks: List[Dict[str, Any]],
    goals_by_id: Dict[str, Dict[str, Any]],
    llm_hints: Optional[Dict[str, Any]] = None,
    target_dates: Optional[List[str]] = None,
    existing_items: Optional[List[Dict[str, Any]]] = None,
) -> Dict[str, Any]:
    """Deterministically pack candidate tasks into a 7-day conflict-free weekly schedule."""
    eff_mode = mode if mode in WEEKLY_MODE_CONFIG else "normal"
    mode_cfg = WEEKLY_MODE_CONFIG[eff_mode]
    switch_cost = int(profile.get("switch_cost_minutes", 10))
    max_cog_day = min(int(profile.get("max_high_cognitive_blocks_per_day", 2)), int(mode_cfg["max_high_cog"]))
    max_block_cap = int(mode_cfg["max_block_minutes"])
    hints_map: Dict[str, Dict[str, Any]] = (llm_hints or {}).get("task_hints") or {}

    allowed_dates = set(target_dates) & set(week_dates) if target_dates else set(week_dates)

    # Initial budget & free windows from fixed events (plus untouched non-target-date items if partial revise)
    preserved_items: List[Dict[str, Any]] = []
    if target_dates and existing_items:
        for it in existing_items:
            dt = str(it.get("date") or "")[:10]
            if dt not in allowed_dates and it.get("accepted") is not False:
                preserved_items.append(copy.deepcopy(it))

    schedule_items: List[Dict[str, Any]] = []
    occupied_by_date: Dict[str, List[Tuple[int, int]]] = {d: [] for d in week_dates}
    day_planned_mins: Dict[str, int] = {d: 0 for d in week_dates}
    day_cog_counts: Dict[str, int] = {d: 0 for d in week_dates}
    day_goal_counts: Dict[str, Dict[str, int]] = {d: {} for d in week_dates}
    seen_fixed_task_ids = set()

    # Step A: Lock all fixed/immutable events directly into schedule_items
    for ev in fixed_events or []:
        dt = str(ev.get("scheduled_date") or ev.get("date") or "")[:10]
        if dt not in occupied_by_date:
            continue
        tid = str(ev.get("id") or ev.get("task_id") or new_id("fix"))
        seen_fixed_task_ids.add(tid)
        st = str(ev.get("start_time") or "")
        et = str(ev.get("end_time") or "")
        s_m = parse_hhmm(st)
        e_m = parse_hhmm(et)
        if not bool(ev.get("is_all_day")) and s_m is not None and e_m is not None and e_m > s_m:
            occupied_by_date[dt].append((s_m, e_m))
        gid = ev.get("goal_id")
        g_obj = goals_by_id.get(str(gid)) if gid else None
        schedule_items.append(
            {
                "id": new_id("wsi"),
                "task_id": tid,
                "title": str(ev.get("title") or "固定日程"),
                "date": dt,
                "start_time": st,
                "end_time": et,
                "duration_minutes": int(ev.get("duration_minutes") or ((e_m - s_m) if (s_m is not None and e_m is not None and e_m > s_m) else 60)),
                "priority": str(ev.get("priority") or "P1"),
                "task_kind": str(ev.get("task_kind") or "must"),
                "goal_id": gid,
                "goal_title": g_obj.get("title", "") if g_obj else "",
                "goal_tag": g_obj.get("tag", "") if g_obj else "",
                "cognitive_load": infer_task_cognitive_load(ev),
                "due_date": str(ev.get("due_date") or ""),
                "depends_on": list(ev.get("depends_on") or []),
                "is_locked": True,
                "is_fixed_event": bool(ev.get("is_fixed_event") or ev.get("is_locked")),
                "is_all_day": bool(ev.get("is_all_day")),
                "status": str(ev.get("status") or "todo"),
                "source": "system",
                "rationale": "固定承诺/已锁定日程，排程引擎严格保护不移动。",
                "accepted": True,
            }
        )

    for pit in preserved_items:
        dt = str(pit.get("date") or "")[:10]
        if dt in occupied_by_date and str(pit.get("task_id") or "") not in seen_fixed_task_ids:
            schedule_items.append(pit)
            s_m, e_m = parse_hhmm(pit.get("start_time") or ""), parse_hhmm(pit.get("end_time") or "")
            if s_m is not None and e_m is not None and e_m > s_m:
                occupied_by_date[dt].append((s_m, e_m))
            day_planned_mins[dt] += int(pit.get("duration_minutes") or 0)
            if pit.get("cognitive_load") == "high":
                day_cog_counts[dt] += 1

    base_budget = compute_weekly_time_budget(
        week_dates=week_dates,
        profile=profile,
        fixed_events=fixed_events,
        mode=eff_mode,
        scheduled_items=schedule_items,
    )
    free_wins_by_date: Dict[str, List[Tuple[int, int]]] = {}
    day_avail_mins: Dict[str, int] = {}
    for d_info in base_budget["days"]:
        d_str = d_info["date"]
        day_avail_mins[d_str] = int(d_info["available_task_minutes"])
        wins: List[Tuple[int, int]] = []
        for ws_s, we_s in d_info.get("free_windows") or []:
            sm, em = parse_hhmm(ws_s), parse_hhmm(we_s)
            if sm is not None and em is not None and em > sm:
                wins.append((sm, em))
        free_wins_by_date[d_str] = wins

    # Filter out tasks already locked/fixed or preserved on untouched dates
    preserved_tids = {str(it.get("task_id") or "") for it in schedule_items}
    mutable_candidates = [
        copy.deepcopy(t)
        for t in (candidate_tasks or [])
        if str(t.get("id") or "") not in preserved_tids and not _is_fixed_or_immutable(t)
    ]

    # Compute priority scores for each candidate task
    week_start_dt = datetime.strptime(week_dates[0], "%Y-%m-%d").date()
    score_map: Dict[str, float] = {}
    for t in mutable_candidates:
        tid = str(t["id"])
        kind = str(t.get("task_kind") or "goal_advance").lower()
        score = float(TASK_KIND_META.get(kind, TASK_KIND_META["goal_advance"])["weight"])
        prio = str(t.get("priority") or "P1").upper()
        score += float((3 - PRIORITY_RANK.get(prio, 1)) * 90)

        due = str(t.get("due_date") or "")[:10]
        if due:
            try:
                due_d = datetime.strptime(due, "%Y-%m-%d").date()
                days_left = (due_d - week_start_dt).days
                if days_left <= 6:
                    score += max(80.0, 260.0 - max(0, days_left) * 28.0)
                else:
                    score += 30.0
            except ValueError:
                pass

        gid = str(t.get("goal_id") or "")
        g_obj = goals_by_id.get(gid)
        if g_obj:
            lag = max(0, 100 - int(g_obj.get("progress") or 0))
            score += 45.0 + lag * 0.4
            t["goal_tag"] = g_obj.get("tag", "")
            t["goal_title"] = g_obj.get("title", "")

        hint = hints_map.get(tid) or {}
        if hint.get("priority_boost"):
            try:
                score += float(hint["priority_boost"])
            except (TypeError, ValueError):
                pass
        score_map[tid] = score

    ordered_tasks, cycle_conflicts = _topological_order_tasks(mutable_candidates, score_map)
    unscheduled_tasks: List[Dict[str, Any]] = []
    placed_end_map: Dict[str, Tuple[str, int]] = {}
    for it in schedule_items:
        tid = str(it.get("task_id") or "")
        em = parse_hhmm(it.get("end_time") or "")
        if tid and em is not None:
            placed_end_map[tid] = (str(it.get("date") or ""), em)

    def _add_unscheduled(task: Dict[str, Any], code: str, reason: str, suggestions: List[Dict[str, str]]) -> None:
        unscheduled_tasks.append(
            {
                "task_id": str(task["id"]),
                "title": str(task.get("title") or ""),
                "duration_minutes": max(15, int(task.get("duration_minutes") or 45)),
                "priority": str(task.get("priority") or "P1"),
                "task_kind": str(task.get("task_kind") or "goal_advance"),
                "due_date": str(task.get("due_date") or ""),
                "goal_id": task.get("goal_id"),
                "goal_title": str(task.get("goal_title") or ""),
                "reason_code": code,
                "reason": reason,
                "suggestions": suggestions,
            }
        )

    for task in ordered_tasks:
        tid = str(task["id"])
        kind = str(task.get("task_kind") or "goal_advance").lower()
        prio = str(task.get("priority") or "P1").upper()
        dur = max(15, min(360, int(task.get("duration_minutes") or 45)))
        due = str(task.get("due_date") or "")[:10]
        allow_split = bool(task.get("allow_split"))
        cog_load = infer_task_cognitive_load(task)
        hint = hints_map.get(tid) or {}
        pref_day = str(hint.get("preferred_date") or task.get("scheduled_date") or "")[:10]
        deps = [str(d) for d in (task.get("depends_on") or []) if str(d)]

        # Mode protection: recovery mode defers optional tasks unless marked P0 or hard due this week
        if eff_mode == "recovery" and kind == "optional" and prio != "P0" and not (due and due <= week_dates[-1]):
            _add_unscheduled(
                task,
                "mode_protected",
                "当前为「恢复模式」，优先保护精力与核心事项，未将可选任务排入本周。",
                [
                    {"action": "defer_next_week", "label": "延至下周"},
                    {"action": "switch_normal", "label": "切回正常模式重排"},
                ],
            )
            continue

        # Dependency check: every in-week dependency must have been placed
        dep_min_date = week_dates[0]
        dep_min_min = 0
        dep_blocked_by: Optional[str] = None
        all_known_tids = {str(x["id"]) for x in ordered_tasks} | preserved_tids
        for dep_id in deps:
            if dep_id in all_known_tids:
                if dep_id not in placed_end_map:
                    dep_blocked_by = dep_id
                    break
                d_d, d_e = placed_end_map[dep_id]
                if (d_d, d_e) > (dep_min_date, dep_min_min):
                    dep_min_date, dep_min_min = d_d, d_e

        if dep_blocked_by:
            _add_unscheduled(
                task,
                "dependency_blocked",
                "前置依赖任务本周未能安排，因此该任务暂未排入。",
                [
                    {"action": "defer_next_week", "label": "与前置任务一并延至下周"},
                    {"action": "clear_dependency", "label": "解除依赖后重试"},
                ],
            )
            continue

        # Candidate days honoring target_dates, dep_min_date, and hard due_date
        eligible_days = [
            (idx, d)
            for idx, d in enumerate(week_dates)
            if d in allowed_dates and d >= dep_min_date and (not due or d <= due)
        ]
        if not eligible_days:
            _add_unscheduled(
                task,
                "deadline_impossible",
                f"任务硬性截止日期（{due}）早于可排日期范围，无法在满足截止与依赖约束下排入。",
                [
                    {"action": "adjust_deadline", "label": "调整截止日期"},
                    {"action": "defer_next_week", "label": "移至下周重新规划"},
                ],
            )
            continue

        # Decide whether to schedule as single block or split into smaller blocks
        needs_split = allow_split and (dur > max_block_cap)
        single_best: Optional[Tuple[float, str, int, int]] = None

        if not needs_split:
            for idx, d_str in eligible_days:
                if day_planned_mins[d_str] + dur > day_avail_mins[d_str]:
                    continue
                if cog_load == "high" and day_cog_counts[d_str] >= max_cog_day:
                    continue
                min_s = dep_min_min if d_str == dep_min_date else 0
                slot = _find_contiguous_slot(
                    free_windows=free_wins_by_date[d_str],
                    occupied=occupied_by_date[d_str],
                    duration=dur,
                    switch_cost=switch_cost,
                    min_start_min=min_s,
                )
                if slot is None:
                    continue
                sc = _slot_preference_score(
                    day_str=d_str,
                    day_idx=idx,
                    start_m=slot[0],
                    end_m=slot[1],
                    task=task,
                    cog_load=cog_load,
                    profile=profile,
                    day_cog_counts=day_cog_counts,
                    day_goal_counts=day_goal_counts,
                    day_planned_mins=day_planned_mins,
                    day_avail_mins=day_avail_mins,
                    preferred_day=pref_day,
                )
                if single_best is None or sc > single_best[0]:
                    single_best = (sc, d_str, slot[0], slot[1])

        if single_best is not None:
            _, d_str, s_m, e_m = single_best
            occupied_by_date[d_str].append((s_m, e_m))
            day_planned_mins[d_str] += dur
            if cog_load == "high":
                day_cog_counts[d_str] += 1
            gid = str(task.get("goal_id") or "")
            if gid:
                day_goal_counts[d_str][gid] = day_goal_counts[d_str].get(gid, 0) + 1
            placed_end_map[tid] = (d_str, e_m)

            rationale_txt = str(hint.get("rationale") or "").strip()
            if not rationale_txt:
                wd_cn = WEEKDAY_CN[datetime.strptime(d_str, "%Y-%m-%d").date().isoweekday()]
                kind_cn = TASK_KIND_META.get(kind, {}).get("label", "计划任务")
                due_hint = f"，满足 {due} 截止约束" if due else ""
                cog_hint = "，匹配深度工作黄金时段" if cog_load == "high" else ""
                rationale_txt = f"{kind_cn}（{prio}），安排在{wd_cn} {format_hhmm(s_m)}–{format_hhmm(e_m)}{cog_hint}{due_hint}。"

            schedule_items.append(
                {
                    "id": new_id("wsi"),
                    "task_id": tid,
                    "title": str(task.get("title") or ""),
                    "date": d_str,
                    "start_time": format_hhmm(s_m),
                    "end_time": format_hhmm(e_m),
                    "duration_minutes": dur,
                    "priority": prio,
                    "task_kind": kind,
                    "goal_id": task.get("goal_id"),
                    "goal_title": str(task.get("goal_title") or ""),
                    "goal_tag": str(task.get("goal_tag") or ""),
                    "cognitive_load": cog_load,
                    "due_date": due,
                    "depends_on": deps,
                    "is_locked": False,
                    "is_fixed_event": False,
                    "is_all_day": False,
                    "status": str(task.get("status") or "todo"),
                    "source": "ai" if llm_hints else "system",
                    "rationale": rationale_txt,
                    "accepted": True,
                }
            )
            continue

        # Fallback: split into 30–60m chunks if allow_split is enabled
        if allow_split and dur >= 60:
            chunk_size = min(max_block_cap, 45 if eff_mode in ("light", "recovery") else 60)
            chunk_size = max(30, chunk_size)
            remaining = dur
            chunks: List[int] = []
            while remaining > 0:
                c = min(chunk_size, remaining)
                if 0 < remaining - c < 20:
                    c = remaining
                chunks.append(c)
                remaining -= c

            trial_placements: List[Tuple[str, int, int, int]] = []
            temp_occ = {k: list(v) for k, v in occupied_by_date.items()}
            temp_planned = dict(day_planned_mins)
            temp_cog = dict(day_cog_counts)
            cur_min_d, cur_min_m = dep_min_date, dep_min_min
            ok_all = True
            for c_dur in chunks:
                chosen = None
                for idx, d_str in eligible_days:
                    if d_str < cur_min_d:
                        continue
                    if temp_planned[d_str] + c_dur > day_avail_mins[d_str]:
                        continue
                    if cog_load == "high" and temp_cog[d_str] >= max_cog_day:
                        continue
                    ms = cur_min_m if d_str == cur_min_d else 0
                    slot = _find_contiguous_slot(
                        free_windows=free_wins_by_date[d_str],
                        occupied=temp_occ[d_str],
                        duration=c_dur,
                        switch_cost=switch_cost,
                        min_start_min=ms,
                    )
                    if slot is not None:
                        chosen = (d_str, slot[0], slot[1])
                        break
                if chosen is None:
                    ok_all = False
                    break
                cd, cs, ce = chosen
                temp_occ[cd].append((cs, ce))
                temp_planned[cd] += c_dur
                if cog_load == "high":
                    temp_cog[cd] += 1
                trial_placements.append((cd, cs, ce, c_dur))
                cur_min_d, cur_min_m = cd, ce + switch_cost

            if ok_all and trial_placements:
                occupied_by_date = temp_occ
                day_planned_mins = temp_planned
                day_cog_counts = temp_cog
                total_parts = len(trial_placements)
                for p_idx, (cd, cs, ce, c_dur) in enumerate(trial_placements, start=1):
                    schedule_items.append(
                        {
                            "id": new_id("wsi"),
                            "task_id": tid,
                            "split_part": p_idx,
                            "split_total": total_parts,
                            "title": f"{task.get('title')}（{p_idx}/{total_parts}）",
                            "base_title": str(task.get("title") or ""),
                            "date": cd,
                            "start_time": format_hhmm(cs),
                            "end_time": format_hhmm(ce),
                            "duration_minutes": c_dur,
                            "priority": prio,
                            "task_kind": kind,
                            "goal_id": task.get("goal_id"),
                            "goal_title": str(task.get("goal_title") or ""),
                            "goal_tag": str(task.get("goal_tag") or ""),
                            "cognitive_load": cog_load,
                            "due_date": due,
                            "depends_on": deps if p_idx == 1 else [],
                            "is_locked": False,
                            "is_fixed_event": False,
                            "is_all_day": False,
                            "status": str(task.get("status") or "todo"),
                            "source": "ai" if llm_hints else "system",
                            "rationale": f"任务已按「允许拆分」切分为 {total_parts} 段推进，避免单日过载或压缩缓冲。",
                            "accepted": True,
                        }
                    )
                last_cd, _, last_ce, _ = trial_placements[-1]
                placed_end_map[tid] = (last_cd, last_ce)
                continue

        # Could not fit without violating hard constraints or budget -> honest unscheduled entry
        total_rem_budget = sum(max(0, day_avail_mins[d] - day_planned_mins[d]) for _, d in eligible_days)
        if total_rem_budget < dur:
            reason_code = "budget_exceeded"
            reason = f"本周可用时间预算不足（剩余可排 {total_rem_budget} 分钟 < 任务所需 {dur} 分钟），为保护睡眠与缓冲未强行塞入。"
        elif not allow_split and dur >= 60:
            reason_code = "no_contiguous_slot"
            reason = f"可用日期内缺少连续 {dur} 分钟完整空档（建议开启「允许拆分」按 45–60 分钟分段安排）。"
        else:
            reason_code = "cognitive_or_slot_cap"
            reason = f"受「{mode_cfg['label']}」单日高认知负载上限或空档限制，暂未安排，建议调整优先级或移至下周。"

        sugs = []
        if not allow_split and dur >= 60:
            sugs.append({"action": "enable_split", "label": "允许拆分后重排"})
        sugs.append({"action": "defer_next_week", "label": "延至下周"})
        if prio != "P2":
            sugs.append({"action": "lower_priority", "label": "降为可选"})
        _add_unscheduled(task, reason_code, reason, sugs)

    schedule_items.sort(key=lambda x: (str(x.get("date") or ""), str(x.get("start_time") or "99:99"), str(x.get("title") or "")))

    final_budget = compute_weekly_time_budget(
        week_dates=week_dates,
        profile=profile,
        fixed_events=fixed_events,
        mode=eff_mode,
        scheduled_items=schedule_items,
        candidate_tasks=candidate_tasks,
    )
    conflicts = cycle_conflicts + validate_weekly_schedule(
        schedule_items=schedule_items,
        fixed_events=fixed_events,
        profile=profile,
        week_dates=week_dates,
        budget=final_budget,
    )

    # Summarize per-goal planned hours & task count
    goal_alloc_map: Dict[str, Dict[str, Any]] = {}
    for gid, g in goals_by_id.items():
        goal_alloc_map[gid] = {
            "goal_id": gid,
            "title": g.get("title", ""),
            "level": g.get("level", "week"),
            "tag": g.get("tag", ""),
            "progress": int(g.get("progress") or 0),
            "planned_minutes": 0,
            "task_count": 0,
            "unscheduled_count": 0,
            "key_results": g.get("key_results") or [],
        }
    for it in schedule_items:
        gid = str(it.get("goal_id") or "")
        if gid and gid in goal_alloc_map:
            goal_alloc_map[gid]["planned_minutes"] += int(it.get("duration_minutes") or 0)
            goal_alloc_map[gid]["task_count"] += 1
    for ut in unscheduled_tasks:
        gid = str(ut.get("goal_id") or "")
        if gid and gid in goal_alloc_map:
            goal_alloc_map[gid]["unscheduled_count"] += 1

    goals_summary = sorted(
        goal_alloc_map.values(),
        key=lambda x: (-x["planned_minutes"], -x["task_count"], x["progress"]),
    )

    # Build deterministic risk list & summary rationale
    risks: List[str] = list((llm_hints or {}).get("risks") or [])
    if unscheduled_tasks:
        risks.insert(0, f"本周有 {len(unscheduled_tasks)} 项候选任务未能排入（总计 {sum(u['duration_minutes'] for u in unscheduled_tasks)} 分钟），建议拆分、降级或延至下周，切勿通过压缩睡眠硬塞。")
    if final_budget["overflow_minutes"] > 0:
        risks.append(f"候选任务总量超出「{mode_cfg['label']}」周预算约 {round(final_budget['overflow_minutes'] / 60.0, 1)} 小时。")
    zero_alloc_goals = [g["title"] for g in goals_summary if g["level"] == "week" and g["planned_minutes"] == 0]
    if zero_alloc_goals:
        risks.append(f"本周目标「{'、'.join(zero_alloc_goals[:2])}」当前排入 0 分钟，建议补充可执行行动或下调本周预期。")

    rationale = str((llm_hints or {}).get("week_rationale") or "").strip()
    if not rationale:
        planned_h = round(final_budget["planned_minutes"] / 60.0, 1)
        avail_h = round(final_budget["available_task_minutes"] / 60.0, 1)
        buf_h = round(final_budget["buffer_minutes"] / 60.0, 1)
        mutable_cnt = sum(1 for it in schedule_items if not _is_fixed_or_immutable(it))
        fixed_cnt = len(schedule_items) - mutable_cnt
        rationale = (
            f"已按「{mode_cfg['label']}」完成本周排程：严格保护 {fixed_cnt} 项固定/锁定日程并保留约 {buf_h} 小时缓冲，"
            f"在 {avail_h} 小时净预算内排入 {mutable_cnt} 项任务块（共 {planned_h} 小时）"
            + (f"，另有 {len(unscheduled_tasks)} 项因容量或约束限制暂列为未安排任务供你拍板。" if unscheduled_tasks else "，整体节奏可控无冲突。")
        )

    return {
        "mode": eff_mode,
        "schedule_items": schedule_items,
        "unscheduled_tasks": unscheduled_tasks,
        "budget": final_budget,
        "conflicts": conflicts,
        "risks": risks[:6],
        "goals_summary": goals_summary,
        "rationale": rationale,
    }


async def build_llm_weekly_hints(
    *,
    week_key: str,
    week_dates: List[str],
    mode: str,
    user_focus: str,
    goals: List[Dict[str, Any]],
    candidate_tasks: List[Dict[str, Any]],
    budget_preview: Dict[str, Any],
    recent_state_summary: str = "",
    provider_id: Optional[str] = None,
) -> Tuple[Dict[str, Any], str]:
    """Optional semantic layer: asks LLM for priority hints, day affinities & natural rationale.
    Always falls back gracefully to empty hints if no model is configured or call fails.
    """
    if not candidate_tasks:
        return {}, "deterministic-engine"
    try:
        prompt_payload = {
            "week_key": week_key,
            "week_dates": week_dates,
            "mode": mode,
            "user_focus": user_focus,
            "budget_overview": {
                "available_task_hours": round(budget_preview["available_task_minutes"] / 60.0, 1),
                "candidate_total_hours": round(budget_preview["candidate_total_minutes"] / 60.0, 1),
                "overflow_hours": round(budget_preview["overflow_minutes"] / 60.0, 1),
                "daily_available_minutes": {d["date"]: d["available_task_minutes"] for d in budget_preview["days"]},
            },
            "recent_life_state": recent_state_summary,
            "goals": [
                {"id": g["id"], "title": g["title"], "level": g["level"], "tag": g.get("tag", ""), "progress": g.get("progress", 0)}
                for g in goals[:12]
            ],
            "candidate_tasks": [
                {
                    "id": t["id"],
                    "title": t["title"],
                    "priority": t.get("priority", "P1"),
                    "task_kind": t.get("task_kind", "goal_advance"),
                    "duration_minutes": t.get("duration_minutes", 45),
                    "due_date": t.get("due_date", ""),
                    "goal_id": t.get("goal_id"),
                }
                for t in candidate_tasks[:40]
            ],
        }
        sys_prompt = (
            "你是 Clotho 智能周计划编排器的语义规划顾问。时间冲突、作息保护与精确排程由确定性 Python 引擎负责，你只需要输出合法 JSON，提供：\n"
            "1. `week_rationale`: 2 句自然务实的本周整体排程策略说明（不使用 emoji）；\n"
            "2. `risks`: 最多 3 条本周风险提示数组；\n"
            "3. `task_hints`: 以 task_id 为键的对象，每项可选提供 `preferred_date` (YYYY-MM-DD，必须在 week_dates 内)、`priority_boost` (-50~50) 和一句简短 `rationale`（为什么优先或放在这一天，≤32字）。\n"
            "只输出纯 JSON。"
        )
        res = await llm_router.chat(
            messages=[
                {"role": "system", "content": sys_prompt},
                {"role": "user", "content": json.dumps(prompt_payload, ensure_ascii=False)},
            ],
            role="planning",
            temperature=0.25,
            expect_json=True,
            provider_id=provider_id,
            timeout=35.0,
            max_retries=1,
            allow_fallback=True,
        )
        parsed = extract_json_payload(res.content)
        if isinstance(parsed, dict):
            return parsed, f"{res.model_used} + deterministic-engine"
    except Exception:
        pass
    return {}, "deterministic-engine"


def compute_weekly_plan_diff(prev_items: List[Dict[str, Any]], next_items: List[Dict[str, Any]]) -> Dict[str, Any]:
    """Compute crisp structured diff between two weekly schedule snapshots."""
    def _key(it: Dict[str, Any]) -> str:
        tid = str(it.get("task_id") or it.get("id") or "")
        part = it.get("split_part")
        return f"{tid}#p{part}" if part else tid

    prev_map = {_key(it): it for it in (prev_items or []) if it.get("accepted") is not False}
    next_map = {_key(it): it for it in (next_items or []) if it.get("accepted") is not False}

    added: List[Dict[str, Any]] = []
    removed: List[Dict[str, Any]] = []
    moved: List[Dict[str, Any]] = []

    for k, it in next_map.items():
        if k not in prev_map:
            added.append({"task_id": it.get("task_id"), "title": it.get("title"), "date": it.get("date"), "slot": f"{it.get('start_time','')}–{it.get('end_time','')}"})
        else:
            old = prev_map[k]
            if (
                old.get("date") != it.get("date")
                or old.get("start_time") != it.get("start_time")
                or old.get("end_time") != it.get("end_time")
                or int(old.get("duration_minutes") or 0) != int(it.get("duration_minutes") or 0)
            ):
                moved.append(
                    {
                        "task_id": it.get("task_id"),
                        "title": it.get("title"),
                        "from": f"{old.get('date','')} {old.get('start_time','')}–{old.get('end_time','')}",
                        "to": f"{it.get('date','')} {it.get('start_time','')}–{it.get('end_time','')}",
                    }
                )
    for k, old in prev_map.items():
        if k not in next_map:
            removed.append({"task_id": old.get("task_id"), "title": old.get("title"), "date": old.get("date"), "slot": f"{old.get('start_time','')}–{old.get('end_time','')}"})

    parts = []
    if added:
        parts.append(f"新增 {len(added)} 项")
    if moved:
        parts.append(f"调整时间 {len(moved)} 项")
    if removed:
        parts.append(f"移除/取消 {len(removed)} 项")
    summary = "、".join(parts) if parts else "排程项无时间变动"
    return {
        "added": added,
        "moved": moved,
        "removed": removed,
        "summary": summary,
    }
