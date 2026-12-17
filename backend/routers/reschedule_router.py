from __future__ import annotations

from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field

from backend.auth import require_auth
from backend.routers.router_helpers import spawn_background_task
from backend import database as _db_mod
from backend.database import new_id, utc_now_iso
from backend.routers.router_helpers import spawn_background_task
from backend.services.llm_router import LLMError
from backend.services.notion_sync import notion_sync
from backend.services.sop_engine import get_local_now, sop_engine
from backend.services.trash_service import trash_service

router = APIRouter(prefix="/api", tags=["reschedule"], dependencies=[Depends(require_auth)])


# ---------- Deprecated Items / Trash Bin (Soft Delete, Restore, Retention) ----------
class TrashItemAction(BaseModel):
    entity_type: str = Field(..., pattern="^(task|goal|draft|review|tag)$")
    id: str = Field(..., min_length=1)


class TrashPurgeRequest(BaseModel):
    entity_type: Optional[str] = Field(default=None, pattern="^(task|goal|draft|review|tag)$")
    id: Optional[str] = None
    purge_all: bool = False


class TrashSettingsUpdate(BaseModel):
    retention_days: int = Field(..., ge=1, le=90)


@router.get("/trash")
def list_trash_items(entity_type: Optional[str] = None):
    if entity_type and entity_type not in ("task", "goal", "draft", "review", "tag"):
        raise HTTPException(status_code=400, detail="不支持的类型过滤。")
    return trash_service.list_trash(entity_type=entity_type)


@router.get("/trash/{entity_type}/{entity_id}")
def get_trash_item_detail(entity_type: str, entity_id: str):
    if entity_type not in ("task", "goal", "draft", "review", "tag"):
        raise HTTPException(status_code=400, detail="不支持的类型。")
    try:
        return trash_service.get_item_detail(entity_type, entity_id)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc.args[0]))
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.post("/trash/restore")
def restore_trash_item(payload: TrashItemAction):
    try:
        return trash_service.restore_item(payload.entity_type, payload.id)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc.args[0]))
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.post("/trash/purge")
def purge_trash_items(payload: TrashPurgeRequest):
    if payload.purge_all:
        count = trash_service.purge_all()
        return {"ok": True, "purged_count": count}
    if not payload.entity_type or not payload.id:
        raise HTTPException(status_code=400, detail="请指定要彻底删除的废弃项，或设置 purge_all=true。")
    try:
        return trash_service.purge_item(payload.entity_type, payload.id)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc.args[0]))
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.get("/trash/settings")
def get_trash_settings():
    return {"retention_days": trash_service.get_retention_days()}


@router.put("/trash/settings")
def update_trash_settings(payload: TrashSettingsUpdate):
    days = trash_service.set_retention_days(payload.retention_days)
    purged = trash_service.purge_expired_for_current_user()
    return {"ok": True, "retention_days": days, "purged_expired": purged}


# ---------- Dynamic Rescheduling ----------
class RescheduleProposeRequest(BaseModel):
    situation: str = Field(..., min_length=1, max_length=1000)
    target_date: Optional[str] = None
    new_start_time: Optional[str] = None
    work_end_time: Optional[str] = None
    provider_id: Optional[str] = None


class RescheduleApplyRequest(BaseModel):
    after_tasks: List[Dict[str, Any]] = Field(default_factory=list)
    deferred_tasks: List[Dict[str, Any]] = Field(default_factory=list)
    new_tasks: List[Dict[str, Any]] = Field(default_factory=list)
    deleted_tasks: List[Dict[str, Any]] = Field(default_factory=list)
    job_id: Optional[str] = None
    target_date: Optional[str] = None
    situation: Optional[str] = None
    window_start: Optional[str] = None
    window_end: Optional[str] = None
    model_used: Optional[str] = None


@router.post("/reschedule/propose")
async def propose_reschedule(payload: RescheduleProposeRequest):
    try:
        proposal = await sop_engine.propose_reschedule(
            situation=payload.situation,
            target_date=payload.target_date,
            new_start_time=payload.new_start_time,
            work_end_time=payload.work_end_time,
            provider_id=payload.provider_id,
        )
        return {"proposal": proposal}
    except (LLMError, ValueError) as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.post("/reschedule/propose-async")
async def propose_reschedule_async(payload: RescheduleProposeRequest):
    tz_name = _db_mod.db.get_setting("timezone", "Asia/Shanghai")
    now = get_local_now(tz_name)
    target_date = (payload.target_date or "").strip() or now.strftime("%Y-%m-%d")
    new_start = (payload.new_start_time or "").strip()
    work_end = (payload.work_end_time or "").strip()
    now_iso = utc_now_iso()
    jid = new_id("rsc")

    with _db_mod.db.session() as conn:
        conn.execute(
            """
            INSERT INTO reschedule_jobs (
                id, target_date, situation, new_start_time, work_end_time,
                status, progress, step, error, model_used, proposal_json, applied_at, created_at, updated_at
            )
            VALUES (?, ?, ?, ?, ?, 'pending', 10, '已加入后台重排队列，准备分析当日日程…', '', '', '{}', '', ?, ?)
            """,
            (jid, target_date, payload.situation.strip(), new_start, work_end, now_iso, now_iso),
        )

    spawn_background_task(
        sop_engine.run_reschedule_job(
            job_id=jid,
            situation=payload.situation.strip(),
            target_date=target_date,
            new_start_time=new_start or None,
            work_end_time=work_end or None,
            provider_id=payload.provider_id,
        )
    )
    return {"ok": True, "job": sop_engine.get_reschedule_job(jid)}


@router.get("/reschedule/jobs")
def list_reschedule_jobs(target_date: Optional[str] = None, limit: int = Query(default=20, ge=1, le=50)):
    jobs = sop_engine.list_reschedule_jobs(target_date=target_date, limit=limit)
    active_count = sum(1 for j in jobs if j.get("status") in ("pending", "running"))
    return {"jobs": jobs, "active_count": active_count}


@router.get("/reschedule/jobs/{job_id}")
def get_reschedule_job(job_id: str):
    job = sop_engine.get_reschedule_job(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="未找到该重排任务。")
    return {"job": job}


class RescheduleDiscardRequest(BaseModel):
    reason: str = Field(..., min_length=1, max_length=1000)
    job_id: str = ""
    target_date: str = ""
    situation: str = ""
    model_used: str = ""


@router.post("/reschedule/jobs/{job_id}/discard")
def discard_reschedule_job(job_id: str, payload: RescheduleDiscardRequest):
    from backend.services.discard_feedback_service import detect_promotion_candidate, record_discard_feedback

    reason = (payload.reason or "").strip()
    if not reason:
        raise HTTPException(status_code=400, detail="请填写废弃原因，以便后续 AI 重排日程时参考改进。")
    now = utc_now_iso()
    with _db_mod.db.session() as conn:
        row = conn.execute(
            "SELECT id, target_date, situation, model_used FROM reschedule_jobs WHERE id = ? AND deleted_at = ''",
            (job_id,),
        ).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="未找到该重排任务。")
        conn.execute(
            "UPDATE reschedule_jobs SET deleted_at = ?, discard_reason = ?, updated_at = ? WHERE id = ?",
            (now, reason, now, job_id),
        )
    fb = record_discard_feedback(
        target_type="reschedule",
        reason=reason,
        target_id=job_id,
        target_title=f"{row['target_date']} 重排方案",
        level="day",
        period_key=str(row["target_date"] or ""),
        context_summary=str(row["situation"] or "")[:360],
        model_used=str(row["model_used"] or ""),
    )
    promo = detect_promotion_candidate(reason)
    return {"ok": True, "discarded": True, "feedback": fb, "promotion_suggestion": promo}


@router.post("/reschedule/discard")
def discard_reschedule_proposal(payload: RescheduleDiscardRequest):
    from backend.services.discard_feedback_service import detect_promotion_candidate, record_discard_feedback

    reason = (payload.reason or "").strip()
    if not reason:
        raise HTTPException(status_code=400, detail="请填写废弃原因，以便后续 AI 重排日程时参考改进。")
    jid = (payload.job_id or "").strip()
    now = utc_now_iso()
    tdate = (payload.target_date or "").strip()
    sit = (payload.situation or "").strip()
    mused = (payload.model_used or "").strip()
    if jid:
        with _db_mod.db.session() as conn:
            row = conn.execute(
                "SELECT id, target_date, situation, model_used FROM reschedule_jobs WHERE id = ?",
                (jid,),
            ).fetchone()
            if row:
                tdate = tdate or str(row["target_date"] or "")
                sit = sit or str(row["situation"] or "")
                mused = mused or str(row["model_used"] or "")
                conn.execute(
                    "UPDATE reschedule_jobs SET deleted_at = ?, discard_reason = ?, updated_at = ? WHERE id = ?",
                    (now, reason, now, jid),
                )
    fb = record_discard_feedback(
        target_type="reschedule",
        reason=reason,
        target_id=jid,
        target_title=f"{tdate or '今日'} 重排方案",
        level="day",
        period_key=tdate,
        context_summary=sit[:360],
        model_used=mused,
    )
    promo = detect_promotion_candidate(reason)
    return {"ok": True, "discarded": True, "feedback": fb, "promotion_suggestion": promo}


class GenericDiscardFeedbackRequest(BaseModel):
    target_type: str = Field(..., pattern="^(plan_draft|reschedule)$")
    reason: str = Field(..., min_length=1, max_length=1000)
    target_id: str = ""
    target_title: str = ""
    level: str = ""
    period_key: str = ""
    context_summary: str = ""
    model_used: str = ""


@router.post("/ai/discard-feedback")
def create_ai_discard_feedback(payload: GenericDiscardFeedbackRequest):
    from backend.services.discard_feedback_service import detect_promotion_candidate, record_discard_feedback

    reason = (payload.reason or "").strip()
    if not reason:
        raise HTTPException(status_code=400, detail="请填写废弃原因。")
    fb = record_discard_feedback(
        target_type=payload.target_type,
        reason=reason,
        target_id=payload.target_id,
        target_title=payload.target_title,
        level=payload.level,
        period_key=payload.period_key,
        context_summary=payload.context_summary,
        model_used=payload.model_used,
    )
    promo = detect_promotion_candidate(reason)
    return {"ok": True, "feedback": fb, "promotion_suggestion": promo}


@router.get("/ai/discard-feedback/suggestions")
def get_discard_promotion_suggestions(min_hits: int = Query(default=2, ge=2, le=10)):
    from backend.services.discard_feedback_service import list_promotion_candidates
    return {"suggestions": list_promotion_candidates(min_hits=min_hits)}


@router.get("/ai/discard-feedback")
def get_ai_discard_feedback(
    target_type: Optional[str] = Query(default=None),
    limit: int = Query(default=20, ge=1, le=100),
):
    from backend.services.discard_feedback_service import list_discard_feedback

    return {"feedback": list_discard_feedback(target_type=target_type, limit=limit)}


@router.delete("/reschedule/jobs/{job_id}")
def delete_reschedule_job(job_id: str):
    with _db_mod.db.session() as conn:
        cur = conn.execute("DELETE FROM reschedule_jobs WHERE id = ?", (job_id,))
        if cur.rowcount == 0:
            raise HTTPException(status_code=404, detail="未找到该重排任务。")
    return {"ok": True}


@router.get("/reschedule/events")
def list_reschedule_events(
    start_date: Optional[str] = None,
    end_date: Optional[str] = None,
    limit: int = Query(default=30, ge=1, le=200),
):
    analytics = sop_engine.get_reschedule_analytics(start_date=start_date, end_date=end_date, limit=limit)
    return {"analytics": analytics}


@router.post("/reschedule/apply")
async def apply_reschedule(payload: RescheduleApplyRequest):
    for dt in payload.deleted_tasks or []:
        if not str(dt.get("delete_reason") or "").strip():
            raise HTTPException(
                status_code=400,
                detail=f"删除日程「{dt.get('title') or '未命名'}」时必须填写删除原因。",
            )

    deleted_notion_ids: List[str] = []
    del_task_ids = [str(dt.get("id") or "").strip() for dt in (payload.deleted_tasks or []) if dt.get("id")]
    if del_task_ids:
        with _db_mod.db.session() as conn:
            ph = ",".join("?" for _ in del_task_ids)
            for r in conn.execute(f"SELECT notion_page_id FROM tasks WHERE id IN ({ph})", del_task_ids).fetchall():
                if r["notion_page_id"]:
                    deleted_notion_ids.append(r["notion_page_id"])

    affected_ids = sop_engine.apply_reschedule(
        payload.after_tasks,
        payload.deferred_tasks,
        payload.new_tasks,
        deleted_tasks=payload.deleted_tasks,
        job_id=payload.job_id,
        target_date=payload.target_date,
        situation=payload.situation,
        window_start=payload.window_start,
        window_end=payload.window_end,
        model_used=payload.model_used,
    )
    warnings: List[str] = []
    synced_count = 0
    cfg = notion_sync.get_config(include_token=False)
    if cfg["enabled"]:
        for tid in affected_ids:
            try:
                page_id = await notion_sync.sync_task(tid)
                if page_id:
                    synced_count += 1
            except Exception as exc:
                warnings.append(f"{tid}: {exc}")
        for pid in deleted_notion_ids:
            try:
                await notion_sync.archive_page(pid)
            except Exception as exc:
                warnings.append(f"archive {pid}: {exc}")

    deleted_cnt = len(payload.deleted_tasks or [])
    if payload.job_id:
        now_iso = utc_now_iso()
        step_msg = f"已采纳并更新 {len(affected_ids)} 项日程"
        if deleted_cnt:
            step_msg += f"、删除 {deleted_cnt} 项"
        if synced_count:
            step_msg += f"（已同步 {synced_count} 项至 Notion）"
        with _db_mod.db.session() as conn:
            conn.execute(
                """
                UPDATE reschedule_jobs
                SET status = 'applied', progress = 100,
                    step = ?, applied_at = ?, updated_at = ?
                WHERE id = ?
                """,
                (step_msg, now_iso, now_iso, payload.job_id),
            )

    return {
        "ok": True,
        "updated_count": len(affected_ids),
        "deleted_count": deleted_cnt,
        "notion_synced_count": synced_count,
        "notion_warnings": warnings,
    }
