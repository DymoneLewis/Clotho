from __future__ import annotations

import asyncio
from typing import Any, Dict, List, Optional, Set

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, Field

from backend.auth import require_auth
from backend.database import DEFAULT_SOP_PERSONA, db, new_id, utc_now_iso
from backend.services.llm_router import LLMError
from backend.services.notifier import notifier
from backend.services.notion_sync import NotionSyncError, notion_sync
from backend.services.scheduler import sop_scheduler
from backend.services.sop_engine import current_period_key, get_local_now, sop_engine
from backend.services.trash_service import trash_service

router = APIRouter(prefix="/api", tags=["analytics_settings"], dependencies=[Depends(require_auth)])
_REVIEW_BG_TASKS: Set[asyncio.Task[Any]] = set()


# ---------- Dashboard & Reviews ----------
@router.get("/dashboard")
def get_dashboard(level: str = "week", period_key: Optional[str] = None):
    if level not in ("day", "week", "month", "year"):
        raise HTTPException(status_code=400, detail="level 必须为 day / week / month / year。")
    metrics = sop_engine.compute_dashboard_metrics(level=level, period_key=period_key)
    with db.session() as conn:
        pending_drafts = [
            dict(r)
            for r in conn.execute(
                "SELECT id, title, level, period_key, current_version, updated_at FROM plan_drafts WHERE status = 'draft' AND deleted_at = '' ORDER BY updated_at DESC LIMIT 6"
            ).fetchall()
        ]
        recent_reviews = [
            dict(r)
            for r in conn.execute(
                "SELECT id, title, level, period_key, completion_rate, p0_rate, created_at FROM reviews WHERE deleted_at = '' ORDER BY created_at DESC LIMIT 6"
            ).fetchall()
        ]
    return {
        "metrics": metrics,
        "pending_drafts": pending_drafts,
        "recent_reviews": recent_reviews,
    }


class ReviewGenerateRequest(BaseModel):
    level: str = Field(..., pattern="^(week|month|year)$")
    period_key: Optional[str] = None
    provider_id: Optional[str] = None


@router.get("/reviews")
def list_reviews(level: Optional[str] = None):
    with db.session() as conn:
        if level:
            rows = conn.execute("SELECT * FROM reviews WHERE level = ? AND deleted_at = '' ORDER BY created_at DESC", (level,)).fetchall()
        else:
            rows = conn.execute("SELECT * FROM reviews WHERE deleted_at = '' ORDER BY created_at DESC").fetchall()
    return {"reviews": [dict(r) for r in rows]}


@router.post("/reviews/generate")
async def generate_review(payload: ReviewGenerateRequest):
    try:
        review = await sop_engine.generate_period_review(
            level=payload.level,
            period_key=payload.period_key,
            provider_id=payload.provider_id,
        )
    except (LLMError, ValueError) as exc:
        raise HTTPException(status_code=400, detail=str(exc))

    notion_warning = None
    cfg = notion_sync.get_config(include_token=False)
    if cfg["enabled"] and cfg["auto_sync"]:
        try:
            await notion_sync.sync_review(review["id"])
            for gid in review.get("updated_goal_ids") or []:
                await notion_sync.sync_goal(gid)
        except Exception as exc:
            notion_warning = str(exc)

    return {"review": review, "notion_warning": notion_warning}


@router.post("/reviews/generate-async")
async def generate_review_async(payload: ReviewGenerateRequest):
    tz_name = db.get_setting("timezone", "Asia/Shanghai")
    resolved_period = (payload.period_key or "").strip() or current_period_key(payload.level, get_local_now(tz_name))
    level_cn = {"week": "周", "month": "月", "year": "年"}[payload.level]
    title = f"{resolved_period} {level_cn}复盘总结"
    now_iso = utc_now_iso()
    jid = new_id("rvj")

    with db.session() as conn:
        conn.execute(
            """
            INSERT INTO review_jobs (
                id, level, period_key, title, status, progress, step, error,
                model_used, review_id, writeback_count, notion_warning, created_at, updated_at
            )
            VALUES (?, ?, ?, ?, 'pending', 10, '已加入后台复盘队列，准备采集本周期数据…', '', '', '', 0, '', ?, ?)
            """,
            (jid, payload.level, resolved_period, title, now_iso, now_iso),
        )

    task = asyncio.create_task(
        sop_engine.run_review_job(
            job_id=jid,
            level=payload.level,
            period_key=resolved_period,
            provider_id=payload.provider_id,
        )
    )
    _REVIEW_BG_TASKS.add(task)
    task.add_done_callback(_REVIEW_BG_TASKS.discard)
    return {"ok": True, "job": sop_engine.get_review_job(jid)}


@router.get("/reviews/jobs")
def list_review_jobs(limit: int = Query(default=20, ge=1, le=50)):
    jobs = sop_engine.list_review_jobs(limit=limit)
    active_count = sum(1 for j in jobs if j.get("status") in ("pending", "running"))
    return {"jobs": jobs, "active_count": active_count}


@router.delete("/reviews/jobs/{job_id}")
def delete_review_job(job_id: str):
    with db.session() as conn:
        cur = conn.execute("DELETE FROM review_jobs WHERE id = ?", (job_id,))
        if cur.rowcount == 0:
            raise HTTPException(status_code=404, detail="未找到该复盘生成任务。")
    return {"ok": True}


@router.delete("/reviews/{review_id}")
def delete_review(review_id: str):
    now = utc_now_iso()
    with db.session() as conn:
        cur = conn.execute("UPDATE reviews SET deleted_at = ? WHERE id = ? AND deleted_at = ''", (now, review_id))
        if cur.rowcount == 0:
            raise HTTPException(status_code=404, detail="未找到该复盘报告。")
    return {"ok": True, "deprecated": True, "retention_days": trash_service.get_retention_days()}


# ---------- App Settings & Scheduler ----------
class SettingsUpdate(BaseModel):
    timezone: Optional[str] = None
    work_start: Optional[str] = None
    work_end: Optional[str] = None
    lunch_start: Optional[str] = None
    lunch_end: Optional[str] = None
    evening_break_start: Optional[str] = None
    evening_break_end: Optional[str] = None
    schedule_rules: Optional[Dict[str, Any]] = None
    review_schedule_rules: Optional[Dict[str, Any]] = None
    notification_config: Optional[Dict[str, Any]] = None
    appearance_config: Optional[Dict[str, Any]] = None
    sync_config: Optional[Dict[str, Any]] = None
    agent_quick_prompts: Optional[Dict[str, Any]] = None
    sop_persona: Optional[str] = None


@router.get("/settings")
def get_settings():
    from backend.services.crypto_vault import crypto_vault
    from backend.services.integrations_service import integrations_service

    all_cfg = db.get_all_settings()
    # Mask sensitive fields
    all_cfg["notion_config"] = notion_sync.get_config(include_token=False)
    all_cfg["security_config"] = crypto_vault.get_public_config()
    all_cfg["obsidian_config"] = integrations_service.get_obsidian_config()
    all_cfg["apple_calendar_config"] = integrations_service.get_apple_calendar_config(include_secret=False)
    all_cfg.pop("vapid_keys", None)
    return {
        "settings": all_cfg,
        "default_sop_persona": DEFAULT_SOP_PERSONA,
        "scheduler_jobs": sop_scheduler.list_jobs(),
    }


@router.put("/settings")
def update_settings(payload: SettingsUpdate):
    changed_schedule = False
    for field in (
        "timezone",
        "work_start",
        "work_end",
        "lunch_start",
        "lunch_end",
        "evening_break_start",
        "evening_break_end",
        "schedule_rules",
        "review_schedule_rules",
        "notification_config",
        "appearance_config",
        "sync_config",
        "agent_quick_prompts",
        "sop_persona",
    ):
        val = getattr(payload, field)
        if val is not None:
            if field == "appearance_config" and isinstance(val, dict):
                cur_app = db.get_setting("appearance_config", {}) or {}
                mode = str(val.get("theme_mode") or cur_app.get("theme_mode") or "system").lower()
                if mode not in ("light", "dark", "system"):
                    mode = "system"
                try:
                    opacity = float(val.get("liquid_glass_opacity", cur_app.get("liquid_glass_opacity", 0.58)))
                except (TypeError, ValueError):
                    opacity = 0.58
                opacity = round(max(0.15, min(0.95, opacity)), 2)
                bg_effect = str(val.get("bg_effect") or cur_app.get("bg_effect") or "stars").lower()
                if bg_effect not in ("stars", "snow", "off"):
                    bg_effect = "stars"
                lg_enabled = bool(val.get("liquid_glass_enabled", cur_app.get("liquid_glass_enabled", True)))
                inter_mode = str(val.get("interaction_mode") or cur_app.get("interaction_mode") or "traditional").lower()
                if inter_mode not in ("traditional", "agent"):
                    inter_mode = "traditional"
                lang = str(val.get("language") or cur_app.get("language") or "zh-CN").strip()
                if lang not in ("zh-CN", "zh-TW", "en", "ja"):
                    lang = "zh-CN"
                val = {
                    "theme_mode": mode,
                    "liquid_glass_opacity": opacity,
                    "liquid_glass_enabled": lg_enabled,
                    "bg_effect": bg_effect,
                    "interaction_mode": inter_mode,
                    "language": lang,
                }
            elif field == "sync_config" and isinstance(val, dict):
                cur_sync = db.get_setting("sync_config", {}) or {}
                auto_en = bool(val.get("auto_sync_enabled", cur_sync.get("auto_sync_enabled", True)))
                try:
                    interval_m = int(val.get("interval_minutes", cur_sync.get("interval_minutes", 3)))
                except (TypeError, ValueError):
                    interval_m = 3
                interval_m = max(1, min(120, interval_m))
                val = {"auto_sync_enabled": auto_en, "interval_minutes": interval_m}
            db.set_setting(field, val)
            if field in ("timezone", "schedule_rules", "review_schedule_rules"):
                changed_schedule = True

    if changed_schedule:
        sop_scheduler.reload_jobs()

    return get_settings()


@router.get("/scheduler/jobs")
def get_scheduler_jobs():
    return {"jobs": sop_scheduler.list_jobs()}


@router.post("/scheduler/trigger/{level}")
async def trigger_scheduled_job(level: str):
    if level not in ("day", "week", "month", "year"):
        raise HTTPException(status_code=400, detail="level 必须为 day / week / month / year。")
    result = await sop_scheduler.run_periodic_planning(level)
    return {"result": result}


@router.post("/scheduler/trigger-review/{level}")
async def trigger_scheduled_review(level: str):
    if level not in ("week", "month", "year"):
        raise HTTPException(status_code=400, detail="level 必须为 week / month / year。")
    result = await sop_scheduler.run_periodic_review(level)
    return {"result": result}


# ---------- Notion Integration ----------
class NotionConfigUpdate(BaseModel):
    enabled: Optional[bool] = None
    token: Optional[str] = None
    parent_page_id: Optional[str] = None
    goals_db_id: Optional[str] = None
    tasks_db_id: Optional[str] = None
    deadlines_db_id: Optional[str] = None
    drafts_db_id: Optional[str] = None
    reviews_db_id: Optional[str] = None
    auto_sync: Optional[bool] = None


class NotionBootstrapRequest(BaseModel):
    token: Optional[str] = None
    parent_page_id: Optional[str] = None


@router.get("/notion/config")
def get_notion_config():
    return {"config": notion_sync.get_config(include_token=False)}


@router.put("/notion/config")
def update_notion_config(payload: NotionConfigUpdate):
    cfg = notion_sync.save_config(payload.model_dump())
    return {"config": cfg}


@router.post("/notion/test")
async def test_notion_connection(payload: Optional[NotionBootstrapRequest] = None):
    try:
        tok = payload.token if payload else None
        return await notion_sync.test_connection(token=tok)
    except NotionSyncError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.post("/notion/bootstrap")
async def bootstrap_notion(payload: NotionBootstrapRequest):
    try:
        return await notion_sync.bootstrap_workspace(
            parent_page_id=payload.parent_page_id,
            token=payload.token,
        )
    except NotionSyncError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.post("/notion/create-deadlines-db")
async def create_notion_deadlines_db(payload: Optional[NotionBootstrapRequest] = None):
    try:
        return await notion_sync.create_deadlines_database(
            parent_page_id=payload.parent_page_id if payload else None,
            token=payload.token if payload else None,
        )
    except NotionSyncError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.post("/notion/sync")
async def sync_all_notion():
    try:
        counts = await notion_sync.sync_all()
        return {"ok": True, "counts": counts}
    except NotionSyncError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


# ---------- Notifications & Web Push ----------
class PushSubscribeRequest(BaseModel):
    endpoint: str
    keys: Dict[str, str]


class PushUnsubscribeRequest(BaseModel):
    endpoint: str


@router.get("/notifications")
def list_notifications():
    return {"notifications": notifier.list_recent(25)}


@router.get("/notifications/vapid-key")
def get_vapid_key():
    return {"public_key": notifier.get_vapid_public_key()}


@router.get("/notifications/subscriptions")
def list_push_subscriptions():
    pub = notifier.get_vapid_public_key()
    return {
        "public_key": pub,
        "web_push_ready": bool(pub),
        "subscriptions": notifier.list_push_subscriptions(),
    }


@router.post("/notifications/subscribe")
def subscribe_push(payload: PushSubscribeRequest, request: Request):
    p256dh = payload.keys.get("p256dh", "")
    auth = payload.keys.get("auth", "")
    if not p256dh or not auth:
        raise HTTPException(status_code=400, detail="缺少 Push 订阅密钥。")
    ua = request.headers.get("user-agent", "")
    return notifier.register_push_subscription(payload.endpoint, p256dh, auth, ua)


@router.delete("/notifications/subscribe")
def unsubscribe_push(payload: PushUnsubscribeRequest):
    if not payload.endpoint.strip():
        raise HTTPException(status_code=400, detail="缺少订阅 endpoint。")
    return notifier.unregister_push_subscription(payload.endpoint)


class MobileHeartbeatRequest(BaseModel):
    device_name: str = ""
    client_type: str = "mobile"


@router.post("/mobile/heartbeat")
def mobile_heartbeat(payload: MobileHeartbeatRequest, request: Request):
    forwarded = request.headers.get("x-forwarded-for", "").strip()
    client_ip = forwarded.split(",")[0].strip() if forwarded else (request.client.host if request.client else "")
    status = notifier.record_mobile_heartbeat(
        client_ip,
        device_name=payload.device_name or request.headers.get("user-agent", "")[:60],
        client_type=payload.client_type or "mobile",
    )
    return {"ok": True, "lan_status": status}


@router.get("/mobile/lan-status")
def get_mobile_lan_status():
    return {"lan_status": notifier.get_mobile_lan_status()}


@router.post("/notifications/test")
async def send_test_notification():
    res = await notifier.notify(
        title="Clotho 测试提醒",
        body="你的 Mac / iPhone 推送通道已联通，周期规划提醒将准时送达！",
        url="/",
    )
    return {"ok": True, "results": res}


# ---------- Growth Profile: 10k-Hour Skill Tree, Emergent Achievements, Plan Challenges & Contracts ----------
class GrowthEquipTitlePayload(BaseModel):
    title: str = Field(..., min_length=1, max_length=60)


class GrowthPrivacyPayload(BaseModel):
    achievement_anonymous: bool = False


class GrowthBenchmarkRefreshPayload(BaseModel):
    tag: Optional[str] = None


class GrowthChallengeGenPayload(BaseModel):
    plan_draft_id: str = ""
    preferred_tags: Optional[List[str]] = None
    count: int = Field(default=3, ge=1, le=3)
    replace_unclaimed: bool = False


class GrowthContractCreatePayload(BaseModel):
    title: str = Field(..., min_length=1, max_length=80)
    tag_name: str = ""
    description: str = ""
    target_metric: str = ""
    linked_goal_id: str = ""
    is_public: bool = True


@router.get("/growth/overview")
@router.get("/profile/skill-tree")
def get_user_growth_overview():
    from backend.services.growth_service import get_growth_overview
    return get_growth_overview()


@router.post("/growth/equip-title")
def equip_growth_title(payload: GrowthEquipTitlePayload):
    from backend.services.growth_service import get_growth_overview
    db.set_setting("equipped_growth_title", payload.title.strip()[:60])
    return {"ok": True, "growth": get_growth_overview()}


@router.post("/growth/privacy")
def update_growth_privacy(payload: GrowthPrivacyPayload):
    from backend.services.growth_service import get_growth_overview
    db.set_setting("achievement_anonymous", bool(payload.achievement_anonymous))
    return {"ok": True, "growth": get_growth_overview()}


@router.post("/growth/benchmarks/refresh")
async def refresh_growth_benchmarks(payload: Optional[GrowthBenchmarkRefreshPayload] = None):
    from backend.services.growth_service import refresh_domain_benchmarks
    tag = payload.tag.strip() if (payload and payload.tag) else None
    return await refresh_domain_benchmarks(target_tag=tag)


@router.post("/growth/challenges/generate")
@router.post("/profile/skill-tree/challenges/generate")
async def generate_skill_challenges(payload: Optional[GrowthChallengeGenPayload] = None):
    from backend.services.growth_service import generate_plan_challenges, get_growth_overview
    created = generate_plan_challenges(
        plan_draft_id=(payload.plan_draft_id if payload else ""),
        preferred_tags=(payload.preferred_tags if payload else None),
        count=(payload.count if payload else 3),
        replace_unclaimed=(payload.replace_unclaimed if payload else False),
    )
    overview = get_growth_overview()
    return {"created": created, "growth": overview, "skill_tree": overview}


@router.post("/growth/challenges/{challenge_id}/swap")
def swap_growth_challenge(challenge_id: str):
    from backend.services.growth_service import swap_challenge
    return swap_challenge(challenge_id)


@router.post("/growth/challenges/{challenge_id}/claim")
@router.post("/profile/skill-tree/challenges/{challenge_id}/accept-task")
def accept_challenge_as_task(challenge_id: str):
    from backend.services.growth_service import claim_challenge_to_today
    try:
        return claim_challenge_to_today(challenge_id)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc))


@router.post("/growth/challenges/{challenge_id}/complete")
@router.post("/profile/skill-tree/challenges/{challenge_id}/complete")
def complete_skill_challenge(challenge_id: str):
    from backend.services.growth_service import complete_challenge_direct
    try:
        return complete_challenge_direct(challenge_id)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc))


@router.delete("/growth/challenges/{challenge_id}")
@router.delete("/profile/skill-tree/challenges/{challenge_id}")
def dismiss_skill_challenge(challenge_id: str):
    from backend.services.growth_service import get_growth_overview
    with db.session() as conn:
        conn.execute("UPDATE user_challenges SET status = 'dismissed' WHERE id = ?", (challenge_id,))
    overview = get_growth_overview()
    return {"ok": True, "growth": overview, "skill_tree": overview}


@router.post("/growth/contracts")
def create_growth_contract(payload: GrowthContractCreatePayload):
    from backend.services.growth_service import create_custom_contract
    try:
        return create_custom_contract(
            title=payload.title,
            tag_name=payload.tag_name,
            description=payload.description,
            target_metric=payload.target_metric,
            linked_goal_id=payload.linked_goal_id,
            is_public=payload.is_public,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.post("/growth/contracts/{contract_id}/complete")
def complete_growth_contract(contract_id: str):
    from backend.services.growth_service import complete_custom_contract
    try:
        return complete_custom_contract(contract_id)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc))


@router.delete("/growth/contracts/{contract_id}")
def delete_growth_contract(contract_id: str):
    from backend.services.growth_service import delete_custom_contract
    return delete_custom_contract(contract_id)
