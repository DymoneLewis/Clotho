from __future__ import annotations

from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field

from backend.auth import require_auth
from backend.services.agent_chat_service import agent_chat_service
from backend.services.llm_router import LLMError

router = APIRouter(prefix="/api/agent", tags=["agent_chat"], dependencies=[Depends(require_auth)])


class AgentSessionCreate(BaseModel):
    module: str = Field(..., pattern="^(goals|drafts)$")
    title: str = Field(default="", max_length=120)
    level: str = Field(default="", max_length=16)
    period_key: str = Field(default="", max_length=24)
    source_goal_id: str = Field(default="", max_length=64)


class AgentMessageSend(BaseModel):
    content: str = Field(default="", max_length=4000)
    answers: List[Dict[str, Any]] = Field(default_factory=list)
    use_recommended: bool = False
    priority_keywords: List[str] = Field(default_factory=list)
    provider_id: Optional[str] = None


class AgentSessionAdopt(BaseModel):
    selected_mode: str = Field(default="normal", pattern="^(hardcore|normal|relaxed)$")


@router.get("/sessions")
def list_agent_sessions(module: Optional[str] = Query(default=None)):
    if module and module not in ("goals", "drafts"):
        raise HTTPException(status_code=400, detail="module 必须为 goals 或 drafts。")
    return {"sessions": agent_chat_service.list_sessions(module=module)}


@router.post("/sessions")
def create_agent_session(payload: AgentSessionCreate):
    try:
        sess = agent_chat_service.create_session(
            module=payload.module,
            title=payload.title,
            level=payload.level,
            period_key=payload.period_key,
            source_goal_id=payload.source_goal_id,
        )
        return {"ok": True, "session": sess}
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.get("/sessions/{session_id}")
def get_agent_session(session_id: str):
    sess = agent_chat_service.get_session(session_id)
    if not sess:
        raise HTTPException(status_code=404, detail="未找到该对话会话。")
    return {"session": sess}


@router.post("/sessions/{session_id}/message")
async def send_agent_message(session_id: str, payload: AgentMessageSend):
    try:
        return await agent_chat_service.send_message(
            session_id,
            content=payload.content,
            answers=payload.answers,
            use_recommended=payload.use_recommended,
            priority_keywords=payload.priority_keywords,
            provider_id=payload.provider_id,
        )
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc.args[0]))
    except (ValueError, LLMError) as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.post("/sessions/{session_id}/retry")
async def retry_agent_message(session_id: str, provider_id: Optional[str] = None):
    try:
        return await agent_chat_service.send_message(
            session_id,
            provider_id=provider_id,
            retry_last=True,
        )
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc.args[0]))
    except (ValueError, LLMError) as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.post("/sessions/{session_id}/adopt")
def adopt_agent_session(session_id: str, payload: AgentSessionAdopt):
    try:
        return agent_chat_service.adopt_session(session_id, selected_mode=payload.selected_mode)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc.args[0]))
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.delete("/sessions/{session_id}")
def delete_agent_session(session_id: str):
    ok = agent_chat_service.delete_session(session_id)
    if not ok:
        raise HTTPException(status_code=404, detail="未找到该对话会话。")
    return {"ok": True}
