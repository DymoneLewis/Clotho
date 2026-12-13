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


# ---------- User Skill Tree, Achievements & Mini Challenges ----------
def _compute_skill_tree_snapshot() -> Dict[str, Any]:
    with db.session() as conn:
        tag_rows = conn.execute(
            "SELECT DISTINCT name FROM goal_tags WHERE deleted_at = '' ORDER BY created_at ASC"
        ).fetchall()
        goals = [
            dict(r)
            for r in conn.execute(
                "SELECT id, title, level, progress, tag, status FROM goals WHERE deleted_at = '' AND is_draft = 0"
            ).fetchall()
        ]
        krs = [
            dict(r)
            for r in conn.execute(
                "SELECT id, goal_id, title, progress, current_value, target_value, tag FROM key_results"
            ).fetchall()
        ]
        tasks = [
            dict(r)
            for r in conn.execute(
                "SELECT id, title, priority, status, duration_minutes, goal_id, recurrence_rule, schedule_mode FROM tasks WHERE deleted_at = '' AND status != 'cancelled'"
            ).fetchall()
        ]
        review_cnt = int(
            conn.execute("SELECT COUNT(*) AS c FROM reviews WHERE deleted_at = ''").fetchone()["c"]
        )
        challenges = [
            dict(r)
            for r in conn.execute(
                "SELECT * FROM user_challenges WHERE status != 'dismissed' ORDER BY CASE WHEN status = 'active' THEN 0 ELSE 1 END, created_at DESC LIMIT 20"
            ).fetchall()
        ]

    tag_set: List[str] = []
    for r in tag_rows:
        nm = str(r["name"] or "").strip()
        if nm and nm not in tag_set:
            tag_set.append(nm)
    for g in goals:
        nm = str(g.get("tag") or "").strip()
        if nm and nm not in tag_set:
            tag_set.append(nm)
    for kr in krs:
        nm = str(kr.get("tag") or "").strip()
        if nm and nm not in tag_set:
            tag_set.append(nm)
    if not tag_set:
        tag_set = ["效率精进"]

    done_tasks = [t for t in tasks if t["status"] in ("done", "deferred_done")]
    p0_tasks = [t for t in tasks if t["priority"] == "P0"]
    p0_done = [t for t in p0_tasks if t["status"] in ("done", "deferred_done")]
    p0_rate = round((len(p0_done) / len(p0_tasks)) * 100) if p0_tasks else 0
    recur_cnt = sum(1 for t in tasks if t.get("recurrence_rule"))
    loose_done_cnt = sum(1 for t in done_tasks if t.get("schedule_mode") == "loose")
    comp_challenges = [c for c in challenges if c["status"] == "completed"]

    branches: List[Dict[str, Any]] = []
    total_xp = 0
    total_lit_nodes = 0

    for tag in tag_set:
        t_goals = [g for g in goals if (g.get("tag") or "").strip() == tag]
        t_goal_ids = {g["id"] for g in t_goals}
        t_krs = [kr for kr in krs if (kr.get("tag") or "").strip() == tag or kr["goal_id"] in t_goal_ids]
        for kr in t_krs:
            t_goal_ids.add(kr["goal_id"])
        t_done = [
            t
            for t in done_tasks
            if (t.get("goal_id") and t["goal_id"] in t_goal_ids) or (tag != "效率精进" and tag in (t.get("title") or ""))
        ]
        if tag == "效率精进" and not t_done:
            t_done = done_tasks
        t_ch_done = [c for c in comp_challenges if (c.get("tag_name") or "").strip() == tag]

        def _kr_pct(kr: Dict[str, Any]) -> float:
            p = float(kr.get("progress") or 0)
            if p > 0:
                return min(100.0, p)
            cv = float(kr.get("current_value") or 0)
            tv = float(kr.get("target_value") or 0)
            if cv > 0 and tv > 0:
                return min(100.0, (cv / tv) * 100.0)
            return 0.0

        prog_vals = [_kr_pct(kr) for kr in t_krs] or [float(g.get("progress") or 0) for g in t_goals]
        avg_prog = round(sum(prog_vals) / len(prog_vals)) if prog_vals else 0
        focus_mins = sum(int(t.get("duration_minutes") or 0) for t in t_done)

        xp = (
            len(t_goals) * 20
            + len(t_done) * 18
            + int(avg_prog * 1.5)
            + sum(int(c.get("xp_reward") or 30) for c in t_ch_done)
        )
        level = 1 + min(4, xp // 80)
        next_level_xp = level * 80
        level_pct = min(100, round(((xp % 80) / 80) * 100)) if level < 5 else 100
        tier_names = ["启程", "进阶", "熟练", "精通", "大师"]
        level_title = f"Lv.{level} {tier_names[min(4, level - 1)]}"

        nodes = [
            {
                "id": f"{tag}-n1",
                "title": "立意启程",
                "requirement": "建立目标或完成 1 次推进",
                "condition": "建立目标或完成 1 次推进",
                "unlocked": len(t_goals) >= 1 or len(t_krs) >= 1 or len(t_done) >= 1,
            },
            {
                "id": f"{tag}-n2",
                "title": "稳定节奏",
                "requirement": "进度 ≥ 25% 或累计完成 3 项日程",
                "condition": "进度 ≥ 25% 或完成 3 项",
                "unlocked": avg_prog >= 25 or len(t_done) >= 3 or len(t_ch_done) >= 1,
            },
            {
                "id": f"{tag}-n3",
                "title": "深度突破",
                "requirement": "进度 ≥ 60% 或累计完成 8 项日程",
                "condition": "进度 ≥ 60% 或完成 8 项",
                "unlocked": avg_prog >= 60 or len(t_done) >= 8 or xp >= 160,
            },
            {
                "id": f"{tag}-n4",
                "title": "炉火纯青",
                "requirement": "进度 ≥ 90% 或达到 Lv.4",
                "condition": "进度 ≥ 90% 或 Lv.4",
                "unlocked": avg_prog >= 90 or level >= 4,
            },
        ]
        lit_cnt = sum(1 for n in nodes if n["unlocked"])
        total_lit_nodes += lit_cnt
        total_xp += xp
        branch_palette = ["#3b82f6", "#10b981", "#8b5cf6", "#f59e0b", "#ec4899", "#06b6d4", "#6366f1", "#14b8a6"]
        branch_color = branch_palette[len(branches) % len(branch_palette)]

        branches.append(
            {
                "tag": tag,
                "tag_name": tag,
                "color": branch_color,
                "level": level,
                "level_title": level_title,
                "xp": xp,
                "next_level_xp": next_level_xp,
                "level_pct": level_pct,
                "avg_progress": avg_prog,
                "goals_count": len(t_goals),
                "goal_count": len(t_goals),
                "krs_count": len(t_krs),
                "completed_tasks": len(t_done),
                "focus_hours": round(focus_mins / 60.0, 1),
                "lit_nodes": lit_cnt,
                "unlocked_nodes": lit_cnt,
                "total_nodes": len(nodes),
                "nodes": nodes,
            }
        )

    branches.sort(key=lambda b: (-b["xp"], -b["avg_progress"], b["tag"]))

    achievements = [
        {
            "id": "ach_first_task",
            "title": "初织经纬",
            "desc": "完成第 1 项日程任务",
            "unlocked": len(done_tasks) >= 1,
            "current": min(1, len(done_tasks)),
            "target": 1,
            "xp": 20,
        },
        {
            "id": "ach_ten_tasks",
            "title": "十步成章",
            "desc": "累计完成 10 项日程任务",
            "unlocked": len(done_tasks) >= 10,
            "current": min(10, len(done_tasks)),
            "target": 10,
            "xp": 50,
        },
        {
            "id": "ach_p0_guard",
            "title": "P0 守护者",
            "desc": "至少完成 3 项 P0 且 P0 达成率 ≥ 80%",
            "unlocked": len(p0_done) >= 3 and p0_rate >= 80,
            "current": p0_rate if len(p0_done) >= 3 else len(p0_done),
            "target": 80 if len(p0_done) >= 3 else 3,
            "xp": 60,
        },
        {
            "id": "ach_recur",
            "title": "节律建筑师",
            "desc": "建立第 1 个周期性定点日程",
            "unlocked": recur_cnt >= 1,
            "current": min(1, recur_cnt),
            "target": 1,
            "xp": 30,
        },
        {
            "id": "ach_loose",
            "title": "松散节奏师",
            "desc": "完成第 1 次松散时段低成本结算",
            "unlocked": loose_done_cnt >= 1,
            "current": min(1, loose_done_cnt),
            "target": 1,
            "xp": 30,
        },
        {
            "id": "ach_review",
            "title": "复盘觉察",
            "desc": "生成第 1 份周期客观复盘",
            "unlocked": review_cnt >= 1,
            "current": min(1, review_cnt),
            "target": 1,
            "xp": 40,
        },
        {
            "id": "ach_skill_3",
            "title": "多维探索",
            "desc": "点亮至少 3 个目标技能节点",
            "unlocked": total_lit_nodes >= 3,
            "current": min(3, total_lit_nodes),
            "target": 3,
            "xp": 50,
        },
        {
            "id": "ach_challenge",
            "title": "破局挑战者",
            "desc": "完成第 1 个小挑战任务",
            "unlocked": len(comp_challenges) >= 1,
            "current": min(1, len(comp_challenges)),
            "target": 1,
            "xp": 40,
        },
    ]

    for a in achievements:
        a["description"] = a["desc"]

    ach_xp = sum(a["xp"] for a in achievements if a["unlocked"])
    total_xp += ach_xp
    overall_level = 1 + total_xp // 150
    level_xp = total_xp % 150

    active_challenges = [
        {**c, "reward_xp": c.get("xp_reward", 30), "duration_minutes": 30}
        for c in challenges
        if c.get("status") == "active"
    ]
    done_challenges_list = [
        {**c, "reward_xp": c.get("xp_reward", 30), "duration_minutes": 30}
        for c in challenges
        if c.get("status") == "completed"
    ]

    return {
        "summary": {
            "level": overall_level,
            "overall_level": overall_level,
            "total_xp": total_xp,
            "level_xp": level_xp,
            "next_level_xp": 150,
            "level_pct": min(100, round((level_xp / 150) * 100)),
            "lit_nodes": total_lit_nodes,
            "unlocked_nodes": total_lit_nodes,
            "total_nodes": sum(b["total_nodes"] for b in branches),
            "unlocked_achievements": sum(1 for a in achievements if a["unlocked"]),
            "total_achievements": len(achievements),
            "completed_challenges": len(comp_challenges),
            "completed_tasks": len(done_tasks),
        },
        "branches": branches,
        "achievements": achievements,
        "challenges": active_challenges,
        "completed_challenges": done_challenges_list,
    }


@router.get("/profile/skill-tree")
def get_user_skill_tree():
    return _compute_skill_tree_snapshot()


@router.post("/profile/skill-tree/challenges/generate")
async def generate_skill_challenges():
    snap = _compute_skill_tree_snapshot()
    branches = snap["branches"]
    ranked = sorted(branches, key=lambda b: (b["avg_progress"], b["completed_tasks"]))
    pick_tags = [b["tag"] for b in ranked[:3]] or ["效率精进"]

    now = utc_now_iso()
    created: List[Dict[str, Any]] = []
    templates = [
        ("25 分钟极简启动", "围绕「{tag}」挑一个最小切入点，开启 25 分钟无干扰专注即可打卡。", 30),
        ("微产出留痕挑战", "在「{tag}」方向完成 1 份可展示的小产出（草稿、笔记或一次练习），并记录一句话进展。", 40),
        ("连续突破冲刺", "今天优先完成 1 项「{tag}」相关 P0 任务，为对应技能点充能。", 45),
    ]

    with db.session() as conn:
        existing_active = {
            r["title"]
            for r in conn.execute("SELECT title FROM user_challenges WHERE status = 'active'").fetchall()
        }
        for idx, tag in enumerate(pick_tags):
            tpl_title, tpl_desc, xp = templates[idx % len(templates)]
            full_title = f"{tag} · {tpl_title}"
            if full_title in existing_active:
                full_title = f"{tag} · 轻量推进冲刺 #{idx + 1}"
            cid = new_id("chl")
            conn.execute(
                """
                INSERT INTO user_challenges (id, tag_name, title, description, xp_reward, status, created_at, completed_at)
                VALUES (?, ?, ?, ?, ?, 'active', ?, '')
                """,
                (cid, tag, full_title, tpl_desc.format(tag=tag), xp, now),
            )
            created.append({"id": cid, "tag_name": tag, "title": full_title, "xp_reward": xp})

    return {"created": created, "skill_tree": _compute_skill_tree_snapshot()}


@router.post("/profile/skill-tree/challenges/{challenge_id}/complete")
def complete_skill_challenge(challenge_id: str):
    now = utc_now_iso()
    with db.session() as conn:
        row = conn.execute("SELECT id, status, xp_reward FROM user_challenges WHERE id = ?", (challenge_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="挑战任务不存在。")
        xp_earned = int(row["xp_reward"] or 30)
        conn.execute(
            "UPDATE user_challenges SET status = 'completed', completed_at = ? WHERE id = ?",
            (now, challenge_id),
        )
    return {"ok": True, "xp_earned": xp_earned, "skill_tree": _compute_skill_tree_snapshot()}


@router.post("/profile/skill-tree/challenges/{challenge_id}/accept-task")
def accept_challenge_as_task(challenge_id: str):
    now = utc_now_iso()
    tz_name = db.get_setting("timezone", "Asia/Shanghai")
    today_str = get_local_now(tz_name).strftime("%Y-%m-%d")
    with db.session() as conn:
        row = conn.execute("SELECT * FROM user_challenges WHERE id = ?", (challenge_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="挑战任务不存在。")
        tid = new_id("tsk")
        conn.execute(
            """
            INSERT INTO tasks (
                id, title, description, priority, plan_level, scheduled_date,
                start_time, end_time, duration_minutes, remind_before_minutes,
                remind_at, reminder_sent_at, status, is_locked, defer_reason,
                progress_note, completed_at, deleted_at,
                recurrence_rule, recurrence_series_id, recurrence_end_date,
                schedule_mode, time_slot_label, sub_items_json,
                goal_id, notion_page_id, created_at, updated_at
            )
            VALUES (?, ?, ?, 'P1', 'day', ?, '', '', 30, NULL, '', '', 'todo', 0, '', '', '', '', '', '', '', 'exact', '', '[]', NULL, '', ?, ?)
            """,
            (tid, f"挑战：{row['title']}", row["description"] or "", today_str, now, now),
        )
        task_row = dict(conn.execute("SELECT * FROM tasks WHERE id = ?", (tid,)).fetchone())
    return {"ok": True, "task": task_row}


@router.delete("/profile/skill-tree/challenges/{challenge_id}")
def dismiss_skill_challenge(challenge_id: str):
    with db.session() as conn:
        conn.execute("UPDATE user_challenges SET status = 'dismissed' WHERE id = ?", (challenge_id,))
    return {"ok": True, "skill_tree": _compute_skill_tree_snapshot()}
