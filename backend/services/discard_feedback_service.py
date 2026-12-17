from __future__ import annotations

from typing import Any, Dict, List, Optional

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
