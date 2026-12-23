from __future__ import annotations

import json
import re
from datetime import datetime, timedelta
from typing import Any, Dict, List, Optional, Tuple

from backend.services.llm_router import extract_json_payload
from backend.services.sop_utils import (
    PRIORITY_RANK,
    find_nearest_free_slot,
    format_hhmm,
    parse_hhmm,
    task_titles_highly_similar,
    time_band_index,
    validate_and_fix_schedule,
)

_CN_NUM = {
    "零": 0, "〇": 0, "一": 1, "二": 2, "两": 2, "三": 3, "四": 4,
    "五": 5, "六": 6, "七": 7, "八": 8, "九": 9, "十": 10,
    "十一": 11, "十二": 12,
}

_WEEKDAY_MAP = {
    "一": 0, "二": 1, "三": 2, "四": 3, "五": 4, "六": 5, "日": 6, "天": 6,
}

_HIGH_COGNITIVE_HINTS = (
    "高耗脑", "高脑力", "深度", "难", "重要", "核心", "P0", "学习", "写作", "编程", "代码", "架构", "设计", "画画", "创作", "复习",
)

_LIGHT_MODE_CUES = (
    "轻装", "轻一点", "轻松一点", "状态不好", "没状态", "有点累", "很累", "精力不足", "低能量", "别排太满", "少排点", "少排一点",
)

_FULL_REPLAN_CUES = (
    "重新排一下今天",
    "重新规划今天",
    "整体重排",
    "全天重排",
    "全天重新",
    "全部重排",
    "推倒重排",
    "推倒重来",
    "彻底重排",
    "打乱重排",
    "重新安排今天",
    "今天全部重新",
    "重新排布全天",
    "replan the whole day",
    "reschedule everything",
    "full replan",
)

_DEFER_INTENT_CUES = (
    "顺延", "推到明天", "改天", "取消", "砍掉", "删掉", "不做", "先不做", "放掉", "跳过",
    "起晚", "睡过头", "来不及", "时间不够", "压缩", "忙不过来", "推迟",
)

_TIME_BAND_CN = {0: "上午", 1: "下午", 2: "晚上"}


def detect_full_replan_intent(situation: str) -> bool:
    """Detect whether the user explicitly asked to re-plan the whole day from scratch.
    Default is False (gentle-compact minimal-perturbation anchor preservation).
    """
    low = str(situation or "").strip().lower()
    if not low:
        return False
    return any(cue in low for cue in _FULL_REPLAN_CUES)


def build_anchor_slot_map(tasks: List[Dict[str, Any]]) -> Dict[str, Tuple[int, int]]:
    """Map task id -> (orig_start_min, orig_end_min) for all tasks with valid existing time blocks."""
    out: Dict[str, Tuple[int, int]] = {}
    for t in tasks or []:
        tid = str(t.get("id") or "").strip()
        if not tid:
            continue
        s = parse_hhmm(t.get("start_time") or "")
        e = parse_hhmm(t.get("end_time") or "")
        if s is not None and e is not None and e > s:
            out[tid] = (s, e)
    return out


def _cn_or_int(raw: str) -> Optional[int]:
    s = str(raw or "").strip()
    if not s:
        return None
    if s.isdigit():
        return int(s)
    return _CN_NUM.get(s)


def _normalize_single_time_token(period: str, raw_h: str, colon_min: str, dot_min: str) -> Optional[str]:
    hour = _cn_or_int(raw_h)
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


def normalize_spoken_hhmm(raw: Any) -> str:
    """Normalize HH:MM or spoken Chinese time like '9点半', '下午3点', '9:5' -> 'HH:MM'."""
    s = str(raw or "").strip()
    if not s:
        return ""
    m_std = re.match(r"^(\d{1,2})\s*[:：]\s*(\d{1,2})$", s)
    if m_std:
        h, m = int(m_std.group(1)), int(m_std.group(2))
        if 0 <= h <= 23 and 0 <= m <= 59:
            return f"{h:02d}:{m:02d}"
    m_cn = re.search(
        r"(凌晨|早上|早晨|清晨|上午|中午|下午|傍晚|晚上)?\s*"
        r"(1?\d|2[0-3]|十一|十二|[一二两三四五六七八九十])\s*"
        r"(?:[:：]\s*([0-5]?\d)|[点时]\s*(半|一刻|三刻|[0-5]?\d\s*分?)?)",
        s,
    )
    if m_cn:
        res = _normalize_single_time_token(
            m_cn.group(1) or "",
            m_cn.group(2) or "",
            m_cn.group(3) or "",
            m_cn.group(4) or "",
        )
        if res:
            return res
    return ""


def normalize_priority(raw: Any, default: str = "P1") -> str:
    s = str(raw or "").strip().lower()
    if not s:
        return default
    if s in ("p0", "0", "1", "high", "urgent", "critical", "高", "紧急", "最高", "核心", "重要"):
        return "P0"
    if s in ("p1", "2", "medium", "normal", "mid", "中", "普通", "常规"):
        return "P1"
    if s in ("p2", "3", "low", "minor", "低", "次要", "可选"):
        return "P2"
    if "p0" in s or "紧急" in s or "高" in s:
        return "P0"
    if "p2" in s or "低" in s:
        return "P2"
    if "p1" in s or "中" in s:
        return "P1"
    return default


def normalize_duration_minutes(raw: Any, default: int = 30) -> int:
    if isinstance(raw, (int, float)):
        return max(10, min(480, int(round(raw))))
    s = str(raw or "").strip().lower()
    if not s:
        return default
    m_h = re.search(r"(\d+(?:\.\d+)?)\s*(?:小时|h|hr|hrs|hour)", s)
    if m_h:
        return max(10, min(480, int(round(float(m_h.group(1)) * 60))))
    m_m = re.search(r"(\d+(?:\.\d+)?)", s)
    if m_m:
        return max(10, min(480, int(round(float(m_m.group(1))))))
    return default


def extract_fixed_events_from_text(text: str, target_date: str) -> List[Dict[str, Any]]:
    """Pre-LLM deterministic extractor for explicit fixed time ranges in user situation text.
    Examples: '下午 15:00-16:30 有外部评审会', '14:00~15:30 开会', '下午3点到4点半外出办事'.
    """
    raw = str(text or "").strip()
    if not raw:
        return []

    events: List[Dict[str, Any]] = []
    seen_ranges = set()

    # Split clauses so titles stay local to each event
    clauses = [c.strip() for c in re.split(r"[。！？!\n；;，,]+", raw) if c.strip()]
    range_pat = re.compile(
        r"(凌晨|早上|早晨|清晨|上午|中午|下午|傍晚|晚上)?\s*"
        r"(1?\d|2[0-3]|十一|十二|[一二两三四五六七八九十])\s*"
        r"(?:[:：]\s*([0-5]\d)|[点时]\s*(半|一刻|三刻|[0-5]?\d\s*分?)?)\s*"
        r"(?:-|~|～|—|–|到|至)\s*"
        r"(凌晨|早上|早晨|清晨|上午|中午|下午|傍晚|晚上)?\s*"
        r"(1?\d|2[0-3]|十一|十二|[一二两三四五六七八九十])\s*"
        r"(?:[:：]\s*([0-5]\d)|[点时]\s*(半|一刻|三刻|[0-5]?\d\s*分?)?)"
    )

    # Ignore negative avoidance phrases like "21:00-23:00不排" or "18:00-19:00休息"
    neg_cues = ("不排", "不要排", "别排", "禁排", "避开", "不要安排")

    for clause in clauses:
        if any(nc in clause for nc in neg_cues):
            continue
        for m in range_pat.finditer(clause):
            p1, h1, cm1, dm1 = m.group(1) or "", m.group(2) or "", m.group(3) or "", m.group(4) or ""
            p2, h2, cm2, dm2 = m.group(5) or p1, m.group(6) or "", m.group(7) or "", m.group(8) or ""
            s_hm = _normalize_single_time_token(p1, h1, cm1, dm1)
            e_hm = _normalize_single_time_token(p2, h2, cm2, dm2)
            if not s_hm or not e_hm:
                continue
            s_m = parse_hhmm(s_hm)
            e_m = parse_hhmm(e_hm)
            if s_m is None or e_m is None:
                continue
            # Handle "11点到下午1点" or "12:00-2:00"
            if e_m <= s_m and e_m + 12 * 60 > s_m and (e_m + 12 * 60) <= 23 * 60 + 59:
                e_m += 12 * 60
                e_hm = format_hhmm(e_m)
            if e_m <= s_m or (e_m - s_m) > 8 * 60:
                continue
            rkey = (s_hm, e_hm)
            if rkey in seen_ranges:
                continue
            seen_ranges.add(rkey)

            # Derive event title from text after or before the range
            after_txt = clause[m.end():].strip()
            before_txt = clause[:m.start()].strip()
            title_cand = after_txt or before_txt
            title_cand = re.sub(
                r"^(有一个|有个|有一场|一场|一个|有|需要|要去|安排了|预约了|参加|固定|要|是|在|的|进行)+",
                "",
                title_cand,
            ).strip()
            title_cand = re.sub(r"(不能动|不可移动|固定|已锁定|必须参加|请锁定)$", "", title_cand).strip()
            if not title_cand or len(title_cand) < 2:
                title_cand = "固定安排"
            title_cand = title_cand[:36]

            events.append(
                {
                    "temp_id": f"fixed_{len(events) + 1}",
                    "is_new": True,
                    "kind": "fixed_constraint",
                    "title": title_cand,
                    "description": f"由输入约束自动识别的固定时间块（{s_hm}–{e_hm}）",
                    "priority": "P0",
                    "scheduled_date": target_date,
                    "start_time": s_hm,
                    "end_time": e_hm,
                    "duration_minutes": e_m - s_m,
                    "status": "todo",
                    "is_locked": True,
                    "note": "输入文本显式固定时段（已自动锁定）",
                }
            )
    return events


def extract_focus_budget_from_text(text: str) -> Tuple[Optional[int], bool]:
    """Extract explicit total daily focus budget (in minutes) and light-mode flag from natural text."""
    raw = str(text or "").strip()
    if not raw:
        return None, False

    light_mode = any(cue in raw for cue in _LIGHT_MODE_CUES)
    max_mins: Optional[int] = None

    m_budget = re.search(
        r"(?:今天|今日|总共|一共|最多|只|仅|不超过|控制在)(?:只|仅|最多|能|想|打算|准备)?(?:排|安排|专注|工作|学习)?\s*"
        r"(\d{1,2}(?:\.\d+)?)\s*(小时|h|hr|分钟|min)",
        raw,
        re.IGNORECASE,
    )
    if m_budget:
        val = float(m_budget.group(1))
        unit = m_budget.group(2).lower()
        mins = int(round(val * 60)) if unit in ("小时", "h", "hr") else int(round(val))
        if 30 <= mins <= 720:
            max_mins = mins

    return max_mins, light_mode


def compile_schedule_constraints(
    *,
    situation: str,
    target_date: str,
    win_start: str,
    win_end: str,
    lunch_start: str,
    lunch_end: str,
    evening_break_start: str,
    evening_break_end: str,
    existing_locked: List[Dict[str, Any]],
    life_state_strategy: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """Layer 1: Pre-LLM Input Constraint Compiler.
    Extracts deterministic locked events, focus budgets, and Life State strategy guardrails before LLM ever runs.
    """
    raw_fixed = extract_fixed_events_from_text(situation, target_date)
    pre_locked: List[Dict[str, Any]] = []
    for fe in raw_fixed:
        dup = False
        for ex in existing_locked:
            if ex.get("start_time") == fe["start_time"] and ex.get("end_time") == fe["end_time"]:
                dup = True
                break
            if task_titles_highly_similar(ex.get("title", ""), fe["title"]):
                dup = True
                break
        if not dup:
            pre_locked.append(fe)

    max_focus_minutes, light_mode = extract_focus_budget_from_text(situation)
    notes: List[str] = []
    ls_mode = str((life_state_strategy or {}).get("mode") or "normal")
    ls_buffer = int((life_state_strategy or {}).get("buffer_minutes") or 10)
    ls_max_block = int((life_state_strategy or {}).get("max_block_minutes") or 90)
    if ls_mode in ("light", "recovery"):
        light_mode = True
        if max_focus_minutes is None:
            max_focus_minutes = 150 if ls_mode == "recovery" else 240
        notes.append(
            f"生活状态策略【{(life_state_strategy or {}).get('label') or ls_mode}】生效：单块上限 {ls_max_block}m，缓冲 ≥ {ls_buffer}m"
        )
    elif ls_mode == "explore":
        notes.append("生活状态策略【探索模式】生效：优先保护兴趣/探索块并保留留白，不排满全天")

    if pre_locked:
        labels = "、".join(f"{e['title']}({e['start_time']}-{e['end_time']})" for e in pre_locked)
        notes.append(f"已从描述预锁定固定时段：{labels}")
    if max_focus_minutes is not None:
        notes.append(f"已识别今日专注时长预算上限：{max_focus_minutes} 分钟")
    elif light_mode:
        notes.append("已识别轻装/低能量诉求，自动控制排程密度")

    return {
        "target_date": target_date,
        "window_start": win_start,
        "window_end": win_end,
        "lunch_break": {"start": lunch_start, "end": lunch_end},
        "evening_break": {"start": evening_break_start, "end": evening_break_end},
        "pre_locked_events": pre_locked,
        "max_focus_minutes": max_focus_minutes,
        "light_mode": light_mode,
        "life_state_mode": ls_mode,
        "life_state_buffer_minutes": ls_buffer,
        "life_state_max_block_minutes": ls_max_block,
        "constraint_notes": notes,
    }


def compress_discard_feedback_for_prompt(rows: List[Dict[str, Any]], max_items: int = 5) -> List[str]:
    """Layer 2: Compress & deduplicate discard reasons into short <=42 char redlines for weak LLMs."""
    seen = set()
    lines: List[str] = []
    for r in rows or []:
        reason = str(r.get("discard_reason") or r.get("reason") or "").strip()
        if not reason:
            continue
        norm = re.sub(r"[\s，。！？、；：:,.!?]+", "", reason.lower())[:28]
        if not norm or norm in seen:
            continue
        seen.add(norm)
        compact = reason.replace("\n", " ").strip()
        if len(compact) > 42:
            compact = compact[:41] + "…"
        lines.append(compact)
        if len(lines) >= max_items:
            break
    return lines


def _try_repair_truncated_json(text: str) -> Optional[Dict[str, Any]]:
    """Attempt best-effort repair of common weak-LLM JSON truncation or trailing commas."""
    s = str(text or "").strip()
    if not s:
        return None
    # Strip markdown code fence if present
    s = re.sub(r"^```(?:json)?\s*", "", s, flags=re.IGNORECASE)
    s = re.sub(r"\s*```$", "", s)
    start = s.find("{")
    if start < 0:
        return None
    s = s[start:]
    # Remove trailing commas before ] or }
    s = re.sub(r",\s*([}\]])", r"\1", s)
    try:
        obj = json.loads(s)
        return obj if isinstance(obj, dict) else None
    except Exception:
        pass

    # Balance unclosed brackets/braces conservatively
    stack: List[str] = []
    in_str = False
    esc = False
    for ch in s:
        if in_str:
            if esc:
                esc = False
            elif ch == "\\":
                esc = True
            elif ch == '"':
                in_str = False
        else:
            if ch == '"':
                in_str = True
            elif ch in "{[":
                stack.append("}" if ch == "{" else "]")
            elif ch in "}]" and stack and stack[-1] == ch:
                stack.pop()

    candidate = s.rstrip(", \n\r\t")
    if in_str:
        candidate += '"'
    candidate += "".join(reversed(stack))
    candidate = re.sub(r",\s*([}\]])", r"\1", candidate)
    try:
        obj = json.loads(candidate)
        return obj if isinstance(obj, dict) else None
    except Exception:
        return None


def normalize_llm_reschedule_payload(raw_input: Any) -> Tuple[Optional[Dict[str, Any]], List[str]]:
    """Layer 4: Tolerant Weak-LLM Schema Normalizer.
    Returns (normalized_dict_or_None, repair_notes).
    """
    notes: List[str] = []
    obj: Optional[Dict[str, Any]] = None
    if isinstance(raw_input, dict):
        obj = raw_input
    else:
        raw_str = str(raw_input or "")
        try:
            obj = extract_json_payload(raw_str)
        except Exception:
            obj = _try_repair_truncated_json(raw_str)
            if obj is not None:
                notes.append("已自动修复模型返回的不完整 JSON 结构")

    if not isinstance(obj, dict):
        return None, notes

    def _pick_list(keys: Tuple[str, ...]) -> List[Dict[str, Any]]:
        for k in keys:
            val = obj.get(k)
            if isinstance(val, list):
                return [item for item in val if isinstance(item, dict)]
        return []

    kept_raw = _pick_list(("kept_tasks", "after_tasks", "schedule", "rescheduled_tasks", "updated_tasks", "tasks"))
    new_raw = _pick_list(("new_tasks", "added_tasks", "created_tasks", "urgent_tasks"))
    deferred_raw = _pick_list(("deferred_tasks", "postponed_tasks", "delayed_tasks", "moved_tasks"))
    ipu_raw = _pick_list(("in_progress_updates", "in_progress", "current_task_updates"))

    def _norm_task_dict(item: Dict[str, Any], default_prio: str = "P1") -> Dict[str, Any]:
        out = dict(item)
        if "priority" in out or "prio" in out:
            out["priority"] = normalize_priority(out.get("priority") or out.get("prio"), default=default_prio)
        for tk in ("start_time", "end_time"):
            raw_t = out.get(tk)
            if raw_t:
                norm_t = normalize_spoken_hhmm(raw_t)
                if norm_t:
                    out[tk] = norm_t
        if "duration_minutes" in out or "duration" in out:
            out["duration_minutes"] = normalize_duration_minutes(
                out.get("duration_minutes") if out.get("duration_minutes") is not None else out.get("duration"),
                default=30,
            )
        return out

    rationale = ""
    for rk in ("rationale", "reason", "summary", "explanation"):
        if obj.get(rk):
            rationale = str(obj[rk]).strip()
            break

    normalized = {
        "rationale": rationale,
        "in_progress_updates": [_norm_task_dict(x, "P0") for x in ipu_raw],
        "new_tasks": [_norm_task_dict(x, "P1") for x in new_raw],
        "kept_tasks": [_norm_task_dict(x, "P1") for x in kept_raw],
        "deferred_tasks": [dict(x) for x in deferred_raw],
    }
    return normalized, notes


def _parse_habit_forbidden_interval(mem: Dict[str, Any], target_date: str) -> Optional[Tuple[int, int, List[str]]]:
    """Parse structured or Chinese habit_constraint rules into (start_min, end_min, keywords_or_empty_for_all)
    if active on `target_date`.
    """
    rule_text = str(mem.get("rule_text") or "")
    sr = mem.get("structured_rule") if isinstance(mem.get("structured_rule"), dict) else {}

    # Check weekday applicability
    try:
        wd = datetime.strptime(target_date, "%Y-%m-%d").weekday()
    except Exception:
        wd = -1

    if wd >= 0:
        m_wd = re.search(r"周([一二三四五六日天])", rule_text)
        if m_wd:
            target_wd = _WEEKDAY_MAP.get(m_wd.group(1), -1)
            if target_wd >= 0 and target_wd != wd:
                return None
        elif "周末" in rule_text and wd < 5:
            return None
        elif "工作日" in rule_text and wd >= 5:
            return None

    # Only act on prohibition / fixed-occupation rules
    if not (sr.get("blocked_start") or any(k in rule_text for k in ("不排", "不要排", "别排", "禁排", "固定有"))):
        return None

    bs = parse_hhmm(str(sr.get("blocked_start") or ""))
    be = parse_hhmm(str(sr.get("blocked_end") or ""))
    if bs is None or be is None:
        # Infer from time range in text e.g. 19:00-21:00
        m_rng = re.search(r"(\d{1,2}:\d{2})\s*[-~～到至]\s*(\d{1,2}:\d{2})", rule_text)
        if m_rng:
            bs = parse_hhmm(m_rng.group(1))
            be = parse_hhmm(m_rng.group(2))
        elif any(k in rule_text for k in ("晚上", "晚间")):
            bs, be = 19 * 60, 23 * 60 + 59
        elif "下午" in rule_text:
            bs, be = 13 * 60 + 30, 18 * 60
        elif "上午" in rule_text or "早上" in rule_text:
            bs, be = 6 * 60, 12 * 60
        elif "中午" in rule_text or "午休" in rule_text:
            bs, be = 12 * 60, 13 * 60 + 30

    if bs is None or be is None or be <= bs:
        return None

    kws: List[str] = [str(k) for k in (sr.get("avoid_keywords") or sr.get("match_keywords") or mem.get("trigger_tags") or []) if str(k).strip()]
    if not kws:
        m_obj = re.search(r"(?:不排|不要排|别排)([\u4e00-\u9fa5A-Za-z0-9]{2,10})", rule_text)
        if m_obj:
            cand = re.sub(r"(类?任务|事项|日程)$", "", m_obj.group(1)).strip()
            if cand:
                kws = [cand]
    return bs, be, kws


def _task_matches_keywords(task: Dict[str, Any], keywords: List[str], *, high_cog_fallback: bool = False) -> bool:
    hay = f"{task.get('title') or ''} {task.get('description') or ''} {task.get('priority') or ''}"
    if not keywords:
        return True
    for kw in keywords:
        k = str(kw).strip()
        if not k:
            continue
        if k in hay:
            return True
        if high_cog_fallback and any(hc in k for hc in ("高耗脑", "高脑力", "深度", "难", "高优")):
            if task.get("priority") == "P0" or any(hc in hay for hc in _HIGH_COGNITIVE_HINTS):
                return True
    return False


def _merge_intervals(intervals: List[Tuple[int, int]]) -> List[Tuple[int, int]]:
    cleaned = sorted([(s, e) for s, e in intervals if e > s])
    if not cleaned:
        return []
    merged = [cleaned[0]]
    for s, e in cleaned[1:]:
        ls, le = merged[-1]
        if s <= le:
            merged[-1] = (ls, max(le, e))
        else:
            merged.append((s, e))
    return merged


def _find_free_slot(
    busy: List[Tuple[int, int]],
    win_start: int,
    win_end: int,
    duration: int,
    *,
    max_end: Optional[int] = None,
    prefer_start: Optional[int] = None,
    anchor_start: Optional[int] = None,
) -> Optional[Tuple[int, int]]:
    return find_nearest_free_slot(
        duration,
        prefer_start,
        busy,
        win_start,
        win_end,
        anchor_start=anchor_start if anchor_start is not None else prefer_start,
        max_end=max_end,
    )


def _strip_task_tag_prefix(title: str) -> Tuple[str, str]:
    raw = str(title or "").strip()
    m = re.match(r"^\[([^\]：:]{1,24})\s*[:：]\s*(.+)\]$", raw)
    if m:
        return m.group(1).strip(), m.group(2).strip()
    return "", raw


def _task_mentioned_in_situation(task: Dict[str, Any], situation: str) -> bool:
    """Check whether user's situation text explicitly references this task or a broad adjustment of its time band."""
    raw = str(situation or "").strip()
    if not raw:
        return False
    low = raw.lower()
    tag, clean_title = _strip_task_tag_prefix(task.get("title") or "")
    if clean_title and len(clean_title) >= 2 and clean_title.lower() in low:
        return True
    if tag and len(tag) >= 2 and tag.lower() in low:
        return True

    # Meaningful tokens from task title (>= 2 chars)
    tokens = [tok for tok in re.split(r"[\s,，。、：:·\-_/()（）\[\]【】]+", clean_title.lower()) if len(tok) >= 2]
    for tok in tokens:
        if tok in low:
            return True

    # Check if user explicitly referenced the task's exact start time (e.g. '14:00' or '下午2点')
    orig_s = parse_hhmm(task.get("start_time") or "")
    if orig_s is not None:
        hhmm = format_hhmm(orig_s)
        h24 = orig_s // 60
        m = orig_s % 60
        if hhmm in raw:
            return True
        if m == 0 and (f"{h24}点" in raw or (h24 > 12 and f"{h24 - 12}点" in raw)):
            # Only treat hour mention as targeting this task when coupled with move/adjust cues
            if any(k in raw for k in ("改到", "挪到", "调到", "推迟", "提前", "取消", "顺延", "换到")):
                return True
        # Band-wide explicit adjustment like "下午全部..." / "晚上都调一下"
        band_word = _TIME_BAND_CN.get(time_band_index(orig_s), "")
        if band_word and any(f"{band_word}{suffix}" in raw for suffix in ("全部", "都", "整体", "重排", "清空", "腾出来")):
            return True

    return False


def _orig_slot_has_hard_conflict(
    orig: Dict[str, Any],
    *,
    hard_obstacles: List[Tuple[int, int]],
    win_s: int,
    win_e: int,
    active_memories: List[Dict[str, Any]],
    target_date: str,
) -> bool:
    s = parse_hhmm(orig.get("start_time") or "")
    e = parse_hhmm(orig.get("end_time") or "")
    if s is None or e is None or e <= s:
        return True
    if s < win_s or e > win_e:
        return True
    for bs, be in hard_obstacles:
        if not (e <= bs or s >= be):
            return True

    # Check direct conflict with energy_window or habit_constraint memories
    for m in active_memories or []:
        cat = m.get("category")
        sr = m.get("structured_rule") if isinstance(m.get("structured_rule"), dict) else {}
        if cat == "energy_window":
            avoid_after = parse_hhmm(str(sr.get("avoid_after") or ""))
            avoid_kws = [str(k) for k in (sr.get("avoid_keywords") or m.get("trigger_tags") or []) if str(k).strip()]
            if avoid_after is not None and e > avoid_after and _task_matches_keywords(orig, avoid_kws, high_cog_fallback=True):
                return True
        elif cat == "habit_constraint":
            parsed_h = _parse_habit_forbidden_interval(m, target_date)
            if parsed_h:
                fbs, fbe, fkws = parsed_h
                if not (e <= fbs or s >= fbe) and _task_matches_keywords(orig, fkws):
                    return True
    return False


def enforce_schedule_stability_guard(
    *,
    before_movable: List[Dict[str, Any]],
    llm_kept: List[Dict[str, Any]],
    llm_deferred: List[Dict[str, Any]],
    locked_with_urgent: List[Dict[str, Any]],
    pinned_in_progress: List[Dict[str, Any]],
    situation: str,
    constraints: Dict[str, Any],
    active_memories: List[Dict[str, Any]],
    full_replan: bool = False,
    max_gentle_forward_minutes: int = 30,
) -> Tuple[List[Dict[str, Any]], List[Dict[str, Any]], List[str], int]:
    """Post-LLM Stability Guard (Gentle-Compact Mode):
    Prevents LLMs from unpromptedly shuffling unaffected, non-conflicting existing tasks.
    - Unmentioned + non-conflicting tasks stay at their exact original slot, OR may gently shift
      forward by <= 30 minutes within the SAME time-of-day band (morning/afternoon/evening) to close gaps.
    - Any unprompted backward push, >30m jump, or cross-band move is snapped cleanly back to orig slot.
    Returns (guarded_kept, guarded_deferred, stability_notes, snapped_back_count).
    """
    if full_replan or not before_movable:
        notes = ["已识别全天重排诉求，放开全部待办时段重新规划"] if full_replan else []
        return llm_kept, llm_deferred, notes, 0

    win_s = parse_hhmm(constraints.get("window_start") or "09:00") or (9 * 60)
    win_e = parse_hhmm(constraints.get("window_end") or "22:00") or (22 * 60)
    lb = constraints.get("lunch_break") or {}
    eb = constraints.get("evening_break") or {}
    target_date = constraints.get("target_date") or ""

    hard_obstacles: List[Tuple[int, int]] = []
    for item in list(pinned_in_progress or []) + list(locked_with_urgent or []) + list(constraints.get("pre_locked_events") or []):
        s = parse_hhmm(item.get("start_time") or "")
        e = parse_hhmm(item.get("end_time") or "")
        if s is not None and e is not None and e > s:
            hard_obstacles.append((s, e))
    # Also treat newly added urgent/planned items with explicit non-empty slots as obstacles
    for item in llm_kept:
        if item.get("is_new"):
            s = parse_hhmm(item.get("start_time") or "")
            e = parse_hhmm(item.get("end_time") or "")
            if s is not None and e is not None and e > s:
                hard_obstacles.append((s, e))
    ls_m = parse_hhmm(lb.get("start") or "")
    le_m = parse_hhmm(lb.get("end") or "")
    if ls_m is not None and le_m is not None and le_m > ls_m and win_s < ls_m < win_e:
        hard_obstacles.append((ls_m, le_m))
    es_m = parse_hhmm(eb.get("start") or "")
    ee_m = parse_hhmm(eb.get("end") or "")
    if es_m is not None and ee_m is not None and ee_m > es_m and win_s < es_m < win_e:
        hard_obstacles.append((es_m, ee_m))

    orig_by_id = {str(t["id"]): t for t in before_movable if t.get("id")}
    stability_notes: List[str] = []
    snapped_back_count = 0

    guarded_kept: List[Dict[str, Any]] = []
    for item in llm_kept:
        tid = str(item.get("id") or "").strip()
        if item.get("is_new") or not tid or tid not in orig_by_id:
            guarded_kept.append(item)
            continue

        orig = orig_by_id[tid]
        orig_s = parse_hhmm(orig.get("start_time") or "")
        orig_e = parse_hhmm(orig.get("end_time") or "")
        new_s = parse_hhmm(item.get("start_time") or "")
        new_e = parse_hhmm(item.get("end_time") or "")

        if orig_s is None or orig_e is None or orig_e <= orig_s:
            guarded_kept.append(item)
            continue

        # Already unchanged -> keep as-is
        if new_s == orig_s and new_e == orig_e:
            guarded_kept.append(item)
            continue

        mentioned = _task_mentioned_in_situation(orig, situation)
        has_conflict = _orig_slot_has_hard_conflict(
            orig,
            hard_obstacles=hard_obstacles,
            win_s=win_s,
            win_e=win_e,
            active_memories=active_memories,
            target_date=target_date,
        )

        if not mentioned and not has_conflict:
            # Option B (温和紧凑): allow <= 30m forward shift within the SAME time-of-day band
            orig_dur = orig_e - orig_s
            new_dur = (new_e - new_s) if (new_s is not None and new_e is not None and new_e > new_s) else orig_dur
            forward_delta = (orig_s - new_s) if new_s is not None else -1
            same_band = new_s is not None and time_band_index(new_s) == time_band_index(orig_s)
            new_slot_free = (
                new_s is not None
                and new_e is not None
                and new_s >= win_s
                and new_e <= win_e
                and all(new_e <= bs or new_s >= be for bs, be in hard_obstacles)
            )
            is_gentle_compact = (
                0 < forward_delta <= max_gentle_forward_minutes
                and same_band
                and abs(new_dur - orig_dur) <= 5
                and new_slot_free
            )
            if is_gentle_compact:
                kept_copy = dict(item)
                if not kept_copy.get("note") or kept_copy.get("note") == "保持原时段":
                    kept_copy["note"] = f"同大时段温和紧凑前移 {forward_delta} 分钟"
                guarded_kept.append(kept_copy)
            else:
                # Snap back to original slot!
                snapped = dict(item)
                snapped["start_time"] = format_hhmm(orig_s)
                snapped["end_time"] = format_hhmm(orig_e)
                snapped["duration_minutes"] = orig_dur
                snapped["note"] = "原时段无冲突，稳定性保护已保持原时段"
                guarded_kept.append(snapped)
                snapped_back_count += 1
                stability_notes.append(
                    f"稳定性保护：已拦截对无关任务「{orig.get('title', '')}」的非必要移动，保持原时段 {snapped['start_time']}–{snapped['end_time']}"
                )
        else:
            guarded_kept.append(item)

    # Also guard against unprompted random deferrals of unaffected tasks
    allow_defer_unmentioned = bool(
        constraints.get("light_mode")
        or constraints.get("max_focus_minutes") is not None
        or any(c in str(situation or "") for c in _DEFER_INTENT_CUES)
    )
    guarded_deferred: List[Dict[str, Any]] = []
    for d in llm_deferred:
        tid = str(d.get("id") or "").strip()
        if allow_defer_unmentioned or not tid or tid not in orig_by_id:
            guarded_deferred.append(d)
            continue
        orig = orig_by_id[tid]
        mentioned = _task_mentioned_in_situation(orig, situation)
        has_conflict = _orig_slot_has_hard_conflict(
            orig,
            hard_obstacles=hard_obstacles,
            win_s=win_s,
            win_e=win_e,
            active_memories=active_memories,
            target_date=target_date,
        )
        if not mentioned and not has_conflict:
            restored = dict(orig)
            restored["note"] = "原时段无冲突，稳定性保护已保留今日原时段"
            guarded_kept.append(restored)
            snapped_back_count += 1
            stability_notes.append(
                f"稳定性保护：任务「{orig.get('title', '')}」原时段无冲突，已取消非必要顺延并保留 {orig.get('start_time', '')}–{orig.get('end_time', '')}"
            )
        else:
            guarded_deferred.append(d)

    return guarded_kept, guarded_deferred, stability_notes, snapped_back_count


def compute_stability_summary(
    *,
    before_tasks: List[Dict[str, Any]],
    after_tasks: List[Dict[str, Any]],
    new_tasks: List[Dict[str, Any]],
    deferred_tasks: List[Dict[str, Any]],
    full_replan: bool = False,
    snapped_back_count: int = 0,
) -> Dict[str, Any]:
    """Compute transparent schedule stability metrics for proposal response and review UI."""
    orig_map = {str(t["id"]): t for t in (before_tasks or []) if t.get("id")}
    unchanged = 0
    gentle_compact = 0
    adjusted = 0

    for t in after_tasks or []:
        tid = str(t.get("id") or "")
        orig = orig_map.get(tid)
        if not orig:
            continue
        os_m = parse_hhmm(orig.get("start_time") or "")
        oe_m = parse_hhmm(orig.get("end_time") or "")
        ns_m = parse_hhmm(t.get("start_time") or "")
        ne_m = parse_hhmm(t.get("end_time") or "")
        if os_m is not None and ns_m is not None and os_m == ns_m and oe_m == ne_m:
            unchanged += 1
        elif (
            os_m is not None
            and ns_m is not None
            and 0 < (os_m - ns_m) <= 30
            and time_band_index(ns_m) == time_band_index(os_m)
        ):
            gentle_compact += 1
        else:
            adjusted += 1

    return {
        "mode": "full_replan" if full_replan else "gentle_compact",
        "unchanged_count": unchanged,
        "gentle_compact_count": gentle_compact,
        "adjusted_count": adjusted,
        "snapped_back_count": snapped_back_count,
        "new_count": len(new_tasks or []),
        "deferred_count": len(deferred_tasks or []),
    }


def enforce_all_memories_and_quality_gate(
    *,
    validated_existing: List[Dict[str, Any]],
    validated_new: List[Dict[str, Any]],
    deferred_tasks: List[Dict[str, Any]],
    pinned_in_progress: List[Dict[str, Any]],
    constraints: Dict[str, Any],
    active_memories: List[Dict[str, Any]],
    seven_day_avg_focus_minutes: Optional[int] = None,
    tomorrow_str: str = "",
    anchor_slots: Optional[Dict[str, Tuple[int, int]]] = None,
    preserve_anchors: bool = True,
) -> Tuple[List[Dict[str, Any]], List[Dict[str, Any]], List[Dict[str, Any]], List[Dict[str, Any]], List[str]]:
    """Layer 3 + Layer 5:
    Hard-enforce ALL 4 structured memory categories (buffer, energy_window, block_rule, habit_constraint)
    plus pre-locked events & focus budget across BOTH existing and new tasks, then run 6-invariant Quality Gate.
    Returns (out_existing, out_new, out_deferred, applied_memories, quality_checks).
    """
    win_s_str = constraints.get("window_start") or "09:00"
    win_e_str = constraints.get("window_end") or "22:00"
    win_s = parse_hhmm(win_s_str) or (9 * 60)
    win_e = parse_hhmm(win_e_str) or (22 * 60)
    lb = constraints.get("lunch_break") or {}
    eb = constraints.get("evening_break") or {}
    ls_m = parse_hhmm(lb.get("start") or "")
    le_m = parse_hhmm(lb.get("end") or "")
    es_m = parse_hhmm(eb.get("start") or "")
    ee_m = parse_hhmm(eb.get("end") or "")
    target_date = constraints.get("target_date") or ""

    quality_checks: List[str] = list(constraints.get("constraint_notes") or [])
    applied_map: Dict[str, Dict[str, Any]] = {}

    # Combine existing + today's new tasks into unified working list
    out_deferred = [dict(d) for d in deferred_tasks]
    today_items: List[Dict[str, Any]] = [dict(t) for t in validated_existing]
    future_new_items: List[Dict[str, Any]] = []
    for nt in validated_new:
        nt_copy = dict(nt)
        if nt_copy.get("scheduled_date") and target_date and nt_copy["scheduled_date"] != target_date:
            future_new_items.append(nt_copy)
        else:
            nt_copy["is_new"] = True
            today_items.append(nt_copy)

    # 0. Ensure pre_locked_events extracted from text are present (even if weak LLM forgot them)
    for fe in constraints.get("pre_locked_events") or []:
        already = any(
            (t.get("start_time") == fe["start_time"] and t.get("end_time") == fe["end_time"])
            or task_titles_highly_similar(t.get("title", ""), fe["title"])
            for t in today_items
        )
        if not already:
            today_items.append(dict(fe))

    # Build immutable obstacle intervals (pinned in-progress + lunch + evening breaks + locked items)
    base_breaks: List[Tuple[int, int]] = []
    if ls_m is not None and le_m is not None and le_m > ls_m:
        base_breaks.append((ls_m, le_m))
    if es_m is not None and ee_m is not None and ee_m > es_m:
        base_breaks.append((es_m, ee_m))

    pinned_ids = {p.get("id") for p in pinned_in_progress if p.get("id")}

    def _is_immovable(t: Dict[str, Any]) -> bool:
        if t.get("is_locked"):
            return True
        if t.get("id") and t.get("id") in pinned_ids:
            return True
        if t.get("status") in ("in_progress", "done", "interrupted", "deferred_done"):
            return True
        return False

    def _busy_excluding(skip_idx: int) -> List[Tuple[int, int]]:
        busy = list(base_breaks)
        for i, item in enumerate(today_items):
            if i == skip_idx:
                continue
            s = parse_hhmm(item.get("start_time") or "")
            e = parse_hhmm(item.get("end_time") or "")
            if s is not None and e is not None and e > s:
                busy.append((s, e))
        return busy

    # Organize memories by category
    buffer_mems = [m for m in active_memories if m.get("category") == "buffer" and isinstance(m.get("structured_rule"), dict)]
    block_mems = [m for m in active_memories if m.get("category") == "block_rule" and isinstance(m.get("structured_rule"), dict)]
    energy_mems = [m for m in active_memories if m.get("category") == "energy_window" and isinstance(m.get("structured_rule"), dict)]
    habit_mems = [m for m in active_memories if m.get("category") == "habit_constraint"]

    # 1. Enforce block_rule (minimum continuous duration) on movable tasks
    for idx, t in enumerate(today_items):
        if _is_immovable(t):
            continue
        s = parse_hhmm(t.get("start_time") or "")
        e = parse_hhmm(t.get("end_time") or "")
        if s is None or e is None:
            continue
        cur_dur = max(10, e - s)
        for m in block_mems:
            sr = m.get("structured_rule") or {}
            kws = [str(k) for k in (sr.get("match_keywords") or m.get("trigger_tags") or []) if str(k).strip()]
            min_dur = int(sr.get("min_duration_minutes") or 0)
            if min_dur > cur_dur and _task_matches_keywords(t, kws):
                slot = _find_free_slot(_busy_excluding(idx), win_s, win_e, min_dur, prefer_start=s)
                if slot:
                    t["start_time"] = format_hhmm(slot[0])
                    t["end_time"] = format_hhmm(slot[1])
                    t["duration_minutes"] = min_dur
                    applied_map[m["id"]] = m
                    quality_checks.append(f"已按块粒度记忆保障「{t['title']}」连续 {min_dur} 分钟完整时间块")
                    break

    # 2. Enforce energy_window (avoid_after) on movable tasks
    to_defer_indices = set()
    for idx, t in enumerate(today_items):
        if _is_immovable(t):
            continue
        s = parse_hhmm(t.get("start_time") or "")
        e = parse_hhmm(t.get("end_time") or "")
        if s is None or e is None:
            continue
        dur = max(15, e - s)
        for m in energy_mems:
            sr = m.get("structured_rule") or {}
            avoid_after = parse_hhmm(str(sr.get("avoid_after") or ""))
            if avoid_after is None:
                continue
            avoid_kws = [str(k) for k in (sr.get("avoid_keywords") or m.get("trigger_tags") or []) if str(k).strip()]
            if e > avoid_after and _task_matches_keywords(t, avoid_kws, high_cog_fallback=True):
                slot = _find_free_slot(_busy_excluding(idx), win_s, win_e, dur, max_end=avoid_after, prefer_start=s, anchor_start=s)
                applied_map[m["id"]] = m
                if slot:
                    t["start_time"] = format_hhmm(slot[0])
                    t["end_time"] = format_hhmm(slot[1])
                    quality_checks.append(
                        f"已按精力时段记忆将「{t['title']}」前移至 {t['start_time']}–{t['end_time']}（避开 {sr['avoid_after']} 后）"
                    )
                else:
                    # Could not fit earlier today -> defer cleanly if movable existing task
                    if not t.get("is_new") and tomorrow_str:
                        to_defer_indices.add(idx)
                        d_copy = dict(t)
                        d_copy["action"] = "defer"
                        d_copy["defer_to_date"] = tomorrow_str
                        d_copy["defer_reason"] = f"避开 {sr['avoid_after']} 后低精力时段，顺延至次日高精力时段"
                        out_deferred.append(d_copy)
                        quality_checks.append(f"因 {sr['avoid_after']} 前无空闲，已将「{t['title']}」顺延至次日")
                break

    if to_defer_indices:
        today_items = [t for i, t in enumerate(today_items) if i not in to_defer_indices]

    # 3. Enforce habit_constraint (day/time forbidden windows)
    habit_defer_indices = set()
    for idx, t in enumerate(today_items):
        if _is_immovable(t):
            continue
        s = parse_hhmm(t.get("start_time") or "")
        e = parse_hhmm(t.get("end_time") or "")
        if s is None or e is None:
            continue
        dur = max(15, e - s)
        for m in habit_mems:
            parsed_h = _parse_habit_forbidden_interval(m, target_date)
            if not parsed_h:
                continue
            fbs, fbe, fkws = parsed_h
            if not (e <= fbs or s >= fbe) and _task_matches_keywords(t, fkws):
                busy = _busy_excluding(idx) + [(fbs, fbe)]
                slot = _find_free_slot(busy, win_s, win_e, dur, prefer_start=s, anchor_start=s)
                applied_map[m["id"]] = m
                if slot:
                    t["start_time"] = format_hhmm(slot[0])
                    t["end_time"] = format_hhmm(slot[1])
                    quality_checks.append(f"已按作息禁忌记忆调整「{t['title']}」至 {t['start_time']}–{t['end_time']}")
                elif not t.get("is_new") and tomorrow_str:
                    habit_defer_indices.add(idx)
                    d_copy = dict(t)
                    d_copy["action"] = "defer"
                    d_copy["defer_to_date"] = tomorrow_str
                    d_copy["defer_reason"] = f"遵循作息禁忌：{m.get('rule_text', '')[:36]}"
                    out_deferred.append(d_copy)
                    quality_checks.append(f"因命中作息禁忌且当日无替代时段，已顺延「{t['title']}」")
                break

    if habit_defer_indices:
        today_items = [t for i, t in enumerate(today_items) if i not in habit_defer_indices]

    # 4. Enforce buffer memories (before_minutes / after_minutes) across ALL tasks (existing + new)
    today_items.sort(key=lambda t: parse_hhmm(t.get("start_time") or "") or 9999)
    for idx in range(len(today_items)):
        cur = today_items[idx]
        cur_s = parse_hhmm(cur.get("start_time") or "")
        cur_e = parse_hhmm(cur.get("end_time") or "")
        if cur_s is None or cur_e is None:
            continue
        b_need, a_need, best_m = 0, 0, None
        for m in buffer_mems:
            sr = m.get("structured_rule") or {}
            kws = [str(k) for k in (sr.get("match_keywords") or m.get("trigger_tags") or []) if str(k).strip()]
            if _task_matches_keywords(cur, kws):
                b = int(sr.get("before_minutes") or 0)
                a = int(sr.get("after_minutes") or 0)
                if b > b_need or a > a_need:
                    b_need = max(b_need, b)
                    a_need = max(a_need, a)
                    best_m = m
        if not best_m:
            continue
        applied_map[best_m["id"]] = best_m

        # Before buffer
        if idx > 0 and b_need > 0 and not _is_immovable(cur):
            prev_e = parse_hhmm(today_items[idx - 1].get("end_time") or "")
            if prev_e is not None and cur_s < prev_e + b_need:
                dur = max(15, cur_e - cur_s)
                min_s = prev_e + b_need
                slot = _find_free_slot(_busy_excluding(idx), min_s, win_e, dur, prefer_start=min_s)
                if slot:
                    cur["start_time"] = format_hhmm(slot[0])
                    cur["end_time"] = format_hhmm(slot[1])
                    cur_s, cur_e = slot
                    quality_checks.append(f"已为「{cur['title']}」前置预留 {b_need} 分钟缓冲")

        # After buffer
        if a_need > 0:
            cursor = cur_e + a_need
            pushed = False
            for j in range(idx + 1, len(today_items)):
                nxt = today_items[j]
                if _is_immovable(nxt):
                    break
                ns = parse_hhmm(nxt.get("start_time") or "")
                ne = parse_hhmm(nxt.get("end_time") or "")
                if ns is None or ne is None:
                    continue
                if ns < cursor:
                    ndur = max(15, ne - ns)
                    slot = _find_free_slot(_busy_excluding(j), cursor, win_e, ndur, prefer_start=cursor)
                    if slot:
                        nxt["start_time"] = format_hhmm(slot[0])
                        nxt["end_time"] = format_hhmm(slot[1])
                        cursor = slot[1]
                        pushed = True
                else:
                    break
            if pushed:
                quality_checks.append(f"已为「{cur['title']}」后置预留 {a_need} 分钟缓冲")

    # 5. Enforce explicit focus budget cap (if user said e.g. "今天只排3小时")
    max_focus = constraints.get("max_focus_minutes")
    if max_focus is not None and max_focus >= 30:
        # Sort movable tasks by priority (keep P0 first), defer excess lowest-priority ones
        immovable_mins = sum(
            max(0, (parse_hhmm(t.get("end_time") or "") or 0) - (parse_hhmm(t.get("start_time") or "") or 0))
            for t in today_items
            if _is_immovable(t) and t.get("status") != "done"
        )
        movable_with_idx = [
            (i, t) for i, t in enumerate(today_items)
            if not _is_immovable(t)
        ]
        movable_with_idx.sort(key=lambda pair: (PRIORITY_RANK.get(pair[1].get("priority", "P1"), 1), parse_hhmm(pair[1].get("start_time") or "") or 9999))
        running = immovable_mins
        budget_drop = set()
        for i, t in movable_with_idx:
            s = parse_hhmm(t.get("start_time") or "") or 0
            e = parse_hhmm(t.get("end_time") or "") or s
            dur = max(15, e - s)
            if running + dur <= max_focus or running == immovable_mins:
                running += dur
            else:
                budget_drop.add(i)
                if not t.get("is_new") and tomorrow_str:
                    d_copy = dict(t)
                    d_copy["action"] = "defer"
                    d_copy["defer_to_date"] = tomorrow_str
                    d_copy["defer_reason"] = f"超出今日 {max_focus} 分钟专注时长预算，顺延次日"
                    out_deferred.append(d_copy)
        if budget_drop:
            today_items = [t for i, t in enumerate(today_items) if i not in budget_drop]
            quality_checks.append(f"按今日 {max_focus} 分钟专注预算精简了 {len(budget_drop)} 项低优任务")

    # 6. Final Quality Gate: re-verify zero overlaps, window bounds & break integrity
    immovable_final = [t for t in today_items if _is_immovable(t)]
    movable_final = [t for t in today_items if not _is_immovable(t)]
    revalidated, re_overflow, re_warnings = validate_and_fix_schedule(
        kept_tasks=movable_final,
        locked_tasks=[t for t in immovable_final if t.get("is_locked")],
        window_start=win_s_str,
        window_end=win_e_str,
        lunch_start=lb.get("start") or "12:00",
        lunch_end=lb.get("end") or "13:30",
        evening_break_start=eb.get("start") or "18:00",
        evening_break_end=eb.get("end") or "19:30",
        target_date=target_date,
        pinned_tasks=[t for t in immovable_final if not t.get("is_locked")],
        anchor_slots=anchor_slots,
        preserve_anchors=preserve_anchors,
    )

    # Deduplicate any identical titles on the same day (Quality Gate invariant #4)
    # Never suppress intentional split_continuation tasks continuing an interrupted task!
    deduped_final: List[Dict[str, Any]] = []
    for item in revalidated:
        is_split_cont = (item.get("kind") == "split_continuation") or bool(item.get("split_from_task_id"))
        if (
            not is_split_cont
            and item.get("is_new")
            and any(
                item.get("id") != ex.get("id")
                and ex.get("status") != "interrupted"
                and task_titles_highly_similar(item.get("title", ""), ex.get("title", ""))
                for ex in deduped_final
            )
        ):
            quality_checks.append(f"质量门禁已自动合并同日重复事项「{item.get('title', '')}」")
            continue
        deduped_final.append(item)

    out_existing: List[Dict[str, Any]] = []
    out_new: List[Dict[str, Any]] = list(future_new_items)
    for item in deduped_final:
        if item.get("is_new"):
            out_new.append(item)
        else:
            out_existing.append(item)

    for ov in re_overflow:
        if ov.get("is_new"):
            ov["scheduled_date"] = tomorrow_str or target_date
            ov["start_time"] = ""
            ov["end_time"] = ""
            out_new.append(ov)
        else:
            ov["defer_to_date"] = tomorrow_str
            out_deferred.append(ov)

    # Overload check vs 7-day baseline (Quality Gate invariant #5)
    total_focus_mins = sum(
        max(0, (parse_hhmm(t.get("end_time") or "") or 0) - (parse_hhmm(t.get("start_time") or "") or 0))
        for t in (out_existing + [n for n in out_new if n.get("scheduled_date") == target_date])
        if t.get("status") not in ("done", "deferred_done")
    )
    if seven_day_avg_focus_minutes and seven_day_avg_focus_minutes >= 60:
        safe_cap = max(int(seven_day_avg_focus_minutes * 1.4), 360)
        if total_focus_mins > safe_cap:
            quality_checks.append(
                f"负荷提醒：今日总排程约 {round(total_focus_mins / 60, 1)}h，高于你近 7 天日均专注（{round(seven_day_avg_focus_minutes / 60, 1)}h），建议留意缓冲"
            )

    # Always include concise baseline verification summary when schedule has tasks
    if not quality_checks and (out_existing or out_new):
        quality_checks.append(f"已通过 6 项排程质检：零冲突 · 窗口 {win_s_str}–{win_e_str} · 午晚休与锁定块完好")
    else:
        # Deduplicate preserving order
        seen_qc = set()
        uniq_qc: List[str] = []
        for q in quality_checks:
            if q and q not in seen_qc:
                seen_qc.add(q)
                uniq_qc.append(q)
        quality_checks = uniq_qc

    return out_existing, out_new, out_deferred, list(applied_map.values()), quality_checks


def build_deterministic_fallback_reschedule(
    *,
    is_fresh_mode: bool,
    situation: str,
    target_date: str,
    tomorrow_str: str,
    in_progress_tasks: List[Dict[str, Any]],
    locked_tasks: List[Dict[str, Any]],
    movable_tasks: List[Dict[str, Any]],
    done_tasks: List[Dict[str, Any]],
    active_goals: List[Dict[str, Any]],
    constraints: Dict[str, Any],
    active_memories: List[Dict[str, Any]],
    seven_day_avg_focus_minutes: Optional[int] = None,
    fallback_reason: str = "上游模型暂不可用",
) -> Dict[str, Any]:
    """Layer 4: Zero-LLM Deterministic Fallback Kernel.
    Guarantees a valid, conflict-free, memory-enforced schedule even when any LLM returns 503/timeout/garbled JSON.
    """
    win_start = constraints["window_start"]
    win_end = constraints["window_end"]
    lb = constraints["lunch_break"]
    eb = constraints["evening_break"]

    pinned = []
    for ip in in_progress_tasks:
        c = dict(ip)
        c["old_status"] = c["status"]
        c["new_status"] = c["status"]
        c["note"] = "进行中保持不变（本地内核保底）"
        pinned.append(c)

    locked_pool = [dict(t) for t in locked_tasks] + [dict(fe) for fe in (constraints.get("pre_locked_events") or [])]
    kept_pool: List[Dict[str, Any]] = []

    full_replan = detect_full_replan_intent(situation)
    anchor_slots = build_anchor_slot_map(movable_tasks)

    if is_fresh_mode:
        # Generate pragmatic starter blocks from explicit situation clauses or active goals
        raw_clauses = [c.strip() for c in re.split(r"[，,。；;\n、]+", situation) if len(c.strip()) >= 3]
        created = 0
        for cl in raw_clauses[:4]:
            if any(k in cl for k in ("开始", "开工", "只排", "轻装")):
                continue
            if any(task_titles_highly_similar(cl, fe["title"]) for fe in (constraints.get("pre_locked_events") or [])):
                continue
            created += 1
            kept_pool.append(
                {
                    "temp_id": f"fb_{created}",
                    "is_new": True,
                    "kind": "planned",
                    "title": cl[:36],
                    "description": "由确定性排程内核根据你的输入生成的执行时间块",
                    "priority": "P0" if created == 1 else "P1",
                    "scheduled_date": target_date,
                    "start_time": "",
                    "end_time": "",
                    "duration_minutes": 60,
                    "status": "todo",
                    "is_locked": False,
                    "note": "本地内核保底生成",
                }
            )
        if not kept_pool:
            for g in (active_goals or [])[:3]:
                created += 1
                kept_pool.append(
                    {
                        "temp_id": f"fb_g_{created}",
                        "is_new": True,
                        "kind": "planned",
                        "title": f"推进：{str(g.get('title') or '核心目标')[:28]}",
                        "description": str(g.get("description") or "围绕当前活跃目标推进关键产出")[:120],
                        "priority": "P0" if created == 1 else "P1",
                        "scheduled_date": target_date,
                        "start_time": "",
                        "end_time": "",
                        "duration_minutes": 60,
                        "status": "todo",
                        "is_locked": False,
                        "note": "本地内核按活跃目标保底生成",
                    }
                )
    else:
        # Preserve original time anchors instead of wiping them so fallback stays minimal-perturbation!
        for t in movable_tasks:
            c = dict(t)
            if full_replan:
                c["start_time"] = ""
                c["end_time"] = ""
                c["note"] = "按全天重排诉求重新排布（本地内核保底）"
            else:
                c["note"] = "保留原时段锚点，仅对冲突项最小位移微调（本地内核保底）"
            kept_pool.append(c)

    validated_all, overflow_deferred, warnings = validate_and_fix_schedule(
        kept_tasks=kept_pool,
        locked_tasks=locked_pool,
        window_start=win_start,
        window_end=win_end,
        lunch_start=lb["start"],
        lunch_end=lb["end"],
        evening_break_start=eb["start"],
        evening_break_end=eb["end"],
        target_date=target_date,
        pinned_tasks=pinned,
        anchor_slots=anchor_slots if not is_fresh_mode else None,
        preserve_anchors=(not is_fresh_mode and not full_replan),
    )

    val_existing = [x for x in validated_all if not x.get("is_new")]
    val_new = [x for x in validated_all if x.get("is_new")]
    deferred: List[Dict[str, Any]] = []
    for ov in overflow_deferred:
        if ov.get("is_new"):
            ov["scheduled_date"] = tomorrow_str
            ov["start_time"] = ""
            ov["end_time"] = ""
            val_new.append(ov)
        else:
            ov["defer_to_date"] = tomorrow_str
            deferred.append(ov)

    val_existing, val_new, deferred, applied_mems, quality_checks = enforce_all_memories_and_quality_gate(
        validated_existing=val_existing,
        validated_new=val_new,
        deferred_tasks=deferred,
        pinned_in_progress=pinned,
        constraints=constraints,
        active_memories=active_memories,
        seven_day_avg_focus_minutes=seven_day_avg_focus_minutes,
        tomorrow_str=tomorrow_str,
        anchor_slots=anchor_slots if not is_fresh_mode else None,
        preserve_anchors=(not is_fresh_mode and not full_replan),
    )
    quality_checks.insert(0, f"{fallback_reason}，已自动切换至纯本地确定性排程内核兜底（保原时段最小扰动）")

    before_all = list(in_progress_tasks) + list(locked_tasks) + list(movable_tasks) + list(done_tasks)
    stability_summary = compute_stability_summary(
        before_tasks=before_all,
        after_tasks=val_existing,
        new_tasks=val_new,
        deferred_tasks=deferred,
        full_replan=full_replan,
        snapped_back_count=0,
    )

    return {
        "mode": "create" if is_fresh_mode else "reschedule",
        "target_date": target_date,
        "situation": situation,
        "window_start": win_start,
        "window_end": win_end,
        "rationale": f"{fallback_reason}，Clotho 已启用纯本地确定性排程内核，在尽量保留原时段的前提下完成零冲突微调。",
        "before_tasks": before_all,
        "after_tasks": val_existing,
        "new_tasks": val_new,
        "deferred_tasks": deferred,
        "done_tasks": done_tasks,
        "warnings": warnings,
        "applied_memories": [{"id": m["id"], "rule_text": m["rule_text"]} for m in applied_mems],
        "detected_memories": [],
        "quality_checks": quality_checks,
        "stability_summary": stability_summary,
        "fallback_used": True,
        "model_used": "deterministic-kernel-fallback",
    }
