from __future__ import annotations

import json
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field

import backend.database as _db_mod
from backend.auth import require_auth
from backend.database import new_id, utc_now_iso
from backend.services.agent_chat_service import agent_chat_service
from backend.services.companion_agent import apply_companion_reschedule_proposal
from backend.services.focus_service import (
    finish_focus_session,
    get_focus_status,
    pause_or_resume_focus_session,
    start_focus_session,
)
from backend.services.memory_service import (
    bootstrap_memories_from_history,
    create_memory,
    delete_memory,
    list_memories,
    update_memory,
)
from backend.services.schedule_version_service import list_schedule_versions, restore_schedule_version

router = APIRouter(prefix="/api", tags=["companion"], dependencies=[Depends(require_auth)])


# ---------- Schedule Versions ----------
@router.get("/schedule/versions")
def get_schedule_versions(date: str = Query(..., min_length=8, max_length=12)):
    return {"date": date, "versions": list_schedule_versions(date)}


@router.post("/schedule/versions/{version_id}/restore")
def post_restore_schedule_version(version_id: str):
    try:
        return restore_schedule_version(version_id)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc.args[0]))


# ---------- Long-Term User Memories (SOP Memory) ----------
class MemoryCreatePayload(BaseModel):
    rule_text: str = Field(..., min_length=2, max_length=120)
    category: str = Field(default="general")
    scope: str = Field(default="all")
    trigger_tags: List[str] = Field(default_factory=list)
    structured_rule: Dict[str, Any] = Field(default_factory=dict)


class MemoryUpdatePayload(BaseModel):
    rule_text: Optional[str] = Field(default=None, max_length=120)
    category: Optional[str] = None
    scope: Optional[str] = None
    trigger_tags: Optional[List[str]] = None
    structured_rule: Optional[Dict[str, Any]] = None
    is_active: Optional[bool] = None


class MemoryBootstrapPayload(BaseModel):
    force: bool = False


@router.get("/memories")
def get_memories(scope: Optional[str] = None, auto_bootstrap: bool = True):
    bootstrapped: List[Dict[str, Any]] = []
    if auto_bootstrap:
        res = bootstrap_memories_from_history(force=False)
        bootstrapped = res.get("created") or []
    return {"memories": list_memories(scope=scope), "bootstrapped": bootstrapped}


@router.post("/memories")
def post_create_memory(payload: MemoryCreatePayload):
    try:
        mem, action = create_memory(
            rule_text=payload.rule_text,
            category=payload.category,
            scope=payload.scope,
            trigger_tags=payload.trigger_tags,
            structured_rule=payload.structured_rule,
            source_type="manual",
        )
        return {"ok": True, "action": action, "memory": mem}
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.patch("/memories/{memory_id}")
def patch_memory(memory_id: str, payload: MemoryUpdatePayload):
    try:
        mem = update_memory(
            memory_id,
            rule_text=payload.rule_text,
            category=payload.category,
            scope=payload.scope,
            trigger_tags=payload.trigger_tags,
            structured_rule=payload.structured_rule,
            is_active=payload.is_active,
        )
        return {"ok": True, "memory": mem}
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc.args[0]))
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.delete("/memories/{memory_id}")
def delete_memory_route(memory_id: str):
    ok = delete_memory(memory_id)
    if not ok:
        raise HTTPException(status_code=404, detail="未找到该条偏好记忆。")
    return {"ok": True}


@router.post("/memories/bootstrap-history")
def post_bootstrap_memories(payload: Optional[MemoryBootstrapPayload] = None):
    res = bootstrap_memories_from_history(force=bool(payload.force) if payload else True)
    return {"ok": True, **res}


# ---------- Zen Particle Focus Clock (命运织丝) ----------
class FocusStartPayload(BaseModel):
    task_id: Optional[str] = None
    task_title: str = Field(default="", max_length=120)
    tag_name: str = Field(default="", max_length=32)
    mode: str = Field(default="pomodoro", pattern="^(countup|countdown|pomodoro)$")
    planned_minutes: int = Field(default=25, ge=1, le=240)
    session_id: str = Field(default="", max_length=64)


class FocusFinishPayload(BaseModel):
    reflection_note: str = Field(default="", max_length=500)
    task_status: Optional[str] = None
    elapsed_seconds: Optional[int] = Field(default=None, ge=0, le=86400)
    cancel: bool = False


@router.get("/focus/status")
def get_focus_clock_status():
    return get_focus_status()


@router.post("/focus/start")
def post_focus_start(payload: FocusStartPayload):
    return start_focus_session(
        task_id=payload.task_id,
        task_title=payload.task_title,
        tag_name=payload.tag_name,
        mode=payload.mode,
        planned_minutes=payload.planned_minutes,
        session_id=payload.session_id,
    )


@router.post("/focus/{focus_id}/pause")
def post_focus_pause(focus_id: str):
    try:
        return pause_or_resume_focus_session(focus_id, "pause")
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc.args[0]))


@router.post("/focus/{focus_id}/resume")
def post_focus_resume(focus_id: str):
    try:
        return pause_or_resume_focus_session(focus_id, "resume")
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc.args[0]))


@router.post("/focus/{focus_id}/finish")
def post_focus_finish(focus_id: str, payload: Optional[FocusFinishPayload] = None):
    try:
        return finish_focus_session(
            focus_id,
            reflection_note=(payload.reflection_note if payload else ""),
            task_status=(payload.task_status if payload else None),
            elapsed_seconds_override=(payload.elapsed_seconds if payload else None),
            cancel=(payload.cancel if payload else False),
        )
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc.args[0]))


# ---------- Companion Agent High-Risk Confirmation ----------
@router.post("/agent/sessions/{session_id}/confirm-reschedule")
def confirm_pending_reschedule(session_id: str):
    sess = agent_chat_service.get_session(session_id)
    if not sess:
        raise HTTPException(status_code=404, detail="未找到该对话会话。")
    draft_state = dict(sess.get("draft") or {})
    proposal = draft_state.get("pending_reschedule")
    if not isinstance(proposal, dict):
        raise HTTPException(status_code=400, detail="当前没有待确认的高风险重排方案。")

    committed = apply_companion_reschedule_proposal(proposal)
    ver = committed["version"]
    draft_state.pop("pending_reschedule", None)
    kept = proposal.get("kept_tasks") or []
    next_task = kept[0] if kept else None
    now = utc_now_iso()
    card = {
        "type": "reschedule_applied",
        "target_date": proposal["target_date"],
        "version_num": ver["version_num"],
        "version_id": ver["id"],
        "label": ver["label"],
        "prev_version_id": committed["prev_version_id"],
        "prev_version_num": committed["prev_version_num"],
        "applied_memories": proposal.get("applied_memories") or [],
        "kept_tasks": kept[:12],
        "overflow_tasks": (proposal.get("overflow_tasks") or [])[:8],
        "next_task": {
            "id": next_task["id"],
            "title": next_task["title"],
            "duration_minutes": int(next_task.get("duration_minutes") or 25),
        }
        if next_task
        else None,
    }
    reply = f"已按你的确认应用本次重排（已存为 **v{ver['version_num']}**，随时可一键撤销回 v{committed['prev_version_num'] or 1}）。"
    with _db_mod.db.session() as conn:
        conn.execute(
            "INSERT INTO agent_messages (id, session_id, role, content, payload_json, created_at) VALUES (?, ?, 'assistant', ?, ?, ?)",
            (
                new_id("agm"),
                session_id,
                reply,
                json.dumps({"intent": "companion_reschedule_applied", "companion_card": card}, ensure_ascii=False),
                now,
            ),
        )
        conn.execute(
            "UPDATE agent_sessions SET draft_json = ?, updated_at = ? WHERE id = ?",
            (json.dumps(draft_state, ensure_ascii=False), now, session_id),
        )
    return {"ok": True, "version": ver, "session": agent_chat_service.get_session(session_id)}
