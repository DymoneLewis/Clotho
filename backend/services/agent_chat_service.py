from __future__ import annotations

import asyncio
import json
from datetime import date, timedelta
from typing import Any, AsyncIterator, Dict, List, Optional

from backend.database import db, new_id, utc_now_iso
from backend.services.llm_router import extract_json_payload, llm_router
from backend.services.sop_engine import (
    current_period_key,
    get_local_now,
    next_period_key,
    normalize_kr_weights,
    sop_engine,
)
from backend.services.sop_utils import compute_objective_progress

AGENT_MODULES = ("today", "drafts", "goals", "reviews")


def _sse_event(event_name: str, data: Dict[str, Any]) -> str:
    return f"event: {event_name}\ndata: {json.dumps(data, ensure_ascii=False)}\n\n"


def _shorten_tab_title(text: str, max_len: int = 8) -> str:
    s = str(text or "").strip()
    if len(s) <= max_len:
        return s
    return s[:max_len].rstrip() + "…"


def _safe_json_loads(raw: Any, default: Any) -> Any:
    if isinstance(raw, (dict, list)):
        return raw
    try:
        val = json.loads(raw or "")
        return val if val is not None else default
    except Exception:
        return default


class AgentChatService:
    """Conversational Agent Planning Service for low-cognitive-load OKR & Plan creation."""

    def __init__(self, database=db, router=llm_router, engine=sop_engine) -> None:
        self.db = database
        self.llm = router
        self.engine = engine
        self._active_runs: Dict[str, Dict[str, Any]] = {}

    def _deserialize_session(self, row: Dict[str, Any], messages: Optional[List[Dict[str, Any]]] = None) -> Dict[str, Any]:
        out = dict(row)
        out["draft"] = _safe_json_loads(out.pop("draft_json", "{}"), {})
        out["questions"] = _safe_json_loads(out.pop("questions_json", "[]"), [])
        out["workload_check"] = _safe_json_loads(out.pop("workload_check_json", "{}"), {})
        if messages is not None:
            parsed_msgs = []
            for m in messages:
                md = dict(m)
                md["payload"] = _safe_json_loads(md.pop("payload_json", "{}"), {})
                parsed_msgs.append(md)
            out["messages"] = parsed_msgs
            # For plan sessions with a ready/archived draft, attach live Growth Profile micro-challenges
            if out.get("module") == "drafts" and out.get("stage") in ("draft_ready", "archived"):
                try:
                    from backend.services.growth_service import list_active_micro_challenges
                    out["recommended_challenges"] = list_active_micro_challenges(
                        [out.get("id") or "", out.get("adopted_entity_id") or ""]
                    )
                except Exception:
                    out["recommended_challenges"] = []
        return out

    def list_sessions(self, module: Optional[str] = None, limit: int = 30) -> List[Dict[str, Any]]:
        clauses = ["deleted_at = ''"]
        params: List[Any] = []
        if module in AGENT_MODULES:
            clauses.append("module = ?")
            params.append(module)
        where = "WHERE " + " AND ".join(clauses)
        with self.db.session() as conn:
            rows = [
                dict(r)
                for r in conn.execute(
                    f"""
                    SELECT s.*,
                           (SELECT COUNT(*) FROM agent_messages m WHERE m.session_id = s.id) AS message_count
                    FROM agent_sessions s
                    {where}
                    ORDER BY CASE WHEN s.status = 'active' THEN 0 ELSE 1 END, s.updated_at DESC
                    LIMIT ?
                    """,
                    params + [limit],
                ).fetchall()
            ]
        return [self._deserialize_session(r) for r in rows]

    def get_session(self, session_id: str) -> Optional[Dict[str, Any]]:
        with self.db.session() as conn:
            row = conn.execute(
                "SELECT * FROM agent_sessions WHERE id = ? AND deleted_at = ''",
                (session_id,),
            ).fetchone()
            if not row:
                return None
            msgs = [
                dict(r)
                for r in conn.execute(
                    "SELECT * FROM agent_messages WHERE session_id = ? ORDER BY created_at ASC, rowid ASC",
                    (session_id,),
                ).fetchall()
            ]
        return self._deserialize_session(dict(row), msgs)

    def create_session(
        self,
        *,
        module: str,
        title: str = "",
        level: str = "",
        period_key: str = "",
        source_goal_id: str = "",
    ) -> Dict[str, Any]:
        if module not in AGENT_MODULES:
            raise ValueError("module 必须为 today / drafts / goals / reviews。")
        sid = new_id("ags")
        now = utc_now_iso()
        tz_name = self.db.get_setting("timezone", "Asia/Shanghai")
        local_now = get_local_now(tz_name)
        default_lvl_map = {"today": "day", "drafts": "week", "goals": "month", "reviews": "week"}
        eff_level = level if level in ("year", "month", "week", "day") else default_lvl_map.get(module, "week")
        eff_period = (period_key or "").strip() or (
            current_period_key(eff_level, local_now)
            if module in ("goals", "today", "reviews")
            else next_period_key(eff_level, local_now)
        )
        default_title_map = {
            "today": "新日程对话",
            "drafts": "新计划对话",
            "goals": "新目标对话",
            "reviews": "新复盘对话",
        }
        eff_title = (title or "").strip() or default_title_map.get(module, "新对话")

        with self.db.session() as conn:
            conn.execute(
                """
                INSERT INTO agent_sessions (
                    id, module, title, level, period_key, status, stage,
                    draft_json, questions_json, workload_check_json,
                    adopted_entity_type, adopted_entity_id, source_goal_id,
                    deleted_at, created_at, updated_at
                )
                VALUES (?, ?, ?, ?, ?, 'active', 'collecting', '{}', '[]', '{}', '', '', ?, '', ?, ?)
                """,
                (sid, module, eff_title, eff_level, eff_period, source_goal_id or "", now, now),
            )
        return self.get_session(sid)  # type: ignore[return-value]

    def delete_session(self, session_id: str) -> bool:
        now = utc_now_iso()
        with self.db.session() as conn:
            cur = conn.execute(
                "UPDATE agent_sessions SET deleted_at = ?, updated_at = ? WHERE id = ? AND deleted_at = ''",
                (now, now, session_id),
            )
            return cur.rowcount > 0

    def _gather_recent_workload_stats(self) -> Dict[str, Any]:
        tz_name = self.db.get_setting("timezone", "Asia/Shanghai")
        local_now = get_local_now(tz_name)
        end_d = local_now.date()
        start_d = end_d - timedelta(days=6)
        with self.db.session() as conn:
            rows = conn.execute(
                """
                SELECT status, duration_minutes
                FROM tasks
                WHERE deleted_at = '' AND status != 'cancelled'
                  AND scheduled_date >= ? AND scheduled_date <= ?
                """,
                (start_d.isoformat(), end_d.isoformat()),
            ).fetchall()
        total = len(rows)
        done = sum(1 for r in rows if r["status"] in ("done", "deferred_done"))
        done_mins = sum(int(r["duration_minutes"] or 0) for r in rows if r["status"] in ("done", "deferred_done"))
        deferred = sum(1 for r in rows if r["status"] == "deferred")
        comp_rate = round(done * 100.0 / total, 1) if total else 0.0
        avg_daily_hours = round((done_mins / 60.0) / 7.0, 1) if done_mins else 0.0
        return {
            "horizon": "week",
            "ref_period_label": "近 7 天",
            "window": f"{start_d.isoformat()} ~ {end_d.isoformat()}",
            "has_history": total > 0 or done_mins > 0,
            "total_tasks_7d": total,
            "done_tasks_7d": done,
            "deferred_tasks_7d": deferred,
            "completion_rate_7d": comp_rate,
            "ref_completion_rate": comp_rate if total > 0 else None,
            "ref_completion_label": "近 7 天完成率",
            "avg_daily_focus_hours_7d": avg_daily_hours,
            "ref_actual_hours": round(done_mins / 60.0, 1) if done_mins else 0.0,
            "work_start": self.db.get_setting("work_start", "09:30"),
            "work_end": self.db.get_setting("work_end", "18:30"),
        }

    def _gather_horizon_workload_stats(self, session: Dict[str, Any]) -> Dict[str, Any]:
        """Gather historical completion & investment baseline matched to the session's planning horizon.
        - year  -> previous year's OKR/task completion + annual & daily average investment hours
        - month -> previous month's OKR/task completion + monthly & daily average investment hours
        - week/day/today -> recent 7-day completion & focus hours
        """
        lvl = str(session.get("level") or "").strip().lower()
        mod = str(session.get("module") or "").strip().lower()
        pk = str(session.get("period_key") or "").strip()

        if lvl not in ("year", "month") or mod == "today":
            return self._gather_recent_workload_stats()

        tz_name = self.db.get_setting("timezone", "Asia/Shanghai")
        local_now = get_local_now(tz_name)
        work_start = self.db.get_setting("work_start", "09:30")
        work_end = self.db.get_setting("work_end", "18:30")

        if lvl == "year":
            try:
                target_year = int(pk[:4]) if len(pk) >= 4 and pk[:4].isdigit() else local_now.year
            except Exception:
                target_year = local_now.year
            prev_year = target_year - 1
            ref_start = f"{prev_year}-01-01"
            ref_end = f"{prev_year}-12-31"
            ref_period_key = str(prev_year)
            ref_label = f"{prev_year} 年"
            target_label = f"{target_year} 年"
            goal_level = "year"
        else:
            try:
                if len(pk) >= 7 and pk[:4].isdigit() and pk[5:7].isdigit():
                    ty, tm = int(pk[:4]), int(pk[5:7])
                else:
                    ty, tm = local_now.year, local_now.month
            except Exception:
                ty, tm = local_now.year, local_now.month
            if tm == 1:
                py, pm = ty - 1, 12
            else:
                py, pm = ty, tm - 1
            ref_period_key = f"{py:04d}-{pm:02d}"
            ref_start = f"{py:04d}-{pm:02d}-01"
            # Last day of previous month
            next_m_first = date(ty, tm, 1)
            ref_end = (next_m_first - timedelta(days=1)).isoformat()
            ref_label = f"{ref_period_key}（上月）"
            target_label = f"{ty:04d}-{tm:02d}"
            goal_level = "month"

        with self.db.session() as conn:
            prev_goals = [
                dict(r)
                for r in conn.execute(
                    """
                    SELECT id, title, progress, status, tag
                    FROM goals
                    WHERE deleted_at = '' AND is_draft = 0 AND level = ? AND period_key = ?
                    """,
                    (goal_level, ref_period_key),
                ).fetchall()
            ]
            prev_tasks = [
                dict(r)
                for r in conn.execute(
                    """
                    SELECT id, status, duration_minutes, scheduled_date
                    FROM tasks
                    WHERE deleted_at = '' AND status != 'cancelled'
                      AND scheduled_date >= ? AND scheduled_date <= ?
                    """,
                    (ref_start, ref_end),
                ).fetchall()
            ]
            exec_rows = [
                dict(r)
                for r in conn.execute(
                    """
                    SELECT task_id, execution_date, duration_minutes
                    FROM task_execution_logs
                    WHERE deleted_at = '' AND execution_date >= ? AND execution_date <= ?
                    """,
                    (ref_start, ref_end),
                ).fetchall()
            ]
            prev_review = conn.execute(
                """
                SELECT title, completion_rate, p0_rate
                FROM reviews
                WHERE deleted_at = '' AND level = ? AND period_key = ?
                ORDER BY created_at DESC LIMIT 1
                """,
                (goal_level, ref_period_key),
            ).fetchone()

        prev_okr_count = len(prev_goals)
        prev_okr_avg = (
            round(sum(float(g.get("progress") or 0) for g in prev_goals) / prev_okr_count, 1)
            if prev_okr_count > 0
            else None
        )
        prev_total_tasks = len(prev_tasks)
        prev_done_tasks = sum(1 for t in prev_tasks if t["status"] in ("done", "deferred_done"))
        prev_task_rate = round(prev_done_tasks * 100.0 / prev_total_tasks, 1) if prev_total_tasks > 0 else None

        # Compute actual invested hours (actual execution logs first, falling back to legacy completed durations)
        logged_task_ids = {str(r["task_id"]) for r in exec_rows if r.get("task_id")}
        logged_mins = sum(int(r.get("duration_minutes") or 0) for r in exec_rows)
        legacy_done_mins = sum(
            int(t.get("duration_minutes") or 0)
            for t in prev_tasks
            if t["status"] in ("done", "deferred_done") and str(t["id"]) not in logged_task_ids
        )
        total_actual_mins = logged_mins + legacy_done_mins
        actual_hours = round(total_actual_mins / 60.0, 1) if total_actual_mins > 0 else 0.0

        active_dates = {str(r["execution_date"]) for r in exec_rows if r.get("execution_date")} | {
            str(t["scheduled_date"]) for t in prev_tasks if t["status"] in ("done", "deferred_done") and t.get("scheduled_date")
        }
        active_days = len(active_dates)
        avg_daily_hours = round(actual_hours / active_days, 1) if active_days > 0 else 0.0

        if prev_okr_avg is not None:
            ref_comp_rate = prev_okr_avg
            ref_comp_label = f"{ref_label}目标达成率"
        elif prev_task_rate is not None:
            ref_comp_rate = prev_task_rate
            ref_comp_label = f"{ref_label}日程完成率"
        elif prev_review and prev_review["completion_rate"] is not None:
            ref_comp_rate = round(float(prev_review["completion_rate"]), 1)
            ref_comp_label = f"{ref_label}复盘达成率"
        else:
            ref_comp_rate = None
            ref_comp_label = f"{ref_label}达成情况"

        has_history = bool(prev_okr_count > 0 or prev_total_tasks > 0 or actual_hours > 0 or prev_review)
        return {
            "horizon": lvl,
            "ref_period_key": ref_period_key,
            "ref_period_label": ref_label,
            "target_period_label": target_label,
            "window": f"{ref_start} ~ {ref_end}",
            "has_history": has_history,
            "prev_okr_count": prev_okr_count,
            "prev_okr_avg_progress": prev_okr_avg,
            "prev_total_tasks": prev_total_tasks,
            "prev_done_tasks": prev_done_tasks,
            "prev_task_completion_rate": prev_task_rate,
            "ref_completion_rate": ref_comp_rate,
            "ref_completion_label": ref_comp_label,
            "ref_actual_hours": actual_hours,
            "ref_active_days": active_days,
            "ref_avg_daily_hours": avg_daily_hours,
            "work_start": work_start,
            "work_end": work_end,
        }

    def _gather_agent_context(self, session: Dict[str, Any]) -> Dict[str, Any]:
        tz_name = self.db.get_setting("timezone", "Asia/Shanghai")
        local_now = get_local_now(tz_name)
        cur_year = str(local_now.year)
        today_str = local_now.strftime("%Y-%m-%d")
        today_tasks: List[Dict[str, Any]] = []
        recent_reviews: List[Dict[str, Any]] = []
        review_period_metrics: Optional[Dict[str, Any]] = None
        with self.db.session() as conn:
            active_goals = [
                dict(r)
                for r in conn.execute(
                    "SELECT id, title, description, level, period_key, progress, tag FROM goals WHERE deleted_at = '' AND is_draft = 0 AND status = 'active' ORDER BY level ASC, period_key DESC LIMIT 20"
                ).fetchall()
            ]
            for g in active_goals:
                g["key_results"] = [
                    dict(kr)
                    for kr in conn.execute(
                        "SELECT id, title, metric_name, criteria, tag, weight, progress FROM key_results WHERE goal_id = ? ORDER BY sort_order ASC",
                        (g["id"],),
                    ).fetchall()
                ]
            year_tags = [
                r["name"]
                for r in conn.execute(
                    "SELECT name FROM goal_tags WHERE year_key = ? AND deleted_at = '' ORDER BY created_at ASC",
                    (cur_year,),
                ).fetchall()
            ]
            if session.get("module") == "today":
                today_tasks = [
                    dict(r)
                    for r in conn.execute(
                        """
                        SELECT id, title, priority, start_time, end_time, duration_minutes, status, is_locked, progress_note
                        FROM tasks
                        WHERE deleted_at = '' AND scheduled_date = ?
                        ORDER BY CASE WHEN start_time = '' THEN 1 ELSE 0 END, start_time ASC, created_at ASC
                        LIMIT 30
                        """,
                        (today_str,),
                    ).fetchall()
                ]
            elif session.get("module") == "reviews":
                recent_reviews = [
                    {
                        "id": r["id"],
                        "level": r["level"],
                        "period_key": r["period_key"],
                        "title": r["title"],
                        "completion_rate": r["completion_rate"],
                        "p0_rate": r["p0_rate"],
                        "summary_excerpt": str(r["markdown_content"] or "")[:360],
                        "created_at": r["created_at"],
                    }
                    for r in conn.execute(
                        """
                        SELECT id, level, period_key, title, completion_rate, p0_rate, markdown_content, created_at
                        FROM reviews
                        WHERE deleted_at = ''
                        ORDER BY created_at DESC
                        LIMIT 4
                        """
                    ).fetchall()
                ]
                try:
                    rev_lvl = session.get("level") if session.get("level") in ("week", "month", "year") else "week"
                    rev_pk = session.get("period_key") or current_period_key(rev_lvl, local_now)
                    rm = self.engine.compute_dashboard_metrics(rev_lvl, rev_pk)
                    review_period_metrics = {
                        "level": rev_lvl,
                        "period_key": rev_pk,
                        "date_range": rm.get("date_range"),
                        "total_tasks": rm.get("total_tasks", 0),
                        "completed_tasks": rm.get("completed_tasks", 0),
                        "deferred_tasks": rm.get("deferred_tasks", 0),
                        "completion_rate": rm.get("completion_rate", 0.0),
                        "p0_total": rm.get("p0_total", 0),
                        "p0_completed": rm.get("p0_completed", 0),
                        "p0_rate": rm.get("p0_rate", 0.0),
                        "focus_minutes": rm.get("focus_minutes", 0),
                        "defer_reasons": (rm.get("defer_reasons") or [])[:10],
                        "completed_tasks_detail": [
                            {
                                "title": t.get("title", ""),
                                "priority": t.get("priority", "P1"),
                                "status": t.get("status", ""),
                                "goal_id": t.get("goal_id"),
                                "scheduled_date": t.get("scheduled_date", ""),
                                "progress_note": t.get("progress_note", ""),
                            }
                            for t in (rm.get("tasks") or [])
                            if t.get("status") in ("done", "deferred_done")
                        ][:25],
                        "incomplete_tasks_detail": [
                            {
                                "title": t.get("title", ""),
                                "priority": t.get("priority", "P1"),
                                "status": t.get("status", ""),
                                "scheduled_date": t.get("scheduled_date", ""),
                                "defer_reason": t.get("defer_reason", ""),
                                "progress_note": t.get("progress_note", ""),
                            }
                            for t in (rm.get("tasks") or [])
                            if t.get("status") not in ("done", "deferred_done", "cancelled")
                        ][:20],
                    }
                except Exception:
                    review_period_metrics = None
            # Hierarchical cascading planning memory: inject parent-level approved/latest plan draft
            parent_plan: Optional[Dict[str, Any]] = None
            sess_mod = session.get("module") or ""
            sess_lvl = (session.get("level") or "").strip().lower()
            parent_lookup: Optional[Tuple[str, str]] = None
            if sess_mod == "today" or (sess_mod == "plans" and sess_lvl == "day"):
                parent_lookup = ("week", current_period_key("week", local_now))
            elif sess_mod == "plans" and sess_lvl == "week":
                parent_lookup = ("month", local_now.strftime("%Y-%m"))
            elif sess_mod == "plans" and sess_lvl == "month":
                parent_lookup = ("year", cur_year)
            if parent_lookup:
                p_lvl, p_key = parent_lookup
                pr = conn.execute(
                    """
                    SELECT id, title, level, period_key, status, current_version
                    FROM plan_drafts
                    WHERE deleted_at = '' AND level = ? AND period_key = ? AND current_version > 0
                    ORDER BY CASE WHEN status = 'approved' THEN 0 ELSE 1 END, updated_at DESC
                    LIMIT 1
                    """,
                    (p_lvl, p_key),
                ).fetchone()
                if pr:
                    pv = conn.execute(
                        "SELECT summary, markdown_content FROM draft_versions WHERE draft_id = ? ORDER BY version DESC LIMIT 1",
                        (pr["id"],),
                    ).fetchone()
                    parent_plan = {
                        "id": pr["id"],
                        "level": pr["level"],
                        "period_key": pr["period_key"],
                        "title": pr["title"],
                        "status": pr["status"],
                        "summary": str(pv["summary"] or "")[:300] if pv else "",
                        "markdown_excerpt": str(pv["markdown_content"] or "")[:1200] if pv else "",
                    }
            source_goal = None
            if session.get("source_goal_id"):
                sg = conn.execute("SELECT * FROM goals WHERE id = ? AND deleted_at = ''", (session["source_goal_id"],)).fetchone()
                if sg:
                    source_goal = dict(sg)
                    source_goal["key_results"] = [
                        dict(kr)
                        for kr in conn.execute(
                            "SELECT title, metric_name, criteria, tag, weight, progress FROM key_results WHERE goal_id = ? ORDER BY sort_order ASC",
                            (sg["id"],),
                        ).fetchall()
                    ]
        horizon_stats = self._gather_horizon_workload_stats(session)
        out_ctx = {
            "today": today_str,
            "local_time": local_now.strftime("%H:%M"),
            "current_year": cur_year,
            "current_month": local_now.strftime("%Y-%m"),
            "current_week": current_period_key("week", local_now),
            "existing_year_tags": year_tags,
            "remaining_annual_tag_slots": max(0, 12 - len(year_tags)),
            "horizon_baseline": horizon_stats,
            "active_goals": active_goals,
            "source_parent_goal": source_goal,
            "parent_plan": parent_plan,
        }
        if horizon_stats.get("horizon") == "week":
            out_ctx["workload_stats_7d"] = horizon_stats
        if today_tasks:
            out_ctx["today_tasks"] = today_tasks
        if recent_reviews:
            out_ctx["recent_reviews"] = recent_reviews
        if review_period_metrics:
            out_ctx["review_period_metrics"] = review_period_metrics
        return out_ctx

    def _normalize_questions(self, raw_qs: Any) -> List[Dict[str, Any]]:
        out: List[Dict[str, Any]] = []
        for idx, q in enumerate((raw_qs or [])[:4]):
            if not isinstance(q, dict):
                continue
            q_text = str(q.get("question") or "").strip()
            if not q_text:
                continue
            opts: List[Dict[str, str]] = []
            for o in (q.get("options") or [])[:4]:
                if isinstance(o, dict):
                    lbl = str(o.get("label") or o.get("text") or "").strip()
                    hint = str(o.get("pace_hint") or o.get("hint") or "").strip()
                    if lbl:
                        opts.append({"label": lbl, "pace_hint": hint})
                else:
                    lbl = str(o or "").strip()
                    if lbl:
                        opts.append({"label": lbl, "pace_hint": ""})
            rec = str(q.get("recommended_option") or (opts[0]["label"] if opts else "")).strip()
            out.append(
                {
                    "id": str(q.get("id") or f"q{idx + 1}"),
                    "question": q_text,
                    "hint": str(q.get("hint") or "").strip(),
                    "recommended_option": rec,
                    "placeholder": str(q.get("placeholder") or "都不太像？直接写下你的想法就行…").strip(),
                    "options": opts,
                }
            )
        return out

    def _normalize_workload_check(self, raw_wc: Any, horizon_stats: Dict[str, Any]) -> Dict[str, Any]:
        if not isinstance(raw_wc, dict) or not (raw_wc.get("summary") or raw_wc.get("status")):
            return {}
        st = str(raw_wc.get("status") or "ok").strip().lower()
        if st not in ("ok", "warning", "overload"):
            st = "ok"
        horizon = str(horizon_stats.get("horizon") or "week").strip().lower()

        def _fnum(v: Any) -> float:
            try:
                return round(float(v or 0), 1)
            except (TypeError, ValueError):
                return 0.0

        summary = str(raw_wc.get("summary") or "").strip()
        suggestion = str(raw_wc.get("suggestion") or "").strip()

        if horizon == "year":
            est_annual = _fnum(raw_wc.get("estimated_annual_hours"))
            est_daily = _fnum(raw_wc.get("estimated_daily_hours"))
            if est_annual <= 0 and est_daily > 0:
                est_annual = round(est_daily * 300.0, 1)
            elif est_annual <= 0 and _fnum(raw_wc.get("estimated_weekly_hours")) > 0:
                est_annual = round(_fnum(raw_wc.get("estimated_weekly_hours")) * 50.0, 1)
            if est_daily <= 0 and est_annual > 0:
                est_daily = round(est_annual / 365.0, 1)
            return {
                "horizon": "year",
                "status": st,
                "estimated_annual_hours": est_annual,
                "estimated_daily_hours": est_daily,
                "ref_period_label": horizon_stats.get("ref_period_label") or "去年",
                "ref_completion_label": horizon_stats.get("ref_completion_label") or "去年达成情况",
                "ref_completion_rate": horizon_stats.get("ref_completion_rate"),
                "ref_actual_hours": horizon_stats.get("ref_actual_hours", 0.0),
                "ref_avg_daily_hours": horizon_stats.get("ref_avg_daily_hours", 0.0),
                "has_history": bool(horizon_stats.get("has_history")),
                "summary": summary,
                "suggestion": suggestion,
            }

        if horizon == "month":
            est_monthly = _fnum(raw_wc.get("estimated_monthly_hours"))
            est_daily = _fnum(raw_wc.get("estimated_daily_hours"))
            if est_monthly <= 0 and est_daily > 0:
                est_monthly = round(est_daily * 26.0, 1)
            elif est_monthly <= 0 and _fnum(raw_wc.get("estimated_weekly_hours")) > 0:
                est_monthly = round(_fnum(raw_wc.get("estimated_weekly_hours")) * 4.3, 1)
            if est_daily <= 0 and est_monthly > 0:
                est_daily = round(est_monthly / 30.0, 1)
            return {
                "horizon": "month",
                "status": st,
                "estimated_monthly_hours": est_monthly,
                "estimated_daily_hours": est_daily,
                "ref_period_label": horizon_stats.get("ref_period_label") or "上月",
                "ref_completion_label": horizon_stats.get("ref_completion_label") or "上月达成情况",
                "ref_completion_rate": horizon_stats.get("ref_completion_rate"),
                "ref_actual_hours": horizon_stats.get("ref_actual_hours", 0.0),
                "ref_avg_daily_hours": horizon_stats.get("ref_avg_daily_hours", 0.0),
                "has_history": bool(horizon_stats.get("has_history")),
                "summary": summary,
                "suggestion": suggestion,
            }

        est_h = _fnum(raw_wc.get("estimated_weekly_hours"))
        return {
            "horizon": "week",
            "status": st,
            "estimated_weekly_hours": est_h,
            "recent_completion_rate": horizon_stats.get("completion_rate_7d", 0.0),
            "summary": summary,
            "suggestion": suggestion,
        }

    def _normalize_single_objective(
        self,
        raw_obj: Dict[str, Any],
        lvl: str,
        existing_tags: List[str],
    ) -> Dict[str, Any]:
        pool_set = set(existing_tags)
        raw_krs = raw_obj.get("key_results") or []
        cleaned: List[Dict[str, Any]] = []
        for idx, kr in enumerate(raw_krs[:6]):
            if not isinstance(kr, dict):
                continue
            kt = str(kr.get("title") or "").strip()
            if not kt:
                continue
            try:
                tv = float(kr.get("target_value", 100) or 100)
                if tv <= 0:
                    tv = 100.0
            except (TypeError, ValueError):
                tv = 100.0
            raw_t = self.engine._clean_tag_name(kr.get("tag") or raw_obj.get("tag") or "")
            if lvl != "year" and existing_tags:
                final_t = raw_t if raw_t in pool_set else self.engine._match_existing_tag(raw_t, existing_tags)
            else:
                final_t = raw_t
            cleaned.append(
                {
                    "title": kt,
                    "tag": final_t,
                    "metric_name": str(kr.get("metric_name") or "完成度").strip(),
                    "criteria": str(kr.get("criteria") or "达到目标标准").strip(),
                    "target_value": tv,
                    "current_value": 0.0,
                    "unit": str(kr.get("unit") or "%").strip()[:16] or "%",
                    "weight": kr.get("weight", 0),
                    "progress": 0,
                    "sort_order": idx,
                }
            )
        if not cleaned:
            cleaned = [
                {
                    "title": str(raw_obj.get("title") or "达成核心阶段目标").strip(),
                    "tag": existing_tags[0] if existing_tags else "",
                    "metric_name": "达成度",
                    "criteria": "按期完成核心交付",
                    "target_value": 100.0,
                    "current_value": 0.0,
                    "unit": "%",
                    "weight": 100,
                    "progress": 0,
                    "sort_order": 0,
                }
            ]
        norm_krs = normalize_kr_weights(cleaned)
        obj_tag_raw = self.engine._clean_tag_name(raw_obj.get("tag") or (norm_krs[0].get("tag") if norm_krs else ""))
        obj_tag = (
            obj_tag_raw
            if (lvl == "year" or not existing_tags or obj_tag_raw in pool_set)
            else self.engine._match_existing_tag(obj_tag_raw, existing_tags)
        )
        # Ensure each KR within this focused Objective carries the Objective's domain tag if missing
        for kr in norm_krs:
            if not kr.get("tag") and obj_tag:
                kr["tag"] = obj_tag
        return {
            "title": str(raw_obj.get("title") or raw_obj.get("objective_title") or "阶段核心目标").strip(),
            "tag": obj_tag,
            "description": str(raw_obj.get("description") or "").strip(),
            "rationale": str(raw_obj.get("rationale") or "").strip(),
            "key_results": norm_krs,
        }

    def _normalize_goal_draft(self, raw_draft: Dict[str, Any], default_level: str, default_period: str, existing_tags: List[str]) -> Dict[str, Any]:
        lvl = str(raw_draft.get("level") or default_level or "month").strip().lower()
        if lvl not in ("year", "month", "week"):
            lvl = "month"
        pk = str(raw_draft.get("period_key") or default_period).strip()

        raw_objs_in = raw_draft.get("objectives")
        raw_objs: List[Dict[str, Any]] = []
        if isinstance(raw_objs_in, list) and any(isinstance(x, dict) for x in raw_objs_in):
            raw_objs = [x for x in raw_objs_in if isinstance(x, dict)][:6]
        else:
            raw_objs = [raw_draft]

        norm_objs = [self._normalize_single_objective(ro, lvl, existing_tags) for ro in raw_objs]

        # Post-LLM Split Guard: if a weak model still crammed >=2 distinct domain tags into a SINGLE Objective's KRs,
        # automatically separate them into independent Objectives grouped by domain tag!
        if len(norm_objs) == 1:
            only_obj = norm_objs[0]
            krs = only_obj.get("key_results") or []
            grouped: Dict[str, List[Dict[str, Any]]] = {}
            for kr in krs:
                kt = str(kr.get("tag") or "").strip()
                if kt:
                    grouped.setdefault(kt, []).append(kr)
            if len(grouped) >= 2 and sum(len(v) for v in grouped.values()) == len(krs):
                lvl_cn = {"year": "年度", "month": "月度", "week": "周度"}.get(lvl, "")
                split_objs: List[Dict[str, Any]] = []
                for g_tag, g_krs in grouped.items():
                    reweighted = normalize_kr_weights(
                        [{**k, "sort_order": i} for i, k in enumerate(g_krs)]
                    )
                    split_objs.append(
                        {
                            "title": f"{g_tag}{lvl_cn}核心突破",
                            "tag": g_tag,
                            "description": f"聚焦「{g_tag}」方向的独立{lvl_cn}目标，与其他方向解耦推进。",
                            "rationale": only_obj.get("rationale") or f"围绕「{g_tag}」独立拆分 Objective 与关键结果。",
                            "key_results": reweighted,
                        }
                    )
                norm_objs = split_objs

        first = norm_objs[0]
        lvl_cn = {"year": "年度", "month": "月度", "week": "周度"}.get(lvl, "周期")
        combined_title = (
            first["title"]
            if len(norm_objs) == 1
            else str(raw_draft.get("title") or f"{pk} {lvl_cn}目标体系（共 {len(norm_objs)} 个方向）").strip()
        )
        return {
            "kind": "goal",
            "level": lvl,
            "period_key": pk,
            "title": combined_title,
            "summary": str(raw_draft.get("summary") or first.get("rationale") or "").strip(),
            "tag": first.get("tag") or "",
            "description": first.get("description") or "",
            "rationale": str(raw_draft.get("rationale") or first.get("rationale") or "").strip(),
            "objectives": norm_objs,
            "key_results": first.get("key_results") or [],
        }

    def _normalize_review_draft(self, raw_draft: Dict[str, Any], default_level: str, default_period: str) -> Dict[str, Any]:
        lvl = str(raw_draft.get("level") or default_level or "week").strip().lower()
        if lvl not in ("week", "month", "year"):
            lvl = "week"
        pk = str(raw_draft.get("period_key") or default_period).strip()
        lvl_cn = {"week": "周度", "month": "月度", "year": "年度"}.get(lvl, "周度")
        title = str(raw_draft.get("title") or f"{pk} {lvl_cn}复盘总结").strip()
        summary = str(raw_draft.get("summary") or "").strip()
        md = str(raw_draft.get("markdown") or raw_draft.get("markdown_content") or summary or "").strip()
        raw_brief = raw_draft.get("brief_30s") if isinstance(raw_draft.get("brief_30s"), dict) else {}
        brief_30s = {
            "best_win": str(raw_brief.get("best_win") or raw_draft.get("best_win") or "").strip(),
            "main_blocker": str(raw_brief.get("main_blocker") or raw_draft.get("main_blocker") or "").strip(),
            "next_tiny_action": str(raw_brief.get("next_tiny_action") or raw_draft.get("next_tiny_action") or "").strip(),
        }
        kr_updates = []
        for item in (raw_draft.get("kr_updates") or []):
            if not isinstance(item, dict) or not str(item.get("kr_id") or "").strip():
                continue
            try:
                pct = max(0, min(100, int(round(float(item.get("new_progress", 0))))))
            except (TypeError, ValueError):
                continue
            kr_updates.append(
                {
                    "kr_id": str(item.get("kr_id") or "").strip(),
                    "title": str(item.get("title") or "").strip(),
                    "new_progress": pct,
                    "evidence": str(item.get("evidence") or "").strip(),
                }
            )
        goal_updates = []
        for item in (raw_draft.get("goal_updates") or []):
            if not isinstance(item, dict) or not str(item.get("goal_id") or "").strip():
                continue
            try:
                pct = max(0, min(100, int(round(float(item.get("new_progress", 0))))))
            except (TypeError, ValueError):
                continue
            goal_updates.append(
                {
                    "goal_id": str(item.get("goal_id") or "").strip(),
                    "title": str(item.get("title") or "").strip(),
                    "new_progress": pct,
                    "evidence": str(item.get("evidence") or "").strip(),
                }
            )
        return {
            "kind": "review",
            "level": lvl,
            "period_key": pk,
            "title": title,
            "summary": summary,
            "brief_30s": brief_30s,
            "markdown": md,
            "kr_updates": kr_updates,
            "goal_updates": goal_updates,
        }

    def _normalize_plan_draft(self, raw_draft: Dict[str, Any], default_level: str, default_period: str) -> Dict[str, Any]:
        lvl = str(raw_draft.get("level") or default_level or "week").strip().lower()
        if lvl not in ("day", "week", "month", "year"):
            lvl = "week"
        pk = str(raw_draft.get("period_key") or default_period).strip()
        mode_variants = self.engine._ensure_three_mode_variants(
            level=lvl,
            period_key=pk,
            parsed=raw_draft,
            default_mode="normal",
        )
        active_var = mode_variants["normal"]
        top_tasks = self.engine._normalize_draft_tasks(lvl, pk, self.engine._extract_raw_task_list(raw_draft)) or active_var["tasks"]
        return {
            "kind": "plan",
            "level": lvl,
            "period_key": pk,
            "title": str(raw_draft.get("title") or f"{pk} 执行计划草案").strip(),
            "subtitle": str(raw_draft.get("subtitle") or "").strip(),
            "summary": str(raw_draft.get("summary") or active_var["summary"]).strip(),
            "markdown": str(raw_draft.get("markdown") or active_var["markdown"]).strip(),
            "goals": raw_draft.get("goals") if isinstance(raw_draft.get("goals"), list) else active_var["goals"],
            "tasks": top_tasks,
            "default_pacing_mode": "normal",
            "mode_variants": mode_variants,
        }

    async def send_message(
        self,
        session_id: str,
        *,
        content: str = "",
        answers: Optional[List[Dict[str, Any]]] = None,
        use_recommended: bool = False,
        priority_keywords: Optional[List[str]] = None,
        provider_id: Optional[str] = None,
        retry_last: bool = False,
    ) -> Dict[str, Any]:
        session = self.get_session(session_id)
        if not session:
            raise KeyError("未找到该对话会话。")
        if session["status"] == "archived":
            raise ValueError("这套方案已经定下来归档啦，这篇对话先封存了，有新想法可以开一篇新对话。")

        existing_msgs = list(session.get("messages") or [])
        answers_list = answers or []
        kw_list = [str(k).strip() for k in (priority_keywords or []) if str(k).strip()]

        if retry_last:
            last_user = next((m for m in reversed(existing_msgs) if m.get("role") == "user"), None)
            if not last_user:
                raise ValueError("当前对话还没有可重试的用户消息。")
            user_text = str(last_user.get("content") or "").strip()
            # Exclude the last user message from prior history so it is passed cleanly as latest_user_message
            history_source = [m for m in existing_msgs if m.get("id") != last_user.get("id")]
        else:
            # Assemble user display message cleanly
            user_parts: List[str] = []
            if use_recommended:
                rec_lines = []
                for q in (session.get("questions") or []):
                    if q.get("recommended_option"):
                        rec_lines.append(f"- {q.get('question')} → 就按你推荐的来：{q.get('recommended_option')}")
                user_parts.append("有点拿不准，就按你推荐的稳妥节奏继续吧：\n" + "\n".join(rec_lines) if rec_lines else "有点拿不准，直接按你觉得最稳妥的节奏帮我出方案吧。")
            elif answers_list:
                ans_lines = []
                for a in answers_list:
                    if not isinstance(a, dict):
                        continue
                    val = str(a.get("answer") or "").strip()
                    if not val:
                        val = "；".join(p for p in [str(a.get("choice") or "").strip(), str(a.get("custom") or "").strip()] if p)
                    if val:
                        ans_lines.append(f"- {a.get('question', '我的选择')}：{val}")
                if ans_lines:
                    user_parts.append("\n".join(ans_lines))
            if kw_list:
                user_parts.append("这次优先想推这几个方向：" + " > ".join(f"{i + 1}.{k}" for i, k in enumerate(kw_list)))
            if content and content.strip():
                user_parts.append(content.strip())
            user_text = "\n\n".join(user_parts).strip()
            if not user_text:
                raise ValueError("先随便写点想法，或者点选一个选项吧。")

            now = utc_now_iso()
            user_msg_id = new_id("agm")
            with self.db.session() as conn:
                conn.execute(
                    "INSERT INTO agent_messages (id, session_id, role, content, payload_json, created_at) VALUES (?, ?, 'user', ?, ?, ?)",
                    (user_msg_id, session_id, user_text, json.dumps({"answers": answers_list, "use_recommended": use_recommended, "priority_keywords": kw_list}, ensure_ascii=False), now),
                )
                # Auto-name untitled session on first user message
                if session["title"] in ("新目标对话", "新计划对话", "新日程对话", "新复盘对话", "") and len(existing_msgs) == 0:
                    first_line = user_text.splitlines()[0].lstrip("-*# ").strip()
                    auto_title = first_line[:22] + ("…" if len(first_line) > 22 else "")
                    conn.execute("UPDATE agent_sessions SET title = ?, updated_at = ? WHERE id = ?", (auto_title, now, session_id))
            history_source = existing_msgs

        module = session["module"]

        # Deterministic Daily Companion Agent fast-path for module == 'today'
        if module == "today":
            from backend.services.companion_agent import try_handle_today_companion_turn
            comp_res = try_handle_today_companion_turn(session=session, user_text=user_text)
            if comp_res is not None:
                asst_now = utc_now_iso()
                asst_payload = {
                    "intent": comp_res["intent"],
                    "companion_card": comp_res.get("companion_card"),
                    "detected_memories": comp_res.get("detected_memories") or [],
                    "questions": [],
                    "workload_check": {},
                    "draft": None,
                    "model_used": "clotho-companion-v1",
                }
                next_draft_state = comp_res.get("next_draft_state")
                if not isinstance(next_draft_state, dict):
                    next_draft_state = session.get("draft") or {}
                with self.db.session() as conn:
                    conn.execute(
                        "INSERT INTO agent_messages (id, session_id, role, content, payload_json, created_at) VALUES (?, ?, 'assistant', ?, ?, ?)",
                        (new_id("agm"), session_id, comp_res["reply"], json.dumps(asst_payload, ensure_ascii=False), asst_now),
                    )
                    conn.execute(
                        "UPDATE agent_sessions SET draft_json = ?, stage = 'companion_active', updated_at = ? WHERE id = ?",
                        (json.dumps(next_draft_state, ensure_ascii=False), asst_now, session_id),
                    )
                return {
                    "ok": True,
                    "intent": comp_res["intent"],
                    "session": self.get_session(session_id),
                    "model_used": "clotho-companion-v1",
                }

        # Extract any long-term preference memories from user's natural message & inject active memories into LLM context
        detected_memories_general: List[Dict[str, Any]] = []
        active_memories_ctx: List[Dict[str, Any]] = []
        try:
            from backend.services.memory_service import extract_and_save_memories_from_text, get_memories_for_prompt
            detected_memories_general = extract_and_save_memories_from_text(user_text, source_type="auto")
            mem_scope = "schedule" if module == "today" else "plan" if module == "drafts" else "all"
            active_memories_ctx = [
                {"category": m["category"], "rule_text": m["rule_text"], "trigger_tags": m["trigger_tags"]}
                for m in get_memories_for_prompt(scope=mem_scope, limit=20)
            ]
        except Exception:
            pass

        ctx = self._gather_agent_context(session)
        if active_memories_ctx:
            ctx["user_long_term_memories"] = active_memories_ctx
        try:
            from backend.services.discard_feedback_service import get_discard_feedback_for_prompt
            fb_type = "reschedule" if module == "today" else "plan_draft" if module == "drafts" else None
            discard_fb = get_discard_feedback_for_prompt(target_type=fb_type, limit=8)
            if discard_fb:
                ctx["recent_discard_feedback"] = discard_fb
        except Exception:
            pass
        history_msgs = [
            {"role": m["role"], "content": m["content"][:1200]}
            for m in history_source[-10:]
            if m["role"] in ("user", "assistant")
        ]
        has_draft = bool(
            session.get("draft")
            and (
                session["draft"].get("title")
                or session["draft"].get("objectives")
                or session["draft"].get("key_results")
                or session["draft"].get("tasks")
            )
        )
        module_cn_map = {
            "goals": "OKR 目标制定",
            "drafts": "执行计划拟定",
            "today": "今日日程编织与节奏调整",
            "reviews": "周期复盘与经验沉淀",
        }
        module_cn = module_cn_map.get(module, "执行计划拟定")
        horizon_stats = ctx.get("horizon_baseline") or {}
        horizon = str(horizon_stats.get("horizon") or "week")

        if module == "goals":
            draft_schema = f"""  "draft": {{
    "level": "year 或 month 或 week（默认 {session['level'] or 'year'}）",
    "period_key": "{session['period_key']}",
    "summary": "整体目标布局说明（1-2句，说明拆成了哪几个互不杂糅的独立方向）",
    "objectives": [
      {{
        "title": "单一方向的 Objective 标题（20字以内，严禁把多个无关方向拼在一起）",
        "tag": "2-6字抽象领域标签（如：画画 / 身体健康 / 职业发展；年目标可新增、上限12；月/周目标优先复用已有标签池）",
        "description": "该单一方向的目标背景与边界说明",
        "rationale": "该方向的 KR 拆解与权重分配说明",
        "key_results": [
          {{
            "title": "只服务于当前 Objective 方向的可验收关键结果（每个 O 下 2-4 条）",
            "tag": "与所属 Objective 一致的领域标签",
            "metric_name": "量化指标",
            "criteria": "明确验收标准",
            "target_value": 100,
            "unit": "%",
            "weight": 50
          }}
        ]
      }}
    ]
  }}"""
        elif module == "today":
            draft_schema = """  "draft": null"""
        elif module == "reviews":
            lvl_cn_rev = {"week": "周度", "month": "月度", "year": "年度"}.get(session["level"] or "week", "周度")
            draft_schema = f"""  "draft": {{
    "level": "week 或 month 或 year（默认 {session['level'] or 'week'}）",
    "period_key": "{session['period_key']}",
    "title": "{session['period_key']} {lvl_cn_rev}复盘总结",
    "summary": "2句话客观复盘核心结论（严禁输出日程计划或硬核/普通/休闲三档模式）",
    "brief_30s": {{
      "best_win": "本周期做得最好的 1 件事（客观事实，≤36字）",
      "main_blocker": "最拖慢节奏的 1 个原因（客观事实，≤36字；无则写无明显阻滞）",
      "next_tiny_action": "下周期只需微调的 1 个具体小动作（≤36字）"
    }},
    "markdown": "完整的结构化 Markdown 周期复盘正文（包含：一、执行数据概览；二、OKR 进度评估与成果盘点；三、卡点与顺延归因；四、下周期微调建议。严禁生成计划草案或任务时间表）",
    "kr_updates": [
      {{
        "kr_id": "仅填写 workspace_context.active_goals 中真实存在的 KR id；若无客观推进证据则输出空数组 []",
        "title": "对应 KR 标题",
        "new_progress": 50,
        "evidence": "客观进展依据（≤30字）"
      }}
    ],
    "goal_updates": []
  }}"""
        else:
            draft_schema = f"""  "draft": {{
    "level": "day 或 week 或 month 或 year（默认 {session['level'] or 'week'}）",
    "period_key": "{session['period_key']}",
    "title": "简短主标题（≤12字，例如：W51 轻装启动计划）",
    "subtitle": "一句要点副标题（≤24字，例如：双课破零、运动打卡与双日短文章）",
    "summary": "2句话核心推进策略",
    "markdown": "清晰的 Markdown 计划书",
    "goals": [],
    "tasks": [
      {{"title": "纯净动作标题（严禁带[目标标签: ...]前缀）", "goal_tag": "对应目标标签（可选）", "description": "交付要点", "priority": "P0", "scheduled_date": "{ctx['today']}", "due_date": "{ctx['today']}", "start_time": "", "end_time": "", "duration_minutes": 60}}
    ],
    "mode_variants": {{
      "hardcore": {{
        "intensity": "高强度 · 全速冲刺",
        "goal_progress_forecast": ["标签A：预计本周期推进 +30%", "标签B：预计本周期推进 +20%"],
        "estimated_completion_time": "按硬核节奏达成阶段目标所需时长",
        "summary": "硬核节奏说明",
        "markdown": "硬核计划正文",
        "tasks": [{{"title": "硬核具体任务（必填）", "priority": "P0", "scheduled_date": "{ctx['today']}", "start_time": "", "end_time": "", "duration_minutes": 90}}]
      }},
      "normal": {{
        "intensity": "稳健均衡 · 可持续推进",
        "goal_progress_forecast": ["标签A：预计本周期推进 +18%"],
        "estimated_completion_time": "按普通节奏达成阶段目标所需时长",
        "summary": "普通节奏说明",
        "markdown": "普通计划正文",
        "tasks": [{{"title": "普通具体任务（必填）", "priority": "P0", "scheduled_date": "{ctx['today']}", "start_time": "", "end_time": "", "duration_minutes": 60}}]
      }},
      "relaxed": {{
        "intensity": "轻量保底 · 低压不放弃",
        "goal_progress_forecast": ["标签A：预计本周期推进 +10%"],
        "estimated_completion_time": "按休闲节奏达成阶段目标所需时长",
        "summary": "休闲节奏说明",
        "markdown": "休闲计划正文",
        "tasks": [{{"title": "休闲保底任务（必填）", "priority": "P0", "scheduled_date": "{ctx['today']}", "start_time": "", "end_time": "", "duration_minutes": 45}}]
      }}
    }}
  }}"""

        if horizon == "year":
            ref_lbl = horizon_stats.get("ref_period_label") or "去年"
            horizon_guidance = (
                f"   - **年度视角参考铁律**：当前在规划年度维度，现实承载力评估必须参考 `workspace_context.horizon_baseline`（即上一年 {ref_lbl} 的目标达成情况、去年实际年度投入总时长与日均投入）；**严禁在回复或负载体检中提及「近 7 天完成率」或「本周日程安排」**！若去年暂无历史数据，请坦诚说明并按用户日常可投入时间做年度总小时估算。"
            )
            wc_schema = f"""  "workload_check": {{
    "status": "ok | warning | overload",
    "estimated_annual_hours": 420,
    "estimated_daily_hours": 1.2,
    "summary": "结合上一年（{ref_lbl}）达成情况与全年日常投入时长的口语化年度可行性提醒（1-2句话，绝不提近7天或本周日程）",
    "suggestion": "如果全年总方向偏多就给出聚焦建议，如果节奏合适就肯定这份年度投入"
  }},"""
        elif horizon == "month":
            ref_lbl = horizon_stats.get("ref_period_label") or "上月"
            horizon_guidance = (
                f"   - **月度视角参考**：现实承载力评估参考 `workspace_context.horizon_baseline`（{ref_lbl} 达成情况与月度累计投入时长），按本月预计总投入小时数给出提醒。"
            )
            wc_schema = f"""  "workload_check": {{
    "status": "ok | warning | overload",
    "estimated_monthly_hours": 40,
    "estimated_daily_hours": 1.3,
    "summary": "结合{ref_lbl}完成情况与月度投入的口语化负载提醒（1-2句话）",
    "suggestion": "如果偏满就给出具体做减法的小建议，如果刚好就肯定这个节奏"
  }},"""
        else:
            horizon_guidance = (
                "   - 如果用户的描述过于宽泛、缺少时间/重点取舍，或者明显贪多超过其近 7 天真实承载力（见 `workload_stats_7d`），返回 `\"intent\": \"needs_clarification\"`，并用聊天口吻提醒每周大概会花多少小时。"
            )
            wc_schema = """  "workload_check": {
    "status": "ok | warning | overload",
    "estimated_weekly_hours": 10.5,
    "summary": "结合近 7 天真实完成率与专注时长的口语化负载提醒（1-2句话）",
    "suggestion": "如果偏满就给出具体做减法的小建议，如果刚好就肯定这个节奏"
  },"""

        goal_multi_o_rule = (
            "\n4. **多方向独立拆 O 铁律（OKR 模块最高准则）**：\n"
            "   - **绝对禁止把用户想做的多件不同方向的事情合并成一个大杂烩 Objective（O）再把各方向塞进 KR！**\n"
            "   - 例如用户同时想推进「画画、运动健身、职业进阶」，必须在 `draft.objectives` 中拆成 **3 个彼此独立的 Objective（O1 画画、O2 运动健身、O3 职业进阶）**，每个 O 内部只包含服务于该单一方向的 2–4 条量化 KR（各自 KR 权重和为 100%），不同方向严禁杂糅！\n"
            "   - 只有当用户明确只聚焦 1 个单一方向时，`draft.objectives` 才只放 1 项。\n"
            if module == "goals"
            else ""
        )

        system_prompt = f"""{self.engine._get_persona()}

你是 Clotho（把想法，织进每一天的日程）的对话式规划助手，当前所在模块：【{module_cn}】。
你的核心使命是帮助总结梳理能力较弱的用户，用**最低的思考成本**把模糊想法转化为量化、可执行、不焦虑的{module_cn}。

严格执行以下意图状态机：
1. **意图识别（必须先判断相关性）**：
   - 如果用户输入与「{module_cn} / 目标梳理 / 时间规划 / 精力取舍 / 调整当前草案」完全无关（例如闲聊天气、写诗、讲笑话、问编程语法、八卦等），必须返回 `"intent": "off_topic"`，并用自然口语的中文礼貌提醒：「哈哈，这个聊偏啦～这里主要是帮你梳理{module_cn}的，有什么近期想做的事，随时告诉我！」此时 `questions` 为 `[]`，`draft` 为 `null`。
2. **细化判断与现实负载体检（当与主题相关但信息尚不够细致，且尚未生成草案时）**：
   - 如果用户的描述过于宽泛或缺少重点取舍，返回 `"intent": "needs_clarification"`。
{horizon_guidance}
   - 提出 **2–3 道极简、口语化、一眼就能选的开放性选择题（`questions`）**，每道题提供 3 个有区分度的选项，**每个选项附带简短的节奏代价提示 `pace_hint`**（如 `稳妥 · 每天约 30 分钟`），并指定 `recommended_option` 以便拿不定主意的用户一键按推荐继续。
3. **产出草案与迭代修订**：
   - 如果用户已经给出足够细节、或刚回答了选择题、或点击了「按推荐继续」，返回 `"intent": "ready_with_draft"` 并输出完整量化 `draft`（同时给出 `workload_check`）。
   - 如果当前会话已有草案（`has_existing_draft=true`）且用户提出了修改意见，返回 `"intent": "revise_draft"` 并输出修订后的完整 `draft`！
   - **说话风格要求**：全程像一个靠谱、体贴、懂节奏的搭档在自然聊天，多用短句、口语化表达（如“要不要先…”、“看起来有点紧，咱们把…挪轻一点”），**避免机械的说明书口吻和官腔**，且严禁在回复、标题、选项中使用任何 emoji。{goal_multi_o_rule}

请严格输出合法 JSON：
{{
  "intent": "off_topic | needs_clarification | ready_with_draft | revise_draft",
  "reply": "给用户的自然口语回复（2-3句，像搭档聊天一样轻松清晰、不啰嗦）",
{wc_schema}
  "questions": [
    {{
      "id": "q1",
      "question": "像聊天一样的决策问题（例如：你大概能抽出多少日常时间投入在这些方向上？）",
      "hint": "一句大白话解释选不同档位的区别",
      "recommended_option": "最推荐的稳妥选项 label",
      "placeholder": "都不太像？直接写下你的想法就行…",
      "options": [
        {{"label": "选项A文案", "pace_hint": "冲刺 · 每天约 1.5 小时"}},
        {{"label": "选项B文案", "pace_hint": "稳妥 · 每天约 45 分钟"}},
        {{"label": "选项C文案", "pace_hint": "保底 · 每天约 20 分钟"}}
      ]
    }}
  ],
{draft_schema}
}}"""

        user_payload = {
            "module": module,
            "session_level": session["level"],
            "session_period_key": session["period_key"],
            "has_existing_draft": has_draft,
            "current_draft": session.get("draft") if has_draft else None,
            "conversation_history": history_msgs,
            "latest_user_message": user_text,
            "workspace_context": ctx,
        }

        llm_res = await self.llm.chat(
            messages=[
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": json.dumps(user_payload, ensure_ascii=False, indent=2)},
            ],
            role="planning",
            temperature=0.35,
            expect_json=True,
            provider_id=provider_id,
            timeout=100.0,
            max_retries=2,
            allow_fallback=self.engine._allow_model_fallback(),
        )

        parsed = extract_json_payload(llm_res.content)
        intent = str(parsed.get("intent") or "needs_clarification").strip().lower()
        if intent not in ("off_topic", "needs_clarification", "ready_with_draft", "revise_draft"):
            intent = "ready_with_draft" if isinstance(parsed.get("draft"), dict) and parsed.get("draft") else "needs_clarification"

        reply_text = str(parsed.get("reply") or "").strip()
        if intent == "off_topic" and not reply_text:
            reply_text = f"这个话题和{module_cn}不太沾边哦。这里专门帮你理顺目标和安排，说说最近想推进什么事吧？"

        questions = [] if intent == "off_topic" else self._normalize_questions(parsed.get("questions"))
        workload_check = {} if intent == "off_topic" else self._normalize_workload_check(parsed.get("workload_check"), horizon_stats)

        next_draft = session.get("draft") or {}
        next_stage = session.get("stage") or "collecting"
        next_level = session.get("level") or ("month" if module == "goals" else "week")
        next_period = session.get("period_key") or ""
        next_title = session.get("title") or ""

        raw_draft = parsed.get("draft")
        if module in ("goals", "drafts", "reviews") and intent in ("ready_with_draft", "revise_draft") and isinstance(raw_draft, dict) and raw_draft:
            if module == "goals":
                next_draft = self._normalize_goal_draft(raw_draft, next_level, next_period, ctx["existing_year_tags"])
            elif module == "reviews":
                next_draft = self._normalize_review_draft(raw_draft, next_level, next_period)
            else:
                next_draft = self._normalize_plan_draft(raw_draft, next_level, next_period)
                # Refresh Growth Profile micro-challenges tailored to this plan draft so user can claim right in chat
                try:
                    from backend.services.growth_service import generate_plan_challenges
                    plan_tags: List[str] = list(kw_list)
                    for t in (next_draft.get("tasks") or []):
                        gt = str(t.get("goal_tag") or "").strip()
                        if gt and gt not in plan_tags:
                            plan_tags.append(gt)
                    generate_plan_challenges(
                        plan_draft_id=session_id,
                        preferred_tags=plan_tags or None,
                        count=3,
                        replace_unclaimed=True,
                    )
                except Exception:
                    pass
            next_level = next_draft.get("level") or next_level
            next_period = next_draft.get("period_key") or next_period
            if next_draft.get("title"):
                next_title = next_draft["title"][:36]
            next_stage = "draft_ready"
            questions = []  # Draft ready; user can chat revisions or adopt
        elif intent == "needs_clarification":
            next_stage = "clarifying"
        elif intent == "off_topic":
            # Preserve existing stage/draft untouched
            pass

        has_nonempty_next_draft = bool(
            isinstance(next_draft, dict)
            and (
                next_draft.get("title")
                or next_draft.get("objectives")
                or next_draft.get("markdown")
                or next_draft.get("key_results")
                or next_draft.get("tasks")
                or next_draft.get("brief_30s")
            )
        )
        asst_payload = {
            "intent": intent,
            "questions": questions,
            "workload_check": workload_check,
            "draft": next_draft if (has_nonempty_next_draft and intent in ("ready_with_draft", "revise_draft") and module in ("goals", "drafts", "reviews")) else None,
            "detected_memories": detected_memories_general,
            "model_used": llm_res.model_used,
        }
        asst_now = utc_now_iso()
        with self.db.session() as conn:
            conn.execute(
                "INSERT INTO agent_messages (id, session_id, role, content, payload_json, created_at) VALUES (?, ?, 'assistant', ?, ?, ?)",
                (new_id("agm"), session_id, reply_text or "已为你整理好下一步建议。", json.dumps(asst_payload, ensure_ascii=False), asst_now),
            )
            conn.execute(
                """
                UPDATE agent_sessions
                SET title = ?, level = ?, period_key = ?, stage = ?,
                    draft_json = ?, questions_json = ?, workload_check_json = ?, updated_at = ?
                WHERE id = ?
                """,
                (
                    next_title or session["title"],
                    next_level,
                    next_period,
                    next_stage,
                    json.dumps(next_draft, ensure_ascii=False),
                    json.dumps(questions, ensure_ascii=False),
                    json.dumps(workload_check, ensure_ascii=False),
                    asst_now,
                    session_id,
                ),
            )

        updated_session = self.get_session(session_id)
        return {
            "ok": True,
            "intent": intent,
            "session": updated_session,
            "model_used": llm_res.model_used,
        }

    def adopt_session(self, session_id: str, *, selected_mode: str = "normal") -> Dict[str, Any]:
        session = self.get_session(session_id)
        if not session:
            raise KeyError("未找到该对话会话。")
        if session["status"] == "archived":
            raise ValueError("该对话已采纳并归档。")

        draft = session.get("draft") or {}
        if not draft:
            raise ValueError("当前对话尚未生成可采纳的目标或计划草案，请先继续对话完善。")

        now = utc_now_iso()
        module = session["module"]
        adopted_entity_type = ""
        adopted_entity_id = ""
        result_meta: Dict[str, Any] = {}

        # Resolve the actual LLM model used in this session (instead of generic "agent-chat")
        real_model_used = ""
        for m in reversed(session.get("messages") or []):
            if m.get("role") == "assistant":
                payload = m.get("payload") or {}
                mu = str(payload.get("model_used") or "").strip()
                if mu:
                    real_model_used = mu
                    break

        if module == "goals":
            lvl = draft.get("level") if draft.get("level") in ("year", "month", "week") else "year"
            pk = str(draft.get("period_key") or session.get("period_key") or "").strip()
            yk = self.engine._year_key_from_period(pk)
            parent_id = session.get("source_goal_id") or None
            objectives_list = draft.get("objectives") if isinstance(draft.get("objectives"), list) and draft.get("objectives") else [draft]

            created_goal_ids: List[str] = []
            created_titles: List[str] = []
            total_krs = 0
            with self.db.session() as conn:
                if lvl == "year":
                    all_tags_to_reg: List[str] = []
                    for obj in objectives_list:
                        all_tags_to_reg.append(str(obj.get("tag") or ""))
                        for k in (obj.get("key_results") or []):
                            all_tags_to_reg.append(str(k.get("tag") or ""))
                    self.engine.register_annual_tags(conn, yk, all_tags_to_reg)
                pool = self.engine._list_year_tag_names_conn(conn, yk)
                for obj in objectives_list:
                    gid = new_id("gol")
                    krs = obj.get("key_results") or []
                    obj_title = str(obj.get("title") or session["title"]).strip()
                    g_tag = self.engine._enforce_tag_pool(obj.get("tag", ""), pool, allow_empty=True)
                    conn.execute(
                        """
                        INSERT INTO goals (id, title, description, tag, level, period_key, parent_id, status, progress, is_draft, ai_rationale, extraction_model, deleted_at, notion_page_id, created_at, updated_at)
                        VALUES (?, ?, ?, ?, ?, ?, ?, 'active', 0, 0, ?, ?, '', '', ?, ?)
                        """,
                        (
                            gid,
                            obj_title,
                            str(obj.get("description") or ""),
                            g_tag,
                            lvl,
                            pk,
                            parent_id,
                            str(obj.get("rationale") or ""),
                            real_model_used,
                            now,
                            now,
                        ),
                    )
                    for idx, kr in enumerate(krs):
                        kr_tag = self.engine._enforce_tag_pool(kr.get("tag", "") or g_tag, pool, allow_empty=True)
                        conn.execute(
                            """
                            INSERT INTO key_results (id, goal_id, title, metric_name, criteria, tag, target_value, current_value, unit, weight, progress, sort_order, created_at, updated_at)
                            VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?, 0, ?, ?, ?)
                            """,
                            (
                                new_id("kr"),
                                gid,
                                str(kr.get("title") or "").strip(),
                                str(kr.get("metric_name") or "").strip(),
                                str(kr.get("criteria") or "").strip(),
                                kr_tag,
                                float(kr.get("target_value", 100) or 100),
                                str(kr.get("unit") or "%").strip() or "%",
                                int(kr.get("weight", 0) or 0),
                                idx,
                                now,
                                now,
                            ),
                        )
                    created_goal_ids.append(gid)
                    created_titles.append(obj_title)
                    total_krs += len(krs)
            adopted_entity_type = "goal"
            adopted_entity_id = created_goal_ids[0] if created_goal_ids else ""
            result_meta = {
                "goal_id": adopted_entity_id,
                "goal_ids": created_goal_ids,
                "objective_count": len(created_goal_ids),
                "level": lvl,
                "period_key": pk,
                "kr_count": total_krs,
            }
            if len(created_goal_ids) > 1:
                sys_msg = f"已经把这 {len(created_goal_ids)} 个独立目标（{'、'.join(f'《{t}》' for t in created_titles[:4])}，共 {total_krs} 条关键结果）正式定下来啦，这篇对话就先归档封存了。"
            else:
                sys_msg = f"已经把《{created_titles[0] if created_titles else session['title']}》（含 {total_krs} 条关键结果）正式定下来啦，这篇对话就先归档封存了。"
        elif session["module"] == "reviews":
            lvl = draft.get("level") if draft.get("level") in ("week", "month", "year") else (session.get("level") if session.get("level") in ("week", "month", "year") else "week")
            tz_name = self.db.get_setting("timezone", "Asia/Shanghai")
            local_now = get_local_now(tz_name)
            pk = str(draft.get("period_key") or session.get("period_key") or current_period_key(lvl, local_now)).strip()
            lvl_cn = {"week": "周度", "month": "月度", "year": "年度"}.get(lvl, "周度")
            title = str(draft.get("title") or session.get("title") or f"{pk} {lvl_cn}复盘总结").strip()
            report_md = str(draft.get("markdown") or draft.get("summary") or "").strip()
            brief_30s = draft.get("brief_30s") if isinstance(draft.get("brief_30s"), dict) else {}
            metrics = self.engine.compute_dashboard_metrics(lvl, pk)
            okr_writebacks: List[Dict[str, Any]] = []
            updated_goal_ids: List[str] = []
            rid = new_id("rev")

            with self.db.session() as conn:
                active_goals = [dict(r) for r in conn.execute("SELECT * FROM goals WHERE deleted_at = '' AND is_draft = 0 AND status = 'active'").fetchall()]
                goal_by_id = {g["id"]: g for g in active_goals}
                all_krs = [dict(r) for r in conn.execute("SELECT * FROM key_results").fetchall()]
                kr_by_id = {k["id"]: k for k in all_krs}
                kr_by_goal: Dict[str, List[Dict[str, Any]]] = {}
                for k in all_krs:
                    kr_by_goal.setdefault(k["goal_id"], []).append(k)

                touched_goals = set()
                for item in (draft.get("kr_updates") or []):
                    if not isinstance(item, dict):
                        continue
                    kr_id = str(item.get("kr_id") or "").strip()
                    if kr_id not in kr_by_id:
                        continue
                    kr = kr_by_id[kr_id]
                    old_pct = int(kr.get("progress") or 0)
                    try:
                        new_pct = max(0, min(100, int(round(float(item.get("new_progress", old_pct))))))
                    except (TypeError, ValueError):
                        continue
                    if new_pct == old_pct:
                        continue
                    tval = float(kr.get("target_value") or 100)
                    new_cur = round(tval * new_pct / 100.0, 2)
                    conn.execute(
                        "UPDATE key_results SET progress = ?, current_value = ?, updated_at = ? WHERE id = ?",
                        (new_pct, new_cur, now, kr_id),
                    )
                    touched_goals.add(kr["goal_id"])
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

                for gid in touched_goals:
                    krs_now = [dict(r) for r in conn.execute("SELECT weight, progress FROM key_results WHERE goal_id = ?", (gid,)).fetchall()]
                    rolled = compute_objective_progress(krs_now)
                    if rolled is not None:
                        new_status = "completed" if rolled >= 100 else "active"
                        conn.execute(
                            "UPDATE goals SET progress = ?, status = CASE WHEN status IN ('paused','archived') THEN status ELSE ? END, updated_at = ? WHERE id = ?",
                            (rolled, new_status, now, gid),
                        )
                        updated_goal_ids.append(gid)

                for item in (draft.get("goal_updates") or []):
                    if not isinstance(item, dict):
                        continue
                    gid = str(item.get("goal_id") or "").strip()
                    if gid not in goal_by_id or kr_by_goal.get(gid):
                        continue
                    old_pct = int(goal_by_id[gid].get("progress") or 0)
                    try:
                        new_pct = max(0, min(100, int(round(float(item.get("new_progress", old_pct))))))
                    except (TypeError, ValueError):
                        continue
                    if new_pct == old_pct:
                        continue
                    new_status = "completed" if new_pct >= 100 else "active"
                    conn.execute(
                        "UPDATE goals SET progress = ?, status = CASE WHEN status IN ('paused','archived') THEN status ELSE ? END, updated_at = ? WHERE id = ?",
                        (new_pct, new_status, now, gid),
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

                if okr_writebacks and "## OKR 进度自动回写记录" not in report_md:
                    wb_lines = ["\n\n## OKR 进度自动回写记录"]
                    for wb in okr_writebacks:
                        ev = f"（依据：{wb['evidence']}）" if wb.get("evidence") else ""
                        wb_lines.append(f"- **{wb['title']}**：{wb['old_progress']}% → **{wb['new_progress']}%**{ev}")
                    report_md += "\n".join(wb_lines)

                compact_metrics = {
                    "period_key": pk,
                    "date_range": metrics.get("date_range"),
                    "total_tasks": metrics.get("total_tasks", 0),
                    "completed_tasks": metrics.get("completed_tasks", 0),
                    "deferred_done_tasks": metrics.get("deferred_done_tasks", 0),
                    "deferred_tasks": metrics.get("deferred_tasks", 0),
                    "completion_rate": metrics.get("completion_rate", 0.0),
                    "p0_total": metrics.get("p0_total", 0),
                    "p0_completed": metrics.get("p0_completed", 0),
                    "p0_rate": metrics.get("p0_rate", 0.0),
                    "focus_minutes": metrics.get("focus_minutes", 0),
                    "defer_reasons": metrics.get("defer_reasons", []),
                    "reschedule_analytics": metrics.get("reschedule_analytics", {}),
                    "okr_writebacks": okr_writebacks,
                    "brief_30s": brief_30s,
                    "source": "agent_chat",
                }
                conn.execute(
                    """
                    INSERT INTO reviews (id, title, level, period_key, completion_rate, p0_rate, total_tasks, completed_tasks, metrics_json, markdown_content, model_used, notion_page_id, created_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', ?)
                    """,
                    (
                        rid,
                        title,
                        lvl,
                        pk,
                        float(metrics.get("completion_rate", 0.0) or 0.0),
                        float(metrics.get("p0_rate", 0.0) or 0.0),
                        int(metrics.get("total_tasks", 0) or 0),
                        int(metrics.get("completed_tasks", 0) or 0),
                        json.dumps(compact_metrics, ensure_ascii=False),
                        report_md,
                        real_model_used or "AI",
                        now,
                    ),
                )

            adopted_entity_type = "review"
            adopted_entity_id = rid
            result_meta = {
                "review_id": rid,
                "level": lvl,
                "period_key": pk,
                "okr_writebacks_count": len(okr_writebacks),
            }
            wb_suffix = f"（并自动回写 {len(okr_writebacks)} 项 OKR 进度）" if okr_writebacks else ""
            sys_msg = f"已经把《{title}》保存为正式周期复盘{wb_suffix}，这篇对话就先归档封存了。"
        else:
            lvl = draft.get("level") if draft.get("level") in ("day", "week", "month", "year") else "week"
            pk = str(draft.get("period_key") or session.get("period_key") or "").strip()
            norm_mode = selected_mode if selected_mode in ("hardcore", "normal", "relaxed") else "normal"
            variants = draft.get("mode_variants") if isinstance(draft.get("mode_variants"), dict) else {}
            if not variants:
                variants = self.engine._ensure_three_mode_variants(level=lvl, period_key=pk, parsed=draft, default_mode=norm_mode)
            chosen_var = variants.get(norm_mode) or variants.get("normal") or {}
            draft_id = new_id("drf")
            ver_id = new_id("ver")
            structured = {
                "goals": chosen_var.get("goals") or draft.get("goals") or [],
                "tasks": chosen_var.get("tasks") or draft.get("tasks") or [],
                "subtitle": str(draft.get("subtitle") or "").strip(),
                "summary": chosen_var.get("summary") or draft.get("summary") or "",
                "source": "agent_chat",
                "pacing_mode": norm_mode,
                "default_pacing_mode": norm_mode,
                "selected_mode": norm_mode,
                "mode_variants": variants,
            }
            with self.db.session() as conn:
                conn.execute(
                    """
                    INSERT INTO plan_drafts (id, title, level, period_key, status, current_version, gen_status, gen_progress, deleted_at, notion_page_id, created_at, updated_at)
                    VALUES (?, ?, ?, ?, 'draft', 1, 'done', 100, '', '', ?, ?)
                    """,
                    (draft_id, str(draft.get("title") or session["title"]).strip(), lvl, pk, now, now),
                )
                conn.execute(
                    """
                    INSERT INTO draft_versions (id, draft_id, version, summary, diff_notes, markdown_content, structured_json, model_used, created_at)
                    VALUES (?, ?, 1, ?, '由对话模式生成并采纳', ?, ?, ?, ?)
                    """,
                    (
                        ver_id,
                        draft_id,
                        structured["summary"],
                        chosen_var.get("markdown") or draft.get("markdown") or "",
                        json.dumps(structured, ensure_ascii=False),
                        real_model_used or "AI",
                        now,
                    ),
                )
            # Rebind any micro-challenges dealt during this chat session to the adopted draft ID before approve_plan_draft runs
            try:
                from backend.services.growth_service import rebind_plan_challenges
                rebind_plan_challenges(session_id, draft_id)
            except Exception:
                pass
            approved = self.engine.approve_plan_draft(draft_id, selected_mode=norm_mode)
            adopted_entity_type = "draft"
            adopted_entity_id = draft_id
            mode_cn = {"hardcore": "硬核模式", "normal": "普通模式", "relaxed": "休闲模式"}.get(norm_mode, norm_mode)
            result_meta = {
                "draft_id": draft_id,
                "selected_mode": norm_mode,
                "created_tasks_count": len(approved.get("created_tasks") or []),
                "created_goals_count": len(approved.get("created_goals") or []),
            }
            sys_msg = (
                f"已经按「{mode_cn}」把方案落进日程里啦"
                f"（一共写入 {result_meta['created_tasks_count']} 项安排），这篇对话就先归档封存了。"
            )

        with self.db.session() as conn:
            conn.execute(
                "INSERT INTO agent_messages (id, session_id, role, content, payload_json, created_at) VALUES (?, ?, 'system', ?, ?, ?)",
                (new_id("agm"), session_id, sys_msg, json.dumps({"adopted": result_meta}, ensure_ascii=False), now),
            )
            conn.execute(
                """
                UPDATE agent_sessions
                SET status = 'archived', stage = 'archived', questions_json = '[]',
                    adopted_entity_type = ?, adopted_entity_id = ?, updated_at = ?
                WHERE id = ?
                """,
                (adopted_entity_type, adopted_entity_id, now, session_id),
            )

        return {
            "ok": True,
            "adopted_entity_type": adopted_entity_type,
            "adopted_entity_id": adopted_entity_id,
            **result_meta,
            "session": self.get_session(session_id),
        }

    def get_edge_tabs(self, module: str) -> List[Dict[str, Any]]:
        """Return compact right-edge stacked folder bookmark tabs for a given Agent Chat module."""
        if module not in AGENT_MODULES:
            raise ValueError("module 必须为 today / drafts / goals / reviews。")
        tz_name = self.db.get_setting("timezone", "Asia/Shanghai")
        local_now = get_local_now(tz_name)
        today_str = local_now.strftime("%Y-%m-%d")
        tomorrow_str = (local_now.date() + timedelta(days=1)).isoformat()
        tabs: List[Dict[str, Any]] = []

        with self.db.session() as conn:
            if module == "drafts":
                rows = conn.execute(
                    """
                    SELECT id, title, level, period_key, status, updated_at
                    FROM plan_drafts
                    WHERE deleted_at = ''
                    ORDER BY updated_at DESC
                    LIMIT 5
                    """
                ).fetchall()
                lvl_cn = {"day": "日", "week": "周", "month": "月", "year": "年"}
                for r in rows:
                    t = str(r["title"] or r["period_key"] or "计划草案").strip()
                    tabs.append(
                        {
                            "id": r["id"],
                            "module": "drafts",
                            "title": t,
                            "short_title": _shorten_tab_title(t, 8),
                            "period_key": r["period_key"] or "",
                            "level": r["level"] or "week",
                            "badge": f"{lvl_cn.get(r['level'], '')}计划" if r["level"] else "计划",
                            "status": r["status"] or "draft",
                            "updated_at": r["updated_at"] or "",
                        }
                    )
            elif module == "reviews":
                rows = conn.execute(
                    """
                    SELECT id, title, level, period_key, created_at
                    FROM reviews
                    WHERE deleted_at = ''
                    ORDER BY created_at DESC
                    LIMIT 5
                    """
                ).fetchall()
                lvl_cn = {"week": "周复盘", "month": "月复盘", "year": "年复盘"}
                for r in rows:
                    t = str(r["title"] or f"{r['period_key']} 复盘").strip()
                    tabs.append(
                        {
                            "id": r["id"],
                            "module": "reviews",
                            "title": t,
                            "short_title": _shorten_tab_title(t, 8),
                            "period_key": r["period_key"] or "",
                            "level": r["level"] or "week",
                            "badge": lvl_cn.get(r["level"], "复盘"),
                            "status": "done",
                            "updated_at": r["created_at"] or "",
                        }
                    )
            elif module == "goals":
                # Prioritize Annual Goals (年度目标) first at the top of the right-edge folder stack
                rows = conn.execute(
                    """
                    SELECT id, title, level, period_key, progress, tag, updated_at
                    FROM goals
                    WHERE deleted_at = '' AND is_draft = 0 AND status = 'active'
                    ORDER BY CASE level WHEN 'year' THEN 0 WHEN 'month' THEN 1 ELSE 2 END,
                             period_key DESC, updated_at DESC
                    LIMIT 6
                    """
                ).fetchall()
                lvl_cn = {"year": "年目标", "month": "月目标", "week": "周目标"}
                for r in rows:
                    t = str(r["title"] or "目标").strip()
                    tabs.append(
                        {
                            "id": r["id"],
                            "module": "goals",
                            "title": t,
                            "short_title": _shorten_tab_title(t, 8),
                            "period_key": r["period_key"] or "",
                            "level": r["level"] or "year",
                            "progress": int(r["progress"] or 0),
                            "badge": lvl_cn.get(r["level"], "目标"),
                            "status": "active",
                            "updated_at": r["updated_at"] or "",
                        }
                    )
            elif module == "today":
                today_rows = conn.execute(
                    "SELECT status FROM tasks WHERE deleted_at = '' AND status != 'cancelled' AND scheduled_date = ?",
                    (today_str,),
                ).fetchall()
                total_t = len(today_rows)
                done_t = sum(1 for r in today_rows if r["status"] in ("done", "deferred_done"))
                title_today = f"今日日程 ({done_t}/{total_t})" if total_t else "今日日程（待排）"
                tabs.append(
                    {
                        "id": f"day:{today_str}",
                        "module": "today",
                        "title": title_today,
                        "short_title": _shorten_tab_title(title_today, 9),
                        "period_key": today_str,
                        "level": "day",
                        "badge": "今日",
                        "status": "active",
                        "updated_at": today_str,
                    }
                )
                tmr_cnt = int(
                    conn.execute(
                        "SELECT COUNT(*) AS c FROM tasks WHERE deleted_at = '' AND status != 'cancelled' AND scheduled_date = ?",
                        (tomorrow_str,),
                    ).fetchone()["c"]
                )
                if tmr_cnt > 0:
                    tmr_title = f"明日预告 ({tmr_cnt} 项)"
                    tabs.append(
                        {
                            "id": f"day:{tomorrow_str}",
                            "module": "today",
                            "title": tmr_title,
                            "short_title": _shorten_tab_title(tmr_title, 9),
                            "period_key": tomorrow_str,
                            "level": "day",
                            "badge": "明日",
                            "status": "todo",
                            "updated_at": tomorrow_str,
                        }
                    )
        return tabs

    def cancel_active_run(
        self,
        session_id: str,
        *,
        run_id: str = "",
        rollback_if_empty: bool = True,
    ) -> Dict[str, Any]:
        """Cancel an in-flight LLM generation for a session and optionally roll back the unanswered user message."""
        session = self.get_session(session_id)
        if not session:
            raise KeyError("未找到该对话会话。")

        run_entry = self._active_runs.get(session_id)
        was_running = False
        if run_entry and (not run_id or run_entry.get("run_id") == run_id):
            run_entry["cancelled"] = True
            task = run_entry.get("task")
            if task and not task.done():
                task.cancel()
                was_running = True

        rolled_back = False
        rolled_back_content = ""
        if rollback_if_empty and session.get("status") != "archived":
            with self.db.session() as conn:
                last_row = conn.execute(
                    """
                    SELECT rowid, id, role, content
                    FROM agent_messages
                    WHERE session_id = ?
                    ORDER BY created_at DESC, rowid DESC
                    LIMIT 1
                    """,
                    (session_id,),
                ).fetchone()
                if last_row and last_row["role"] == "user":
                    rolled_back_content = str(last_row["content"] or "")
                    conn.execute("DELETE FROM agent_messages WHERE id = ?", (last_row["id"],))
                    rolled_back = True
                    # If no messages remain, restore generic title cleanly
                    rem_cnt = int(
                        conn.execute("SELECT COUNT(*) AS c FROM agent_messages WHERE session_id = ?", (session_id,)).fetchone()["c"]
                    )
                    if rem_cnt == 0:
                        default_title_map = {
                            "today": "新日程对话",
                            "drafts": "新计划对话",
                            "goals": "新目标对话",
                            "reviews": "新复盘对话",
                        }
                        conn.execute(
                            "UPDATE agent_sessions SET title = ?, stage = 'collecting', updated_at = ? WHERE id = ?",
                            (default_title_map.get(session["module"], "新对话"), utc_now_iso(), session_id),
                        )

        return {
            "ok": True,
            "cancelled": was_running or rolled_back,
            "rolled_back": rolled_back,
            "rolled_back_content": rolled_back_content,
            "session": self.get_session(session_id),
        }

    def edit_user_message(self, session_id: str, msg_id: str, content: str) -> Dict[str, Any]:
        """Edit an existing user message and truncate all subsequent messages so the user can regenerate cleanly."""
        clean_content = str(content or "").strip()
        if not clean_content:
            raise ValueError("消息内容不能为空。")
        session = self.get_session(session_id)
        if not session:
            raise KeyError("未找到该对话会话。")
        if session["status"] == "archived":
            raise ValueError("该对话已采纳归档，无法修改历史消息。")

        # Cancel any in-flight run first
        run_entry = self._active_runs.get(session_id)
        if run_entry:
            run_entry["cancelled"] = True
            t = run_entry.get("task")
            if t and not t.done():
                t.cancel()

        now = utc_now_iso()
        with self.db.session() as conn:
            target = conn.execute(
                "SELECT rowid, id, role FROM agent_messages WHERE id = ? AND session_id = ?",
                (msg_id, session_id),
            ).fetchone()
            if not target or target["role"] != "user":
                raise KeyError("未找到可编辑的用户消息。")
            conn.execute(
                "UPDATE agent_messages SET content = ? WHERE id = ?",
                (clean_content, msg_id),
            )
            conn.execute(
                "DELETE FROM agent_messages WHERE session_id = ? AND rowid > ?",
                (session_id, target["rowid"]),
            )
            conn.execute(
                "UPDATE agent_sessions SET questions_json = '[]', updated_at = ? WHERE id = ?",
                (now, session_id),
            )

        return {"ok": True, "session": self.get_session(session_id)}

    async def stream_message(
        self,
        session_id: str,
        *,
        content: str = "",
        answers: Optional[List[Dict[str, Any]]] = None,
        use_recommended: bool = False,
        priority_keywords: Optional[List[str]] = None,
        provider_id: Optional[str] = None,
        retry_last: bool = False,
        run_id: str = "",
    ) -> AsyncIterator[str]:
        """SSE streaming wrapper over send_message with instant run registration & cooperative cancellation."""
        eff_run_id = (run_id or "").strip() or new_id("run")
        sess_meta = self.get_session(session_id) or {}
        is_year_goal = sess_meta.get("module") == "goals" and sess_meta.get("level") == "year"
        init_status = (
            "Clotho 正在梳理各独立方向，并核对上一年达成与年度投入基准…"
            if is_year_goal
            else "Clotho 正在核对日程、目标与对应周期基准…"
        )
        long_status = (
            "正在拆解多方向独立 Objective 与量化 KR（可随时点停止取消）…"
            if is_year_goal
            else "正在组织方案与细节（可随时点停止取消）…"
        )
        yield _sse_event("ack", {"run_id": eff_run_id, "session_id": session_id})
        yield _sse_event("status", {"text": init_status})

        task = asyncio.create_task(
            self.send_message(
                session_id,
                content=content,
                answers=answers,
                use_recommended=use_recommended,
                priority_keywords=priority_keywords,
                provider_id=provider_id,
                retry_last=retry_last,
            )
        )
        run_entry = {"run_id": eff_run_id, "task": task, "cancelled": False}
        self._active_runs[session_id] = run_entry

        try:
            wait_sec = 0
            while not task.done():
                try:
                    await asyncio.wait_for(asyncio.shield(task), timeout=2.5)
                except asyncio.TimeoutError:
                    wait_sec += 2.5
                    if wait_sec >= 5:
                        yield _sse_event("status", {"text": long_status})
                    else:
                        yield _sse_event("status", {"text": "Clotho 正在思考回复…"})
            result = task.result()
            if run_entry.get("cancelled"):
                return

            # Stream the assistant's reply prose smoothly for natural reading feel
            sess = result.get("session") or {}
            msgs = sess.get("messages") or []
            last_asst = next((m for m in reversed(msgs) if m.get("role") == "assistant"), None)
            reply_text = str(last_asst.get("content") or "") if last_asst else ""
            if reply_text:
                step = 18
                for i in range(0, len(reply_text), step):
                    if run_entry.get("cancelled"):
                        return
                    yield _sse_event("delta", {"chunk": reply_text[i : i + step]})
                    await asyncio.sleep(0.012)
            yield _sse_event("done", result)
        except asyncio.CancelledError:
            if not task.done():
                task.cancel()
            return
        except Exception as exc:
            if not run_entry.get("cancelled"):
                yield _sse_event("error", {"detail": str(exc)})
        finally:
            if self._active_runs.get(session_id) is run_entry:
                self._active_runs.pop(session_id, None)


agent_chat_service = AgentChatService()
