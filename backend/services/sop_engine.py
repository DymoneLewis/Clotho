from __future__ import annotations

import json
import re
from datetime import date, datetime, timedelta
from typing import Any, Dict, List, Optional, Tuple

from backend.database import DEFAULT_SOP_PERSONA, Database, db, new_id, utc_now_iso
from backend.services.llm_router import LLMRouter, extract_json_payload, llm_router
from backend.services.sop_drafts import DraftsMixin
from backend.services.sop_goals import GoalsMixin
from backend.services.sop_reschedule import RescheduleMixin
from backend.services.sop_reviews import ReviewsMixin
from backend.services.sop_utils import (  # noqa: F401 (public re-exports)
    PRIORITY_RANK,
    RESCHEDULE_CATEGORY_CN,
    _merge_ddl_description,
    _normalize_task_title,
    classify_reschedule_event,
    compute_objective_progress,
    current_period_key,
    format_hhmm,
    get_local_now,
    next_period_key,
    normalize_kr_weights,
    parse_hhmm,
    period_date_range,
    task_titles_highly_similar,
    validate_and_fix_schedule,
)


class SOPEngine(GoalsMixin, DraftsMixin, RescheduleMixin, ReviewsMixin):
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
            # Strip noisy "[目标标签: 标题]" or "【标签：标题】" prefixes into clean title + goal_tag
            m_tag = re.match(r"^(?:\[|【)\s*([^\]】：:]{1,16})\s*[:：]\s*(.+?)\s*(?:\]|】)?$", title)
            if m_tag:
                extracted_tag = m_tag.group(1).strip()
                clean_title = m_tag.group(2).strip()
                if clean_title:
                    title = clean_title
                    if not item.get("goal_tag"):
                        item["goal_tag"] = extracted_tag
            else:
                m_lead = re.match(r"^(?:\[|【)\s*([^\]】]{1,16})\s*(?:\]|】)\s*[:：\-—]?\s*(.+)$", title)
                if m_lead:
                    extracted_tag = m_lead.group(1).strip()
                    clean_title = m_lead.group(2).strip()
                    if clean_title:
                        title = clean_title
                        if not item.get("goal_tag"):
                            item["goal_tag"] = extracted_tag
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
        try:
            from backend.services.discard_feedback_service import get_discard_feedback_for_prompt
            from backend.services.schedule_kernel import compress_discard_feedback_for_prompt
            recent_discard_feedback = get_discard_feedback_for_prompt(target_type="plan_draft", limit=10)
            recent_discard_redlines = compress_discard_feedback_for_prompt(recent_discard_feedback, max_items=5)
        except Exception:
            recent_discard_feedback = []
            recent_discard_redlines = []

        try:
            from backend.services.memory_service import get_memories_for_prompt
            user_memories_raw = get_memories_for_prompt(scope="plan", limit=12)
            user_long_term_memories = [
                {
                    "category": m.get("category") or "general",
                    "rule_text": m.get("rule_text") or "",
                    "trigger_tags": m.get("trigger_tags") or [],
                }
                for m in user_memories_raw
                if m.get("rule_text")
            ]
        except Exception:
            user_long_term_memories = []

        return {
            "now": now.strftime("%Y-%m-%d %H:%M (%A)"),
            "timezone": tz_name,
            "work_start": self.db.get_setting("work_start", "09:00"),
            "work_end": self.db.get_setting("work_end", "22:00"),
            "lunch_start": self.db.get_setting("lunch_start", "12:00"),
            "lunch_end": self.db.get_setting("lunch_end", "13:30"),
            "evening_break_start": self.db.get_setting("evening_break_start", "18:00"),
            "evening_break_end": self.db.get_setting("evening_break_end", "19:30"),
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
            "recent_discard_feedback": recent_discard_feedback,
            "recent_discard_redlines": recent_discard_redlines,
            "user_long_term_memories": user_long_term_memories,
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



sop_engine = SOPEngine()
