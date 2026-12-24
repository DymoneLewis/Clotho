from __future__ import annotations

import json
import re
from datetime import date, datetime, timedelta
from typing import Any, Dict, List, Optional, Tuple

from backend.database import new_id, utc_now_iso
from backend.services.execution_log_service import attach_execution_logs_to_tasks, list_execution_logs_by_range
from backend.services.llm_router import extract_json_payload
from backend.services.sop_utils import (
    PRIORITY_RANK,
    RESCHEDULE_CATEGORY_CN,
    _merge_ddl_description,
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


class ReviewsMixin:
    def compute_dashboard_metrics(self, level: str = "week", period_key: Optional[str] = None) -> Dict[str, Any]:
        tz_name = self.db.get_setting("timezone", "Asia/Shanghai")
        now = get_local_now(tz_name)
        resolved_period = period_key or current_period_key(level, now)
        start_d, end_d = period_date_range(level, resolved_period)

        from backend.services.task_lifecycle_service import expire_overdue_todo_tasks
        expire_overdue_todo_tasks(self.db)

        with self.db.session() as conn:
            tasks = [
                dict(r)
                for r in conn.execute(
                    "SELECT * FROM tasks WHERE scheduled_date >= ? AND scheduled_date <= ? AND deleted_at = '' ORDER BY scheduled_date ASC, start_time ASC",
                    (start_d, end_d),
                ).fetchall()
            ]
            attach_execution_logs_to_tasks(tasks, conn=conn)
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
        expired = [t for t in active_pool if t["status"] == "expired"]
        p0_all = [t for t in active_pool if t["priority"] == "P0"]
        p0_done = [t for t in p0_all if t["status"] in ("done", "deferred_done")]

        completion_rate = round((len(done) / total) * 100, 1) if total else 0.0
        p0_rate = round((len(p0_done) / len(p0_all)) * 100, 1) if p0_all else 0.0

        # Actual-first focus minutes: strictly attribute each execution segment to its own execution_date;
        # fall back to planned duration_minutes ONLY for legacy completed tasks with zero execution logs.
        period_logs = list_execution_logs_by_range(start_d, end_d)
        logged_minutes = sum(int(x.get("duration_minutes") or 0) for x in period_logs)
        daily_actual_map: Dict[str, int] = {}
        for lg in period_logs:
            ld = str(lg.get("execution_date") or "")
            if ld:
                daily_actual_map[ld] = daily_actual_map.get(ld, 0) + int(lg.get("duration_minutes") or 0)

        legacy_fallback_minutes = sum(
            int(t.get("duration_minutes") or 0)
            for t in done
            if int(t.get("execution_logs_count") or 0) == 0
        )
        focus_minutes = logged_minutes + legacy_fallback_minutes

        # Plan vs Actual estimation accuracy across tasks in this period that have real execution logs
        logged_tasks_in_period = [t for t in active_pool if int(t.get("execution_logs_count") or 0) > 0]
        planned_for_logged = sum(int(t.get("duration_minutes") or 0) for t in logged_tasks_in_period)
        actual_for_logged = sum(int(t.get("actual_duration_minutes") or 0) for t in logged_tasks_in_period)
        variance_for_logged = actual_for_logged - planned_for_logged
        if planned_for_logged > 0 and logged_tasks_in_period:
            ratio_err = abs(actual_for_logged - planned_for_logged) / float(planned_for_logged)
            estimation_accuracy_pct = round(max(0.0, (1.0 - min(1.0, ratio_err)) * 100.0), 1)
        else:
            estimation_accuracy_pct = None

        execution_analytics = {
            "logged_minutes": logged_minutes,
            "logged_segments": len(period_logs),
            "logged_task_count": len(logged_tasks_in_period),
            "planned_minutes_for_logged": planned_for_logged,
            "actual_minutes_for_logged": actual_for_logged,
            "variance_minutes": variance_for_logged,
            "estimation_accuracy_pct": estimation_accuracy_pct,
            "legacy_fallback_minutes": legacy_fallback_minutes,
            "daily_actual_minutes": daily_actual_map,
        }

        # Daily trend buckets
        trend_map: Dict[str, Dict[str, int]] = {}
        for t in active_pool:
            dkey = t["scheduled_date"]
            if dkey not in trend_map:
                trend_map[dkey] = {"total": 0, "done": 0, "p0_done": 0, "actual_minutes": 0}
            trend_map[dkey]["total"] += 1
            if t["status"] in ("done", "deferred_done"):
                trend_map[dkey]["done"] += 1
                if t["priority"] == "P0":
                    trend_map[dkey]["p0_done"] += 1
        for dkey, mins in daily_actual_map.items():
            if dkey not in trend_map:
                trend_map[dkey] = {"total": 0, "done": 0, "p0_done": 0, "actual_minutes": 0}
            trend_map[dkey]["actual_minutes"] = mins

        trend = [
            {
                "date": k,
                "total": v["total"],
                "done": v["done"],
                "p0_done": v["p0_done"],
                "actual_minutes": v.get("actual_minutes", 0),
            }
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
            "expired_tasks": len(expired),
            "completion_rate": completion_rate,
            "p0_total": len(p0_all),
            "p0_completed": len(p0_done),
            "p0_rate": p0_rate,
            "focus_minutes": focus_minutes,
            "execution_analytics": execution_analytics,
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
        reflection_text: str = "",
    ) -> Dict[str, Any]:
        if level not in ("day", "week", "month", "year"):
            raise ValueError("复盘层级仅支持 day / week / month / year。")
        metrics = self.compute_dashboard_metrics(level=level, period_key=period_key)
        resolved_period = metrics["period_key"]

        if level == "day":
            return await self._generate_daily_joint_review(
                target_date=resolved_period,
                metrics=metrics,
                reflection_text=(reflection_text or "").strip(),
                provider_id=provider_id,
            )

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
3. **严禁泄露内部字段名与友好空态**：正文中绝对禁止出现 `completed_tasks_detail`、`interrupted_items`、`deferred_items`、`reschedule_analytics`、`progress_note` 等英文 JSON 字段名。若没有已完成任务，在「二、已完成事项与进展」中只写「本周期暂无已完成任务记录」；若没有未完成/顺延与重排记录，只写「本周期暂无未完成或动态重排记录」。
4. **表格格式规范**：Markdown 表格每行严格以 `|` 开头和结尾，分隔行用 `| --- | --- |`，单元格内禁止换行符。

请严格输出一个合法 JSON 对象：
{{
  "markdown": "精炼客观的中文 Markdown 复盘报告，严格包含以下 5 个紧凑小节：\\n## 一、核心数据\\n（1 张 Markdown 表格：指标 | 数值，含任务总数、已完成、总完成率、P0 达成率、专注时长、中断数、顺延数、动态重排次数、紧急插队数）\\n## 二、已完成事项与进展\\n（按优先级列出客观完成的事实清单，写出关键产出，每条 ≤ 1 句；若没有任何已完成任务，只写「本周期暂无已完成任务记录」）\\n## 三、未完成、顺延与动态重排记录\\n（整合中断与顺延事项及本周期动态重排触发类别与受影响日程；若均无则只写「本周期暂无未完成或动态重排记录」）\\n## 四、OKR 进度评估\\n（Markdown 表格：关键结果 | 权重 | 原进度 | 新进度 | 客观依据）\\n## 五、下周期可执行调整\\n（仅列 2–3 条具体动作，每条 ≤ 28 字）",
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
3. 若本周期存在已过期未启动事项（`expired_items`，即次日 0 点仍未开始的日程），必须将其作为复盘的重要事实记录与分析（区分排期过满、启动阻力或目标优先级偏差），但不要对用户做情绪化指责。
4. `new_progress` 必须为 0–100 的整数；若目标有定量 `target_value`，`new_current_value` 与 `new_progress` 需一致。"""

        interrupted_tasks_list = [t for t in metrics["tasks"] if t["status"] == "interrupted"]
        expired_tasks_list = [t for t in metrics["tasks"] if t["status"] == "expired"]
        compact_metrics = {
            "period_key": resolved_period,
            "date_range": metrics["date_range"],
            "total_tasks": metrics["total_tasks"],
            "completed_tasks": metrics["completed_tasks"],
            "deferred_done_tasks": metrics.get("deferred_done_tasks", 0),
            "interrupted_tasks": len(interrupted_tasks_list),
            "deferred_tasks": metrics["deferred_tasks"],
            "expired_tasks": len(expired_tasks_list),
            "completion_rate": metrics["completion_rate"],
            "p0_total": metrics["p0_total"],
            "p0_completed": metrics["p0_completed"],
            "p0_rate": metrics["p0_rate"],
            "focus_minutes": metrics["focus_minutes"],
            "execution_analytics": metrics.get("execution_analytics", {}),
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
                    "planned_minutes": int(t.get("duration_minutes") or 0),
                    "actual_minutes": int(t.get("actual_duration_minutes") or 0),
                    "execution_segments": int(t.get("execution_logs_count") or 0),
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
                    "planned_minutes": int(t.get("duration_minutes") or 0),
                    "actual_minutes": int(t.get("actual_duration_minutes") or 0),
                    "execution_segments": int(t.get("execution_logs_count") or 0),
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
            "expired_items": [
                {
                    "title": t["title"],
                    "priority": t["priority"],
                    "goal_id": t.get("goal_id"),
                    "scheduled_date": t.get("scheduled_date", ""),
                    "start_time": t.get("start_time", ""),
                    "end_time": t.get("end_time", ""),
                    "duration_minutes": int(t.get("duration_minutes") or 0),
                }
                for t in expired_tasks_list
            ][:25],
        }
        # Enrich weekly reviews with Life State trends (facts vs inferences strictly separated)
        if level == "week":
            try:
                from backend.services.life_state_service import get_life_state_overview

                ls_ov = get_life_state_overview(target_date=metrics["date_range"]["end"], days=7)
                compact_metrics["life_state_weekly"] = {
                    "recorded_days": sum(1 for d in ls_ov["daily_series"] if d["has_state"]),
                    "missing_days": sum(1 for d in ls_ov["daily_series"] if not d["has_state"]),
                    "narrative_points": ls_ov["narrative_points"],
                    "daily_series": [
                        {
                            "date": d["date"],
                            "has_state": d["has_state"],
                            "energy": d["energy"],
                            "focus": d["focus"],
                            "stress": d["stress"],
                            "fulfillment": d["fulfillment"],
                            "recovery": d["recovery"],
                            "mood_tags": d["mood_tags"],
                            "actual_minutes": d["actual_minutes"],
                            "tasks_done": d["tasks_done"],
                            "tasks_deferred": d["tasks_deferred"],
                        }
                        for d in ls_ov["daily_series"]
                    ],
                }
            except Exception:
                pass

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

    async def _generate_daily_joint_review(
        self,
        *,
        target_date: str,
        metrics: Dict[str, Any],
        reflection_text: str = "",
        provider_id: Optional[str] = None,
    ) -> Dict[str, Any]:
        """V1.0 Daily Task & Life State Joint Review (`level='day'`).

        - Never modifies long-term OKRs based on single-day fluctuations.
        - Explicitly separates: (1) Objective Execution Facts, (2) Subjective Life State,
          (3) Non-diagnostic Hypotheses & Tomorrow Load Suggestions.
        - Works cleanly even without an LLM configured (deterministic structured fallback).
        """
        from backend.services.life_state_decision import evaluate_life_state_strategy
        from backend.services.life_state_service import (
            build_state_context_for_prompt,
            create_life_state_log,
            extract_life_state_from_text,
            summarize_log_compact,
        )

        # If user supplied an evening reflection paragraph, persist it as a `review`-source state log
        saved_review_log: Optional[Dict[str, Any]] = None
        if reflection_text:
            try:
                extracted = await extract_life_state_from_text(reflection_text, use_llm=bool(provider_id or True))
                saved_review_log = create_life_state_log(
                    {
                        "record_date": target_date,
                        "period_slot": "evening",
                        "raw_text": reflection_text,
                        "energy": extracted.get("energy"),
                        "focus": extracted.get("focus"),
                        "stress": extracted.get("stress"),
                        "fulfillment": extracted.get("fulfillment"),
                        "recovery": extracted.get("recovery"),
                        "mood_tags": extracted.get("mood_tags") or [],
                        "mood_note": extracted.get("mood_note") or "",
                        "wishes": extracted.get("wishes") or [],
                        "constraints": extracted.get("constraints") or [],
                        "source": "review",
                        "confidence": extracted.get("confidence") or "high",
                        "field_provenance": extracted.get("field_provenance") or {},
                        "ai_extracted": extracted,
                    }
                )
            except Exception:
                saved_review_log = None

        ls_ctx = build_state_context_for_prompt(target_date=target_date, lookback_days=7)
        strategy = evaluate_life_state_strategy(target_date=target_date, state_ctx=ls_ctx)
        today_logs = ls_ctx.get("today_logs") or []

        done_tasks = [t for t in metrics["tasks"] if t["status"] in ("done", "deferred_done")]
        deferred_tasks = [t for t in metrics["tasks"] if t["status"] == "deferred"]
        interrupted_tasks = [t for t in metrics["tasks"] if t["status"] == "interrupted"]
        expired_tasks = [t for t in metrics["tasks"] if t["status"] == "expired"]
        ea = metrics.get("execution_analytics") or {}

        # Build deterministic baseline Markdown so daily joint review ALWAYS succeeds even offline
        fact_lines = [
            f"| 指标 | 今日客观事实 |",
            f"| --- | --- |",
            f"| 排期任务总数 | {metrics['total_tasks']} 项 |",
            f"| 已完成事项 | {metrics['completed_tasks']} 项（完成率 {metrics['completion_rate']}%） |",
            f"| 实际专注投入 | {metrics['focus_minutes']} 分钟（实录 {ea.get('logged_minutes', 0)} 分钟 / {ea.get('logged_segments', 0)} 段） |",
            f"| 中断 / 顺延 / 过期 | 中断 {len(interrupted_tasks)} 项 · 顺延 {len(deferred_tasks)} 项 · 已过期 {len(expired_tasks)} 项 |",
        ]
        if done_tasks:
            done_md = "\n".join(
                f"- **{t['title']}**（{t.get('actual_duration_minutes') or t.get('duration_minutes') or 0}m）"
                + (f"：{t['progress_note']}" if t.get("progress_note") else "")
                for t in done_tasks[:12]
            )
        else:
            done_md = "今日暂无已完成任务记录。"
        expired_md = (
            "\n\n### 已过期未启动事项（次日 0 点自动归档）\n"
            + "\n".join(
                f"- **{t['title']}**（{t.get('priority', 'P1')}"
                + (f" · 原计划 {t.get('start_time', '')}–{t.get('end_time', '')}" if t.get("start_time") else "")
                + "）"
                for t in expired_tasks[:12]
            )
            if expired_tasks
            else ""
        )

        if today_logs:
            state_md = "\n".join(
                f"- **{lg['recorded_at'][11:16]}（{'日终回顾' if lg['source']=='review' else '主动记录'}）**：{summarize_log_compact(lg)}"
                + (f"\n  > 原话：「{lg['raw_text']}」" if lg.get("raw_text") else "")
                for lg in reversed(today_logs)
            )
        else:
            state_md = "今日未记录主动生活状态（保持未知，不做补全）。"

        tomorrow_hint = (
            "明日建议优先按**恢复模式**或**轻量模式**起步，预留充足休息与缓冲，不通过熬夜补进度。"
            if strategy["mode"] in ("recovery", "light")
            else "今日整体节奏平稳，明日可按常规节奏推进，同时留意高认知任务后的短暂放松。"
        )
        hypo_md = "\n".join(f"- {h}" for h in (strategy.get("inferences_used") or ["当前记录较少，暂不做额外因果推测。"]))

        fallback_md = (
            f"## 一、今日客观执行事实\n\n"
            + "\n".join(fact_lines)
            + f"\n\n### 已完成记录\n{done_md}{expired_md}\n\n"
            + f"## 二、今日生活状态与主观感受\n\n{state_md}\n\n"
            + f"## 三、系统观察（推测）与明日负荷建议\n\n"
            + f"> 以下观察标注为推测，仅供你参考；单日波动不会自动修改长期目标。\n\n"
            + f"{hypo_md}\n\n"
            + f"- **明日负荷建议**：{tomorrow_hint}\n"
        )

        report_md = fallback_md
        model_used = "deterministic"

        # Try LLM polish if a provider is configured (strictly preserving fact / subjective / inference separation)
        try:
            sys_prompt = (
                f"你是 Clotho 的日终任务与生活状态联合复盘助手（日期：{target_date}）。\n"
                "严格遵守：\n"
                "1. 绝不用单一分数评价用户，绝不给出医疗/心理诊断，绝不指责用户缺乏自律。\n"
                "2. 严格区分三部分：① 客观执行事实 ② 用户主观状态与滋养/消耗 ③ 系统推测（必须标明推测）与明日负荷建议。\n"
                "3. 未记录的状态维度必须标注为未知，严禁编造。\n"
                "4. 直接输出简洁、温暖、克制的中文 Markdown（三节结构：## 一、今日客观执行事实 / ## 二、今日生活状态与主观感受 / ## 三、系统观察（推测）与明日负荷建议）。"
            )
            user_payload = {
                "date": target_date,
                "execution_facts": {
                    "total_tasks": metrics["total_tasks"],
                    "completed_tasks": metrics["completed_tasks"],
                    "completion_rate": metrics["completion_rate"],
                    "focus_minutes": metrics["focus_minutes"],
                    "logged_minutes": ea.get("logged_minutes", 0),
                    "deferred_count": len(deferred_tasks),
                    "interrupted_count": len(interrupted_tasks),
                    "expired_count": len(expired_tasks),
                    "done_titles": [t["title"] for t in done_tasks[:12]],
                    "deferred_titles": [f"{t['title']}({t.get('defer_reason','')})" for t in deferred_tasks[:8]],
                    "expired_titles": [t["title"] for t in expired_tasks[:12]],
                },
                "life_state_logs": [
                    {
                        "time": lg["recorded_at"][11:16],
                        "source": lg["source"],
                        "summary": summarize_log_compact(lg),
                        "raw_text": lg.get("raw_text", ""),
                        "wishes": lg.get("wishes", []),
                    }
                    for lg in reversed(today_logs)
                ],
                "reflection_text": reflection_text,
                "strategy_hint": {"mode": strategy["mode"], "label": strategy["label"], "rationale": strategy["rationale"]},
            }
            llm_res = await self.llm.chat(
                messages=[
                    {"role": "system", "content": sys_prompt},
                    {"role": "user", "content": json.dumps(user_payload, ensure_ascii=False, indent=2)},
                ],
                role="planning",
                temperature=0.25,
                expect_json=False,
                provider_id=provider_id,
                timeout=60.0,
                max_retries=1,
                allow_fallback=self._allow_model_fallback(),
            )
            if (llm_res.content or "").strip():
                report_md = llm_res.content.strip()
                model_used = llm_res.model_used
        except Exception:
            pass

        now_iso = utc_now_iso()
        rid = new_id("rev")
        title = f"{target_date} 日终状态与任务联合复盘"
        metrics_to_save = {
            **{k: v for k, v in metrics.items() if k != "tasks"},
            "expired_tasks": len(expired_tasks),
            "expired_items": [
                {
                    "title": t["title"],
                    "priority": t["priority"],
                    "scheduled_date": t.get("scheduled_date", ""),
                    "start_time": t.get("start_time", ""),
                    "end_time": t.get("end_time", ""),
                }
                for t in expired_tasks[:25]
            ],
            "okr_writebacks": [],
            "life_state_count": len(today_logs),
            "strategy_mode": strategy["mode"],
            "strategy_label": strategy["label"],
            "reflection_text": reflection_text,
            "review_state_log_id": saved_review_log["id"] if saved_review_log else "",
            "brief_30s": {
                "best_win": f"今日完成 {metrics['completed_tasks']}/{metrics['total_tasks']} 项任务，实际投入 {metrics['focus_minutes']} 分钟",
                "main_blocker": strategy["rationale"][:42],
                "next_tiny_action": tomorrow_hint[:42],
            },
        }
        with self.db.session() as conn:
            conn.execute(
                """
                INSERT INTO reviews (
                    id, title, level, period_key, completion_rate, p0_rate,
                    total_tasks, completed_tasks, metrics_json, markdown_content,
                    model_used, notion_page_id, created_at
                )
                VALUES (?, ?, 'day', ?, ?, ?, ?, ?, ?, ?, ?, '', ?)
                """,
                (
                    rid,
                    title,
                    target_date,
                    metrics["completion_rate"],
                    metrics["p0_rate"],
                    metrics["total_tasks"],
                    metrics["completed_tasks"],
                    json.dumps(metrics_to_save, ensure_ascii=False),
                    report_md,
                    model_used,
                    now_iso,
                ),
            )
            row = conn.execute("SELECT * FROM reviews WHERE id = ?", (rid,)).fetchone()
        out = dict(row)
        out["okr_writebacks"] = []
        out["updated_goal_ids"] = []
        out["review_state_log"] = saved_review_log
        return out

    async def run_review_job(
        self,
        job_id: str,
        level: str,
        period_key: Optional[str] = None,
        provider_id: Optional[str] = None,
        reflection_text: str = "",
    ) -> None:
        """Async background worker for period review generation + OKR writeback + optional Notion sync."""
        from backend.services.notifier import notifier
        from backend.services.notion_sync import notion_sync

        level_cn = {"day": "日", "week": "周", "month": "月", "year": "年"}.get(level, level)
        try:
            self._set_review_job_state(
                job_id,
                status="running",
                progress=22,
                step=f"正在汇总本{level_cn}日程产出、生活状态与活跃 OKR…",
            )
            self._set_review_job_state(
                job_id,
                status="running",
                progress=48,
                step=f"正在生成{level_cn}度客观复盘总结…",
            )
            gen_kwargs: Dict[str, Any] = {
                "level": level,
                "period_key": period_key,
                "provider_id": provider_id,
            }
            if reflection_text:
                gen_kwargs["reflection_text"] = reflection_text
            review = await self.generate_period_review(**gen_kwargs)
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

