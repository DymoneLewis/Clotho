"""REST API router for Life State Management (`/api/life-state/*`)."""

from __future__ import annotations

from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field

import backend.database as _db_mod
from backend.auth import require_auth
from backend.services.life_state_decision import (
    apply_state_decision,
    evaluate_life_state_strategy,
    generate_state_schedule_proposal,
    list_state_decision_audits,
)
from backend.services.life_state_service import (
    create_life_state_log,
    delete_life_state_log,
    extract_life_state_from_text,
    get_life_state_log,
    get_life_state_overview,
    list_life_state_logs,
    update_life_state_log,
)

router = APIRouter(prefix="/api/life-state", tags=["life_state"], dependencies=[Depends(require_auth)])


class ExtractStateRequest(BaseModel):
    text: str = Field(..., min_length=1, max_length=2000)
    use_llm: bool = Field(default=True)


class CreateStateLogRequest(BaseModel):
    record_date: Optional[str] = Field(default=None, max_length=16)
    recorded_at: Optional[str] = Field(default=None, max_length=40)
    period_slot: Optional[str] = Field(default="any", max_length=16)
    raw_text: str = Field(default="", max_length=2000)
    auto_extract: bool = Field(default=True)
    use_llm: bool = Field(default=True)
    energy: Optional[int] = Field(default=None, ge=1, le=5)
    focus: Optional[int] = Field(default=None, ge=1, le=5)
    stress: Optional[int] = Field(default=None, ge=1, le=5)
    fulfillment: Optional[int] = Field(default=None, ge=1, le=5)
    recovery: Optional[int] = Field(default=None, ge=1, le=5)
    mood_tags: Optional[List[str]] = Field(default=None)
    mood_note: Optional[str] = Field(default=None, max_length=240)
    wishes: Optional[List[str]] = Field(default=None)
    constraints: Optional[List[str]] = Field(default=None)
    source: str = Field(default="active", max_length=20)
    confidence: Optional[str] = Field(default=None, max_length=16)
    field_provenance: Optional[Dict[str, str]] = Field(default=None)
    related_task_id: str = Field(default="", max_length=80)
    related_plan_id: str = Field(default="", max_length=80)


class PatchStateLogRequest(BaseModel):
    energy: Optional[int] = Field(default=None, ge=1, le=5)
    focus: Optional[int] = Field(default=None, ge=1, le=5)
    stress: Optional[int] = Field(default=None, ge=1, le=5)
    fulfillment: Optional[int] = Field(default=None, ge=1, le=5)
    recovery: Optional[int] = Field(default=None, ge=1, le=5)
    mood_tags: Optional[List[str]] = Field(default=None)
    mood_note: Optional[str] = Field(default=None, max_length=240)
    raw_text: Optional[str] = Field(default=None, max_length=2000)
    wishes: Optional[List[str]] = Field(default=None)
    constraints: Optional[List[str]] = Field(default=None)
    period_slot: Optional[str] = Field(default=None, max_length=16)
    confidence: Optional[str] = Field(default=None, max_length=16)


class EvaluateScheduleRequest(BaseModel):
    target_date: Optional[str] = Field(default=None, max_length=16)
    strategy_override: Optional[str] = Field(default=None, max_length=24)
    scene: str = Field(default="reschedule", max_length=24)


class ApplyDecisionRequest(BaseModel):
    decision: str = Field(..., pattern="^(accepted|partial|rejected)$")
    selected_item_ids: Optional[List[str]] = Field(default=None)
    feedback_note: str = Field(default="", max_length=300)


class LifeStateSettingsPatch(BaseModel):
    behavior_inference_enabled: bool = Field(...)


@router.post("/extract")
async def api_extract_life_state(body: ExtractStateRequest):
    extracted = await extract_life_state_from_text(body.text, use_llm=body.use_llm)
    return {"ok": True, "extracted": extracted}


@router.post("/logs")
async def api_create_life_state_log(body: CreateStateLogRequest):
    data = body.model_dump()
    raw_text = (body.raw_text or "").strip()

    ai_snap: Dict[str, Any] = {}
    if raw_text and body.auto_extract:
        extracted = await extract_life_state_from_text(raw_text, use_llm=body.use_llm)
        ai_snap = extracted
        prov = dict(extracted.get("field_provenance") or {})
        user_prov = body.field_provenance if isinstance(body.field_provenance, dict) else {}
        user_corrected = False

        for dim in ("energy", "focus", "stress", "fulfillment", "recovery"):
            explicit_v = data.get(dim)
            if explicit_v is not None:
                if extracted.get(dim) is not None and extracted.get(dim) != explicit_v:
                    user_corrected = True
                prov[dim] = user_prov.get(dim) or "explicit"
            elif extracted.get(dim) is not None:
                data[dim] = extracted[dim]

        if data.get("mood_tags") is None:
            data["mood_tags"] = extracted.get("mood_tags") or []
        elif extracted.get("mood_tags") and set(data["mood_tags"]) != set(extracted.get("mood_tags") or []):
            user_corrected = True
            prov["mood"] = "user_edited"

        if data.get("mood_note") is None:
            data["mood_note"] = extracted.get("mood_note") or ""
        if data.get("wishes") is None:
            data["wishes"] = extracted.get("wishes") or []
        if data.get("constraints") is None:
            data["constraints"] = extracted.get("constraints") or []
        if not data.get("confidence"):
            data["confidence"] = "high" if user_corrected else (extracted.get("confidence") or "medium")
        data["field_provenance"] = prov
        data["ai_extracted"] = ai_snap
        data["user_corrected"] = user_corrected
    else:
        # Pure structured manual record (never auto-fills unprovided fields!)
        data["mood_tags"] = data.get("mood_tags") or []
        data["mood_note"] = data.get("mood_note") or ""
        data["wishes"] = data.get("wishes") or []
        data["constraints"] = data.get("constraints") or []
        if not data.get("confidence"):
            data["confidence"] = "high"

    has_any_signal = bool(
        raw_text
        or any(data.get(d) is not None for d in ("energy", "focus", "stress", "fulfillment", "recovery"))
        or data.get("mood_tags")
        or data.get("mood_note")
        or data.get("wishes")
        or data.get("constraints")
    )
    if not has_any_signal:
        raise HTTPException(status_code=400, detail="请写一句当前感受，或至少点选一项状态维度。")

    created = create_life_state_log(data)
    strategy = evaluate_life_state_strategy(target_date=created["record_date"])
    return {"ok": True, "log": created, "strategy": strategy}


@router.get("/logs")
def api_list_life_state_logs(
    date: Optional[str] = Query(default=None),
    start_date: Optional[str] = Query(default=None),
    end_date: Optional[str] = Query(default=None),
    limit: int = Query(default=120, ge=1, le=500),
):
    logs = list_life_state_logs(record_date=date, start_date=start_date, end_date=end_date, limit=limit)
    return {"ok": True, "logs": logs, "count": len(logs)}


@router.get("/logs/{log_id}")
def api_get_life_state_log(log_id: str):
    item = get_life_state_log(log_id)
    if not item:
        raise HTTPException(status_code=404, detail="状态记录不存在。")
    return {"ok": True, "log": item}


@router.patch("/logs/{log_id}")
def api_patch_life_state_log(log_id: str, body: PatchStateLogRequest):
    # Preserve explicitly provided NULL values (`model_fields_set` allows clearing a dimension back to unknown!)
    patch = body.model_dump(include=body.model_fields_set)
    try:
        updated = update_life_state_log(log_id, patch)
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    strategy = evaluate_life_state_strategy(target_date=updated["record_date"])
    return {"ok": True, "log": updated, "strategy": strategy}


@router.delete("/logs/{log_id}")
def api_delete_life_state_log(log_id: str):
    try:
        delete_life_state_log(log_id)
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    return {"ok": True}


@router.get("/overview")
def api_life_state_overview(
    date: Optional[str] = Query(default=None),
    days: int = Query(default=7, ge=1, le=30),
):
    return {"ok": True, **get_life_state_overview(target_date=date, days=days)}


@router.post("/evaluate-schedule")
def api_evaluate_schedule(body: EvaluateScheduleRequest):
    result = generate_state_schedule_proposal(
        target_date=body.target_date,
        strategy_override=body.strategy_override,
        scene=body.scene,
    )
    return {"ok": True, **result}


@router.get("/audits")
def api_list_decision_audits(
    date: Optional[str] = Query(default=None),
    limit: int = Query(default=20, ge=1, le=100),
):
    items = list_state_decision_audits(target_date=date, limit=limit)
    return {"ok": True, "audits": items, "count": len(items)}


@router.post("/audits/{audit_id}/decision")
def api_apply_state_decision(audit_id: str, body: ApplyDecisionRequest):
    try:
        result = apply_state_decision(
            audit_id,
            decision=body.decision,
            selected_item_ids=body.selected_item_ids,
            feedback_note=body.feedback_note,
        )
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    return {"ok": True, **result}


@router.patch("/settings")
def api_patch_life_state_settings(body: LifeStateSettingsPatch):
    _db_mod.db.set_setting("life_state_behavior_inference_enabled", bool(body.behavior_inference_enabled))
    return {"ok": True, "behavior_inference_enabled": bool(body.behavior_inference_enabled)}
