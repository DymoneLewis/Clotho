from __future__ import annotations

from typing import Any, Dict, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.responses import FileResponse, PlainTextResponse, Response
from pydantic import BaseModel, Field

from backend.auth import require_admin, require_auth
from backend.services.backup_service import backup_service
from backend.services.crypto_vault import crypto_vault
from backend.services.export_service import export_service
from backend.services.integrations_service import integrations_service
from backend.services.runtime_logger import runtime_log_manager
from backend.services.security import security_guard

router = APIRouter(prefix="/api", tags=["security_ops"], dependencies=[Depends(require_auth)])
public_router = APIRouter(prefix="/api", tags=["public_feeds"])


# ---------- 1. Security & Custom-Key Encryption ----------
class SecurityConfigUpdate(BaseModel):
    custom_passphrase: Optional[str] = Field(default=None, max_length=256)
    transport_encryption_enabled: Optional[bool] = None
    storage_encryption_enabled: Optional[bool] = None


@router.get("/security/config")
def get_security_config():
    return {
        "security": crypto_vault.get_public_config(),
        "guard": security_guard.get_runtime_stats(),
    }


@router.put("/security/config")
def update_security_config(payload: SecurityConfigUpdate):
    try:
        updated = crypto_vault.update_config(
            custom_passphrase=payload.custom_passphrase,
            transport_encryption_enabled=payload.transport_encryption_enabled,
            storage_encryption_enabled=payload.storage_encryption_enabled,
        )
        return {"ok": True, "security": updated}
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.post("/security/verify-passphrase")
def verify_custom_passphrase(payload: Dict[str, Any]):
    candidate = str(payload.get("passphrase") or "").strip()
    if not candidate:
        raise HTTPException(status_code=400, detail="请输入自定义加密密文。")
    st = crypto_vault.get_public_config()
    if not st["has_custom_key"]:
        raise HTTPException(status_code=400, detail="当前账号尚未设置自定义加密密文。")
    import base64
    from backend.services.crypto_vault import derive_aes_key, key_fingerprint

    salt = base64.b64decode(st["salt_b64"])
    derived = derive_aes_key(candidate, salt)
    if key_fingerprint(derived) != st["key_fingerprint"]:
        raise HTTPException(status_code=403, detail="自定义加密密文校验失败，请检查输入。")
    return {"ok": True, "key_fingerprint": st["key_fingerprint"]}


# ---------- 2. Scheduled & Manual Database Backups ----------
class BackupConfigUpdate(BaseModel):
    enabled: Optional[bool] = None
    frequency: Optional[str] = Field(default=None, pattern="^(daily|weekly)$")
    day_of_week: Optional[str] = Field(default=None, pattern="^(mon|tue|wed|thu|fri|sat|sun)$")
    hour: Optional[int] = Field(default=None, ge=0, le=23)
    minute: Optional[int] = Field(default=None, ge=0, le=59)
    retain_count: Optional[int] = Field(default=None, ge=1, le=90)
    encrypt_backup: Optional[bool] = None


@router.get("/backups")
def list_backups():
    return {
        "config": backup_service.get_config(),
        "backups": backup_service.list_backups(),
    }


@router.put("/backups/config")
def update_backup_config(payload: BackupConfigUpdate):
    try:
        cfg = backup_service.save_config(payload.model_dump(exclude_none=True))
        return {"ok": True, "config": cfg}
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.post("/backups/run")
def run_manual_backup(encrypt: Optional[bool] = None):
    try:
        info = backup_service.run_backup(trigger="manual", encrypt_override=encrypt)
        return {"ok": True, "backup": info, "backups": backup_service.list_backups()}
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.get("/backups/{filename}/download")
def download_backup(filename: str):
    try:
        target = backup_service.resolve_backup_file(filename)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    return FileResponse(
        path=target,
        filename=target.name,
        media_type="application/octet-stream",
    )


@router.delete("/backups/{filename}")
def delete_backup(filename: str):
    try:
        backup_service.delete_backup(filename)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    return {"ok": True, "backups": backup_service.list_backups()}


# ---------- 3. Export for Notion & Obsidian ----------
@router.get("/export/download")
def export_data_zip(
    format: str = Query(default="bundle", pattern="^(notion|obsidian|bundle)$"),
    include_tasks: bool = True,
    include_goals: bool = True,
    include_drafts: bool = True,
    include_reviews: bool = True,
):
    try:
        filename, data = export_service.build_export_zip(
            export_format=format,
            include_tasks=include_tasks,
            include_goals=include_goals,
            include_drafts=include_drafts,
            include_reviews=include_reviews,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))

    return Response(
        content=data,
        media_type="application/zip",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )


# ---------- 4. Ecosystem Integrations: Obsidian & Apple Calendar ----------
class ObsidianConfigUpdate(BaseModel):
    enabled: Optional[bool] = None
    vault_name: Optional[str] = Field(default=None, max_length=120)
    vault_path: Optional[str] = Field(default=None, max_length=400)
    subfolder: Optional[str] = Field(default=None, max_length=120)
    auto_sync: Optional[bool] = None


class AppleCalendarConfigUpdate(BaseModel):
    enabled: Optional[bool] = None
    mode: Optional[str] = Field(default=None, pattern="^(ics_feed|caldav|both)$")
    calendar_name: Optional[str] = Field(default=None, max_length=80)
    include_done: Optional[bool] = None
    caldav_url: Optional[str] = Field(default=None, max_length=240)
    caldav_username: Optional[str] = Field(default=None, max_length=160)
    caldav_password: Optional[str] = Field(default=None, max_length=200)


@router.get("/integrations")
def get_integrations_overview(request: Request):
    from backend.services.notion_sync import notion_sync

    apple_cfg = integrations_service.get_apple_calendar_config(include_secret=False)
    base_url = str(request.base_url).rstrip("/")
    feed_path = f"/api/integrations/apple-calendar/feed/{apple_cfg['user_id']}/{apple_cfg['feed_token']}.ics"
    https_feed = f"{base_url}{feed_path}"
    webcal_feed = https_feed.replace("https://", "webcal://", 1).replace("http://", "webcal://", 1)
    apple_cfg["feed_url"] = https_feed
    apple_cfg["webcal_url"] = webcal_feed

    return {
        "notion": notion_sync.get_config(include_token=False),
        "obsidian": integrations_service.get_obsidian_config(),
        "apple_calendar": apple_cfg,
    }


@router.put("/integrations/obsidian")
def update_obsidian_integration(payload: ObsidianConfigUpdate):
    try:
        cfg = integrations_service.save_obsidian_config(payload.model_dump(exclude_none=True))
        return {"ok": True, "obsidian": cfg}
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.post("/integrations/obsidian/sync")
def sync_obsidian_now():
    try:
        return integrations_service.sync_to_obsidian_vault()
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.get("/integrations/obsidian/daily-uri")
def get_obsidian_daily_uri(date: str = Query(..., min_length=10, max_length=10)):
    return integrations_service.build_obsidian_daily_uri(date)


@router.put("/integrations/apple-calendar")
def update_apple_calendar_integration(payload: AppleCalendarConfigUpdate, request: Request):
    try:
        cfg = integrations_service.save_apple_calendar_config(payload.model_dump(exclude_none=True))
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    base_url = str(request.base_url).rstrip("/")
    feed_path = f"/api/integrations/apple-calendar/feed/{cfg['user_id']}/{cfg['feed_token']}.ics"
    cfg["feed_url"] = f"{base_url}{feed_path}"
    cfg["webcal_url"] = cfg["feed_url"].replace("https://", "webcal://", 1).replace("http://", "webcal://", 1)
    return {"ok": True, "apple_calendar": cfg}


@router.post("/integrations/apple-calendar/rotate-token")
def rotate_apple_calendar_token(request: Request):
    cfg = integrations_service.rotate_apple_feed_token()
    base_url = str(request.base_url).rstrip("/")
    feed_path = f"/api/integrations/apple-calendar/feed/{cfg['user_id']}/{cfg['feed_token']}.ics"
    cfg["feed_url"] = f"{base_url}{feed_path}"
    cfg["webcal_url"] = cfg["feed_url"].replace("https://", "webcal://", 1).replace("http://", "webcal://", 1)
    return {"ok": True, "apple_calendar": cfg}


@router.get("/integrations/apple-calendar/export.ics")
def download_apple_calendar_ics(include_done: Optional[bool] = None):
    ics_text = integrations_service.build_ics_calendar(include_done=include_done)
    return Response(
        content=ics_text.encode("utf-8"),
        media_type="text/calendar; charset=utf-8",
        headers={"Content-Disposition": 'attachment; filename="clotho-schedule.ics"'},
    )


@router.post("/integrations/apple-calendar/caldav-test")
async def test_apple_caldav():
    try:
        return await integrations_service.test_caldav_connection()
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"连接 iCloud CalDAV 失败：{exc}")


@public_router.get("/integrations/apple-calendar/feed/{user_id}/{feed_token}.ics")
def public_apple_calendar_ics_feed(user_id: str, feed_token: str):
    """Token-authenticated live ICS subscription endpoint for Apple Calendar (Mac & iPhone)."""
    ics_text = integrations_service.build_ics_for_feed_token(user_id, feed_token)
    if ics_text is None:
        raise HTTPException(status_code=404, detail="日历订阅链接无效或未启用。")
    return Response(
        content=ics_text.encode("utf-8"),
        media_type="text/calendar; charset=utf-8",
        headers={"Cache-Control": "no-store, max-age=0"},
    )


# ---------- 5. System Runtime Logs (Admin Only — default admin: Dymone) ----------
@router.get("/system/logs", dependencies=[Depends(require_admin)])
def get_runtime_logs(
    level: str = Query(default="ALL"),
    keyword: str = Query(default=""),
    limit: int = Query(default=200, ge=1, le=800),
):
    entries = runtime_log_manager.read_recent(level=level, keyword=keyword, limit=limit)
    return {
        "logs": entries,
        "total": len(entries),
        "log_file": str(runtime_log_manager.log_file),
    }


@router.get("/system/logs/download", dependencies=[Depends(require_admin)])
def download_runtime_logs():
    content = runtime_log_manager.read_log_file_tail(max_bytes=512_000)
    return PlainTextResponse(
        content=content,
        headers={"Content-Disposition": 'attachment; filename="clotho-runtime-logs.log"'},
    )


@router.post("/system/logs/clear", dependencies=[Depends(require_admin)])
def clear_runtime_log_buffer():
    cleared = runtime_log_manager.clear_buffer()
    return {"ok": True, "cleared": cleared}
