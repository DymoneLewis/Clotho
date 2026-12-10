from __future__ import annotations

import asyncio
from datetime import datetime, timedelta
from typing import Any, Dict, List, Optional, Set

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, Field

from backend.auth import require_auth
from backend.database import db, new_id, utc_now_iso
from backend.services.llm_router import LLMError
from backend.services.notifier import notifier
from backend.services.notion_sync import notion_sync
from backend.services.sop_engine import compute_objective_progress, get_local_now, next_period_key, sop_engine
from backend.services.trash_service import trash_service

router = APIRouter(prefix="/api", tags=["planning"], dependencies=[Depends(require_auth)])
_BACKGROUND_TASKS: Set[asyncio.Task] = set()


# ---------- OKR Goals & Key Results ----------
class KeyResultInput(BaseModel):
    id: Optional[str] = None
    title: str = Field(..., min_length=1, max_length=240)
    tag: str = ""
    metric_name: str = ""
    criteria: str = ""
    target_value: float = 100.0
    current_value: float = 0.0
    unit: str = "%"
    weight: int = Field(default=0, ge=0, le=100)
    progress: int = Field(default=0, ge=0, le=100)


class KeyResultPatch(BaseModel):
    title: Optional[str] = None
    tag: Optional[str] = None
    metric_name: Optional[str] = None
    criteria: Optional[str] = None
    target_value: Optional[float] = None
    current_value: Optional[float] = None
    unit: Optional[str] = None
    weight: Optional[int] = Field(default=None, ge=0, le=100)
    progress: Optional[int] = Field(default=None, ge=0, le=100)


class ExtractKRRequest(BaseModel):
    raw_text: str = Field(..., min_length=2, max_length=3000)
    objective_title: str = ""
    level: str = Field(default="month", pattern="^(year|month|week)$")
    period_key: str = ""
    goal_id: Optional[str] = None
    provider_id: Optional[str] = None


class DecomposeWeeklyRequest(BaseModel):
    week_period_key: str = Field(..., min_length=6, max_length=20)
    user_focus: str = ""
    provider_id: Optional[str] = None


class AnnualWizardStepRequest(BaseModel):
    period_key: str = Field(default="", max_length=20)
    user_input: str = Field(..., min_length=1, max_length=3000)
    current_draft: Optional[Dict[str, Any]] = None
    answers: List[Dict[str, Any]] = Field(default_factory=list)
    round_num: int = Field(default=1, ge=1, le=20)
    provider_id: Optional[str] = None


class DecomposeMonthlyRequest(BaseModel):
    month_period_keys: List[str] = Field(default_factory=list)
    month_period_key: Optional[str] = None
    user_focus: str = ""
    provider_id: Optional[str] = None


class GoalCreate(BaseModel):
    title: str = Field(..., min_length=1, max_length=200)
    description: str = ""
    tag: str = ""
    level: str = Field(..., pattern="^(year|month|week)$")
    period_key: str = Field(..., min_length=4, max_length=20)
    parent_id: Optional[str] = None
    progress: int = Field(default=0, ge=0, le=100)
    is_draft: bool = False
    key_results: List[KeyResultInput] = Field(default_factory=list)


class GoalPatch(BaseModel):
    title: Optional[str] = None
    description: Optional[str] = None
    tag: Optional[str] = None
    level: Optional[str] = None
    period_key: Optional[str] = None
    status: Optional[str] = None
    is_draft: Optional[bool] = None
    progress: Optional[int] = Field(default=None, ge=0, le=100)
    parent_id: Optional[str] = None
    key_results: Optional[List[KeyResultInput]] = None


class GoalTagCreate(BaseModel):
    year_key: str = Field(..., min_length=4, max_length=10)
    name: str = Field(..., min_length=1, max_length=16)


class GoalTagPatch(BaseModel):
    name: str = Field(..., min_length=1, max_length=16)


class GoalTagBackfillRequest(BaseModel):
    year_key: str = Field(default="", max_length=10)
    force: bool = False
    provider_id: Optional[str] = None


def _attach_krs(conn, goals: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    if not goals:
        return []
    ids = [g["id"] for g in goals]
    placeholders = ",".join("?" for _ in ids)
    rows = conn.execute(
        f"SELECT * FROM key_results WHERE goal_id IN ({placeholders}) ORDER BY sort_order ASC, created_at ASC",
        ids,
    ).fetchall()
    by_goal: Dict[str, List[Dict[str, Any]]] = {}
    for r in rows:
        by_goal.setdefault(r["goal_id"], []).append(dict(r))
    for g in goals:
        krs = by_goal.get(g["id"], [])
        g["key_results"] = krs
        g["weight_total"] = sum(int(k.get("weight", 0) or 0) for k in krs)
    return goals


def _recalculate_goal_progress(conn, goal_id: str) -> None:
    krs = [
        dict(r)
        for r in conn.execute("SELECT weight, progress FROM key_results WHERE goal_id = ?", (goal_id,)).fetchall()
    ]
    rolled = compute_objective_progress(krs)
    if rolled is None:
        return
    status = "completed" if rolled >= 100 else "active"
    conn.execute(
        "UPDATE goals SET progress = ?, status = CASE WHEN status IN ('paused','archived') THEN status ELSE ? END, updated_at = ? WHERE id = ?",
        (rolled, status, utc_now_iso(), goal_id),
    )


async def _try_notion(coro) -> Optional[str]:
    cfg = notion_sync.get_config(include_token=False)
    if not cfg["enabled"] or not cfg["auto_sync"]:
        coro.close()
        return None
    try:
        await coro
        return None
    except Exception as exc:
        return str(exc)


@router.post("/goals/extract-krs")
async def extract_goal_krs(payload: ExtractKRRequest):
    try:
        result = await sop_engine.extract_okr_krs(
            raw_text=payload.raw_text,
            objective_title=payload.objective_title,
            level=payload.level,
            period_key=payload.period_key,
            provider_id=payload.provider_id,
        )
        return result
    except (LLMError, ValueError) as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.post("/goals/extract-krs-async")
async def extract_goal_krs_async(payload: ExtractKRRequest):
    """Create (or update) a draft OKR immediately and extract KRs asynchronously in background."""
    now = utc_now_iso()
    user_title = payload.objective_title.strip()
    auto_title = False
    if not user_title:
        auto_title = True
        snippet = payload.raw_text.strip().splitlines()[0][:24]
        user_title = f"{snippet}…" if len(payload.raw_text.strip()) > 24 else snippet
    period = payload.period_key.strip() or "2026-12"

    with db.session() as conn:
        if payload.goal_id:
            existing = conn.execute("SELECT * FROM goals WHERE id = ?", (payload.goal_id,)).fetchone()
            if not existing:
                raise HTTPException(status_code=404, detail="目标不存在。")
            gid = payload.goal_id
            conn.execute(
                """
                UPDATE goals
                SET title = ?, description = ?, level = ?, period_key = ?,
                    extraction_status = 'pending', extraction_progress = 10,
                    extraction_step = '已加入后台队列，准备调用 AI 提炼…',
                    extraction_error = '', updated_at = ?
                WHERE id = ?
                """,
                (user_title, payload.raw_text.strip(), payload.level, period, now, gid),
            )
        else:
            gid = new_id("gol")
            conn.execute(
                """
                INSERT INTO goals (
                    id, title, description, level, period_key, parent_id, status, progress,
                    is_draft, ai_rationale, extraction_status, extraction_step, extraction_progress,
                    extraction_error, extraction_model, notion_page_id, created_at, updated_at
                )
                VALUES (?, ?, ?, ?, ?, NULL, 'active', 0, 1, '', 'pending', '已创建 OKR 草稿，准备启动后台 AI 提炼…', 10, '', '', '', ?, ?)
                """,
                (gid, user_title, payload.raw_text.strip(), payload.level, period, now, now),
            )
        row = dict(conn.execute("SELECT * FROM goals WHERE id = ?", (gid,)).fetchone())
        enriched = _attach_krs(conn, [row])[0]

    task = asyncio.create_task(
        sop_engine.run_okr_extraction_job(
            goal_id=gid,
            raw_text=payload.raw_text,
            objective_title="" if auto_title else user_title,
            level=payload.level,
            period_key=period,
            provider_id=payload.provider_id,
            replace_title_if_auto=auto_title,
        )
    )
    _BACKGROUND_TASKS.add(task)
    task.add_done_callback(_BACKGROUND_TASKS.discard)

    return {"ok": True, "goal": enriched}


@router.get("/goals/extraction-jobs")
def list_goal_extraction_jobs():
    with db.session() as conn:
        rows = [
            dict(r)
            for r in conn.execute(
                """
                SELECT * FROM goals
                WHERE deleted_at = '' AND (extraction_status != 'idle' OR is_draft = 1)
                ORDER BY CASE WHEN extraction_status IN ('pending', 'running') THEN 0 ELSE 1 END, updated_at DESC
                LIMIT 20
                """
            ).fetchall()
        ]
        enriched = _attach_krs(conn, rows)
    active_count = sum(1 for g in enriched if g.get("extraction_status") in ("pending", "running"))
    return {"jobs": enriched, "active_count": active_count}


@router.post("/goals/annual-wizard/step")
async def annual_goal_wizard_step(payload: AnnualWizardStepRequest):
    tz_name = db.get_setting("timezone", "Asia/Shanghai")
    now = get_local_now(tz_name)
    period_key = (payload.period_key or "").strip() or str(now.year)
    try:
        result = await sop_engine.run_annual_goal_wizard_step(
            period_key=period_key,
            user_input=payload.user_input,
            current_draft=payload.current_draft,
            answers=payload.answers,
            round_num=payload.round_num,
            provider_id=payload.provider_id,
        )
        return {"ok": True, **result}
    except (LLMError, ValueError) as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.post("/goals/{goal_id}/decompose-monthly-async")
async def decompose_annual_goal_to_monthly_async(goal_id: str, payload: DecomposeMonthlyRequest):
    """Create draft Monthly OKR(s) linked to an Annual OKR and decompose KRs asynchronously."""
    now = utc_now_iso()
    tz_name = db.get_setting("timezone", "Asia/Shanghai")
    local_now = get_local_now(tz_name)
    keys = [k.strip() for k in (payload.month_period_keys or []) if k.strip()]
    if not keys and payload.month_period_key and payload.month_period_key.strip():
        keys = [payload.month_period_key.strip()]
    if not keys:
        keys = [f"{local_now.year}-{local_now.month:02d}"]
    keys = keys[:4]

    created_goals: List[Dict[str, Any]] = []
    with db.session() as conn:
        yg = conn.execute("SELECT * FROM goals WHERE id = ?", (goal_id,)).fetchone()
        if not yg:
            raise HTTPException(status_code=404, detail="未找到对应的年度 OKR。")
        if yg["level"] != "year":
            raise HTTPException(status_code=400, detail="仅支持从年度 OKR 拆解生成月度 OKR。")

        for mk in keys:
            mid = new_id("gol")
            placeholder_title = f"{mk} 推进「{yg['title'][:18]}」"
            conn.execute(
                """
                INSERT INTO goals (
                    id, title, description, level, period_key, parent_id, status, progress,
                    is_draft, ai_rationale, extraction_status, extraction_step, extraction_progress,
                    extraction_error, extraction_model, notion_page_id, created_at, updated_at
                )
                VALUES (?, ?, ?, 'month', ?, ?, 'active', 0, 1, '', 'pending', '已创建月度 OKR 草稿，正在按年度目标拆解…', 10, '', '', '', ?, ?)
                """,
                (mid, placeholder_title, f"拆解自年度 OKR：{yg['title']}", mk, goal_id, now, now),
            )
            row = dict(conn.execute("SELECT * FROM goals WHERE id = ?", (mid,)).fetchone())
            created_goals.append(_attach_krs(conn, [row])[0])

    for g_obj in created_goals:
        task = asyncio.create_task(
            sop_engine.run_monthly_okr_decomposition_job(
                month_goal_id=g_obj["id"],
                year_goal_id=goal_id,
                month_period_key=g_obj["period_key"],
                user_focus=payload.user_focus.strip(),
                provider_id=payload.provider_id,
            )
        )
        _BACKGROUND_TASKS.add(task)
        task.add_done_callback(_BACKGROUND_TASKS.discard)

    return {"ok": True, "goals": created_goals, "goal": created_goals[0]}


@router.post("/goals/{goal_id}/decompose-weekly-async")
async def decompose_monthly_goal_to_weekly_async(goal_id: str, payload: DecomposeWeeklyRequest):
    """Create a draft Weekly OKR linked to a Monthly OKR and decompose its KRs asynchronously."""
    now = utc_now_iso()
    week_key = payload.week_period_key.strip()
    with db.session() as conn:
        mg = conn.execute("SELECT * FROM goals WHERE id = ?", (goal_id,)).fetchone()
        if not mg:
            raise HTTPException(status_code=404, detail="未找到对应的月度 OKR。")
        if mg["level"] != "month":
            raise HTTPException(status_code=400, detail="仅支持从月度 OKR 拆解生成周度 OKR。")

        wid = new_id("gol")
        placeholder_title = f"{week_key} 推进「{mg['title'][:20]}」"
        conn.execute(
            """
            INSERT INTO goals (
                id, title, description, level, period_key, parent_id, status, progress,
                is_draft, ai_rationale, extraction_status, extraction_step, extraction_progress,
                extraction_error, extraction_model, notion_page_id, created_at, updated_at
            )
            VALUES (?, ?, ?, 'week', ?, ?, 'active', 0, 1, '', 'pending', '已创建周度 OKR 草稿，正在按月度 OKR 缺口拆解…', 10, '', '', '', ?, ?)
            """,
            (wid, placeholder_title, f"拆解自月度 OKR：{mg['title']}", week_key, goal_id, now, now),
        )
        row = dict(conn.execute("SELECT * FROM goals WHERE id = ?", (wid,)).fetchone())
        enriched = _attach_krs(conn, [row])[0]

    task = asyncio.create_task(
        sop_engine.run_weekly_okr_decomposition_job(
            week_goal_id=wid,
            month_goal_id=goal_id,
            week_period_key=week_key,
            user_focus=payload.user_focus.strip(),
            provider_id=payload.provider_id,
        )
    )
    _BACKGROUND_TASKS.add(task)
    task.add_done_callback(_BACKGROUND_TASKS.discard)
    return {"ok": True, "goal": enriched}


@router.post("/goals/{goal_id}/publish")
async def publish_draft_goal(goal_id: str):
    now = utc_now_iso()
    with db.session() as conn:
        row = conn.execute("SELECT * FROM goals WHERE id = ?", (goal_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="目标不存在。")
        conn.execute("UPDATE goals SET is_draft = 0, updated_at = ? WHERE id = ?", (now, goal_id))
        updated = dict(conn.execute("SELECT * FROM goals WHERE id = ?", (goal_id,)).fetchone())
        enriched = _attach_krs(conn, [updated])[0]
    warning = await _try_notion(notion_sync.sync_goal(goal_id))
    return {"goal": enriched, "notion_warning": warning}


@router.get("/goals")
def list_goals(level: Optional[str] = None, period_key: Optional[str] = None, status: Optional[str] = None):
    clauses = ["deleted_at = ''"]
    params: List[Any] = []
    if level:
        clauses.append("level = ?")
        params.append(level)
    if period_key:
        clauses.append("period_key = ?")
        params.append(period_key)
    if status:
        clauses.append("status = ?")
        params.append(status)
    where = f"WHERE {' AND '.join(clauses)}" if clauses else ""
    with db.session() as conn:
        rows = [
            dict(r)
            for r in conn.execute(
                f"SELECT * FROM goals {where} ORDER BY level ASC, period_key DESC, created_at ASC", params
            ).fetchall()
        ]
        enriched = _attach_krs(conn, rows)
    return {"goals": enriched}


@router.post("/goals")
async def create_goal(payload: GoalCreate):
    gid = new_id("gol")
    now = utc_now_iso()
    yk = sop_engine._year_key_from_period(payload.period_key)
    need_auto_tag = False
    with db.session() as conn:
        if payload.level == "year":
            sop_engine.register_annual_tags(conn, yk, [payload.tag] + [kr.tag for kr in payload.key_results])
        pool = sop_engine._list_year_tag_names_conn(conn, yk)
        goal_tag = sop_engine._enforce_tag_pool(payload.tag, pool, allow_empty=True)
        conn.execute(
            """
            INSERT INTO goals (id, title, description, tag, level, period_key, parent_id, status, progress, is_draft, notion_page_id, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, '', ?, ?)
            """,
            (gid, payload.title.strip(), payload.description, goal_tag, payload.level, payload.period_key, payload.parent_id, payload.progress, 1 if payload.is_draft else 0, now, now),
        )
        for idx, kr in enumerate(payload.key_results):
            kr_id = new_id("kr")
            kr_tag = sop_engine._enforce_tag_pool(kr.tag or goal_tag, pool, allow_empty=True)
            if payload.level == "year" and not kr_tag:
                need_auto_tag = True
            conn.execute(
                """
                INSERT INTO key_results (id, goal_id, title, metric_name, criteria, tag, target_value, current_value, unit, weight, progress, sort_order, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    kr_id,
                    gid,
                    kr.title.strip(),
                    kr.metric_name.strip(),
                    kr.criteria.strip(),
                    kr_tag,
                    kr.target_value,
                    kr.current_value,
                    kr.unit.strip() or "%",
                    kr.weight,
                    kr.progress,
                    idx,
                    now,
                    now,
                ),
            )
        if payload.key_results:
            _recalculate_goal_progress(conn, gid)
        elif payload.level == "year" and not goal_tag:
            need_auto_tag = True
        row = dict(conn.execute("SELECT * FROM goals WHERE id = ?", (gid,)).fetchone())
        enriched = _attach_krs(conn, [row])[0]
    if need_auto_tag:
        task = asyncio.create_task(sop_engine.auto_tag_annual_goal(gid))
        _BACKGROUND_TASKS.add(task)
        task.add_done_callback(_BACKGROUND_TASKS.discard)
    warning = await _try_notion(notion_sync.sync_goal(gid))
    return {"goal": enriched, "notion_warning": warning}


@router.patch("/goals/{goal_id}")
async def update_goal(goal_id: str, payload: GoalPatch):
    if payload.progress is not None:
        raise HTTPException(
            status_code=400,
            detail="OKR 目标进度不允许手动修改，请前往「周期复盘」生成复盘报告自动评估回写。",
        )
    now = utc_now_iso()
    with db.session() as conn:
        row = conn.execute("SELECT * FROM goals WHERE id = ?", (goal_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="目标不存在。")
        eff_level = payload.level if (payload.level in ("year", "month", "week")) else row["level"]
        eff_period = payload.period_key.strip() if payload.period_key is not None else row["period_key"]
        yk = sop_engine._year_key_from_period(eff_period)
        if eff_level == "year":
            cand_tags = ([payload.tag] if payload.tag else []) + ([kr.tag for kr in (payload.key_results or []) if kr.tag])
            if cand_tags:
                sop_engine.register_annual_tags(conn, yk, cand_tags)
        pool = sop_engine._list_year_tag_names_conn(conn, yk)

        updates: Dict[str, Any] = {}
        if payload.title is not None:
            updates["title"] = payload.title.strip()
        if payload.description is not None:
            updates["description"] = payload.description
        if payload.tag is not None:
            updates["tag"] = sop_engine._enforce_tag_pool(payload.tag, pool, allow_empty=True) if payload.tag.strip() else ""
        if payload.level is not None and payload.level in ("year", "month", "week"):
            updates["level"] = payload.level
        if payload.period_key is not None:
            updates["period_key"] = payload.period_key.strip()
        if payload.status is not None:
            updates["status"] = payload.status
        if payload.is_draft is not None:
            updates["is_draft"] = 1 if payload.is_draft else 0
        if payload.parent_id is not None:
            updates["parent_id"] = payload.parent_id or None
        updates["updated_at"] = now
        set_sql = ", ".join(f"{k} = ?" for k in updates.keys())
        conn.execute(f"UPDATE goals SET {set_sql} WHERE id = ?", list(updates.values()) + [goal_id])

        if payload.key_results is not None:
            # Preserve existing review-written progress & current_value for matched KR IDs
            existing_krs = {
                r["id"]: dict(r)
                for r in conn.execute("SELECT id, current_value, progress FROM key_results WHERE goal_id = ?", (goal_id,)).fetchall()
            }
            conn.execute("DELETE FROM key_results WHERE goal_id = ?", (goal_id,))
            for idx, kr in enumerate(payload.key_results):
                kr_id = kr.id if (kr.id and kr.id.startswith("kr_")) else new_id("kr")
                prev = existing_krs.get(kr_id)
                cur_val = prev["current_value"] if prev else 0.0
                pct_val = prev["progress"] if prev else 0
                kr_tag = sop_engine._enforce_tag_pool(kr.tag, pool, allow_empty=True) if kr.tag.strip() else ""
                conn.execute(
                    """
                    INSERT INTO key_results (id, goal_id, title, metric_name, criteria, tag, target_value, current_value, unit, weight, progress, sort_order, created_at, updated_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        kr_id,
                        goal_id,
                        kr.title.strip(),
                        kr.metric_name.strip(),
                        kr.criteria.strip(),
                        kr_tag,
                        kr.target_value,
                        cur_val,
                        kr.unit.strip() or "%",
                        kr.weight,
                        pct_val,
                        idx,
                        now,
                        now,
                    ),
                )
            _recalculate_goal_progress(conn, goal_id)

        updated = dict(conn.execute("SELECT * FROM goals WHERE id = ?", (goal_id,)).fetchone())
        enriched = _attach_krs(conn, [updated])[0]

    warning = await _try_notion(notion_sync.sync_goal(goal_id))
    return {"goal": enriched, "notion_warning": warning}


@router.patch("/goals/{goal_id}/krs/{kr_id}")
async def update_key_result(goal_id: str, kr_id: str, payload: KeyResultPatch):
    if payload.progress is not None or payload.current_value is not None:
        raise HTTPException(
            status_code=400,
            detail="KR 进度与当前值不允许手动修改，请通过「周期复盘」生成复盘报告自动评估回写。",
        )
    now = utc_now_iso()
    with db.session() as conn:
        kr = conn.execute("SELECT * FROM key_results WHERE id = ? AND goal_id = ?", (kr_id, goal_id)).fetchone()
        if not kr:
            raise HTTPException(status_code=404, detail="未找到该关键结果（KR）。")
        g_row = conn.execute("SELECT level, period_key FROM goals WHERE id = ?", (goal_id,)).fetchone()
        updates: Dict[str, Any] = {}
        for field in ("title", "metric_name", "criteria", "target_value", "unit", "weight"):
            val = getattr(payload, field)
            if val is not None:
                updates[field] = val.strip() if isinstance(val, str) else val
        if payload.tag is not None:
            yk = sop_engine._year_key_from_period(g_row["period_key"] if g_row else "")
            if g_row and g_row["level"] == "year" and payload.tag.strip():
                sop_engine.register_annual_tags(conn, yk, [payload.tag])
            pool = sop_engine._list_year_tag_names_conn(conn, yk)
            updates["tag"] = sop_engine._enforce_tag_pool(payload.tag, pool, allow_empty=True) if payload.tag.strip() else ""
        updates["updated_at"] = now
        set_sql = ", ".join(f"{k} = ?" for k in updates.keys())
        conn.execute(f"UPDATE key_results SET {set_sql} WHERE id = ?", list(updates.values()) + [kr_id])
        _recalculate_goal_progress(conn, goal_id)
        updated_goal = dict(conn.execute("SELECT * FROM goals WHERE id = ?", (goal_id,)).fetchone())
        enriched = _attach_krs(conn, [updated_goal])[0]

    warning = await _try_notion(notion_sync.sync_goal(goal_id))
    return {"goal": enriched, "notion_warning": warning}


# ---------- Annual Goal Tags Management (Max 12 per Year + AI Backfill) ----------
@router.get("/tags")
def list_goal_tags(year_key: Optional[str] = None):
    tz_name = db.get_setting("timezone", "Asia/Shanghai")
    yk = sop_engine._year_key_from_period(year_key or str(get_local_now(tz_name).year))
    with db.session() as conn:
        rows = [
            dict(r)
            for r in conn.execute(
                "SELECT id, year_key, name, created_at, updated_at FROM goal_tags WHERE year_key = ? AND deleted_at = '' ORDER BY created_at ASC, name ASC",
                (yk,),
            ).fetchall()
        ]
        # Aggregate KR/goal usage & progress stats per tag within this year
        kr_rows = conn.execute(
            """
            SELECT kr.tag, kr.progress, kr.weight, g.level
            FROM key_results kr
            JOIN goals g ON g.id = kr.goal_id
            WHERE g.period_key LIKE ? AND g.deleted_at = '' AND g.is_draft = 0 AND g.status != 'archived' AND kr.tag != ''
            """,
            (f"{yk}%",),
        ).fetchall()
        stats: Dict[str, Dict[str, Any]] = {}
        for r in kr_rows:
            tname = r["tag"]
            st = stats.setdefault(tname, {"kr_count": 0, "pct_sum": 0.0})
            st["kr_count"] += 1
            st["pct_sum"] += float(r["progress"] or 0)
        for row in rows:
            st = stats.get(row["name"], {"kr_count": 0, "pct_sum": 0.0})
            row["kr_count"] = st["kr_count"]
            row["avg_progress"] = int(round(st["pct_sum"] / st["kr_count"])) if st["kr_count"] else 0
        rows.sort(key=lambda r: (-int(r.get("kr_count") or 0), str(r.get("name") or "")))
    return {"year_key": yk, "max_tags": sop_engine.MAX_ANNUAL_TAGS, "tags": rows}


@router.post("/tags")
def create_goal_tag(payload: GoalTagCreate):
    yk = sop_engine._year_key_from_period(payload.year_key)
    name = sop_engine._clean_tag_name(payload.name)
    if not name:
        raise HTTPException(status_code=400, detail="标签名称不能为空。")
    now = utc_now_iso()
    with db.session() as conn:
        existing = sop_engine._list_year_tag_names_conn(conn, yk)
        if name in existing:
            raise HTTPException(status_code=400, detail=f"{yk} 年已存在标签「{name}」。")
        if len(existing) >= sop_engine.MAX_ANNUAL_TAGS:
            raise HTTPException(status_code=400, detail=f"每个年度最多设置 {sop_engine.MAX_ANNUAL_TAGS} 个标签，请先删减或修改现有标签。")
        # If previously deprecated with same name, cleanly restore it instead of failing UNIQUE constraint
        prev_del = conn.execute(
            "SELECT id FROM goal_tags WHERE year_key = ? AND name = ? AND deleted_at != ''",
            (yk, name),
        ).fetchone()
        if prev_del:
            tid = prev_del["id"]
            conn.execute("UPDATE goal_tags SET deleted_at = '', updated_at = ? WHERE id = ?", (now, tid))
        else:
            tid = new_id("tag")
            conn.execute(
                "INSERT INTO goal_tags (id, year_key, name, deleted_at, created_at, updated_at) VALUES (?, ?, ?, '', ?, ?)",
                (tid, yk, name, now, now),
            )
        row = dict(conn.execute("SELECT * FROM goal_tags WHERE id = ?", (tid,)).fetchone())
    return {"ok": True, "tag": row}


@router.patch("/tags/{tag_id}")
def update_goal_tag(tag_id: str, payload: GoalTagPatch):
    new_name = sop_engine._clean_tag_name(payload.name)
    if not new_name:
        raise HTTPException(status_code=400, detail="标签名称不能为空。")
    now = utc_now_iso()
    with db.session() as conn:
        row = conn.execute("SELECT * FROM goal_tags WHERE id = ?", (tag_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="标签不存在。")
        yk = row["year_key"]
        old_name = row["name"]
        if new_name != old_name:
            dup = conn.execute(
                "SELECT id FROM goal_tags WHERE year_key = ? AND name = ? AND id != ?",
                (yk, new_name, tag_id),
            ).fetchone()
            if dup:
                raise HTTPException(status_code=400, detail=f"{yk} 年已存在同名标签「{new_name}」。")
            conn.execute("UPDATE goal_tags SET name = ?, updated_at = ? WHERE id = ?", (new_name, now, tag_id))
            # Cascade rename across goals & KRs in the same year
            conn.execute(
                "UPDATE goals SET tag = ?, updated_at = ? WHERE period_key LIKE ? AND tag = ?",
                (new_name, now, f"{yk}%", old_name),
            )
            conn.execute(
                """
                UPDATE key_results SET tag = ?, updated_at = ?
                WHERE tag = ? AND goal_id IN (SELECT id FROM goals WHERE period_key LIKE ?)
                """,
                (new_name, now, old_name, f"{yk}%"),
            )
        updated = dict(conn.execute("SELECT * FROM goal_tags WHERE id = ?", (tag_id,)).fetchone())
    return {"ok": True, "tag": updated}


@router.delete("/tags/{tag_id}")
def delete_goal_tag(tag_id: str):
    now = utc_now_iso()
    with db.session() as conn:
        row = conn.execute("SELECT * FROM goal_tags WHERE id = ? AND deleted_at = ''", (tag_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="标签不存在。")
        old_name = row["name"]
        conn.execute("UPDATE goal_tags SET deleted_at = ?, updated_at = ? WHERE id = ?", (now, now, tag_id))
    return {"ok": True, "deleted": old_name, "deprecated": True, "retention_days": trash_service.get_retention_days()}


@router.post("/tags/backfill")
async def backfill_goal_tags(payload: GoalTagBackfillRequest):
    tz_name = db.get_setting("timezone", "Asia/Shanghai")
    yk = sop_engine._year_key_from_period(payload.year_key or str(get_local_now(tz_name).year))
    try:
        result = await sop_engine.backfill_goal_tags(
            year_key=yk,
            force=payload.force,
            provider_id=payload.provider_id,
        )
        return {"ok": True, **result}
    except (LLMError, ValueError) as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.delete("/goals/{goal_id}/krs/{kr_id}")
async def delete_key_result(goal_id: str, kr_id: str):
    with db.session() as conn:
        cur = conn.execute("DELETE FROM key_results WHERE id = ? AND goal_id = ?", (kr_id, goal_id))
        if cur.rowcount == 0:
            raise HTTPException(status_code=404, detail="未找到该关键结果（KR）。")
        _recalculate_goal_progress(conn, goal_id)
        updated_goal = dict(conn.execute("SELECT * FROM goals WHERE id = ?", (goal_id,)).fetchone())
        enriched = _attach_krs(conn, [updated_goal])[0]
    warning = await _try_notion(notion_sync.sync_goal(goal_id))
    return {"goal": enriched, "notion_warning": warning}


@router.delete("/goals/{goal_id}")
def delete_goal(goal_id: str):
    now = utc_now_iso()
    with db.session() as conn:
        cur = conn.execute("UPDATE goals SET deleted_at = ?, updated_at = ? WHERE id = ? AND deleted_at = ''", (now, now, goal_id))
        if cur.rowcount == 0:
            raise HTTPException(status_code=404, detail="目标不存在。")
    return {"ok": True, "deprecated": True, "retention_days": trash_service.get_retention_days()}


# ---------- Tasks ----------
class TaskCreate(BaseModel):
    title: str = Field(..., min_length=1, max_length=200)
    description: str = ""
    priority: str = Field(default="P1", pattern="^(P0|P1|P2)$")
    plan_level: str = Field(default="day", pattern="^(day|week|month|year)$")
    scheduled_date: str = ""
    start_time: str = ""
    end_time: str = ""
    duration_minutes: int = Field(default=45, ge=5, le=720)
    remind_before_minutes: Optional[int] = Field(default=None, ge=0, le=43200)
    remind_at: str = ""
    progress_note: str = ""
    completed_at: str = ""
    is_locked: bool = False
    goal_id: Optional[str] = None


class TaskPatch(BaseModel):
    title: Optional[str] = None
    description: Optional[str] = None
    priority: Optional[str] = None
    plan_level: Optional[str] = None
    scheduled_date: Optional[str] = None
    start_time: Optional[str] = None
    end_time: Optional[str] = None
    duration_minutes: Optional[int] = None
    remind_before_minutes: Optional[int] = Field(default=None, ge=0, le=43200)
    remind_at: Optional[str] = None
    clear_reminder: bool = False
    status: Optional[str] = None
    is_locked: Optional[bool] = None
    defer_reason: Optional[str] = None
    progress_note: Optional[str] = None
    completed_at: Optional[str] = None
    goal_id: Optional[str] = None
    sync_notion: bool = False


def normalize_completed_at(val: str) -> str:
    raw = (val or "").strip().replace("T", " ")[:16]
    if not raw:
        return ""
    for fmt in ("%Y-%m-%d %H:%M", "%Y-%m-%d"):
        try:
            dt = datetime.strptime(raw, fmt)
            return dt.strftime("%Y-%m-%d %H:%M") if fmt == "%Y-%m-%d %H:%M" else dt.strftime("%Y-%m-%d 00:00")
        except ValueError:
            continue
    raise HTTPException(status_code=400, detail="实际完成时间格式无效，请使用 YYYY-MM-DD HH:MM。")


def compute_remind_at(
    scheduled_date: str,
    start_time: str = "",
    remind_before_minutes: Optional[int] = None,
    custom_remind_at: str = "",
) -> str:
    """Compute local reminder wall-clock string 'YYYY-MM-DD HH:MM' from preset lead minutes or custom time."""
    custom = (custom_remind_at or "").strip().replace("T", " ")[:16]
    if custom:
        try:
            dt = datetime.strptime(custom, "%Y-%m-%d %H:%M")
            return dt.strftime("%Y-%m-%d %H:%M")
        except ValueError:
            raise HTTPException(status_code=400, detail="自定义提醒时间格式无效，请使用 YYYY-MM-DD HH:MM。")

    if remind_before_minutes is not None and remind_before_minutes >= 0 and scheduled_date:
        anchor_time = (start_time or "").strip() or "09:00"
        try:
            anchor = datetime.strptime(f"{scheduled_date.strip()} {anchor_time}", "%Y-%m-%d %H:%M")
        except ValueError:
            return ""
        target = anchor - timedelta(minutes=int(remind_before_minutes))
        return target.strftime("%Y-%m-%d %H:%M")
    return ""


def _parse_hhmm_minutes(val: str) -> Optional[int]:
    if not val or ":" not in val:
        return None
    parts = val.strip().split(":")
    if len(parts) != 2:
        return None
    try:
        h, m = int(parts[0]), int(parts[1])
    except ValueError:
        return None
    if not (0 <= h <= 23 and 0 <= m <= 59):
        return None
    return h * 60 + m


@router.get("/tasks")
def list_tasks(
    scheduled_date: Optional[str] = None,
    date_from: Optional[str] = None,
    date_to: Optional[str] = None,
    status: Optional[str] = None,
):
    clauses = ["deleted_at = ''"]
    params: List[Any] = []
    if scheduled_date:
        clauses.append("scheduled_date = ?")
        params.append(scheduled_date)
    if date_from:
        clauses.append("scheduled_date >= ?")
        params.append(date_from)
    if date_to:
        clauses.append("scheduled_date <= ?")
        params.append(date_to)
    if status:
        clauses.append("status = ?")
        params.append(status)
    else:
        clauses.append("status != 'cancelled'")
    where = f"WHERE {' AND '.join(clauses)}" if clauses else ""
    with db.session() as conn:
        rows = conn.execute(
            f"SELECT * FROM tasks {where} ORDER BY scheduled_date ASC, CASE WHEN start_time = '' THEN '99:99' ELSE start_time END ASC, priority ASC",
            params,
        ).fetchall()
    return {"tasks": [dict(r) for r in rows]}


@router.post("/tasks")
async def create_task(payload: TaskCreate):
    tid = new_id("tsk")
    now = utc_now_iso()
    start_val = payload.start_time.strip()
    end_val = payload.end_time.strip()
    dur_val = payload.duration_minutes
    if start_val and end_val:
        s_min = _parse_hhmm_minutes(start_val)
        e_min = _parse_hhmm_minutes(end_val)
        if s_min is None or e_min is None:
            raise HTTPException(status_code=400, detail="时间格式无效，请使用 HH:MM。")
        if e_min <= s_min:
            raise HTTPException(status_code=400, detail="结束时间必须晚于开始时间。")
        dur_val = e_min - s_min

    remind_before = payload.remind_before_minutes
    if payload.remind_at.strip():
        remind_before = None
    remind_at_val = compute_remind_at(
        payload.scheduled_date,
        start_val,
        remind_before,
        payload.remind_at,
    )

    completed_at_val = normalize_completed_at(payload.completed_at)
    with db.session() as conn:
        conn.execute(
            """
            INSERT INTO tasks (id, title, description, priority, plan_level, scheduled_date, start_time, end_time, duration_minutes, remind_before_minutes, remind_at, reminder_sent_at, status, is_locked, defer_reason, progress_note, completed_at, goal_id, notion_page_id, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', 'todo', ?, '', ?, ?, ?, '', ?, ?)
            """,
            (
                tid,
                payload.title.strip(),
                payload.description,
                payload.priority,
                payload.plan_level,
                payload.scheduled_date,
                start_val,
                end_val,
                dur_val,
                remind_before,
                remind_at_val,
                1 if payload.is_locked else 0,
                payload.progress_note.strip(),
                completed_at_val,
                payload.goal_id,
                now,
                now,
            ),
        )
    notion_synced = False
    warning: Optional[str] = None
    cfg = notion_sync.get_config(include_token=False)
    if cfg["enabled"] and cfg["auto_sync"]:
        try:
            page_id = await notion_sync.sync_task(tid)
            notion_synced = bool(page_id)
        except Exception as exc:
            warning = str(exc)
    with db.session() as conn:
        row = dict(conn.execute("SELECT * FROM tasks WHERE id = ?", (tid,)).fetchone())
    return {"task": row, "notion_synced": notion_synced, "notion_warning": warning}


@router.patch("/tasks/{task_id}")
async def update_task(task_id: str, payload: TaskPatch):
    with db.session() as conn:
        row = conn.execute("SELECT * FROM tasks WHERE id = ?", (task_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="任务不存在。")
        existing = dict(row)
        updates: Dict[str, Any] = {}
        for field in (
            "title",
            "description",
            "priority",
            "plan_level",
            "scheduled_date",
            "start_time",
            "end_time",
            "duration_minutes",
            "status",
            "defer_reason",
            "progress_note",
            "completed_at",
            "goal_id",
        ):
            val = getattr(payload, field)
            if val is not None:
                if field == "completed_at":
                    updates[field] = normalize_completed_at(val)
                else:
                    updates[field] = val.strip() if isinstance(val, str) else val
        if payload.is_locked is not None:
            updates["is_locked"] = 1 if payload.is_locked else 0

        # Validate & auto-recalculate duration when start/end time changes
        eff_date = updates.get("scheduled_date", existing.get("scheduled_date") or "")
        eff_start = updates.get("start_time", existing.get("start_time") or "")
        eff_end = updates.get("end_time", existing.get("end_time") or "")
        if "start_time" in updates or "end_time" in updates:
            if eff_start and eff_end:
                s_min = _parse_hhmm_minutes(eff_start)
                e_min = _parse_hhmm_minutes(eff_end)
                if s_min is None or e_min is None:
                    raise HTTPException(status_code=400, detail="时间格式无效，请使用 HH:MM。")
                if e_min <= s_min:
                    raise HTTPException(status_code=400, detail="结束时间必须晚于开始时间。")
                if payload.duration_minutes is None:
                    updates["duration_minutes"] = e_min - s_min
            elif eff_start:
                if _parse_hhmm_minutes(eff_start) is None:
                    raise HTTPException(status_code=400, detail="开始时间格式无效，请使用 HH:MM。")
            elif eff_end:
                if _parse_hhmm_minutes(eff_end) is None:
                    raise HTTPException(status_code=400, detail="结束时间格式无效，请使用 HH:MM。")

        # Reminder update / auto-recomputation when schedule changes
        if payload.clear_reminder:
            updates["remind_before_minutes"] = None
            updates["remind_at"] = ""
            updates["reminder_sent_at"] = ""
        elif payload.remind_before_minutes is not None:
            updates["remind_before_minutes"] = payload.remind_before_minutes
            updates["remind_at"] = compute_remind_at(eff_date, eff_start, payload.remind_before_minutes)
            updates["reminder_sent_at"] = ""
        elif payload.remind_at is not None:
            custom_val = payload.remind_at.strip()
            if not custom_val:
                updates["remind_before_minutes"] = None
                updates["remind_at"] = ""
                updates["reminder_sent_at"] = ""
            else:
                updates["remind_before_minutes"] = None
                updates["remind_at"] = compute_remind_at(eff_date, eff_start, None, custom_val)
                updates["reminder_sent_at"] = ""
        elif ("scheduled_date" in updates or "start_time" in updates) and existing.get("remind_before_minutes") is not None:
            updates["remind_at"] = compute_remind_at(eff_date, eff_start, existing["remind_before_minutes"])
            updates["reminder_sent_at"] = ""

        updates["updated_at"] = utc_now_iso()
        set_sql = ", ".join(f"{k} = ?" for k in updates.keys())
        conn.execute(f"UPDATE tasks SET {set_sql} WHERE id = ?", list(updates.values()) + [task_id])

    notion_synced = False
    warning: Optional[str] = None
    cfg = notion_sync.get_config(include_token=False)
    if cfg["enabled"] and (cfg["auto_sync"] or payload.sync_notion):
        try:
            page_id = await notion_sync.sync_task(task_id)
            notion_synced = bool(page_id)
        except Exception as exc:
            warning = str(exc)

    with db.session() as conn:
        updated = dict(conn.execute("SELECT * FROM tasks WHERE id = ?", (task_id,)).fetchone())
    return {"task": updated, "notion_synced": notion_synced, "notion_warning": warning}


class BatchReminderRequest(BaseModel):
    scheduled_date: str = Field(..., min_length=8, max_length=20)
    remind_before_minutes: Optional[int] = Field(default=None, ge=0, le=43200)
    clear_reminder: bool = False


@router.post("/tasks/batch-reminder")
def batch_set_task_reminders(payload: BatchReminderRequest):
    """Apply (or clear) a reminder lead-time across all active tasks on a given date."""
    now_iso = utc_now_iso()
    updated_count = 0
    with db.session() as conn:
        rows = conn.execute(
            """
            SELECT id, scheduled_date, start_time
            FROM tasks
            WHERE scheduled_date = ? AND status IN ('todo', 'in_progress')
            """,
            (payload.scheduled_date.strip(),),
        ).fetchall()
        for r in rows:
            if payload.clear_reminder or payload.remind_before_minutes is None:
                conn.execute(
                    "UPDATE tasks SET remind_before_minutes = NULL, remind_at = '', reminder_sent_at = '', updated_at = ? WHERE id = ?",
                    (now_iso, r["id"]),
                )
            else:
                rem_at = compute_remind_at(r["scheduled_date"], r["start_time"], payload.remind_before_minutes)
                conn.execute(
                    "UPDATE tasks SET remind_before_minutes = ?, remind_at = ?, reminder_sent_at = '', updated_at = ? WHERE id = ?",
                    (payload.remind_before_minutes, rem_at, now_iso, r["id"]),
                )
            updated_count += 1
    return {"ok": True, "updated_count": updated_count}


@router.get("/mobile/upcoming-reminders")
def get_mobile_upcoming_reminders(request: Request, days: int = Query(default=7, ge=1, le=30)):
    """Return upcoming local schedule reminders for iOS/Android native local notification scheduling."""
    forwarded = request.headers.get("x-forwarded-for", "").strip()
    client_ip = forwarded.split(",")[0].strip() if forwarded else (request.client.host if request.client else "")
    if client_ip:
        notifier.record_mobile_heartbeat(
            client_ip,
            device_name=request.headers.get("user-agent", "")[:60],
            client_type="mobile_app",
        )
    tz_name = db.get_setting("timezone", "Asia/Shanghai")
    now_local = get_local_now(tz_name).replace(tzinfo=None, second=0, microsecond=0)
    end_local = now_local + timedelta(days=days)
    items: List[Dict[str, Any]] = []

    with db.session() as conn:
        rows = conn.execute(
            """
            SELECT id, title, description, priority, plan_level, scheduled_date,
                   start_time, end_time, remind_before_minutes, remind_at, status
            FROM tasks
            WHERE status IN ('todo', 'in_progress')
              AND remind_at != ''
            ORDER BY remind_at ASC
            """
        ).fetchall()

    for r in rows:
        raw_at = (r["remind_at"] or "").strip()[:16]
        try:
            rdt = datetime.strptime(raw_at, "%Y-%m-%d %H:%M")
        except ValueError:
            continue
        if rdt < now_local or rdt > end_local:
            continue
        items.append(
            {
                "id": r["id"],
                "title": r["title"],
                "description": r["description"] or "",
                "priority": r["priority"],
                "plan_level": r["plan_level"] or "day",
                "scheduled_date": r["scheduled_date"] or "",
                "start_time": r["start_time"] or "",
                "end_time": r["end_time"] or "",
                "remind_before_minutes": r["remind_before_minutes"],
                "remind_at": raw_at,
            }
        )

    return {
        "timezone": tz_name,
        "server_time": now_local.strftime("%Y-%m-%d %H:%M"),
        "reminders": items,
    }


@router.delete("/tasks/{task_id}")
async def delete_task(task_id: str):
    now = utc_now_iso()
    with db.session() as conn:
        row = conn.execute("SELECT id FROM tasks WHERE id = ? AND deleted_at = ''", (task_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="任务不存在。")
        conn.execute("UPDATE tasks SET deleted_at = ?, updated_at = ? WHERE id = ?", (now, now, task_id))
    return {"ok": True, "deprecated": True, "retention_days": trash_service.get_retention_days()}


# ---------- Plan Drafts (Review & Comment Iteration) ----------
class DraftGenerateRequest(BaseModel):
    level: str = Field(..., pattern="^(year|month|week|day)$")
    period_key: Optional[str] = None
    user_focus: str = ""
    pacing_mode: str = Field(default="normal", pattern="^(hardcore|normal|relaxed)$")
    priority_keywords: List[str] = Field(default_factory=list)
    provider_id: Optional[str] = None


class DraftApproveRequest(BaseModel):
    selected_mode: Optional[str] = Field(default=None, pattern="^(hardcore|normal|relaxed)$")


class DraftCommentCreate(BaseModel):
    content: str = Field(..., min_length=1, max_length=2000)


class DraftReviseRequest(BaseModel):
    comment: Optional[str] = None
    provider_id: Optional[str] = None


@router.get("/drafts")
def list_drafts(level: Optional[str] = None, status: Optional[str] = None):
    clauses = ["deleted_at = ''"]
    params: List[Any] = []
    if level:
        clauses.append("level = ?")
        params.append(level)
    if status:
        clauses.append("status = ?")
        params.append(status)
    where = f"WHERE {' AND '.join(clauses)}" if clauses else ""
    with db.session() as conn:
        rows = conn.execute(f"SELECT * FROM plan_drafts {where} ORDER BY updated_at DESC", params).fetchall()
    return {"drafts": [dict(r) for r in rows]}


@router.get("/drafts/jobs")
def list_draft_jobs():
    with db.session() as conn:
        rows = [
            dict(r)
            for r in conn.execute(
                """
                SELECT * FROM plan_drafts
                WHERE deleted_at = '' AND (gen_status IN ('pending', 'running', 'failed') OR status = 'draft')
                ORDER BY CASE WHEN gen_status IN ('pending', 'running') THEN 0 ELSE 1 END, updated_at DESC
                LIMIT 15
                """
            ).fetchall()
        ]
    active_count = sum(1 for r in rows if r.get("gen_status") in ("pending", "running"))
    return {"jobs": rows, "active_count": active_count}


@router.post("/drafts/generate")
async def generate_draft(payload: DraftGenerateRequest):
    try:
        detail = await sop_engine.generate_plan_draft(
            level=payload.level,
            period_key=payload.period_key,
            user_focus=payload.user_focus,
            provider_id=payload.provider_id,
            pacing_mode=payload.pacing_mode,
            priority_keywords=payload.priority_keywords,
        )
    except (LLMError, ValueError) as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    warning = await _try_notion(notion_sync.sync_draft(detail["id"]))
    return {"draft": detail, "notion_warning": warning}


@router.post("/drafts/generate-async")
async def generate_draft_async(payload: DraftGenerateRequest):
    tz_name = db.get_setting("timezone", "Asia/Shanghai")
    now = get_local_now(tz_name)
    resolved_period = (payload.period_key or "").strip() or next_period_key(payload.level, now)
    level_cn = {"year": "年度", "month": "月度", "week": "周度", "day": "每日"}[payload.level]
    placeholder_title = f"{resolved_period} {level_cn}计划草案"

    now_iso = utc_now_iso()
    draft_id = new_id("drf")
    with db.session() as conn:
        conn.execute(
            """
            INSERT INTO plan_drafts (
                id, title, level, period_key, status, current_version,
                gen_status, gen_step, gen_progress, gen_error, user_focus,
                notion_page_id, created_at, updated_at
            )
            VALUES (?, ?, ?, ?, 'draft', 0, 'pending', '已创建草案任务，正在汇总当期 OKR 与当前进度…', 10, '', ?, '', ?, ?)
            """,
            (draft_id, placeholder_title, payload.level, resolved_period, payload.user_focus.strip(), now_iso, now_iso),
        )

    task = asyncio.create_task(
        sop_engine.run_draft_generation_job(
            draft_id=draft_id,
            level=payload.level,
            period_key=resolved_period,
            user_focus=payload.user_focus.strip(),
            provider_id=payload.provider_id,
            pacing_mode=payload.pacing_mode,
            priority_keywords=payload.priority_keywords,
        )
    )
    _BACKGROUND_TASKS.add(task)
    task.add_done_callback(_BACKGROUND_TASKS.discard)

    return {"ok": True, "draft": sop_engine.get_draft_detail(draft_id)}


@router.get("/drafts/{draft_id}")
def get_draft(draft_id: str):
    detail = sop_engine.get_draft_detail(draft_id)
    if not detail:
        raise HTTPException(status_code=404, detail="未找到计划草案。")
    return {"draft": detail}


@router.post("/drafts/{draft_id}/retry")
async def retry_draft_generation(draft_id: str):
    draft = sop_engine.get_draft_detail(draft_id)
    if not draft:
        raise HTTPException(status_code=404, detail="未找到计划草案。")
    with db.session() as conn:
        conn.execute(
            """
            UPDATE plan_drafts
            SET gen_status = 'pending', gen_progress = 10,
                gen_step = '已重新加入队列，正在汇总当月/当周 OKR 与当前进度…',
                gen_error = '', updated_at = ?
            WHERE id = ?
            """,
            (utc_now_iso(), draft_id),
        )
    task = asyncio.create_task(
        sop_engine.run_draft_generation_job(
            draft_id=draft_id,
            level=draft["level"],
            period_key=draft["period_key"],
            user_focus=draft.get("user_focus", ""),
        )
    )
    _BACKGROUND_TASKS.add(task)
    task.add_done_callback(_BACKGROUND_TASKS.discard)
    return {"ok": True, "draft": sop_engine.get_draft_detail(draft_id)}


@router.post("/drafts/{draft_id}/revise-async")
async def revise_draft_async(draft_id: str, payload: DraftReviseRequest):
    draft = sop_engine.get_draft_detail(draft_id)
    if not draft:
        raise HTTPException(status_code=404, detail="未找到计划草案。")
    if draft.get("status") == "approved":
        raise HTTPException(status_code=400, detail="该计划草案已采纳入库，不再支持评论或修订。")
    if not draft.get("latest_version"):
        raise HTTPException(status_code=400, detail="草案尚未生成初始版本，无法修订。")

    now_iso = utc_now_iso()
    if payload.comment and payload.comment.strip():
        with db.session() as conn:
            conn.execute(
                """
                INSERT INTO draft_comments (id, draft_id, version, author, content, resolved, created_at)
                VALUES (?, ?, ?, 'user', ?, 0, ?)
                """,
                (new_id("cmt"), draft_id, draft["current_version"], payload.comment.strip(), now_iso),
            )
        draft = sop_engine.get_draft_detail(draft_id)

    unresolved = [c for c in draft["comments"] if not c["resolved"]]
    if not unresolved:
        raise HTTPException(status_code=400, detail="请先添加至少一条调整建议，再让 AI 修订。")

    with db.session() as conn:
        conn.execute(
            """
            UPDATE plan_drafts
            SET gen_status = 'pending', gen_progress = 15,
                gen_step = '已收到你的调整意见，正在后台启动 AI 修订新版…',
                gen_error = '', updated_at = ?
            WHERE id = ?
            """,
            (now_iso, draft_id),
        )

    task = asyncio.create_task(
        sop_engine.run_draft_revision_job(draft_id=draft_id, provider_id=payload.provider_id)
    )
    _BACKGROUND_TASKS.add(task)
    task.add_done_callback(_BACKGROUND_TASKS.discard)
    return {"ok": True, "draft": sop_engine.get_draft_detail(draft_id)}


@router.post("/drafts/{draft_id}/comments")
def add_draft_comment(draft_id: str, payload: DraftCommentCreate):
    draft = sop_engine.get_draft_detail(draft_id)
    if not draft:
        raise HTTPException(status_code=404, detail="未找到计划草案。")
    if draft.get("status") == "approved":
        raise HTTPException(status_code=400, detail="该计划草案已采纳入库，不再支持添加评论。")
    with db.session() as conn:
        conn.execute(
            """
            INSERT INTO draft_comments (id, draft_id, version, author, content, resolved, created_at)
            VALUES (?, ?, ?, 'user', ?, 0, ?)
            """,
            (new_id("cmt"), draft_id, draft["current_version"], payload.content.strip(), utc_now_iso()),
        )
    return {"draft": sop_engine.get_draft_detail(draft_id)}


@router.post("/drafts/{draft_id}/revise")
async def revise_draft(draft_id: str, payload: DraftReviseRequest):
    try:
        detail = await sop_engine.revise_plan_draft(
            draft_id=draft_id,
            new_comment=payload.comment,
            provider_id=payload.provider_id,
        )
    except (LLMError, ValueError) as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    warning = await _try_notion(notion_sync.sync_draft(draft_id))
    return {"draft": detail, "notion_warning": warning}


@router.post("/drafts/{draft_id}/approve")
async def approve_draft(draft_id: str, payload: Optional[DraftApproveRequest] = None):
    try:
        sel_mode = payload.selected_mode if payload else None
        result = sop_engine.approve_plan_draft(draft_id, selected_mode=sel_mode)
    except ValueError as exc:
        code = 400 if "已采纳" in str(exc) else 404
        raise HTTPException(status_code=code, detail=str(exc))

    warnings: List[str] = []
    cfg = notion_sync.get_config(include_token=False)
    if cfg["enabled"] and cfg["auto_sync"]:
        try:
            await notion_sync.sync_draft(draft_id)
            for g in result["created_goals"]:
                await notion_sync.sync_goal(g["id"])
            for t in result["created_tasks"]:
                await notion_sync.sync_task(t["id"])
        except Exception as exc:
            warnings.append(str(exc))

    result["notion_warnings"] = warnings
    return result


@router.delete("/drafts/{draft_id}")
def delete_draft(draft_id: str):
    now = utc_now_iso()
    with db.session() as conn:
        cur = conn.execute("UPDATE plan_drafts SET deleted_at = ?, updated_at = ? WHERE id = ? AND deleted_at = ''", (now, now, draft_id))
        if cur.rowcount == 0:
            raise HTTPException(status_code=404, detail="未找到计划草案。")
    return {"ok": True, "deprecated": True, "retention_days": trash_service.get_retention_days()}


# ---------- Deprecated Items / Trash Bin (Soft Delete, Restore, Retention) ----------
class TrashItemAction(BaseModel):
    entity_type: str = Field(..., pattern="^(task|goal|draft|review|tag)$")
    id: str = Field(..., min_length=1)


class TrashPurgeRequest(BaseModel):
    entity_type: Optional[str] = Field(default=None, pattern="^(task|goal|draft|review|tag)$")
    id: Optional[str] = None
    purge_all: bool = False


class TrashSettingsUpdate(BaseModel):
    retention_days: int = Field(..., ge=1, le=90)


@router.get("/trash")
def list_trash_items(entity_type: Optional[str] = None):
    if entity_type and entity_type not in ("task", "goal", "draft", "review", "tag"):
        raise HTTPException(status_code=400, detail="不支持的类型过滤。")
    return trash_service.list_trash(entity_type=entity_type)


@router.get("/trash/{entity_type}/{entity_id}")
def get_trash_item_detail(entity_type: str, entity_id: str):
    if entity_type not in ("task", "goal", "draft", "review", "tag"):
        raise HTTPException(status_code=400, detail="不支持的类型。")
    try:
        return trash_service.get_item_detail(entity_type, entity_id)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc.args[0]))
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.post("/trash/restore")
def restore_trash_item(payload: TrashItemAction):
    try:
        return trash_service.restore_item(payload.entity_type, payload.id)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc.args[0]))
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.post("/trash/purge")
def purge_trash_items(payload: TrashPurgeRequest):
    if payload.purge_all:
        count = trash_service.purge_all()
        return {"ok": True, "purged_count": count}
    if not payload.entity_type or not payload.id:
        raise HTTPException(status_code=400, detail="请指定要彻底删除的废弃项，或设置 purge_all=true。")
    try:
        return trash_service.purge_item(payload.entity_type, payload.id)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc.args[0]))
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.get("/trash/settings")
def get_trash_settings():
    return {"retention_days": trash_service.get_retention_days()}


@router.put("/trash/settings")
def update_trash_settings(payload: TrashSettingsUpdate):
    days = trash_service.set_retention_days(payload.retention_days)
    purged = trash_service.purge_expired_for_current_user()
    return {"ok": True, "retention_days": days, "purged_expired": purged}


# ---------- Dynamic Rescheduling ----------
class RescheduleProposeRequest(BaseModel):
    situation: str = Field(..., min_length=1, max_length=1000)
    target_date: Optional[str] = None
    new_start_time: Optional[str] = None
    work_end_time: Optional[str] = None
    provider_id: Optional[str] = None


class RescheduleApplyRequest(BaseModel):
    after_tasks: List[Dict[str, Any]] = Field(default_factory=list)
    deferred_tasks: List[Dict[str, Any]] = Field(default_factory=list)
    new_tasks: List[Dict[str, Any]] = Field(default_factory=list)
    deleted_tasks: List[Dict[str, Any]] = Field(default_factory=list)
    job_id: Optional[str] = None
    target_date: Optional[str] = None
    situation: Optional[str] = None
    window_start: Optional[str] = None
    window_end: Optional[str] = None
    model_used: Optional[str] = None


@router.post("/reschedule/propose")
async def propose_reschedule(payload: RescheduleProposeRequest):
    try:
        proposal = await sop_engine.propose_reschedule(
            situation=payload.situation,
            target_date=payload.target_date,
            new_start_time=payload.new_start_time,
            work_end_time=payload.work_end_time,
            provider_id=payload.provider_id,
        )
        return {"proposal": proposal}
    except (LLMError, ValueError) as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.post("/reschedule/propose-async")
async def propose_reschedule_async(payload: RescheduleProposeRequest):
    tz_name = db.get_setting("timezone", "Asia/Shanghai")
    now = get_local_now(tz_name)
    target_date = (payload.target_date or "").strip() or now.strftime("%Y-%m-%d")
    new_start = (payload.new_start_time or "").strip()
    work_end = (payload.work_end_time or "").strip()
    now_iso = utc_now_iso()
    jid = new_id("rsc")

    with db.session() as conn:
        conn.execute(
            """
            INSERT INTO reschedule_jobs (
                id, target_date, situation, new_start_time, work_end_time,
                status, progress, step, error, model_used, proposal_json, applied_at, created_at, updated_at
            )
            VALUES (?, ?, ?, ?, ?, 'pending', 10, '已加入后台重排队列，准备分析当日日程…', '', '', '{}', '', ?, ?)
            """,
            (jid, target_date, payload.situation.strip(), new_start, work_end, now_iso, now_iso),
        )

    task = asyncio.create_task(
        sop_engine.run_reschedule_job(
            job_id=jid,
            situation=payload.situation.strip(),
            target_date=target_date,
            new_start_time=new_start or None,
            work_end_time=work_end or None,
            provider_id=payload.provider_id,
        )
    )
    _BACKGROUND_TASKS.add(task)
    task.add_done_callback(_BACKGROUND_TASKS.discard)
    return {"ok": True, "job": sop_engine.get_reschedule_job(jid)}


@router.get("/reschedule/jobs")
def list_reschedule_jobs(target_date: Optional[str] = None, limit: int = Query(default=20, ge=1, le=50)):
    jobs = sop_engine.list_reschedule_jobs(target_date=target_date, limit=limit)
    active_count = sum(1 for j in jobs if j.get("status") in ("pending", "running"))
    return {"jobs": jobs, "active_count": active_count}


@router.get("/reschedule/jobs/{job_id}")
def get_reschedule_job(job_id: str):
    job = sop_engine.get_reschedule_job(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="未找到该重排任务。")
    return {"job": job}


@router.delete("/reschedule/jobs/{job_id}")
def delete_reschedule_job(job_id: str):
    with db.session() as conn:
        cur = conn.execute("DELETE FROM reschedule_jobs WHERE id = ?", (job_id,))
        if cur.rowcount == 0:
            raise HTTPException(status_code=404, detail="未找到该重排任务。")
    return {"ok": True}


@router.get("/reschedule/events")
def list_reschedule_events(
    start_date: Optional[str] = None,
    end_date: Optional[str] = None,
    limit: int = Query(default=30, ge=1, le=200),
):
    analytics = sop_engine.get_reschedule_analytics(start_date=start_date, end_date=end_date, limit=limit)
    return {"analytics": analytics}


@router.post("/reschedule/apply")
async def apply_reschedule(payload: RescheduleApplyRequest):
    for dt in payload.deleted_tasks or []:
        if not str(dt.get("delete_reason") or "").strip():
            raise HTTPException(
                status_code=400,
                detail=f"删除日程「{dt.get('title') or '未命名'}」时必须填写删除原因。",
            )

    deleted_notion_ids: List[str] = []
    del_task_ids = [str(dt.get("id") or "").strip() for dt in (payload.deleted_tasks or []) if dt.get("id")]
    if del_task_ids:
        with db.session() as conn:
            ph = ",".join("?" for _ in del_task_ids)
            for r in conn.execute(f"SELECT notion_page_id FROM tasks WHERE id IN ({ph})", del_task_ids).fetchall():
                if r["notion_page_id"]:
                    deleted_notion_ids.append(r["notion_page_id"])

    affected_ids = sop_engine.apply_reschedule(
        payload.after_tasks,
        payload.deferred_tasks,
        payload.new_tasks,
        deleted_tasks=payload.deleted_tasks,
        job_id=payload.job_id,
        target_date=payload.target_date,
        situation=payload.situation,
        window_start=payload.window_start,
        window_end=payload.window_end,
        model_used=payload.model_used,
    )
    warnings: List[str] = []
    synced_count = 0
    cfg = notion_sync.get_config(include_token=False)
    if cfg["enabled"]:
        for tid in affected_ids:
            try:
                page_id = await notion_sync.sync_task(tid)
                if page_id:
                    synced_count += 1
            except Exception as exc:
                warnings.append(f"{tid}: {exc}")
        for pid in deleted_notion_ids:
            try:
                await notion_sync.archive_page(pid)
            except Exception as exc:
                warnings.append(f"archive {pid}: {exc}")

    deleted_cnt = len(payload.deleted_tasks or [])
    if payload.job_id:
        now_iso = utc_now_iso()
        step_msg = f"已采纳并更新 {len(affected_ids)} 项日程"
        if deleted_cnt:
            step_msg += f"、删除 {deleted_cnt} 项"
        if synced_count:
            step_msg += f"（已同步 {synced_count} 项至 Notion）"
        with db.session() as conn:
            conn.execute(
                """
                UPDATE reschedule_jobs
                SET status = 'applied', progress = 100,
                    step = ?, applied_at = ?, updated_at = ?
                WHERE id = ?
                """,
                (step_msg, now_iso, now_iso, payload.job_id),
            )

    return {
        "ok": True,
        "updated_count": len(affected_ids),
        "deleted_count": deleted_cnt,
        "notion_synced_count": synced_count,
        "notion_warnings": warnings,
    }
