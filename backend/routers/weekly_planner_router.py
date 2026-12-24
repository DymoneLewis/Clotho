"""REST API Router for Clotho Weekly Life Planner (`/api/plans/weekly/...`)."""

from __future__ import annotations

from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field

from backend.auth import require_auth
from backend.services.weekly_planner_engine import (
    get_weekly_planner_profile,
    save_weekly_planner_profile,
)
from backend.services.weekly_planner_service import (
    apply_unscheduled_task_action,
    confirm_weekly_plan,
    generate_weekly_plan_draft,
    get_week_overview,
    get_weekly_plan,
    list_weekly_plan_revisions,
    preview_weekly_budget,
    restore_weekly_plan_revision,
    revise_weekly_plan,
    update_weekly_plan,
)

router = APIRouter(prefix="/api", tags=["weekly_planner"], dependencies=[Depends(require_auth)])


class WeeklyProfileUpdate(BaseModel):
    wake_time: Optional[str] = None
    sleep_time: Optional[str] = None
    work_start: Optional[str] = None
    work_end: Optional[str] = None
    work_days: Optional[List[int]] = None
    rest_days: Optional[List[int]] = None
    daily_active_work_hours: Optional[float] = Field(default=None, ge=1.0, le=12.0)
    rest_day_active_hours: Optional[float] = Field(default=None, ge=0.0, le=10.0)
    deep_work_windows: Optional[List[List[str]]] = None
    life_routines: Optional[List[Dict[str, Any]]] = None
    switch_cost_minutes: Optional[int] = Field(default=None, ge=0, le=30)
    daily_buffer_ratio: Optional[float] = Field(default=None, ge=0.05, le=0.5)
    max_high_cognitive_blocks_per_day: Optional[int] = Field(default=None, ge=1, le=5)
    default_mode: Optional[str] = Field(default=None, pattern="^(normal|light|recovery|exploration)$")
    preferred_task_slots: Optional[Dict[str, str]] = None


class WeeklyBudgetPreviewRequest(BaseModel):
    week_key: Optional[str] = None
    mode: str = Field(default="normal", pattern="^(normal|light|recovery|exploration)$")
    include_task_ids: Optional[List[str]] = None
    profile_override: Optional[Dict[str, Any]] = None


class WeeklyPlanGenerateRequest(BaseModel):
    week_key: Optional[str] = None
    mode: Optional[str] = Field(default=None, pattern="^(normal|light|recovery|exploration)$")
    user_focus: str = ""
    include_task_ids: Optional[List[str]] = None
    use_llm: bool = True
    provider_id: Optional[str] = None


class WeeklyPlanPatchRequest(BaseModel):
    title: Optional[str] = None
    mode: Optional[str] = Field(default=None, pattern="^(normal|light|recovery|exploration)$")
    user_focus: Optional[str] = None
    schedule_items: Optional[List[Dict[str, Any]]] = None
    change_reason: str = ""
    record_revision: bool = False


class WeeklyPlanConfirmRequest(BaseModel):
    change_reason: str = ""
    force_ignore_warnings: bool = False


class WeeklyPlanReviseRequest(BaseModel):
    reason: str = ""
    mode: Optional[str] = Field(default=None, pattern="^(normal|light|recovery|exploration)$")
    target_dates: Optional[List[str]] = None
    use_llm: bool = True
    provider_id: Optional[str] = None


class UnscheduledActionRequest(BaseModel):
    task_id: str = Field(..., min_length=1)
    action: str = Field(..., pattern="^(enable_split|defer_next_week|lower_priority|remove_from_week)$")


@router.get("/plans/weekly/profile")
def api_get_weekly_profile():
    return {"profile": get_weekly_planner_profile()}


@router.put("/plans/weekly/profile")
def api_put_weekly_profile(payload: WeeklyProfileUpdate):
    patch = {k: v for k, v in payload.model_dump().items() if v is not None}
    updated = save_weekly_planner_profile(patch)
    return {"profile": updated}


@router.get("/plans/weekly")
def api_get_weekly_overview(
    week_key: Optional[str] = Query(default=None),
    mode: Optional[str] = Query(default=None),
):
    return get_week_overview(week_key=week_key, mode=mode)


@router.post("/plans/weekly/budget-preview")
def api_preview_weekly_budget(payload: WeeklyBudgetPreviewRequest):
    return preview_weekly_budget(
        week_key=payload.week_key,
        mode=payload.mode,
        include_task_ids=payload.include_task_ids,
        profile_override=payload.profile_override,
    )


@router.post("/plans/weekly/generate")
async def api_generate_weekly_plan(payload: WeeklyPlanGenerateRequest):
    plan = await generate_weekly_plan_draft(
        week_key=payload.week_key,
        mode=payload.mode,
        user_focus=payload.user_focus,
        include_task_ids=payload.include_task_ids,
        use_llm=payload.use_llm,
        provider_id=payload.provider_id,
    )
    return {"plan": plan}


@router.get("/plans/weekly/{plan_id}")
def api_get_weekly_plan(plan_id: str):
    try:
        return {"plan": get_weekly_plan(plan_id)}
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc))


@router.patch("/plans/weekly/{plan_id}")
def api_patch_weekly_plan(plan_id: str, payload: WeeklyPlanPatchRequest):
    try:
        plan = update_weekly_plan(
            plan_id,
            title=payload.title,
            mode=payload.mode,
            user_focus=payload.user_focus,
            schedule_items=payload.schedule_items,
            change_reason=payload.change_reason,
            record_revision=payload.record_revision,
        )
        return {"plan": plan}
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.post("/plans/weekly/{plan_id}/confirm")
def api_confirm_weekly_plan(plan_id: str, payload: WeeklyPlanConfirmRequest):
    try:
        return confirm_weekly_plan(
            plan_id,
            change_reason=payload.change_reason,
            force_ignore_warnings=payload.force_ignore_warnings,
        )
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.post("/plans/weekly/{plan_id}/revise")
async def api_revise_weekly_plan(plan_id: str, payload: WeeklyPlanReviseRequest):
    try:
        plan = await revise_weekly_plan(
            plan_id,
            reason=payload.reason,
            mode=payload.mode,
            target_dates=payload.target_dates,
            use_llm=payload.use_llm,
            provider_id=payload.provider_id,
        )
        return {"plan": plan}
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc))


@router.post("/plans/weekly/{plan_id}/unscheduled-action")
def api_unscheduled_action(plan_id: str, payload: UnscheduledActionRequest):
    try:
        plan = apply_unscheduled_task_action(plan_id, payload.task_id, payload.action)
        return {"plan": plan}
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.get("/plans/weekly/{plan_id}/revisions")
def api_list_weekly_revisions(plan_id: str):
    try:
        return {"revisions": list_weekly_plan_revisions(plan_id)}
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc))


@router.post("/plans/weekly/{plan_id}/revisions/{version_num}/restore")
def api_restore_weekly_revision(plan_id: str, version_num: int):
    try:
        return restore_weekly_plan_revision(plan_id, version_num)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
