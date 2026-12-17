from __future__ import annotations

from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field

from backend.auth import is_admin_identity, require_admin, require_auth_payload
from backend.database import OWNER_USER_ID, db
from backend.services.feedback_service import (
    delete_feedback,
    get_feedback_detail,
    get_github_feedback_config,
    list_feedback,
    post_feedback_reply,
    refresh_feedback_issue_states,
    resolve_feedback_issue,
    retry_sync_feedback,
    save_github_feedback_config,
    submit_feedback,
    test_github_connection,
)

router = APIRouter(prefix="/api/feedback", tags=["feedback"])


def _resolve_actor(payload: dict) -> Dict[str, Any]:
    uid = payload.get("uid") or OWNER_USER_ID
    sub = str(payload.get("sub") or "owner")
    with db.auth_session() as conn:
        row = conn.execute("SELECT id, username, display_name, role FROM users WHERE id = ?", (uid,)).fetchone()
        if not row and sub:
            row = conn.execute("SELECT id, username, display_name, role FROM users WHERE username = ?", (sub,)).fetchone()
    if row:
        return {
            "id": row["id"],
            "username": row["username"],
            "display_name": row["display_name"] or row["username"],
            "is_admin": is_admin_identity(row["username"], row["role"]),
        }
    return {
        "id": uid,
        "username": sub,
        "display_name": sub,
        "is_admin": is_admin_identity(sub),
    }


class FeedbackCreateBody(BaseModel):
    category: str = Field(default="bug", pattern="^(bug|feature|ux|question)$")
    module_name: str = Field(default="", max_length=48)
    title: str = Field(min_length=1, max_length=160)
    description: str = Field(min_length=1, max_length=8000)
    contact: str = Field(default="", max_length=120)
    client_meta: Optional[Dict[str, Any]] = None


class FeedbackConfigUpdateBody(BaseModel):
    repo: Optional[str] = None
    token: Optional[str] = None
    clear_token: bool = False
    enabled: Optional[bool] = None
    default_labels: Optional[List[str]] = None


class FeedbackConfigTestBody(BaseModel):
    repo: Optional[str] = None
    token: Optional[str] = None


class FeedbackReplyBody(BaseModel):
    body: str = Field(min_length=1, max_length=4000)


class FeedbackResolveBody(BaseModel):
    action: str = Field(pattern="^(completed|not_planned|reopen)$")
    resolution_note: str = Field(default="", max_length=4000)


@router.get("")
def api_list_feedback(
    scope: str = Query(default="mine", pattern="^(mine|all)$"),
    category: Optional[str] = Query(default=None),
    payload: dict = Depends(require_auth_payload),
):
    actor = _resolve_actor(payload)
    cfg = get_github_feedback_config(include_secret=False)
    items = list_feedback(
        requester_uid=actor["id"],
        is_admin=actor["is_admin"],
        scope=scope if actor["is_admin"] else "mine",
        category=category,
    )
    return {
        "items": items,
        "github": {
            "configured": cfg["configured"],
            "repo": cfg["repo"],
            "repo_url": cfg["repo_url"],
            "issues_url": cfg["issues_url"],
        },
        "is_admin": actor["is_admin"],
    }


@router.post("")
async def api_create_feedback(
    body: FeedbackCreateBody,
    payload: dict = Depends(require_auth_payload),
):
    actor = _resolve_actor(payload)
    try:
        item = await submit_feedback(
            user_id=actor["id"],
            username=actor["username"],
            display_name=actor["display_name"],
            category=body.category,
            module_name=body.module_name,
            title=body.title,
            description=body.description,
            contact=body.contact,
            client_meta=body.client_meta,
        )
        return {"item": item}
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.post("/sync-status")
async def api_sync_feedback_states(
    scope: str = Query(default="mine", pattern="^(mine|all)$"),
    payload: dict = Depends(require_auth_payload),
):
    actor = _resolve_actor(payload)
    res = await refresh_feedback_issue_states(
        requester_uid=actor["id"],
        is_admin=actor["is_admin"],
        scope=scope if actor["is_admin"] else "mine",
    )
    items = list_feedback(
        requester_uid=actor["id"],
        is_admin=actor["is_admin"],
        scope=scope if actor["is_admin"] else "mine",
    )
    return {"sync": res, "items": items}


@router.post("/{feedback_id}/sync")
async def api_retry_sync_feedback(
    feedback_id: str,
    payload: dict = Depends(require_auth_payload),
):
    actor = _resolve_actor(payload)
    try:
        item = await retry_sync_feedback(feedback_id, actor["id"], actor["is_admin"])
        return {"item": item}
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    except PermissionError as exc:
        raise HTTPException(status_code=403, detail=str(exc))


@router.delete("/{feedback_id}")
def api_delete_feedback(
    feedback_id: str,
    payload: dict = Depends(require_auth_payload),
):
    actor = _resolve_actor(payload)
    try:
        delete_feedback(feedback_id, actor["id"], actor["is_admin"])
        return {"ok": True}
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    except PermissionError as exc:
        raise HTTPException(status_code=403, detail=str(exc))


@router.get("/config", dependencies=[Depends(require_admin)])
def api_get_feedback_config():
    return {"config": get_github_feedback_config(include_secret=False)}


@router.put("/config", dependencies=[Depends(require_admin)])
def api_update_feedback_config(body: FeedbackConfigUpdateBody):
    try:
        cfg = save_github_feedback_config(
            repo=body.repo,
            token=body.token,
            clear_token=body.clear_token,
            enabled=body.enabled,
            default_labels=body.default_labels,
        )
        return {"config": cfg}
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.post("/config/test", dependencies=[Depends(require_admin)])
async def api_test_feedback_config(body: FeedbackConfigTestBody):
    try:
        res = await test_github_connection(repo=body.repo, token=body.token)
        return res
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.get("/{feedback_id}")
async def api_get_feedback_detail(
    feedback_id: str,
    refresh: bool = Query(default=True),
    payload: dict = Depends(require_auth_payload),
):
    actor = _resolve_actor(payload)
    try:
        item = await get_feedback_detail(feedback_id, actor["id"], actor["is_admin"], refresh=refresh)
        return {"item": item}
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    except PermissionError as exc:
        raise HTTPException(status_code=403, detail=str(exc))


@router.post("/{feedback_id}/comments")
async def api_post_feedback_reply(
    feedback_id: str,
    body: FeedbackReplyBody,
    payload: dict = Depends(require_auth_payload),
):
    actor = _resolve_actor(payload)
    try:
        item = await post_feedback_reply(feedback_id, actor, body.body)
        return {"item": item}
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    except PermissionError as exc:
        raise HTTPException(status_code=403, detail=str(exc))
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except RuntimeError as exc:
        raise HTTPException(status_code=502, detail=str(exc))


@router.post("/{feedback_id}/resolve", dependencies=[Depends(require_admin)])
async def api_resolve_feedback_issue(
    feedback_id: str,
    body: FeedbackResolveBody,
    payload: dict = Depends(require_auth_payload),
):
    actor = _resolve_actor(payload)
    try:
        item = await resolve_feedback_issue(feedback_id, actor, body.action, body.resolution_note)
        return {"item": item}
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except RuntimeError as exc:
        raise HTTPException(status_code=502, detail=str(exc))
