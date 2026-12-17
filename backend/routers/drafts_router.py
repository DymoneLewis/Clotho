from __future__ import annotations

from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field

from backend.auth import require_auth
from backend.routers.router_helpers import spawn_background_task
from backend import database as _db_mod
from backend.database import new_id, utc_now_iso
from backend.routers.router_helpers import spawn_background_task, try_notion
from backend.services.llm_router import LLMError
from backend.services.notion_sync import notion_sync
from backend.services.sop_engine import get_local_now, next_period_key, sop_engine
from backend.services.trash_service import trash_service

router = APIRouter(prefix="/api", tags=["drafts"], dependencies=[Depends(require_auth)])


# ---------- Plan Drafts (Review & Comment Iteration) ----------
class DraftGenerateRequest(BaseModel):
    level: str = Field(..., pattern="^(year|month|week|day)$")
    period_key: Optional[str] = None
    user_focus: str = ""
    pacing_mode: str = Field(default="normal", pattern="^(hardcore|normal|relaxed)$")
    priority_keywords: List[str] = Field(default_factory=list)
    provider_id: Optional[str] = None


class DraftApproveRequest(BaseModel):
    selected_mode: Optional[str] = Field(default=None, pattern="^(hardcore|normal|relaxed)$")


class DraftCommentCreate(BaseModel):
    content: str = Field(..., min_length=1, max_length=2000)


class DraftReviseRequest(BaseModel):
    comment: Optional[str] = None
    provider_id: Optional[str] = None


@router.get("/drafts")
def list_drafts(level: Optional[str] = None, status: Optional[str] = None):
    clauses = ["deleted_at = ''"]
    params: List[Any] = []
    if level:
        clauses.append("level = ?")
        params.append(level)
    if status:
        clauses.append("status = ?")
        params.append(status)
    where = f"WHERE {' AND '.join(clauses)}" if clauses else ""
    with _db_mod.db.session() as conn:
        rows = conn.execute(f"SELECT * FROM plan_drafts {where} ORDER BY updated_at DESC", params).fetchall()
    return {"drafts": [dict(r) for r in rows]}


@router.get("/drafts/jobs")
def list_draft_jobs():
    with _db_mod.db.session() as conn:
        rows = [
            dict(r)
            for r in conn.execute(
                """
                SELECT * FROM plan_drafts
                WHERE deleted_at = '' AND (gen_status IN ('pending', 'running', 'failed') OR status = 'draft')
                ORDER BY CASE WHEN gen_status IN ('pending', 'running') THEN 0 ELSE 1 END, updated_at DESC
                LIMIT 15
                """
            ).fetchall()
        ]
    active_count = sum(1 for r in rows if r.get("gen_status") in ("pending", "running"))
    return {"jobs": rows, "active_count": active_count}


@router.post("/drafts/generate")
async def generate_draft(payload: DraftGenerateRequest):
    try:
        detail = await sop_engine.generate_plan_draft(
            level=payload.level,
            period_key=payload.period_key,
            user_focus=payload.user_focus,
            provider_id=payload.provider_id,
            pacing_mode=payload.pacing_mode,
            priority_keywords=payload.priority_keywords,
        )
    except (LLMError, ValueError) as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    warning = await try_notion(notion_sync.sync_draft(detail["id"]))
    return {"draft": detail, "notion_warning": warning}


@router.post("/drafts/generate-async")
async def generate_draft_async(payload: DraftGenerateRequest):
    tz_name = _db_mod.db.get_setting("timezone", "Asia/Shanghai")
    now = get_local_now(tz_name)
    resolved_period = (payload.period_key or "").strip() or next_period_key(payload.level, now)
    level_cn = {"year": "年度", "month": "月度", "week": "周度", "day": "每日"}[payload.level]
    placeholder_title = f"{resolved_period} {level_cn}计划草案"

    now_iso = utc_now_iso()
    draft_id = new_id("drf")
    with _db_mod.db.session() as conn:
        conn.execute(
            """
            INSERT INTO plan_drafts (
                id, title, level, period_key, status, current_version,
                gen_status, gen_step, gen_progress, gen_error, user_focus,
                notion_page_id, created_at, updated_at
            )
            VALUES (?, ?, ?, ?, 'draft', 0, 'pending', '已创建草案任务，正在汇总当期 OKR 与当前进度…', 10, '', ?, '', ?, ?)
            """,
            (draft_id, placeholder_title, payload.level, resolved_period, payload.user_focus.strip(), now_iso, now_iso),
        )

    spawn_background_task(
        sop_engine.run_draft_generation_job(
            draft_id=draft_id,
            level=payload.level,
            period_key=resolved_period,
            user_focus=payload.user_focus.strip(),
            provider_id=payload.provider_id,
            pacing_mode=payload.pacing_mode,
            priority_keywords=payload.priority_keywords,
        )
    )

    return {"ok": True, "draft": sop_engine.get_draft_detail(draft_id)}


@router.get("/drafts/{draft_id}")
def get_draft(draft_id: str):
    detail = sop_engine.get_draft_detail(draft_id)
    if not detail:
        raise HTTPException(status_code=404, detail="未找到计划草案。")
    return {"draft": detail}


@router.post("/drafts/{draft_id}/retry")
async def retry_draft_generation(draft_id: str):
    draft = sop_engine.get_draft_detail(draft_id)
    if not draft:
        raise HTTPException(status_code=404, detail="未找到计划草案。")
    with _db_mod.db.session() as conn:
        conn.execute(
            """
            UPDATE plan_drafts
            SET gen_status = 'pending', gen_progress = 10,
                gen_step = '已重新加入队列，正在汇总当月/当周 OKR 与当前进度…',
                gen_error = '', updated_at = ?
            WHERE id = ?
            """,
            (utc_now_iso(), draft_id),
        )
    spawn_background_task(
        sop_engine.run_draft_generation_job(
            draft_id=draft_id,
            level=draft["level"],
            period_key=draft["period_key"],
            user_focus=draft.get("user_focus", ""),
        )
    )
    return {"ok": True, "draft": sop_engine.get_draft_detail(draft_id)}


@router.post("/drafts/{draft_id}/revise-async")
async def revise_draft_async(draft_id: str, payload: DraftReviseRequest):
    draft = sop_engine.get_draft_detail(draft_id)
    if not draft:
        raise HTTPException(status_code=404, detail="未找到计划草案。")
    if draft.get("status") == "approved":
        raise HTTPException(status_code=400, detail="该计划草案已采纳入库，不再支持评论或修订。")
    if not draft.get("latest_version"):
        raise HTTPException(status_code=400, detail="草案尚未生成初始版本，无法修订。")

    now_iso = utc_now_iso()
    if payload.comment and payload.comment.strip():
        with _db_mod.db.session() as conn:
            conn.execute(
                """
                INSERT INTO draft_comments (id, draft_id, version, author, content, resolved, created_at)
                VALUES (?, ?, ?, 'user', ?, 0, ?)
                """,
                (new_id("cmt"), draft_id, draft["current_version"], payload.comment.strip(), now_iso),
            )
        draft = sop_engine.get_draft_detail(draft_id)

    unresolved = [c for c in draft["comments"] if not c["resolved"]]
    if not unresolved:
        raise HTTPException(status_code=400, detail="请先添加至少一条调整建议，再让 AI 修订。")

    with _db_mod.db.session() as conn:
        conn.execute(
            """
            UPDATE plan_drafts
            SET gen_status = 'pending', gen_progress = 15,
                gen_step = '已收到你的调整意见，正在后台启动 AI 修订新版…',
                gen_error = '', updated_at = ?
            WHERE id = ?
            """,
            (now_iso, draft_id),
        )

    spawn_background_task(
        sop_engine.run_draft_revision_job(draft_id=draft_id, provider_id=payload.provider_id)
    )
    return {"ok": True, "draft": sop_engine.get_draft_detail(draft_id)}


@router.post("/drafts/{draft_id}/comments")
def add_draft_comment(draft_id: str, payload: DraftCommentCreate):
    draft = sop_engine.get_draft_detail(draft_id)
    if not draft:
        raise HTTPException(status_code=404, detail="未找到计划草案。")
    if draft.get("status") == "approved":
        raise HTTPException(status_code=400, detail="该计划草案已采纳入库，不再支持添加评论。")
    with _db_mod.db.session() as conn:
        conn.execute(
            """
            INSERT INTO draft_comments (id, draft_id, version, author, content, resolved, created_at)
            VALUES (?, ?, ?, 'user', ?, 0, ?)
            """,
            (new_id("cmt"), draft_id, draft["current_version"], payload.content.strip(), utc_now_iso()),
        )
    return {"draft": sop_engine.get_draft_detail(draft_id)}


@router.post("/drafts/{draft_id}/revise")
async def revise_draft(draft_id: str, payload: DraftReviseRequest):
    try:
        detail = await sop_engine.revise_plan_draft(
            draft_id=draft_id,
            new_comment=payload.comment,
            provider_id=payload.provider_id,
        )
    except (LLMError, ValueError) as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    warning = await try_notion(notion_sync.sync_draft(draft_id))
    return {"draft": detail, "notion_warning": warning}


@router.post("/drafts/{draft_id}/approve")
async def approve_draft(draft_id: str, payload: Optional[DraftApproveRequest] = None):
    try:
        sel_mode = payload.selected_mode if payload else None
        result = sop_engine.approve_plan_draft(draft_id, selected_mode=sel_mode)
    except ValueError as exc:
        code = 400 if "已采纳" in str(exc) else 404
        raise HTTPException(status_code=code, detail=str(exc))

    warnings: List[str] = []
    cfg = notion_sync.get_config(include_token=False)
    if cfg["enabled"] and cfg["auto_sync"]:
        try:
            await notion_sync.sync_draft(draft_id)
            for g in result["created_goals"]:
                await notion_sync.sync_goal(g["id"])
            for t in result["created_tasks"]:
                await notion_sync.sync_task(t["id"])
        except Exception as exc:
            warnings.append(str(exc))

    result["notion_warnings"] = warnings
    return result


class DiscardReasonRequest(BaseModel):
    reason: str = Field(..., min_length=1, max_length=1000)


@router.post("/drafts/{draft_id}/discard")
def discard_draft_with_reason(draft_id: str, payload: DiscardReasonRequest):
    from backend.services.discard_feedback_service import detect_promotion_candidate, record_discard_feedback

    reason = (payload.reason or "").strip()
    if not reason:
        raise HTTPException(status_code=400, detail="请填写废弃原因，以便后续 AI 生成计划时参考改进。")

    now = utc_now_iso()
    with _db_mod.db.session() as conn:
        row = conn.execute(
            "SELECT id, title, level, period_key, user_focus FROM plan_drafts WHERE id = ? AND deleted_at = ''",
            (draft_id,),
        ).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="未找到计划草案。")
        ver = conn.execute(
            "SELECT summary, model_used FROM draft_versions WHERE draft_id = ? ORDER BY version DESC LIMIT 1",
            (draft_id,),
        ).fetchone()
        conn.execute(
            "UPDATE plan_drafts SET deleted_at = ?, discard_reason = ?, updated_at = ? WHERE id = ?",
            (now, reason, now, draft_id),
        )

    fb = record_discard_feedback(
        target_type="plan_draft",
        reason=reason,
        target_id=draft_id,
        target_title=str(row["title"] or ""),
        level=str(row["level"] or ""),
        period_key=str(row["period_key"] or ""),
        context_summary=str((ver["summary"] if ver else "") or row["user_focus"] or "")[:360],
        model_used=str((ver["model_used"] if ver else "") or ""),
    )
    promo = detect_promotion_candidate(reason)
    return {
        "ok": True,
        "deprecated": True,
        "retention_days": trash_service.get_retention_days(),
        "feedback": fb,
        "promotion_suggestion": promo,
    }


@router.delete("/drafts/{draft_id}")
def delete_draft(draft_id: str, reason: Optional[str] = Query(default=None)):
    now = utc_now_iso()
    clean_reason = (reason or "").strip()
    with _db_mod.db.session() as conn:
        row = conn.execute(
            "SELECT id, title, level, period_key, user_focus FROM plan_drafts WHERE id = ? AND deleted_at = ''",
            (draft_id,),
        ).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="未找到计划草案。")
        ver = conn.execute(
            "SELECT summary, model_used FROM draft_versions WHERE draft_id = ? ORDER BY version DESC LIMIT 1",
            (draft_id,),
        ).fetchone()
        conn.execute(
            "UPDATE plan_drafts SET deleted_at = ?, discard_reason = ?, updated_at = ? WHERE id = ?",
            (now, clean_reason, now, draft_id),
        )
    fb = None
    if clean_reason:
        from backend.services.discard_feedback_service import detect_promotion_candidate, record_discard_feedback
        fb = record_discard_feedback(
            target_type="plan_draft",
            reason=clean_reason,
            target_id=draft_id,
            target_title=str(row["title"] or ""),
            level=str(row["level"] or ""),
            period_key=str(row["period_key"] or ""),
            context_summary=str((ver["summary"] if ver else "") or row["user_focus"] or "")[:360],
            model_used=str((ver["model_used"] if ver else "") or ""),
        )
    return {"ok": True, "deprecated": True, "retention_days": trash_service.get_retention_days(), "feedback": fb}


