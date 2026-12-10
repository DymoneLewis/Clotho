from __future__ import annotations

import json
from typing import Any, Dict, Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from backend.auth import require_auth
from backend.config import settings
from backend.database import db, new_id, utc_now_iso
from backend.services.llm_router import LLMError, PROVIDER_PRESETS, llm_router

router = APIRouter(prefix="/api/providers", tags=["providers"], dependencies=[Depends(require_auth)])


class ProviderCreate(BaseModel):
    name: str = Field(..., min_length=1, max_length=80)
    provider_type: str = Field(..., pattern="^(openai|anthropic|gemini|deepseek|openrouter|custom)$")
    base_url: str = ""
    api_key: str = ""
    model_name: str = Field(..., min_length=1, max_length=120)
    is_default: bool = False
    role: str = "general"
    extra: Dict[str, Any] = Field(default_factory=dict)


class ProviderUpdate(BaseModel):
    name: Optional[str] = None
    provider_type: Optional[str] = None
    base_url: Optional[str] = None
    api_key: Optional[str] = None
    model_name: Optional[str] = None
    is_default: Optional[bool] = None
    role: Optional[str] = None
    extra: Optional[Dict[str, Any]] = None


class RoutingUpdate(BaseModel):
    default_provider_id: str = ""
    planning_provider_id: str = ""
    reschedule_provider_id: str = ""
    allow_fallback: bool = False


@router.get("/presets")
def get_presets():
    return {"presets": PROVIDER_PRESETS}


@router.get("")
def list_providers():
    return {
        "providers": llm_router.list_providers(include_secret=False),
        "routing": db.get_setting("model_routing", {}),
        "presets": PROVIDER_PRESETS,
    }


@router.post("")
def create_provider(payload: ProviderCreate):
    pid = new_id("llm")
    now = utc_now_iso()
    base_url = payload.base_url.strip() or PROVIDER_PRESETS[payload.provider_type]["default_base_url"]
    enc_key = settings.encrypt_secret(payload.api_key.strip())

    with db.session() as conn:
        existing_count = conn.execute("SELECT COUNT(*) FROM llm_providers").fetchone()[0]
        make_default = payload.is_default or existing_count == 0
        if make_default:
            conn.execute("UPDATE llm_providers SET is_default = 0")
        conn.execute(
            """
            INSERT INTO llm_providers (id, name, provider_type, base_url, api_key_enc, model_name, is_default, role, extra_json, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                pid,
                payload.name.strip(),
                payload.provider_type,
                base_url,
                enc_key,
                payload.model_name.strip(),
                1 if make_default else 0,
                payload.role,
                json.dumps(payload.extra, ensure_ascii=False),
                now,
                now,
            ),
        )

    if make_default:
        routing = db.get_setting("model_routing", {}) or {}
        routing["default_provider_id"] = pid
        db.set_setting("model_routing", routing)

    return {"provider": llm_router.get_provider(pid, include_secret=False)}


@router.put("/routing/config")
def update_routing(payload: RoutingUpdate):
    routing = {
        "default_provider_id": payload.default_provider_id.strip(),
        "planning_provider_id": payload.planning_provider_id.strip(),
        "reschedule_provider_id": payload.reschedule_provider_id.strip(),
        "allow_fallback": bool(payload.allow_fallback),
    }
    db.set_setting("model_routing", routing)
    if routing["default_provider_id"]:
        with db.session() as conn:
            conn.execute("UPDATE llm_providers SET is_default = 0")
            conn.execute(
                "UPDATE llm_providers SET is_default = 1 WHERE id = ?",
                (routing["default_provider_id"],),
            )
    return {"ok": True, "routing": routing}


@router.put("/{provider_id}")
def update_provider(provider_id: str, payload: ProviderUpdate):
    existing = llm_router.get_provider(provider_id, include_secret=True)
    if not existing:
        raise HTTPException(status_code=404, detail="未找到指定模型配置。")

    now = utc_now_iso()
    name = payload.name.strip() if payload.name is not None else existing["name"]
    ptype = payload.provider_type if payload.provider_type is not None else existing["provider_type"]
    base_url = payload.base_url.strip() if payload.base_url is not None else existing["base_url"]
    model_name = payload.model_name.strip() if payload.model_name is not None else existing["model_name"]
    role = payload.role if payload.role is not None else existing["role"]
    extra = payload.extra if payload.extra is not None else existing["extra"]
    is_default = payload.is_default if payload.is_default is not None else existing["is_default"]

    # Keep existing key if api_key field is omitted or blank
    if payload.api_key is not None and payload.api_key.strip() != "":
        enc_key = settings.encrypt_secret(payload.api_key.strip())
    else:
        with db.session() as conn:
            enc_key = conn.execute("SELECT api_key_enc FROM llm_providers WHERE id = ?", (provider_id,)).fetchone()[
                "api_key_enc"
            ]

    with db.session() as conn:
        if is_default:
            conn.execute("UPDATE llm_providers SET is_default = 0")
        conn.execute(
            """
            UPDATE llm_providers
            SET name = ?, provider_type = ?, base_url = ?, api_key_enc = ?, model_name = ?, is_default = ?, role = ?, extra_json = ?, updated_at = ?
            WHERE id = ?
            """,
            (
                name,
                ptype,
                base_url,
                enc_key,
                model_name,
                1 if is_default else 0,
                role,
                json.dumps(extra, ensure_ascii=False),
                now,
                provider_id,
            ),
        )

    if is_default:
        routing = db.get_setting("model_routing", {}) or {}
        old_default = routing.get("default_provider_id", "")
        routing["default_provider_id"] = provider_id
        # If scene overrides pointed to the old default, clear them so switching default model takes full effect
        if old_default and routing.get("planning_provider_id") == old_default:
            routing["planning_provider_id"] = ""
        if old_default and routing.get("reschedule_provider_id") == old_default:
            routing["reschedule_provider_id"] = ""
        db.set_setting("model_routing", routing)

    return {"provider": llm_router.get_provider(provider_id, include_secret=False)}


@router.delete("/{provider_id}")
def delete_provider(provider_id: str):
    with db.session() as conn:
        cur = conn.execute("DELETE FROM llm_providers WHERE id = ?", (provider_id,))
        if cur.rowcount == 0:
            raise HTTPException(status_code=404, detail="未找到指定模型配置。")
    routing = db.get_setting("model_routing", {}) or {}
    changed = False
    for key in ("default_provider_id", "planning_provider_id", "reschedule_provider_id"):
        if routing.get(key) == provider_id:
            routing[key] = ""
            changed = True
    if changed:
        db.set_setting("model_routing", routing)
    return {"ok": True}


@router.post("/{provider_id}/test")
async def test_provider(provider_id: str):
    try:
        return await llm_router.test_provider(provider_id)
    except LLMError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"连通性测试失败：{exc}")
