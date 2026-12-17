from __future__ import annotations

import re
from typing import Any, Dict, List, Optional, Tuple

import backend.database as _db_mod
from backend.database import new_id, utc_now_iso


def record_discard_feedback(
    target_type: str,
    reason: str,
    target_id: str = "",
    target_title: str = "",
    level: str = "",
    period_key: str = "",
    context_summary: str = "",
    model_used: str = "",
) -> Dict[str, Any]:
    norm_type = "reschedule" if target_type == "reschedule" else "plan_draft"
    clean_reason = str(reason or "").strip()
    if not clean_reason:
        raise ValueError("废弃原因不能为空。")
    now = utc_now_iso()
    fid = new_id("dfb")
    with _db_mod.db.session() as conn:
        conn.execute(
            """
            INSERT INTO ai_discard_feedback (
                id, target_type, target_id, target_title, level, period_key,
                reason, context_summary, model_used, created_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                fid,
                norm_type,
                str(target_id or "")[:80],
                str(target_title or "")[:200],
                str(level or "")[:24],
                str(period_key or "")[:40],
                clean_reason[:1000],
                str(context_summary or "")[:400],
                str(model_used or "")[:120],
                now,
            ),
        )
        row = conn.execute("SELECT * FROM ai_discard_feedback WHERE id = ?", (fid,)).fetchone()
    return dict(row) if row else {"id": fid, "target_type": norm_type, "reason": clean_reason, "created_at": now}


def list_discard_feedback(target_type: Optional[str] = None, limit: int = 20) -> List[Dict[str, Any]]:
    lim = max(1, min(100, int(limit or 20)))
    with _db_mod.db.session() as conn:
        if target_type in ("plan_draft", "reschedule"):
            rows = conn.execute(
                """
                SELECT * FROM ai_discard_feedback
                WHERE target_type = ?
                ORDER BY created_at DESC
                LIMIT ?
                """,
                (target_type, lim),
            ).fetchall()
        else:
            rows = conn.execute(
                """
                SELECT * FROM ai_discard_feedback
                ORDER BY created_at DESC
                LIMIT ?
                """,
                (lim,),
            ).fetchall()
    return [dict(r) for r in rows]


def get_discard_feedback_for_prompt(target_type: Optional[str] = None, limit: int = 10) -> List[Dict[str, Any]]:
    rows = list_discard_feedback(target_type=target_type, limit=limit)
    out: List[Dict[str, Any]] = []
    for r in rows:
        out.append(
            {
                "type": r.get("target_type") or "",
                "period_key": r.get("period_key") or "",
                "title": r.get("target_title") or "",
                "discard_reason": r.get("reason") or "",
                "recorded_at": str(r.get("created_at") or "")[:10],
            }
        )
    return out


_FILLER_RE = re.compile(r"(不要|别|不能|请|以后|每次|总是|又|把|给|我|的|了|吧|啊|太|很|有点|方案|日程|安排|排程|计划)")


def _reason_signature_tokens(reason: str) -> set:
    s = re.sub(r"[\s，。！？、；：:,.!?\-\"“”'‘’()（）\[\]【】]+", "", str(reason or "").lower())
    s = _FILLER_RE.sub("", s)
    if len(s) < 2:
        s = re.sub(r"[\s，。！？、；：:,.!?]+", "", str(reason or "").lower())
    if len(s) <= 2:
        return {s} if s else set()
    return {s[i : i + 2] for i in range(len(s) - 1)}


def _reasons_similar(a: str, b: str) -> bool:
    sa = re.sub(r"[\s，。！？、；：:,.!?]+", "", str(a or "").lower())
    sb = re.sub(r"[\s，。！？、；：:,.!?]+", "", str(b or "").lower())
    if not sa or not sb:
        return False
    if sa == sb or (len(sa) >= 4 and sa in sb) or (len(sb) >= 4 and sb in sa):
        return True
    ta = _reason_signature_tokens(a)
    tb = _reason_signature_tokens(b)
    if not ta or not tb:
        return False
    inter = len(ta & tb)
    smaller = min(len(ta), len(tb))
    return (inter / max(1, smaller)) >= 0.45 and inter >= 2


def _infer_rule_candidate_from_reason(reason: str) -> Dict[str, Any]:
    """Turn a recurring discard reason into a structured user_memories candidate."""
    from backend.services.memory_service import parse_memory_candidates_from_text

    clean = str(reason or "").strip()
    cands = parse_memory_candidates_from_text(clean, require_long_term_cue=False)
    if cands:
        c = dict(cands[0])
        return {
            "category": c.get("category") or "general",
            "scope": c.get("scope") or "all",
            "rule_text": c.get("rule_text") or clean[:72],
            "trigger_tags": c.get("trigger_tags") or [],
            "structured_rule": c.get("structured_rule") or {},
        }

    # Check common evening/morning prohibition phrasing like "晚上别排健身" / "晚上不要安排学习"
    m_tod = re.search(
        r"(早上|上午|中午|下午|晚上|晚间)(?:不要|不|别)(?:排|安排)([\u4e00-\u9fa5A-Za-z0-9]{2,10})",
        clean,
    )
    if m_tod:
        tod = m_tod.group(1)
        subj = re.sub(r"(?:类?任务|事项|日程|[了啊吧呀嘛呢哦])+$", "", m_tod.group(2)).strip()
        if subj:
            slot_map = {
                "早上": ("06:00", "12:00"),
                "上午": ("06:00", "12:00"),
                "中午": ("12:00", "13:30"),
                "下午": ("13:30", "18:00"),
                "晚上": ("19:00", "23:59"),
                "晚间": ("19:00", "23:59"),
            }
            bs, be = slot_map.get(tod, ("19:00", "23:59"))
            return {
                "category": "habit_constraint",
                "scope": "all",
                "rule_text": f"{tod}不安排「{subj}」类任务",
                "trigger_tags": [subj],
                "structured_rule": {"blocked_start": bs, "blocked_end": be, "avoid_keywords": [subj]},
            }

    return {
        "category": "habit_constraint" if any(k in clean for k in ("晚上", "早上", "上午", "下午", "午休", "不排", "别排")) else "general",
        "scope": "all",
        "rule_text": clean[:68],
        "trigger_tags": [],
        "structured_rule": {},
    }


def list_promotion_candidates(min_hits: int = 2, limit: int = 5) -> List[Dict[str, Any]]:
    """Cluster recent discard reasons; when >= min_hits similar reasons appear and aren't yet saved as active
    user_memories, return lightweight confirmation candidates for one-click promotion.
    """
    from backend.services.memory_service import list_memories

    rows = list_discard_feedback(limit=60)
    if len(rows) < min_hits:
        return []

    active_mems = list_memories(scope="all", active_only=True)
    active_rule_texts = [str(m.get("rule_text") or "") for m in active_mems]

    clusters: List[List[Dict[str, Any]]] = []
    for r in rows:
        reason = str(r.get("reason") or "").strip()
        if len(reason) < 3:
            continue
        placed = False
        for cl in clusters:
            if _reasons_similar(reason, cl[0].get("reason") or ""):
                cl.append(r)
                placed = True
                break
        if not placed:
            clusters.append([r])

    suggestions: List[Dict[str, Any]] = []
    for cl in clusters:
        if len(cl) < min_hits:
            continue
        rep_reason = str(cl[0].get("reason") or "").strip()
        cand = _infer_rule_candidate_from_reason(rep_reason)
        rule_txt = cand["rule_text"]

        # Skip if already covered by an active long-term memory
        already_saved = any(
            _reasons_similar(rule_txt, ex) or _reasons_similar(rep_reason, ex)
            for ex in active_rule_texts
        )
        if already_saved:
            continue

        suggestions.append(
            {
                "cluster_key": re.sub(r"\s+", "", rep_reason)[:24],
                "hit_count": len(cl),
                "category": cand["category"],
                "scope": cand["scope"],
                "rule_text": rule_txt,
                "trigger_tags": cand["trigger_tags"],
                "structured_rule": cand["structured_rule"],
                "sample_reasons": [str(x.get("reason") or "").strip() for x in cl[:3]],
            }
        )

    suggestions.sort(key=lambda x: x["hit_count"], reverse=True)
    return suggestions[:limit]


def detect_promotion_candidate(latest_reason: str = "") -> Optional[Dict[str, Any]]:
    """Return the best matching promotion candidate triggered by `latest_reason` (if hit_count >= 2)."""
    cands = list_promotion_candidates(min_hits=2, limit=8)
    if not cands:
        return None
    if latest_reason:
        for c in cands:
            if any(_reasons_similar(latest_reason, sr) for sr in c.get("sample_reasons") or []):
                return c
    return None
