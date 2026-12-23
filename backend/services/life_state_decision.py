"""State-Driven Plan Strategy & Non-Destructive Decision Audit Engine.

Core responsibilities:
1. Evaluate temporary strategy (`normal` / `light` / `recovery` / `explore`) by
   synthesizing multi-dimensional state signals, multi-day trends, user wishes,
   constraints, and current schedule load — NEVER mechanically triggered by a
   single isolated metric, and conservative whenever data is missing.
2. Generate non-destructive schedule adjustment proposals (`keep / trim / split / defer / rest`)
   with explicit per-item rationales, clear separation of facts vs inferences,
   and a persisted `state_decision_audits` record (`pending`).
3. Apply user decision (`accepted` / `partial` / `rejected`):
   - NEVER modifies approved tasks silently;
   - Creates a new `schedule_versions` snapshot before/after applying confirmed changes;
   - Respects rejection quietly without pestering.
"""

from __future__ import annotations

import json
import re
from typing import Any, Dict, List, Optional, Tuple

import backend.database as _db_mod
from backend.database import new_id, utc_now_iso
from backend.services.schedule_version_service import ensure_baseline_version, record_schedule_version
from backend.services.sop_utils import format_hhmm, get_local_now, parse_hhmm

STRATEGY_META: Dict[str, Dict[str, Any]] = {
    "normal": {
        "mode": "normal",
        "label": "正常模式",
        "tagline": "状态整体平稳，按常规节奏稳步推进",
        "load_ratio": 1.0,
        "max_block_minutes": 90,
        "buffer_minutes": 10,
        "insert_rest_minutes": 0,
    },
    "light": {
        "mode": "light",
        "label": "轻量模式",
        "tagline": "精力或专注略有回落，拆小步骤、留出缓冲、保留你真正想做的事",
        "load_ratio": 0.7,
        "max_block_minutes": 45,
        "buffer_minutes": 15,
        "insert_rest_minutes": 20,
    },
    "recovery": {
        "mode": "recovery",
        "label": "恢复模式",
        "tagline": "优先保护基本生活、固定承诺与真正紧急项，主动安排休息恢复",
        "load_ratio": 0.45,
        "max_block_minutes": 30,
        "buffer_minutes": 20,
        "insert_rest_minutes": 45,
    },
    "explore": {
        "mode": "explore",
        "label": "探索模式",
        "tagline": "状态良好且有明确兴趣/创作意愿，留足自主留白，避免排满透支",
        "load_ratio": 0.75,
        "max_block_minutes": 75,
        "buffer_minutes": 15,
        "insert_rest_minutes": 0,
    },
}

_HIGH_COGNITIVE_KW = (
    "高耗脑", "深度", "架构", "算法", "论文", "代码", "编程", "开发", "写作", "精读",
    "复习", "考试", "设计", "评审", "汇报", "方案", "难", "攻克", "核心", "建模",
)
_LOW_COGNITIVE_KW = (
    "散步", "拉伸", "休息", "整理", "收尾", "打卡", "听播客", "看视频", "买菜",
    "拿快递", "家务", "回复", "报销", "慢跑", "放松", "冥想", "热身", "浏览",
)


def infer_task_cognitive_load(task: Dict[str, Any]) -> str:
    """Resolve task cognitive load (`low` | `medium` | `high`), honoring explicit manual override."""
    explicit = str(task.get("cognitive_load") or "").strip().lower()
    if explicit in ("low", "medium", "high"):
        return explicit
    title = f"{task.get('title') or ''} {task.get('description') or ''}"
    dur = int(task.get("duration_minutes") or 30)
    prio = str(task.get("priority") or "P1").upper()
    if any(k in title for k in _LOW_COGNITIVE_KW):
        return "low"
    if any(k in title for k in _HIGH_COGNITIVE_KW) or (prio == "P0" and dur >= 45) or dur >= 75:
        return "high"
    return "medium"


def _safe_json(raw: Any, default: Any) -> Any:
    if isinstance(raw, (dict, list)):
        return raw
    try:
        v = json.loads(raw or "")
        return v if v is not None else default
    except Exception:
        return default


def serialize_decision_audit(row: Any) -> Dict[str, Any]:
    d = dict(row)
    mode = str(d.get("strategy_mode") or "normal")
    meta = STRATEGY_META.get(mode, STRATEGY_META["normal"])
    return {
        "id": str(d.get("id") or ""),
        "target_date": str(d.get("target_date") or ""),
        "scene": str(d.get("scene") or "reschedule"),
        "strategy_mode": mode,
        "strategy_label": meta["label"],
        "strategy_rationale": str(d.get("strategy_rationale") or ""),
        "state_summary_text": str(d.get("state_summary_text") or ""),
        "state_log_ids": _safe_json(d.get("state_log_ids_json"), []),
        "facts_used": _safe_json(d.get("facts_used_json"), []),
        "inferences_used": _safe_json(d.get("inferences_used_json"), []),
        "actions_summary": _safe_json(d.get("actions_summary_json"), []),
        "proposal_payload": _safe_json(d.get("proposal_payload_json"), {}),
        "user_decision": str(d.get("user_decision") or "pending"),
        "user_feedback_note": str(d.get("user_feedback_note") or ""),
        "schedule_version_id": str(d.get("schedule_version_id") or ""),
        "plan_draft_id": str(d.get("plan_draft_id") or ""),
        "created_at": str(d.get("created_at") or ""),
        "updated_at": str(d.get("updated_at") or ""),
    }


def evaluate_life_state_strategy(
    *,
    target_date: Optional[str] = None,
    state_ctx: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """Compute recommended ephemeral strategy using multi-signal guardrails (NO single-metric mechanical trigger)."""
    from backend.services.life_state_service import DIMENSION_LABELS, build_state_context_for_prompt

    ctx = state_ctx or build_state_context_for_prompt(target_date=target_date, lookback_days=7)
    t_date = ctx["target_date"]
    eff = ctx.get("effective_today") or {}
    prov = ctx.get("effective_provenance") or {}
    recent = ctx.get("recent_7d") or {}
    behavior = ctx.get("behavior_facts") or {}
    wishes = ctx.get("wishes_today") or []
    constraints = ctx.get("constraints_today") or []
    latest_today = ctx.get("latest_today")
    raw_latest = str((latest_today or {}).get("raw_text") or "")

    energy = eff.get("energy")
    focus = eff.get("focus")
    stress = eff.get("stress")
    recovery = eff.get("recovery")

    facts_used: List[str] = []
    inferences_used: List[str] = []

    for dim, val in (("energy", energy), ("focus", focus), ("stress", stress), ("recovery", recovery)):
        if val is not None:
            p = prov.get(dim, "explicit")
            label = DIMENSION_LABELS[dim]
            if p == "inferred":
                inferences_used.append(f"推测{label}为 {val}/5（基于你的文字描述，可随时修改）")
            else:
                facts_used.append(f"你明确反馈{label}为 {val}/5")
    if wishes:
        facts_used.append(f"你表达了当下意愿：{'、'.join(wishes)}")
    if constraints:
        facts_used.append(f"你提到临时限制：{'、'.join(constraints)}")
    for bf in (behavior.get("facts") or [])[:2]:
        facts_used.append(bf)
    for bh in (behavior.get("hypotheses") or [])[:1]:
        inferences_used.append(bh)

    # 1. Conservative default when no today state recorded
    if not ctx.get("has_today_state"):
        rec_low = int(recent.get("low_recovery_days") or 0)
        str_high = int(recent.get("high_stress_days") or 0)
        if rec_low >= 3 and str_high >= 2:
            mode = "light"
            rationale = f"今日尚未记录状态，但近 7 天已有 {rec_low} 天恢复偏低且 {str_high} 天压力偏大，建议今日先按轻量节奏试探，或补充一句此刻感受。"
            inferences_used.append("基于近 7 天多日趋势的保守建议（今日状态未知）")
        else:
            mode = "normal"
            rationale = "今日尚未记录生活状态，保持常规稳健排期；随时说一句你的感受即可动态适配。"
        meta = dict(STRATEGY_META[mode])
        return {
            **meta,
            "confidence": "low",
            "rationale": rationale,
            "needs_reevaluation": False,
            "reevaluation_reason": "",
            "facts_used": facts_used,
            "inferences_used": inferences_used,
            "optional_followup_question": "今天精力怎么样，有没有特别想保留或想放轻的事情？",
        }

    # 2. Multi-signal evaluation (never trigger recovery from a single isolated low score alone
    #    unless user explicitly describes exhaustion/illness)
    explicit_exhaustion = bool(re.search(r"(精疲力竭|累瘫|撑不住|生病|发烧|重感冒|通宵|一夜没睡|透支|崩溃)", raw_latest))
    low_signals = 0
    if energy is not None and energy <= 2:
        low_signals += 1
    if recovery is not None and recovery <= 2:
        low_signals += 1
    if focus is not None and focus <= 2:
        low_signals += 1
    if stress is not None and stress >= 4:
        low_signals += 1

    multi_day_strain = (int(recent.get("low_recovery_days") or 0) >= 2) or (int(recent.get("high_stress_days") or 0) >= 2)

    if explicit_exhaustion or (energy is not None and energy <= 1 and (recovery is None or recovery <= 2)) or (
        low_signals >= 3
    ) or (low_signals >= 2 and multi_day_strain and (energy is not None and energy <= 2 or recovery is not None and recovery <= 2)):
        mode = "recovery"
        rationale = "当前存在明显疲惫或多维恢复不足信号，建议切换为【恢复模式】：只保固定承诺与真正紧急项，主动留出休息恢复时间。"
    elif low_signals >= 1 or multi_day_strain:
        mode = "light"
        rationale = "当前精力、专注或压力有一定承压信号，建议切换为【轻量模式】：减少高耗脑密度、拆小任务并增加缓冲，同时保留你真正想做的事。"
    elif wishes and (energy is None or energy >= 4) and (recovery is None or recovery >= 3) and (stress is None or stress <= 3):
        mode = "explore"
        rationale = f"当前状态较平稳且你明确表达了「{'、'.join(wishes[:2])}」的意愿，适合【探索模式】：留出自主探索与留白时间，不把空闲填满。"
    else:
        mode = "normal"
        rationale = "当前状态整体稳定，无明显过载或恢复不足信号，适合按【正常模式】稳步推进。"

    # Check if today's remaining schedule conflicts with recommended strategy
    rem_tasks = behavior.get("remaining_task_items") or []
    rem_mins = int(behavior.get("remaining_minutes") or 0)
    high_cog_rem = [t for t in rem_tasks if infer_task_cognitive_load(t) == "high"]

    needs_reeval = False
    reeval_reason = ""
    if mode == "recovery" and (len(rem_tasks) >= 2 or rem_mins >= 90):
        needs_reeval = True
        reeval_reason = f"今日剩余 {len(rem_tasks)} 项任务（约 {round(rem_mins / 60, 1)}h），与恢复模式负荷偏高，建议先轻量化重评。"
    elif mode == "light" and (rem_mins >= 150 or len(high_cog_rem) >= 2 or any(int(t.get("duration_minutes") or 0) > 60 for t in high_cog_rem)):
        needs_reeval = True
        reeval_reason = f"今日剩余排期含 {len(high_cog_rem)} 项高认知任务（共约 {round(rem_mins / 60, 1)}h），建议生成轻量调整草案。"
    elif mode == "explore" and wishes and rem_mins >= 240:
        needs_reeval = True
        reeval_reason = f"今日剩余排期较满（约 {round(rem_mins / 60, 1)}h），可为「{wishes[0]}」腾出专属探索时段。"

    conf = str((latest_today or {}).get("confidence") or "medium")
    meta = dict(STRATEGY_META[mode])
    return {
        **meta,
        "confidence": conf,
        "rationale": rationale,
        "needs_reevaluation": needs_reeval,
        "reevaluation_reason": reeval_reason,
        "facts_used": facts_used,
        "inferences_used": inferences_used,
        "optional_followup_question": "",
    }


def _match_wish(task_title: str, wishes: List[str]) -> Optional[str]:
    tl = (task_title or "").lower()
    for w in wishes:
        wl = (w or "").strip().lower()
        if len(wl) >= 2 and (wl in tl or any(ch_pair in tl for ch_pair in [wl[:2], wl[-2:]] if len(ch_pair) >= 2)):
            return w
    return None


def _pack_slots_within_day(
    items: List[Dict[str, Any]],
    *,
    start_min: int,
    end_min: int,
    breaks: List[Tuple[int, int]],
    buffer_minutes: int,
) -> List[Dict[str, Any]]:
    """Deterministically pack non-locked items around locked blocks and breaks with state-driven buffer."""
    locked_blocks: List[Tuple[int, int]] = list(breaks)
    for it in items:
        if it.get("is_locked") and it.get("new_start_time") and it.get("new_end_time"):
            s = parse_hhmm(it["new_start_time"])
            e = parse_hhmm(it["new_end_time"])
            if s is not None and e is not None and e > s:
                locked_blocks.append((s, e))
    locked_blocks.sort()

    def _find_slot(cursor: int, dur: int) -> Tuple[int, int]:
        cur = max(start_min, cursor)
        for _ in range(30):
            cand_end = cur + dur
            conflict = None
            for bs, be in locked_blocks:
                if cur < be and cand_end > bs:
                    conflict = (bs, be)
                    break
            if conflict is None:
                return cur, cand_end
            cur = max(cur + 5, conflict[1])
        return cur, min(end_min, cur + dur)

    cursor = start_min
    for it in items:
        if it["action"] == "defer" or it.get("is_locked"):
            continue
        dur = max(15, int(it.get("new_duration_minutes") or it.get("duration_minutes") or 30))
        s, e = _find_slot(cursor, dur)
        if e <= end_min:
            it["new_start_time"] = format_hhmm(s)
            it["new_end_time"] = format_hhmm(e)
            locked_blocks.append((s, e))
            locked_blocks.sort()
            cursor = e + buffer_minutes
        else:
            # Overflow past work_end -> gently switch to defer instead of forcing late-night overtime!
            if it["action"] != "rest" and not it.get("is_locked"):
                it["action"] = "defer"
                it["reason"] = (it.get("reason") or "") + "（当日余量不足，避免熬夜透支，建议温和顺延）"
                it["new_start_time"] = ""
                it["new_end_time"] = ""
    return items


def generate_state_schedule_proposal(
    *,
    target_date: Optional[str] = None,
    strategy_override: Optional[str] = None,
    scene: str = "reschedule",
) -> Dict[str, Any]:
    """Generate a non-destructive, explainable schedule adjustment draft & persist a pending audit record.

    NEVER mutates `tasks` until the user explicitly confirms via `apply_state_decision()`.
    """
    from backend.services.life_state_service import build_state_context_for_prompt, summarize_log_compact

    tz_name = _db_mod.db.get_setting("timezone", "Asia/Shanghai")
    local_now = get_local_now(tz_name)
    t_date = (target_date or "").strip()[:10] or local_now.strftime("%Y-%m-%d")

    ctx = build_state_context_for_prompt(target_date=t_date, lookback_days=7)
    strategy = evaluate_life_state_strategy(target_date=t_date, state_ctx=ctx)

    chosen_mode = strategy["mode"]
    if strategy_override and strategy_override in STRATEGY_META:
        chosen_mode = strategy_override
        meta = dict(STRATEGY_META[chosen_mode])
        strategy = {
            **strategy,
            **meta,
            "rationale": f"按你指定的【{meta['label']}】生成调整草案：{meta['tagline']}。",
        }

    with _db_mod.db.session() as conn:
        raw_tasks = [
            dict(r)
            for r in conn.execute(
                """
                SELECT * FROM tasks
                WHERE scheduled_date = ? AND deleted_at = '' AND status != 'cancelled'
                ORDER BY CASE WHEN start_time = '' THEN 1 ELSE 0 END, start_time ASC, created_at ASC
                """,
                (t_date,),
            ).fetchall()
        ]

    # Work window & breaks from user settings
    work_start_m = parse_hhmm(_db_mod.db.get_setting("work_start", "09:00")) or 540
    work_end_m = parse_hhmm(_db_mod.db.get_setting("work_end", "22:00")) or 1320
    breaks: List[Tuple[int, int]] = []
    for sk, ek in (("lunch_start", "lunch_end"), ("evening_break_start", "evening_break_end")):
        bs = parse_hhmm(_db_mod.db.get_setting(sk, ""))
        be = parse_hhmm(_db_mod.db.get_setting(ek, ""))
        if bs is not None and be is not None and be > bs:
            breaks.append((bs, be))

    if t_date == local_now.strftime("%Y-%m-%d"):
        now_m = local_now.hour * 60 + local_now.minute
        # Round up to next 5 min boundary, within [work_start, work_end - 30]
        rem_start_m = max(work_start_m, ((now_m + 4) // 5) * 5)
        if rem_start_m >= work_end_m - 30:
            rem_start_m = work_start_m
    else:
        rem_start_m = work_start_m

    wishes = ctx.get("wishes_today") or []
    max_block = int(strategy["max_block_minutes"])
    buf_mins = int(strategy["buffer_minutes"])
    rest_mins = int(strategy["insert_rest_minutes"])

    # Separate completed/already-deferred vs active remaining tasks
    remaining_tasks = [t for t in raw_tasks if t["status"] in ("todo", "in_progress")]
    total_rem_mins = sum(int(t.get("duration_minutes") or 30) for t in remaining_tasks)
    target_budget_mins = max(45, int(round(total_rem_mins * float(strategy["load_ratio"]))))

    proposals: List[Dict[str, Any]] = []
    used_budget = 0

    # Sort priority for budget retention: locked -> wish-matched -> P0 -> P1 -> P2
    def _retention_key(t: Dict[str, Any]) -> Tuple[int, int, int, str]:
        is_lk = 0 if t.get("is_locked") else 1
        is_w = 0 if _match_wish(t["title"], wishes) else 1
        pr = {"P0": 0, "P1": 1, "P2": 2}.get(str(t.get("priority") or "P1").upper(), 1)
        return (is_lk, pr if chosen_mode == "recovery" else min(pr, is_w), is_w, str(t.get("start_time") or "99:99"))

    ranked = sorted(remaining_tasks, key=_retention_key)

    for t in ranked:
        tid = str(t["id"])
        title = str(t["title"] or "")
        prio = str(t.get("priority") or "P1").upper()
        orig_dur = max(15, int(t.get("duration_minutes") or 30))
        cog = infer_task_cognitive_load(t)
        is_locked = bool(t.get("is_locked"))
        matched_wish = _match_wish(title, wishes)

        item: Dict[str, Any] = {
            "proposal_item_id": new_id("pi"),
            "task_id": tid,
            "title": title,
            "priority": prio,
            "cognitive_load": cog,
            "is_locked": is_locked,
            "orig_start_time": str(t.get("start_time") or ""),
            "orig_end_time": str(t.get("end_time") or ""),
            "orig_duration_minutes": orig_dur,
            "new_start_time": str(t.get("start_time") or ""),
            "new_end_time": str(t.get("end_time") or ""),
            "new_duration_minutes": orig_dur,
            "action": "keep",
            "reason": "",
            "selected": True,
        }

        if is_locked:
            item["action"] = "keep"
            item["reason"] = "已锁定固定承诺，严格保留原时段"
            used_budget += orig_dur
            proposals.append(item)
            continue

        if chosen_mode == "recovery":
            if prio == "P0":
                if orig_dur > max_block:
                    item["action"] = "trim"
                    item["new_duration_minutes"] = max(25, min(45, max_block + 15))
                    item["reason"] = f"恢复模式保护高优 P0 核心项，但将单次时长从 {orig_dur}m 轻缩至 {item['new_duration_minutes']}m，避免透支"
                else:
                    item["action"] = "keep"
                    item["reason"] = "恢复模式下保留核心高优 P0 事项"
                used_budget += item["new_duration_minutes"]
            elif matched_wish and cog != "high":
                item["action"] = "keep"
                item["new_duration_minutes"] = min(orig_dur, 40)
                item["reason"] = f"与你明确表达的「{matched_wish}」意愿一致且负荷可控，保留滋养时间"
                used_budget += item["new_duration_minutes"]
            else:
                item["action"] = "defer"
                item["new_start_time"] = ""
                item["new_end_time"] = ""
                item["reason"] = "恢复模式下非紧急事项建议温和顺延，把精力留给休息与核心承诺"
        elif chosen_mode == "light":
            if matched_wish:
                item["action"] = "keep"
                item["new_duration_minutes"] = min(orig_dur, max(30, max_block))
                item["reason"] = f"保留你明确想做的「{matched_wish}」活动，时长控制在 {item['new_duration_minutes']}m 以维持轻松手感"
                used_budget += item["new_duration_minutes"]
            elif cog == "high" and orig_dur > max_block:
                item["action"] = "split"
                item["new_duration_minutes"] = max_block
                item["reason"] = f"当前专注/精力承压，将该高认知任务拆出 {max_block}m 最小起步段，降低启动阻力"
                used_budget += max_block
            elif prio == "P2" and used_budget + orig_dur > target_budget_mins:
                item["action"] = "defer"
                item["new_start_time"] = ""
                item["new_end_time"] = ""
                item["reason"] = "轻量模式下为高优任务与缓冲腾出空间，建议非紧急 P2 事项温和顺延"
            elif used_budget + orig_dur > target_budget_mins and prio != "P0":
                item["action"] = "trim"
                item["new_duration_minutes"] = max(25, min(orig_dur - 15, max_block))
                item["reason"] = f"为控制今日总负荷，将时长由 {orig_dur}m 轻调至 {item['new_duration_minutes']}m 并增加任务间缓冲"
                used_budget += item["new_duration_minutes"]
            else:
                item["action"] = "keep"
                item["reason"] = "负荷在轻量预算内，保留推进并前后增加 15m 缓冲"
                used_budget += orig_dur
        elif chosen_mode == "explore":
            if matched_wish:
                item["action"] = "keep"
                item["reason"] = f"探索模式优先保护你的「{matched_wish}」自主探索时间"
                used_budget += orig_dur
            elif prio == "P2" and used_budget + orig_dur > target_budget_mins:
                item["action"] = "defer"
                item["new_start_time"] = ""
                item["new_end_time"] = ""
                item["reason"] = "为自主探索与留白腾出弹性空间，非紧急 P2 事项可顺延"
            else:
                item["action"] = "keep"
                item["reason"] = "保持适度留白节奏，正常保留推进"
                used_budget += orig_dur
        else:
            item["action"] = "keep"
            item["reason"] = "状态整体平稳，维持原计划推进"
            used_budget += orig_dur

        proposals.append(item)

    # Insert explicit Rest & Recovery block in recovery/light mode (Rest is a first-class schedule item!)
    if rest_mins > 0 and remaining_tasks:
        proposals.append(
            {
                "proposal_item_id": new_id("pi"),
                "task_id": "",
                "title": "主动休息与恢复" if chosen_mode == "recovery" else "中途缓冲与放松",
                "priority": "P1",
                "cognitive_load": "low",
                "is_locked": False,
                "orig_start_time": "",
                "orig_end_time": "",
                "orig_duration_minutes": rest_mins,
                "new_start_time": "",
                "new_end_time": "",
                "new_duration_minutes": rest_mins,
                "action": "rest",
                "reason": "休息是正常日程安排而非奖励，帮助身体与注意力恢复",
                "selected": True,
            }
        )

    # Also suggest adding a light wish block if user expressed a wish not yet in today's tasks
    if wishes and chosen_mode in ("light", "explore"):
        first_wish = wishes[0]
        if not any(_match_wish(t["title"], [first_wish]) for t in remaining_tasks):
            proposals.append(
                {
                    "proposal_item_id": new_id("pi"),
                    "task_id": "",
                    "title": first_wish,
                    "priority": "P1",
                    "cognitive_load": "low",
                    "is_locked": False,
                    "orig_start_time": "",
                    "orig_end_time": "",
                    "orig_duration_minutes": 40,
                    "new_start_time": "",
                    "new_end_time": "",
                    "new_duration_minutes": 40,
                    "action": "rest" if chosen_mode == "recovery" else "keep",
                    "is_wish_addition": True,
                    "reason": f"响应你明确表达的当下意愿「{first_wish}」，安排一段无压力自主时间",
                    "selected": True,
                }
            )

    _pack_slots_within_day(
        proposals,
        start_min=rem_start_m,
        end_min=work_end_m,
        breaks=breaks,
        buffer_minutes=buf_mins,
    )

    state_summary_text = (
        summarize_log_compact(ctx["latest_today"])
        if ctx.get("latest_today")
        else "当日暂无主动状态记录（保守常规策略）"
    )
    log_ids = [lg["id"] for lg in (ctx.get("today_logs") or [])]
    actions_summary = [
        {
            "proposal_item_id": p["proposal_item_id"],
            "task_id": p["task_id"],
            "title": p["title"],
            "action": p["action"],
            "orig_slot": f"{p['orig_start_time']}–{p['orig_end_time']}" if p["orig_start_time"] else "",
            "new_slot": f"{p['new_start_time']}–{p['new_end_time']}" if p["new_start_time"] else "",
            "orig_duration_minutes": p["orig_duration_minutes"],
            "new_duration_minutes": p["new_duration_minutes"],
            "reason": p["reason"],
        }
        for p in proposals
    ]

    audit_id = new_id("sda")
    now_iso = utc_now_iso()
    valid_scene = scene if scene in ("daily_plan", "reschedule", "companion_chat") else "reschedule"
    payload_snapshot = {
        "target_date": t_date,
        "buffer_minutes": buf_mins,
        "proposals": proposals,
    }
    with _db_mod.db.session() as conn:
        conn.execute(
            """
            INSERT INTO state_decision_audits (
                id, target_date, scene, strategy_mode, strategy_rationale,
                state_summary_text, state_log_ids_json, facts_used_json,
                inferences_used_json, actions_summary_json, proposal_payload_json,
                user_decision, user_feedback_note, schedule_version_id, plan_draft_id,
                created_at, updated_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', '', '', '', ?, ?)
            """,
            (
                audit_id,
                t_date,
                valid_scene,
                chosen_mode,
                strategy["rationale"],
                state_summary_text,
                json.dumps(log_ids, ensure_ascii=False),
                json.dumps(strategy.get("facts_used") or [], ensure_ascii=False),
                json.dumps(strategy.get("inferences_used") or [], ensure_ascii=False),
                json.dumps(actions_summary, ensure_ascii=False),
                json.dumps(payload_snapshot, ensure_ascii=False),
                now_iso,
                now_iso,
            ),
        )
        row = conn.execute("SELECT * FROM state_decision_audits WHERE id = ?", (audit_id,)).fetchone()

    return {
        "audit": serialize_decision_audit(row),
        "strategy": strategy,
        "proposals": proposals,
        "has_changes": any(
            p["action"] in ("trim", "split", "defer", "rest") or p.get("is_wish_addition") for p in proposals
        ),
    }


def apply_state_decision(
    audit_id: str,
    *,
    decision: str,
    selected_item_ids: Optional[List[str]] = None,
    feedback_note: str = "",
) -> Dict[str, Any]:
    """Commit user's explicit decision (`accepted` / `partial` / `rejected`).

    - `rejected`: Leaves tasks untouched, records decision silently.
    - `accepted` / `partial`: Snapshots current schedule version first if needed,
      applies ONLY confirmed items, then creates a new `schedule_versions` record.
    """
    dec = (decision or "").strip().lower()
    if dec not in ("accepted", "partial", "rejected"):
        raise ValueError("decision 必须是 accepted、partial 或 rejected。")

    now_iso = utc_now_iso()
    with _db_mod.db.session() as conn:
        row = conn.execute("SELECT * FROM state_decision_audits WHERE id = ?", (audit_id,)).fetchone()
        if not row:
            raise LookupError("决策记录不存在。")
        audit = serialize_decision_audit(row)

    target_date = audit["target_date"]
    proposals = list((audit.get("proposal_payload") or {}).get("proposals") or [])

    if dec == "rejected":
        with _db_mod.db.session() as conn:
            conn.execute(
                """
                UPDATE state_decision_audits
                SET user_decision = 'rejected', user_feedback_note = ?, updated_at = ?
                WHERE id = ?
                """,
                ((feedback_note or "").strip()[:300], now_iso, audit_id),
            )
            upd = conn.execute("SELECT * FROM state_decision_audits WHERE id = ?", (audit_id,)).fetchone()
        return {"audit": serialize_decision_audit(upd), "applied_count": 0, "schedule_version": None}

    # Filter items to apply
    sel_set = set(selected_item_ids) if selected_item_ids is not None else None
    to_apply = [
        p for p in proposals if (sel_set is None or p.get("proposal_item_id") in sel_set)
    ]
    if sel_set is not None and len(to_apply) < len(proposals) and len(to_apply) > 0:
        dec = "partial"
    elif sel_set is not None and len(to_apply) == 0:
        return apply_state_decision(audit_id, decision="rejected", feedback_note=feedback_note)

    # Preserve pre-change snapshot so user can always roll back cleanly
    ensure_baseline_version(target_date, label="状态调整前基线")

    applied_count = 0
    with _db_mod.db.session() as conn:
        for p in to_apply:
            act = str(p.get("action") or "keep")
            tid = str(p.get("task_id") or "")
            if tid and act == "defer":
                conn.execute(
                    """
                    UPDATE tasks
                    SET status = 'deferred', defer_reason = ?, updated_at = ?
                    WHERE id = ? AND deleted_at = ''
                    """,
                    (str(p.get("reason") or "基于生活状态温和顺延")[:240], now_iso, tid),
                )
                applied_count += 1
            elif tid and act in ("trim", "split", "keep"):
                new_st = str(p.get("new_start_time") or p.get("orig_start_time") or "")
                new_et = str(p.get("new_end_time") or p.get("orig_end_time") or "")
                new_dur = max(15, int(p.get("new_duration_minutes") or p.get("orig_duration_minutes") or 30))
                conn.execute(
                    """
                    UPDATE tasks
                    SET start_time = ?, end_time = ?, duration_minutes = ?, updated_at = ?
                    WHERE id = ? AND deleted_at = ''
                    """,
                    (new_st, new_et, new_dur, now_iso, tid),
                )
                applied_count += 1
            elif not tid and (act == "rest" or p.get("is_wish_addition")):
                new_tid = new_id("tsk")
                conn.execute(
                    """
                    INSERT INTO tasks (
                        id, title, description, priority, plan_level, scheduled_date,
                        start_time, end_time, duration_minutes, remind_before_minutes,
                        remind_at, reminder_sent_at, status, is_locked, defer_reason,
                        progress_note, completed_at, deleted_at,
                        recurrence_rule, recurrence_series_id, recurrence_end_date,
                        schedule_mode, time_slot_label, sub_items_json, cognitive_load,
                        goal_id, notion_page_id, created_at, updated_at
                    )
                    VALUES (?, ?, ?, ?, 'day', ?, ?, ?, ?, NULL, '', '', 'todo', 0, '', '', '', '', '', '', '', 'exact', '', '[]', 'low', NULL, '', ?, ?)
                    """,
                    (
                        new_tid,
                        str(p.get("title") or "主动休息与恢复"),
                        str(p.get("reason") or ""),
                        str(p.get("priority") or "P1"),
                        target_date,
                        str(p.get("new_start_time") or ""),
                        str(p.get("new_end_time") or ""),
                        max(15, int(p.get("new_duration_minutes") or 30)),
                        now_iso,
                        now_iso,
                    ),
                )
                applied_count += 1

    new_ver = record_schedule_version(
        target_date,
        label=f"生活状态 · {audit['strategy_label']}",
        trigger_source="life_state_confirmed",
        change_summary=f"用户确认应用【{audit['strategy_label']}】草案（更新 {applied_count} 项）：{audit['state_summary_text']}",
    )
    ver_id = str((new_ver or {}).get("id") or "")

    with _db_mod.db.session() as conn:
        conn.execute(
            """
            UPDATE state_decision_audits
            SET user_decision = ?, user_feedback_note = ?, schedule_version_id = ?, updated_at = ?
            WHERE id = ?
            """,
            (dec, (feedback_note or "").strip()[:300], ver_id, now_iso, audit_id),
        )
        upd = conn.execute("SELECT * FROM state_decision_audits WHERE id = ?", (audit_id,)).fetchone()

    return {
        "audit": serialize_decision_audit(upd),
        "applied_count": applied_count,
        "schedule_version": new_ver,
    }


def list_state_decision_audits(
    *,
    target_date: Optional[str] = None,
    limit: int = 20,
) -> List[Dict[str, Any]]:
    clauses = ["1=1"]
    params: List[Any] = []
    if target_date:
        clauses.append("target_date = ?")
        params.append(target_date.strip()[:10])
    where_sql = " AND ".join(clauses)
    lim = max(1, min(100, int(limit or 20)))
    with _db_mod.db.session() as conn:
        rows = conn.execute(
            f"""
            SELECT * FROM state_decision_audits
            WHERE {where_sql}
            ORDER BY created_at DESC
            LIMIT ?
            """,
            tuple(params + [lim]),
        ).fetchall()
    return [serialize_decision_audit(r) for r in rows]


def record_plan_draft_state_audit(
    *,
    target_date: str,
    plan_draft_id: str,
    strategy: Dict[str, Any],
    state_ctx: Dict[str, Any],
    actions_summary: Optional[List[Dict[str, Any]]] = None,
) -> Dict[str, Any]:
    """Persist an auditable decision record whenever a daily plan draft consumes Life State."""
    from backend.services.life_state_service import summarize_log_compact

    audit_id = new_id("sda")
    now_iso = utc_now_iso()
    summary_text = (
        summarize_log_compact(state_ctx["latest_today"])
        if state_ctx.get("latest_today")
        else "当日暂无主动状态记录（保守常规策略）"
    )
    log_ids = [lg["id"] for lg in (state_ctx.get("today_logs") or [])]
    with _db_mod.db.session() as conn:
        conn.execute(
            """
            INSERT INTO state_decision_audits (
                id, target_date, scene, strategy_mode, strategy_rationale,
                state_summary_text, state_log_ids_json, facts_used_json,
                inferences_used_json, actions_summary_json, proposal_payload_json,
                user_decision, user_feedback_note, schedule_version_id, plan_draft_id,
                created_at, updated_at
            )
            VALUES (?, ?, 'daily_plan', ?, ?, ?, ?, ?, ?, ?, '{}', 'pending', '', '', ?, ?, ?)
            """,
            (
                audit_id,
                target_date,
                str(strategy.get("mode") or "normal"),
                str(strategy.get("rationale") or ""),
                summary_text,
                json.dumps(log_ids, ensure_ascii=False),
                json.dumps(strategy.get("facts_used") or [], ensure_ascii=False),
                json.dumps(strategy.get("inferences_used") or [], ensure_ascii=False),
                json.dumps(actions_summary or [], ensure_ascii=False),
                plan_draft_id,
                now_iso,
                now_iso,
            ),
        )
        row = conn.execute("SELECT * FROM state_decision_audits WHERE id = ?", (audit_id,)).fetchone()
    return serialize_decision_audit(row)
