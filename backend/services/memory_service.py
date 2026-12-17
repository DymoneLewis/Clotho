from __future__ import annotations

import json
import re
from collections import Counter
from typing import Any, Dict, List, Optional, Tuple

import backend.database as _db_mod
from backend.database import new_id, utc_now_iso

MEMORY_CATEGORIES = ("buffer", "energy_window", "block_rule", "habit_constraint", "general")
MEMORY_SCOPES = ("all", "schedule", "plan")

CATEGORY_CN = {
    "buffer": "路程 / 缓冲",
    "energy_window": "精力时段",
    "block_rule": "时间块粒度",
    "habit_constraint": "作息 / 禁忌",
    "general": "通用偏好",
}

_LONG_TERM_CUES = (
    "每次", "总是", "一般", "通常", "习惯", "固定", "都要", "都需要", "不要排", "不排", "别排", "不安排", "不要安排",
    "至少需要", "至少连续", "单次至少", "至少安排", "来回", "路程", "通勤", "前后", "之前", "之后", "每周", "每天", "工作日", "周末", "以后",
)

_KEYWORD_SYNONYMS: Dict[str, List[str]] = {
    "健身": ["健身", "健身房", "力量训练", "举铁", "撸铁", "体能", "锻炼"],
    "运动": ["运动", "跑步", "慢跑", "游泳", "瑜伽", "羽毛球", "打球", "锻炼"],
    "画画": ["画画", "绘画", "速写", "色彩", "插画", "临摹", "素描"],
    "写作": ["写作", "文章", "写稿", "复盘", "博客", "笔记"],
    "开会": ["开会", "会议", "评审", "站会", "同步会"],
    "学习": ["学习", "网课", "刷题", "精读", "背单词", "阅读"],
    "跳舞": ["跳舞", "舞蹈", "练舞"],
}


def _safe_json(raw: Any, default: Any) -> Any:
    if isinstance(raw, (dict, list)):
        return raw
    try:
        v = json.loads(raw or "")
        return v if v is not None else default
    except Exception:
        return default


def _hm_to_min(hm: str) -> Optional[int]:
    m = re.match(r"^(\d{1,2}):(\d{2})$", str(hm or "").strip())
    if not m:
        return None
    h, mn = int(m.group(1)), int(m.group(2))
    if not (0 <= h <= 23 and 0 <= mn <= 59):
        return None
    return h * 60 + mn


def _min_to_hm(total: int) -> str:
    total = max(0, min(23 * 60 + 59, int(total)))
    return f"{total // 60:02d}:{total % 60:02d}"


def _expand_keywords(subject: str) -> List[str]:
    clean = re.sub(r"^(去|做|上|进行|参加|练)", "", str(subject or "").strip()).strip()[:12]
    if not clean:
        return []
    out = [clean]
    for canon, syns in _KEYWORD_SYNONYMS.items():
        if canon in clean or any(s in clean for s in syns):
            for s in syns:
                if s not in out:
                    out.append(s)
    return out[:8]


def _serialize_memory(row: Dict[str, Any]) -> Dict[str, Any]:
    d = dict(row)
    d["trigger_tags"] = _safe_json(d.pop("trigger_tags_json", "[]"), [])
    d["structured_rule"] = _safe_json(d.pop("structured_rule_json", "{}"), {})
    d["is_active"] = bool(d.get("is_active", 1))
    d["category_label"] = CATEGORY_CN.get(d.get("category", "general"), "通用偏好")
    return d


def list_memories(*, scope: Optional[str] = None, active_only: bool = False) -> List[Dict[str, Any]]:
    clauses = ["deleted_at = ''"]
    params: List[Any] = []
    if active_only:
        clauses.append("is_active = 1")
    if scope in ("schedule", "plan"):
        clauses.append("(scope = 'all' OR scope = ?)")
        params.append(scope)
    where = "WHERE " + " AND ".join(clauses)
    with _db_mod.db.session() as conn:
        rows = conn.execute(
            f"SELECT * FROM user_memories {where} ORDER BY is_active DESC, hit_count DESC, updated_at DESC",
            params,
        ).fetchall()
    return [_serialize_memory(r) for r in rows]


def create_memory(
    *,
    rule_text: str,
    category: str = "general",
    scope: str = "all",
    trigger_tags: Optional[List[str]] = None,
    structured_rule: Optional[Dict[str, Any]] = None,
    source_type: str = "manual",
    source_text: str = "",
) -> Tuple[Dict[str, Any], str]:
    """Create or conflict-update a long-term memory. Returns (memory_dict, action: 'created'|'updated'|'unchanged')."""
    clean_rule = str(rule_text or "").strip()[:120]
    if not clean_rule:
        raise ValueError("习惯规则内容不能为空。")
    cat = category if category in MEMORY_CATEGORIES else "general"
    scp = scope if scope in MEMORY_SCOPES else "all"
    src = source_type if source_type in ("auto", "history_bootstrap", "manual") else "manual"
    tags = [str(t).strip()[:16] for t in (trigger_tags or []) if str(t).strip()][:8]
    srule = dict(structured_rule) if isinstance(structured_rule, dict) else {}
    # Auto-infer structured_rule for manually typed rules when caller leaves structured_rule empty
    if not srule:
        probe_txt = re.sub(r"[「」『』\"'“”]", "", clean_rule)
        inferred = parse_memory_candidates_from_text(probe_txt, require_long_term_cue=False)
        if inferred:
            best_inf = next((c for c in inferred if c.get("category") == cat), inferred[0])
            if isinstance(best_inf.get("structured_rule"), dict) and best_inf["structured_rule"]:
                srule = dict(best_inf["structured_rule"])
            if not tags and best_inf.get("trigger_tags"):
                tags = [str(t).strip()[:16] for t in best_inf["trigger_tags"] if str(t).strip()][:8]
    now = utc_now_iso()

    with _db_mod.db.session() as conn:
        existing_rows = [
            _serialize_memory(r)
            for r in conn.execute("SELECT * FROM user_memories WHERE deleted_at = ''").fetchall()
        ]
        # 1. Exact duplicate check
        for ex in existing_rows:
            if ex["rule_text"] == clean_rule:
                return ex, "unchanged"

        # 2. Conflict / Supersede detection (same category + overlapping primary tag/keyword)
        conflict_target = None
        new_kw = set(tags) | set(srule.get("match_keywords") or [])
        for ex in existing_rows:
            if ex["category"] != cat:
                continue
            ex_kw = set(ex.get("trigger_tags") or []) | set((ex.get("structured_rule") or {}).get("match_keywords") or [])
            if new_kw and ex_kw and (new_kw & ex_kw):
                conflict_target = ex
                break
            if cat == "energy_window" and srule.get("avoid_after") and (ex.get("structured_rule") or {}).get("avoid_after"):
                conflict_target = ex
                break

        if conflict_target:
            merged_tags = list(dict.fromkeys(tags or conflict_target.get("trigger_tags") or []))[:8]
            conn.execute(
                """
                UPDATE user_memories
                SET rule_text = ?, scope = ?, trigger_tags_json = ?, structured_rule_json = ?,
                    source_type = ?, source_text = ?, is_active = 1, updated_at = ?
                WHERE id = ?
                """,
                (
                    clean_rule,
                    scp,
                    json.dumps(merged_tags, ensure_ascii=False),
                    json.dumps(srule, ensure_ascii=False),
                    src,
                    str(source_text or "")[:240],
                    now,
                    conflict_target["id"],
                ),
            )
            updated = conn.execute("SELECT * FROM user_memories WHERE id = ?", (conflict_target["id"],)).fetchone()
            return _serialize_memory(updated), "updated"

        mid = new_id("mem")
        conn.execute(
            """
            INSERT INTO user_memories (
                id, category, scope, trigger_tags_json, rule_text, structured_rule_json,
                source_type, source_text, is_active, hit_count, last_used_at, deleted_at, created_at, updated_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, 0, '', '', ?, ?)
            """,
            (
                mid,
                cat,
                scp,
                json.dumps(tags, ensure_ascii=False),
                clean_rule,
                json.dumps(srule, ensure_ascii=False),
                src,
                str(source_text or "")[:240],
                now,
                now,
            ),
        )
        row = conn.execute("SELECT * FROM user_memories WHERE id = ?", (mid,)).fetchone()
    return _serialize_memory(row), "created"


def update_memory(
    memory_id: str,
    *,
    rule_text: Optional[str] = None,
    category: Optional[str] = None,
    scope: Optional[str] = None,
    trigger_tags: Optional[List[str]] = None,
    structured_rule: Optional[Dict[str, Any]] = None,
    is_active: Optional[bool] = None,
) -> Dict[str, Any]:
    now = utc_now_iso()
    with _db_mod.db.session() as conn:
        row = conn.execute("SELECT * FROM user_memories WHERE id = ? AND deleted_at = ''", (memory_id,)).fetchone()
        if not row:
            raise KeyError("未找到该条偏好记忆。")
        cur = _serialize_memory(row)
        next_rule = str(rule_text).strip()[:120] if rule_text is not None else cur["rule_text"]
        if not next_rule:
            raise ValueError("习惯规则内容不能为空。")
        next_cat = category if (category in MEMORY_CATEGORIES) else cur["category"]
        next_scope = scope if (scope in MEMORY_SCOPES) else cur["scope"]
        next_tags = [str(t).strip()[:16] for t in trigger_tags if str(t).strip()][:8] if trigger_tags is not None else cur["trigger_tags"]
        next_srule = structured_rule if isinstance(structured_rule, dict) else cur["structured_rule"]
        next_active = (1 if is_active else 0) if is_active is not None else (1 if cur["is_active"] else 0)
        conn.execute(
            """
            UPDATE user_memories
            SET rule_text = ?, category = ?, scope = ?, trigger_tags_json = ?,
                structured_rule_json = ?, is_active = ?, updated_at = ?
            WHERE id = ?
            """,
            (
                next_rule,
                next_cat,
                next_scope,
                json.dumps(next_tags, ensure_ascii=False),
                json.dumps(next_srule, ensure_ascii=False),
                next_active,
                now,
                memory_id,
            ),
        )
        updated = conn.execute("SELECT * FROM user_memories WHERE id = ?", (memory_id,)).fetchone()
    return _serialize_memory(updated)


def delete_memory(memory_id: str) -> bool:
    now = utc_now_iso()
    with _db_mod.db.session() as conn:
        cur = conn.execute(
            "UPDATE user_memories SET deleted_at = ?, is_active = 0, updated_at = ? WHERE id = ? AND deleted_at = ''",
            (now, now, memory_id),
        )
        return cur.rowcount > 0


def parse_memory_candidates_from_text(text: str, *, require_long_term_cue: bool = True) -> List[Dict[str, Any]]:
    """Deterministic zero-latency extractor for long-term user scheduling/planning preferences."""
    raw = str(text or "").strip()
    if not raw or len(raw) < 5:
        return []
    if require_long_term_cue and not any(cue in raw for cue in _LONG_TERM_CUES):
        return []

    candidates: List[Dict[str, Any]] = []
    segments = [s.strip() for s in re.split(r"[。！？!\n；;，,]+", raw) if s.strip()]

    for seg in segments:
        # Pattern 1: Round-trip / before+after buffer (e.g. "每次去健身来回都有15min路程", "健身前后各预留20分钟通勤")
        m_buf_both = re.search(
            r"(?:每次|通常|一般|固定)?(?:去|做|上|参加)?([\u4e00-\u9fa5A-Za-z]{2,8}?)(?:来回|往返|前后)(?:各|都|大约|大概|需要|要|有|预留|留出?){0,3}\s*(\d{1,3})\s*(?:min|mins|分钟|分|小时|h)",
            seg,
            re.IGNORECASE,
        )
        if m_buf_both:
            subj = re.sub(r"^(另外|而且|还有|平时|每次|通常|一般|固定|去|做|上|参加)+", "", m_buf_both.group(1)).strip()
            val = int(m_buf_both.group(2))
            if "小时" in m_buf_both.group(0) or re.search(r"\dh\b", m_buf_both.group(0), re.IGNORECASE):
                val *= 60
            mins = max(5, min(120, val))
            kws = _expand_keywords(subj)
            if subj and kws:
                candidates.append(
                    {
                        "category": "buffer",
                        "scope": "all",
                        "trigger_tags": [subj],
                        "rule_text": f"「{subj}」前后各预留 {mins} 分钟路程/准备缓冲",
                        "structured_rule": {"before_minutes": mins, "after_minutes": mins, "match_keywords": kws},
                        "source_text": seg,
                    }
                )
                continue

        # Pattern 1b: Single-side buffer (e.g. "开会前需要10分钟准备", "健身后留20分钟洗澡")
        m_buf_one = re.search(
            r"([\u4e00-\u9fa5A-Za-z]{2,8}?)(之前|前|之后|后)(?:需要|要|预留|留出?|休息|缓冲|准备|洗澡|整理)\s*(\d{1,3})\s*(?:min|mins|分钟|分)",
            seg,
            re.IGNORECASE,
        )
        if m_buf_one:
            subj = re.sub(r"^(每次|通常|一般|去|做|上)", "", m_buf_one.group(1)).strip()
            side = m_buf_one.group(2)
            mins = max(5, min(120, int(m_buf_one.group(3))))
            kws = _expand_keywords(subj)
            if subj and kws:
                before_m = mins if "前" in side else 0
                after_m = mins if "后" in side else 0
                side_txt = "前" if before_m else "后"
                candidates.append(
                    {
                        "category": "buffer",
                        "scope": "all",
                        "trigger_tags": [subj],
                        "rule_text": f"「{subj}」{side_txt}预留 {mins} 分钟缓冲",
                        "structured_rule": {"before_minutes": before_m, "after_minutes": after_m, "match_keywords": kws},
                        "source_text": seg,
                    }
                )
                continue

        # Pattern 2: Minimum continuous block duration (e.g. "画画每次至少需要1小时", "画画单次至少安排连续90分钟完整时间块")
        m_block = re.search(
            r"([\u4e00-\u9fa5A-Za-z]{2,8}?)(?:每次|单次)?(?:至少|最少)(?:需要|安排|连续|要){0,3}\s*(\d{1,3}(?:\.\d+)?)\s*(小时|h|分钟|min)",
            seg,
            re.IGNORECASE,
        )
        if m_block:
            subj = re.sub(r"^(每次|通常|一般|去|做)", "", m_block.group(1)).strip()
            num = float(m_block.group(2))
            unit = m_block.group(3).lower()
            mins = int(round(num * 60)) if unit in ("小时", "h") else int(round(num))
            mins = max(15, min(240, mins))
            kws = _expand_keywords(subj)
            if subj and kws:
                candidates.append(
                    {
                        "category": "block_rule",
                        "scope": "all",
                        "trigger_tags": [subj],
                        "rule_text": f"「{subj}」单次至少安排连续 {mins} 分钟完整时间块",
                        "structured_rule": {"min_duration_minutes": mins, "match_keywords": kws},
                        "source_text": seg,
                    }
                )
                continue

        # Pattern 3: Evening cutoff / energy window (e.g. "晚上10点后不要排高脑力任务", "21:30以后不排学习", "21:00后不安排高耗脑类任务")
        m_night = re.search(
            r"(?:晚上|晚间)?\s*(\d{1,2})(?::(\d{2}))?\s*(?:点|时)?\s*(?:以后|之后|后)(?:不要|不|别)(?:排|安排)([\u4e00-\u9fa5A-Za-z0-9]{2,12})",
            seg,
        )
        if m_night:
            hr = int(m_night.group(1))
            mn = int(m_night.group(2) or 0)
            if hr <= 11 and ("晚" in seg):
                hr += 12
            if 17 <= hr <= 23:
                hm = f"{hr:02d}:{mn:02d}"
                target = re.sub(r"(?:类?任务|事项|日程|[了啊吧呀嘛呢哦])+$", "", m_night.group(3).strip()).strip()
                if target:
                    candidates.append(
                        {
                            "category": "energy_window",
                            "scope": "all",
                            "trigger_tags": [target[:8]],
                            "rule_text": f"{hm} 后不安排「{target}」类任务",
                            "structured_rule": {"avoid_after": hm, "avoid_keywords": [target]},
                            "source_text": seg,
                        }
                    )
                    continue

        # Pattern 4: Generic recurring constraint (e.g. "周五晚上不排学习任务", "每周三晚上固定有舞蹈课")
        m_habit = re.search(
            r"((?:每?周[一二三四五六日天]|工作日|周末)(?:早上|上午|中午|下午|晚上|晚间)?[^\s，,]{2,20})",
            seg,
        )
        if m_habit and any(k in seg for k in ("固定", "不排", "不要排", "别排", "习惯", "优先")):
            rule_clean = seg[:72]
            candidates.append(
                {
                    "category": "habit_constraint",
                    "scope": "all",
                    "trigger_tags": [],
                    "rule_text": rule_clean,
                    "structured_rule": {},
                    "source_text": seg,
                }
            )

    return candidates


def extract_and_save_memories_from_text(text: str, *, source_type: str = "auto") -> List[Dict[str, Any]]:
    """Extract long-term preference memories from user text and upsert them into user_memories."""
    cands = parse_memory_candidates_from_text(text)
    saved: List[Dict[str, Any]] = []
    for c in cands:
        mem, action = create_memory(
            rule_text=c["rule_text"],
            category=c["category"],
            scope=c.get("scope", "all"),
            trigger_tags=c.get("trigger_tags") or [],
            structured_rule=c.get("structured_rule") or {},
            source_type=source_type,
            source_text=c.get("source_text") or text[:200],
        )
        if action in ("created", "updated"):
            mem_out = dict(mem)
            mem_out["action"] = action
            saved.append(mem_out)
    return saved


def bootstrap_memories_from_history(*, force: bool = False) -> Dict[str, Any]:
    """Scan existing user history (reschedule reasons, plan focuses, chat messages, completed task times)
    to automatically summarize initial long-term preferences for legacy users."""
    already = bool(_db_mod.db.get_setting("memories_history_bootstrapped", False))
    if already and not force:
        return {"ran": False, "created": [], "memories": list_memories()}

    created_items: List[Dict[str, Any]] = []
    texts_to_scan: List[str] = []

    with _db_mod.db.session() as conn:
        for r in conn.execute("SELECT situation FROM reschedule_events ORDER BY created_at DESC LIMIT 80").fetchall():
            if r["situation"]:
                texts_to_scan.append(str(r["situation"]))
        for r in conn.execute("SELECT user_focus FROM plan_drafts WHERE deleted_at = '' AND user_focus != '' ORDER BY created_at DESC LIMIT 50").fetchall():
            if r["user_focus"]:
                texts_to_scan.append(str(r["user_focus"]))
        for r in conn.execute("SELECT content FROM agent_messages WHERE role = 'user' ORDER BY created_at DESC LIMIT 120").fetchall():
            if r["content"]:
                texts_to_scan.append(str(r["content"]))

        # Behavioral time-of-day rhythm mining from completed tasks (needs >= 5 completed tasks with times)
        done_rows = conn.execute(
            """
            SELECT priority, start_time, duration_minutes
            FROM tasks
            WHERE deleted_at = '' AND status IN ('done', 'deferred_done') AND start_time != ''
            ORDER BY updated_at DESC
            LIMIT 120
            """
        ).fetchall()

    for txt in texts_to_scan:
        for item in extract_and_save_memories_from_text(txt, source_type="history_bootstrap"):
            created_items.append(item)

    if len(done_rows) >= 5:
        p0_slots: Counter[str] = Counter()
        for r in done_rows:
            mins = _hm_to_min(r["start_time"])
            if mins is None:
                continue
            bucket = "上午 (06:00–12:00)" if mins < 12 * 60 else "下午 (12:00–18:00)" if mins < 18 * 60 else "晚间 (18:00 后)"
            if r["priority"] == "P0":
                p0_slots[bucket] += 1
        if p0_slots:
            top_bucket, top_cnt = p0_slots.most_common(1)[0]
            if top_cnt >= 3:
                mem, act = create_memory(
                    rule_text=f"历史执行高峰：P0 高优任务优先排在{top_bucket}",
                    category="energy_window",
                    scope="all",
                    trigger_tags=["P0"],
                    structured_rule={"preferred_p0_window": top_bucket},
                    source_type="history_bootstrap",
                    source_text=f"从历史已完成 P0 日程统计（{top_cnt} 次）",
                )
                if act in ("created", "updated"):
                    mem_out = dict(mem)
                    mem_out["action"] = act
                    created_items.append(mem_out)

    _db_mod.db.set_setting("memories_history_bootstrapped", True)
    return {"ran": True, "created": created_items, "memories": list_memories()}


def get_memories_for_prompt(*, scope: str = "all", limit: int = 20) -> List[Dict[str, Any]]:
    """Return active memories for prompt injection and record usage metadata."""
    mems = list_memories(scope=scope, active_only=True)[:limit]
    if mems:
        now = utc_now_iso()
        ids = [m["id"] for m in mems]
        with _db_mod.db.session() as conn:
            for mid in ids:
                conn.execute(
                    "UPDATE user_memories SET hit_count = hit_count + 1, last_used_at = ? WHERE id = ?",
                    (now, mid),
                )
    return mems


def apply_memory_buffers_to_schedule(
    tasks: List[Dict[str, Any]],
    *,
    window_end: str = "22:30",
) -> Tuple[List[Dict[str, Any]], List[Dict[str, Any]]]:
    """Deterministically enforce structured buffer memories (e.g., 15m commute before/after gym)
    on a chronologically sorted list of scheduled tasks. Returns (adjusted_tasks, applied_memories)."""
    active_mems = list_memories(scope="schedule", active_only=True)
    buffer_mems = [m for m in active_mems if m.get("category") == "buffer" and isinstance(m.get("structured_rule"), dict)]
    if not buffer_mems or not tasks:
        return tasks, []

    end_limit = _hm_to_min(window_end) or (22 * 60 + 30)
    applied_map: Dict[str, Dict[str, Any]] = {}

    def _matched_buffer(task: Dict[str, Any]) -> Tuple[int, int, Optional[Dict[str, Any]]]:
        title = str(task.get("title") or "")
        desc = str(task.get("description") or "")
        hay = f"{title} {desc}"
        best_b, best_a, best_m = 0, 0, None
        for m in buffer_mems:
            sr = m.get("structured_rule") or {}
            kws = [str(k) for k in (sr.get("match_keywords") or m.get("trigger_tags") or []) if str(k).strip()]
            if any(k in hay for k in kws):
                b = int(sr.get("before_minutes") or 0)
                a = int(sr.get("after_minutes") or 0)
                if b > best_b or a > best_a:
                    best_b = max(best_b, b)
                    best_a = max(best_a, a)
                    best_m = m
        return best_b, best_a, best_m

    # Sort timed tasks chronologically
    timed = [dict(t) for t in tasks if _hm_to_min(t.get("start_time")) is not None and _hm_to_min(t.get("end_time")) is not None]
    untimed = [dict(t) for t in tasks if not (_hm_to_min(t.get("start_time")) is not None and _hm_to_min(t.get("end_time")) is not None)]
    timed.sort(key=lambda t: _hm_to_min(t["start_time"]) or 0)

    for idx in range(len(timed)):
        cur = timed[idx]
        cur_s = _hm_to_min(cur["start_time"]) or 0
        cur_e = _hm_to_min(cur["end_time"]) or (cur_s + int(cur.get("duration_minutes") or 30))
        b_need, a_need, mem = _matched_buffer(cur)
        if not mem:
            continue
        applied_map[mem["id"]] = mem

        # Ensure gap before cur if previous task ends too close and cur is movable
        if idx > 0 and b_need > 0 and not cur.get("is_locked"):
            prev_e = _hm_to_min(timed[idx - 1]["end_time"]) or 0
            min_start = prev_e + b_need
            if cur_s < min_start:
                dur = max(15, cur_e - cur_s)
                if min_start + dur <= end_limit:
                    cur["start_time"] = _min_to_hm(min_start)
                    cur["end_time"] = _min_to_hm(min_start + dur)
                    cur_s, cur_e = min_start, min_start + dur

        # Push subsequent movable tasks forward if they collide with cur's after-buffer
        if a_need > 0:
            cursor = cur_e + a_need
            for j in range(idx + 1, len(timed)):
                nxt = timed[j]
                if nxt.get("is_locked"):
                    break
                ns = _hm_to_min(nxt["start_time"]) or 0
                ne = _hm_to_min(nxt["end_time"]) or (ns + int(nxt.get("duration_minutes") or 30))
                if ns < cursor:
                    ndur = max(15, ne - ns)
                    if cursor + ndur <= end_limit:
                        nxt["start_time"] = _min_to_hm(cursor)
                        nxt["end_time"] = _min_to_hm(cursor + ndur)
                        cursor = cursor + ndur
                    else:
                        break
                else:
                    break

    # Record usage hits for applied memories
    if applied_map:
        now = utc_now_iso()
        with _db_mod.db.session() as conn:
            for mid in applied_map:
                conn.execute(
                    "UPDATE user_memories SET hit_count = hit_count + 1, last_used_at = ? WHERE id = ?",
                    (now, mid),
                )

    return timed + untimed, list(applied_map.values())
