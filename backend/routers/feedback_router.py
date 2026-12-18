from __future__ import annotations

import hmac
import json
from typing import Any, Dict, List, Optional, Tuple

from fastapi import APIRouter, Depends, Header, HTTPException, Query, Request
from pydantic import BaseModel, Field

from backend.auth import is_admin_identity, require_admin, require_auth_payload
from backend.database import OWNER_USER_ID, db, utc_now_iso
from backend.services.feedback_hub_proxy import (
    fetch_public_hub_status,
    generate_relay_token,
    hash_relay_token,
    proxy_feedback_request,
    relay_post_comment_to_hub,
    relay_refresh_from_hub,
    relay_submit_to_hub,
    resolve_feedback_hub_connection,
)
from backend.services.feedback_service import (
    _serialize_row,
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


def _strip_relay_secrets(item: Dict[str, Any]) -> Dict[str, Any]:
    """Never leak internal relay hashes/tokens in client_meta responses."""
    out = dict(item)
    meta = out.get("client_meta")
    if isinstance(meta, dict):
        out["client_meta"] = {k: v for k, v in meta.items() if not str(k).startswith("_relay_")}
    return out


def _read_local_relay_meta(feedback_id: str) -> Tuple[str, str, str]:
    with db.auth_session() as conn:
        row = conn.execute("SELECT client_meta_json FROM feedback_items WHERE id = ?", (feedback_id,)).fetchone()
    if not row:
        return "", "", ""
    try:
        meta = json.loads(row["client_meta_json"] or "{}")
    except Exception:
        meta = {}
    if not isinstance(meta, dict):
        return "", "", ""
    return (
        str(meta.get("_relay_hub") or ""),
        str(meta.get("_relay_id") or ""),
        str(meta.get("_relay_token") or ""),
    )


def _sync_local_row_from_remote_item(local_id: str, remote_item: Dict[str, Any], relay_meta: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    now = utc_now_iso()
    with db.auth_session() as conn:
        cur = conn.execute("SELECT * FROM feedback_items WHERE id = ?", (local_id,)).fetchone()
        if not cur:
            return _strip_relay_secrets(remote_item)
        try:
            existing_meta = json.loads(cur["client_meta_json"] or "{}")
        except Exception:
            existing_meta = {}
        if not isinstance(existing_meta, dict):
            existing_meta = {}
        if relay_meta:
            existing_meta.update(relay_meta)
        conn.execute(
            """
            UPDATE feedback_items
            SET github_repo = ?,
                github_issue_number = ?,
                github_issue_url = ?,
                github_issue_state = ?,
                github_state_reason = ?,
                github_labels_json = ?,
                github_comments_json = ?,
                github_closed_at = ?,
                last_synced_at = ?,
                sync_status = ?,
                sync_error = ?,
                client_meta_json = ?,
                updated_at = ?
            WHERE id = ?
            """,
            (
                str(remote_item.get("github_repo") or cur["github_repo"] or ""),
                int(remote_item.get("github_issue_number") or cur["github_issue_number"] or 0),
                str(remote_item.get("github_issue_url") or cur["github_issue_url"] or ""),
                str(remote_item.get("github_issue_state") or cur["github_issue_state"] or ""),
                str(remote_item.get("github_state_reason") or cur["github_state_reason"] or ""),
                json.dumps(remote_item.get("github_labels") or [], ensure_ascii=False),
                json.dumps(remote_item.get("comments") or [], ensure_ascii=False),
                str(remote_item.get("github_closed_at") or ""),
                now,
                str(remote_item.get("sync_status") or cur["sync_status"] or "synced"),
                str(remote_item.get("sync_error") or ""),
                json.dumps(existing_meta, ensure_ascii=False),
                now,
                local_id,
            ),
        )
        updated = conn.execute("SELECT * FROM feedback_items WHERE id = ?", (local_id,)).fetchone()
    return _strip_relay_secrets(_serialize_row(updated, str(remote_item.get("github_repo") or "")))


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


class PublicRelaySubmitBody(BaseModel):
    category: str = Field(default="bug", pattern="^(bug|feature|ux|question)$")
    module_name: str = Field(default="", max_length=48)
    title: str = Field(min_length=1, max_length=160)
    description: str = Field(min_length=1, max_length=8000)
    contact: str = Field(default="", max_length=120)
    reporter_name: str = Field(default="桌面端本地用户", max_length=60)
    client_meta: Optional[Dict[str, Any]] = None


class PublicRelayCommentBody(BaseModel):
    body: str = Field(min_length=1, max_length=4000)
    author_name: str = Field(default="", max_length=60)


# =============================================================================
# Central Public Feedback Relay (Hosted on clotho-server.top so even pure-local
# desktop users benefit from the single admin-configured GitHub repository!)
# =============================================================================


@router.get("/relay/status")
def api_relay_status():
    """Public non-secret check showing whether central GitHub feedback hub is configured."""
    cfg = get_github_feedback_config(include_secret=False)
    return {
        "ok": True,
        "configured": bool(cfg["configured"]),
        "repo": cfg["repo"],
        "repo_url": cfg["repo_url"],
        "issues_url": cfg["issues_url"],
    }


@router.post("/relay/submit")
async def api_relay_submit(body: PublicRelaySubmitBody):
    """Accept feedback relayed from a pure-local desktop app and create the GitHub Issue centrally."""
    relay_token, relay_hash = generate_relay_token()
    meta = dict(body.client_meta) if isinstance(body.client_meta, dict) else {}
    meta["source"] = "desktop_local_relay"
    meta["_relay_token_hash"] = relay_hash
    reporter = (body.reporter_name or "桌面端本地用户").strip()[:60] or "桌面端本地用户"
    try:
        item = await submit_feedback(
            user_id=f"relay:{relay_hash[:16]}",
            username=reporter,
            display_name=reporter,
            category=body.category,
            module_name=body.module_name,
            title=body.title,
            description=body.description,
            contact=body.contact,
            client_meta=meta,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))

    return {
        "ok": True,
        "relay_id": item["id"],
        "relay_token": relay_token,
        "item": _strip_relay_secrets(item),
    }


def _verify_relay_item_token(feedback_id: str, relay_token: str) -> str:
    if not relay_token:
        raise HTTPException(status_code=401, detail="缺少中继访问凭证。")
    with db.auth_session() as conn:
        row = conn.execute("SELECT user_id, client_meta_json FROM feedback_items WHERE id = ?", (feedback_id,)).fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="未找到该反馈记录。")
    try:
        meta = json.loads(row["client_meta_json"] or "{}")
    except Exception:
        meta = {}
    expected_hash = str(meta.get("_relay_token_hash") or "") if isinstance(meta, dict) else ""
    actual_hash = hash_relay_token(relay_token)
    if not expected_hash or not hmac.compare_digest(expected_hash, actual_hash):
        raise HTTPException(status_code=403, detail="中继访问凭证无效。")
    return str(row["user_id"] or "")


@router.get("/relay/item/{feedback_id}")
async def api_relay_get_item(
    feedback_id: str,
    x_clotho_relay_token: str = Header(default="", alias="X-Clotho-Relay-Token"),
):
    uid = _verify_relay_item_token(feedback_id, x_clotho_relay_token)
    try:
        item = await get_feedback_detail(feedback_id, uid, False, refresh=True)
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    except PermissionError as exc:
        raise HTTPException(status_code=403, detail=str(exc))
    return {"ok": True, "item": _strip_relay_secrets(item)}


@router.post("/relay/item/{feedback_id}/comments")
async def api_relay_post_comment(
    feedback_id: str,
    body: PublicRelayCommentBody,
    x_clotho_relay_token: str = Header(default="", alias="X-Clotho-Relay-Token"),
):
    uid = _verify_relay_item_token(feedback_id, x_clotho_relay_token)
    author = (body.author_name or "桌面端本地用户").strip()[:60] or "桌面端本地用户"
    actor = {"id": uid, "username": author, "display_name": author, "is_admin": False}
    try:
        item = await post_feedback_reply(feedback_id, actor, body.body)
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    except PermissionError as exc:
        raise HTTPException(status_code=403, detail=str(exc))
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except RuntimeError as exc:
        raise HTTPException(status_code=502, detail=str(exc))
    return {"ok": True, "item": _strip_relay_secrets(item)}


# =============================================================================
# Authenticated Feedback Endpoints (Auto-Proxy to Central Cloud Hub on Desktop)
# =============================================================================


@router.get("")
async def api_list_feedback(
    request: Request,
    scope: str = Query(default="mine", pattern="^(mine|all)$"),
    category: Optional[str] = Query(default=None),
    payload: dict = Depends(require_auth_payload),
):
    hub = resolve_feedback_hub_connection(request)
    if hub["use_cloud_proxy"]:
        params: Dict[str, Any] = {"scope": scope}
        if category:
            params["category"] = category
        data = await proxy_feedback_request(
            hub_url=hub["hub_url"],
            cloud_token=hub["cloud_token"],
            method="GET",
            path="/api/feedback",
            params=params,
        )
        gh = data.get("github") if isinstance(data.get("github"), dict) else {}
        gh["config_scope"] = "cloud_global"
        gh["hub_url"] = hub["hub_url"]
        data["github"] = gh
        return data

    actor = _resolve_actor(payload)
    cfg = get_github_feedback_config(include_secret=False)
    gh_meta: Dict[str, Any] = {
        "configured": cfg["configured"],
        "repo": cfg["repo"],
        "repo_url": cfg["repo_url"],
        "issues_url": cfg["issues_url"],
        "config_scope": "local_unbound" if hub["is_local"] else "server_global",
        "hub_url": hub["hub_url"] if hub["is_local"] else "",
    }
    if hub["is_local"] and not cfg["configured"]:
        pub = await fetch_public_hub_status(hub["hub_url"])
        if pub and pub.get("configured"):
            gh_meta["configured"] = True
            gh_meta["repo"] = pub.get("repo") or gh_meta["repo"]
            gh_meta["repo_url"] = pub.get("repo_url") or gh_meta["repo_url"]
            gh_meta["issues_url"] = pub.get("issues_url") or gh_meta["issues_url"]
            gh_meta["config_scope"] = "cloud_relay"

    items = [
        _strip_relay_secrets(x)
        for x in list_feedback(
            requester_uid=actor["id"],
            is_admin=actor["is_admin"],
            scope=scope if actor["is_admin"] else "mine",
            category=category,
        )
    ]
    return {
        "items": items,
        "github": gh_meta,
        "is_admin": actor["is_admin"],
    }


@router.post("")
async def api_create_feedback(
    request: Request,
    body: FeedbackCreateBody,
    payload: dict = Depends(require_auth_payload),
):
    hub = resolve_feedback_hub_connection(request)
    if hub["use_cloud_proxy"]:
        return await proxy_feedback_request(
            hub_url=hub["hub_url"],
            cloud_token=hub["cloud_token"],
            method="POST",
            path="/api/feedback",
            json_body=body.model_dump(),
        )

    actor = _resolve_actor(payload)
    cfg = get_github_feedback_config(include_secret=False)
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
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))

    # Pure-local desktop user without local GitHub PAT: transparently relay to central cloud feedback hub!
    if hub["is_local"] and not cfg["configured"] and not (item.get("github_issue_number") or 0):
        relayed = await relay_submit_to_hub(
            hub["hub_url"],
            {
                "category": body.category,
                "module_name": body.module_name,
                "title": body.title,
                "description": body.description,
                "contact": body.contact,
                "reporter_name": actor["display_name"] or actor["username"],
                "client_meta": body.client_meta or {},
            },
        )
        if relayed and isinstance(relayed.get("item"), dict):
            item = _sync_local_row_from_remote_item(
                item["id"],
                relayed["item"],
                relay_meta={
                    "_relay_hub": hub["hub_url"],
                    "_relay_id": str(relayed.get("relay_id") or ""),
                    "_relay_token": str(relayed.get("relay_token") or ""),
                },
            )

    return {"item": _strip_relay_secrets(item)}


@router.post("/sync-status")
async def api_sync_feedback_states(
    request: Request,
    scope: str = Query(default="mine", pattern="^(mine|all)$"),
    payload: dict = Depends(require_auth_payload),
):
    hub = resolve_feedback_hub_connection(request)
    if hub["use_cloud_proxy"]:
        return await proxy_feedback_request(
            hub_url=hub["hub_url"],
            cloud_token=hub["cloud_token"],
            method="POST",
            path="/api/feedback/sync-status",
            params={"scope": scope},
        )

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
    # Also refresh any relayed pure-local items from the central cloud hub
    if hub["is_local"]:
        refreshed_items: List[Dict[str, Any]] = []
        for it in items:
            r_hub, r_id, r_tok = _read_local_relay_meta(it["id"])
            if r_hub and r_id and r_tok:
                rel = await relay_refresh_from_hub(r_hub, r_id, r_tok)
                if rel and isinstance(rel.get("item"), dict):
                    it = _sync_local_row_from_remote_item(it["id"], rel["item"])
                    res["updated"] = int(res.get("updated") or 0) + 1
            refreshed_items.append(_strip_relay_secrets(it))
        items = refreshed_items
    else:
        items = [_strip_relay_secrets(x) for x in items]
    return {"sync": res, "items": items}


@router.get("/config", dependencies=[Depends(require_admin)])
async def api_get_feedback_config(request: Request):
    hub = resolve_feedback_hub_connection(request)
    if hub["use_cloud_proxy"]:
        data = await proxy_feedback_request(
            hub_url=hub["hub_url"],
            cloud_token=hub["cloud_token"],
            method="GET",
            path="/api/feedback/config",
        )
        cfg = data.get("config") if isinstance(data.get("config"), dict) else {}
        cfg["config_scope"] = "cloud_global"
        cfg["hub_url"] = hub["hub_url"]
        cfg["cloud_username"] = hub["cloud_username"]
        return {"config": cfg}

    cfg = get_github_feedback_config(include_secret=False)
    if hub["is_local"]:
        cfg["config_scope"] = "local_unbound"
        cfg["hub_url"] = hub["hub_url"]
        pub = await fetch_public_hub_status(hub["hub_url"])
        cfg["hub_configured"] = bool(pub and pub.get("configured"))
        cfg["hub_repo"] = (pub.get("repo") if pub else "") or cfg["repo"]
    else:
        cfg["config_scope"] = "server_global"
        cfg["hub_url"] = ""
    return {"config": cfg}


@router.put("/config", dependencies=[Depends(require_admin)])
async def api_update_feedback_config(body: FeedbackConfigUpdateBody, request: Request):
    hub = resolve_feedback_hub_connection(request)
    if hub["use_cloud_proxy"]:
        data = await proxy_feedback_request(
            hub_url=hub["hub_url"],
            cloud_token=hub["cloud_token"],
            method="PUT",
            path="/api/feedback/config",
            json_body=body.model_dump(exclude_none=True),
        )
        cfg = data.get("config") if isinstance(data.get("config"), dict) else {}
        cfg["config_scope"] = "cloud_global"
        cfg["hub_url"] = hub["hub_url"]
        return {"config": cfg}

    try:
        cfg = save_github_feedback_config(
            repo=body.repo,
            token=body.token,
            clear_token=body.clear_token,
            enabled=body.enabled,
            default_labels=body.default_labels,
        )
        cfg["config_scope"] = "local_unbound" if hub["is_local"] else "server_global"
        cfg["hub_url"] = hub["hub_url"] if hub["is_local"] else ""
        return {"config": cfg}
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.post("/config/test", dependencies=[Depends(require_admin)])
async def api_test_feedback_config(body: FeedbackConfigTestBody, request: Request):
    hub = resolve_feedback_hub_connection(request)
    if hub["use_cloud_proxy"]:
        return await proxy_feedback_request(
            hub_url=hub["hub_url"],
            cloud_token=hub["cloud_token"],
            method="POST",
            path="/api/feedback/config/test",
            json_body=body.model_dump(exclude_none=True),
        )

    try:
        res = await test_github_connection(repo=body.repo, token=body.token)
        return res
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.post("/{feedback_id}/sync")
async def api_retry_sync_feedback(
    feedback_id: str,
    request: Request,
    payload: dict = Depends(require_auth_payload),
):
    hub = resolve_feedback_hub_connection(request)
    if hub["use_cloud_proxy"]:
        return await proxy_feedback_request(
            hub_url=hub["hub_url"],
            cloud_token=hub["cloud_token"],
            method="POST",
            path=f"/api/feedback/{feedback_id}/sync",
        )

    actor = _resolve_actor(payload)
    try:
        item = await retry_sync_feedback(feedback_id, actor["id"], actor["is_admin"])
        return {"item": _strip_relay_secrets(item)}
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    except PermissionError as exc:
        raise HTTPException(status_code=403, detail=str(exc))


@router.delete("/{feedback_id}")
async def api_delete_feedback(
    feedback_id: str,
    request: Request,
    payload: dict = Depends(require_auth_payload),
):
    hub = resolve_feedback_hub_connection(request)
    if hub["use_cloud_proxy"]:
        return await proxy_feedback_request(
            hub_url=hub["hub_url"],
            cloud_token=hub["cloud_token"],
            method="DELETE",
            path=f"/api/feedback/{feedback_id}",
        )

    actor = _resolve_actor(payload)
    try:
        delete_feedback(feedback_id, actor["id"], actor["is_admin"])
        return {"ok": True}
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    except PermissionError as exc:
        raise HTTPException(status_code=403, detail=str(exc))


@router.get("/{feedback_id}")
async def api_get_feedback_detail(
    feedback_id: str,
    request: Request,
    refresh: bool = Query(default=True),
    payload: dict = Depends(require_auth_payload),
):
    hub = resolve_feedback_hub_connection(request)
    if hub["use_cloud_proxy"]:
        return await proxy_feedback_request(
            hub_url=hub["hub_url"],
            cloud_token=hub["cloud_token"],
            method="GET",
            path=f"/api/feedback/{feedback_id}",
            params={"refresh": "true" if refresh else "false"},
        )

    actor = _resolve_actor(payload)
    if hub["is_local"] and refresh:
        r_hub, r_id, r_tok = _read_local_relay_meta(feedback_id)
        if r_hub and r_id and r_tok:
            rel = await relay_refresh_from_hub(r_hub, r_id, r_tok)
            if rel and isinstance(rel.get("item"), dict):
                return {"item": _sync_local_row_from_remote_item(feedback_id, rel["item"])}

    try:
        item = await get_feedback_detail(feedback_id, actor["id"], actor["is_admin"], refresh=refresh)
        return {"item": _strip_relay_secrets(item)}
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    except PermissionError as exc:
        raise HTTPException(status_code=403, detail=str(exc))


@router.post("/{feedback_id}/comments")
async def api_post_feedback_reply(
    feedback_id: str,
    body: FeedbackReplyBody,
    request: Request,
    payload: dict = Depends(require_auth_payload),
):
    hub = resolve_feedback_hub_connection(request)
    if hub["use_cloud_proxy"]:
        return await proxy_feedback_request(
            hub_url=hub["hub_url"],
            cloud_token=hub["cloud_token"],
            method="POST",
            path=f"/api/feedback/{feedback_id}/comments",
            json_body=body.model_dump(),
        )

    actor = _resolve_actor(payload)
    if hub["is_local"]:
        r_hub, r_id, r_tok = _read_local_relay_meta(feedback_id)
        if r_hub and r_id and r_tok:
            rel = await relay_post_comment_to_hub(
                r_hub,
                r_id,
                r_tok,
                body.body,
                author_name=actor["display_name"] or actor["username"],
            )
            if rel and isinstance(rel.get("item"), dict):
                return {"item": _sync_local_row_from_remote_item(feedback_id, rel["item"])}

    try:
        item = await post_feedback_reply(feedback_id, actor, body.body)
        return {"item": _strip_relay_secrets(item)}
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
    request: Request,
    payload: dict = Depends(require_auth_payload),
):
    hub = resolve_feedback_hub_connection(request)
    if hub["use_cloud_proxy"]:
        return await proxy_feedback_request(
            hub_url=hub["hub_url"],
            cloud_token=hub["cloud_token"],
            method="POST",
            path=f"/api/feedback/{feedback_id}/resolve",
            json_body=body.model_dump(),
        )

    actor = _resolve_actor(payload)
    try:
        item = await resolve_feedback_issue(feedback_id, actor, body.action, body.resolution_note)
        return {"item": _strip_relay_secrets(item)}
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except RuntimeError as exc:
        raise HTTPException(status_code=502, detail=str(exc))
