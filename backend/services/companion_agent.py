from __future__ import annotations

import json
import re
from datetime import timedelta
from typing import Any, Dict, List, Optional, Tuple

import backend.database as _db_mod
from backend.database import new_id, utc_now_iso
from backend.services.execution_log_service import (
    create_execution_logs,
    parse_natural_execution_segments,
)
from backend.services.focus_service import finish_focus_session, get_focus_status, get_silk_profile, start_focus_session
from backend.services.memory_service import (
    apply_memory_buffers_to_schedule,
    extract_and_save_memories_from_text,
    list_memories,
)
from backend.services.schedule_version_service import (
    ensure_baseline_version,
    list_schedule_versions,
    record_schedule_version,
)
from backend.services.sop_engine import get_local_now, validate_and_fix_schedule

_WAKE_RESCHEDULE_CUES = (
    "我醒了", "刚醒", "刚起", "起床", "睡过头", "起晚", "重排", "重新排", "调一下日程",
    "调整日程", "排一下今天", "今天怎么排", "临时", "有会", "插了个会", "挪一下", "推迟",
    "状态不好", "有点累", "精力不够", "轻装", "路程", "通勤",
)
_START_FOCUS_CUES = (
    "开始吧", "好，开始", "好的开始", "开干", "开始做", "开启专注", "开启番茄", "开始计时",
    "开始第一项", "就按这个开始", "开始推进", "启动时钟", "开始专注",
)
_FINISH_CUES = (
    "结束了", "做完了", "完成了", "搞定了", "收尾了", "画完了", "写完了", "练完了", "跑完了",
    "先停一下", "暂停一下", "卡住了", "被打断", "停下来", "刚做完", "刚结束",
)
_LOG_EXEC_CUES = (
    "补录", "记录时间", "记录执行", "实际执行", "推进了", "刚才", "刚刚", "昨晚", "昨天", "前天",
    "做了", "写了", "画了", "学了", "练了", "跑了",
)


def _match_task_for_execution_log(text: str, today_str: str) -> Optional[Dict[str, Any]]:
    """Find best matching recent/today task mentioned in user's natural execution log text."""
    with _db_mod.db.session() as conn:
        rows = conn.execute(
            """
            SELECT * FROM tasks
            WHERE deleted_at = '' AND status != 'cancelled'
            ORDER BY CASE WHEN scheduled_date = ? THEN 0 ELSE 1 END,
                     CASE WHEN status = 'in_progress' THEN 0 ELSE 1 END,
                     scheduled_date DESC, updated_at DESC
            LIMIT 40
            """,
            (today_str,),
        ).fetchall()
    candidates = [dict(r) for r in rows]
    if not candidates:
        return None
    low_text = text.lower()
    best_task = None
    best_score = 0
    for t in candidates:
        title = str(t.get("title") or "").strip()
        if not title:
            continue
        low_title = title.lower()
        if low_title in low_text:
            score = len(low_title) * 10
        else:
            # Match meaningful tokens/substrings (>= 2 chars)
            tokens = [tok for tok in re.split(r"[\s,，。、：:·\-_/()（）]+", low_title) if len(tok) >= 2]
            score = sum(len(tok) * 2 for tok in tokens if tok in low_text)
        if score > best_score:
            best_score = score
            best_task = t
    if best_task and best_score >= 4:
        return best_task
    return _pick_current_or_next_task(today_str) or candidates[0]


def infer_status_from_reflection(text: str) -> Tuple[str, str]:
    """Deterministically infer task status from user's natural reflection text. Returns (status, label_cn)."""
    s = str(text or "").strip()
    if any(k in s for k in ("被打断", "打断了", "被叫去", "临时开会", "突发中断")):
        return "interrupted", "中途被打断"
    if any(k in s for k in ("顺延", "明天再", "改天", "来不及", "没开始", "推到明天", "先放弃")):
        return "deferred", "已顺延"
    if any(k in s for k in ("推进大半", "推进了一大半", "做了一半", "只做了", "还没完", "未完成", "卡住", "继续做", "待续", "先停")):
        return "in_progress", "推进中（待续）"
    if any(k in s for k in ("搞定", "做完", "完成", "收尾", "画完", "写完", "练完", "跑完", "达标", "全部", "很顺手")):
        return "done", "已完成"
    return "done", "已完成"


def _get_today_unfinished_tasks(today_str: str) -> List[Dict[str, Any]]:
    with _db_mod.db.session() as conn:
        rows = conn.execute(
            """
            SELECT * FROM tasks
            WHERE deleted_at = '' AND scheduled_date = ?
              AND status IN ('todo', 'in_progress', 'interrupted')
            ORDER BY CASE WHEN status = 'in_progress' THEN 0 ELSE 1 END,
                     CASE WHEN start_time = '' THEN 1 ELSE 0 END,
                     start_time ASC,
                     CASE priority WHEN 'P0' THEN 0 WHEN 'P1' THEN 1 ELSE 2 END,
                     created_at ASC
            """,
            (today_str,),
        ).fetchall()
    return [dict(r) for r in rows]


def _pick_current_or_next_task(today_str: str) -> Optional[Dict[str, Any]]:
    tasks = _get_today_unfinished_tasks(today_str)
    if not tasks:
        return None
    in_prog = next((t for t in tasks if t.get("status") == "in_progress"), None)
    return in_prog or tasks[0]


def _compute_today_reschedule_proposal(user_text: str) -> Dict[str, Any]:
    """Deterministic Plan-C reschedule computation using real local time, work hours, locked blocks, and SOP memories."""
    tz_name = _db_mod.db.get_setting("timezone", "Asia/Shanghai")
    local_now = get_local_now(tz_name)
    today_str = local_now.strftime("%Y-%m-%d")
    tomorrow_str = (local_now.date() + timedelta(days=1)).isoformat()

    work_start = str(_db_mod.db.get_setting("work_start", "09:30") or "09:30")
    work_end = str(_db_mod.db.get_setting("work_end", "21:30") or "21:30")
    lunch_start = str(_db_mod.db.get_setting("lunch_start", "12:00") or "12:00")
    lunch_end = str(_db_mod.db.get_setting("lunch_end", "13:30") or "13:30")
    evening_break_start = str(_db_mod.db.get_setting("evening_break_start", "18:00") or "18:00")
    evening_break_end = str(_db_mod.db.get_setting("evening_break_end", "19:30") or "19:30")

    # Round current time up to next 5-minute mark for crisp scheduling; respect explicit start time in user text
    from backend.services.sop_reschedule import extract_explicit_start_time_from_text
    from backend.services.schedule_kernel import (
        build_anchor_slot_map,
        compile_schedule_constraints,
        compute_stability_summary,
        detect_full_replan_intent,
        enforce_all_memories_and_quality_gate,
    )
    from backend.services.memory_service import list_memories
    explicit_text_start = extract_explicit_start_time_from_text(user_text)
    cur_min = local_now.hour * 60 + local_now.minute
    rounded_min = ((cur_min + 4) // 5) * 5
    now_hm = f"{min(23, rounded_min // 60):02d}:{rounded_min % 60:02d}"
    if explicit_text_start:
        window_start = explicit_text_start
    else:
        window_start = max(work_start, now_hm) if now_hm < work_end else now_hm

    # Extend evening window gracefully if user wakes up late or works late into the night
    eff_end = work_end
    if window_start >= eff_end:
        eff_end = "23:59" if window_start >= "22:00" else "22:30"

    all_todo = _get_today_unfinished_tasks(today_str)
    locked = [t for t in all_todo if int(t.get("is_locked") or 0) == 1]
    movable = [t for t in all_todo if int(t.get("is_locked") or 0) != 1]
    full_replan = detect_full_replan_intent(user_text)
    anchor_slots = build_anchor_slot_map(movable)

    constraints = compile_schedule_constraints(
        situation=user_text,
        target_date=today_str,
        win_start=window_start,
        win_end=eff_end,
        lunch_start=lunch_start,
        lunch_end=lunch_end,
        evening_break_start=evening_break_start,
        evening_break_end=evening_break_end,
        existing_locked=locked,
    )

    # If user explicitly says tired / light mode, keep P0 + at most 2 P1s and defer P2s gently
    light_mode = bool(constraints.get("light_mode")) or any(k in user_text for k in ("有点累", "精力不够", "状态不好", "轻装", "调松"))
    pre_deferred: List[Dict[str, Any]] = []
    if light_mode:
        next_movable = []
        for t in movable:
            if t.get("priority") == "P2":
                d_copy = dict(t)
                d_copy["defer_reason"] = "精力偏低，主动轻装顺延至明日"
                d_copy["new_date"] = tomorrow_str
                pre_deferred.append(d_copy)
            else:
                next_movable.append(t)
        movable = next_movable

    kept, overflow, warnings = validate_and_fix_schedule(
        kept_tasks=movable,
        locked_tasks=locked,
        window_start=window_start,
        window_end=eff_end,
        lunch_start=lunch_start,
        lunch_end=lunch_end,
        evening_break_start=evening_break_start,
        evening_break_end=evening_break_end,
        target_date=today_str,
        anchor_slots=anchor_slots,
        preserve_anchors=(not full_replan),
    )
    overflow = list(overflow) + pre_deferred

    # Deterministically enforce ALL 4 long-term memory types + quality gate
    active_mems = list_memories(scope="schedule", active_only=True)
    kept, _new_ignored, overflow, applied_memories, quality_checks = enforce_all_memories_and_quality_gate(
        validated_existing=kept,
        validated_new=[],
        deferred_tasks=overflow,
        pinned_in_progress=[t for t in kept if t.get("status") == "in_progress"],
        constraints=constraints,
        active_memories=active_mems,
        tomorrow_str=tomorrow_str,
        anchor_slots=anchor_slots,
        preserve_anchors=(not full_replan),
    )
    stability_summary = compute_stability_summary(
        before_tasks=all_todo,
        after_tasks=kept,
        new_tasks=[],
        deferred_tasks=overflow,
        full_replan=full_replan,
    )
    if applied_memories:
        now_hit = utc_now_iso()
        with _db_mod.db.session() as conn:
            for am in applied_memories:
                conn.execute(
                    "UPDATE user_memories SET hit_count = hit_count + 1, last_used_at = ? WHERE id = ?",
                    (now_hit, am["id"]),
                )

    # Plan C Risk Assessment: touching a locked task OR overflowing any P0 task triggers High Risk confirmation!
    risk_reasons: List[str] = []
    for ov in overflow:
        if str(ov.get("priority") or "").upper() == "P0":
            risk_reasons.append(f"P0 核心任务「{ov.get('title')}」将被顺延至 {ov.get('new_date') or tomorrow_str}")

    locked_orig = {t["id"]: (t.get("start_time"), t.get("end_time")) for t in locked}
    kept_by_id = {t["id"]: t for t in kept if t.get("id")}
    for lid, (os_, oe_) in locked_orig.items():
        if lid not in kept_by_id:
            lt = next((x for x in locked if x["id"] == lid), None)
            risk_reasons.append(f"锁定任务「{(lt or {}).get('title', lid)}」将被移出今日时段")
        else:
            kt = kept_by_id[lid]
            if (kt.get("start_time"), kt.get("end_time")) != (os_, oe_):
                risk_reasons.append(f"锁定任务「{kt.get('title')}」时间将被调整为 {kt.get('start_time')}–{kt.get('end_time')}")

    risk_level = "high" if risk_reasons else "low"
    label = "起床自动重排" if any(k in user_text for k in ("醒", "起", "睡过头")) else "轻装节奏调整" if light_mode else "对话动态重排"

    return {
        "proposal_id": new_id("prp"),
        "target_date": today_str,
        "tomorrow_date": tomorrow_str,
        "window_start": window_start,
        "window_end": eff_end,
        "label": label,
        "kept_tasks": kept,
        "overflow_tasks": overflow,
        "warnings": warnings,
        "applied_memories": [{"id": m["id"], "rule_text": m["rule_text"], "category": m["category"]} for m in applied_memories],
        "quality_checks": quality_checks,
        "stability_summary": stability_summary,
        "risk_level": risk_level,
        "risk_reasons": risk_reasons,
    }


def apply_companion_reschedule_proposal(proposal: Dict[str, Any]) -> Dict[str, Any]:
    """Commit a reschedule proposal into SQLite tasks & record an immutable schedule version snapshot."""
    target_date = proposal["target_date"]
    tomorrow_date = proposal.get("tomorrow_date") or target_date
    kept = proposal.get("kept_tasks") or []
    overflow = proposal.get("overflow_tasks") or []

    # Ensure baseline v1 exists before first mutation
    ensure_baseline_version(target_date, label="初始排期")
    prev_versions = list_schedule_versions(target_date)
    prev_ver = prev_versions[0] if prev_versions else None

    now = utc_now_iso()
    with _db_mod.db.session() as conn:
        for t in kept:
            tid = t.get("id")
            if not tid:
                continue
            conn.execute(
                """
                UPDATE tasks
                SET start_time = ?, end_time = ?, duration_minutes = ?, updated_at = ?
                WHERE id = ? AND deleted_at = ''
                """,
                (
                    t.get("start_time") or "",
                    t.get("end_time") or "",
                    int(t.get("duration_minutes") or 30),
                    now,
                    tid,
                ),
            )
        for ov in overflow:
            tid = ov.get("id")
            if not tid:
                continue
            reason = str(ov.get("defer_reason") or "动态重排顺延").strip()
            conn.execute(
                """
                UPDATE tasks
                SET status = 'deferred', defer_reason = ?, updated_at = ?
                WHERE id = ? AND deleted_at = ''
                """,
                (reason, now, tid),
            )
            # Also create a clean carry-over task on tomorrow if none exists with same title
            new_d = ov.get("new_date") or tomorrow_date
            dup = conn.execute(
                "SELECT id FROM tasks WHERE deleted_at = '' AND scheduled_date = ? AND title = ?",
                (new_d, ov.get("title") or ""),
            ).fetchone()
            if not dup and ov.get("title"):
                conn.execute(
                    """
                    INSERT INTO tasks (
                        id, title, description, priority, plan_level, scheduled_date,
                        start_time, end_time, duration_minutes, remind_before_minutes,
                        remind_at, reminder_sent_at, status, is_locked, defer_reason,
                        progress_note, completed_at, deleted_at,
                        recurrence_rule, recurrence_series_id, recurrence_end_date,
                        schedule_mode, time_slot_label, sub_items_json,
                        goal_id, notion_page_id, created_at, updated_at
                    )
                    VALUES (?, ?, ?, ?, 'day', ?, '', '', ?, NULL, '', '', 'todo', 0, '', '', '', '', '', '', '', 'strict', '', '[]', ?, '', ?, ?)
                    """,
                    (
                        new_id("tsk"),
                        ov.get("title"),
                        ov.get("description") or "",
                        ov.get("priority") or "P1",
                        new_d,
                        int(ov.get("duration_minutes") or 30),
                        ov.get("goal_id"),
                        now,
                        now,
                    ),
                )

    summary = f"保留 {len(kept)} 项日程，顺延 {len(overflow)} 项"
    if proposal.get("applied_memories"):
        summary += f"（套用 {len(proposal['applied_memories'])} 条习惯）"
    new_ver = record_schedule_version(
        target_date,
        label=proposal.get("label") or "对话自动重排",
        trigger_source="agent_reschedule",
        change_summary=summary,
    )
    return {
        "version": new_ver,
        "prev_version_id": prev_ver["id"] if prev_ver else "",
        "prev_version_num": prev_ver["version_num"] if prev_ver else 0,
    }


def try_handle_today_companion_turn(
    *,
    session: Dict[str, Any],
    user_text: str,
) -> Optional[Dict[str, Any]]:
    """
    Deterministic Daily Companion State Machine for module == 'today'.
    Returns None if the message is general freeform chat that should fall through to the LLM.
    Otherwise returns a complete deterministic response dict:
      { "intent", "reply", "companion_card", "detected_memories", "next_draft_state" }
    """
    text = str(user_text or "").strip()
    if not text:
        return None

    tz_name = _db_mod.db.get_setting("timezone", "Asia/Shanghai")
    local_now = get_local_now(tz_name)
    today_str = local_now.strftime("%Y-%m-%d")
    cur_draft = dict(session.get("draft") or {})
    awaiting_tid = str(cur_draft.get("awaiting_reflection_task_id") or "").strip()
    awaiting_fid = str(cur_draft.get("awaiting_reflection_focus_id") or "").strip()

    # Always scan for long-term user preferences on every turn (0ms regex)
    detected_memories = extract_and_save_memories_from_text(text, source_type="auto")

    focus_st = get_focus_status()
    active_focus = focus_st.get("active_session")

    is_wake_resched = any(k in text for k in _WAKE_RESCHEDULE_CUES)
    is_start_focus = any(k in text for k in _START_FOCUS_CUES)
    is_finish = any(k in text for k in _FINISH_CUES)
    parsed_exec_segments = parse_natural_execution_segments(text, local_now)
    is_explicit_exec_log = bool(parsed_exec_segments) and not is_wake_resched and not is_start_focus and (
        any(k in text for k in _LOG_EXEC_CUES) or is_finish
    )

    # 0. Explicit natural-language execution time logging (multi-segment & past-date supported!)
    if is_explicit_exec_log and not awaiting_tid and not is_finish:
        target_task = _match_task_for_execution_log(text, today_str)
        if target_task:
            for seg in parsed_exec_segments:
                seg["note"] = text[:160]
            try:
                log_res = create_execution_logs(target_task["id"], parsed_exec_segments, default_source="agent")
                summary = log_res["summary"]
                segs_txt = "、".join(
                    (
                        f"{s['execution_date']} {s['start_time']}–{s['end_time']}（{s['duration_minutes']}m）"
                        if s.get("start_time") and s.get("end_time")
                        else f"{s['execution_date']} {s['duration_minutes']}m"
                    )
                    for s in log_res["created"]
                )
                warn_txt = ""
                if log_res.get("overlap_warnings"):
                    warn_txt = f"\n\n> 提示：{log_res['overlap_warnings'][0]['message']}"
                return {
                    "intent": "companion_execution_logged",
                    "reply": (
                        f"已为你记录「**{target_task['title']}**」的实际执行时间：{segs_txt}。\n"
                        f"该日程当前累计实际投入 **{summary['actual_duration_minutes']} 分钟**（共 {summary['execution_logs_count']} 段，原计划 {summary['planned_minutes']} 分钟）。"
                        f"{warn_txt}"
                    ),
                    "companion_card": {
                        "type": "execution_logged",
                        "task_id": target_task["id"],
                        "task_title": target_task["title"],
                        "created": log_res["created"],
                        "summary": summary,
                        "overlap_warnings": log_res.get("overlap_warnings") or [],
                    },
                    "detected_memories": detected_memories,
                    "next_draft_state": cur_draft,
                }
            except Exception:
                pass

    # 0.5 Natural-language Life State capture (non-destructive: extracts & saves state, NEVER silently rewrites approved tasks!)
    if not awaiting_tid and not is_wake_resched and not is_start_focus and not is_finish:
        try:
            from backend.services.life_state_decision import evaluate_life_state_strategy
            from backend.services.life_state_service import (
                create_life_state_log,
                extract_life_state_deterministic,
                is_life_state_expression,
                summarize_log_compact,
            )

            if is_life_state_expression(text):
                extracted = extract_life_state_deterministic(text)
                has_extracted = bool(
                    any(extracted.get(d) is not None for d in ("energy", "focus", "stress", "fulfillment", "recovery"))
                    or extracted.get("mood_tags")
                    or extracted.get("wishes")
                    or extracted.get("constraints")
                )
                if has_extracted:
                    saved_log = create_life_state_log(
                        {
                            "record_date": today_str,
                            "raw_text": text,
                            "energy": extracted.get("energy"),
                            "focus": extracted.get("focus"),
                            "stress": extracted.get("stress"),
                            "fulfillment": extracted.get("fulfillment"),
                            "recovery": extracted.get("recovery"),
                            "mood_tags": extracted.get("mood_tags") or [],
                            "mood_note": extracted.get("mood_note") or "",
                            "wishes": extracted.get("wishes") or [],
                            "constraints": extracted.get("constraints") or [],
                            "source": "active",
                            "confidence": extracted.get("confidence") or "medium",
                            "field_provenance": extracted.get("field_provenance") or {},
                            "ai_extracted": extracted,
                        }
                    )
                    strategy = evaluate_life_state_strategy(target_date=today_str)
                    compact_desc = summarize_log_compact(saved_log)
                    reeval_hint = (
                        f"\n\n{strategy['reevaluation_reason']} 如需调整，可点击下方按钮先预览草案，由你确认后再更新。"
                        if strategy.get("needs_reevaluation")
                        else "\n\n当前排期负荷整体可控，保持原计划即可；你也可以随时点击下方胶囊修正识别结果。"
                    )
                    return {
                        "intent": "companion_life_state_captured",
                        "reply": f"已记下你此刻的状态：**{compact_desc}**（未提及的维度已保持未知，不做臆测）。{reeval_hint}",
                        "companion_card": {
                            "type": "life_state_captured",
                            "log": saved_log,
                            "strategy": strategy,
                            "extraction_notes": extracted.get("extraction_notes") or [],
                        },
                        "detected_memories": detected_memories,
                        "next_draft_state": cur_draft,
                    }
        except Exception:
            pass

    # 1. If waiting for reflection from a finished task/clock, settle the reflection!
    if awaiting_tid and not is_wake_resched and not is_start_focus:
        return _settle_reflection_turn(
            task_id=awaiting_tid,
            focus_id=awaiting_fid,
            reflection_text=text,
            today_str=today_str,
            detected_memories=detected_memories,
            cur_draft=cur_draft,
        )

    # 2. User says "开始了 / 开始吧 / 开启专注时钟"
    if is_start_focus:
        target_task = _pick_current_or_next_task(today_str)
        if not target_task:
            return {
                "intent": "companion_info",
                "reply": "今天暂时还没有待开始的任务哦。你可以直接说「我醒了，帮我排一下今天」或去新建一项任务！",
                "companion_card": None,
                "detected_memories": detected_memories,
                "next_draft_state": cur_draft,
            }
        silk = get_silk_profile()
        default_mode = (silk.get("prefs") or {}).get("default_mode") or "pomodoro"
        planned = int(target_task.get("duration_minutes") or 25)
        if default_mode == "pomodoro":
            planned = int((silk.get("prefs") or {}).get("pomodoro_minutes") or 25)
        started = start_focus_session(
            task_id=target_task["id"],
            task_title=target_task["title"],
            mode=default_mode,
            planned_minutes=planned,
            session_id=session["id"],
        )
        next_state = dict(cur_draft)
        next_state.pop("awaiting_reflection_task_id", None)
        return {
            "intent": "companion_focus_started",
            "reply": f"好嘞！已为你开启「{target_task['title']}」的专注时钟（当前织丝境界：**{silk['tier_name']}**）。专注结束后直接对我说「结束了」或点击时钟完成即可。",
            "companion_card": {
                "type": "focus_started",
                "task": {
                    "id": target_task["id"],
                    "title": target_task["title"],
                    "priority": target_task.get("priority", "P1"),
                    "duration_minutes": int(target_task.get("duration_minutes") or 30),
                },
                "focus_session": started["focus_session"],
                "silk": started["silk"],
                "auto_open_clock": True,
            },
            "detected_memories": detected_memories,
            "next_draft_state": next_state,
        }

    # 3. User says "结束了 / 做完了 / 卡住了"
    if is_finish:
        target_tid = (active_focus or {}).get("task_id")
        target_title = (active_focus or {}).get("task_title") or ""
        target_task = None
        if target_tid:
            with _db_mod.db.session() as conn:
                r = conn.execute("SELECT * FROM tasks WHERE id = ? AND deleted_at = ''", (target_tid,)).fetchone()
                if r:
                    target_task = dict(r)
        if not target_task:
            target_task = _pick_current_or_next_task(today_str)
            if target_task:
                target_tid = target_task["id"]
                target_title = target_task["title"]

        if not target_task:
            return {
                "intent": "companion_info",
                "reply": "今天的所有日程看起来都已经收尾啦！辛苦了，好好放松一下吧。",
                "companion_card": None,
                "detected_memories": detected_memories,
                "next_draft_state": cur_draft,
            }

        # Stop any active focus session & weave silk meters!
        woven_mins = 0.0
        focus_id_done = ""
        silk_after = get_silk_profile()
        if active_focus:
            f_res = finish_focus_session(active_focus["id"], reflection_note="", task_status=None, cancel=False)
            woven_mins = float(f_res["focus_session"].get("actual_minutes") or 0)
            focus_id_done = active_focus["id"]
            silk_after = f_res["silk"]
        elif parsed_exec_segments:
            # If user finished a task while mentioning explicit times (e.g. "14:10-15:00 做完了"), log them automatically!
            try:
                for seg in parsed_exec_segments:
                    seg["note"] = text[:160]
                create_execution_logs(target_task["id"], parsed_exec_segments, default_source="agent")
                woven_mins = float(sum(int(s.get("duration_minutes") or 0) for s in parsed_exec_segments))
            except Exception:
                pass

        # If user already gave rich reflection details in the same sentence (>= 14 chars with nuance), settle directly!
        has_rich_detail = len(text) >= 14 and any(k in text for k in ("，", ",", "但", "不过", "感觉", "卡", "因为", "学会", "完成", "画", "写", "练", "跑"))
        if has_rich_detail:
            return _settle_reflection_turn(
                task_id=target_task["id"],
                focus_id=focus_id_done,
                reflection_text=text,
                today_str=today_str,
                detected_memories=detected_memories,
                cur_draft=cur_draft,
                woven_minutes=woven_mins,
                silk_profile=silk_after,
            )

        # Otherwise warmly ask for their reflection with 3 low-friction quick chips
        next_state = dict(cur_draft)
        next_state["awaiting_reflection_task_id"] = target_task["id"]
        next_state["awaiting_reflection_focus_id"] = focus_id_done
        mins_hint = f"刚才专注编织了 **{woven_mins:g} 米**星丝（约 {woven_mins:g} 分钟），" if woven_mins > 0 else ""
        return {
            "intent": "companion_ask_reflection",
            "reply": f"辛苦啦！{mins_hint}关于「**{target_title or target_task['title']}**」，这次推进得顺手吗？大概完成了多少，或者有什么感想与卡点想顺手记下来？",
            "companion_card": {
                "type": "ask_reflection",
                "task_id": target_task["id"],
                "task_title": target_title or target_task["title"],
                "woven_minutes": woven_mins,
                "silk": silk_after,
                "quick_chips": [
                    "全部搞定，做得很顺手！",
                    "推进了一大半，还剩收尾下次接着做",
                    "中途有点卡住或被打断了，想顺延一下",
                ],
            },
            "detected_memories": detected_memories,
            "next_draft_state": next_state,
        }

    # 4. User says "我醒了 / 重新排一下 / 临时有个会 / 健身路程15min..."
    if is_wake_resched or detected_memories:
        proposal = _compute_today_reschedule_proposal(text)
        kept = proposal["kept_tasks"]
        overflow = proposal["overflow_tasks"]
        if not kept and not overflow:
            mem_note = f"另外我已经帮你记住了 {len(detected_memories)} 条长期习惯，以后排期会自动套用！" if detected_memories else ""
            return {
                "intent": "companion_info",
                "reply": f"早安！我看今天（{proposal['target_date']}）目前还没有待办日程，你可以先去右侧书签翻到今日日程加几条，或者去「计划拟定」直接生成今天的安排。{mem_note}",
                "companion_card": None,
                "detected_memories": detected_memories,
                "next_draft_state": cur_draft,
            }

        next_task = kept[0] if kept else None
        if proposal["risk_level"] == "low":
            # Plan C: Low-risk -> auto-apply immediately + provide 1-click Undo to previous version!
            committed = apply_companion_reschedule_proposal(proposal)
            ver = committed["version"]
            next_state = dict(cur_draft)
            next_state.pop("pending_reschedule", None)
            mem_cnt = len(proposal["applied_memories"])
            mem_hint = f"并自动套用了 {mem_cnt} 条个人习惯，" if mem_cnt else ""
            reply = (
                f"已按此刻（{proposal['window_start']}）为你自动重排好今日日程（更新至 **v{ver['version_num']}**），"
                f"{mem_hint}共安排 {len(kept)} 项任务"
                + (f"（温和顺延 {len(overflow)} 项至明日）" if overflow else "")
                + (f"。第一项建议先做「**{next_task['title']}**」，准备好就点下方按钮或直接说「开始吧」开启专注时钟！" if next_task else "。")
            )
            return {
                "intent": "companion_reschedule_applied",
                "reply": reply,
                "companion_card": {
                    "type": "reschedule_applied",
                    "target_date": proposal["target_date"],
                    "version_num": ver["version_num"],
                    "version_id": ver["id"],
                    "label": ver["label"],
                    "prev_version_id": committed["prev_version_id"],
                    "prev_version_num": committed["prev_version_num"],
                    "applied_memories": proposal["applied_memories"],
                    "kept_tasks": [
                        {
                            "id": t["id"],
                            "title": t["title"],
                            "priority": t.get("priority", "P1"),
                            "start_time": t.get("start_time", ""),
                            "end_time": t.get("end_time", ""),
                            "duration_minutes": int(t.get("duration_minutes") or 30),
                            "is_locked": bool(t.get("is_locked")),
                        }
                        for t in kept[:12]
                    ],
                    "overflow_tasks": [
                        {"id": t["id"], "title": t["title"], "priority": t.get("priority", "P1"), "new_date": t.get("new_date", proposal["tomorrow_date"])}
                        for t in overflow[:8]
                    ],
                    "next_task": {
                        "id": next_task["id"],
                        "title": next_task["title"],
                        "duration_minutes": int(next_task.get("duration_minutes") or 25),
                    }
                    if next_task
                    else None,
                },
                "detected_memories": detected_memories,
                "next_draft_state": next_state,
            }

        # Plan C: High-risk (touches P0 or Locked block) -> pause and ask user confirmation!
        next_state = dict(cur_draft)
        next_state["pending_reschedule"] = proposal
        return {
            "intent": "companion_reschedule_confirm",
            "reply": f"按此刻（{proposal['window_start']}）重排时，我发现这个方案会触及你的 **P0 核心任务或已锁定时间块**，所以我先停住等你拍板确认后再写入：",
            "companion_card": {
                "type": "reschedule_confirm",
                "proposal_id": proposal["proposal_id"],
                "target_date": proposal["target_date"],
                "risk_reasons": proposal["risk_reasons"],
                "applied_memories": proposal["applied_memories"],
                "kept_tasks": [
                    {
                        "id": t["id"],
                        "title": t["title"],
                        "priority": t.get("priority", "P1"),
                        "start_time": t.get("start_time", ""),
                        "end_time": t.get("end_time", ""),
                        "is_locked": bool(t.get("is_locked")),
                    }
                    for t in kept[:12]
                ],
                "overflow_tasks": [
                    {"id": t["id"], "title": t["title"], "priority": t.get("priority", "P1"), "new_date": t.get("new_date", proposal["tomorrow_date"])}
                    for t in overflow[:8]
                ],
            },
            "detected_memories": detected_memories,
            "next_draft_state": next_state,
        }

    return None


def _settle_reflection_turn(
    *,
    task_id: str,
    focus_id: str,
    reflection_text: str,
    today_str: str,
    detected_memories: List[Dict[str, Any]],
    cur_draft: Dict[str, Any],
    woven_minutes: float = 0.0,
    silk_profile: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    inferred_status, status_cn = infer_status_from_reflection(reflection_text)
    now = utc_now_iso()
    task_title = ""
    with _db_mod.db.session() as conn:
        row = conn.execute("SELECT * FROM tasks WHERE id = ? AND deleted_at = ''", (task_id,)).fetchone()
        if row:
            task_title = str(row["title"] or "")
            prev_note = str(row["progress_note"] or "").strip()
            merged_note = f"{prev_note}\n{reflection_text}".strip() if (prev_note and reflection_text not in prev_note) else reflection_text
            comp_at = now if (inferred_status == "done" and not row["completed_at"]) else (row["completed_at"] or "")
            conn.execute(
                "UPDATE tasks SET status = ?, progress_note = ?, completed_at = ?, updated_at = ? WHERE id = ?",
                (inferred_status, merged_note[:800], comp_at, now, task_id),
            )
        if focus_id:
            conn.execute(
                "UPDATE focus_sessions SET reflection_note = ? WHERE id = ?",
                (reflection_text[:500], focus_id),
            )

    growth_events: Dict[str, Any] = {}
    if inferred_status == "done":
        try:
            from backend.services.growth_service import handle_task_completed_growth
            growth_events = handle_task_completed_growth(task_id)
        except Exception:
            growth_events = {}

    next_state = dict(cur_draft)
    next_state.pop("awaiting_reflection_task_id", None)
    next_state.pop("awaiting_reflection_focus_id", None)

    next_task = _pick_current_or_next_task(today_str)
    if next_task and next_task["id"] == task_id and inferred_status == "done":
        next_task = None

    next_hint = (
        f"休息片刻后，下一项是「**{next_task['title']}**」，随时说「开始吧」或点下方按钮继续！"
        if next_task
        else "今天的待办都已收尾，干得漂亮！"
    )
    reply = f"已记下你的感想，并将「**{task_title or '当前任务'}**」状态自动更新为 **{status_cn}**。{next_hint}"

    return {
        "intent": "companion_reflection_settled",
        "reply": reply,
        "companion_card": {
            "type": "reflection_settled",
            "task_id": task_id,
            "task_title": task_title,
            "inferred_status": inferred_status,
            "status_label": status_cn,
            "reflection_note": reflection_text,
            "woven_minutes": woven_minutes,
            "silk": silk_profile or get_silk_profile(),
            "growth_events": growth_events,
            "next_task": {
                "id": next_task["id"],
                "title": next_task["title"],
                "duration_minutes": int(next_task.get("duration_minutes") or 25),
            }
            if next_task
            else None,
        },
        "detected_memories": detected_memories,
        "next_draft_state": next_state,
    }
