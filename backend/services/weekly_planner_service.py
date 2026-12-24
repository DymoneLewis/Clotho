"""Weekly Life Planner Service: Orchestrates weekly context, drafts, conflict-checked edits,
non-destructive confirmation into `tasks` + `schedule_versions`, partial revision, and version history.
"""

from __future__ import annotations

import copy
import json
from datetime import datetime, timedelta
from typing import Any, Dict, List, Optional, Tuple

import backend.database as _db_mod
from backend.database import new_id, utc_now_iso
from backend.routers.tasks_router import _ensure_recurring_tasks_for_range, _serialize_task_row
from backend.services.schedule_version_service import ensure_baseline_version, record_schedule_version
from backend.services.sop_utils import format_hhmm, get_local_now, parse_hhmm
from backend.services.weekly_planner_engine import (
    TASK_KIND_META,
    VALID_WEEKLY_MODES,
    WEEKLY_MODE_CONFIG,
    build_llm_weekly_hints,
    compute_weekly_plan_diff,
    compute_weekly_time_budget,
    get_weekly_planner_profile,
    normalize_weekly_planner_profile,
    resolve_week_bounds,
    save_weekly_planner_profile,
    solve_weekly_schedule,
    validate_weekly_schedule,
)


def _safe_json(raw: Any, default: Any) -> Any:
    if isinstance(raw, (dict, list)):
        return raw
    try:
        v = json.loads(raw or "")
        return v if v is not None else default
    except Exception:
        return default


def _is_fixed_task(t: Dict[str, Any]) -> bool:
    if bool(t.get("is_locked")) or bool(t.get("is_fixed_event")):
        return True
    if str(t.get("status") or "").lower() in ("done", "deferred_done", "in_progress"):
        return True
    return False


def _serialize_plan_row(row: Any) -> Dict[str, Any]:
    d = dict(row)
    return {
        "id": d["id"],
        "week_key": d["week_key"],
        "week_start": d["week_start"],
        "week_end": d["week_end"],
        "title": d["title"],
        "status": d["status"],
        "mode": d["mode"],
        "mode_label": WEEKLY_MODE_CONFIG.get(d["mode"], WEEKLY_MODE_CONFIG["normal"])["label"],
        "current_version": int(d.get("current_version") or 1),
        "planned_minutes": int(d.get("planned_minutes") or 0),
        "available_minutes": int(d.get("available_minutes") or 0),
        "budget": _safe_json(d.get("budget_json"), {}),
        "rationale": d.get("rationale") or "",
        "risks": _safe_json(d.get("risks_json"), []),
        "conflicts": _safe_json(d.get("conflicts_json"), []),
        "schedule_items": _safe_json(d.get("schedule_items_json"), []),
        "unscheduled_tasks": _safe_json(d.get("unscheduled_json"), []),
        "goals_summary": _safe_json(d.get("goals_summary_json"), []),
        "user_focus": d.get("user_focus") or "",
        "model_used": d.get("model_used") or "",
        "source_agent_session_id": d.get("source_agent_session_id") or "",
        "created_at": d.get("created_at") or "",
        "updated_at": d.get("updated_at") or "",
    }


def _serialize_revision_row(row: Any) -> Dict[str, Any]:
    d = dict(row)
    return {
        "id": d["id"],
        "weekly_plan_id": d["weekly_plan_id"],
        "version": int(d.get("version") or 1),
        "status": d.get("status") or "draft",
        "mode": d.get("mode") or "normal",
        "mode_label": WEEKLY_MODE_CONFIG.get(d.get("mode") or "normal", WEEKLY_MODE_CONFIG["normal"])["label"],
        "snapshot": _safe_json(d.get("snapshot_json"), {}),
        "diff": _safe_json(d.get("diff_json"), {}),
        "change_summary": d.get("change_summary") or "",
        "change_reason": d.get("change_reason") or "",
        "source": d.get("source") or "ai",
        "user_confirmed": bool(int(d.get("user_confirmed") or 0)),
        "created_at": d.get("created_at") or "",
    }


def _gather_week_inputs(
    *,
    week_key: str,
    week_start: str,
    week_end: str,
    include_task_ids: Optional[List[str]] = None,
) -> Dict[str, Any]:
    with _db_mod.db.session() as conn:
        _ensure_recurring_tasks_for_range(conn, week_start, week_end)

        goal_rows = conn.execute(
            """
            SELECT * FROM goals
            WHERE deleted_at = '' AND is_draft = 0 AND status = 'active'
            ORDER BY CASE level WHEN 'week' THEN 0 WHEN 'month' THEN 1 ELSE 2 END, updated_at DESC
            """
        ).fetchall()
        goals: List[Dict[str, Any]] = []
        goals_by_id: Dict[str, Dict[str, Any]] = {}
        for gr in goal_rows:
            gd = dict(gr)
            krs = [
                dict(kr)
                for kr in conn.execute(
                    "SELECT * FROM key_results WHERE goal_id = ? ORDER BY sort_order ASC",
                    (gd["id"],),
                ).fetchall()
            ]
            gd["key_results"] = krs
            goals.append(gd)
            goals_by_id[gd["id"]] = gd

        # Pull tasks scheduled in this week, due in this week, or unscheduled weekly/backlog todos
        task_rows = conn.execute(
            """
            SELECT * FROM tasks
            WHERE deleted_at = '' AND status NOT IN ('cancelled')
              AND (
                (scheduled_date >= ? AND scheduled_date <= ?)
                OR (due_date >= ? AND due_date <= ? AND status NOT IN ('done', 'deferred_done', 'skipped'))
                OR (scheduled_date = '' AND status IN ('todo', 'deferred', 'partially_completed'))
              )
            ORDER BY
              CASE WHEN scheduled_date = '' THEN 1 ELSE 0 END,
              scheduled_date ASC,
              CASE WHEN start_time = '' THEN 1 ELSE 0 END,
              start_time ASC,
              created_at ASC
            """,
            (week_start, week_end, week_start, week_end),
        ).fetchall()

        all_tasks = [_serialize_task_row(r) for r in task_rows]

        # Recent 3-day life state hint (optional advisory only, never auto-switches without consent)
        tz_name = _db_mod.db.get_setting("timezone", "Asia/Shanghai")
        today_d = get_local_now(tz_name).date()
        state_since = (today_d - timedelta(days=3)).isoformat()
        state_rows = conn.execute(
            """
            SELECT record_date, energy, focus, stress, fulfillment, recovery, mood_tags_json, raw_text
            FROM life_state_logs
            WHERE deleted_at = '' AND record_date >= ?
            ORDER BY record_date DESC, recorded_at DESC
            LIMIT 6
            """,
            (state_since,),
        ).fetchall()

    fixed_events: List[Dict[str, Any]] = []
    candidate_tasks: List[Dict[str, Any]] = []
    include_set = set(include_task_ids) if include_task_ids is not None else None

    for t in all_tasks:
        gid = t.get("goal_id")
        if gid and gid in goals_by_id:
            t["goal_title"] = goals_by_id[gid]["title"]
            t["goal_tag"] = goals_by_id[gid].get("tag") or ""
        else:
            t["goal_title"] = ""
            t["goal_tag"] = ""

        in_week = week_start <= str(t.get("scheduled_date") or "")[:10] <= week_end
        if in_week and _is_fixed_task(t):
            fixed_events.append(t)
        elif str(t.get("status") or "") not in ("done", "deferred_done", "skipped", "expired"):
            if include_set is None or t["id"] in include_set:
                candidate_tasks.append(t)

    # Lightweight advisory mode suggestion based on recent life state
    recent_state_hint = _build_life_state_mode_hint([dict(r) for r in state_rows])

    return {
        "goals": goals,
        "goals_by_id": goals_by_id,
        "fixed_events": fixed_events,
        "candidate_tasks": candidate_tasks,
        "all_week_tasks": all_tasks,
        "recent_state_hint": recent_state_hint,
    }


def _build_life_state_mode_hint(state_rows: List[Dict[str, Any]]) -> Optional[Dict[str, Any]]:
    if not state_rows:
        return None
    energies = [int(r["energy"]) for r in state_rows if r.get("energy") is not None]
    stresses = [int(r["stress"]) for r in state_rows if r.get("stress") is not None]
    recoveries = [int(r["recovery"]) for r in state_rows if r.get("recovery") is not None]
    fulfillments = [int(r["fulfillment"]) for r in state_rows if r.get("fulfillment") is not None]

    avg_e = sum(energies) / len(energies) if energies else None
    avg_s = sum(stresses) / len(stresses) if stresses else None
    avg_r = sum(recoveries) / len(recoveries) if recoveries else None
    avg_f = sum(fulfillments) / len(fulfillments) if fulfillments else None

    if (avg_e is not None and avg_e <= 2.2) or (avg_r is not None and avg_r <= 2.0) or (avg_s is not None and avg_s >= 4.2):
        return {
            "suggested_mode": "recovery",
            "label": "恢复模式",
            "reason": "近 3 天记录显示精力偏低或压力偏紧，建议优先切至「恢复模式」降低本周负荷（由你决定是否采用）。",
        }
    if (avg_e is not None and avg_e <= 3.0) or (avg_s is not None and avg_s >= 3.5):
        return {
            "suggested_mode": "light",
            "label": "轻量模式",
            "reason": "近 3 天状态略显疲惫，建议尝试「轻量模式」留足缓冲，优先保核心事项。",
        }
    if avg_f is not None and avg_f <= 2.5 and (avg_e is None or avg_e >= 3.2):
        return {
            "suggested_mode": "exploration",
            "label": "探索模式",
            "reason": "近期精力尚可但满足感偏低，建议尝试「探索模式」，为有内在兴趣的创作或新方向留出时间。",
        }
    return None


def get_week_overview(week_key: Optional[str] = None, mode: Optional[str] = None) -> Dict[str, Any]:
    tz_name = _db_mod.db.get_setting("timezone", "Asia/Shanghai")
    norm_key, week_start, week_end, week_dates = resolve_week_bounds(week_key, tz_name)
    profile = get_weekly_planner_profile()
    inputs = _gather_week_inputs(week_key=norm_key, week_start=week_start, week_end=week_end)

    with _db_mod.db.session() as conn:
        plan_row = conn.execute(
            """
            SELECT * FROM weekly_plans
            WHERE week_key = ? AND deleted_at = ''
            ORDER BY CASE status WHEN 'draft' THEN 0 WHEN 'active' THEN 1 ELSE 2 END, updated_at DESC
            LIMIT 1
            """,
            (norm_key,),
        ).fetchone()
        plan = _serialize_plan_row(plan_row) if plan_row else None
        revisions_count = 0
        if plan:
            revisions_count = int(
                conn.execute(
                    "SELECT COUNT(*) AS c FROM weekly_plan_revisions WHERE weekly_plan_id = ?",
                    (plan["id"],),
                ).fetchone()["c"]
            )

    eff_mode = mode if mode in VALID_WEEKLY_MODES else (plan["mode"] if plan else profile.get("default_mode", "normal"))
    budget = compute_weekly_time_budget(
        week_dates=week_dates,
        profile=profile,
        fixed_events=inputs["fixed_events"],
        mode=eff_mode,
        scheduled_items=(plan["schedule_items"] if plan else None),
        candidate_tasks=inputs["candidate_tasks"],
    )

    # Enrich goals with candidate & planned minutes
    planned_by_goal: Dict[str, int] = {}
    cand_cnt_by_goal: Dict[str, int] = {}
    for t in inputs["candidate_tasks"] + inputs["fixed_events"]:
        gid = str(t.get("goal_id") or "")
        if gid:
            cand_cnt_by_goal[gid] = cand_cnt_by_goal.get(gid, 0) + 1
    if plan:
        for it in plan.get("schedule_items") or []:
            if it.get("accepted") is False:
                continue
            gid = str(it.get("goal_id") or "")
            if gid:
                planned_by_goal[gid] = planned_by_goal.get(gid, 0) + int(it.get("duration_minutes") or 0)
    else:
        for t in inputs["all_week_tasks"]:
            gid = str(t.get("goal_id") or "")
            if gid and week_start <= str(t.get("scheduled_date") or "")[:10] <= week_end:
                planned_by_goal[gid] = planned_by_goal.get(gid, 0) + int(t.get("duration_minutes") or 0)

    goals_enriched = []
    for g in inputs["goals"]:
        gd = dict(g)
        gd["week_task_count"] = cand_cnt_by_goal.get(g["id"], 0)
        gd["week_planned_minutes"] = planned_by_goal.get(g["id"], 0)
        goals_enriched.append(gd)

    return {
        "week_key": norm_key,
        "week_start": week_start,
        "week_end": week_end,
        "week_dates": week_dates,
        "today": get_local_now(tz_name).date().isoformat(),
        "profile": profile,
        "modes": list(WEEKLY_MODE_CONFIG.values()),
        "task_kinds": TASK_KIND_META,
        "active_mode": eff_mode,
        "plan": plan,
        "revisions_count": revisions_count,
        "goals": goals_enriched,
        "fixed_events": inputs["fixed_events"],
        "candidate_tasks": inputs["candidate_tasks"],
        "budget": budget,
        "recent_state_hint": inputs["recent_state_hint"],
    }


def preview_weekly_budget(
    *,
    week_key: Optional[str] = None,
    mode: str = "normal",
    include_task_ids: Optional[List[str]] = None,
    profile_override: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    tz_name = _db_mod.db.get_setting("timezone", "Asia/Shanghai")
    norm_key, week_start, week_end, week_dates = resolve_week_bounds(week_key, tz_name)
    profile = get_weekly_planner_profile()
    if isinstance(profile_override, dict):
        profile = normalize_weekly_planner_profile(profile_override, fallback=profile)
    inputs = _gather_week_inputs(
        week_key=norm_key,
        week_start=week_start,
        week_end=week_end,
        include_task_ids=include_task_ids,
    )
    budget = compute_weekly_time_budget(
        week_dates=week_dates,
        profile=profile,
        fixed_events=inputs["fixed_events"],
        mode=mode,
        candidate_tasks=inputs["candidate_tasks"],
    )
    return {
        "week_key": norm_key,
        "week_start": week_start,
        "week_end": week_end,
        "budget": budget,
    }


def _record_plan_revision(
    conn,
    *,
    plan_id: str,
    version: int,
    status: str,
    mode: str,
    snapshot: Dict[str, Any],
    diff: Dict[str, Any],
    change_summary: str,
    change_reason: str,
    source: str,
    user_confirmed: bool,
) -> Dict[str, Any]:
    rid = new_id("wpr")
    now = utc_now_iso()
    conn.execute(
        """
        INSERT INTO weekly_plan_revisions (
            id, weekly_plan_id, version, status, mode,
            snapshot_json, diff_json, change_summary, change_reason,
            source, user_confirmed, created_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            rid,
            plan_id,
            version,
            status,
            mode,
            json.dumps(snapshot, ensure_ascii=False),
            json.dumps(diff, ensure_ascii=False),
            change_summary[:200],
            change_reason[:300],
            source,
            1 if user_confirmed else 0,
            now,
        ),
    )
    row = conn.execute("SELECT * FROM weekly_plan_revisions WHERE id = ?", (rid,)).fetchone()
    return _serialize_revision_row(row)


async def generate_weekly_plan_draft(
    *,
    week_key: Optional[str] = None,
    mode: Optional[str] = None,
    user_focus: str = "",
    include_task_ids: Optional[List[str]] = None,
    use_llm: bool = True,
    provider_id: Optional[str] = None,
    source_agent_session_id: str = "",
) -> Dict[str, Any]:
    tz_name = _db_mod.db.get_setting("timezone", "Asia/Shanghai")
    norm_key, week_start, week_end, week_dates = resolve_week_bounds(week_key, tz_name)
    profile = get_weekly_planner_profile()
    eff_mode = mode if mode in VALID_WEEKLY_MODES else profile.get("default_mode", "normal")
    inputs = _gather_week_inputs(
        week_key=norm_key,
        week_start=week_start,
        week_end=week_end,
        include_task_ids=include_task_ids,
    )

    budget_preview = compute_weekly_time_budget(
        week_dates=week_dates,
        profile=profile,
        fixed_events=inputs["fixed_events"],
        mode=eff_mode,
        candidate_tasks=inputs["candidate_tasks"],
    )

    llm_hints: Dict[str, Any] = {}
    model_used = "deterministic-engine"
    if use_llm and inputs["candidate_tasks"]:
        state_summary = inputs["recent_state_hint"]["reason"] if inputs["recent_state_hint"] else ""
        llm_hints, model_used = await build_llm_weekly_hints(
            week_key=norm_key,
            week_dates=week_dates,
            mode=eff_mode,
            user_focus=user_focus,
            goals=inputs["goals"],
            candidate_tasks=inputs["candidate_tasks"],
            budget_preview=budget_preview,
            recent_state_summary=state_summary,
            provider_id=provider_id,
        )

    solved = solve_weekly_schedule(
        week_dates=week_dates,
        profile=profile,
        mode=eff_mode,
        fixed_events=inputs["fixed_events"],
        candidate_tasks=inputs["candidate_tasks"],
        goals_by_id=inputs["goals_by_id"],
        llm_hints=llm_hints,
    )

    now = utc_now_iso()
    title = f"{norm_key} 智能周计划（{WEEKLY_MODE_CONFIG[eff_mode]['label']}）"

    with _db_mod.db.session() as conn:
        existing_row = conn.execute(
            "SELECT * FROM weekly_plans WHERE week_key = ? AND deleted_at = '' ORDER BY updated_at DESC LIMIT 1",
            (norm_key,),
        ).fetchone()

        if existing_row:
            plan_id = existing_row["id"]
            prev_items = _safe_json(existing_row["schedule_items_json"], [])
            next_ver = int(existing_row["current_version"] or 1) + 1
            diff = compute_weekly_plan_diff(prev_items, solved["schedule_items"])
            conn.execute(
                """
                UPDATE weekly_plans
                SET title = ?, status = 'draft', mode = ?, current_version = ?,
                    planned_minutes = ?, available_minutes = ?,
                    budget_json = ?, rationale = ?, risks_json = ?, conflicts_json = ?,
                    schedule_items_json = ?, unscheduled_json = ?, goals_summary_json = ?,
                    user_focus = ?, model_used = ?, updated_at = ?
                WHERE id = ?
                """,
                (
                    title,
                    eff_mode,
                    next_ver,
                    int(solved["budget"]["planned_minutes"]),
                    int(solved["budget"]["available_task_minutes"]),
                    json.dumps(solved["budget"], ensure_ascii=False),
                    solved["rationale"],
                    json.dumps(solved["risks"], ensure_ascii=False),
                    json.dumps(solved["conflicts"], ensure_ascii=False),
                    json.dumps(solved["schedule_items"], ensure_ascii=False),
                    json.dumps(solved["unscheduled_tasks"], ensure_ascii=False),
                    json.dumps(solved["goals_summary"], ensure_ascii=False),
                    user_focus.strip(),
                    model_used,
                    now,
                    plan_id,
                ),
            )
        else:
            plan_id = new_id("wpl")
            next_ver = 1
            diff = compute_weekly_plan_diff([], solved["schedule_items"])
            conn.execute(
                """
                INSERT INTO weekly_plans (
                    id, week_key, week_start, week_end, title, status, mode, current_version,
                    planned_minutes, available_minutes, budget_json, rationale, risks_json,
                    conflicts_json, schedule_items_json, unscheduled_json, goals_summary_json,
                    user_focus, model_used, source_agent_session_id, deleted_at, created_at, updated_at
                )
                VALUES (?, ?, ?, ?, ?, 'draft', ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', ?, ?)
                """,
                (
                    plan_id,
                    norm_key,
                    week_start,
                    week_end,
                    title,
                    eff_mode,
                    int(solved["budget"]["planned_minutes"]),
                    int(solved["budget"]["available_task_minutes"]),
                    json.dumps(solved["budget"], ensure_ascii=False),
                    solved["rationale"],
                    json.dumps(solved["risks"], ensure_ascii=False),
                    json.dumps(solved["conflicts"], ensure_ascii=False),
                    json.dumps(solved["schedule_items"], ensure_ascii=False),
                    json.dumps(solved["unscheduled_tasks"], ensure_ascii=False),
                    json.dumps(solved["goals_summary"], ensure_ascii=False),
                    user_focus.strip(),
                    model_used,
                    source_agent_session_id,
                    now,
                    now,
                ),
            )

        snapshot = {
            "mode": eff_mode,
            "schedule_items": solved["schedule_items"],
            "unscheduled_tasks": solved["unscheduled_tasks"],
            "budget": solved["budget"],
            "rationale": solved["rationale"],
            "risks": solved["risks"],
            "conflicts": solved["conflicts"],
        }
        _record_plan_revision(
            conn,
            plan_id=plan_id,
            version=next_ver,
            status="draft",
            mode=eff_mode,
            snapshot=snapshot,
            diff=diff,
            change_summary=diff["summary"],
            change_reason=user_focus.strip() or f"生成「{WEEKLY_MODE_CONFIG[eff_mode]['label']}」周计划草案",
            source="ai" if llm_hints else "system",
            user_confirmed=False,
        )
        row = conn.execute("SELECT * FROM weekly_plans WHERE id = ?", (plan_id,)).fetchone()
    return _serialize_plan_row(row)


def get_weekly_plan(plan_id: str) -> Dict[str, Any]:
    with _db_mod.db.session() as conn:
        row = conn.execute("SELECT * FROM weekly_plans WHERE id = ? AND deleted_at = ''", (plan_id,)).fetchone()
        if not row:
            raise KeyError("未找到该周计划。")
    return _serialize_plan_row(row)


def update_weekly_plan(
    plan_id: str,
    *,
    title: Optional[str] = None,
    mode: Optional[str] = None,
    user_focus: Optional[str] = None,
    schedule_items: Optional[List[Dict[str, Any]]] = None,
    change_reason: str = "",
    record_revision: bool = False,
) -> Dict[str, Any]:
    """Edit weekly plan items or mode, immediately re-running conflict detection & budget calculation."""
    plan = get_weekly_plan(plan_id)
    tz_name = _db_mod.db.get_setting("timezone", "Asia/Shanghai")
    norm_key, week_start, week_end, week_dates = resolve_week_bounds(plan["week_key"], tz_name)
    profile = get_weekly_planner_profile()
    inputs = _gather_week_inputs(week_key=norm_key, week_start=week_start, week_end=week_end)

    eff_mode = mode if mode in VALID_WEEKLY_MODES else plan["mode"]
    eff_title = title.strip() if isinstance(title, str) and title.strip() else plan["title"]
    eff_focus = user_focus.strip() if isinstance(user_focus, str) else plan["user_focus"]
    prev_items = plan["schedule_items"]

    next_items = copy.deepcopy(schedule_items) if isinstance(schedule_items, list) else copy.deepcopy(prev_items)
    # Normalize times & recalculate duration for edited items
    for it in next_items:
        st = str(it.get("start_time") or "").strip()
        et = str(it.get("end_time") or "").strip()
        sm, em = parse_hhmm(st), parse_hhmm(et)
        if sm is not None and em is not None and em > sm:
            it["start_time"] = format_hhmm(sm)
            it["end_time"] = format_hhmm(em)
            it["duration_minutes"] = em - sm
        elif sm is not None and int(it.get("duration_minutes") or 0) > 0:
            dur = max(15, min(360, int(it["duration_minutes"])))
            it["start_time"] = format_hhmm(sm)
            it["end_time"] = format_hhmm(min(23 * 60 + 55, sm + dur))
            it["duration_minutes"] = parse_hhmm(it["end_time"]) - sm
    next_items.sort(key=lambda x: (str(x.get("date") or ""), str(x.get("start_time") or "99:99")))

    recalc_budget = compute_weekly_time_budget(
        week_dates=week_dates,
        profile=profile,
        fixed_events=inputs["fixed_events"],
        mode=eff_mode,
        scheduled_items=next_items,
        candidate_tasks=inputs["candidate_tasks"],
    )
    recalc_conflicts = validate_weekly_schedule(
        schedule_items=next_items,
        fixed_events=inputs["fixed_events"],
        profile=profile,
        week_dates=week_dates,
        budget=recalc_budget,
    )

    now = utc_now_iso()
    next_ver = plan["current_version"] + (1 if record_revision else 0)
    next_status = "draft" if (schedule_items is not None or mode is not None) else plan["status"]

    with _db_mod.db.session() as conn:
        conn.execute(
            """
            UPDATE weekly_plans
            SET title = ?, status = ?, mode = ?, current_version = ?,
                planned_minutes = ?, available_minutes = ?,
                budget_json = ?, conflicts_json = ?, schedule_items_json = ?,
                user_focus = ?, updated_at = ?
            WHERE id = ?
            """,
            (
                eff_title,
                next_status,
                eff_mode,
                next_ver,
                int(recalc_budget["planned_minutes"]),
                int(recalc_budget["available_task_minutes"]),
                json.dumps(recalc_budget, ensure_ascii=False),
                json.dumps(recalc_conflicts, ensure_ascii=False),
                json.dumps(next_items, ensure_ascii=False),
                eff_focus,
                now,
                plan_id,
            ),
        )
        if record_revision:
            diff = compute_weekly_plan_diff(prev_items, next_items)
            _record_plan_revision(
                conn,
                plan_id=plan_id,
                version=next_ver,
                status="draft",
                mode=eff_mode,
                snapshot={
                    "mode": eff_mode,
                    "schedule_items": next_items,
                    "unscheduled_tasks": plan["unscheduled_tasks"],
                    "budget": recalc_budget,
                    "rationale": plan["rationale"],
                    "risks": plan["risks"],
                    "conflicts": recalc_conflicts,
                },
                diff=diff,
                change_summary=diff["summary"],
                change_reason=change_reason.strip() or "用户手动调整周计划",
                source="user",
                user_confirmed=False,
            )
        row = conn.execute("SELECT * FROM weekly_plans WHERE id = ?", (plan_id,)).fetchone()
    return _serialize_plan_row(row)


def confirm_weekly_plan(
    plan_id: str,
    *,
    change_reason: str = "",
    force_ignore_warnings: bool = False,
) -> Dict[str, Any]:
    """Commit user-approved weekly plan draft into `tasks` & `schedule_versions` without touching locked/completed tasks."""
    plan = get_weekly_plan(plan_id)
    tz_name = _db_mod.db.get_setting("timezone", "Asia/Shanghai")
    norm_key, week_start, week_end, week_dates = resolve_week_bounds(plan["week_key"], tz_name)
    profile = get_weekly_planner_profile()
    inputs = _gather_week_inputs(week_key=norm_key, week_start=week_start, week_end=week_end)

    items = plan["schedule_items"]
    recalc_budget = compute_weekly_time_budget(
        week_dates=week_dates,
        profile=profile,
        fixed_events=inputs["fixed_events"],
        mode=plan["mode"],
        scheduled_items=items,
        candidate_tasks=inputs["candidate_tasks"],
    )
    conflicts = validate_weekly_schedule(
        schedule_items=items,
        fixed_events=inputs["fixed_events"],
        profile=profile,
        week_dates=week_dates,
        budget=recalc_budget,
    )
    blocking = [c for c in conflicts if c.get("severity") == "error"]
    if blocking and not force_ignore_warnings:
        raise ValueError(f"当前计划存在 {len(blocking)} 处硬约束冲突，请先调整后再确认：{blocking[0]['message']}")

    accepted_adjustable = [
        it
        for it in items
        if it.get("accepted") is not False and not bool(it.get("is_locked")) and not bool(it.get("is_fixed_event"))
    ]
    affected_dates = sorted({str(it.get("date") or "")[:10] for it in accepted_adjustable if it.get("date")})

    # Step 1: Ensure every affected day has a baseline schedule version snapshot before mutating `tasks`
    for d_str in affected_dates:
        ensure_baseline_version(d_str, label="周计划确认前快照")

    now = utc_now_iso()
    updated_count = 0
    created_split_count = 0
    touched_primary_tids = set()

    with _db_mod.db.session() as conn:
        for it in accepted_adjustable:
            tid = str(it.get("task_id") or "").strip()
            dt = str(it.get("date") or "")[:10]
            st = str(it.get("start_time") or "").strip()
            et = str(it.get("end_time") or "").strip()
            dur = max(15, int(it.get("duration_minutes") or 45))
            if not dt:
                continue

            existing = conn.execute("SELECT * FROM tasks WHERE id = ? AND deleted_at = ''", (tid,)).fetchone() if tid else None
            # Strict safety guard: never overwrite locked, fixed, done, or in-progress tasks
            if existing and (
                int(existing["is_locked"] or 0) == 1
                or int(existing["is_fixed_event"] or 0) == 1
                or existing["status"] in ("done", "deferred_done", "in_progress")
            ):
                continue

            split_part = int(it.get("split_part") or 0)
            if existing and (split_part <= 1) and tid not in touched_primary_tids:
                new_title = str(it.get("title") or existing["title"]).strip()
                conn.execute(
                    """
                    UPDATE tasks
                    SET title = ?, scheduled_date = ?, start_time = ?, end_time = ?,
                        duration_minutes = ?, priority = ?, updated_at = ?
                    WHERE id = ?
                    """,
                    (
                        new_title,
                        dt,
                        st,
                        et,
                        dur,
                        str(it.get("priority") or existing["priority"]),
                        now,
                        tid,
                    ),
                )
                touched_primary_tids.add(tid)
                updated_count += 1
            else:
                new_tid = new_id("tsk")
                base_desc = (existing["description"] if existing else "") or ""
                conn.execute(
                    """
                    INSERT INTO tasks (
                        id, title, description, priority, plan_level, scheduled_date,
                        start_time, end_time, duration_minutes, status, is_locked,
                        due_date, task_kind, allow_split, cognitive_load, goal_id,
                        deleted_at, notion_page_id, created_at, updated_at
                    )
                    VALUES (?, ?, ?, ?, 'day', ?, ?, ?, ?, 'todo', 0, ?, ?, ?, ?, ?, '', '', ?, ?)
                    """,
                    (
                        new_tid,
                        str(it.get("title") or "周计划任务").strip(),
                        base_desc,
                        str(it.get("priority") or "P1"),
                        dt,
                        st,
                        et,
                        dur,
                        str(it.get("due_date") or (existing["due_date"] if existing else "")),
                        str(it.get("task_kind") or (existing["task_kind"] if existing else "goal_advance")),
                        1 if it.get("split_part") else 0,
                        str(it.get("cognitive_load") or (existing["cognitive_load"] if existing else "")),
                        it.get("goal_id") or (existing["goal_id"] if existing else None),
                        now,
                        now,
                    ),
                )
                it["task_id"] = new_tid
                created_split_count += 1

        # Compare against last confirmed revision if any
        last_conf = conn.execute(
            """
            SELECT snapshot_json FROM weekly_plan_revisions
            WHERE weekly_plan_id = ? AND status = 'confirmed'
            ORDER BY version DESC LIMIT 1
            """,
            (plan_id,),
        ).fetchone()
        prev_confirmed_items = _safe_json(last_conf["snapshot_json"], {}).get("schedule_items", []) if last_conf else []
        diff = compute_weekly_plan_diff(prev_confirmed_items, items)
        next_ver = int(plan["current_version"] or 1) + 1

        conn.execute(
            """
            UPDATE weekly_plans
            SET status = 'active', current_version = ?,
                planned_minutes = ?, available_minutes = ?,
                budget_json = ?, conflicts_json = ?, schedule_items_json = ?, updated_at = ?
            WHERE id = ?
            """,
            (
                next_ver,
                int(recalc_budget["planned_minutes"]),
                int(recalc_budget["available_task_minutes"]),
                json.dumps(recalc_budget, ensure_ascii=False),
                json.dumps(conflicts, ensure_ascii=False),
                json.dumps(items, ensure_ascii=False),
                now,
                plan_id,
            ),
        )
        rev = _record_plan_revision(
            conn,
            plan_id=plan_id,
            version=next_ver,
            status="confirmed",
            mode=plan["mode"],
            snapshot={
                "mode": plan["mode"],
                "schedule_items": items,
                "unscheduled_tasks": plan["unscheduled_tasks"],
                "budget": recalc_budget,
                "rationale": plan["rationale"],
                "risks": plan["risks"],
                "conflicts": conflicts,
            },
            diff=diff,
            change_summary=diff["summary"],
            change_reason=change_reason.strip() or f"用户确认周计划 {norm_key} 正式生效",
            source="user",
            user_confirmed=True,
        )
        updated_plan_row = conn.execute("SELECT * FROM weekly_plans WHERE id = ?", (plan_id,)).fetchone()

    # Step 2: Save post-commit schedule version snapshots for each affected day
    for d_str in affected_dates:
        record_schedule_version(
            d_str,
            label=f"周计划 {norm_key} v{next_ver}",
            trigger_source="weekly_plan_confirm",
            change_summary=f"周计划确认落盘（更新 {updated_count} 项、拆分新建 {created_split_count} 项）",
        )

    return {
        "plan": _serialize_plan_row(updated_plan_row),
        "revision": rev,
        "updated_tasks_count": updated_count,
        "created_split_tasks_count": created_split_count,
        "affected_dates": affected_dates,
    }


async def revise_weekly_plan(
    plan_id: str,
    *,
    reason: str = "",
    mode: Optional[str] = None,
    target_dates: Optional[List[str]] = None,
    use_llm: bool = True,
    provider_id: Optional[str] = None,
) -> Dict[str, Any]:
    """Regenerate either selected dates (partial revise) or the whole week into a new draft revision."""
    plan = get_weekly_plan(plan_id)
    tz_name = _db_mod.db.get_setting("timezone", "Asia/Shanghai")
    norm_key, week_start, week_end, week_dates = resolve_week_bounds(plan["week_key"], tz_name)
    profile = get_weekly_planner_profile()
    eff_mode = mode if mode in VALID_WEEKLY_MODES else plan["mode"]
    inputs = _gather_week_inputs(week_key=norm_key, week_start=week_start, week_end=week_end)

    budget_preview = compute_weekly_time_budget(
        week_dates=week_dates,
        profile=profile,
        fixed_events=inputs["fixed_events"],
        mode=eff_mode,
        candidate_tasks=inputs["candidate_tasks"],
    )
    llm_hints: Dict[str, Any] = {}
    model_used = "deterministic-engine"
    if use_llm and inputs["candidate_tasks"]:
        llm_hints, model_used = await build_llm_weekly_hints(
            week_key=norm_key,
            week_dates=week_dates,
            mode=eff_mode,
            user_focus=reason or plan["user_focus"],
            goals=inputs["goals"],
            candidate_tasks=inputs["candidate_tasks"],
            budget_preview=budget_preview,
            provider_id=provider_id,
        )

    solved = solve_weekly_schedule(
        week_dates=week_dates,
        profile=profile,
        mode=eff_mode,
        fixed_events=inputs["fixed_events"],
        candidate_tasks=inputs["candidate_tasks"],
        goals_by_id=inputs["goals_by_id"],
        llm_hints=llm_hints,
        target_dates=target_dates,
        existing_items=plan["schedule_items"],
    )

    now = utc_now_iso()
    next_ver = int(plan["current_version"] or 1) + 1
    diff = compute_weekly_plan_diff(plan["schedule_items"], solved["schedule_items"])
    scope_desc = f"局部重排（{', '.join(target_dates)}）" if target_dates else "整周重排"

    with _db_mod.db.session() as conn:
        conn.execute(
            """
            UPDATE weekly_plans
            SET status = 'draft', mode = ?, current_version = ?,
                planned_minutes = ?, available_minutes = ?,
                budget_json = ?, rationale = ?, risks_json = ?, conflicts_json = ?,
                schedule_items_json = ?, unscheduled_json = ?, goals_summary_json = ?,
                model_used = ?, updated_at = ?
            WHERE id = ?
            """,
            (
                eff_mode,
                next_ver,
                int(solved["budget"]["planned_minutes"]),
                int(solved["budget"]["available_task_minutes"]),
                json.dumps(solved["budget"], ensure_ascii=False),
                solved["rationale"],
                json.dumps(solved["risks"], ensure_ascii=False),
                json.dumps(solved["conflicts"], ensure_ascii=False),
                json.dumps(solved["schedule_items"], ensure_ascii=False),
                json.dumps(solved["unscheduled_tasks"], ensure_ascii=False),
                json.dumps(solved["goals_summary"], ensure_ascii=False),
                model_used,
                now,
                plan_id,
            ),
        )
        _record_plan_revision(
            conn,
            plan_id=plan_id,
            version=next_ver,
            status="draft",
            mode=eff_mode,
            snapshot={
                "mode": eff_mode,
                "schedule_items": solved["schedule_items"],
                "unscheduled_tasks": solved["unscheduled_tasks"],
                "budget": solved["budget"],
                "rationale": solved["rationale"],
                "risks": solved["risks"],
                "conflicts": solved["conflicts"],
            },
            diff=diff,
            change_summary=diff["summary"],
            change_reason=(reason.strip() or scope_desc),
            source="ai" if llm_hints else "system",
            user_confirmed=False,
        )
        row = conn.execute("SELECT * FROM weekly_plans WHERE id = ?", (plan_id,)).fetchone()
    return _serialize_plan_row(row)


def apply_unscheduled_task_action(plan_id: str, task_id: str, action: str) -> Dict[str, Any]:
    """Quick disposition for an unscheduled task: enable_split | defer_next_week | lower_priority | remove_from_week."""
    plan = get_weekly_plan(plan_id)
    tz_name = _db_mod.db.get_setting("timezone", "Asia/Shanghai")
    norm_key, week_start, week_end, week_dates = resolve_week_bounds(plan["week_key"], tz_name)
    now = utc_now_iso()

    with _db_mod.db.session() as conn:
        row = conn.execute("SELECT * FROM tasks WHERE id = ? AND deleted_at = ''", (task_id,)).fetchone()
        if not row:
            raise KeyError("未找到该任务。")

        if action == "enable_split":
            conn.execute("UPDATE tasks SET allow_split = 1, updated_at = ? WHERE id = ?", (now, task_id))
        elif action == "defer_next_week":
            next_mon = (datetime.strptime(week_start, "%Y-%m-%d").date() + timedelta(days=7)).isoformat()
            conn.execute(
                "UPDATE tasks SET scheduled_date = ?, start_time = '', end_time = '', status = 'deferred', defer_reason = '本周预算不足，主动延至下周', updated_at = ? WHERE id = ?",
                (next_mon, now, task_id),
            )
        elif action == "lower_priority":
            conn.execute("UPDATE tasks SET priority = 'P2', task_kind = 'optional', updated_at = ? WHERE id = ?", (now, task_id))
        elif action == "remove_from_week":
            conn.execute(
                "UPDATE tasks SET scheduled_date = '', start_time = '', end_time = '', updated_at = ? WHERE id = ?",
                (now, task_id),
            )
        else:
            raise ValueError(f"不支持的处置操作：{action}")

    # Remove from unscheduled list immediately if deferred/removed, or re-solve deterministically if split enabled
    if action == "enable_split":
        profile = get_weekly_planner_profile()
        inputs = _gather_week_inputs(week_key=norm_key, week_start=week_start, week_end=week_end)
        solved = solve_weekly_schedule(
            week_dates=week_dates,
            profile=profile,
            mode=plan["mode"],
            fixed_events=inputs["fixed_events"],
            candidate_tasks=inputs["candidate_tasks"],
            goals_by_id=inputs["goals_by_id"],
        )
        return update_weekly_plan(
            plan_id,
            schedule_items=solved["schedule_items"],
            change_reason="开启任务拆分并重新排程",
            record_revision=True,
        )

    rem_unsched = [u for u in (plan["unscheduled_tasks"] or []) if str(u.get("task_id")) != task_id]
    with _db_mod.db.session() as conn:
        conn.execute(
            "UPDATE weekly_plans SET unscheduled_json = ?, updated_at = ? WHERE id = ?",
            (json.dumps(rem_unsched, ensure_ascii=False), now, plan_id),
        )
        updated_row = conn.execute("SELECT * FROM weekly_plans WHERE id = ?", (plan_id,)).fetchone()
    return _serialize_plan_row(updated_row)


def list_weekly_plan_revisions(plan_id: str) -> List[Dict[str, Any]]:
    get_weekly_plan(plan_id)
    with _db_mod.db.session() as conn:
        rows = conn.execute(
            "SELECT * FROM weekly_plan_revisions WHERE weekly_plan_id = ? ORDER BY version DESC",
            (plan_id,),
        ).fetchall()
    return [_serialize_revision_row(r) for r in rows]


def restore_weekly_plan_revision(plan_id: str, target_version: int) -> Dict[str, Any]:
    """Restore any historical revision as a new draft version (lossless history; user confirms to push to tasks)."""
    plan = get_weekly_plan(plan_id)
    with _db_mod.db.session() as conn:
        rev_row = conn.execute(
            "SELECT * FROM weekly_plan_revisions WHERE weekly_plan_id = ? AND version = ?",
            (plan_id, target_version),
        ).fetchone()
        if not rev_row:
            raise KeyError(f"未找到 v{target_version} 版本快照。")
        snap = _safe_json(rev_row["snapshot_json"], {})
        restored_items = snap.get("schedule_items") or []
        restored_unsched = snap.get("unscheduled_tasks") or []
        restored_budget = snap.get("budget") or plan["budget"]
        restored_mode = snap.get("mode") or plan["mode"]
        restored_rationale = snap.get("rationale") or plan["rationale"]
        restored_risks = snap.get("risks") or []
        restored_conflicts = snap.get("conflicts") or []

        diff = compute_weekly_plan_diff(plan["schedule_items"], restored_items)
        next_ver = int(plan["current_version"] or 1) + 1
        now = utc_now_iso()

        conn.execute(
            """
            UPDATE weekly_plans
            SET status = 'draft', mode = ?, current_version = ?,
                planned_minutes = ?, available_minutes = ?,
                budget_json = ?, rationale = ?, risks_json = ?, conflicts_json = ?,
                schedule_items_json = ?, unscheduled_json = ?, updated_at = ?
            WHERE id = ?
            """,
            (
                restored_mode,
                next_ver,
                int(restored_budget.get("planned_minutes") or 0),
                int(restored_budget.get("available_task_minutes") or 0),
                json.dumps(restored_budget, ensure_ascii=False),
                restored_rationale,
                json.dumps(restored_risks, ensure_ascii=False),
                json.dumps(restored_conflicts, ensure_ascii=False),
                json.dumps(restored_items, ensure_ascii=False),
                json.dumps(restored_unsched, ensure_ascii=False),
                now,
                plan_id,
            ),
        )
        new_rev = _record_plan_revision(
            conn,
            plan_id=plan_id,
            version=next_ver,
            status="draft",
            mode=restored_mode,
            snapshot=snap,
            diff=diff,
            change_summary=diff["summary"],
            change_reason=f"从历史版本 v{target_version} 恢复为草案",
            source="user",
            user_confirmed=False,
        )
        row = conn.execute("SELECT * FROM weekly_plans WHERE id = ?", (plan_id,)).fetchone()
    return {
        "plan": _serialize_plan_row(row),
        "revision": new_rev,
    }
