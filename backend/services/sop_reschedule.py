from __future__ import annotations

import json
import re
from datetime import date, datetime, timedelta
from typing import Any, Dict, List, Optional, Tuple

from backend.database import new_id, utc_now_iso
from backend.services.llm_router import LLMError, extract_json_payload
from backend.services.schedule_kernel import (
    build_anchor_slot_map,
    build_deterministic_fallback_reschedule,
    compile_schedule_constraints,
    compress_discard_feedback_for_prompt,
    compute_stability_summary,
    detect_full_replan_intent,
    enforce_all_memories_and_quality_gate,
    enforce_schedule_stability_guard,
    normalize_llm_reschedule_payload,
)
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


_CN_NUM_MAP = {
    "零": 0, "〇": 0, "一": 1, "二": 2, "两": 2, "三": 3, "四": 4,
    "五": 5, "六": 6, "七": 7, "八": 8, "九": 9, "十": 10,
    "十一": 11, "十二": 12,
}


def _parse_cn_or_int_hour(raw: str) -> Optional[int]:
    s = str(raw or "").strip()
    if not s:
        return None
    if s.isdigit():
        return int(s)
    return _CN_NUM_MAP.get(s)


def extract_explicit_start_time_from_text(text: str) -> Optional[str]:
    """Deterministically extract an explicit start time from natural Chinese/English reschedule input.
    Examples: '日程从上午11点开始' -> '11:00', '下午两点半再开工' -> '14:30', '10:30 才能开工' -> '10:30'.
    """
    s = str(text or "").strip()
    if not s:
        return None

    # Pattern 1: explicit start cue after the time, e.g. "(从)?(上午/下午/晚上)? 11点(半/30分)? (再/才/才能)?(开始|开工|启动|起|排)"
    pat_after = re.compile(
        r"(?:从|大概|预计|准备|打算|改到|推迟到|延后到|顺延到|最早|今天|明天)?\s*"
        r"(凌晨|早上|早晨|清晨|上午|中午|下午|傍晚|晚上)?\s*"
        r"(1?\d|2[0-3]|十一|十二|[一二两三四五六七八九十])\s*"
        r"(?:[:：]\s*([0-5]\d)|[点时]\s*(半|一刻|三刻|[0-5]?\d\s*分?)?)\s*"
        r"(?:左右|以后|之后|后)?\s*(?:再|才|才能|可以|能)?\s*"
        r"(?:开始|开工|启动|起排|排起|算起|起|执行)"
    )
    # Pattern 2: explicit "从/自 <time>" even when '开始' is separated by a few chars, e.g. "从上午11点往后排"
    pat_from = re.compile(
        r"(?:从|自)\s*"
        r"(凌晨|早上|早晨|清晨|上午|中午|下午|傍晚|晚上)?\s*"
        r"(1?\d|2[0-3]|十一|十二|[一二两三四五六七八九十])\s*"
        r"(?:[:：]\s*([0-5]\d)|[点时]\s*(半|一刻|三刻|[0-5]?\d\s*分?)?)"
    )

    m = pat_after.search(s) or pat_from.search(s)
    if not m:
        return None

    period, raw_h, colon_min, dot_min = m.group(1) or "", m.group(2) or "", m.group(3) or "", m.group(4) or ""
    hour = _parse_cn_or_int_hour(raw_h)
    if hour is None or hour > 23:
        return None

    minute = 0
    if colon_min:
        minute = int(colon_min)
    elif dot_min:
        dm = dot_min.replace("分", "").strip()
        if dm == "半":
            minute = 30
        elif dm == "一刻":
            minute = 15
        elif dm == "三刻":
            minute = 45
        elif dm.isdigit():
            minute = int(dm)
    if not (0 <= minute <= 59):
        return None

    if period in ("下午", "傍晚", "晚上"):
        if 1 <= hour <= 11:
            hour += 12
    elif period == "中午":
        if 1 <= hour <= 5:
            hour += 12
    elif period == "凌晨":
        if hour == 12:
            hour = 0

    if not (0 <= hour <= 23):
        return None
    return f"{hour:02d}:{minute:02d}"


def resolve_reschedule_window_start(
    *,
    situation: str,
    target_date: str,
    explicit_start: Optional[str],
    local_now: datetime,
    work_start: str,
    work_end: str,
) -> str:
    """Resolve unambiguous schedule window start time:
    1. Natural-language explicit start time (if user didn't pass an explicit override, or passed an untouched early-morning clock).
    2. Explicit API start time if provided.
    3. Future dates -> work_start.
    4. Early morning (today before work_start, e.g. 01:20) -> align to work_start instead of scheduling at midnight.
    5. Daytime today -> current local HH:MM.
    """
    today_str = local_now.strftime("%Y-%m-%d")
    now_hm = local_now.strftime("%H:%M")
    ws = (work_start or "09:00").strip()
    ws_min = parse_hhmm(ws) or (9 * 60)
    now_min = local_now.hour * 60 + local_now.minute

    parsed_text_start = extract_explicit_start_time_from_text(situation)
    clean_explicit = (explicit_start or "").strip()
    exp_min = parse_hhmm(clean_explicit) if clean_explicit else None

    if clean_explicit and exp_min is not None:
        # Guard legacy clients that auto-send early-morning clock when user explicitly wrote a daytime start
        if parsed_text_start and exp_min < ws_min and (parse_hhmm(parsed_text_start) or 0) >= ws_min:
            return parsed_text_start
        return format_hhmm(exp_min)

    if parsed_text_start:
        return parsed_text_start

    if target_date != today_str:
        return ws

    if target_date == today_str and now_min < ws_min:
        return ws

    return now_hm


class RescheduleMixin:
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
        work_start_cfg = self.db.get_setting("work_start", "09:00")
        win_end = work_end_time or self.db.get_setting("work_end", "22:00")
        win_start = resolve_reschedule_window_start(
            situation=situation,
            target_date=day_str,
            explicit_start=new_start_time,
            local_now=now,
            work_start=work_start_cfg,
            work_end=win_end,
        )
        if win_start >= win_end:
            win_end = "23:59" if win_start >= "22:00" else "22:30"
        lunch_start = self.db.get_setting("lunch_start", "12:00")
        lunch_end = self.db.get_setting("lunch_end", "13:30")
        evening_break_start = self.db.get_setting("evening_break_start", "18:00")
        evening_break_end = self.db.get_setting("evening_break_end", "19:30")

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
        full_replan = detect_full_replan_intent(situation)
        anchor_slots = build_anchor_slot_map(movable_tasks)
        now_hm = now.strftime("%H:%M")
        target_dt = datetime.strptime(day_str, "%Y-%m-%d")
        tomorrow_str = (target_dt + timedelta(days=1)).strftime("%Y-%m-%d")
        week_key = current_period_key("week", target_dt)
        month_key = target_dt.strftime("%Y-%m")

        # Evaluate current Life State strategy so reschedule respects recovery/light/explore modes
        ls_ctx_prompt = ""
        ls_strategy: Optional[Dict[str, Any]] = None
        try:
            from backend.services.life_state_decision import evaluate_life_state_strategy
            from backend.services.life_state_service import build_state_context_for_prompt

            ls_ctx = build_state_context_for_prompt(target_date=day_str, lookback_days=7)
            ls_strategy = evaluate_life_state_strategy(target_date=day_str, state_ctx=ls_ctx)
            ls_ctx_prompt = ls_ctx["prompt_text"]
        except Exception:
            ls_strategy = None
            ls_ctx_prompt = ""

        # Layer 1: Pre-LLM Input Constraint Compiler
        constraints = compile_schedule_constraints(
            situation=situation,
            target_date=day_str,
            win_start=win_start,
            win_end=win_end,
            lunch_start=lunch_start,
            lunch_end=lunch_end,
            evening_break_start=evening_break_start,
            evening_break_end=evening_break_end,
            existing_locked=locked_tasks,
            life_state_strategy=ls_strategy,
        )

        # Layer 2: Full Memory & Hierarchical Parent Plan Gathering (both fresh & non-empty day!)
        try:
            from backend.services.discard_feedback_service import get_discard_feedback_for_prompt
            recent_discard_feedback = get_discard_feedback_for_prompt(target_type="reschedule", limit=10)
            recent_discard_redlines = compress_discard_feedback_for_prompt(recent_discard_feedback, max_items=5)
        except Exception:
            recent_discard_feedback = []
            recent_discard_redlines = []

        active_memories: List[Dict[str, Any]] = []
        detected_mems: List[Dict[str, Any]] = []
        try:
            from backend.services.memory_service import (
                extract_and_save_memories_from_text,
                get_memories_for_prompt,
                list_memories,
            )
            if situation:
                detected_mems = extract_and_save_memories_from_text(situation, source_type="auto")
            active_memories = get_memories_for_prompt(scope="schedule", limit=12)
            # Ensure newly detected memories are immediately visible to both LLM and Kernel
            all_sched_mems = list_memories(scope="schedule", active_only=True)
        except Exception:
            all_sched_mems = []

        user_long_term_memories = [
            {
                "category": m.get("category") or "general",
                "rule_text": m.get("rule_text") or "",
                "trigger_tags": m.get("trigger_tags") or [],
            }
            for m in active_memories
            if m.get("rule_text")
        ]

        # Hierarchical cascading planning memory: current week parent_plan + active week/month OKRs + 7-day baseline
        parent_week_plan: Optional[Dict[str, Any]] = None
        active_goals: List[Dict[str, Any]] = []
        seven_day_avg_focus_minutes: Optional[int] = None
        with self.db.session() as conn:
            active_goals = [
                dict(r)
                for r in conn.execute(
                    """
                    SELECT id, title, level, period_key, progress, description
                    FROM goals
                    WHERE deleted_at = '' AND status = 'active' AND is_draft = 0
                    ORDER BY CASE WHEN period_key = ? THEN 0 WHEN period_key = ? THEN 1 ELSE 2 END,
                             updated_at DESC
                    LIMIT 12
                    """,
                    (week_key, month_key),
                ).fetchall()
            ]
            pr = conn.execute(
                """
                SELECT id, title, period_key, status
                FROM plan_drafts
                WHERE deleted_at = '' AND level = 'week' AND period_key = ? AND current_version > 0
                ORDER BY CASE WHEN status = 'approved' THEN 0 ELSE 1 END, updated_at DESC
                LIMIT 1
                """,
                (week_key,),
            ).fetchone()
            if pr:
                pv = conn.execute(
                    "SELECT summary, markdown_content FROM draft_versions WHERE draft_id = ? ORDER BY version DESC LIMIT 1",
                    (pr["id"],),
                ).fetchone()
                parent_week_plan = {
                    "period_key": pr["period_key"],
                    "title": pr["title"],
                    "status": pr["status"],
                    "summary": str(pv["summary"] or "")[:240] if pv else "",
                    "excerpt": str(pv["markdown_content"] or "")[:800] if pv else "",
                }
            # 7-day actual completed focus baseline
            seven_ago = (target_dt - timedelta(days=7)).strftime("%Y-%m-%d")
            day_sums = conn.execute(
                """
                SELECT scheduled_date, SUM(COALESCE(duration_minutes, 30)) AS mins
                FROM tasks
                WHERE deleted_at = '' AND status IN ('done', 'deferred_done')
                  AND scheduled_date >= ? AND scheduled_date < ?
                GROUP BY scheduled_date
                """,
                (seven_ago, day_str),
            ).fetchall()
            if day_sums:
                seven_day_avg_focus_minutes = int(round(sum(int(r["mins"] or 0) for r in day_sums) / len(day_sums)))

        if is_fresh_mode:
            system_prompt = f"""{self._get_persona()}

你正在处理用户的【AI 智能排程 · 新建今日日程清单】（目标日期：{day_str}，可用时间窗：{win_start}~{win_end}，系统当前时钟：{now_hm}）。

当前日期暂无可重排的待办或进行中日程，请根据用户输入的安排描述（`situation`），结合其周计划（`parent_week_plan`）、活跃目标（`active_goals`）、长期偏好记忆（`user_long_term_memories`）与已锁定事件（`locked_events`、`pre_locked_events`），直接规划一份可执行、时间块不重叠的今日日程清单：
1. 必须优先落实用户在 `situation` 中明确提到的所有事项、时间节点与约束；若用户描述较宽泛，可结合 `parent_week_plan` 与 `active_goals` 合理拆解 3–6 项具体可执行的时间块任务。
2. 所有新建任务写入 `new_tasks`（`kind: "planned"`，明确标注 `priority` 为 `P0`/`P1`/`P2`、具体 `start_time`/`end_time`、`duration_minutes` 与简洁可执行的 `description`）。
3. 严禁与 `locked_events` / `pre_locked_events` 时间重叠；严格尊重午休 `{lunch_start}~{lunch_end}`、晚休 `{evening_break_start}~{evening_break_end}` 以及 `user_long_term_memories` 中的通勤缓冲、精力时段、最小连续时间块与作息禁忌。
4. 仅当用户明确说明某事项有固定不可移动时间（如会议/外出/预约）时才将 `is_locked` 设为 `true`，普通任务设 `false`。
5. 务必参考 `recent_discard_redlines`（用户以往废弃重排方案的核心雷区），避开用户明确不喜欢的排程习惯。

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
                    "evening_break": {"start": evening_break_start, "end": evening_break_end},
                    "pre_locked_events": constraints["pre_locked_events"],
                    "max_focus_minutes": constraints["max_focus_minutes"],
                    "light_mode": constraints["light_mode"],
                    "locked_events": locked_tasks,
                    "completed_or_interrupted_tasks": [
                        {"id": t["id"], "title": t["title"], "status": t["status"], "start_time": t["start_time"], "end_time": t["end_time"]}
                        for t in done_tasks
                    ],
                    "parent_week_plan": parent_week_plan,
                    "active_goals": active_goals,
                    "user_long_term_memories": user_long_term_memories,
                    "life_state_context": {
                        "summary": ls_ctx_prompt,
                        "strategy": (ls_strategy or {}).get("mode", "normal"),
                        "strategy_label": (ls_strategy or {}).get("label", "正常模式"),
                        "rationale": (ls_strategy or {}).get("rationale", ""),
                    },
                    "recent_discard_redlines": recent_discard_redlines,
                    "recent_discard_feedback": recent_discard_feedback[:5],
                },
                ensure_ascii=False,
                indent=2,
            )
        else:
            stability_rule_block = (
                "0. **当前为【全天重排模式】**：用户明确要求重新规划全天，可在尊重硬锁定项与午晚休前提下自由重新排布未开始任务。"
                if full_replan
                else (
                    "0. **【最小扰动 · 温和紧凑铁律（最高优先级）】**：\n"
                    "   - 每一条既有未开始任务（`upcoming_tasks`）都带有原有锚点时段 `original_slot` 与大时段 `time_band`（上午/下午/晚上）；\n"
                    "   - **凡是未被用户在 `situation` 中提及、且其 `original_slot` 未与新事件/窗口起点/午晚休/长期记忆冲突的任务，严禁大改或打乱**：必须保持 `original_slot` 不变，最多只允许在同一大时段（上午/下午/晚上不串门）内温和前移 ≤ 30 分钟以填补紧邻空隙；\n"
                    "   - 严禁把原本下午的任务无故挪到上午或晚上，严禁把无关任务顺延或两两互换顺序！仅调整真正受冲突影响或被用户点名的任务。"
                )
            )
            system_prompt = f"""{self._get_persona()}

你正在处理用户的【状态感知 · 突发日程动态重排】（目标日期：{day_str}，当前参考时间：{win_start}，系统当前时钟：{now_hm}）。

核心铁律（必须严格遵守）：
{stability_rule_block}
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
5. **通用约束与长期记忆**：
   - 绝对不能移动 `locked_events` 与 `pre_locked_events`（已锁定事件）。
   - 优先保障与 `parent_week_plan` / `active_goals` 强对齐的 P0 任务在可用时间窗 `[{win_start}, {win_end}]` 内完成；严格尊重午休 `{lunch_start}~{lunch_end}`、晚休 `{evening_break_start}~{evening_break_end}` 以及 `user_long_term_memories` 中的路程缓冲、精力时段、最小块时长与作息禁忌；时间不够时果断将低优任务放入 `deferred_tasks`。
   - 必须遵守 `recent_discard_redlines` 中用户过往废弃重排方案的避坑红线。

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
                    "evening_break": {"start": evening_break_start, "end": evening_break_end},
                    "pre_locked_events": constraints["pre_locked_events"],
                    "max_focus_minutes": constraints["max_focus_minutes"],
                    "light_mode": constraints["light_mode"],
                    "in_progress_tasks": in_progress_tasks,
                    "locked_events": locked_tasks,
                    "reschedule_mode": "full_replan" if full_replan else "gentle_compact",
                    "upcoming_tasks": [
                        {
                            **t,
                            "original_slot": f"{t.get('start_time', '')}-{t.get('end_time', '')}".strip("-"),
                            "time_band": (
                                "上午"
                                if (parse_hhmm(t.get("start_time") or "") or 0) < 12 * 60
                                else ("下午" if (parse_hhmm(t.get("start_time") or "") or 0) < 18 * 60 else "晚上")
                            ),
                            "anchor_policy": "free" if full_replan else "keep_or_gentle_forward_30m_same_band",
                        }
                        for t in movable_tasks
                    ],
                    "completed_or_interrupted_tasks": [
                        {"id": t["id"], "title": t["title"], "status": t["status"], "start_time": t["start_time"], "end_time": t["end_time"]}
                        for t in done_tasks
                    ],
                    "parent_week_plan": parent_week_plan,
                    "active_goals": active_goals,
                    "user_long_term_memories": user_long_term_memories,
                    "life_state_context": {
                        "summary": ls_ctx_prompt,
                        "strategy": (ls_strategy or {}).get("mode", "normal"),
                        "strategy_label": (ls_strategy or {}).get("label", "正常模式"),
                        "rationale": (ls_strategy or {}).get("rationale", ""),
                    },
                    "recent_discard_redlines": recent_discard_redlines,
                    "recent_discard_feedback": recent_discard_feedback[:5],
                },
                ensure_ascii=False,
                indent=2,
            )

        # Layer 4: LLM Call + Weak-LLM Normalizer + 1-Shot Repair Pass + 0-LLM Fallback
        repair_notes: List[str] = []
        parsed: Optional[Dict[str, Any]] = None
        model_used = ""
        try:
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
            model_used = llm_res.model_used
            parsed, repair_notes = normalize_llm_reschedule_payload(llm_res.content)

            # Check if output is broken or empty when tasks are expected -> 1-Shot Repair Pass
            needs_repair = parsed is None
            if parsed is not None:
                if is_fresh_mode and not parsed.get("new_tasks") and not parsed.get("kept_tasks"):
                    needs_repair = True
                elif not is_fresh_mode and not (
                    parsed.get("kept_tasks")
                    or parsed.get("deferred_tasks")
                    or parsed.get("new_tasks")
                    or parsed.get("in_progress_updates")
                ):
                    needs_repair = True

            if needs_repair:
                err_hint = (
                    "你的上一次回复不是合法 JSON 或任务列表为空。"
                    "请只输出一个严格合法 JSON 对象，包含 rationale、in_progress_updates、new_tasks、kept_tasks、deferred_tasks，"
                    + ("并在 new_tasks 中至少规划 2–4 条今日任务。" if is_fresh_mode else "并保留或顺延 upcoming_tasks 中的全部任务。")
                )
                try:
                    repair_res = await self.llm.chat(
                        messages=[
                            {"role": "system", "content": system_prompt},
                            {"role": "user", "content": user_prompt},
                            {"role": "assistant", "content": str(llm_res.content or "")[:1200]},
                            {"role": "user", "content": err_hint},
                        ],
                        role="reschedule",
                        temperature=0.1,
                        expect_json=True,
                        provider_id=provider_id,
                        allow_fallback=self._allow_model_fallback(),
                    )
                    model_used = repair_res.model_used or model_used
                    repaired_obj, r_notes = normalize_llm_reschedule_payload(repair_res.content)
                    if repaired_obj is not None:
                        parsed = repaired_obj
                        repair_notes.extend(r_notes)
                        repair_notes.append("模型首次输出异常，已自动完成 1 次定向修复重试")
                except Exception:
                    pass
        except LLMError as exc:
            # Smooth 0-LLM deterministic fallback instead of failing with 503/timeout
            raw_err = str(exc or "").strip()
            if "尚未配置" in raw_err or "未配置" in raw_err:
                short_reason = "尚未配置可用模型"
            elif "503" in raw_err or "高负载" in raw_err or "UNAVAILABLE" in raw_err:
                short_reason = "上游模型暂时高负载"
            elif "超时" in raw_err or "timeout" in raw_err.lower():
                short_reason = "上游模型响应超时"
            else:
                short_reason = f"上游模型暂时不可用（{raw_err[:36]}{'…' if len(raw_err) > 36 else ''}）"
            fb = build_deterministic_fallback_reschedule(
                is_fresh_mode=is_fresh_mode,
                situation=situation,
                target_date=day_str,
                tomorrow_str=tomorrow_str,
                in_progress_tasks=in_progress_tasks,
                locked_tasks=locked_tasks,
                movable_tasks=movable_tasks,
                done_tasks=done_tasks,
                active_goals=active_goals,
                constraints=constraints,
                active_memories=all_sched_mems,
                seven_day_avg_focus_minutes=seven_day_avg_focus_minutes,
                fallback_reason=short_reason,
            )
            fb["detected_memories"] = detected_mems
            return fb

        if parsed is None or (is_fresh_mode and not parsed.get("new_tasks") and not parsed.get("kept_tasks")):
            fb = build_deterministic_fallback_reschedule(
                is_fresh_mode=is_fresh_mode,
                situation=situation,
                target_date=day_str,
                tomorrow_str=tomorrow_str,
                in_progress_tasks=in_progress_tasks,
                locked_tasks=locked_tasks,
                movable_tasks=movable_tasks,
                done_tasks=done_tasks,
                active_goals=active_goals,
                constraints=constraints,
                active_memories=all_sched_mems,
                seven_day_avg_focus_minutes=seven_day_avg_focus_minutes,
                fallback_reason="模型返回格式未通过校验",
            )
            fb["detected_memories"] = detected_mems
            return fb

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

        # Layer 2.5: Post-LLM Stability Guard (Gentle-Compact Mode) — snap back unprompted shuffles
        stability_notes: List[str] = []
        snapped_back_count = 0
        if not is_fresh_mode:
            llm_kept, llm_deferred, stability_notes, snapped_back_count = enforce_schedule_stability_guard(
                before_movable=movable_tasks,
                llm_kept=llm_kept,
                llm_deferred=llm_deferred,
                locked_with_urgent=locked_with_urgent,
                pinned_in_progress=pinned_in_progress,
                situation=situation,
                constraints=constraints,
                active_memories=all_sched_mems,
                full_replan=full_replan,
                max_gentle_forward_minutes=30,
            )

        validated_all, overflow_deferred, warnings = validate_and_fix_schedule(
            kept_tasks=llm_kept,
            locked_tasks=locked_with_urgent,
            window_start=win_start,
            window_end=win_end,
            lunch_start=lunch_start,
            lunch_end=lunch_end,
            evening_break_start=evening_break_start,
            evening_break_end=evening_break_end,
            target_date=day_str,
            pinned_tasks=pinned_in_progress,
            anchor_slots=anchor_slots if not is_fresh_mode else None,
            preserve_anchors=(not is_fresh_mode and not full_replan),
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

        # Layer 3 + Layer 5: Full 4-category Memory Hard Enforcement + 6-Invariant Quality Gate
        validated_existing, validated_new, llm_deferred, applied_mems, quality_checks = enforce_all_memories_and_quality_gate(
            validated_existing=validated_existing,
            validated_new=validated_new,
            deferred_tasks=llm_deferred,
            pinned_in_progress=pinned_in_progress,
            constraints=constraints,
            active_memories=all_sched_mems,
            seven_day_avg_focus_minutes=seven_day_avg_focus_minutes,
            tomorrow_str=tomorrow_str,
            anchor_slots=anchor_slots if not is_fresh_mode else None,
            preserve_anchors=(not is_fresh_mode and not full_replan),
        )
        stability_summary = compute_stability_summary(
            before_tasks=day_tasks,
            after_tasks=validated_existing,
            new_tasks=validated_new,
            deferred_tasks=llm_deferred,
            full_replan=full_replan,
            snapped_back_count=snapped_back_count,
        )
        if stability_notes:
            quality_checks = stability_notes + quality_checks
        if repair_notes:
            quality_checks = repair_notes + quality_checks
        if not is_fresh_mode:
            st_parts = []
            if stability_summary["unchanged_count"]:
                st_parts.append(f"保持原时段 {stability_summary['unchanged_count']} 项")
            if stability_summary["gentle_compact_count"]:
                st_parts.append(f"同大时段温和前移 {stability_summary['gentle_compact_count']} 项")
            if stability_summary["adjusted_count"]:
                st_parts.append(f"冲突微调 {stability_summary['adjusted_count']} 项")
            if st_parts:
                mode_lbl = "全天重排" if full_replan else "稳定微调"
                quality_checks.insert(0, f"{mode_lbl}：{' · '.join(st_parts)}")
        if parent_week_plan:
            quality_checks.append(f"已承接当周计划「{parent_week_plan['title'][:22]}」上下文对齐优先级")
        if applied_mems:
            now_hit = utc_now_iso()
            with self.db.session() as conn:
                for am in applied_mems:
                    conn.execute(
                        "UPDATE user_memories SET hit_count = hit_count + 1, last_used_at = ? WHERE id = ?",
                        (now_hit, am["id"]),
                    )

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
            "applied_memories": [{"id": m["id"], "rule_text": m["rule_text"]} for m in applied_mems],
            "detected_memories": detected_mems,
            "quality_checks": quality_checks,
            "stability_summary": stability_summary,
            "fallback_used": False,
            "model_used": model_used,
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

        # Capture v1 baseline schedule snapshot before mutating tasks so users can always review/restore history
        pre_ver_date = resolved_date
        if not pre_ver_date:
            for item in list(after_tasks) + list(new_list) + list(deferred_tasks):
                cand_d = (item.get("scheduled_date") or "").strip()
                if cand_d:
                    pre_ver_date = cand_d
                    break
        if pre_ver_date:
            try:
                from backend.services.schedule_version_service import ensure_baseline_version
                ensure_baseline_version(pre_ver_date, label="初始排期")
            except Exception:
                pass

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
                valid_statuses = ("todo", "in_progress", "interrupted", "done", "deferred_done", "deferred", "expired", "cancelled")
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

        # Record a new schedule version snapshot after reschedule commits
        final_ver_date = resolved_date or pre_ver_date
        if final_ver_date and (affected_ids or deferred_tasks or new_list or del_list):
            try:
                from backend.services.schedule_version_service import record_schedule_version
                ver_label = (resolved_sit[:18] + "…") if len(resolved_sit) > 18 else (resolved_sit or "动态重排")
                record_schedule_version(
                    final_ver_date,
                    label=ver_label,
                    trigger_source="manual_reschedule",
                    change_summary=f"调整 {len(after_tasks)} 项、新建 {len(new_list)} 项、顺延 {len(deferred_tasks)} 项",
                )
            except Exception:
                pass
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
                    WHERE target_date = ? AND deleted_at = ''
                    ORDER BY created_at DESC
                    LIMIT ?
                    """,
                    (target_date.strip(), limit),
                ).fetchall()
            else:
                rows = conn.execute(
                    """
                    SELECT * FROM reschedule_jobs
                    WHERE deleted_at = ''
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

